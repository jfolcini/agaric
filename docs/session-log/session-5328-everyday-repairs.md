# Session 5328 — what the random test of everyday use found

Three repairs from the random test of everyday use (session 5318) and its review.

**Undo took back another device's text.** "A types X in block0; B types Y in block0; A syncs from B; A undoes its last step": Y was gone on both devices. The undo of an edit wrote back the whole text from before it, which was without Y. `keep_what_others_typed` (`commands/history.rs`) now takes the edit back out of the text the block holds, with the `rebase_edit` an editor's save goes through, for a redo too. Where the two changes touch, the undo still brings back the whole text from before, as `e2e-tauri/sync-two-device.e2e.ts` pins. So it does for an edit picked from the history, while a later edit made here or the undo of an earlier one stands, and in a point-in-time restore.

A first version merged every such text as Loro does. Its review and CI found it doubled text the other device had put back, and mangled a block whose edits were undone out of order.

The test passed this history: it counted every character an undo removed as erased on purpose. It now counts only what the undone step typed.

**A block two devices kept from a purge had the text of one.** Two devices typed in a block and a third deleted it for good. Each of the two kept the block, and the sync between them merged the copies, but only one device wrote its text into the copy that stays. `reindex_purged_and_kept` now names such a block as replaced, so its unseen writes are carried as they are to a page that moved. Its place and its deletion are not carried: the kept copy is in the Trash.

**A block that arrives in a trashed page left a row in the search index.** Nobody saw it, as search leaves the Trash out. `import_and_project_saving` now names the blocks its Trash pass stamped among the changed ones.

Other changes to the test: the steps of a history that panics are told and shortened; a restore of a block that is not there does nothing; the values of every device are compared, not only the first one's; only what lies under the deleted block counts as deleted for good.

Not fixed: when the device that typed also dragged the block, and its drag wins over the purge, the two copies are merged as twins (`merge_twin_nodes`) and its text can still be lost. Seen by hand with three devices, not by the random test.

Left as it is, a rule since #6561: a block dragged onto a page that another device deletes for good goes with the page.
