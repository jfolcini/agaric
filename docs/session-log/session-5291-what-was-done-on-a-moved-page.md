# Session 5291 — what was done on a moved page follows it

Issue #7775: one device moves a page to another space, the other had worked on it offline. Since #7718 its text and its new blocks followed the page; properties, task states, tags, order and deletes did not, nor did anything after a second move or after a sync that was cut off.

**How it works now.** The import that brings the purge reads off the purged node what this device wrote and the purge had not seen, as a list of writes, and stores the list in `sync_deferred_purges.writes` (migration 0144). The sweep that ends a complete pull applies it where the block is then. One mechanism replaces `carry_to_new_spaces` and its helpers; `carry_writes.rs`, `unseen.rs` and `awaiting_move.rs` hold it, `docs/architecture/crdt-and-recovery.md` explains it. Only the device that wrote a thing carries it, so nothing arrives twice.

**Rules a to e of the issue** were accepted as proposed; `docs/features/sync.md` states them.

Traps, most of them found by the random test and not by thinking:

- A purge must say why it happened. A move marks the node (`left_at`), the drop of an older copy leaves what the winning move had seen (`left_saw`), and a node merged into its twin is marked too (`merged`): merged after the page went on, it would pass for the last purge, and that for one for good.
- Pruning a copy is not evidence that its writes were seen: the device that prunes knows more than the move did. Hence `left_saw`.
- Deletes are applied last: the rows under a deleted block go to the Trash with it, and one of them can be on its way to another page.
- Places are written left to right, and recorded again for the waiting siblings when one is added; otherwise a new block and a reorder disagree.
- Four commands write rows without the op kernel: undo, redo, a restore, and a delete of several blocks. The hook in the kernel does not see them, so each records for itself.
- "The last purge" is not the one with the latest clock: a device whose clock is behind can purge a page that a later node was put on. And this device's own purge did not take a block another device dragged there meanwhile; that drag did.
- What the last purge had seen is not what was carried. A write can reach a device on a node it no longer has, and count as seen at its next move. Each purge is judged by itself, unless the doc had it before the import: then its writes were carried already, perhaps into another doc, and must not be again.
- An import writes on what it brought (twins, returned text), so "as this device last wrote it" is the doc before it had the purge, not after.
- Between two docs of a pull the copy shown can be older than the one written on before, so a write on a block with a list goes on the list too.
- A block's properties and tags hang on its id, not on its node, so a new copy shows what this device wrote on the old one. Only what it wrote after it had the new copy is newer than the list.
- A restore names each block it brought back. "What went to the Trash with it" is a guess: restoring one block under a deleted parent brings the parent back and leaves the neighbours.
- Between two docs of a pull, two blocks on one page can be in two docs, so a drag of one under the other has no doc to go to and is recorded.
- For the same reason the doc a write goes to is the one that holds the block (`doc_with`), not the one its row names. Bulk delete, restore, delete for good and the undo of a drag still went by the row, and the next sync took each of them back; the reviewer found it. The random test could not: both devices agreed, and it does not compare what the user put in the Trash with what is there.
- A move made by a build before the marks, and synced after the update, has none. The sweep can still tell: a page some doc holds has moved. Read as a purge for good, it took a block dragged onto the page from both devices; the reviewer found it.
- A page can be moved by one device and purged for good by another, and then shows the mark of the move. A block the second one had dragged there was waited for by the first for ever, with everything written on it. Whether some unmarked delete had seen the block there is in the doc's history (`purged_for_good`); the reviewer found it.
- A page that moves on between two docs can have the old copy of a block another device dragged off it. That copy left with the page, and what only it held was in no doc from then on. It is dropped as the sweep drops one: its writes recorded, the blocks under it put under the kept copy. The random test found it, once in 128 runs.
- A list is spent once its block is seeded from rows. Kept, it puts old text back over what the other device wrote since.
- Undoing a change whose page left keeps working because the carried write is an ordinary one of this device.

**A fix on the way:** tags inherited by the blocks under one restored on another device were not derived again.

**Mutants** showed that the engine tests which share process-wide counters fail at random under `cargo test`, and hid 24 survivors as kills; nextest gives each its own process. A repeat of the random test with fresh seeds found the last eleven faults, so run it for many rounds after any change here, not once.

**Reds.** All 20 tests of the first round failed on `main` as intended (`cargo nextest run -p agaric -E 'test(/carried_to_the_new/)' --no-fail-fast`). The later ones were each seen red before their fix, for example `a_block_dragged_off_a_page_moved_away_and_back_goes_on_with_its_page_7775`: `left: ["1", "2"], right: ["2"]`; `an_undo_after_a_cut_off_pull_is_kept_7775`: `left: ["3", "edited on B", "4 kind=from B"]`.

**Known loss, left:** A pulls what B set on a block of a page A has moved, B does not pull, A moves the page back, and B drags that block off it before it syncs: what B set is lost. A's move back clears the block's shared maps, and B's node was never purged, so nothing names the write. The random test leaves out that drag (`known_loss`).

**Filed:** #7851, undo of a change to a block in the Trash does not reach the other device; fixed on `main` by #7859. The random test still leaves that step out.
