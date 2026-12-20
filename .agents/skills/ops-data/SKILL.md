---
name: ops-data
description: Two-layer SQLite backup (app-consistent snapshot endpoint + zerobyte volume backups) and ad-hoc Google refresh sweeps for "places". Use when checking snapshot freshness, wiring/checking the backup webhook, refreshing stale Google data, or when a restore of prod data is explicitly ordered.
---

# Places Data Skill

> Orca guardrail: the `docker stop` / zerobyte-restore-into-volume /
> `docker start` + `docker exec` integrity-check sequence below is the SOLE
> exception to the router's "never restart/exec prod" rule, and runs ONLY on
> explicit order. Without one: assess + prepare the exact steps, do not
> execute. **Places Planner** never touches this skill. See
> `.agents/SPEC_GATED_WORKFLOW.md` + router `ops` skill.

Google snapshot refresh sweeps and SQLite backup / restore. These are the
only writers to app data outside the app itself — and both stay narrow:
the refresh endpoint rewrites snapshots only, restores replace the prod
volume only on explicit order.

Sources of truth: `hermes.yaml` (backup section), `src/backup/` (snapshot
endpoint) and `src/db/index.ts` (migrations).

## Part 1 — Ad-hoc Google refresh sweep

One HTTP call per place; the
agent owns the loop, the app owns the Google calls. There is no sweep
endpoint and no job polling.

### Required env vars

| Var | Secret? | Meaning | Example |
|---|---|---|---|
| `POCKET_ID_URL` | no | Pocket ID base URL (no trailing slash) | `https://id.example.com` |
| `PLACES_OPS_CLIENT_ID` | no | OIDC client ID of the ops client | `b7f3...` |
| `PLACES_OPS_CLIENT_SECRET` | **yes** | OIDC client secret. `0600` file or vault. Never log, never commit | — |
| `PLACES_API_RESOURCE` | no | Exact Places API resource from Pocket ID (Administration → APIs). Must equal the app's value character-for-character | `https://places.1001-restaurants.homelab` |
| `PLACES_APP_BASE_URL` | no | App base URL (no trailing slash) | `https://places-app.example.com` |

Fail fast if any var is unset. Never prompt for the secret, never print it.
The Pocket ID client must be **confidential** with **Client access (M2M)**
granted for `read:places` + `refresh:places` on the Places API.

### Mint an access token (client-credentials grant)

```bash
RESP=$(curl -sS --request POST "$POCKET_ID_URL/api/oidc/token" \
  --form "grant_type=client_credentials" \
  --form "client_id=$PLACES_OPS_CLIENT_ID" \
  --form "client_secret=$PLACES_OPS_CLIENT_SECRET" \
  --form "resource=$PLACES_API_RESOURCE" \
  --form "scope=read:places refresh:places")
TOKEN=$(printf '%s' "$RESP" | jq -r '.access_token')
```

* `resource=` must exactly equal `PLACES_API_RESOURCE` — it becomes the
  token's `aud`, enforced by the app. A trailing-slash mismatch 401s
  everything.
* Cache `$TOKEN` until `exp − 60s`. On any `401` from the app, discard it,
  mint once more, retry the failed call once — then abort instead of
  looping.

### Enumerate all places (M2M is the only cross-user reader)

```bash
curl -sS "$PLACES_APP_BASE_URL/api/places?owner=all" \
  -H "Authorization: Bearer $TOKEN"
# → { "places": [ { "id": "...", "ownerId": "...",
#                   "googlePlaceId": "ChIJ..." | null, ... } ] }
```

Keep rows with a non-null `googlePlaceId`. Rows with `null` are manual
entries with nothing to refresh — skip them (the API would answer `422`).

### Refresh each place (sequential or max ~2–3 concurrent)

```bash
curl -sS -X POST "$PLACES_APP_BASE_URL/api/places/<id>/refresh" \
  -H "Authorization: Bearer $TOKEN"
# → 200 + updated place (snapshot rewritten, updatedAt bumped,
#     user fields untouched)
```

Each call costs one Google lookup server-side — stay gentle, never fan out
wide. One full sweep = ~778 calls (78% of the Enterprise quota cap) —
sweeps stay rare and deliberate; count its quota impact per the
`ops-observe` skill.

### Per-row outcome handling

