# Session 5328 — what the random test of everyday use found

Two repairs from the random test of everyday use (session 5318) and its review.

**A block two devices kept from a purge had the text of one.** Two devices typed in a block and a third deleted it for good. Each of the two kept the block, and the sync between them merged the copies, but only one device wrote its text into the copy that stays. `reindex_purged_and_kept` now names such a block as replaced, so its unseen writes are carried as they are to a page that moved. Its place and its deletion are not carried: the kept copy is in the Trash.

**A block that arrives in a trashed page left a row in the search index.** Nobody saw it, as search leaves the Trash out. `import_and_project_saving` now names the blocks its Trash pass stamped among the changed ones.

**Undo takes back another device's text: found, not repaired.** "A types X in block0; B types Y in block0; A syncs from B; A undoes its last step": Y is gone on both devices. The undo of an edit writes back the whole text from before it, which is without Y. Merging the undo with what the block holds was tried twice and taken out: with several edits of one block undone out of order it took this device's own typing for the other's, and wrote a text `main` gets right. `claude/undo-keeps-other-text` has the attempt and its tests.

The test passed this history: it counted every character an undo removed as erased on purpose. It now counts only what the undone step typed, so a random search reports it as "text lost".

Other changes to the test: the steps of a history that panics are told and shortened; a restore of a block that is not there does nothing; the values of every device are compared, not only the first one's; only what lies under the deleted block counts as deleted for good.

Not fixed: when the device that typed also dragged the block, and its drag wins over the purge, the two copies are merged as twins (`merge_twin_nodes`) and its text can still be lost. Seen by hand with three devices, not by the random test.

Left as it is, a rule since #6561: a block dragged onto a page that another device deletes for good goes with the page.
