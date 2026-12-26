# Session 5381 — the integrity check ends a test's sync

*App health* compares every row and derived table with a rebuild. The sync tests compared the two devices with each other, so a fault both had, or one in a derived table, passed. The tests that sync two devices do it through `pull` in `two_device_move_tests.rs`: it now stores the peer's op log, as a session does, and ends in that check, the random histories of `two_device_move_proptest.rs` included.

The work started as commit 50d9f4b91 on `claude/sync-tests-check-integrity`, written for 1.1.0 and never reviewed. It was brought onto a later `main` with its production code taken out first: eight tests went red, for three faults of the app.

- **"Last edited" of a page stayed old when a sync brought blocks to it.** An op raises the page its block is on when it lands; what one device wrote under a block is newer than another device's move of that block, and nothing raised the page the block went to. The page-id rebuild and the carry to a moved page now raise it (`raise_last_edited_where_blocks_went`). Red: `a_page_is_last_edited_when_a_block_a_sync_brought_to_it_was`, and four tests in `carried_to_the_new_space_tests.rs` through the check.
- **A block that goes to the Trash with one another device deleted kept its inherited tags, and on a moved page its row in the search index.** An import now drops the inherited tags as a local delete does (`remove_subtree_inherited`), and `reproject_rows` returns what it swept, so the caller's fan-out reaches it. Red: `a_block_the_other_devices_delete_takes_inherits_no_tag`, and `a_carried_delete_takes_what_the_other_device_put_under_it_7775` through the check.
- **An alias written while another device took the page out of a space still claimed its name there.** After a pull that broke off, removing the alias handed it back to the page. `page_alias_claims` lists only pages the doc holds. Red: `an_alias_added_while_a_peer_took_the_page_out_claims_nothing`, and `the_later_of_two_edits_around_a_cut_off_pull_is_kept_7775` through the check.

Each fix was then broken alone, and the tests named went red on the divergence predicted. The command is `just falsify <file> <old> <new> -- bash -c "cd src-tauri && cargo nextest run -p agaric -p agaric-engine -p agaric-store -p agaric-sync --no-fail-fast -E 'test(/spaces::/) | test(/alias/) | test(/rebuild_page_ids_raises/) | test(/apply_remote_of_a_delete_drops/) | test(/rederive_under_gives/)'"`, with:

| File | Old | New |
|------|-----|-----|
| `agaric-store/src/cache/page_id.rs` | `super::pages::raise_last_edited_where_blocks_went(tx, &moved).await?;` | `let _ = &moved;` |
| `agaric-sync/src/sync_protocol/carry_writes.rs` | `agaric_store::cache::raise_last_edited_where_blocks_went(tx, &changed).await?;` | `let _ = &changed;` |
| `agaric-sync/src/sync_protocol/loro_sync.rs` | `if !reprojected.stamped.is_empty() {` | `if true {`, then the same with `false` |
| `agaric-sync/src/sync_protocol/loro_sync.rs` | `swept.iter()` in `reproject_rows` | `swept.iter().take(0)` |
| `agaric-engine/src/loro/engine/aliases.rs` | `pages.retain(\|page_id\| self.contains_block(page_id));` | `pages.retain(\|_\| true);` |

A mutant runs its own crate's tests only, so the store and the sync crate each got one: `rebuild_page_ids_raises_last_edited_of_the_page_a_block_went_to` and `apply_remote_of_a_delete_drops_what_the_blocks_under_it_inherit`, which also holds that a block the import only edits keeps what its children inherit. `just mutants-diff` ran 15 mutants and caught 14; the one missed replaced `rederive_under` whole, which no test of the sync crate reached, and `rederive_under_gives_a_moved_block_its_page_and_the_page_its_last_edit` catches it now.

Left out of the commit:

- Its `taken_to_the_trash`. #7909 put the same lines on `main` meanwhile. `a_block_the_other_devices_delete_takes_is_not_in_the_search_index` stays: it is the test of those lines that reads the search index, through the check. Without them it goes red with seed 8 of `three_devices_lose_nothing_in_everyday_use` and, in the sync crate, `concurrent_delete_vs_move_into_subtree_converges_deleted_at_on_both_peers`, which reads the changed set.
- Its `remove_inherited_by`: the store already had the removal a local delete runs.
- Its `settle_unchecked` for the random test, and the check in `settle` alone: 22 tests pull and never settle. With the check after every pull the random test took 56 s of its 120 s in the reviewer's run (44 s with the check in `settle` only), and on `main`'s CI it is under the 60 s that would list it as slow.

Found and left: of those lines from #7909, the half for blocks swept in another space's doc (`swept_elsewhere`) is reached by nine tests, and none goes red when it is taken out. It is `main`'s, and #7901 removes `defer_doubled_blocks` with it.

Decisions:

- The file counts are left out of the check: these tests send no file and run no cleanup, and five tests with files report `attachment_blobs.refcount` otherwise.
- The end-to-end sync peer (`src-tauri/diagnostics`) does not run the check. It runs only in the real-binary lane, which this session did not try.
- The two alias fixtures claimed aliases for pages the document did not hold; they create the pages now.

For #7901 (one document for the vault): the page-id rebuild's raise, the inherited-tag removal in Pass C and the tests stay. The raise in `rederive_under` and the swept blocks `reproject_rows` returns go with `carry_writes.rs` and the deferred sweep. `claude/one-doc-7-purge-mark` already filters `page_alias_claims` the same way.

The independent review found nothing in production code. Its findings, all fixed here but the last:

- The log's table swallowed the paragraph after it.
- The log called the search-index test the only one of #7909's lines with a fixed history; the sync crate has another.
- `docs/architecture/data-and-events.md` still said an op alone raises `last_edited_ms`.
- The oracle's owner text for `block_tag_inherited` did not name Pass C.
- The check ran in `settle` only, and 22 tests pull without settling. It runs after every `pull` now.
- `swept_elsewhere` is still without a test that needs it: left, as above.
