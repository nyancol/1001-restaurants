# Tasks

## 1. Build-time version injection

- [x] 1.1 In `web/vite.config.ts`, read the version from the repo-root `package.json` and inject it so the frontend can read `import.meta.env.VITE_APP_VERSION` (via `define` or `envPrefix`/`env` handling, matching the existing `VITE_MAP_TILE_URL` consumption pattern).
- [x] 1.2 Verify `npm run build:web` and `npm run dev:web` both produce the version value.

## 2. Footer rendering

- [x] 2.1 In `web/src/App.tsx`, extend the footer row with the `v<version>` label (or `dev` fallback when `VITE_APP_VERSION` is unset/empty) and the GitHub repo link (`target="_blank"`, `rel="noreferrer"`), styled with the existing muted footer treatment.
- [x] 2.2 Add i18n keys (`app.footer.*`) to `web/src/i18n/en.ts` and `web/src/i18n/fr.ts`; no hardcoded user-facing strings in the component.

## 3. Verification

- [x] 3.1 Footer shows version + repo link on all routes (`/`, `/map`, `/add`) and on mobile viewport.
- [x] 3.2 Simulate missing injection (unset the variable) → footer renders `dev`, no crash/empty state.
- [x] 3.3 `mise run check` green (typecheck, lint, format, tests).

## 4. Constraints

- [x] 4.1 No changes to `package.json` version, `release.yml`, backend, or API surface; no secrets or internal info rendered in the footer.
