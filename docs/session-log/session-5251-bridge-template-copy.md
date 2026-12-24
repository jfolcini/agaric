# Session 5251 — The bridge copies its template through SQLite

A bridge run failed once before its page opened: "copy the template to …: No such file or directory". `Bridge::open_copy` copied the closed template vault file by file.

- Cause: the closed app's vault is not always closed. `Pool::close` drops an acquire that is still connecting, and sqlx runs each connection on a thread of its own, so one can outlive the pools (#7513 was the same thread, in `reset`). As the last connection it folds the `-wal` into `notes.db` and deletes it. Watching the template after `shutdown()` under load showed this in 3 of 392 boots, up to 17 ms late. Nearly the whole new vault is still in the `-wal` then, so a copy could also have lost commits without an error.
- Fix: the copy takes the database with `snapshot_vault`, the `VACUUM INTO` the daily snapshot uses, which reads through the `-wal` under SQLite's locks. The other files are copied as before. A reset's median is about 32 ms here, against a budget of 300 ms.
- Trap: about 290 plain `Bridge::start` calls under load never failed. The test opens and closes connections on the template while it resets, and first keeps a vault whose commits are still in the `-wal`. It checks a page it made: the two spaces have fixed ids, so an empty directory boots to the same ones.

Red, `cargo nextest run -p agaric-tests -E 'test(a_copy_is_whole)'`: with `bridge.rs` as it was before, the reported message, 3 of 3; with a plain `std::fs::copy` of `notes.db` alone, the page is `not_found`, 3 of 3. Ran: the `headless_bridge` tests, `just clippy`, and four advanced-query specs on the bridge.
