# Session 5621 — tests that failed now and then

Eight places in the tests failed on busy machines, cause unknown. The method was to find the order of events that breaks each one and force it, with the late answers and frames of `e2e/helpers/fixtures.ts`, late timers and messages, a slowed processor (`Emulation.setCPUThrottlingRate`), and many copies of a unit test at once.

**The caret back to the notes** (`e2e/rename-nested.spec.ts`) was the app's fault. With the title changed, a click on a note opens the note and also asks about the pages under the renamed one. On a slow machine the question is there before the note's editor. A press on a note that is not open yet leaves the focus on the page's scroller, not on the body, and the question took the scroller for what had the focus: the caret never came back. `rememberFocus` now sees the opening note through the scroller, and `openAgain` gives the focus to an editor that opened meanwhile. #8211, merged the same night, ends a waiting edit behind a menu but not behind this question, which counts as the editor's own (`data-editor-portal`), so it needed both halves.

**A press on the next cell of a table** (`e2e/advanced-query-saved-views.spec.ts`) was mended by #8176 before this session: the save's notice slid in under the held press. The failures were seen on a branch without that line. With the line taken out and the press held longer it fails each time; with the line in, never.

**A deleted file comes back before the words** (`e2e/undo-from-message.spec.ts`) was the app's fault too. A page's undo steps stood in the order in which the backend answered. A save that answered after a newer delete went on top of it, or into its step, and Ctrl+Z took the words back. `onNewAction` puts a step where its ops' numbers say.

**`MoveToPageDialog.test.tsx`** typed three letters and Enter against a real 300 ms pause. A machine that takes longer over the letters gets the search's answer first. The search now has no answer in that test.

**`PeerListItem.test.tsx`** had two faults. "5 minutes ago" was counted when the file was read, and the row said six once the file's tests took a minute to get there; `PairingPeersList.test.tsx` and `AppSidebar.test.tsx` had the same. And its slowest test ran into the 20 s limit with 24 copies at once, most of its work being an address typed key by key; the addresses are pasted now.

**Not reproduced:** `copy-blocks.spec.ts`, *a shortcut, a key that types nothing…*, since #8201; `page-mode.property.test.ts`, whose rare draws #8184 mended; `mirror-spaces.spec.ts`, since #8182; `property-datetime.spec.ts`, *a local date and time set in the drawer…*; `theme-overlay.spec.ts` and `pdfjs-v6-smoke.spec.ts`, which failed here only when the machine gave out: the app took more than 15 s to start, or the kernel killed browsers and test workers for lack of memory. The numbers are in the pull request.
