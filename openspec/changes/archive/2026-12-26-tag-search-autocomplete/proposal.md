# Proposal

## Why

On phone, the filter sheet's tag search box ("Search or add tags…") is a plain free-text input: typing shows no tag suggestions, and pressing Enter adds an arbitrary string as a filter. This breaks tag discovery and contradicts the existing rule that tag filters only select existing tags and never create new ones.

## What Changes

- Phone filter sheet tag search gains live autocomplete: typing narrows the user's existing tags into a selectable suggestion list showing color dot, name, and usage count, ranked by usage.
- Tapping a suggestion toggles that tag in the active filter; selected tags remain visible as removable chips.
- Remove free-text tag entry from the filter sheet: typing a tag that does not exist shows a no-matches state and Enter does not add a filter or create a tag.
- Reuse the existing read-only tag filter list component so desktop and phone filter surfaces share the same suggestion, color, count, and no-creation behavior.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `tags`: the phone tag filter search box autocompletes from existing tags and no longer accepts free-text tag creation, aligning it with the desktop filter list and the edit-only tag creation rule.

## Impact

- Frontend: `web/src/components/mobile/FilterSheet.tsx` replaces its ad-hoc tag input with the existing `TagCombobox` `filter-list` variant; updates to component tests.
- Backend/API: none; reuses `GET /api/tags` suggestions and cached tag definitions.
- Out of scope: creating tags from filter surfaces, tag management actions in the filter sheet, and changes to the top-level place search box.
