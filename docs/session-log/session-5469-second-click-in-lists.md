# Session 5469 — a second click in a task list lands on what you see

Issue #8035: nine faults where a second press, or a press just beside a control, did something other than what was on screen. Built on #8024 (the order of the lists) and #8089 (what `Ctrl+Z` takes back).

- **One hold for every list:** `src/hooks/pressed-rows.ts`. A press on a checkbox or a priority makes a new `Hold`; `useRowsInPlace(rows, list)` hands back the rows as they stood before the press until two seconds after the last press's write is answered, and `usePressedRow` draws the row changed. Agenda, *Tasks*, *Completed*, Week, Month, queries, boards and the references take their rows through it. What is meant to move a row (a date, a drag, a tag) calls `releaseRows`.
- **A press draws at once and writes in turn:** a second press reads what the row shows, not the database, so two quick clicks on a checkbox tick and untick. On a repeating task that makes the next occurrence, which stays, as it does when a completed one is reopened; the toast's *Undo* takes both back.
- **A day opens in order:** what stands under the notes is laid out but `invisible` until they are read, and *Completed* until the tasks are.
- **Date editor:** no pointer press in its first 350 ms, and no second click of a double click (`detail > 1`) on anything but the month arrows.
- **First date after a start:** #8085 loads the date editor ahead (`lazyPart`) and so ends the lost day; this adds the test, `/due` and a typed day, red on `a6948d00`.
- **Rows' controls let their click through:** the row asks `isRowClick` instead of each control stopping it, so an open popover hears the press and closes.
- **The keyboard's row:** rows ticked one after the other now leave together, and a cursor kept as a place in the list slipped by as many. `useListKeyboardNavigation` takes `rowKeys` and stays on its row, once somebody has moved it; a focused checkbox in that row keeps the focus. The review found this.
- **Priority:** the badge goes 1, 2, 3, 1. *No priority* is an entry of the block's and the row's menu; the toolbar's step keeps none.
- **Checkbox:** with a mouse its press area is the row's start. It reaches 6 px up and down, not the 10 px the issue names: a query's rows are 32 px high, and more would reach into the next row's task.
- **Repeats:** the next occurrence goes right after the completed task (`slot_after`).

Traps:

- The press area's rule sits in `@layer components`. Unlayered, its `position: relative` beat the `absolute` of the *Tasks* rows' checkboxes; `journal-day-edges.spec.ts` caught it.
- A mouse press on a board card's checkbox never took the focus, so the board no longer moves it; pressed by key, the column the card left has it.
- `useDuePanelData` is `unread` by day, but the day section keeps plain booleans: `DailyView` keys the section by day, and keying by page blinked when a first block made the page.
- A click the row's controls let through also reaches what listens on the document: a ticked task ended the selection `Escape` leaves in the notes, and with it the keyboard's place. `use-block-multi-select.ts` leaves a row's button out; `undo-last-thing.spec.ts` caught it.
- In a phone's double-tap test the clock is stopped, or the second tap comes too late on a slow machine.
- A checkbox now changes before its write is answered, so a spec reads the stored state with `expect.poll`.
- With the page's clock stopped, a list's last answer can wait for a timer: let the clock run again before counting its rows.
- An index set while rendering is lost to an update React skipped before it: the clamp that changes nothing stays queued, and the next urgent render replays it over the new index. With `rowKeys` there is no clamp. The board's test failed 2 times in 20 of it, only under load and with tracing off.

Each browser test here ran 20 times with four workers and three busy loops on four cores, with no failure. *A row that leaves its list hands the focus to the next* waited out six holds: it is four tests now, each with the clock moved on, 30 s before and under 2 s each after.

Red before the fix: every new test, run against `a6948d00` with its own bridge binary. `npx playwright test e2e/task-rows-stand-still.spec.ts e2e/task-rows-undo.spec.ts e2e/task-checkbox-rows.spec.ts e2e/task-repeat-lines.spec.ts`: nine red, all at the assertion of the fault (the second press ticked another task; the badge went to none; 3 px off the checkbox opened the page; the occurrence was last). On the mock, `date-editor.spec.ts` and `journal-day-beside.spec.ts`: six red (the typed day not in the editor; `toHaveCount(1)` received 2 editors; the editor gone after the second click; `["Add block", "Completed"]` shown early). In Rust, `just falsify … "Some(slot)" "None"` reddens `next_occurrence_goes_right_after_the_completed_task_8035`.
