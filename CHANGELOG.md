# Changelog

All notable changes to this project are documented here, following
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and
[Semantic Versioning](https://semver.org/).
Releases are cut by pushing a `v*` tag — see `.github/workflows/release.yml`.

## [Unreleased]

## [0.5.0] - 2026-12-26

### Added

- Phone tag search: autocomplete suggestions in the filter sheet while typing, without creating tags (#81).
- Backup: app-consistent SQLite snapshot endpoint for zerobyte (#78).

### Changed

- Release: a pushed release commit is promoted to the production branch for deploys (#80).

### Fixed

- Phone filter sheet: tag heading now reads "Tags" instead of "Tags & vibe" (#82).
- Add place: removed the redundant name pill above the search box (#79).

## [0.4.0] - 2026-12-12

### Added

- Feedback: authenticated users submit ideas/bugs from the footer; the server creates GitHub issues via the OpenBao-provisioned GitHub App (fail-closed config, rate-limited) (#74).

### Fixed

- Ops: preprod fetcher now carries multi-line vault values (PEM) intact instead of truncating to the first line.

## [0.3.0] - 2026-12-12

### Added

- App footer shows the running app version and a link to the GitHub repository; version is injected at build time from `package.json` so it always matches the deployed tag (#70).

## [0.2.0] - 2026-12-11

### Added

- All secrets load from OpenBao at boot — AppRole for dev/prod, OIDC JWT federation for preprod CI; fail-closed on missing required values, token revoked immediately after fetch (#66).
- Place adding: venue type label on matched cards and mobile rating parity (#48).

### Changed

- Repo-local `.env.prod` pattern removed from compose docs — prod secrets come from the vault at boot (#68).

### Fixed

- chore(deps): minimatch, cross-spawn (dev) and routine bumps.

## [0.1.4] - 2026-11-22

### Changed

- Places list/map API returns the full filtered set — pagination dropped (#44).

### Added

- Orca spec-to-implement workflow documentation (#42).

### Fixed

- CI: point preprod-preview workflow at ops scripts moved under `.agents/skills`.
- Ops: correct repo-root `cd` in scripts moved under `.agents/skills`.

## [0.1.3] - 2026-11-22

### Added

- Vitest V8 coverage gate (`npm test` runs with `--coverage`; thresholds: lines 60 / branches 45 / functions 50 / statements 55).
- Prettier (`npm run format` / `format:check`) + ESLint (`npm run lint`) enforced in CI and pre-commit.
- Conventional Commits enforced via versioned `.githooks/commit-msg`.

## [Unreleased]

## [0.1.2] - 2026-11-15

- See git history prior to changelog adoption.
