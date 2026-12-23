# Session 5070 — a task's date and priority change in its row, with Undo

#7603, its first part. A row outside the page said nothing when its date changed and offered no way back, its priority was a drawing, and its right-click menu knew only *Open in new tab*.

`setRowTaskDates` and `cycleRowTaskPriority` stand beside `setRowTaskState` in `src/hooks/block-value-write.ts`: the write, the step on the page's undo stack, the re-read, and a toast that names the task and offers *Undo*. The row's chips, its calendar, its new menu and the drop on a day all call them.

**Decisions and traps**

- `set_property_batch` answers with the ops it appended (`WithOps<PropertyBatch>`), like `set_todo_state_batch`. A row writes one task through it, *Move to today* (#7603, second part) will write many. The conformance harness drops `op_refs` by design, since device ids differ, so the refs are shown by the mock's own test and by the toast's *Undo* on the bridge.
- `src/hooks/useBlockReschedule.ts` holds no hook any more: `movedDates` says which date a day moves, `rescheduleTask` writes them and returns the ops. #7616 builds on both, so the file keeps its name until then.
- A day in the menu moves the date the row's calendar moves: the one its list placed it by, else due, else a lone scheduled date. The first item then says *Today* and not *Due today*.
- The two dates are two calls. Where the second is refused, the first is written and keeps its toast and its *Undo*; before, the toast said that nothing moved (the reviewer bot's note).
- A second click on the priority may come before the list is read again, so the step starts from the stored value, not from the row's.
- A menu item runs once the menu has closed and given the focus back. Run in `onSelect`, *Pick a date…* opened a calendar that the closing menu's focus shut again.
- Keys pressed in a portal reach the row through React's tree: Enter on a menu item opened the task as well. A click does the same: a tap beside the date sheet on a phone closed it and opened the task. The pictures of the tour showed that one; the row now takes only clicks inside it.
- On a phone the menu is a bottom sheet, opened by `contextmenu`, which Android sends for a hold. CDP touch does not, so the tour and the specs right-click there too.
- The property drawer keeps its own patch of the page's store: page mode's store is in no registry, so the shared patch does not reach it.
- The badge in a row is as wide on a phone as the one in a block, which moved the date of a row over the tag chip `phone-touch-targets.spec.ts` measures under it. It moved the chips' own row's date too, to within a pixel of the tap the spec tries, which CI's text widths then failed. Neither row keeps a date in the test now; the hit areas are what they were.
- The step to no priority removes the badge the keyboard is on, and the focus fell to the page. The row takes it, as it does when its calendar closes (the review found it). The review also found the projected repeats with the old priority drawing beside the new one.
- The page's own undo knows the change while the page is open (#7650), as for a tick (session 4966).

**Red first:** `just falsify <file> <old> <new> -- npx vitest run <test>`, one break at a time.

| Broken | Red |
| --- | --- |
| `block-value-write.ts`: the priority from the row and not from the store; the toast's *Undo* does nothing | the `cycleRowTaskPriority` cases; the date and priority tests of `task-rows-undo.spec.ts`, on the bridge |
| `useBlockReschedule.ts`: the dates patched into every block of the page; the first date's ops dropped with the second | puts the dates on the task in the page that shows it…; with the second of two dates refused… |
| `NewTabTarget.tsx`: the menu's keys not kept from the list; the sheet for a row without items | offers them above its page, and runs one from the keyboard…; without items, keeps the small menu… |
| `BlockListItem.tsx`: the calendar's button only where it stood before; its close not giving the row the focus; a menu of an older read; any click in React's tree opens the row | Pick a date… opens the calendar…; the date test of `task-rows-undo.spec.ts`, on the bridge; goes by the state the list last read; a tap that closes a date's sheet… (`DayTaskList.test.tsx`) |
| `PriorityBadge.tsx`: Space or every key taken from the list; the focus dropped with the badge, or the row focused when the badge did not hold it | its priority…, pressed with…; its priority, stepped to none, leaves the focus on its row |
| `DonePanel.tsx`: no priority, due date or scheduled date passed | shows each block's checkbox, ticked, and its priority and dates |

Stryker over the changed lines of `block-value-write.ts`, `useBlockReschedule.ts`, `date-utils.ts`, `NewTabTarget.tsx`, `BlockListItem.tsx`, `PriorityBadge.tsx`, `DateChipEditor.tsx` and `RescheduleDropZone.tsx`, by a temporary module entry with `setup: true`. What survives: log and label texts, the two drag type names (both ends read the constant), the hold on page loads (`page-blocks.load-holds.test.ts` has it, outside that run), `keepFocusThatMovedOn` passed on in place of the sheet's own, and the stops on the calendar's events, which the row's own check makes a second line.
