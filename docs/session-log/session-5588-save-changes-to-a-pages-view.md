# Session 5588 — *Save changes to …* for a saved view in Pages

Asked: a saved view of the Pages list can be updated the way one of Advanced Query can since #8027's work: the same words, in the same place, at once and with an Undo. An addition to #8054.

## Decisions

- **The save itself is one hook for both lists** (`useUpdateSavedView`), and the menu row was already in the shared dropdown. Only which view the list comes from had to be added.
- **The view last opened or saved is remembered per space on this device**, beside the chips and in the same store, as the chips it belongs to outlive a restart too. *Clear all* forgets it: a list with no filters comes from no view.
- **A folder opened from a page's path comes from no view**, so its chips cannot go into one.
- **Not offered while the list is empty**, where *Save current view…* is not either.

## Tests

- The browser test "a saved view restores its sort and filter chips, takes changes, …" fails without the change and passed 20 repeats with twice as many workers as cores, on the real commands.
- Ran: the unit tests of the changed files.

## Review

- A view saved from inside a folder was taken for the source of the space's own list, so *Save changes to …* could overwrite the folder's view with that list's filters. Fixed, with a test.
- Nothing held that the view is remembered over a restart. A test does now.
- Not changed: a view with a deleted tag opens without that tag's chip and so counts as changed at once. Saving that asks for a press and has an Undo.
