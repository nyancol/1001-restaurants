# Tasks

> Role B only — runs after the spec PR carries `spec-ready` and the Bao Operator prerequisites in `design.md` are live. No vault writes, no prod contact, no version bump.

## 1. Dev launcher (Role B)

- [ ] 1.1 Add `with-places-dev` launcher spec (behavioral contract: AppRole login from `~/.config/openbao/places-dev/`, fetch `secret/places/dev/{app,pocketid/client_u2m,google}`, revoke token immediately, exec; structural dev constants `NODE_ENV=development PORT=3232 HOST=0.0.0.0 DATABASE_PATH=./data/app.db COOKIE_SECURE=false DEV_LOGIN=true TRUST_PROXY=true`; never create `.env*` files) and verify `with-places-dev mise run dev` boots with no `.env.dev` present.
- [ ] 1.2 Document launcher in README dev section + dev-env skill equivalent (no secret values in docs, names/paths only) and verify `mise run check` stays green.

## 2. Prod boot loader (Role B)

- [ ] 2.1 Port santa's `docker/prod-entrypoint.mjs` to places (`SECRET_MAP` → places field map, `REQUIRED_ENVS` → `APP_ORIGIN`, `SESSION_SECRET`, OIDC triple when enabled, `GOOGLE_PLACES_KEY`; `DEFAULT_PREFIX=places/prod`; half-pair fails closed; no bootstrap → passthrough exec) with unit tests for bootstrap states, missing-required failure, and value-free error messages; wire `Dockerfile` ENTRYPOINT.
- [ ] 2.2 Extend `compose.yaml` with bootstrap-only env (`BAO_ROLE_ID`, `BAO_SECRET_ID`, `BAO_ADDR`, `VAULT_KV_MOUNT`, `VAULT_PREFIX`) on the shared OpenBao network and verify container boots both ways (vault path with test role, passthrough without bootstrap).
- [ ] 2.3 Run `mise run check` (typecheck + lint + format:check + tests) green; attach CI + SAST links in the spec PR.

## 3. Preprod OIDC fetcher + workflow (Role B)

- [ ] 3.1 Add `.agents/skills/ops-preview/scripts/preprod-secrets.sh` for places (OIDC mint with audience `openbao`, login to `auth/github` role `places-preprod`, assemble `.env.preprod` 0600 from versioned structural block + `secret/places/preprod/*`, fail loudly naming missing keys, `BAO_ADDR` override for host-local testing).
- [ ] 3.2 Update `.github/workflows/preprod-preview.yml` (job-level `id-token: write`, `environment: preprod` on preview + teardown jobs, replace `PREPROD_ENV` staging step with the fetcher call; keep fork refusal) and verify a `preview`-labeled run assembles env from OpenBao and goes green.
- [ ] 3.3 Update ops-preview skill + `hermes.yaml` references from repo-secret model to OIDC model (docs only).

## 4. Env contract + docs (Role B)

- [ ] 4.1 Update `.env.sample` secret-sourcing notes (each secret-bearing entry points at its `secret/places/*` sub-secret; structural entries unchanged; no real values) and verify secret scan clean.
- [ ] 4.2 Update README (dev launcher, prod OpenBao path, preprod OIDC) and verify wording matches the frozen `app-secrets` spec.

## 5. Cutover readiness (owner actions, prepared not executed)

- [ ] 5.1 Prepare the cutover checklist as a PR comment (bootstrap first → verify prod boot from vault → strip prod `.env` secrets → delete `PREPROD_ENV` repo secret) and verify rollback path documented (re-add secrets to env = passthrough, no code change).
- [ ] 5.2 Confirm Bao Operator prerequisites from `design.md` are live (roles, policies, imports by field inventory) before marking Ready; report blockers as PR comments, never work around missing vault state.
