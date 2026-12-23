# Session 5087 — Move to today, beside the Overdue heading

#7603, its second part. Ten late tasks took twenty clicks to move to today. The *Overdue* heading in *Tasks*, the Agenda and both forms of the Week view now has a quiet *Move to today* for the tasks listed under it.

`moveToToday` in `src/hooks/block-value-write.ts` reads which of them repeat, writes `due_date` and then `scheduled_date` in one batch each where that date has passed, and shows one toast with the counts and an *Undo* for all of it.

**Decisions and traps**

- A task late on both dates moves both: either one left behind would still say that it is late.
- The move belongs to no single page, so it is no step of a page's own undo. The stacks of the pages it touched start over, as they do for any write from outside them; the older step on top would otherwise reverse something else.
- `set_property_batch` appends an op even where the value stays the same, so a second press before the list is read again would leave a toast whose *Undo* puts back today. The button takes one press, by key or mouse, until its tasks have changed.
- The due and the scheduled dates are two writes. Where one is refused after another is in, the failure toast has the *Undo* for what was written.
- Grouped by date, the Agenda listed a cancelled task of a past date under *Overdue*, and the button would have moved it. Only open tasks are overdue now.
- Enter on the button also reached the list, which opened the cursor's task in place of the click. The button keeps Enter and Space, as the priority badge does; the keyboard test on the bridge found it.
- When the heading goes with its tasks, the row that takes its place gets the focus, or the last one (`useKeepListFocus`, which knew only rows). The week uses it too, over all of its lists: there the heading goes with its whole section.
- The *Overdue* tab alone has no heading, and so no button: it stands under *All*.
- `readProperties` moved from the canvas to `src/lib/ipc-helpers.ts`, with `inChunks` under it.

**Edited assertion:** the Week view's test read the red of *Overdue* on the heading element. With a button beside it, `SectionHeading` puts the class on the row around both, so the test looks there.

**Red first:** `just falsify <file> <old> <new> -- npx vitest run <test>`, one break at a time.

| Broken | Red |
| --- | --- |
| `moveToToday`: a coming date moved too; repeating tasks not left out; the wrong count left in | moves only the dates that have passed…; with repeating tasks alone… |
| `moveToToday`: the pages' undo not started over; one call for any number of tasks | starts the undo of each task's page over…; takes more tasks than one batch may hold |
| `MoveToToday.tsx`: a second press counted; never freed again; freed by a new array of the same tasks; the keys passed on to the list | takes one press, by key or mouse…; takes the next press where nothing moved; takes "{Enter}" from the list… |
| `moveToToday`: no *Undo* on a failure half way | says it failed when the second write is refused… |
| `agenda-sort.ts`: a cancelled task overdue | does not put CANCELLED tasks in Overdue |
| `DuePanel.tsx`: the button on every heading; the heading's own rows, which are none when grouped by page | has Move to today beside Overdue alone… |
| `AgendaResults.tsx`, `WeeklyView.tsx`, `WeekColumns.tsx`: the button on each group; other tasks than those listed | the case of each view |
| On the bridge: the toast's *Undo* does nothing; the focus kept for rows only; a second press counted | the *Move to today* tests of `task-rows-undo.spec.ts`, one each |

Stryker over the changed lines, by a temporary module entry with `setup: true`. What survives: log texts, class names, the fallbacks for a list that is not there or a task of no page, a task due today counted as late (its date stays the same), and a reload of every open page in place of the changed ones. `useKeepListFocus` is covered by the keyboard test on the bridge, outside that run. The page-undo half of `undoWrite` is older than this session.
