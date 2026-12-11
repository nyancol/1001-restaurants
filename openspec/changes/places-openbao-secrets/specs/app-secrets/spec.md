# Spec Delta

## Purpose

Tier-segregated secret delivery for the places app: every secret-bearing value is fetched from OpenBao at process start into memory only, so no tier persists secrets in files, repo secrets, or chat logs, and a missing credential fails loudly instead of booting half-configured.

## ADDED Requirements

### Requirement: Per-source OpenBao layout per tier

The system SHALL source secrets from `secret/places/{dev,preprod,prod}/` with one sub-secret per source system: `app` (`app_origin`, `session_secret`), `pocketid/client_u2m` (`issuer`, `client_id`, `client_secret`), `google` (`api_key`), and optionally `github-app` (`app_id`, `private_key`, `installation_id`, `repo`) only when a GitHub integration is confirmed in scope.

#### Scenario: Dev fetches only its tier

- **WHEN** the dev launcher authenticates as the `places-dev` AppRole
- **THEN** it can read only `secret/places/dev/*` (plus shared `tooling/*`) and nothing from preprod or prod

#### Scenario: Prod fetches only its tier

- **WHEN** the container boot loader authenticates as the `places-prod` AppRole
- **THEN** it can read only `secret/places/prod/*` and nothing from dev or preprod

#### Scenario: Preprod CI fetches only its tier

- **WHEN** the preprod workflow authenticates via the `places-preprod` JWT role
- **THEN** it can read only `secret/places/preprod/*` and nothing from dev or prod

### Requirement: Fetch-into-memory with immediate revoke, never log values

The system SHALL hold secret values in process memory only: login, fetch all mapped values, revoke the token immediately, then exec the app; logs and error messages SHALL carry secret names and paths only, never values.

#### Scenario: Token revoked after fetch

- **WHEN** the launcher or boot loader has fetched all mapped values
- **THEN** it revokes its own token before execing the app, so the running process holds no live OpenBao token

#### Scenario: Values never logged

- **WHEN** a fetch fails or a required value is missing
- **THEN** the error names the missing variable and vault path (e.g. `SESSION_SECRET`, `secret/places/prod/app`) and contains no secret value

### Requirement: Fail-closed boot on missing credentials

The system SHALL refuse to boot when secret delivery is incomplete: a half bootstrap pair (only one of `BAO_ROLE_ID` / `BAO_SECRET_ID` set), an unreachable OpenBao, or a missing/empty required value aborts the boot with a clear error instead of starting half-configured.

#### Scenario: Half bootstrap pair aborts

- **WHEN** only one of `BAO_ROLE_ID` / `BAO_SECRET_ID` is set
- **THEN** the boot loader exits non-zero with an invalid-config error naming both variables

#### Scenario: Missing required value aborts

- **WHEN** OpenBao does not provide a required value (`APP_ORIGIN`, `SESSION_SECRET`, PocketID client triple when OIDC is enabled, `GOOGLE_PLACES_KEY` when geo features require it)
- **THEN** the boot fails with an error listing the missing names and vault paths

#### Scenario: No bootstrap keeps current file path

- **WHEN** neither `BAO_ROLE_ID` nor `BAO_SECRET_ID` is set (pre-cutover prod, preprod container, plain dev)
- **THEN** the entrypoint execs the wrapped command untouched and the app reads its container environment as today

### Requirement: Credential homes per tier

The system SHALL keep exactly one bootstrap credential per long-lived identity outside the vault: the `places-dev` pair as files `~/.config/openbao/places-dev/{role_id,secret_id}` (0600), the `places-prod` pair as `BAO_ROLE_ID` / `BAO_SECRET_ID` lines in the Arcane-managed prod `.env`; preprod SHALL store nothing (OIDC federation per run).

#### Scenario: Dev pair location

- **WHEN** the dev launcher starts
- **THEN** it reads the AppRole pair from `~/.config/openbao/places-dev/` and from nowhere else

#### Scenario: Preprod stores nothing

- **WHEN** the preprod workflow runs
- **THEN** it mints a fresh GitHub OIDC JWT per run and no long-lived preprod credential exists in the repo, the runner filesystem, or the workflow definition

### Requirement: Preprod assembles env from OpenBao via OIDC

The preprod CI job SHALL fetch `secret/places/preprod/*` over the shared docker network with a GitHub OIDC JWT (job-level `id-token: write`, `preprod` environment, audience `openbao`, role `places-preprod`) and assemble `.env.preprod` from those values plus a versioned structural block, replacing the `PREPROD_ENV` repo secret.

#### Scenario: OIDC fetch succeeds

- **WHEN** the preview job runs on the self-hosted runner with the `preprod` environment
- **THEN** it writes `.env.preprod` (0600) with secret-bearing values from OpenBao and structural values from the versioned template, and fails loudly naming any missing required key

#### Scenario: Fork PRs refused

- **WHEN** a pull request comes from a fork
- **THEN** the workflow refuses to deploy before any secret fetch, as today

### Requirement: Env contract stays versioned, secrets stay out

`.env.sample` SHALL remain the complete env contract documenting every variable the app reads; secret-bearing entries SHALL carry no real values, and structural entries (ports, hosts, `DATABASE_PATH`, `COOKIE_SECURE`, `DEV_LOGIN`, `TRUST_PROXY`, `APP_ORIGIN` shape, `OIDC_REDIRECT_URI` override, rate limits, OTEL block) SHALL stay versioned in the repo and out of the vault.

#### Scenario: Sample has no values

- **WHEN** a reviewer inspects `.env.sample` or scans the repo for secrets
- **THEN** no real credential value is present and each secret-bearing entry points at its OpenBao sub-secret
