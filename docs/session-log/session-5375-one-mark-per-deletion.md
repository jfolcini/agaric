# Session 5375 — One mark per deletion

Sixth step of one Loro document (#7901). A delete marked every block below the deleted one in the engine, and every sync wrote more such marks to repair the ones that had not arrived. Two devices repairing at once could keep a restored block in the Trash for good (everyday history 941007 with three devices).

The document now holds a mark only on the block the user deleted. What lies below is deleted because of what lies above it, and `LoroEngine::deleted_at_below` is the one place that works it out. `project_deleted_at` writes the answer to `blocks.deleted_at` and names the rows that changed, for a local op, a replay, an undo and an import alike. Nothing is written back to the document during a sync.

Gone with it: the cascade in the engine, the repairs after an import, the freshness gate that held a space back from a sync, its notice, and the "cascades missed" counter in App health.

What a user notices: when two devices delete a block and its page at the same time, restoring the page leaves the block in the Trash, for somebody deleted it by itself.

A restore clears marks and writes none. Restoring a block whose page was deleted after it used to leave the rest of the page in the Trash, with a mark on each of its blocks; two devices that restored parts of one page at once then trashed blocks both had live. It now takes the page's delete back whole.

Marks an older version cascaded stay as they are. They cannot be told from marks the user made, so a page deleted before the update and restored after it brings back the blocks whose mark has the page's own time, as before.

Trap: `RETURNING` on the row delete replaced the walked list, because the walk names a block that was deleted already. A batch that lists a page and a block on it counted that block twice.

Trap: a restore rewrote `page_id` and `space_id` of everything under the topmost live block, the whole page for one leaf. It starts at what came back (`rederive_ids_of_restored`); the bench is `restore_block_2k_page_in_100k`.
