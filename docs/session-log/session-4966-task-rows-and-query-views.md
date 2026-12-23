# Session 4966 — a task's checkbox works in every list, and says what it did

#7596, its second and third part. A row's checkbox outside the page wrote the state and said nothing: a finished task left the Tasks panel without a word or a way back. On a board and in a query list the checkbox was a drawing.

`setRowTaskState` (`src/hooks/block-value-write.ts`, which was the board's `board-move.ts`) is the one way to set a task's state from outside its page: the write, the step on its page's undo stack, the re-read of open pages and queries, and a toast that names the task and offers *Undo*. The task rows (`BlockListItem`), a tag page's blocks, the query list, the query table and the board cards all call it from the same `TaskMarkerButton`.

**Decisions and traps**

- The issue says `Ctrl+Z` on the task's page takes the change back too. Since #7650 a page's undo steps live for one visit, so that holds while the page is on screen (the panel beside the notes, a query on the page itself, a split); a page opened afterwards starts with nothing to undo, as after a board move. The toast is the way back from elsewhere.
- The issue says `BlockListItem` has no page id. It has: `pageId` was there for the breadcrumb.
- The warning about an open dependency had three copies, and list rows, page mode and typed properties had none. `setTodoState` runs it now, so no caller can leave it out, and a failed read of the dependency is logged once.
- *Completed* passes its rows' state like every other list. An undated row had no calendar button there; giving it a state would have added one to every finished task on a phone, so the button is for open tasks.
- The query list was a `listbox` whose options may not hold a button. It is a list whose rows take the focus in turn. The checkbox of the row under the cursor is the next Tab stop; an arrow key from it moves on to the next row.
- A ticked card on a board grouped by state leaves its column under the focus, so the column takes the focus, as it does for *Move to…*.
- The checkbox's hang in the row's padding stays keyed on the state in the class list. A `has-[>.task-marker]` variant, one condition less, was tried: it outranks the padding a panel passes in, and `journal-day-edges.spec.ts` caught the text 4 px off its edge.
- A tag's page draws its blocks with the rows of *Incoming links* (`BacklinkGroupRenderer`), which showed a task as plain text. Those rows have the checkbox now, so *Incoming links* has it too; keeping it out there would have taken an option nobody asked for.
- A row shows its old state until its list is read again, so a double-click wrote DONE twice, and the front toast's *Undo* put back DONE. The row writes run one after another, and one that asks for the state the task has already is dropped. A double-click therefore ticks once here, where in the notes it ticks and opens again.
- A ticked task that leaves its list took the keyboard's place with it: the focus fell to `<body>`. `useKeepListFocus` gives it to the row now in that place, not to the arrow keys' cursor, which Tab from checkbox to checkbox does not move. A query table has no such rows and keeps the browser's behaviour.
- The week's columns (#7689) gave a task of the day's own page no page id, to leave its name out, so a tick there did not reach that page in the side pane. The row has the id now and `hideBreadcrumb` leaves the name out.
- `StatusIcon` drew the state in rows that had no checkbox. No row is left without one, so it is deleted.

**Red first:** `just falsify <file> <old> <new> -- npx vitest run <test>`, one break at a time.

| Broken | Red |
| --- | --- |
| `block-value-write.ts`: the DONE arm, the reopened arm, or the empty task's name | the message cases, and names the task by its first line… |
| `block-value-write.ts`: the second write of the same state let through, or not waiting for the first | a second click before the row is drawn again…; a double-click ticks a task once…, on the bridge |
| `block-value-write.ts`: the toast's *Undo* does nothing | the four tests of `task-rows-undo.spec.ts` that press it, on the bridge |
| `repeat-utils.ts`: the warning on every state; a missing dependency read as one | the state cases of `setTodoState`; its case with none, by the logged failure |
| `BlockListItem.tsx`: the calendar button of a closed task; the page left out of the write; a checkbox without a state or a block | a … row without a date…; is a step of its page's undo; draws no checkbox for… |
| `DonePanel.tsx`: the state not passed | shows each block's checkbox; a checkbox opens its task again… |
| `QueryResultList.tsx`: the cursor reset when the list changes; every checkbox a Tab stop; the focus not following the cursor; Space not prevented | keeps the cursor…; has one row and its checkbox in the Tab order…; the arrow key tests; Space opens a row… |
| `QueryResultTable.tsx`: no checkbox, or one that does not name its task | ticks a task in its content cell… |
| `QueryBoard.tsx`: the focus not given to the column, or given to it on another board; every checkbox a Tab stop | a click on the checkbox moves the card…; a tick in “…” of a board by another key…; gives each column three Tab stops… |
| `DayTaskList.tsx`: no page id for a task of the day's own page | a task of the day ticked in Week's columns is ticked in the side pane…, on the bridge |
| `useKeepListFocus`: not called by the Agenda, the panels or the query list | a row that leaves its list hands the focus to the next…, on the bridge |
| `useKeepListFocus`: the first row in place of the one there, or none past the end | when row B, or C, leaves the list… |
| `BacklinkGroupRenderer.tsx`: no checkbox, one on every row, or one that does not name its task | ticks a task by its checkbox…; a task on its tag's page ticks there…, on the bridge |

Stryker over the six source files of the first round, by a temporary module entry with `setup: true`: what survives in the changed lines is classes, log texts and optional chains on a mounted ref.

**Ran:** `task-rows-undo.spec.ts` on the bridge, the specs that name a query row, the board, the panels or a checkbox on the mock, `just check-fe`, and screens of the journal day, the board, the query list and table and the state menu, looked at in light and dark, on a desktop and a phone. The full suites are CI's.
