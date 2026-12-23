# Session 5135 — Closing the window waits for the saves on their way

The gap #7631 left: saves of one block go out one at a time, so a second one can still be in the page when the app ends. No issue; the brief named it.

**What the close waited for.** Nothing. Without the tray icon the window was destroyed and the process ended, so even the save already sent was lost while the database was busy. *Quit* in the tray slept one second, whatever was unanswered. A block that was left has no draft until its save fails, so neither copy survived.

**Now.** Closing without the icon and *Quit* are one path in `tray.rs`: hide the window, tell the page, and end when it says so (`exit` of the process plugin) or after ten seconds. The page (`saveBeforeExit`, `src/lib/unanswered-writes.ts`) commits the focused block, waits for every tracked write, and only then writes the draft of what only leaving a block saves. In that order the draft has its base, which it lacks while a save is unanswered. *Restart* and *Install & restart* call it too.

**Decisions.**

- The writes are tracked where they were already gathered: `holdUndo`, which every write of a page store takes, `trackPageFlush`, the drafts, and page mode's queue.
- The delete of a draft once its save lands is waited for as well. Left behind, the older text in it would be written over the saved one at the next start.
- Tauri's own `onCloseRequested` in the page was not used: a page that hangs could then never be closed.
- `app.exit` is not implemented in Tauri's mock runtime, so the Rust test shows only that closing asks the page first.

**Not covered.** macOS's `Cmd+Q` and the end of the desktop session end the process without asking the window. A second launch while the app is ending is handed to it. A window closed before the page listens, or after the page crashed, ends after the whole ten seconds. Text typed in a dialog that has not been submitted was never saved by closing, and is not now.

**Reds.** `e2e-tauri/keep-running.e2e.ts` holds the database's write lock while the app ends. On `main`'s binary closing lost both saves and *Quit* the queued one. Without the limit in `tray.rs` the last test fails.

Ran: `keep-running`, `editor-durability` and `smoke` on the real binary; vitest related to the changed files; the `tray` tests.
