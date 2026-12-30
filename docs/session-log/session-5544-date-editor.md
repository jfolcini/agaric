# Session 5544 — the date editor: beside its chip, and a due date from the block menu

Asked: issue #8049, *The date editor and the block menu*.

## What changed

- **A block's date chip opens the editor beside itself**, as a task row's does, in block mode and page mode. A second click closes it. The dialog stays where there is no chip: `/due`, a key, the menus, the selection's bar. On a phone it is the sheet it was.
- **The block menu's *Due date* opens into days**: *Today*, *Tomorrow*, *Next week* with its day, *No date* when the block has one, *Pick a date…*. It has the flag of the due date now, and stands after the priority, because a group's opened rows are drawn at its end. Not on a selection, whose bar has *Date*.
- **The dialog's title says what it sets**: *Repeat until*, *Link to a day*, *Due date for 3 blocks*. "Blocks", not "tasks": a selection need not be tasks.
- **A date property's chip shows a day as the date chips do.** A date with a time keeps its form.
- The down arrow goes from the field into the calendar.
- A screen reader hears a due date that was set, both dates in words, "Priority set to P2" and "Priority removed". The priority badge is no toggle button any more.
- *Set due date* is in Settings → Keyboard, without a key.

## Checks

- Each new test was red with its part of the change taken out, the two browser tests with the editor back in its dialog.
- Two guards written first were deleted because nothing went red without them: one that kept the chip's place, and one that kept a press on the chip from closing the editor before its click. The chip stays while the editor is open, and Radix leaves that press alone.
- The desktop test of a double click whose second click landed in the dialog is gone: the editor no longer opens under the pointer. The phone's double tap keeps its test.
