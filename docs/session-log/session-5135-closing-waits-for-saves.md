# Session 5135 — Closing the window waits for the saves on their way

The gap #7631 left: saves of one block go out one at a time, so a second one can still be in the page when the app ends. No issue; the brief named it.

**What the close waited for.** Nothing. Without the tray icon the window was destroyed and the process ended, so even the save already sent was lost while the database was busy. *Quit* in the tray slept one second, whatever was unanswered. A block that was left has no draft until its save fails, so neither copy survived.

**Now.** Closing without the icon and *Quit* are one path in `tray.rs`: hide the window, tell the page, and end when it says so or after ten seconds. The page (`saveBeforeExit`, `src/lib/unanswered-writes.ts`) commits the focused block, waits for every tracked write, and only then writes the draft of what only leaving a block saves. In that order the draft has its base, which it lacks while a save is unanswered. *Restart* and *Install & restart* call it too.

**Decisions.**

- The writes are tracked where they were already gathered: `holdUndo`, which every write of a page store takes, `trackPageFlush`, the drafts, and page mode's queue.
- The delete of a draft once its save lands is waited for as well. Left behind, the older text in it would be written over the saved one at the next start.
- Tauri's own `onCloseRequested` in the page was not used: a page that hangs could then never be closed.
- The app ends by destroying its window. `exit` has the window-state plugin read the window again, and a hidden one often no longer reads as maximized.
- The page says when it listens and when it stops. Before that, and on the crash screen, nobody would answer, so closing ends the app at once as it did.

**Review.** Three findings, all fixed here. Closing a maximized window lost that it was maximized (six of eight closes, none on `main`). A window closed while no page listened left a hidden process for ten seconds, and starting Agaric again in that time showed a window that then died. A page title being typed was lost, on `main` too; it is saved on `pagehide` now, and so is the draft of *Edit as Markdown*, which was stored 300 ms after a key.

**Not covered.** macOS's `Cmd+Q` and the end of the desktop session end the process without asking the window. A second launch while the app is still saving is handed to it. Text typed in a dialog that has not been submitted was never saved by closing, and is not now. The maximized window was tried on X11 only.

**Reds.** `e2e-tauri/keep-running.e2e.ts` holds the database's write lock while the app ends. On `main`'s binary closing lost both saves and *Quit* the queued one. Without the limit in `tray.rs` the last test fails. It watches the window, not the process: the app's exit has its own wait for the database's upkeep (`compact_when_due`), which the lock the test holds can keep waiting. With `exit` in place of destroying the window, both tests of a queued save come back unmaximized; without keeping the state before *Quit* hides it, that one does; without the title's `pagehide`, the title test fails.

**Existing assertions edited.** `useTray.test.ts` looked for the process plugin's `exit`; the page now tells the backend.

Ran: `keep-running`, `editor-durability` and `smoke` on the real binary; vitest related to the changed files; the `tray` tests. A draft of *Edit as Markdown* typed right before closing came back on the real binary, by hand.
