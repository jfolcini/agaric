# Session 5409 — A picture outlives the block it was pasted into

A brief with no issue, approved by the maintainer for 1.1.1. An `attachments` row belongs to the block the file was pasted into, while the text that shows it, `![name](attachment:<id>)` or `[label](attachment:<id>)`, can end up in another block: joined into the line above, cut or copied elsewhere, a duplicated block. Purging the first block deleted the row, and the cleanup then took the bytes, under a live block that still showed the picture.

**The fix.** A purge that would delete an attachment a live block's text still names gives it to that block, under the same id, by an ordinary `add_attachment` op. No table, column, op type, sync message or engine format changed.

- `purge_subtree_tables` in `commands/block_cleanup.rs` deletes the `attachments` rows with `RETURNING`, and after the cascade `attachment_heirs` reads the live blocks left whose text holds `attachment:`. The block with the lowest id that names a deleted attachment gets it.
- `hand_over_attachments` in `commands/blocks/crud.rs` appends and applies one `add_attachment` per heir after the cascade, in the purge's transaction, as housekeeping: the person did not make the op.
- `reproject_attachments_from_engine` now moves an existing row to the block of the entry it reprojects.

**What was found on the way.**

- *Purge paths.* Three commands purge, all through `purge_subtree_tables`: one block and a batch share `purge_roots`, and Empty Trash has its own body. The 90-day tick calls the batch command, and a deleted space is a purge of its block. So `purge_subtree_tables` is the one place for a purge this device decides. The engine's two cascades (`purge_block_sql_cascade` for a replayed op, `project_purge_blocks_to_sql` for a purge that arrives by sync) are left alone: a replay finds the `add_attachment` after the purge in the log, and a sync or a recovery reprojects the heir's entry from the doc. Compaction does not touch attachment rows.
- *Why the op is applied after the cascade.* `apply_add_attachment_tx` is `INSERT OR IGNORE`, so an add over the row still on the purged block would do nothing, and a replay would then delete it. After the cascade the same apply inserts the row with the op's time, which is also the time the doc holds, so the integrity check finds row and doc equal.
- *Which block.* The live block with the lowest id, so two devices with the same text choose the same one. A block in the Trash does not count. A block the purge takes is gone when the lookup runs, after the cascade.
- *A second device.* An import reprojects changed blocks (Pass B) before it deletes the rows of purged ones (Pass D). The heir's entry found the row still on the purged block and left it there, and Pass D deleted it. The reprojection now moves the row and keeps the path and hash this device holds the bytes under. A device whose row is already gone gets a new one, and fetches the bytes like any attachment it lacks.
- *The bytes.* The row is deleted and inserted in one transaction, so the cleanup the purge enqueues finds the file referenced.
- *Undo and History.* The undo of a later `delete_attachment` rebuilds from the newest `add_attachment` before it, which is now the hand-over: the file comes back on its new block. The hand-over itself is on the heir's page, and the review showed two ways to take it back by accident: Ctrl+Z with nothing newer on a page that stayed open while the Trash was emptied, and a restore from History to a point before the purge, which by default covers every page. Both deleted the file under text that still showed it. The op is therefore appended as `Actor::Housekeeping`, which the positional undo already passes over, and `select_ops_after_target` leaves a housekeeping `add_attachment` out of a restore: the purge cannot be taken back, so neither can its hand-over. History still lists the op, and reverting it there by itself removes the file.
- *Finding the blocks.* A purge that deletes no attachment reads nothing more than before. Otherwise the live blocks whose text holds `attachment:` are read once, by a compile-time-checked query, into a map from each named id to the first block that names it, and each deleted attachment is looked up there. The delete with `RETURNING` is the one dynamic statement added, and the pre-push guard's baseline for the file went from one to two.

**Known limits**, in the PR body too:

