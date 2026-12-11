# Design

## Context

See `proposal.md` for motivation. Current state (verified 2026-12-11):

- Env contract: `.env.sample` documents every variable `src/config.ts` reads. Secret-bearing: `SESSION_SECRET`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` (+ `OIDC_ISSUER` co-located per santa pattern), `GOOGLE_PLACES_KEY`. Structural (stays versioned): `NODE_ENV`, `PORT`, `HOST`, `DATABASE_PATH`, `COOKIE_SECURE`, `DEV_LOGIN`, `TRUST_PROXY`, `APP_ORIGIN` shape, `OIDC_REDIRECT_URI`, `RATE_LIMIT_*`, `PLACES_API_RESOURCE` (non-secret identifier), OTEL block, commented `STITCH_ACCESS_TOKEN` (dev-only tooling, fetched on demand via the `tooling/` grant, never exported).
- Current consumers: `mise run dev` sources `.env.dev` if present (no launcher); `.github/workflows/preprod-preview.yml` stages the `PREPROD_ENV` repo secret into `.env.preprod` (no `id-token: write`, no `environment:`); Arcane-managed prod `.env`.
- No GitHub App integration exists in places code today (no `FEEDBACK_*` vars, no feedback routes) — the `github-app` sub-secret is conditional on owner confirmation (see open questions).
- Reference implementation: santa's `docker/prod-entrypoint.mjs` (AppRole login → fetch KV → revoke → exec; `SECRET_MAP` + `REQUIRED_ENVS`; half-pair fails closed; no bootstrap → passthrough), `with-santa-dev` launcher, and `preprod-secrets.sh` (OIDC mint → `auth/github` login → assemble `.env.preprod` from a structural block + fetched values → fail loudly on missing keys).
- Bao side: `~/Documents/selfhosted-deployments-git/OpenBao/openbao/apps/places/` kit is already scaffolded (policies, roles with 30-day `secret_id_ttl`, JWT role bound to `nyancol/1001-restaurants` + `preprod-preview.yml@*`, `import-secrets.sh` with `app` / `pocketid/client_u2m` / `google` / `github-app` MAP). Remaining vault work is Bao Operator / owner execution, not this change.

## Goals / Non-Goals

**Goals:** one trust model across dev/preprod/prod matching santa; zero long-lived secrets in repo, runner, or chat; fail-closed boot; explicit Bao Operator handoff; zero-downtime cutover with rollback.

**Non-Goals:** vault writes by the places agent; prod data/volume/`.env` contact; `src/` behavior changes; version bump; `feat/48-enhance-adding-place` contact. See proposal Out of Scope.

## Decisions

1. **Vault layout mirrors the pre-scaffolded kit: `secret/places/<env>/{app, pocketid/client_u2m, google}` plus conditional `github-app`.**
   - Why: per-source sub-secrets enable per-source policy/metadata and partial imports; matches the kit's `import-secrets.sh` MAP so import needs no new design. `github-app` imports only if the owner confirms a GitHub integration is in scope — otherwise the sub stays absent and no code references it.
   - Field map: `app` → `APP_ORIGIN`, `SESSION_SECRET`; `pocketid/client_u2m` → `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`; `google` → `GOOGLE_PLACES_KEY`. `OIDC_ISSUER` rides with the client triple (non-secret but atomic, santa pattern).
2. **Dev launcher `with-places-dev` (~/.local/bin), same semantics as `with-santa-dev`.**
   - Why: dev exercises the exact prod path (login → fetch → revoke → exec); kills the `.env.dev` file model; `mise run dev` keeps working since it sources `.env.dev` only if present and launcher-injected env flows through.
   - Dev has no SMTP/resend values (email is not a places capability); no other tooling exports (stitch token on demand only).
3. **Prod boot loader `docker/prod-entrypoint.mjs` + `Dockerfile` ENTRYPOINT, ported from santa's (Fastify/Node specifics identical: ESM, `node:child_process` spawn with signal forwarding, `fetch`-based Vault client, no extra deps).**
   - Why: zero new dependencies; `SECRET_MAP`/`REQUIRED_ENVS` ported to the places field map; `EMAIL_MODE`-style pinning does not apply (no email capability — required matrix is `APP_ORIGIN`, `SESSION_SECRET`, OIDC triple when enabled, `GOOGLE_PLACES_KEY`).
   - `compose.yaml` gains bootstrap-only env (`BAO_ROLE_ID`, `BAO_SECRET_ID`, `BAO_ADDR` default `http://openbao:8200`, `VAULT_KV_MOUNT`, `VAULT_PREFIX=places/prod`) on the `openbao_default` network; passthrough when no bootstrap is present keeps the current `.env` working until cutover.
4. **Preprod fetcher `.agents/skills/ops-preview/scripts/preprod-secrets.sh` ported from santa's, workflow gains `id-token: write` + `environment: preprod`.**
   - Why: same OIDC shape (`auth/github`, role `places-preprod`, audience `openbao`); runner reaches OpenBao as `http://openbao:8200` on the shared docker network; `PREPROD_ENV` repo secret deleted only after the OIDC path is green (owner action).
   - Structural block stays versioned in the script (production-like: `NODE_ENV=production`, `DEV_LOGIN=false`, `COOKIE_SECURE=true`, preprod `APP_ORIGIN`/ports per `hermes.yaml`).
5. **Cutover order: bootstrap first, verify, strip `.env` last; rollback is re-adding secrets to the env.**
   - Why: santa incident lesson — never strip the `.env` before the OpenBao path is verified end-to-end. Rollback needs no code change (passthrough fallback).

## Risks / Trade-offs

- [OpenBao down at boot takes prod down] → accepted (same as santa); mitigated by `restart: unless-stopped`, same-host OpenBao.
- [Passthrough fallback masks missing bootstrap] → cutover checklist in `tasks.md` makes bootstrap-verify-then-strip the order; preprod pins no fallback.
- [`github-app` scope unclear] → conditional sub-secret; asked in owner questions, defaults to absent.
- [SecretID expiry (30-day practice)] → launcher surfaces 403 with "report, don't improvise" guidance; rotation is Bao Operator overlap-safe procedure.

## Bao Operator prerequisites (explicit handoff, NOT this change)

1. Apply kit: `bash openbao/apps/places/bootstrap.sh` with root token (policies `places-{dev,preprod,prod}-policy`, AppRoles `places-dev`/`places-prod`, JWT role `places-preprod` on `auth/github`).
2. Verify live: both roles exist with `secret_id_ttl` 2592000, JWT role bound claims match repo + workflow ref.
3. Provision: dev pair → `~/.config/openbao/places-dev/{role_id,secret_id}` (0600, verify login); prod pair → `BAO_ROLE_ID`/`BAO_SECRET_ID` in Arcane prod `.env`; preprod: nothing.
4. Import values: `apps/places/import-secrets.sh` from dev/preprod/prod env sources; verify by field inventory only (names/locations/expiry, never values).
5. Post-cutover owner cleanup: delete `PREPROD_ENV` repo secret; strip secret-bearing values from Arcane prod `.env` after verification.

## Migration Plan

1. Merge spec → owner hands Bao prerequisites to Bao Operator → vault live, values imported, pairs placed.
2. Role B implements launcher + boot loader + preprod fetcher + docs (tasks.md), verified with `mise run check` and preprod OIDC run.
3. Cutover (owner, explicit order): set bootstrap in Arcane `.env`, verify prod boot from vault, then strip secret values from prod `.env`; delete `PREPROD_ENV` after OIDC green.
4. Rollback at any point: re-add secrets to the env file (passthrough), no code change.
