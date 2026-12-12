# Session 4789 — Fix flaky tests

Set out to fix the flakes on `main`. Scanning the last 500 workflow runs found one test flake: `history_lists_a_purge_and_the_purged_blocks_ops_in_its_space_7343` failed once on `main` (run 48886641967) and passed on the next push. The other reds in that window were not flakes: npm-audit failing on new advisories, a registry outage answering the provenance check with a bare `OK`, and the weekly `stale-pins` and `e2e-coverage-map` lanes.

**Cause:** the test expected the purged descendants in creation order, but `BlockId::new` is not monotonic: two ids made in the same millisecond order by their random part. The failing run had `under_b` sort after `under_a`. The command sorts the ids (`descendants.sort_unstable()` in `commands/blocks/crud.rs`), so the expected list is now the sorted ids.

**Red:** with the command's sort removed, the test fails on the `in id order` assertion.

**Ran:** `cargo test -p agaric-tests --test commands history_lists_a_purge`.