- A block in the Trash that names the file does not get it. When the block the file was attached to is purged first and the other is restored later, its picture is gone.
- **The brief's case that is not met.** One device purges while its own text names the file in no live block, and the other device has text that does and has not synced it yet: the purge wins on both, and the other device's picture is gone. The purging device cannot see the other text, and the receiving device would have to write an op while it imports. Left as a limit under the rare-chain rule.
- Two devices that both purge before they sync, while their texts differ, can choose different blocks. After the sync the two rows sit on different blocks and App health reports `engine.attachments.block_id` on a device. When one of those blocks is later deleted for good, the other device loses the row while its live block still shows the picture.
- A lowercase id typed by hand in the text is not matched.
- A restore from History to a point before the file was first attached leaves the file on the block that got it, with nothing in the text naming it. Nothing is lost; the file can be removed from the block's attachment list.

**Tests.** `src-tauri/src/spaces/attachment_handover_tests.rs`: each purge command; the choice of block; undo of a delete after the hand-over; Ctrl+Z and a restore, of the page and of everything, after the hand-over; and two devices in three orders (the purge and the new owner together, the new owner after the purge, both purging on their own). `agaric-engine`: `a_reprojected_attachment_moves_to_the_block_of_its_entry`. `conformance/fixtures/purge_hands_over_attachment.json` pins the hand-over, the choice of block and the undo on the backend and on the mock, which now does the same (`handOverAttachments`, and the undo's origin allow-list). `e2e/attachment-outlives-trash.spec.ts`, on `REAL_BACKEND_SPECS`: the picture joined into the line above, and copied into another block, read back through `read_attachment` after the Trash is emptied.

**Red first.** `cd src-tauri && cargo nextest run -p agaric -E 'test(attachment_handover_tests)'` without the fix failed five of the six tests of that time on the row being gone (`left: None`); the sixth was fixed in its set-up first. Each part was then broken alone with `just falsify` and seen red on its own assertion:

- the Trash filter: the block in the Trash got the file;
- `ORDER BY id` turned to `DESC`, and `or_insert` turned to an overwrite: a higher id got it;
- the delete's `RETURNING` made to return nothing: every test red;
- the reprojection's `SET block_id`, then its `block_id <>` term: the engine test kept the old block, and without the `SET` the two-device test failed the integrity check after the pull;
- the call taken out of each purge body: `Block: the row` and `EmptyTrash: the row` were `None`;
- `Actor::Housekeeping` turned to `Actor::User`: `undo` lost the file;
- each of the two exclusions in `select_ops_after_target` taken out: `restore everything`, then `restore the page`, lost the file.

On the real backend, `just falsify` with the `hand_over_attachments` call taken out of `purge_roots`, then `just e2e-bridge e2e/attachment-outlives-trash.spec.ts`: both tests red where `read_attachment` rejects after Empty Trash.

The mock, each with `just falsify` and `npx vitest run src/lib/tauri-mock/__tests__/conformance.test.ts`, red on the new fixture: the hand-over turned into a delete; the live blocks taken in insertion order; a block in the Trash counted; the undo's origin allow-list taken out.

**Mutants.** `just mutants-diff -- -E 'test(attachment_handover_tests) | test(reproject) | test(purge)'`: every viable mutant of the diff caught (one in `agaric-engine`, four in `agaric`); three more did not build. That run was before the review's fixes; the functions it mutates whole are the same ones, and each term changed since was broken with `just falsify`. cargo-mutants changes no SQL, so the query terms are the reds above.

**Review** (`review-branch`, an independent session), seven findings:

- The match searched every live block that names an attachment once per deleted attachment, inside the write transaction. Fixed: one pass into a map.
- The mock's purge still deleted the row. Fixed: `handOverAttachments`, pinned by the fixture.
- A test built a live row under a deleted page by a raw `UPDATE`, which no command leaves. Deleted, with the `let _ = &fx.dir`.
- A restore from History reversed the hand-over. Fixed, as above.
- Ctrl+Z could reverse it too. Fixed by the housekeeping origin; the sentence that said otherwise is gone.
- The limit about two devices choosing different blocks was understated. Reworded above.
- The unsynced-text case of the brief is not met. Said plainly above and in the PR body.

A second look at the fixes found one more thing, not blocking: the restore leaves the hand-over out even when its target is before the file was attached. Recorded as the last limit above, no code.

**Run.** `just check-be` (fmt, clippy, the related Rust tests); `npx vitest run src/lib/tauri-mock`; the new spec with the other attachment and Trash specs on the bridge (`just e2e-bridge`). `just e2e-related` picks every lane whole for this diff, which is CI's run.
