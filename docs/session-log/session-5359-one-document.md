# Session 5359 — one Loro document for the vault (#7901)

- The vault is one Loro document. `DocKey` has one value, and a sync sends one update that is imported in one transaction: a sync cut off half way leaves nothing half done.
- A page moved to another space keeps its node. The move writes the space on it with its time, and the latest wins, so nothing a second device wrote on the page has to be carried over. `carry_writes.rs`, `deferred_keep.rs` and the sweep at the end of a sync are gone.
- A new page, tag or space is one op, `create_block` with the space in it, where it was two; History shows one entry. No op looks a space up any more to find its document, so the fallbacks for "the space is unknown" are gone.
- A sync sends at most one `LoroSync`, and so does the snapshot catch-up. The warning that changes are held back speaks of the device, no longer of a space.
- Property definitions stay apart per space, under `<space>/<key>` in one root. A value the new space does not define now stays on the block.
- A purge puts the block under a throwaway node and deletes that one. Loro cannot move a node that was deleted itself, and the first version of this step made a new node for a block two devices both kept, which lost what one of them typed.
- Random histories with three devices found a fault of this step: when two devices each kept what they had written under one page a third deleted for good, one put the other's block back in the grave. Each now leaves alone what any device wrote unseen by the purge.
- `position` ranks every top-level block of the vault, not those of one space: the order of a space's pages does not change, their numbers do. The mock and the conformance fixtures follow.
- A space deleted for good is gone on the other devices too. Before, only this device dropped the space's own document. Its property definitions stay in the document and count while the space exists: another device may keep the space, and then has them.
- Three upgrade tests stay red here, `head_boots_the_vault_the_last_release_wrote_6567`, `two_upgraded_devices_keep_the_work_the_last_release_had_not_saved` and `head_upgrades_every_schema_a_release_left_or_refuses_it`: this step starts from an empty vault, and the conversion is its own branch.

## What only several documents needed

- Deleted: the waiting for a page on its way between two documents (`awaiting_move.rs`), the search for writes a move had not seen (`unseen.rs`), the merging of two nodes of one block, the marks a move left on a node for them (`moved_at`, `left_at`, `move_saw`, `left_saw`, `merged`), the eviction of a document from the registry and what guarded a save against it.
- The deferred purge is gone with its sweep. `sync_deferred_purges` stays, unused, until its drop is agreed on.
- A purge of the row a block's reference points at can still arrive before another device keeps that row, so the projection still writes again what an import dropped for want of its target.
- The 263 named cases of the branches `moved-pages-*` ran against one document: what they say a user sees holds, but for the cases about the old copies themselves and those that let the last move decide which value wins, where the value written last now does. Eight of them are kept here.
- A device that deleted a space for good kept the rows of its property definitions, and the repair at start wrote them into the document again. The rows now go with the space, at the purge, at an import and at a start.
