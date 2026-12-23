# Session 5080 — A crash replay keeps a deleted page's blocks deleted

A test written for #7587's mutation run found this. Refs #7587.

Boot replays the op tail a crash left out of the Loro documents, over SQL that already holds it. Take a block that was restored from the trash, which brings its deleted parent back, and the parent then deleted again. The restore's replay un-deleted the parent in SQL, so the delete's replay found one live row, the parent, and took that for the whole cascade. The engine kept the block and everything under it alive below a deleted parent. This device showed nothing wrong, because SQL had it right, but the document it sends to the other devices said the blocks were live.

Only a vault that boots by replay can get there: one that crashed under a build from before the engine's writes were saved with each op, or one whose saved rows are incomplete.

A replayed restore that SQL already holds now changes the engine alone. `crash_tail_restore_then_delete_of_the_parent` walks it through a real crash and boot.

Red before the fix: "T5647RX carries the restore, the later delete, and nothing older", left `None`, right the delete's timestamp.
