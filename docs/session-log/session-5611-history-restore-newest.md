# Session 5611 — A History test that chose an entry which was no longer the newest

`history-advanced` *confirming fires restore_page_to_op …* turned `main` red at 5eb06191 (run 52855202331). It goes back to the newest entry and expects nothing to be reverted.

It made that entry by adding an empty block, which the app deletes when the page is left. Where History was read before that delete was stored, the delete was the newest entry, unseen, and one operation was reverted. The trace's last picture shows it: *Create*, *Delete*, *Restore*. The test edits a block through the backend now, which nothing follows.

With the delete held back until the list stands, the old test fails with the same error and the new one passes. The file passed on the real backend, and its two *restore to here* tests twelve times each.
