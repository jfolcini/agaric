# Session 5116 — A page's move back indexes the links written while it was away

A lead left on #7586 by the builder of #7588 (lead 6 there), with a red test: page P in space A links to T in A, moves to B, gets a second `[[T]]` block there, and moves back. T's backlinks in A listed the first block only.

A link to a page of another space is declined and waits in `block_links_unresolved`. Those rows are read again only when their *target* is reindexed (`resolve_referrers_of`). A `space` op reindexes no block: its fan-out is the whole-vault roll-ups, which fold `block_links` and do not re-derive it. So nothing read the rows of a block whose own page came back.

The fix is in the commit, not the fan-out. `invalidations_for_op` is a pure function of the op record and cannot know which blocks hold a declined link. `CommandTx::commit_and_dispatch` already has one step of this shape (the alias hand-off keyed on the pending op types), so it gained a second: when a pending op sets `space`, it reads, in the transaction, the blocks whose declined link now has both ends live in one space, and enqueues one `ReindexBlockLinks` for each after the dispatch. That covers a move, its undo and its redo, and both directions: the page that holds the link moving to its target, and the target moving to the pages that link to it. The inbound-sync path already reindexes every block a move changes.

One `ReindexBlockLinks` per block and not one `ReindexBlockLinksBatch`: the batch is not persisted by the retry queue, and the set is small (only links a move just made resolvable).

Shown red first: the lead's test, `moving_a_page_back_links_what_was_written_while_it_was_away`, read one id where two were expected, on `main` and again by `just falsify` with the enqueue loop emptied.

Ran: that test and its neighbour for tags (#6209), `just clippy`, `just gen-sqlx` (one new query). Not run: the undo and redo of a move through this path have no test of their own here; they share the commit.
