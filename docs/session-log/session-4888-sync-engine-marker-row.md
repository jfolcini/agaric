# Session 4888 — Integrity check: the retired Personal-to-Work marker, a copy button per group

The desktop reported one "Disagreements with the sync engine" row in Settings › App health: `engine.block_properties.row` on the Personal space block, key `personal_to_work_migration_v1`, held by `block_properties` and absent from the space's Loro doc.

The boot migration that wrote it was retired in #4132. It wrote the marker straight into SQL, so no engine ever held it, and the op log that would have carried it is past its 90-day compaction. Nothing reads the key any more. Migration 0140 deletes the rows, and the key leaves `INTERNAL_PROPERTY_KEYS` in `op.rs` and `src/lib/block-utils.ts` with the tests that seeded it as a stand-in bookkeeping key.

The user copied the report by selecting its text, because the one Copy button sits under every group. Each group now has *Copy these rows*, the same Markdown as the report's Copy for that group's artefacts only, samples still left out.

Trap: running the oracle outside the app on a fresh `LoroState` reports nothing, because no engine is loaded and `engine.*` compares only the blocks an engine holds. Rehydrate the registry first (`peer_epoch::load_peer_epoch`, then `snapshot::rehydrate_registry`, as `recover_and_bootstrap` does) and the row shows up.

Checked: the oracle on a copy of the desktop vault reports this one row on 1.0.12, and 0 divergences once 0140's statement has run on the copy. `block_properties_0140_drops_personal_to_work_marker` falsified with `just falsify`. Ran the migration nextest filter, the two vitest files, the IntegrityCheckSection vitest file (the per-group copy test falsified), and `npm run typecheck`. `references-sort.spec.ts` is a bridge spec; it did not run locally (this machine's Playwright browser is missing), so CI's bridge lane is its check.

The phone also reported two `engine.blocks.position` rows, a different defect; it is not in this PR.
