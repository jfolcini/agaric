# Session 5272 — An undo on a block in the Trash reaches the other device

#7851: A tags a block, B deletes it, both sync, A undoes the tag. A's rows lost the tag and the space's doc kept it, so B kept the tag too.

The undo arms in `commands/history.rs` looked the doc up with `resolve_block_space`, which answers nothing for a block in the Trash, and skipped the engine. They now use `resolve_doc_space`, the forward path's resolver, with the answer for tombstoned rows that boot replay already asked of it.

The issue was wrong in two places. An edit is not affected: `reverse_preflight` refuses to undo a text or a move on a block in the Trash. And the forward path's registry fallback is for the space blocks alone, which have no `space_id`; a block in the Trash resolves through its own column.

`src/spaces/undo_in_trash_tests.rs` was run on the old sources first (`cargo nextest run -p agaric --lib -E 'test(undo_in_trash)'`): 11 of 14 red, each on B's or A's durable rows or docs.

- Red, and fixed: undo of an added or removed tag, of a first, changed or deleted property, and of a removed file; redo of an added file; a point-in-time restore over a block in the Trash; the undo of a page's move to another space, which left the row in one space and the page in the other's doc.
- Red without any Trash: the undo of a space's rename, and of its delete. A space block has no `space_id`, so the same lookup missed it.
- Green before and after: the undo of a file's rename (it finds the doc by the file), of an edit or a move (refused), and of a create, a delete or a restore of a block trashed since (the later delete stands).
