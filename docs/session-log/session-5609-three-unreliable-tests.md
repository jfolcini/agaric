# Session 5609 — Three tests that failed now and then, and the two faults of the app behind them

Three tests had each failed once or twice in two days, and nobody knew why. Each cause was found by reading what the test does and forcing the order that breaks it. Two were the app's own.

**Page mode forgot what Ctrl+Y was to bring back.** `page-mode-durability.spec.ts`, *the page's undo and redo, run from outside the text*. The backend holds typed text before its answer is back, and page mode records the undo step only at the answer. A Ctrl+Z pressed in between took the text back, and the step recorded after it cleared the redo. The page's undo now waits for a save that is under way, as it does for block mode's writes (`holdUndo` in `PageModeEditor`'s `flush`). The hold is on the save alone: *Move to page…* runs behind a save and asks for the newest step to offer its *Undo*, and gets none while a hold is on. Other steps need no hold, because leaving the text queues a save behind them.

**A date editor closed as it opened.** `date-editor.spec.ts`, *the calendar follows a typed date*. #8193 changed nothing on its path: a task row's date was a popover before too. A popover gives the focus back to its button one timer after it has left the page. A click on a date in between opened the date editor, and the focus going to *View* closed it again. A click while the popover still fades was never lost, since Radix takes it for a press outside. Selects and some popovers had the cure (`keepFocusThatMovedOn`, and a flag of its own in `InfoPopover`); `PopoverContent` has it now, for every popover, so those copies are gone, and `ungroupAgenda` waits no longer for the menu to be gone.

**A test read what an effect had yet to report.** `AttachmentRenderer.test.tsx`, *image click opens the lightbox*. React runs an effect in a task of its own after the picture is in the page, and Testing Library goes on after a 1 ms timer: on a busy machine the timer is first. No click is lost there, since React runs what is due before a click. The test waits for the report. With every React task late, two more tests of the file were red, and a third read the same way: they looked for a preview's text while it still said *Loading preview…*. They wait for the text now.

**Seen red, then green.**

| Forced order | Before | After |
|---|---|---|
| The unchanged page mode test, real backend, `edit_block` answered 1.2 s late | red: `beta` for `beta two` | green |
| The unchanged date test, a timer due at once run 400 ms late | 3 of 3 red: the places are gone | 3 of 3 green |
| The attachment test, React's tasks 20 ms late | red: `[]` for the reported URL | green |

New tests: `page-mode-durability.spec.ts`, *the page's undo pressed before the save has answered* (red without the hold), and `popover.test.tsx`, *leaves the focus with a popover opened just after it closed* (red without `keepFocusThatMovedOn`).

Luck did not show the date test's fault: 170 runs on `main` passed, some with up to eight busy threads or every answer up to 900 ms late. It takes a late timer, not a late answer.

**Suites that ran.** The unit tests related to the change, typecheck, lint; on the mock, every spec that uses a popover; on the real backend, the page mode specs and those that use *Add property*, *Add tag* or `ungroupAgenda`. The whole lanes are for the CI run of the pull request (#8206).
