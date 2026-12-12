# Design

Port of secret-santa's feedback feature
(`src/feedback/{github-app.ts, routes.ts}`), adapted to places
conventions: Fastify module with a `registerFeedbackRoutes(app, deps)`
factory, config through `src/config.ts` `loadConfig`, i18n through
`web/src/i18n`, issues targeted at the vault-provided repo.
Design credit: the typed-form + fail-closed + rate-limit shape
originates in secret-santa's implementation.

## Decisions

### D1 - One endpoint, `POST /api/v1/feedback` (session-only)

The existing `onRequest` guard in `src/app.ts` already requires a
session for every `/api/v1/*` path and accepts M2M Bearer tokens on
`/api/v1/places*` only. Registering the route as `/api/v1/feedback`
gets the auth requirement for free: browsers with a session pass, M2M
callers get 401/403, anonymous gets 401. No new guard code, no
allowlist entry (it must not be public). `req.userId` is set by the
guard and is the sole reporter identity.

The route takes `config` plus an optional `fetchFn` (test seam, same
as `googleFetch` for `registerGoogleRoutes`), so route tests inject a
fake GitHub transport without network or credentials.

### D2 - Request/response contract

Request body (JSON):

```
{
  "type": "bug" | "idea",       // required
  "title": string,              // required, trimmed, <= 140 chars
  // bug only:
  "observed": string,           // required, trimmed, <= 1000
  "expected": string,           // required, trimmed, <= 1000
  "repro": string,              // required, trimmed, <= 1000
  // idea only:
  "problem": string,            // required, trimmed, <= 1000
  "done": string                // required, trimmed, <= 1000
}```

