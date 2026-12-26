# Design

## Context

See proposal.md — Why. The desktop rail/disclosure uses `TagCombobox` with `variant="filter-list"` (`FilterTagList`), which already fetches cached user tags (`GET /api/tags?q=`), sorts by usage, narrows live on substring search, shows color dot/name/count, toggles filters, and offers no creation. The phone `FilterSheet` (used by `ListPage` and `MapPage`) instead renders its own `tagDraft` text input with an `addTag` Enter handler that appends arbitrary strings, plus removable active chips.

## Goals / Non-Goals

**Goals:**
- Give the phone filter sheet the same live tag suggestions and no-creation behavior as the desktop filter surface with minimal new code.
- Preserve active filter chips and tapping-to-toggle on phone.

**Non-Goals:**
- New API endpoints, server search changes, tag management in filter surfaces, or changes to the top-level place search box.

## Decisions

- **Reuse `TagCombobox variant="filter-list"` inside `FilterSheet`, replacing the ad-hoc input and Enter-to-add handler.** Alternative (build a separate suggestion dropdown in FilterSheet) rejected: duplicates caching, color resolution, i18n, live-refresh-on-tag-mutation, ranking, and no-create logic already covered and tested in `FilterTagList`.
- **Keep the existing selected-tag chips with remove buttons above the combobox.** They provide an at-a-glance active filter summary even when the suggestion list is scrolled; the list itself also marks selected options and toggles them on tap. Chips contain display-only text, so no tag mutations leak into the filter surface.
- **Remove `tagDraft`, `addTag`, and the hardcoded English placeholder/aria label.** The shared component uses existing localized `tags.*` strings in `en`/`fr`, and search input is the existing `FilterTagList` field (`tags.searchPlaceholder` / `tags.searchAria`).
- **Layout:** render the suggestion list within the sheet's existing scrollable body; `FilterTagList` already caps its list height (`max-h-64` overflow) so the sheet stays usable on small screens.

## Risks / Trade-offs

- [Risk] The sheet now shows all tags without typing, adding vertical height → Mitigation: capped scrollable list; active chips remain above it and sheet body already scrolls.
- [Risk] `FilterSheet` tests are hardcoded English while `TagCombobox` is localized → Mitigation: new component tests set language to `en` like existing `TagCombobox` tests.
- [Risk] Duplicate tag fetch/cache with other `TagCombobox` instances → Mitigation: existing module-level cache and `TAG_COLORS_EVENT` refresh are shared, avoiding duplicate network calls.

## Migration Plan

Frontend-only UI change; no data migration. Rollback reverts `FilterSheet` and its test.
