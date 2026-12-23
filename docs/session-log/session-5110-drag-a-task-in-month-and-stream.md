# Session 5110 — a task dragged in Month and in Stream goes to another day

#7616, its third part, on sessions 5079 and 5089.

**Decisions and traps**

- Month's cells are targets as they are, the dimmed days of the months around it too. Those had `pointer-events-none`, which also hides them from `elementFromPoint`; a click on one still does nothing, since only a day of the shown month opens. They have no `tabindex` either: a press focused one, the grid took it for its tab stop, and had none.
- `Escape` ends a drag while the button is still down. Letting go over the row then counted as a click and opened it, in every view (`skipReleaseClick`). Only a click of the pointer is skipped: let go outside the window there is none, and the next `Enter` on a button would be lost. dnd-kit itself swallows every click for 50 ms, so a test waits that out.
- A line in a cell is lifted by the date that puts it in that cell (`placedOn`), so a task due and planned on different days moves one of them, by the cell it is taken from.
- The outline is inside the cell: the next cell covers one outside. The cell keeps its own background, since the tint alone let the gridlines' colour through.
- The cell a task is lifted out of stays pressed while it is held, and its shade read as a second target, so it is not drawn then.
- In the Agenda a cancelled task is on its day, not in *Overdue*, as a finished one is, so it moves only the date it is listed by. It moved both (a note of #7725's review).
- Stream wraps each day in the `RescheduleDropZone` Week uses. It keeps ten days open, so scrolling with a held task closed the day the task came from, and its drag with it: `canEvictDay` now keeps that day. The mark is the held card (`block-held`), as the row itself is a placeholder far off screen.

**Red first:** `just falsify <file> <old> <new> -- <command>`, one break at a time; the spec is `e2e/drag-task-dates.spec.ts` on the real commands.

| Broken | Red |
| --- | --- |
| `MonthlyDayCell.tsx`: a dimmed day lets the pointer through | in Month a task's line goes to a dimmed day (spec) |
| `MonthlyDayCell.tsx`: a dimmed day has a `tabindex` | takes no focus for adjacent month (`MonthlyDayCell.test.tsx`), the Month case (spec) |
| `RescheduleDragSourceProvider.tsx`: the click after `Escape` goes through; or the next one, or one from the keyboard, does not either | is where it was after Escape, opens at a click again after Escape, opens from the keyboard after Escape (`RescheduleDragSourceProvider.test.tsx`), `Escape`, the task's own day, … (spec) |
| `BlockDndOverlay.tsx`: no `block-held` | in Stream a held task goes to a day far down (spec) |
| `task-buckets.ts`: only DONE is finished | leaves a CANCELLED task’s other date alone (`task-buckets.test.ts`) |
| `StreamView.tsx`: a day of the stream has no date to give | in Stream a task in the notes goes to another day (spec) |
| `task-buckets.ts`: a line carries both dates whatever its cell; `MonthlyView.tsx`: it carries today's | gives each day its words and tasks (`MonthlyView.test.tsx`) |
