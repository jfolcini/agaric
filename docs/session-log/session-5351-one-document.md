# Session 5351 — one Loro document for the vault (#7901)

- The vault is one Loro document. `DocKey` has one value, and a sync sends one update that is imported in one transaction: a sync cut off half way leaves nothing half done.
- A page moved to another space keeps its node. The move writes the space on it with its time, and the latest wins, so nothing a second device wrote on the page has to be carried over. `carry_writes.rs`, `deferred_keep.rs` and the sweep at the end of a sync are gone.
- Property definitions stay apart per space, under `<space>/<key>` in one root. A value the new space does not define now stays on the block.
- A purge puts the block under a throwaway node and deletes that one. Loro cannot move a node that was deleted itself, and the first version of this step made a new node for a block two devices both kept, which lost what one of them typed.
- `position` ranks every top-level block of the vault, not those of one space: the order of a space's pages does not change, their numbers do. The mock and the conformance fixtures follow.
- Deleting a space for good takes its block and its property definitions out of the document, so the other devices lose them too. Before, only this device dropped the space's own document.
- Three upgrade tests stay red here, `head_boots_the_vault_the_last_release_wrote_6567`, `two_upgraded_devices_keep_the_work_the_last_release_had_not_saved` and `head_upgrades_every_schema_a_release_left_or_refuses_it`: this step starts from an empty vault, and the conversion is its own branch.
