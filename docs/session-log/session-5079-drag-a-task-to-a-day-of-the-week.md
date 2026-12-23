# Session 5079 — a task dragged in Week goes to another day

#7616, its first part. Week dragged a list's row onto a day with the browser's own drag, notes could not be dragged to another day at all, and *No date* took nothing.

One drag for both now: dnd-kit's, with the pointer events the notes already reorder by. `RescheduleDragSourceProvider` lifts the rows of the lists; `useBlockDnD` lifts a task in the notes by its grip and hands over to the days once the pointer is off its own. Both ask `useDropDay` which day is under the pointer and end in `moveTasks`, beside `setRowTaskDates` in `src/hooks/block-value-write.ts`: one write per date, one undo entry, one toast.

**Decisions and traps**

- A target is any element with `data-drop-date`, found with `elementFromPoint` at the pointer. dnd-kit's droppables would measure every day of every list, and the notes' context would not see those of the lists' one.
- `fieldsToMove` in `useBlockReschedule.ts` says which dates go: the ones that put the task where it was lifted from (`PlacedTask.fields`, which the lists knew already), else a due date, or a lone scheduled one. *No date* clears both: with one left the task would not be there.
- The lifted task is kept from the start of the drag, not read from its row at the drop: a virtual row can be gone by then.
- dnd-kit's overlay starts at the row's own box, far from the pointer in a row as wide as the page. The card starts at the press instead, kept from then on: worked out from where the row is now, it left the pointer when something came in above the row.
- Playwright's `dragTo` jumps to its target in one move, which lifts the task and carries it nowhere; it takes `steps`.
- A drag marks its tree as the one last worked in (`last-interacted-tree.ts`). Only editing a block did, so `Ctrl+Z` after a drag in Week said that no day was worked in yet. A block reordered by its grip had the same gap.
- Of several selected tasks only the one with the grip stays in the notes at half strength; the others leave them while it is held, as in a reorder. Bringing them back once the pointer is off their day would move the notes under it.
- Several tasks are said to be "due" or "scheduled" only where that date moved of every one, else "moved to".
- An undo history is one visit long, so `Ctrl+Z` takes a move back while its week is open; the toast's *Undo* writes the reverse itself.
- `dragDropEnabled: false` in `tauri.conf.json` (#7652) stays. Pointer events do not need it, but dragging a page's link into the notes and dropping files do.
- `getByRole('button', …)` of a row still opens it on a click: the drag starts after 8 px, and dnd-kit swallows the click that ends one.
- `e2e/weekly-reschedule-drag.spec.ts` and the synthetic drop in `journal-panels.spec.ts` tested the browser's drag and went with it. `e2e/drag-task-dates.spec.ts` has their cases, with a real mouse on the real commands.
- Met on the way, on this PR's run and older than it: the real app's compaction test found the apply cursor at 45 on an empty log. A snapshot pass had read the log's head, the compaction purged the log and took the cursor to 0, and the pass then wrote the head it had read. `advance_cursor_once_drained` now checks the head and moves the cursor in one transaction. Left past the end of the log, the cursor made the next start report a sound vault as corrupt.

**Red first:** `just falsify <file> <old> <new> -- npx vitest run <test>`, one break at a time.

| Broken | Red |
| --- | --- |
| `useBlockReschedule.ts`: *No date* clears only the date that placed the task | `fieldsToMove` from its due day, to *No date* |
| `useDropDay.ts`: the task's own day is a target | is where it was after a drop on hinges (`RescheduleDragSourceProvider.test.tsx`); Escape, the task's own day, and Overdue change nothing, on the bridge |
| `block-value-write.ts`: the undo entry keeps the second write's ops only; a drop that moves nothing is written | the `moveTasks` cases of `block-value-write.test.ts` |
| `useRescheduleDragSource.ts`: every row is lifted | is lifted only where its list says which dates put it there (the card throws for the want of a task) |
| `BlockListItem.tsx`: Escape kept in the row | is where it was after Escape |
| `BlockTree.tsx`: a drag does not mark its tree | selected tasks go to another day together, on the bridge |
| `RescheduleDragSourceProvider.tsx`: the card is placed from where the row is now | the card stays at the pointer when something comes in above its row, on the bridge |
| `useDropDay.ts`: no look when the page scrolls; no answer for a pointer outside the window | the page scrolls while a task is held at its edge, on the bridge; is where it was after it was let go outside the window |
| `snapshot.rs`: the cursor moves whatever the log's head is now | a head the log no longer reaches leaves the apply cursor (`cargo nextest run -p agaric-engine`) |

Stryker over the changed lines of `task-buckets.ts`, `use-block-dnd.ts`, `useAutoScrollOnDrag.ts`, `useRescheduleDragSource.ts`, `RescheduleDragSourceProvider.tsx`, `useDropDay.ts`, `block-value-write.ts`, `useBlockReschedule.ts` and `BlockListItem.tsx`, by a temporary module entry with `setup: true`. What survives: class names and the word for *No date* (both ends read the constant), pixel positions happy-dom does not lay out (the spec with the real mouse has them), checks that only save work, dependency lists, and the hold on page loads (`page-blocks.load-holds.test.ts`).