| Response | Meaning | Action |
|---|---|---|
| `200` | Snapshot rewritten | Record fresh `googleRating` / `businessStatus`, continue |
| `422` | Manual entry, no `googlePlaceId` | Skip — not an error (filter these out above) |
| `404` | Row deleted mid-sweep | Skip, continue |
| `429` | Google rate limit | Back off (`Retry-After` if present, else 30–60s), retry that id once |
| `502` / `503` | Google/key problem | Retry once later; if persistent, abort sweep and report |
| `401` | Token expired/invalid | Mint fresh token, retry once |
| `403` | Missing scope | Setup bug (Pocket ID grants) — stop and report, do not retry |

Summarize at the end: `refreshed=N skipped_manual=N failed=N (ids)`. If the
sweep ran because of a RED finding, mention the correlation in the summary.

### Smoke test (first run or after config change)

1. Token call returns a JWT whose `aud` is the resource and whose `scope`
   contains both permissions.
2. `GET /api/places?owner=all` with the token → `200` with all users' places.
3. `POST` refresh on one known-`googlePlaceId` row → `200`, snapshot changes.
4. Same refresh with a `read:places`-only token → `403` (scope enforcement
   works).

### What NOT to do

- Never use these credentials in a browser or send the ID token to the API —
  only the access token, as `Authorization: Bearer`.
- Never call `POST /api/places`, `PATCH`, or `DELETE` with this token — M2M
  is rejected there (`403`) by design. The refresh endpoint is the only
  writer.
- Never touch `/api/google/*` with this token — it stays cookie-only.

---

## Part 2 — Backup & restore (two-layer model)

Prod SQLite (`places_places-data`, WAL mode: `app.db` + `-wal` + `-shm`)
lives at `/data` inside the `places` container. Two layers, one rule: the
app itself writes the only SQLite file anyone is allowed to copy, and
restores replace prod data only on explicit order.

### Layer 1 — app-consistent snapshot endpoint (implemented)

The app writes an app-consistent, integrity-checked snapshot of its live WAL
database on demand:

- **Contract:** `POST /api/v1/backup/snapshot`, header
  `Authorization: Bearer <BACKUP_HOOK_TOKEN>`. Body: none required —
  zerobyte's default JSON backup-context body is tolerated and ignored
  (leave zerobyte's hook body field empty; do not point the webhook at a
  different endpoint).
- **Auth:** scoped hook secret (OpenBao `secret/places/prod/backup`, field
  `hook_secret` → env `BACKUP_HOOK_TOKEN` at boot; preprod twin
  `secret/places/preprod/backup` via `.env.preprod`). NOT the user session
  gate, NOT the M2M Places bearer, NOT public. Unset/empty token = endpoint
  disabled (404, fail closed); in production a non-empty token shorter than
  32 chars fails the boot. Generate the secret as a single-line random
  string (32+ chars, no quotes or newlines — quoting would mangle it on the
  env-file path). Creating the KV entry is an owner action (staged later,
  not by app PRs).
- **Non-2xx = fail closed:** any auth failure (401/403), concurrent
  snapshot (409), stall past the internal guard (~120s), or failed
  `integrity_check` (500) returns non-2xx — the calling webhook must then
  abort the volume snapshot job. Never back up on a non-2xx response.
- **Output:** `/data/app-snapshot.db` — written to a temp file in `/data`
  (same directory as the live db, so the final rename is atomic), fsynced,
  `PRAGMA integrity_check`ed (readonly), then atomically renamed. A failed
  snapshot never clobbers the previous good file. Single self-contained
  file, no `-wal`/`-shm` sidecars — no WAL replay needed on restore.
- **Media/uploads:** none exist in places — the only prod data is the
  SQLite file set (icons are glyph ids stored in the db, not files), so the
  snapshot endpoint covers the whole dataset. If a file-storage feature
  ever lands, it must join the backup include set explicitly.
- **Duration:** seconds-scale for this db size. Measure with
  `curl -sS -o /dev/null -w '%{time_total}' -X POST -H "Authorization: Bearer $TOKEN" ...`;
  the zerobyte webhook timeout must be >= 60s (the endpoint's own stall
  guard is ~120s — double the webhook budget, so the webhook gives up
  first and the job aborts fail-closed).
