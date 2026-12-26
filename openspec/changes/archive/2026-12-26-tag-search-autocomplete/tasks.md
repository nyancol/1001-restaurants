# Tasks

## 1. Phone filter sheet tag autocomplete

- [x] 1.1 Replace `FilterSheet`'s ad-hoc tag text input (`tagDraft`, `addTag`, Enter-to-add) with the existing `TagCombobox` `filter-list` variant, keeping the selected-tag chips with remove buttons, and verify `npm run typecheck` passes with no unused state/handlers.
- [x] 1.2 Add `FilterSheet` component tests covering typed autocomplete narrowing, selecting a suggestion toggling the active tag filter, active chip removal, and a non-matching query showing no-matches while Enter adds no tag; verify with `npx vitest run web/src/components/mobile/FilterSheet.test.tsx`.

## 2. Integration verification

- [x] 2.1 Run `npm run lint` and `npx vitest run web/src/components/TagCombobox.test.tsx web/src/components/mobile/FilterSheet.test.tsx` and confirm existing filter-list tests still pass alongside the new sheet tests.
- [x] 2.2 Manually verify on phone-width and desktop-width viewports that typing in the filter sheet tag search shows matching colored tag suggestions with counts, tapping toggles them into chips, and no free-text tag can be created from the filter.
