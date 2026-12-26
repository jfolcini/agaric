# Session 5311 — Undo of a move recounts its pages, and a restored page stays in search

Two faults on ordinary paths, for 1.1.0.

- **Undo of a move left the page counts wrong.** Drag a block to another page and undo: both pages kept the drag's `child_block_count`, and a page the block links to kept the drag's `inbound_link_count`, so *Pages* and its *Stub* filter lied until another edit recounted. The same held for redo, an undone or redone indent under another page's block, an undo of several drags, and a restore of the page to before the drag. Undo and redo of an edit, a delete and a create were right. `reverse_move_block` now calls the helper the forward move calls, `maintain_pages_cache_counts_after_op`, in place of the bare `page_id` re-derivation.
- **A restored page was missing from search after a kill.** Boot repeats the index tasks of ops past the cursor, each on its own. A delete's task removed the search row whatever the block's state, so a page deleted, then restored through one of its blocks or by another device, lost its row. `remove_fts_for_block` now keeps a live block's row. The repeat's other tasks already re-derive from the present state.

Decisions and traps:

- With a removal that reads the block, `dedup_tasks` needs no exception for an update after a removal. It is deleted with its test.
- `b6_*` could not catch the first fault: it drives the apply kernel, undo is other code (`commands::history`), and its blocks share one page. The new oracle test drives the real undo and redo commands.
- Left out: a tag kept in Trash but in no document (`keep_in_trash`). `claude/moved-pages-trash` already resolves its space with `resolve_doc_space`.

**Reds**, before the fixes: `cargo nextest run -p agaric --lib -E 'test(page_counts_reconcile_after_every) + test(is_found_after_a_kill)'`, 4 of 4 failed.

- `page_counts_reconcile_after_every_kind_of_undo_and_redo`: "undo of a drag: pages_cache.child_block_count of page is 1, not 3", and the like for each step named above.
- `a_page_its_block_s_restore_brought_back_is_found_after_a_kill` (both boots) and `a_page_the_other_device_restored_is_found_after_a_kill`: `left: [false, true] right: [true, true]`.

Ran green after the fixes: the whole Rust workspace (`cargo nextest run --workspace`) and `just clippy`.
`just mutants-diff`: the search removal's mutant is caught; an empty `dedup_tasks` hangs the tests until the timeout.
