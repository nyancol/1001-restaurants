# feedback delta (new capability)

## ADDED Requirements

### Requirement: Authenticated feedback submission endpoint
The server SHALL expose `POST /api/v1/feedback` under the existing
`/api/v1/*` session guard. Requests without a session SHALL be
rejected with 401; service (M2M Bearer) principals SHALL NOT be
accepted on this endpoint.

#### Scenario: Anonymous submission is rejected
- **WHEN** a request without a valid session cookie is sent to
  `POST /api/v1/feedback`
- **THEN** the server responds 401 and creates no GitHub issue

#### Scenario: Service principal is rejected
- **WHEN** a M2M Bearer token authenticates a request to
  `POST /api/v1/feedback`
- **THEN** the endpoint is not treated as a places-bearer path:
  the request proceeds through the session guard and fails with 401
  when no session is present

### Requirement: Typed feedback forms with length caps
The endpoint SHALL accept a body with `type` of `bug` or `idea` and a
`title` of at most 140 characters (trimmed). Bug reports SHALL require
`observed`, `expected`, and `repro`; ideas SHALL require `problem` and
`done`. Every text field SHALL be at most 1000 characters (trimmed).
Values that are missing, empty, over length, or of the wrong shape
SHALL be rejected with 422 and are never truncated.

#### Scenario: Valid bug report
- **WHEN** an authenticated user submits `type: "bug"` with a title
  and observed/expected/repro fields within the caps
- **THEN** the server responds 201 with `{ number, url }` identifying
  the created GitHub issue

#### Scenario: Valid idea submission
- **WHEN** an authenticated user submits `type: "idea"` with a title
  and problem/done fields within the caps
- **THEN** the server responds 201 with `{ number, url }`

#### Scenario: Over-length or missing field
- **WHEN** any required field is missing, empty, or exceeds its cap
- **THEN** the server responds 422 `{ error: "validation_error" }`
  without creating an issue

### Requirement: Submission rate limiting
The endpoint SHALL limit submissions to 5 per user per rolling minute.
A request beyond the limit SHALL be rejected with 429 without calling
the GitHub API.

#### Scenario: Sixth submission within a minute
- **WHEN** the same session submits 6 times within one rolling minute
- **THEN** the sixth request responds 429 and no issue is created for
  it

### Requirement: Issue creation through the GitHub App
When credentials are present, the server SHALL mint a GitHub App JWT
(`jose`, RS256, with PKCS#1 to PKCS#8 key conversion), mint an
installation access token with a 7 second timeout, and create an issue
in the repository named by the vault-provided `FEEDBACK_GITHUB_REPO`
(never hardcoded). Secret values SHALL never be logged or included in
any response.

#### Scenario: Successful issue creation
- **WHEN** a valid submission is processed while credentials are
  configured
- **THEN** the created issue carries the `[bug]` or `[idea]` title
  prefix, the labels `bug`/`needs-discussion` or
  `enhancement`/`needs-discussion`, a Markdown body with the typed
  sections (Observed/Expected/Repro or Problem/Done looks like), and
  a reporter block with the user's display name (falling back to user
  id), the server runtime app version, and a timestamp
- **AND** the server responds 201 with the issue number and URL

#### Scenario: GitHub failure
- **WHEN** the GitHub API call fails or times out
- **THEN** the server responds 500 `{ error: "internal_error" }`,
  logs the failure without secrets, and creates no partial artifact

### Requirement: Fail-closed boot when not configured (hard requirement)
The four `FEEDBACK_GITHUB_*` variables SHALL be a hard requirement
(revised per owner decision): a boot with them unset or partially set
SHALL fail with the existing `Invalid config: FEEDBACK_GITHUB_*`
pattern, and `FEEDBACK_GITHUB_REPO` SHALL look like `owner/name`.
The prod boot loader SHALL treat the vault record `github-app` as
required, not optional.

#### Scenario: Dev without vault credentials
- **WHEN** the app runs without GitHub App credentials
- **THEN** the boot fails with `Invalid config: FEEDBACK_GITHUB_*`
  and no requests are served

#### Scenario: Partially configured credentials
- **WHEN** the environment sets some but not all of the four
  `FEEDBACK_GITHUB_*` variables
- **THEN** the boot fails with an `Invalid config: FEEDBACK_GITHUB_*`
  error naming the requirement to set them together

#### Scenario: Prod vault record missing
- **WHEN** a vault-mode prod boot finds no `github-app` record (404)
  or an empty one
- **THEN** the boot loader aborts, naming the missing variables and
  leaking no secret values

### Requirement: Request-time not-configured contract
`POST /api/v1/feedback` SHALL respond 503
`{ error: "feedback_not_configured" }` only as a defensive branch when
feedback is somehow disabled at request time — never because config is
missing, since a boot with missing config cannot serve requests at all.

#### Scenario: Defensive branch
- **WHEN** a request reaches the feedback route while
  `config.feedbackEnabled` is false
- **THEN** the server responds 503 `feedback_not_configured` and
  creates no issue

### Requirement: UI feedback entry point and dialog
The web UI SHALL offer a "Send feedback" button in the `AppFooter`
(next to the version + repo link; owner decision — moved from the
UserMenu dropdown, the footer renders on every page for every user)
opening a modal dialog with a
Bug/Idea toggle, the typed fields, client-side length caps mirroring
the API (140/1000), a success state linking the created issue, and
error states for 422, 429, 503, and 5xx. All strings SHALL come from
the i18n dictionaries in English and French.

#### Scenario: Successful submission from the UI
- **WHEN** an authenticated user completes the bug form and submits
- **THEN** the dialog shows a success state with a link to the
  created GitHub issue

#### Scenario: Feedback unavailable
- **WHEN** the server responds 503 `feedback_not_configured`
- **THEN** the dialog shows a not-available notice without exposing
  configuration or network details
