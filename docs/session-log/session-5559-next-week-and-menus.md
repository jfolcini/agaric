# Session 5559 — *Next week* is one day, a fuller row menu, projected tasks under their day

Asked: issue #8049, the second half of its first heading (agenda and task lists).

## What changed

- **"Next week" is the first day of the next week**, by the *Week starts on* setting, wherever it is picked or typed: the row's menu, *Move to today*'s arrow, the date editor and `next week`. It was seven days from now, which on a Thursday is a Thursday. One function has it, `nextWeekDay`; `end of week` follows the setting now too.
- **The row's menu says which day each choice is**, has *No date* on a task with a date (it takes both dates), and on a phone the task's text stands over the choices.
- **On *All*, a repeating task that falls on the shown day stands right under that day's own tasks**, and not after every other group. The day keeps its heading when it has only projected ones. The keyboard walks them in that order: the virtualized list learned that a header row can draw rows of its own (`rowsInHeader`).
- **The *Group by* sheet of a phone** says its title once.
- The task checkbox, the priority chip, `Checkbox` and `Switch` show a hover.

## Left as it is

- The four task states, one key: the issue says to keep them.
- No assignee in the rows, no swipe on a row, no count in the sidebar: each costs a place or a read in every list for a few tasks.

## Checks

- Each new test was red with its part of the change taken out.
- The review found three faults, now fixed: a list left open past midnight wrote yesterday from the row's menu; on *All* the projected rows stood 12 px left of the others; and with more of them than fit the window the arrow keys moved the focused one out of view.
