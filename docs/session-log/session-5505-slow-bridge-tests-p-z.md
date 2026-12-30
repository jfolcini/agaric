# Session 5505 — Slow browser tests p to z, and a dialog that could open under its own backdrop

51 browser tests of the real backend named p to z took more than 6 s, the slowest 26 s. None does now: the slowest takes 5.6 s. No test checks less.

**Every test on the bridge gained from two causes.**

- *An answer right behind an event waited some 40 ms*, until the browser acknowledged the event. The bridge now sets `TCP_NODELAY`.
- *`expect.poll` looked again after 100, 250, 500 and then every 1000 ms.* It now looks every 100 ms, so a test goes on when what it waits for is there. The time it may wait is the same.

**What else changed.**

- Tests that did two or three things in a row are now two or three tests: the code and address formats, the page mode toolbar, literal markers, cut and copy in page mode, rows that hand the focus on, a page created and a date picked, and what a quick capture keeps.
- `perf.spec.ts` looked once a second whether the calls had stopped. The page now looks every 50 ms, and goes on when for half a second no call was made or waited for its answer. A picked date is saved later than that, so its test waits for the save first. Pages, Tags and Search open on 200 rows and not 500, which is still over three times the rows they may draw.
- The long page of page mode gets its states and dates in batches and not one call a block.
- Where a press waited for a message or a menu to finish moving, the test asks for reduced motion or closes the message.

Seconds, each test alone on a quiet machine:

| Test | Before | After |
|---|---|---|
| `perf`: opening Tags, Pages, Search | 26.1, 8.1, 7.8 | 3.6, 3.7, 4.4 |
| `perf`: a page created, a date picked | 11.4 | 4.0 and 5.1 |
| `perf`: a second picker | 7.6 | 4.9 |
| `page-mode`: a long page, three widths | 26.0, 25.8, 25.4 | 3.2, 3.3, 3.0 |
| `page-mode`: literal markers | 7.6 | 3.7 and 3.7 |
| `page-mode`: Cancel, or Save with nothing changed | 6.4 | 5.6 |
| `page-mode-block-menu`: bulk, move and merge, Delete | 9.4, 7.3, 6.4 | 4.8, 5.0, 5.5 |
| `page-mode-durability`: Ctrl+Z and Ctrl+Y | 6.6 | 5.5 |
| `page-mode-toolbar` | 7.9 | 4.9 and 3.0 |
| `pages-batch-actions`: Select all | 12.3 | 3.5 |
| `pages-reopen`: no list call | 12.1 | 3.0 |
| `pages-view`: eight tests past the first 50 pages | 7.8 to 9.6 | 1.9 to 3.4 |
| `paste-lands`: within a page, three places | 7.1, 6.9, 6.9 | 4.7 to 4.9, and 2.6 to 2.7 |
| `paste-lands`: three others | 6.1 to 6.5 | 4.8 to 5.3 |
| `properties-table-and-refusals` | 6.1 | 3.4 |
| `query-blocks`: sort and Load more | 6.1 | 4.1 |
| `query-table-columns`: three tests past the first page | 7.1 to 8.3 | 2.1 to 3.5 |
| `reload-keeps-editor`: four tests | 9.6 to 10.2 | 3.5 to 3.9 |
| `search-filters`: Due date | 6.5 | 2.5 |
| `side-pane`: by keyboard alone | 10.2 | 3.1 |
| `tag-page-table`: 120 pages | 13.8 | 3.5 |
| `ticked-blocks`: the cursor far down | 8.3 | 3.8 |
| `typing-formats`: code, both modes | 8.8, 8.2 | 4.8 to 5.4, six tests |
| `typing-formats`: an address, both modes | 6.9, 6.4 | 4.0 to 4.7, four tests |
| `typing-formats`: an address corrected | 6.3 | 5.3 |
| `undo-from-message`: the Pages list | 6.1 | 4.0 |
| `undo-older-stays` | 8.3 | 3.9, 3.2 and 3.2 |

`task-rows-undo` *the focus goes on* (7.9 s) was divided in #8113 meanwhile; that version stands.

The run of all 143 specs also found `space-move-property-loss` at 6.0 s; it takes 2.4 s without the animations.

**The app was at fault twice.**

- *A question none of whose buttons could be pressed.* The quicker `rename-nested.spec.ts` failed about once in 60 runs. A dialog's backdrop closed in 150 ms and the dialog in 200 ms. Asked for again between the two, the dialog kept its place and got a new backdrop above it, for good. Dialogs, questions and sheets now leave together with their backdrop.
- *Ctrl+Z right after* Move to space *took back the change before the move.* `undo-from-message.spec.ts` failed once in 15 runs with the processor busy. The app first asks what the move would remove, and undo waited only for the move itself. It now waits from the press on.

**Three tests were at fault.** `paste-lands.spec.ts` read the stored order once, which could be just before the pasted block moved in, and then waited for the page to show that; it reads both again now. `query-table-columns.spec.ts` clicked elsewhere within the 50 ms after a drop in which dnd-kit takes every click; it now waits that out as the other drag tests do.

The random test of the revealed Markdown marks failed in this PR's own run. An arrow that leaves a half-changed address takes its link off, in both of its editors, and it took that for an edit of its own and left the second editor's caret behind. It passed CI's failing case and 18,000 more.

`removed-picture.spec.ts` failed four times in the same run; #8101 and #8105 fixed that.

Every changed test was red once on a planted fault. With the processor busy each passed 15 times, and the two at fault and the two of `perf` last divided 60 times. All 143 specs passed alone but for the failures named above.
