# Session 5194 — Seven small faults left from the week

Refs #7651, #7532, #7577, #7582, #7633, #7685, #7594. Each was reproduced on `main` first; none was dropped. The message that names one of two moved dates (#7714) is #7776's.

- **Month's dots.** `agenda_cache` files a block once a day, a property or tag of the date before its due or scheduled one, and Month took a listed task off the count of its due date. A task with a property of its due date was counted beside its own line, and the dot of a dated line that is no task went instead. `count_agenda_batch_by_source` now counts a task under the date the views list it by. The cache and its order stay, for the filters that read them. Week's badge of such a property goes too: the task is in its list. The sums are `FILTER`s, not a `CASE` in the `GROUP BY`, which would sort on every repaint (migration 0117).
- **Stream with empty days hidden.** A journal with one old day asked 178 times to reach 2020; it asks 9 times. A growth that finds no page doubles the next one, and one that finds a page starts at 14 days again. No existing command answers "the next day that has a page", and one read of the whole range would load every day of a full journal at once.
- **Ctrl+Z after an undo was reverted and that reverted.** The page undo looked one step past an undo, so it took the edit for standing and reversed it to the text it had. It now follows the chain to its end.
- **Back while a menu closes.** The menu inside a closing popover or sheet carries no `data-state` of its own and still read as open.
- **Forced colours.** An unselected tab painted its transparent bar over the hairline. It has no bar there.
- **Look's cards.** `--radius` was set on the root only, so each card had the corners of the look around it.
- **The day's picture on a phone held sideways.** It was placed from the notes' centred column, so it ended in a straight cut 80 px before the edge of the screen it is drawn to run off. It is placed from the pane's edge now; upright that is where it was.

**Reds.** Every new test was run over `main`'s code, or with the fix taken out, and failed on its assertion: the count (`agenda_cmd_tests`, and `journal-month-words.spec.ts` on the real backend), the chain of reverts (`undo_redo_tests`), the asks of the walk (178 for 9), Back (`android-phone.spec.ts`), and the two looks and the picture's place (`journal-day-picture.spec.ts`, 783.5 for 863) in a real browser. Each condition of the two changed queries was taken out once: four were caught, and that a redo keeps its edit out of the group was not, so `undo_page_group_takes_a_redone_edit_once` is new.

Two tests were green on `main` at first. A date under an undeclared property is kept as text, which is no agenda date, so the spec and the conformance fixture declare it; and Month's cell reads the same before its counts are in, so the spec waits for the day's name first.

**Existing assertions edited.** `forced-colors`, "only the chosen view of the journal is marked": it asked for a bar in the page's own colour, and there is no bar now. The plan pin of the undo group (`history_cmd_tests`): the search for an undo's own undo has a new alias on the same index.

**Independent review.** Three findings, none blocking; every red it re-ran failed as said above.

| Finding | Disposition |
|---|---|
| A dated task on a template page is listed by Month and not in the agenda, so it still takes the dot of a dated line | noted on #7338: whether the day's lists show a template's tasks is the maintainer's to say, and Day and Week read the same list. It is so on `main` |
| `verify_undo_targets_in_tx` looks one step past an undo | stays: only a toast's *Undo* asks it, so the toast would have to outlive two reverts in History, and the second inverse writes the text the block has |
| An undo reverted twice, and the older revert reverted: the walk follows the newer one, and one Ctrl+Z does nothing | stays, as on `main`: it needs three reverts of one edit out of order |

**A flake met in this PR's CI.** `page-title-scrolls.spec.ts`, "the formatting bar sticks right under the top bar", failed 6 times in 60 on `main`. While the row of recent pages slides away the text is 1/64 px off, so Playwright took the line for one that moves, and scrolled it to the foot of the window, which left the page 100 px down. It is the measuring and not the app: the bar sticks from 128 px on, and the 28 px between are the page's own path line, still in view; at 128 px and beyond it stood right under the top bar each time. The test waits until the row is quite away: 200 of 200 pass. A wait on the rounded distance was not enough (8 of 150 failed).
