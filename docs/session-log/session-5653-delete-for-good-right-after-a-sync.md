# Session 5653 — A page is deleted for good right after a sync moved a block off it

#8251, for release 1.2.0. The independent review of #8250 found the refusal; session 5649 closed its certain form.

**What failed.** A sync brings the move of a block off a page that is in the Trash here. Until `RebuildPageIds` has run, the block is under its new page by `parent_id` and still names the old one in `page_id`. A purge deletes by the parent chain, so the deferred foreign key failed at commit: `FOREIGN KEY constraint failed`. All three commands did it (`purge_block_inner`, `purge_blocks_by_ids_inner`, `purge_all_deleted_inner`), since all go through `block_cleanup::purge_subtree_tables`.

**The fix.** The purge that arrives by sync already gives such blocks the page they are on now. That helper, `take_page_ids_off`, moved from `agaric-sync` to `agaric_store::cache`, which both crates see, and `purge_subtree_tables` calls it first with the ids it is about to delete.

**Ways in that need nothing.** Undo and redo: a purge has no inverse, so neither runs one. MCP has no purge tool. The 90-day clean-up of the Trash calls `purge_blocks_by_ids_inner`. `purge_block_sql_cascade`, the third copy of the chain, runs only when a purge op is replayed: that op committed together with its deletes, after which no row can name the purged page.

**The random histories.** `EVERYDAY_AT_ONCE=1` has a device go on right after an import's commit, with the rebuilds held back until its next whole sync or a restart, so the window does not hang on the clock. A purge by chance alone hardly ever fell into it (460 histories without the fix did not find the fault), so half of these pulls are followed by one. The weekly lane runs it in the job that also fails writes.

**Trap.** With that option one history failed on a stale search row: "A deletes block2; B syncs from A and goes on at once; A deletes page0; B is saved and restarted; B syncs from A and goes on at once; B is killed and started again" (seed 82510224, before half of the pulls had a purge after them, so the seed gives another history now). It was the harness. The app's sweeper recounts the retry rows at each tick, and only over a count above 0 is a row deleted once its work is done. The harness's restart swept without the recount, so the rows stayed, leased for a minute, and the second start's sweep skipped the same work seeded again. The restart now recounts first.

**Reds.**

- `cargo nextest run -p agaric --lib -E 'test(right_after_a_sync_moved_a_block_off_it_8251)'` before the fix: `one page`, left `Err("… (code: 787) FOREIGN KEY constraint failed")`, right `Ok(1)`.
- The same test with the call made only `if bind.is_some()`: the same refusal for `all of the Trash`.
- The search with the call taken out, two devices from seed 82550000: seed 82550154, "A deletes page1; B drags block3 to page0; A syncs from B and goes on at once; A deletes the last deleted for good", `FOREIGN KEY constraint failed`.

**What ran.** `just check-be` (clippy, 9393 tests of the whole workspace). On the harness as merged, 600 random histories with the option on, pages moving between spaces and failed writes, half of them on two devices (from seed 82620000) and half on three (from 82630000), none failing; 1320 more passed before the recount below. The bridge and WebdriverIO picks were each the whole lane, left to CI.

**Review.** Two findings, both fixed. The new runtime query was missing from `dynamic-sql-baseline.txt`: the purge's member set is one of three query shapes, so no `query!` can read it, as with the two queries already counted in that file. The harness's restart first made every retry row due, for a wrong reason and hiding work that is really backed off; it now recounts as the app does.