- **Reachability (zerobyte → app):** prod publishes NO host port. The
  webhook targets the prod container on the shared `caddy_public` docker
  network (zerobyte is already attached to it): origin
  `http://places:5173`, path `/api/v1/backup/snapshot`. Port 5173 is the
  LIVE prod value (Arcane-managed prod .env overrides the compose
  `${PORT:-3000}` default; pinned by `hermes.yaml` prod
  `internal_target: places:5173` + `port_assertion`
  container_PORT_equals_caddy_target and the openspec ops-lifecycle spec).
  zerobyte's `WEBHOOK_ALLOWED_ORIGINS` outbound allowlist must gain
  `http://places:5173` before the job fires (zerobyte-side env, owner
  action). Fallback if the owner prefers not to allowlist the internal
  origin: the Caddy-public URL
  `https://places.patates.club/api/v1/backup/snapshot`.

### Layer 2 — zerobyte volume snapshots

The existing nightly job (~04:00 Europe/Paris, source `Places` → repo
`places-in-pi`, 7 daily + 4 weekly — see `hermes.yaml:backup`) snapshots
the whole `places_places-data` volume read-only. Today it still copies the
LIVE WAL set (`app.db` + `-wal` + `-shm`), which is crash-consistent but
needs WAL replay on restore; the planned hardening wires the Layer-1
endpoint as the job's pre-backup webhook so every snapshot contains a
fresh, verified `app-snapshot.db` instead:

- Pre-backup webhook: the snapshot endpoint above — the job only snapshots
  the volume after the app confirms `app-snapshot.db` is freshly written
  and verified; non-2xx aborts the job.
- Until that webhook is wired (owner action in the zerobyte UI — agents
  never create zerobyte resources/schedules/credentials), restores from the
  WAL-set snapshots follow the escalation rule below.

Freshness check: newest snapshot for source `Places` in repo
`places-in-pi` is younger than 26h. Once the webhook is wired it must also
contain `app-snapshot.db`. Check in the zerobyte UI
(https://backup.patates.club) snapshot list. If stale or failing: state
repo, last-good snapshot age, and the job error — then fix the job in
zerobyte.

### Restore

Rehearsal first: restore into an empty scratch volume, serve it with a
scratch container (never the prod container, never the preprod volume), run
the integrity + health checks below, and only then trust the procedure.
`places-preprod-data` is never a restore source or target for prod.

A REAL restore of the prod volume (explicit order only):

```bash
docker stop places
# 1. QUARANTINE the old database trio — move aside so an old WAL cannot
#    replay over the restored data (a stale -wal next to a fresh app.db
#    would corrupt it):
docker run --rm -v places_places-data:/data places:latest \
  sh -c 'cd /data && for f in app.db app.db-wal app.db-shm; do
           [ -f "$f" ] && mv "$f" "$f.quarantined-$(date +%Y%m%d-%H%M%S)"; done'
# 2. Place the restored snapshot as app.db (the zerobyte-restored volume
#    contains the app-written /data/app-snapshot.db; snapshots taken before
#    the snapshot endpoint existed have no such file — escalate instead of
#    promoting a raw live app.db copy, which carries WAL-replay risk):
docker run --rm -v places_places-data:/data places:latest \
  sh -c 'cd /data && mv app-snapshot.db app.db'
# 3. integrity_check BEFORE start:
docker run --rm -v places_places-data:/data places:latest \
  node -e "const D=require('better-sqlite3');const db=D('/data/app.db',{readonly:true});console.log(db.prepare('PRAGMA integrity_check').get());db.close()"
docker start places
# 4. Health:
curl -sS https://places.patates.club/api/health  # want 200 {"status":"ok","db":"ok",...}
```

- Never start the app on a snapshot that has not passed `integrity_check`.
- If the restored snapshot itself fails integrity_check, quarantine it too
  and escalate — do not start the app on a bad file.
- Report only counts and verdicts; never dump row contents beyond what the
  API already exposes.

### What NOT to do

- Never restore without an explicit order; without one: produce the
  assessment and prepare
  the exact restore steps, do not execute them.
- Never restore a snapshot that failed `integrity_check` without flagging
  it and proposing the previous snapshot instead.
- Never copy prod data into preprod outside the documented demo reseed.
- Never mix preprod and prod data (no cross-volume restores, no prod →
  preprod copies outside documented demo seeding).
- Never claim a zerobyte schedule/snapshot state exists or is green — check
  the zerobyte UI; agents never create zerobyte resources, schedules or
  credentials, and never create or store secret values (the hook token
  lives in OpenBao, owner-managed).
