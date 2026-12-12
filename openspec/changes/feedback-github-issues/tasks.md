# Tasks

## 1. Server module (src/feedback/)

- [ ] 1.1 Add `jose` to `package.json` dependencies (same
      library secret-santa uses).
- [ ] 1.2 Create `src/feedback/github-app.ts` ported from
      secret-santa's `src/feedback/github-app.ts`: `mintAppJwt`,
      `getInstallationToken` (7 s `AbortController` timeout),
      `createGithubIssue`, `buildBugBody`, `buildFeatureBody`,
      `buildReporter` (see design.md D4/D5 for the places
      deltas: `[idea]` title prefix, server runtime version).
- [ ] 1.3 Create `src/feedback/routes.ts` with
      `registerFeedbackRoutes(app, { config, fetchFn? })`: one
      `POST /api/v1/feedback` route with the D2 contract, the
      D3 in-memory rate limiter (5/min/user), the `clean()`
      validation helper, the 503 `feedback_not_configured`
      branch, the 422/201/500 branches, and the D5 body/title/
      label assembly (reporter display name looked up from
      `users` via the `sqlite` decoration).
- [ ] 1.4 Register the module in `src/app.ts`: add
      `registerFeedbackRoutes(app, { config,
      fetchFn: opts.feedbackFetch })` next to the other
      registrations and a `feedbackFetch?: FetchFn` field on
      `BuildOptions` (test seam).

## 2. Config wiring (src/config.ts)

- [ ] 2.1 Add the four optional fields and
      `feedbackEnabled` to the `AppConfig` interface and the
      returned object (design.md D6).
- [ ] 2.2 Add the validation blocks to `loadConfig`:
      the hard-requirement boot failure when any of the four
      `FEEDBACK_GITHUB_*` vars is unset (revised per owner decision:
      absent or partial both fail the boot) and the `owner/name` shape
      check on `FEEDBACK_GITHUB_REPO`, both using the
      existing `Invalid config:` message pattern.
- [ ] 2.3 Update the prod boot loader
      (`docker/prod-entrypoint.mjs`): remove `github-app` from
      `OPTIONAL_SUBS` and add the four `FEEDBACK_GITHUB_*` vars to
      `REQUIRED_ENVS` so a vault-mode boot without the record fails
      closed; refresh the stale comments in `compose.preprod.yaml` and
      `.env.sample` (comment-only).

## 3. UI (web/src)

- [ ] 3.1 Add the `feedback.*` i18n keys to
      `web/src/i18n/en.ts` and `web/src/i18n/fr.ts` (dialog
      title, type toggle, field labels, counters, submit,
      success, and all four error-state messages).
- [ ] 3.2 Create `web/src/components/FeedbackDialog.tsx`: the
      modal with Bug/Idea toggle, typed fields, client-side
      caps (140/1000) with counters, submit/in-flight state,
      success state with issue link, and the 422/429/503/500
      error states (design.md D8).
- [ ] 3.3 Add the "Send feedback" button to
      `web/src/components/AppFooter.tsx` (revised per owner decision:
      entry moved from the UserMenu dropdown — the footer renders on
      every page for every user, resolving the single-user gap)
      opening the dialog; the UserMenu carries no feedback item.
- [ ] 3.4 Verify both themes render the dialog correctly;
      extend the theme-contract test only if a new token is
      needed.

## 4. Tests

- [ ] 4.1 `tests/feedback-github-app.test.ts` unit tests
      (JWT shape, key conversion, URLs/headers/payloads,
      timeout, error paths).
- [ ] 4.2 `tests/feedback.test.ts` route tests (auth, 503,
      422, 429, 201, payload/labels/reporter,
      no-secret-in-logs assertion).
- [ ] 4.3 `FeedbackDialog` component test (fields,
      validation, success, error states).
- [ ] 4.4 `loadConfig` tests for the D6 semantics
      (any unset or partial set throws `Invalid config:
      FEEDBACK_GITHUB_*`, all-set yields `feedbackEnabled: true`,
      repo shape rejected) and prod loader tests for the
      github-app hard requirement (empty block and 404 both fail
      closed, naming the variables).

## 5. Verification and PR hygiene

- [ ] 5.1 `mise run check` green (typecheck, lint,
      format:check, coverage-gated tests).
- [ ] 5.2 Update `web/src/vite-config.test.ts` only if the
      version plumbing is touched (it should not be).
- [ ] 5.3 Confirm no secret value appears in any committed
      file, test fixture, or log assertion (presence/shape
      only).
- [ ] 5.4 No version bump, no tag, no release note in this
      change (release happens after implement + merge).