Response codes: `201 { number, url }` on success; `401`
unauthenticated (guard); `422 { error: "validation_error" }` on
unknown type, missing/empty/over-length fields (invalid values are
rejected, not truncated - matches secret-santa's `clean()` semantics);
`429` from the rate limiter; `503`
`{ error: "feedback_not_configured" }` when `config.feedbackEnabled`
is false (defensive — D6 hard-requires the creds at boot, so this
branch is unreachable after a successful boot and kept fail-closed
for unexpected request-time states); `500 { error: "internal_error" }`
when GitHub creation
fails (logged with issue-less context, never with tokens).

### D3 - Rate limiting

In-memory limiter inside the route module: 5 submissions per user id
per rolling minute (keyed on `userId`; anonymous requests are already
401). Rationale: the endpoint calls a third-party API and creates
public artifacts; abuse must not burn the App's API budget.
In-memory is accepted over a shared store because one app instance
serves all traffic and a restart losing the window is harmless
(guard, not quota).

### D4 - GitHub App client (github-app.ts)

Verbatim port of secret-santa's module with names kept:

- `mintAppJwt(appId, privateKeyPem)`: `jose` `SignJWT` (RS256, iss =
  app id, exp 9 min, iat -60 s). Private keys from GitHub are PKCS#1
  (`BEGIN RSA PRIVATE KEY`); `jose` needs PKCS#8, so a
  `createPrivateKey` -> `export({ type: "pkcs8" })` conversion
  precedes `importPKCS8`. Keys already in PKCS#8 pass through
  unchanged.
- `getInstallationToken(creds, fetchFn, timeoutMs = 7000)`: `POST
  /app/installations/{id}/access_tokens` with the App JWT,
  `AbortController` timeout. Returns the token or throws.
- `createGithubIssue(creds, input, fetchFn, timeoutMs,
  tokenOverride?)`: `POST /repos/{owner}/{repo}/issues` with
  title/body/labels; validates the response payload (`number`,
  `html_url`).
- `buildBugBody`, `buildFeatureBody`, `buildReporter`: Markdown
  templates, see D5.

Secret hygiene: tokens and keys exist only as locals and request
headers; the module logs nothing; the routes module logs
`{ issueNumber, type }` on success and `{ err }` on failure (Fastify
serializer redacts header values, and no token is ever placed on
`err`).

### D5 - Issue title, body, labels

Title: `[bug] <title>` for bug reports, `[idea] <title>` for ideas
(secret-santa used `[feat]` for ideas; places renames the prefix to
`[idea]` to match the user-facing wording).

Labels: bug -> `bug, needs-discussion`; idea ->
`enhancement, needs-discussion` (secret-santa's set, unchanged). If a
label does not exist on the target repo, GitHub either creates it or
drops it depending on the App's permissions - the spec requires only
that the server sends them; label provisioning on the repo is an ops
follow-up (reflected in Out of Scope).

Body - bug:

```markdown
## Observed behavior
<observed>

## Expected behavior
<expected>

## Reproduction steps
<repro>

---
### Reporter


- user: <display name, falling back to user id>
- app version: <server package.json version>
- at: <ISO timestamp>
```

Body - idea: `## Problem` / `<problem>` / `## Done looks like` /
`<done>`, then the same reporter block.

App version in the issue body: the **server** runtime version (root
`package.json`, same value the OpenAPI info block already reports).
Reusing the web build's `VITE_APP_VERSION` was rejected: the client
value describes the bundle, can be stale or spoofed, and the server
version is what ops needs to reproduce a bug against a deployment.
The footer keeps serving users; the issue keeps serving ops.

### D6 - Config wiring (the one real gap)

Today nothing in `src/` reads `FEEDBACK_GITHUB_*`: the prod boot
loader's `SECRET_MAP` maps the vault record to the four env names,
preprod passes them through `compose.preprod.yaml`, and the dev
launcher injects them - but `AppConfig` has no fields. The change
adds:

```ts
feedbackGithubAppId: string;          // FEEDBACK_GITHUB_APP_ID
feedbackGithubPrivateKey: string;     // FEEDBACK_GITHUB_PRIVATE_KEY
feedbackGithubInstallationId: string; // FEEDBACK_GITHUB_INSTALLATION_ID
feedbackGithubRepo: string;           // FEEDBACK_GITHUB_REPO
feedbackEnabled: boolean;             // computed
```
(all default to empty string; `feedbackEnabled` computed from the four)

Semantics (**revised per owner decision, binding**: the GitHub App is
a hard requirement — same fail-closed behavior as OIDC/GOOGLE_PLACES_KEY):

- All four unset/empty: boot failure — `throw new Error("Invalid
  config: FEEDBACK_GITHUB_* must be set together (app id, private key,
  installation id, repo).")`. The app does not start without creds;
  local dev requires the `with-places-dev` launcher (or equivalent env)
  as for every other integration secret.
- All four set: `feedbackEnabled: true` (always the case after a
  successful boot).
- Partial set: boot failure — same `Invalid config: FEEDBACK_GITHUB_*`
  error. A half-configured integration is a
  misconfiguration, not a degraded mode - same fail-closed-on-shape
  pattern as the existing OIDC/APP_ORIGIN checks.
- `FEEDBACK_GITHUB_REPO` must look like `owner/name` when set (one
  `/`, two non-empty halves) - validated in `loadConfig` with the
  same `Invalid config:` wording, because a wrong repo value would
  otherwise only surface as a GitHub 404 at first submit.
- Secret values never appear in the error messages (names only,
  matching the existing `Invalid config:` pattern).

### D7 - Behavior per tier when creds are absent

**Revised per owner decision (binding): the GitHub App is a hard
requirement.** `loadConfig` fails the boot when any of the four
`FEEDBACK_GITHUB_*` variables is unset, and the prod boot loader
treats `github-app` as required (`OPTIONAL_SUBS` empty, the four vars
in `REQUIRED_ENVS`) — a vault-mode boot without the record fails
closed.

- **Dev**: without the `with-places-dev` launcher (no vault values),
  the app fails to boot with `Invalid config: FEEDBACK_GITHUB_*` —
  the same experience as booting without other integration secrets.
  With the launcher, everything works end-to-end.
- **Preprod**: creds arrive via env assembly; if the vault record is
  missing or partial, preprod fails the boot (via the app's
  `Invalid config:` check) instead of serving a degraded feature.
- **Prod**: same hard requirement — the loader aborts before exec
  when the vault record is missing, empty, or a 404. The 503
  `feedback_not_configured` contract in D2 remains only as a
  defensive branch for unexpected request-time states; it is not
  reachable after a successful boot.
- Other plumbing (vault layout, dev launcher, preprod env assembly)
  is otherwise untouched: this change consumes what they already deliver.

### D8 - UI entry point and dialog

Entry (**revised per owner decision, binding**: moved from the
UserMenu dropdown): a "Send feedback" button in the `AppFooter`
(`web/src/components/AppFooter.tsx`), next to the version + repo
link. The footer renders on every page for every user, which also
resolves the single-user gap of the menu entry (the UserMenu dropdown
collapses to a bare avatar when only one user exists). The session
prerequisite is enforced by the API at submit time; the dialog's
error states surface it without exposing internals.

Flow: the footer button opens a modal dialog
(`web/src/components/FeedbackDialog.tsx`) with:

1. A Bug / Idea segmented toggle (default Bug).
2. Fields per type: bug -> Observed, Expected, Reproduction steps
   (textareas); idea -> Problem, "Done looks like" (textareas); all
   share a Title input. Client-side mirrors of the server caps
   (140 / 1000) with visible counters; submit disabled while invalid
   or in flight.
3. Submit -> `POST /api/v1/feedback`; success state shows the issue
   link (`url`) and a close action; the dialog resets on reopen.
4. Error states map 1:1 to API codes: 422 field-level validation
   messages; 429 a "too many submissions, try again in a minute"
   message; 503 a "feedback is not available right now" notice;
   500/5xx a generic "submission failed, try again" notice. None of
   the error messages reveal configuration or network internals.

i18n: every string through the existing `LanguageContext`
dictionaries (`web/src/i18n/en.ts`, `fr.ts`), namespaced `feedback.*`.
Both locales ship in this change - no English-only strings (the
localization capability requires it).

Theming: the dialog uses the existing theme tokens and
`ConfirmDialog`-style structure so both light and retro themes
render it correctly (theme-contract test extended if needed).

### D9 - Test plan

- `tests/feedback-github-app.test.ts`: JWT header/claims shape;
  PKCS#1 -> PKCS#8 conversion accepts a generated RSA key pair;
  token minting and issue creation hit the expected URLs with
  expected headers/payload; timeout aborts; non-2xx responses throw;
  payload validation throws.
- `tests/feedback.test.ts`: `buildApp` with injected `config` + fake
  `fetchFn`: 401 without session; 503 via the defensive branch (config
  injected with feedback disabled — not reachable through `loadConfig`); 422 on bad
  type/missing/over-length fields; 201 with issue number/url; issue
  payload carries correct title prefix, labels, body sections,
  reporter name/version; rate limit returns 429 on the 6th call
  within a minute; fake fetch receives an Authorization header while
  captured logs contain no token or key material.
- `web/src/components/FeedbackDialog.test.tsx` (or colocated):
  renders all fields per type, client-side validation messages,
  submit-disabled state, success state with link, each error state.
- Config: partial `FEEDBACK_GITHUB_*` (some but not all of the four)
  throws the `Invalid config:` error; all four set yields
  `feedbackEnabled: true`; all empty yields `false`.
- Coverage gate unchanged: `mise run check` (typecheck, lint,
  format:check, `vitest run --coverage`); new tests must keep the
  thresholds green.

## Risks / Trade-offs

- GitHub round-trip on the request path (up to ~7 s worst case) -
  accepted; secret-santa ships the same and the UI disables submit
  while in flight.
- Rate limiter resets on restart - accepted (D3).
- Label provisioning on the target repo is manual - issues still
  land; ops can add labels anytime.
