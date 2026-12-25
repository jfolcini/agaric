# Session 5376 — Delete for good as a mark

Seventh step of one Loro document (#7901). Deleting for good took the nodes out of the document at once. A device that had written on the page meanwhile then had to rescue its own text into a new Trash page, and a third device that held that text without having written it lost it, or kept the block for ever (everyday histories 51012 and 942006 with three devices; both fail on `main`).

A purge now writes what the purging device had seen under the root map `purged`. A page is gone when nothing in it, down to the last block, was written outside what those marks have seen; otherwise the whole page is in the Trash, with a block dragged onto it. Every device works that out from the document alone, so they agree in whatever order the changes arrive. An import purges the rows of what is gone in its own transaction. The daily job takes the nodes out once every paired device holds the mark.

What a user notices: a page kept because of a late edit is in the Trash as itself, with all its blocks. It used to be a new page with the old title and only the late blocks.

Nodes are still deleted in three places: when a purge is carried out, when two copies of a moved page are merged, and in what a device wrote before it converted. `removals.rs` takes what such a delete had not seen out of it again: text, tags, properties, aliases, files and new blocks. So a device that sleeps through the update for weeks, with an unsent move or "delete for good", costs the others nothing they wrote since; the limit session 5374 names is gone. Random histories of three devices that convert at different times, and purge before and after it, lose no word typed after a conversion.

The independent review found that a purge made after the update, on a page the same device had moved before it, took what another device had typed: a block that is gone is still in the tree, and the merge of the two copies skipped it. It also found lines no test could fail. One of them was a hole: a tag taken off a page while another device moved it was back on after the update. The moving device empties the old copy itself, so "what the move had seen" holds no tag at all; the comparison is now with what both devices had.

Trap: a slot in `LoroTree` counts the nodes that are gone, because they are still in the tree. An insert beside one landed a place too early until `live_tree_slot` and `ranked_slot` skipped it.

Second trap: Loro does not say which node a map or a text belongs to once the node is deleted, so a write on it looked like none. `writes_beyond` reads the owners from the document as it was before the import.

A deleted node can come back as itself: Loro takes a move of one from a peer, though it has no call for it, so `take_node_back` imports one. The first version made the block anew and copied its text; two devices that did so at once doubled the text, and the lines came back in reverse order.

Known limits:

- A page that one device moved before the update has two nodes. Where two others had each typed on the old one, unsent, a word can be on the page twice.
- A page deleted for good before the update by a device that sleeps on, typed on by a second and then deleted for good by a third, can be in the Trash again once the first wakes.
- A write that changes nothing, on a page whose purge has arrived but not yet reached the rows, shows the page in the engine until the next import that moves something. No text is involved.
- An insert can re-space its neighbours, and each such move counts as a write on them. A page another device deleted for good meanwhile is then in the Trash and not gone.
