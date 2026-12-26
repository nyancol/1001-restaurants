# Spec Delta

## MODIFIED Requirements

### Requirement: Tag creation limited to edit contexts
The system SHALL only offer creation of new tags in place edit contexts (add-place form and inline place editor); the tag filter SHALL NOT offer tag creation.

#### Scenario: Create tag from edit contexts
- **WHEN** the user types a new tag in the add-place form or inline place editor and confirms with Enter or the create affordance
- **THEN** the system adds the normalized tag to the pending tag set

#### Scenario: No creation affordance in filter
- **WHEN** the user types a non-existing tag in the list/map tag filter (desktop rail, disclosure, or phone filter sheet search box)
- **THEN** the system shows only matching existing-tag suggestions (or a no-matches state) with no "Create …" option and Enter does not add a free-text tag

## ADDED Requirements

### Requirement: Tag filter search autocomplete
The tag filter search box on desktop and phone SHALL autocomplete from the user's existing tags while typing, listing each matching tag with its color marker, name, and total count ranked by usage, and SHALL toggle that tag when a suggestion is selected.

#### Scenario: Typing shows matching tag suggestions
- **WHEN** the user types a prefix or substring matching existing tags in the tag filter search box on desktop or phone
- **THEN** the system shows the matching existing tags with color markers and total counts without requiring Enter

#### Scenario: Selecting a suggestion toggles the tag filter
- **WHEN** the user taps or clicks a suggestion in the autocomplete list
- **THEN** the system toggles that tag in the active tag filter and keeps it removable via an active filter chip

#### Scenario: No match shows no-matches and Enter does nothing
- **WHEN** the user types text matching no existing tag in the phone filter sheet search box and presses Enter
- **THEN** the system shows the no-matches state and does not add or create a tag filter
