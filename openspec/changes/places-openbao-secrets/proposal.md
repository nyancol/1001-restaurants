# Proposal

## Why

Places secrets (session secret, PocketID OIDC client, Google Places key) currently travel as file copies: `.env.dev` on developer machines, the `PREPROD_ENV` GitHub repo secret staged into `.env.preprod` by CI, and the Arcane-managed prod `.env`. Every copy is a leak and rotation liability, and stripping any of them is guesswork without a declared delivery contract. Secret-santa already solved this with the App Factory standard (AppRole for dev/prod, GitHub OIDC JWT federation for preprod CI, per-source sub-secrets, fetch-into-memory + immediate revoke, fail closed). Places follows the same shape so both apps share one trust model, one rotation practice, and one Bao Operator handoff.

## What Changes

- Freeze the places secret-delivery contract for all three tiers: OpenBao `secret/places/{dev,preprod,prod}/` per-source layout (`app`, `pocketid/client_u2m`, `google`, optional `github-app`); `places-dev` / `places-prod` AppRoles and a `places-preprod` JWT role; per-tier policies; credential homes (dev pair in `~/.config/openbao/places-dev/`, prod pair in the Arcane prod `.env`, nothing stored for preprod).
- Dev path: a `with-places-dev` launcher (AppRole login → fetch → revoke token immediately → exec) replaces the `.env.dev` file model; `mise run dev` keeps working because launcher-injected env flows through untouched.
- Prod path: a container boot loader (same semantics as santa's `docker/prod-entrypoint.mjs`: fetch `secret/places/prod/*` at start into process memory only, revoke, exec, fail closed) so the Arcane prod `.env` carries only the bootstrap pair plus structural overrides.
- Preprod path: CI assembles `.env.preprod` from `secret/places/preprod/*` via OIDC federation (job-level `id-token: write`, `preprod` environment, runner reaching OpenBao over the shared docker network), replacing the `PREPROD_ENV` repo secret.
- `.env.sample` stays the full env contract: secret-bearing entries documented but value-free, structural entries unchanged.
- Bao Operator handoff enumerated explicitly (kit scaffold under `openbao/apps/places/`, bootstrap, provision, import) — the places agent performs no vault writes.

## Capabilities

### New Capabilities

- `app-secrets`: How the places deployment receives its secrets per tier — OpenBao layout, AppRole/JWT roles, policies, credential homes, launcher/boot-loader behavior, required/optional key matrix, fail-closed boot, CI assembly of `.env.preprod`, cutover/rollback behaviour.

### Modified Capabilities

- None — `auth`, `places`, `ops-lifecycle` and the other capabilities keep their requirements; this change only decides where env values come from before `src/config.ts` validates them.

## Impact

- **Ops (primary)**: OpenBao-side prerequisites (`places-dev`/`places-prod` AppRoles + policies, `places-preprod` JWT role, `secret/places/*` records, credential placement, value import) are **Bao Operator / owner actions, listed out-of-scope below**; the places agent never touches the vault, prod, or Arcane.
- **Container image / compose**: gains a boot loader entrypoint plus bootstrap-only env (santa pattern); preprod keeps the file model (CI-assembled `.env.preprod`).
- **Docs**: README dev/prod sections, `.env.sample` secret-sourcing notes, ops-preview skill references updated to the new model.
- **Telemetry**: untouched — OTEL endpoint stays a structural value; no telemetry requirement attached.
- **Risks**: OpenBao unavailability at boot now fails prod boot — accepted trade-off, same as santa, mitigated by `restart: unless-stopped` and OpenBao living on the same host. The passthrough fallback (no bootstrap → app env untouched) keeps the current `.env` working until cutover; cutover order (bootstrap first, strip `.env` last, verify between steps) is the mitigation.

## Out of Scope

- All OpenBao vault writes: kit apply (`bootstrap.sh`), credential provisioning (dev/prod pairs), secret value import (`import-secrets.sh`), rotation — Bao Operator work, named as prerequisites in `design.md`.
- Prod data, prod volumes, the Arcane-managed prod `.env` contents — never touched by the agent; stripping secret values from it is owner-managed cleanup after verification.
- Any `src/` behavior change beyond secret delivery (config validation rules, auth flows, Google masks, rate limits).
- Version bump / release notes for this change (release workflow contract: no version bump in feature changes).
- The unrelated active workspace `feat/48-enhance-adding-place` — untouched.
