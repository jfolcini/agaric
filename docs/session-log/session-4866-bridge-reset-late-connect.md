# Session 4866 — the bridge's reset no longer races a late connection

`headless_bridge::a_reset_stays_within_its_budget` failed under load with "Directory not empty" on the vault `Bridge::reset` removes (#7513). A listing of what was left showed a single file, `notes.db`, created after `remove_dir_all` had unlinked it.

**Cause.** sqlx-sqlite opens a connection on a thread of its own (`ConnectionWorker::establish`). When a task of the discarded app is aborted mid-acquire, the pool's permit is released and `close()` returns, but the thread still opens the vault path, and its default create flag makes a new `notes.db` inside the directory being removed.

**Fix.** `reset` renames the vault aside before removing it, so a late open finds no path to create. It is a test-harness fix; the app never deletes its own vault.

**Ran.** Under 8 busy-loop CPU hogs on a 4-core box, the test hit the error 3 times in about 70 runs before the fix (runs 1 of 15, 34, 12), and 0 times in 60 runs after it. The 8 `headless_bridge` tests pass.
