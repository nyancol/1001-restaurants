# Proposal

## Why

The UI footer carries no version or repo identity. Users and ops cannot tell at a glance which build is running, and there is no easy path from the app back to the source repository (nyancol/1001-restaurants#70).

## What Changes

- The footer (root layout in `web/src/App.tsx`, rendered on every route) gains two elements next to the existing app title:
  - the current app version, displayed as a muted `v<version>` label;
  - a link to the GitHub repository (`https://github.com/nyancol/1001-restaurants`), opening in a new tab.
- Version provenance is automatic: the Vite build reads the version from `package.json` (the same single source `release.yml` enforces against the `v*` tag) and injects it as a build-time environment variable (`import.meta.env.VITE_APP_VERSION`), following the existing `VITE_*` pattern used for `VITE_MAP_TILE_URL`.
- Graceful fallback: when the variable is absent (e.g. a raw dev server run without the injection), the footer renders `dev` instead of a version number — never an empty or broken element.
- New i18n keys for the footer version label / repo link aria-label in `en.ts` and `fr.ts`.
- No version bump and no tag: `package.json` version is consumed, not modified. The release contract (`release.yml` tag == `package.json` version on `v*` push) is left untouched.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `app-branding`: footer now also displays the running app version and a link to the source repository, with automatic version provenance and a dev-mode fallback.

## Impact

- Frontend only: `web/vite.config.ts` (inject `VITE_APP_VERSION` from `package.json`), `web/src/App.tsx` (footer rendering), `web/src/i18n/{en,fr}.ts` (strings).
- No backend, API, database, config, or deployment changes. The web bundle is already built from the same `package.json` as the server in the same Docker build stage, so the injected version always matches the deployed build and its release tag.
- Out of scope: build/commit SHA display, changelog links, theming or layout changes to the footer, any `/api/version` endpoint (the build-time injection makes one unnecessary), release pipeline changes.
