# Session 5115 — A tag or a file added to a block of a page purged elsewhere is kept

One more box on #7586, from a decision the maintainer made while its second PR was in review: a tag or an attachment that an offline device adds to an existing block of a page another device deletes for good must be kept, like text written on a page awaiting its purge (#7637).

Before, the block went with the page on both devices, in either order: added before the purge arrived, or between the import that brought the purge and the end of that pull.

- **While the purge waits.** A text edit and a property write already mark the block (`sync_deferred_purges.edited`), and the sweep keeps a marked block in the Trash under a page with the old title. `apply_add_tag_via_loro` and `apply_add_attachment_via_loro` now mark it too.
- **Before the purge arrives.** The import asks the engine which purged blocks got a tag or an attachment the purge never saw (`LoroEngine::additions_a_purge_never_saw`) and marks those. A purge hides the tag and attachment maps it saw. So the map this device wrote is one of two: a map that still shows in the doc (the block had none when it was purged), or the map the purging device had, hidden now. The second is read from the doc as of the delete itself (`fork_at` the delete op). The block is named when this device's ops the purge had not seen wrote that map and it holds an entry the purging device's did not.
- **A block with no text.** The sweep dropped a kept block with no line of text under it. A tag or a file now counts as much as a line (`rescue_under`).

Four things the pre-PR review found in the first version, each with the test that shows it:

- The fork was taken at the purge change's `deps`. Loro merges a device's changes into one while it imports nothing, so the change that holds a purge usually starts long before it, and the fork was the doc before the block had its tag: the block was lost in the ordinary case. The tests passed because their devices had just synced both ways. The delete op's own id is exact (`what_was_kept_is_purged_when_its_trash_page_is_7586` and the engine test now seed the second device by update, with no import on the first before its purge).
- Every node a block ever had answered, so the node of a first purge named the block again at every later purge, and a kept block whose Trash page the other device then emptied stayed for good with rows left in `sync_deferred_purges`. The node deleted last answers (the same test).
- A tag only removed touched the map and kept the block (`a_block_whose_tag_was_only_removed_is_purged_7586`).
- One fork per purged block, inside the import's transaction, on every purge. It is one per purge now, and none when this device wrote nothing the purge had not seen.

Stated in `docs/features/sync.md`, not fixed: two devices each give an untagged block its first tag and one purges the page. Each made its own map under one key, the doc keeps one, and when it is the purging device's the other's tag is in a container nothing points to.

A block nobody touched after the two devices last met is still purged, tags, files and all: the tests assert it beside every kept block.

No migration, op type, sync message, queue or engine format version. One query came back into `.sqlx` (the upsert of the mark).

A trap for the next reader: the mark keeps a block only when no doc holds it. A block of a page that moved to another space is held by the new doc, so a tag or a file added to it before the move arrived is still not carried there (the limit `docs/features/sync.md` states for a moved page).

Not decided here: an edit to the *text* of a block the purging device already had, made before the purge arrived, still goes with the page, as on `main`. The engine can tell (`unseen_local_edits`), and keeping it would be the same rule as for tags and files. It is the maintainer's call, asked in the PR.

Shown red first, with only the tests added: the two-device tests read `[None, None]` (no row on either device) where the block was expected in the Trash with its tag or file; the four the review added were run against the first version and failed as predicted. By `just falsify`, each on its assertion: the mark in the tag arm, the mark in the attachment arm, the last-deleted node, the entry comparison, the limit to this device's writes, the tag or file that counts as text.

Ran: the keep, sweep and move suites, the new tests, `just clippy`, the doc-link check, `just gen-sqlx`. Not run: three devices through the sync path (the engine test has the third device's tag).

A flake met on this PR's first CI run, and its cause: `e2e/history-revert.spec.ts` › *batch revert restores a deleted block* failed on the bridge with no `delete_block` entry in History. The page removes a deleted block's row before the delete is stored, and History reads once when it opens, so a delete that reached the backend after the view opened was never listed. Shown by delaying `delete_block` by three seconds in the page: the same assertion failed. The spec now waits for the stored delete before it opens History, and passes with the delay still in.
