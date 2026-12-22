# Session 4895 — Deleting spaces, and recovering the `blocks` table

Five findings from a code read, none reproduced beforehand. Each was first shown red, then fixed, in one PR.

## What changed

1. **A deleted Personal or Work stays deleted.** Launch used to bring a soft-deleted seeded space back in SQL only (`ensure_space_block` upserted `deleted_at = NULL`, while `import_seeded_genesis` left the doc's tombstone), and to create a purged one again.
   `bootstrap_spaces` now seeds the two spaces only in a vault with no `spaces` row at all (`has_a_space`), so no marker or new state remembers "never existed". A vault that lost every space to a purge is seeded again, like a new one.
   Everything that sent a space-less block to Personal now uses `default_space`: the first live space by id, which is Personal, then Work, then the oldest user space. That covers the page backfill, the orphan-tag fallback, the orphan repair's `destination_space` (it failed the repair with a validation error once Personal was gone) and MCP's `is_default`. With no live space they place nothing.
   A vault an older build already brought back (live in SQL, deleted in its doc) is repaired at launch by `restore_seeded_spaces_deleted_in_their_doc_only`: a `RestoreBlock` op through the engine. It needs no marker, since the state it looks for is gone once repaired.
   `give_seeded_spaces_their_doc` skips a deleted row, or it would hand a deleted space a live genesis block.
2. **Recovery of a lost `blocks` table reads the delta rows.** `reproject_blocks_from_engine` builds each engine as the boot that follows does (`loro::snapshot::load_saved_rows`, now shared with `rehydrate_registry`): snapshot plus `loro_doc_delta` rows when the `loro.boots_from_saved_rows` marker is set, and the marker stays. Rows that leave changes pending, or no marker, fall back to the snapshots and the replay boot, as before. `ensure_blocks_table_exists` no longer refuses a vault whose spaces are delta rows only.
3. **Deleting a space with a non-empty Trash** is still allowed; the confirmation counts the Trash (`count_trash`) and says those items can no longer be restored, in all five locales.
4. **Escape while renaming a space** discards the draft. Escape blurred the input and the blur committed; the old test asserted on a call that the mock never made.
5. **Recolouring a space** refreshes the space list, so the switcher dot and the top stripe follow.

## Traps

- Two devices: a soft delete of Personal reaches a fresh device and survives its next launch (`a_deleted_seeded_space_stays_deleted_on_a_fresh_device_that_syncs_with_it`). A *purged* Personal comes back, live and empty, when a device that never synced joins: the purge drops the doc, and the new device seeds its own. They converge; deleting it again sticks. `docs/features/spaces.md` says so.
- With no live space at all (both deleted on two devices at once, say) launch places nothing and creates nothing until the tombstones are purged.
- A cargo test build of the app crate takes about five minutes on a 4-core cloud box, so each Rust red or mutant costs that.
- A new `mockRejectedValue` on the invoke mock fails `src/__tests__/hand-stub-ratchet.test.ts`, which a run of the changed test files alone does not include. It cost this PR its first CI run; `just test-fe-related` would have caught it.

## Reds

- `npx vitest run src/components/settings/SpacesTab/__tests__/SpaceNameEditor.test.tsx src/components/settings/__tests__/SpacesTab.test.tsx`: Escape test `expected "vi.fn()" to not be called with arguments: [ 'edit_block', Anything ]`; recolour `Expected "accent-violet" Received "accent-blue"`.
- `npx vitest run src/components/settings/SpacesTab/__tests__/SpaceDeleteButton.test.tsx`: the three Trash-description assertions and the count-failure toast.
- `cargo nextest run -p agaric -E 'test(a_lost_blocks_table_comes_back_)'`: `left: ["PAGESNAP"] right: ["PAGEPEER", "PAGESNAP"]`, and the `1.0.10` refusal for a vault of delta rows only.
- `cargo nextest run --workspace -E 'test(seeded_space) | test(first_live_space) | test(no_live_space) | test(an_orphan_)'`: the launch brought Personal back (`the launch must not bring the deleted space back`), re-created the purged one, sent the stray page to Personal, left the doc's tombstone (`left: Some(Some("…")) right: Some(None)`), and the orphan repair failed with `space_id '…PER' does not refer to a live, registered space block`.
- `just falsify src-tauri/src/db/recovery/blocks_table.rs '|| (snapshots == 0 && delta_rows == 0)' '|| snapshots == 0' -- cargo nextest run -p agaric -E 'test(/db::recovery/)'`: the two delta-rows-only tests red on the `1.0.10` refusal. One of them is the 7457 command-written vault without its `save_all_engines`.
- `just falsify … -- env PW_PORT=5391 just e2e-bridge e2e/spaces-management.spec.ts`, three times: no refresh after a recolour (`Expected pattern: /accent-rose/` on the stripe), the Escape flag off (`Expected: "Personal" Received: "Never saved"`), the Trash wording off (the dialog lacks `1 item in this space’s Trash can no longer be restored`).
- With #7573 merged in, `just falsify src-tauri/agaric-sync/src/recovery/boot.rs 'match super::sync_inbox::replay_sync_inbox(pool, registry, device_id, materializer).await {' 'match Ok::<u64, agaric_core::error::AppError>(0) {' -- cargo nextest run -p agaric --lib -E 'test(a_lost_blocks_table_with_rows_written_on_an_inbox_blob_loses_no_text)'`: red on `settle`'s saved-rows check (`an engine write saved no loro_doc_delta row`), and with `settle_background` in its place on `left: [the local block] right: [the peer's block, the local block]`.

## Mutants

- cargo-mutants over the Rust diff (`--in-diff --workspace`, in a throwaway worktree with `SQLX_OFFLINE=true`): 68 mutants, 65 caught, 3 unviable, none missed. On this box the whole run took about five hours in three `--iterate` passes; lib-only tests and a test filter halved the time per mutant.
- It does not mutate SQL, so three by hand in `agaric-engine/src/spaces.rs`: `give_seeded_spaces_their_doc` without its `deleted_at` filter (1 test red), `default_space` without its filter (4 red) and ordered `DESC` (24 red).
- Stryker on `SpaceNameEditor`, `SpaceAccentPicker` and `SpaceDeleteButton`, through temporary entries in `stryker.modules.mjs` that were not committed: no survivor on a changed line. What survives is older: log strings, class strings, labels.

## Review

`review-branch` in its own session found four things, none blocking. Stale boot comments in `lib.rs`, `spaces/mod.rs` and a `bootstrap.rs` test doc: fixed. A `try`/`catch` around the picker's `onRefresh`, whose only caller cannot reject: deleted with its test. The purged-space exception and the "no `spaces` row" seeding rule: the orchestrator relayed the maintainer's approval of both.

Not done here, by the orchestrator's instruction: the refusal's "open it once with Agaric 1.0.10" text, and `agaric-engine/src/loro/delta.rs`. `snapshot.rs` got only the `load_saved_rows` extraction. #7573 makes boot try the sync inbox before it gives up on pending rows, where this recovery falls back to the snapshots. It merged first, so this PR added the case the two share: `a_lost_blocks_table_with_rows_written_on_an_inbox_blob_loses_no_text`, a lost `blocks` table whose rows were written on a blob only the inbox holds. The text survives whether or not the recovery clears the saved-rows marker (keeping it was tried and stayed green), so the test asserts the text and not the marker.

## Suites

`cargo nextest run --workspace` (8,591 run; the two reds were tests of the old behaviour, since edited), `just clippy`, `npm run typecheck`, `npm run lint`, the SpacesTab and i18n vitest files, `prek run --files`, and `e2e/spaces-management.spec.ts` on the bridge (15 passed). After each merge of `main`, the last with #7573, #7578 and #7607 in: the spaces, recovery, repair, boot, snapshot, delta, upgrade and `tools_ro` tests, and clippy.
