# Design

## Version provenance — decision

**Chosen: build-time injection from `package.json` via Vite.**

Alternatives considered:

1. *Hand-maintained constant* — rejected: violates the automatic-provenance requirement; drifts on every release.
2. *Runtime `/api/version` endpoint* — rejected: the server already reads `package.json` at runtime (`packageVersion()` in `src/app.ts`, used for OpenAPI info and OTEL service version), but the SPA is a static bundle served by the same process from the same image, so a network round trip buys no accuracy over build-time injection while adding a new public API surface, auth-exemption entry, and a fetch/loading state in the footer — more moving parts than a footer element needs.
3. *Git tag / SHA injected by CI* — rejected: couples the frontend build to the release workflow; `package.json` version is the canonical source `release.yml` already validates (`tag == package.json` on `v*` push), so injecting it directly inherits that guarantee for free.

**Flow:** `package.json` `version` → read by `web/vite.config.ts` at build time (Node context, same file Docker build copies before `npm run build`) → `define`-injected as `import.meta.env.VITE_APP_VERSION` (or an equivalent compile-time global) → footer renders it.

**Why this always matches the deployed build:** the Docker image builds the web bundle and the server in one stage from one `package.json`; `release.yml` refuses a `v*` tag that differs from `package.json`, and promotes the release commit to `production`, which Arcane syncs and deploys. So footer version == deployed tag, with no runtime lookup.

The injection uses the existing web pattern `import.meta.env.VITE_*` (see `VITE_MAP_TILE_URL` in `web/src/components/MapView.tsx`); dev (`npm run dev:web`) gets the same value because `vite.config.ts` also runs the injection in dev mode.

## UI design

- Location: the existing footer in `web/src/App.tsx` — the root layout renders it once, so the version + link appear on every page (`/`, `/map`, `/add`) and on mobile layouts automatically. No per-page work.
- Rendering: a muted `v<version>` label plus a repo link ("GitHub" with a repo aria-label) in the footer's existing flex row, styled with the current `text-muted` treatment; small, non-intrusive, no layout shift.
- Link: `https://github.com/nyancol/1001-restaurants`, `target="_blank"`, `rel="noreferrer"`; public URL, safe to hardcode as a constant (it is not environment-dependent).
- i18n: new keys (e.g. `app.footer.version` label usage / `app.footer.repo`) in `en.ts` and `fr.ts`, following the existing `app.*` naming.

## Fallback

- If `import.meta.env.VITE_APP_VERSION` is undefined or empty (e.g. someone runs the web build without the injection), the footer renders the literal string `dev` in place of a version number. The footer element never renders an empty placeholder or crashes.

## Constraints honored

- No secrets, no internal URLs, no environment names in the footer — only the version string and the public repo URL.
- No `package.json` version bump, no `v*` tag, no `release.yml` change.
