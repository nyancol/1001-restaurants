# Spec Delta

## ADDED Requirements

### Requirement: Footer shows app version and repository link
The system SHALL display in the application footer (rendered once in the root layout, on every page) the running application version as `v<version>` and a link to the source repository (`https://github.com/nyancol/1001-restaurants`). The version SHALL be sourced automatically from `package.json` at web build time — never hand-maintained in UI code. The footer SHALL NOT display secrets, internal URLs, or environment names.

#### Scenario: Version matches the deployed release
- **WHEN** a release image built from `package.json` version `X.Y.Z` (tagged `vX.Y.Z` by the release workflow, which enforces tag == `package.json` version) is deployed
- **THEN** the footer renders `vX.Y.Z` without any manual edit to UI code

#### Scenario: Footer shows version and repo link
- **WHEN** any user views any page of the app (desktop or mobile)
- **THEN** the footer shows the app version as `v<version>` and a link to `https://github.com/nyancol/1001-restaurants` opening in a new tab

#### Scenario: Version matches the deployed release
- **WHEN** a release image built from `package.json` version `X.Y.Z` (tagged `vX.Y.Z` by the release workflow) is deployed
- **THEN** the footer renders `vX.Y.Z` without any manual edit to UI code

#### Scenario: Unknown version falls back gracefully
- **WHEN** the web bundle is built or served without the `VITE_APP_VERSION` injection (e.g. a raw dev server run)
- **THEN** the footer renders `dev` in place of a version number, with no empty placeholder, error, or crash

#### Scenario: No sensitive information in the footer
- **WHEN** the footer renders on any page
- **THEN** it contains only the brand, language switcher, version string, and public repository link — no secrets, internal hostnames, or environment identifiers
