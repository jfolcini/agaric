# Session 4961 — A page awaiting its purge: what is written on it meanwhile is kept

Item 2 of the inbound-sync findings (session 4916 shipped the others in #7607). Found by reading the code; reproduced here before any fix.

**The failure.** A peer purges page P. This device's import takes P out of its engine and leaves P's rows for the sweep that ends the pull (`sync_deferred_purges`). If the pull never ends (the session drops), P stays on screen and editable. A block created under P, or moved there, is a live row whose `parent_id` or `page_id` is in the purge set, so `sweep_deferred_purges_if_last` failed at commit on the foreign key (SQLite 787). The deferred rows stayed, so every later pull from every peer failed the same way, for good. An edit of an existing block of P in that window reached SQL alone and was purged with the page, silently.

**The fix.** The sweep rescues before it purges (`sync_protocol/deferred_keep.rs`), the way `loro/engine/keep.rs` keeps text written before an import (#6561):

- A block created under a purged one goes to the Trash under a new page with the purged page's title, in SQL and in its space's engine, and the user gets the existing "kept in Trash" toast (`SyncEvent::LocalTextKept`), from a pull and from a snapshot catch-up.
- A purged block edited since goes there too, with its id. An edited page is its own Trash page. Only the edited blocks are kept: an unedited block under an edited one is purged, as the purging device saw it.
- A block an engine still holds was moved under the purged page, and the move reached no engine. It goes back where its engine has it, with its descendants, and into the Trash if the page it came from was trashed since. No Trash page for it: nothing of it was unseen.
- A kept block with no text anywhere under it is purged with the page, as `keep.rs` leaves one.
- Each purged page is rescued under its own savepoint. One that cannot be kept stays, with the deferred rows above its strays, for the next sweep; the rest of the sweep purges.

**How the sweep knows a block was edited.** Nothing recorded it: the edit finds no engine node and takes the SQL-only arm. Migration 0142 (approved by the maintainer for this one column) adds `sync_deferred_purges.edited`. The SQL-only arms of the text edit and of the property write (which also carries todo state, priority, due and scheduled dates) set it in the edit's own transaction, and only for a local edit: a replayed op does not. Without the flag the choice was to keep every block of every deferred page (no purge ever completes on a device that was offline) or none.

Writes that set no flag, and why: a tag, alias, attachment or property-delete write does not take the SQL-only arm (it reaches the engine's own lists whether or not the block's node is there) and adds no text; a delete or a move of a block awaiting its purge adds nothing the purging device did not see. So a block that only gained a tag or an attachment in that window is still purged with its page.

**Known limits.** A purged page that was also trashed locally resolves no space, so its strays wait (the rows stay) until it is restored or the stray is moved. A failure seeding the kept page into the engine, after the purge, fails the whole sweep: by then the transaction cannot keep one page back. Neither was reproduced as a user-visible failure.

**Reds.** `just falsify` on the finished code, one production change each:

- The rescue switched off (the sweep as it was): all thirteen `deferred_keep_tests` and `a_catchup_whose_sweep_keeps_local_text_says_so` fail, the ones that write under the page on `the sweep: Database(Database(SqliteError { code: 787, message: "FOREIGN KEY constraint failed" }))`.
- The flag never set (the write in `edit_reaches_sql_alone` switched off): `a_local_edit_of_a_block_awaiting_its_purge_marks_it_for_the_sweep` (`left: []`, `right: ["01HZ00000000000000000000C7"]`), `an_edit_that_rolls_back_leaves_the_block_unmarked` on its control ("the mark is written with the edit", `left: 0`, `right: 1`), and the QUIC end-to-end `what_b_writes_on_a_page_awaiting_its_purge_is_kept_in_bs_trash_over_quic` ("B's Trash page holds the edited block and the written one": the edited block is gone).
- The flag set for a replayed op too (`if true`): `a_replayed_edit_of_a_block_awaiting_its_purge_does_not_mark_it` (`left: ["01HZ00000000000000000000C7"]`, `right: []`).

The independent reviewer re-ran the three above and added four, each one production change and red on the predicted test: the top-level put-back off (the two moved-block tests), the put-back under a created block off (`a_block_moved_under_a_created_one_goes_back…`), a rescue error propagated instead of left for the next sweep (`a_page_whose_blocks_cannot_be_kept_waits_and_the_rest_is_purged`), and the textless check forced true (the two textless tests). It also probed the premise with real ops: a `MoveBlock` of an engine-held block under a page awaiting its purge writes SQL alone, and a `CreateBlock` there is held by no engine, so the raw-SQL create and move in the tests match what the ops leave.

The rolled-back half of `an_edit_that_rolls_back_leaves_the_block_unmarked` has no red: the hook takes the edit's connection, so it cannot write outside the edit's transaction. The test pins the property; its control assertion is the part shown red.

**Also here.** Five tests in `loro_sync_tests.rs` call `sweep_deferred_purges_if_last`, whose signature changed (a device id in, `Swept` out); only those calls were edited. One line in `src-tauri/migrations/AGENTS.md`, approved by the maintainer after #7607's open point: a migration that rebuilds `blocks` ends by deleting the `derivation.%` records, or boot does not rerun the caches the rebuild emptied.

**Mutation.** `cargo mutants --in-diff` over the branch's non-test Rust, in a throwaway worktree: 61 mutants. 44 caught by the run, which stopped at its time limit two short; those two (`sweep_after_catchup` and `merge_snapshot_catchup` returning `Ok(())`) were applied by hand with `just falsify` and are caught (4 and 8 `snapshot_transfer` tests fail). 13 unviable. Two survived the run:

- `+` to `-` in `complete_pull_session`, where the session adds what the sweep kept to what it purged. Real: no test in the crate ended a pull with a sweep that kept anything. `a_pull_whose_sweep_keeps_a_block_counts_it_and_fans_it_out` now kills it (`left: (Some(1), …)`, `right: (Some(5), …)`).
- `hydrate_space_block_into_own_engine` returning `Ok(())`: the run tests a mutant with its own crate's tests only, and this function's are in the app crate. Applied by hand, `the_hydration_brings_a_stranded_local_block_to_the_engine_and_the_peer_6525` fails (`left: None`, `right: Some("under Y")`). The diff only changed how the function passes its arguments on.

None left alive; nothing added to `mutation-accepted.tsv`.

**Suites.** `scripts/push.sh` before the review: the pre-commit and pre-push hooks over the range, and every crate's tests because a migration changed (8721 passed, 19 skipped), doc-tests, and the `sqlx prepare --check` lane. The reviewer re-ran the same range (8721 passed), `just clippy`, and both hook stages. Not run locally: the bridge and WebdriverIO lanes (`just e2e-related` picks them whole for a migration, so CI's run is the check) and the benches: the sweep is timed by `bench_sweep_deferred_purges`, so `lanes=bench-slo` is dispatched on the branch before merge.
