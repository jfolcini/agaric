# Session 4867 — a lost `blocks` table comes back from the Loro docs alone

Step two of #7457: the op-log replay in `db/recovery/` is gone. A lost `blocks` table is now recreated empty in its head shape, with the engine-reproject marker armed in the same transaction, and the reprojection after the migrations fills it from the per-space snapshots. Javier OK'd the design in the thread "Design op-log replay retirement".

**What replaced what the replay still did.** The replay was the only source of the `spaces` rows: the reprojection could project a space's pages before the space block whose `is_space` row registers the space, and it stamps `space_id` only into a registered space, so every page landed in no space. It now projects each doc's own space block first. Personal and Work have been in their own docs since #7514; a doc saved before that gets the block from its genesis during the reprojection. Attachments, aliases, definitions and tags were already reprojected from the engine.

**Refused.** A vault older than migration 0089, or one with no engine snapshot, has nothing this build can rebuild `blocks` from; boot fails with an error that says to open it once with Agaric 1.0.10, whose replay rebuilds it. Released 1.0.10 is on engine format 9 like main, and nothing here touches the wire.

**Deleted with it.** `op_log_replay.rs`, `kernel_parity_tests.rs`, the derived-state and attachment replays and their marker, the scaffold fallback for a `blocks` rebuild the head shape could not hold, the replay's tests in `db/recovery/tests.rs` and `db/tests.rs` (including the #374 and #618 migration tripwires whose only point was that the replay could restore what those migrations dropped), and the comments and docs that named the replay as a third interpreter of an op. `docs/architecture/operations.md` loses the replay's OOM risk.

**Red.** `cargo nextest run -p agaric -E 'test(/7457/) & test(/db::recovery/)'`:
- Projecting the space block last (`[rest, own]`): `a_lost_blocks_table_comes_back_with_its_spaces_7457` goes red on `blocks must come back as it was` (pages with no `space_id`), and `a_seeded_doc_saved_without_its_block_comes_back_with_it_7457` on the page's space (`None`).
- Skipping the genesis import: the second goes red the same way.
- Dropping the no-snapshot refusal: `a_lost_blocks_table_nothing_can_rebuild_is_refused_7457` goes red.

The 7457 round-trip test now also renames and recolours Work before the table is lost.

**Ran.** `just gen-sqlx`, `just clippy`, `cargo nextest run --workspace` (8580 pass; the differential fuzz test needs `node_modules`, absent from the worktree, and passed with it linked).
