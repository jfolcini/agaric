# Session 5196 — A block is not moved under a page of another space

Asked for as a look before the release (#7586): `move_block` took a parent in another space.

What it left, by a two-device probe: this device's rows put the block under the new page, in the new space; its engine kept the block in the old space's doc, because the new parent is not in that doc and the move falls back to SQL only; the other device, after a sync of both spaces, still had the block on the old page. The integrity check reported nothing. Every later edit of the block would resolve the new space, miss the engine there, and never sync.

Who can reach it, by reading the callers (the app was not run with two devices):

- **The app, only in a race.** *Move to page…* is the one move that names another page, and it offers the pages of the space on screen. A page open here that another device moves to another space does not stay open: after the sync its reload is answered `PageNotInSpace`, and `healStalePageReference` closes its tab with "This page was moved to another space". What is left is the moment between the import landing and that reload finishing. Every other move the app sends stays inside one page.
- **The agent tools, no.** `move_blocks` and `batch` check every block and the parent against the caller's space.
- **Import and Edit as Markdown, no.** They move within one page.
- **Undo, no.** `reverse_move_preflight` already refuses a prior parent in another space (#6047), for this same reason.

So nobody is known to have been hurt. The refusal is kept all the same: the command took an input that silently splits this device's rows from its engine, and the undo of a move already refuses the same input.

The fix is the forward half of that undo rule: `validate_move_in_tx`, which the single and the batch move share, refuses a new parent whose resolved space differs from the block's. A reorder under the parent a block already has is let through: it changes no space. The app shows its generic "could not move" toast; the state is rare enough not to earn a string in five languages.

Shown red first: `a_block_is_not_moved_under_a_page_of_another_space` got the move's result where it expected a refusal, on `main` and again by `just falsify` with the comparison removed. The reorder exemption is pinned by `same_parent_reorder_skips_page_and_space_rederive`, red with the exemption removed.

Four tests of the page and space cascade (#2936, #2906, #6047) moved a subtree from one space to another through the command, as a fixture. A move now stays in its space, so they give some of the moved blocks a stale space instead, as the reorder test beside them already did, and the nested-page test puts the nested page in the other space. All four went red with the cascade's space step cut down to the moved root. The undo test now moves the old page to another space before the undo, which is how that refusal is reached. Two arms of the cascade are no longer shown through the command with two spaces: a space step that reads the old page, and the step for the moved root itself. `rederive_covers_soft_deleted_descendants_3919` pins both on the function, and `move_plain_subtree_matches_full_rebuild_2906` keeps the root's at the command: its root starts with no space of its own.

A fifth, the drift audit `page_id_space_drift_audit_per_block`, moved a block from Personal to Work before auditing every row; it moves it to a second Personal page.

Not changed: the browser mock still takes such a move; no spec asks it to.

Ran: the whole workspace's tests, `just clippy`, `just gen-sqlx` (no change to the cache).
