# Session 5080 — Move to today, beside the Overdue heading

#7603, its second part. Ten late tasks took twenty clicks to move to today. The *Overdue* heading in *Tasks*, the Agenda and both forms of the Week view now has a quiet *Move to today* for the tasks listed under it.

`moveToToday` in `src/hooks/block-value-write.ts` reads which of them repeat, writes `due_date` and then `scheduled_date` in one batch each where that date has passed, and shows one toast with the counts and an *Undo* for all of it.

**Decisions and traps**

- A task late on both dates moves both: either one left behind would still say that it is late.
- The move belongs to no single page, so it is no step of a page's own undo. The stacks of the pages it touched start over, as they do for any write from outside them; the older step on top would otherwise reverse something else.
- `set_property_batch` appends an op even where the value stays the same, so the second click of a double-click would leave a toast whose *Undo* puts back today. The button ignores it.
- Enter on the button also reached the list, which opened the cursor's task in place of the click. The button keeps Enter and Space, as the priority badge does; the keyboard test on the bridge found it.
- When the heading goes with its tasks, the row that takes its place gets the focus (`useKeepListFocus`, which knew only rows).
- The *Overdue* tab alone has no heading, and so no button: it stands under *All*.
- `readProperties` moved from the canvas to `src/lib/ipc-helpers.ts`, with `inChunks` under it.

**Edited assertion:** the Week view's test read the red of *Overdue* on the heading element. With a button beside it, `SectionHeading` puts the class on the row around both, so the test looks there.

**Red first:** `just falsify <file> <old> <new> -- npx vitest run <test>`, one break at a time.

| Broken | Red |
| --- | --- |
| `moveToToday`: a coming date moved too; repeating tasks not left out; the wrong count left in | moves only the dates that have passed…; with repeating tasks alone… |
| `moveToToday`: the pages' undo not started over; one call for any number of tasks | starts the undo of each task's page over…; takes more tasks than one batch may hold |
| `MoveToToday.tsx`: the second click counted; the keys passed on to the list | has Move to today beside Overdue alone…; takes "{Enter}" from the list… |
| `DuePanel.tsx`: the button on every heading; the heading's own rows, which are none when grouped by page | has Move to today beside Overdue alone… |
| `AgendaResults.tsx`, `WeeklyView.tsx`, `WeekColumns.tsx`: the button on each group; other tasks than those listed | the case of each view |
| On the bridge: the toast's *Undo* does nothing; the focus kept for rows only | both *Move to today* tests of `task-rows-undo.spec.ts` |

Stryker over the changed lines, by a temporary module entry with `setup: true`. What survives: log texts, class names, the fallbacks for a list that is not there or a task of no page, a task due today counted as late (its date stays the same), and a reload of every open page in place of the changed ones. `useKeepListFocus` is covered by the keyboard test on the bridge, outside that run. The page-undo half of `undoWrite` is older than this session.
