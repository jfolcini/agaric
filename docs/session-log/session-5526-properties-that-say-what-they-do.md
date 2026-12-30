# Session 5526 — Properties that say what they do

The *Properties* heading of #8050, 21 entries, built as one branch. J6-17 (a narrow box for a long value) was already gone with #8018's work; the other 20 are in.

What was decided where the issue left a choice:

- **Undo in place of a question** (J6-22). A property removed from a page or a block goes at once, and the message's *Undo* brings the row back into the open dialog. `usePropertySave` hears it through `onDeleted`; the drawer reads its rows again itself, the page's table through its query.
- **Only a boolean is written as it is added** (J6-14), as a No. `buildInitParams` made up a 0 and today's date for the others; it is gone, and `opensDraftRow` is all that is left of the choice.
- **A yes or no is ticked in its chip** (J6-33). A value that fits no boolean still opens the drawer.
- **The fields of a page's tags show under its title** (W5-18), only those with a value, as the chips a block has.

Traps for whoever comes next:

- `Intl.DateTimeFormat` keeps the time zone it was made in. `nearDateWords` formats the full date from noon, so a zone changed under it does not move the day.
- WebKit marks the Enter that ends an input-method word only by `keyCode` 229, after `compositionend`; `isComposingKey` is the one test of it.
- The branch takes from `claude/sweep-30-dec-rest` one commit unchanged (the drawer's property names) and the property part of another (the type names of the app's language, without the keyboard keys), because the new words need them.
- A `datetime` just added takes the time it is now with its day, so a day picked alone is kept; beside a value that does not fit, it still waits for a time.
- Backspace in a list's field leaves the only item: without it the property goes, and the field with it.
