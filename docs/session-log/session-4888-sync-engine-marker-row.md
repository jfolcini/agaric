# Session 4888 — Sync-engine disagreements on both devices: a retired marker, and ranks after a purge

The desktop reported one "Disagreements with the sync engine" row in Settings › App health: `engine.block_properties.row` on the Personal space block, key `personal_to_work_migration_v1`, held by `block_properties` and absent from the space's Loro doc.

The boot migration that wrote it was retired in #4132. It wrote the marker straight into SQL, so no engine ever held it, and the op log that would have carried it is past its 90-day compaction. Nothing reads the key any more. Migration 0140 deletes the rows, and the key leaves `INTERNAL_PROPERTY_KEYS` in `op.rs` and `src/lib/block-utils.ts` with the tests that seeded it as a stand-in bookkeeping key.

The user copied the report by selecting its text, because the one Copy button sits under every group. Each group now has *Copy these rows*, the same Markdown as the report's Copy for that group's artefacts only, samples still left out.

Trap: running the oracle outside the app on a fresh `LoroState` reports nothing, because no engine is loaded and `engine.*` compares only the blocks an engine holds. Rehydrate the registry first (`peer_epoch::load_peer_epoch`, then `snapshot::rehydrate_registry`, as `recover_and_bootstrap` does) and the row shows up.

Checked: the oracle on a copy of the desktop vault reports this one row on 1.0.12, and 0 divergences once 0140's statement has run on the copy. `block_properties_0140_drops_personal_to_work_marker` falsified with `just falsify`. Ran the migration nextest filter, the two vitest files, the IntegrityCheckSection vitest file (the per-group copy test falsified), and `npm run typecheck`. `references-sort.spec.ts` is a bridge spec; it did not run locally (this machine's Playwright browser is missing), so CI's bridge lane is its check.

The phone reported two `engine.blocks.position` rows: two siblings swapped in SQL. A purge deleted rows and left a gap in the group's stored ranks, while the engine ranks the rest densely. An import writes that dense rank only to the blocks it changed, or to the group from its first structural change on, so over a gap the rank ties with or passes an untouched sibling's. The desktop's op log fits: the phone purged three blocks under one parent, and minutes later the desktop changed a property on one of their siblings and inserted another. The phone's own database could not be read (a release build), so the ranks it held are inferred. Local creates and moves were safe, since they rewrite the group when its ranks are off.

Every purge path now ranks the groups it took blocks from densely again (`record_purged_groups` / `rank_purged_groups` in `loro/projection.rs`): the commands through `purge_subtree_tables`, the applied op through `purge_block_sql_cascade`, the inbound sweep through `project_purge_blocks_to_sql`. A group is a parent's children or a space's top-level pages. It keeps the stored order, so it does not repair a pair already swapped; moving either block does, since a move rewrites its group. `an_append_after_a_purge_left_a_gap_writes_the_whole_group_6527` pinned the gap itself, so it now opens one by hand and is `an_append_after_a_gap_writes_the_whole_group_6527`.

Red first: `an_insert_imported_after_a_local_purge_keeps_sql_in_engine_order` showed the swap before the fix.

`purge_commands_leave_sibling_ranks_dense` and `a_purge_ranks_the_siblings_it_leaves_densely` went red with each path's ranking removed in turn. The purge, rank, trash and parity nextest filters and clippy pass; the local pre-push verify was skipped at the maintainer's request.

The same PR turns `main`'s lint job green: knip 6.56 imports `stryker.vitest.config.mjs`, which threw without `STRYKER_MODULE`. It now names no tests instead.

CI then showed the Tauri mock and seven conformance fixtures still pinning the gap. The mock's purge ranks the same groups again, and the fixtures were re-authored by the backend; each change closes a gap.

`phone-block-lists.spec.ts` also failed in CI, on the calendar rather than on this change: tomorrow's two agenda counts wrap the add button beside a wide date. It now measures the days without a scheduled count.
