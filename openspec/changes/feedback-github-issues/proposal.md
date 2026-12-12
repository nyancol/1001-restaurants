# Proposal

## Why

Users who spot a bug or have an idea while using the app have no in-app path to report it — they would have to find the repo and file an issue manually (issue #74). Secret-santa already ships this feature behind its GitHub App (`src/feedback/{github-app.ts, routes.ts}`); places ports the same design so both apps share one feedback shape, one rate-limit story, and one fail-closed posture. The GitHub App credential set is already provisioned in OpenBao (`secret/<env>/github-app` mapped to `FEEDBACK_GITHUB_*`) and already fetched as config plumbing by the dev launcher, preprod env assembly, and the prod boot loader — this change makes it consumed instead of merely plumbed.

## What Changes

- New server module `src/feedback/` (`github-app.ts`, `routes.ts`), adapted from secret-santa: GitHub App JWT minting (`jose`, PKCS#1 to PKCS#8 conversion), installation-token minting with a 7 s timeout, issue creation with labels, and typed Markdown issue bodies (bug: Observed/Expected/Repro; idea: Problem/Done looks like) with a reporter block (display name from `users`, user id, server app version, timestamp). Secret values are never logged or returned.
- New route `POST /api/v1/feedback` registered in `src/app.ts` via `registerFeedbackRoutes(app, { config, fetchFn? })`. Session-only (the existing `/api/v1/*` guard applies — M2M Bearer is rejected because the path is not under `/api/v1/places*`), rate-limited 5 submissions/min/user (in-memory), field-length-capped, `503 feedback_not_configured` as a defensive branch for unexpected request-time states (missing creds fail the boot instead — see config bullet), `422` on shape/length violations, `201 { number, url }` on success.
- Config wiring in `src/config.ts`: `FEEDBACK_GITHUB_APP_ID`, `FEEDBACK_GITHUB_PRIVATE_KEY`, `FEEDBACK_GITHUB_INSTALLATION_ID`, `FEEDBACK_GITHUB_REPO` fields plus a computed `feedbackEnabled`. Per owner decision (binding, revised during implementation): the GitHub App credential set is a **hard requirement** — absence or a partial set fails the boot with the existing `Invalid config:` pattern (same fail-closed shape as OIDC); `FEEDBACK_GITHUB_REPO` must look like `owner/name`. Issue target repo is always the vault value — never hardcoded.
- Prod boot loader (`docker/prod-entrypoint.mjs`): `github-app` is removed from `OPTIONAL_SUBS` and the four `FEEDBACK_GITHUB_*` vars are added to `REQUIRED_ENVS`, so a vault-mode prod boot without the GitHub App record fails closed. Stale comments in `compose.preprod.yaml` and `.env.sample` updated to match (comment-only, no values).
- UI entry point in `web/src`: a "Send feedback" button in the `AppFooter` (owner decision, revised during implementation: moved from the UserMenu dropdown — the footer renders on every page for every user, which also resolves the single-user gap) opening a modal dialog with a Bug/Idea toggle, the typed fields per type, inline validation, a success state linking the created issue, and error states for 422/429/503/500. All strings via the existing `web/src/i18n` pattern (`en.ts` + `fr.ts`).
- Ops plumbing already in place and intentionally unchanged this change: the vault record `secret/<env>/github-app` mapping to `FEEDBACK_GITHUB_*` exists in the dev launcher, preprod env assembly (`compose.preprod.yaml` pass-through), and the prod boot loader `SECRET_MAP` (github-app stays in `OPTIONAL_SUBS`; rationale in design.md).

## Capabilities

### New Capabilities

- `feedback`: How authenticated users submit ideas and bug reports from the UI, how the server creates the corresponding GitHub issue through the provisioned GitHub App, the API surface and its auth/rate-limit/validation contract, config wiring and fail-closed behavior when creds are absent, issue templates and labels, and the UI form states.

### Modified Capabilities

- None — `auth`, `places`, `users`, `localization` and the other capabilities keep their requirements; the route is added under the existing `/api/v1` session guard and the dialog reuses the existing i18n machinery.

## Impact

- **API**: one new authenticated endpoint under `/api/v1`; no existing endpoint, schema, or pagination contract changes.
- **Server**: one new module plus one registration line in `src/app.ts`; `src/config.ts` gains the optional `FEEDBACK_GITHUB_*` fields and one validation block; `package.json` gains the `jose` dependency (same library secret-santa uses).
- **UI**: one new `AppFooter` button and dialog; the version reporting (`VITE_APP_VERSION` footer) is reused as-is for the web build — the app version carried in the issue body is the **server** runtime version (same root `package.json`), which is authoritative for what is deployed.
- **Ops/secrets**: the vault record gains a consumer. Per the owner's revised decision the GitHub App is hard-required: tiers without creds fail the boot instead of degrading to a 503; the 503 `feedback_not_configured` response remains only as a defensive branch. Presence/shape only — no secret value is ever printed, committed, or pasted.
- **Risks**: GitHub API unavailability or app misconfiguration surfaces as 500/503 on submit (recoverable by retry / ops fix); the in-memory rate limiter resets on restart (accepted — it is an anti-spam guard, not a quota).
- **Release**: no version bump and no tag in this change; release happens after implement + merge per workflow.

## Out of Scope

- Comment threading or any UI for reading/replying to issues — submission is one-way into GitHub.
- Issue sync-back into the app (no status badges, no "my reports" list, no closing feedback loop in-app).
- Anonymous submissions — authentication is a hard requirement.
- Attachments or screenshot uploads (reporters paste links into the repro field).
- Label creation/management on the target repo — labels are assumed to exist or GitHub applies them loosely (issues still land unlabeled; see design.md).
- Editing, deleting, or commenting on previously created issues from the app.
- Per-locale issue routing, spam filtering beyond the rate limit, and CAPTCHA.
- Any change to the vault layout, the dev launcher, preprod env assembly, or the prod boot loader plumbing.
- Prod data, prod volumes, any `.env` file values, and the unrelated active workspace `feat/48-enhance-adding-place`.
- Version bump / tag / release notes for this change.
