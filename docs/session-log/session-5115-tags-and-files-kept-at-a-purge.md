# Session 5115 — A tag or a file added to a block of a page purged elsewhere is kept

One more box on #7586, from a decision the maintainer made while its second PR was in review: a tag or an attachment that an offline device adds to an existing block of a page another device deletes for good must be kept, like text written on a page awaiting its purge (#7637).

Before, the block went with the page on both devices, in either order: added before the purge arrived, or between the import that brought the purge and the end of that pull.

- **While the purge waits.** A text edit and a property write already mark the block (`sync_deferred_purges.edited`), and the sweep keeps a marked block in the Trash under a page with the old title. `apply_add_tag_via_loro` and `apply_add_attachment_via_loro` now mark it too.
- **Before the purge arrives.** The import asks the engine which purged blocks hold a tag or an attachment the purge never saw (`LoroEngine::additions_a_purge_never_saw`) and marks those. A purge hides the tag and attachment maps it saw. So an addition is one of two things: a map that still shows in the doc (the block had none when it was purged), or this device's write to a map the purge hid. The second is found by reading the two root maps in the doc as it stood before the purge (`fork_at` the purge change's `deps`) and asking whether this device's ops the purge had not seen touched that map. The fork is made once per purge, and only when this device wrote something the purge had not seen.

A block nobody touched after the two devices last met is still purged, tags, files and all: the tests assert it beside every kept block.

No migration, op type, sync message, queue or engine format version. One query came back into `.sqlx` (the upsert of the mark).

A trap for the next reader: the mark keeps a block only when no doc holds it. A block of a page that moved to another space is held by the new doc, so a tag or a file added to it before the move arrived is still not carried there (the limit `docs/features/sync.md` states for a moved page).

Not decided here: an edit to the *text* of a block the purging device already had, made before the purge arrived, still goes with the page, as on `main`. The engine can tell (`unseen_local_edits`), and keeping it would be the same rule as for tags and files. It is the maintainer's call, asked in the PR.

Shown red first, with only the tests added: all five two-device tests read `[None, None]` (no row on either device) where the block was expected in the Trash with its tag or file. By `just falsify`, each on that assertion: the mark in the tag arm, the mark in the attachment arm, the map that still shows, the write to a hidden map.

Ran: the keep, sweep and move suites, the new tests, `just clippy`, the doc-link check, `just gen-sqlx`. Not run: three devices.
