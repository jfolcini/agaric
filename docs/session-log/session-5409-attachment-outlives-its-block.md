# Session 5409 — A picture outlives the block it was pasted into

A brief with no issue, approved by the maintainer for 1.1.1. An `attachments` row belongs to the block the file was pasted into, while the text that shows it, `![name](attachment:<id>)` or `[label](attachment:<id>)`, can end up in another block: joined into the line above, cut or copied elsewhere, a duplicated block. Purging the first block deleted the row, and the cleanup then took the bytes, under a live block that still showed the picture.

**The fix.** A purge that would delete an attachment a live block's text still names gives it to that block, under the same id, by an ordinary `add_attachment` op. No table, column, op type, sync message or engine format changed.

- `purge_subtree_tables` in `commands/block_cleanup.rs` deletes the `attachments` rows with `RETURNING`, and after the cascade `attachment_heirs` reads the live blocks left whose text holds `attachment:`. The block with the lowest id that names a deleted attachment gets it.
- `hand_over_attachments` in `commands/blocks/crud.rs` appends and applies one `add_attachment` per heir after the cascade, in the purge's transaction.
- `reproject_attachments_from_engine` now moves an existing row to the block of the entry it reprojects.

**What was found on the way.**

- *Purge paths.* Three commands purge, all through `purge_subtree_tables`: one block and a batch share `purge_roots`, and Empty Trash has its own body. The 90-day tick calls the batch command, and a deleted space is a purge of its block. So `purge_subtree_tables` is the one place for a purge this device decides. The engine's two cascades (`purge_block_sql_cascade` for a replayed op, `project_purge_blocks_to_sql` for a purge that arrives by sync) are left alone: a replay finds the `add_attachment` after the purge in the log, and a sync or a recovery reprojects the heir's entry from the doc. Compaction does not touch attachment rows.
- *Why the op is applied after the cascade.* `apply_add_attachment_tx` is `INSERT OR IGNORE`, so an add over the row still on the purged block would do nothing, and a replay would then delete it. After the cascade the same apply inserts the row with the op's time, which is also the time the doc holds, so the integrity check finds row and doc equal.
- *Which block.* The live block with the lowest id, so two devices with the same text choose the same one. A block in the Trash does not count. Neither does a block the purge takes, which can be a live row under a deleted page: the lookup runs after the cascade, so that row is gone (read before it, the purge fails on the foreign key).
- *A second device.* An import reprojects changed blocks (Pass B) before it deletes the rows of purged ones (Pass D). The heir's entry found the row still on the purged block and left it there, and Pass D deleted it. The reprojection now moves the row and keeps the path and hash this device holds the bytes under. A device whose row is already gone gets a new one, and fetches the bytes like any attachment it lacks.
- *The bytes.* The row is deleted and inserted in one transaction, so the cleanup the purge enqueues finds the file referenced.
- *Undo.* The undo of a later `delete_attachment` rebuilds from the newest `add_attachment` before it, which is now the hand-over: the file comes back on its new block. The hand-over is itself an op on the heir's page. Ctrl+Z reaches only the ops of the current visit to a page, so it takes the hand-over back only when the 90-day emptying ran during that visit; History lists it as an added attachment.
- *Finding the blocks.* A purge that deletes no attachment reads nothing more than before. Otherwise the live blocks are scanned once for `attachment:` and matched to the attachments in Rust, however many there are. The scan is a compile-time-checked query; the delete with `RETURNING` is the one dynamic statement added, and the pre-push guard's baseline for the file went from one to two.

**Known limits**, in the PR body too:

- A block in the Trash that names the file does not get it. When the block the file was attached to is purged first and the other is restored later, its picture is gone.
- One device purges while its text names the file nowhere live, and the other has unsynced text that does: the purge wins on both.
- Two devices that purge while their texts differ can choose different blocks. Each keeps the file; the row may sit on a different block on each.
- A lowercase id typed by hand in the text is not matched.

**Tests.** `src-tauri/src/spaces/attachment_handover_tests.rs`: each purge command; the choice of block; undo of a delete after the hand-over; and two devices in three orders (the purge and the new owner together, the new owner after the purge, both purging on their own). `e2e/attachment-outlives-trash.spec.ts`, on `REAL_BACKEND_SPECS`: the picture joined into the line above, and copied into another block, read back through `read_attachment` after the Trash is emptied.

Red first: `cd src-tauri && cargo nextest run -p agaric -E 'test(attachment_handover_tests)'` without the fix failed five of the six on the row being gone (`left: None`); the sixth was fixed in its set-up first. Each part of the fix was then broken alone with `just falsify` and seen red on its own assertion: the Trash filter, the lookup moved before the cascade (the foreign key failure), the order by id, the `RETURNING` rows, the reprojection's move, the call in each purge body, and the text match.

On the real backend, `just falsify` with the `hand_over_attachments` call taken out of `purge_roots`, then `just e2e-bridge e2e/attachment-outlives-trash.spec.ts`: both tests red where `read_attachment` rejects after Empty Trash.

**Mutants.** `just mutants-diff -- -E 'test(attachment_handover_tests) | test(reproject) | test(purge)'`: every viable mutant of the diff caught (one in `agaric-engine`, four in `agaric`); three more did not build. That run was before the lookup moved after the cascade; the functions it mutates whole are the same ones, and each changed term was broken again with `just falsify`. cargo-mutants changes no SQL, so the query terms are the `just falsify` reds above.

**Run.** `just check-be` (fmt, clippy, the related Rust tests); the new spec with the other attachment and Trash specs on the bridge (`just e2e-bridge`). `just e2e-related` picks every lane whole for this diff, which is CI's run.
