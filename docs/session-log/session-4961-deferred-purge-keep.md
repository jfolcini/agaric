# Session 4961 — A page awaiting its purge: what is written on it meanwhile is kept

Item 2 of the inbound-sync findings (session 4916 shipped the others in #7607). Found by reading the code; reproduced here before any fix.

**The failure.** A peer purges page P. This device's import takes P out of its engine and leaves P's rows for the sweep that ends the pull (`sync_deferred_purges`). If the pull never ends (the session drops), P stays on screen and editable. A block created under P, or moved there, is a live row whose `parent_id` or `page_id` is in the purge set, so `sweep_deferred_purges_if_last` failed at commit on the foreign key (SQLite 787). The deferred rows stayed, so every later pull from every peer failed the same way, for good. An edit of an existing block of P in that window reached SQL alone and was purged with the page, silently.

**The fix.** The sweep rescues before it purges (`sync_protocol/deferred_keep.rs`), the way `loro/engine/keep.rs` keeps text written before an import (#6561):

- A block created under a purged one goes to the Trash under a new page with the purged page's title, in SQL and in its space's engine, and the user gets the existing "kept in Trash" toast (`SyncEvent::LocalTextKept`), from a pull and from a snapshot catch-up.
- A purged block edited since goes there too, with its id. An edited page is its own Trash page. Only the edited blocks are kept: an unedited block under an edited one is purged, as the purging device saw it.
- A block an engine still holds was moved under the purged page, and the move reached no engine. It goes back where its engine has it, with its descendants, and into the Trash if the page it came from was trashed since. No Trash page for it: nothing of it was unseen.
- A kept block with no text anywhere under it is purged with the page, as `keep.rs` leaves one.
- Each purged page is rescued under its own savepoint. One that cannot be kept stays, with the deferred rows above its strays, for the next sweep; the rest of the sweep purges.

**How the sweep knows a block was edited.** Nothing recorded it: the edit finds no engine node and takes the SQL-only arm. Migration 0142 (approved by the maintainer for this one column) adds `sync_deferred_purges.edited`. The SQL-only arms of the text edit and of the property write (which also carries todo state, priority, due and scheduled dates) set it in the edit's own transaction, and only for a local edit: a replayed op does not. Without the flag the choice was to keep every block of every deferred page (no purge ever completes on a device that was offline) or none.

Writes that set no flag, and why: a tag, alias, attachment or property-delete write does not take the SQL-only arm (it reaches the engine's own lists whether or not the block's node is there) and adds no text; a delete or a move of a block awaiting its purge adds nothing the purging device did not see. So a block that only gained a tag or an attachment in that window is still purged with its page.

**Known limits.** A purged page that was also trashed locally resolves no space, so its strays wait (the rows stay) until it is restored or the stray is moved. A failure seeding the kept page into the engine, after the purge, fails the whole sweep: by then the transaction cannot keep one page back. Neither was reproduced as a user-visible failure.

**Reds.** `just falsify` on the finished code, one production change each:

- The rescue switched off (the sweep as it was): all thirteen `deferred_keep_tests` and `a_catchup_whose_sweep_keeps_local_text_says_so` fail, the ones that write under the page on `the sweep: Database(Database(SqliteError { code: 787, message: "FOREIGN KEY constraint failed" }))`.
