# Session 5086 — A crash replay keeps a delete's and a restore's blocks

A test written for #7587's mutation run found the first of these, and its reviewer the second. Refs #7587.

Boot replays the op tail a crash left out of the Loro documents, over SQL that already holds it. The replay of a delete or a restore read its cascade from SQL, whose tombstones may be a later op's.

- **Restore a block (its deleted parent comes back with it), then delete the parent again.** The restore's replay un-deleted the parent in SQL, so the delete's replay found one live row, the parent, and took it for the whole cascade. The engine kept the block and everything under it alive. This device showed nothing wrong, because SQL had it right, but the document it sends to the other devices said the blocks were live.
- **Delete the parent of a block that is already in the trash, then restore the block.** SQL has the block live again, so the parent's delete took it too, under a timestamp its restore does not look for. The restored block went back to the trash, on this device and in its document.

Only a vault that boots by replay can get there: one that crashed under a build from before the engine's writes were saved with each op, or one whose saved rows are incomplete.

The engine shows what a replayed op first met, so both cascades now come from it, and the replay writes the same rows to SQL. A block its space's engine does not hold keeps the SQL path: SQL already names the space a later op of the tail moves its page to, and that move seeds the new space's engine from SQL.

Two versions before this one were wrong. The first skipped the SQL write; the reviewer broke it with a third order, and `chunked_replay_matches_per_op_oracle_5418`, which replays ops SQL never got, broke it too. The second lacked the condition on the engine; the reviewer found the page that is restored and then moved. The reviewer also ran 480 random tails of deletes, restores and moves within one space: none left a difference, 73 did on `main`.

`crash_tail_restore` in `agaric-sync/src/recovery/tests.rs` walks six orders through a real crash and boot. Red with `main`'s `kernel.rs`, each on "T5647RX carries the restore, the later delete, and nothing older":

- `crash_tail_restore_then_delete_of_the_parent`, and the same with the parent's first delete in the tail: left `None`, right the delete's timestamp.
- `crash_tail_delete_of_the_parent_then_restore`: left the parent's timestamp, right `None`.

`crash_tail_page_restored_then_moved_to_another_space` and its twin for a block on the page pass on `main`; without the condition both fail on "carries the later delete, if any", left the first delete's timestamp, right `None`.
