# Session 5649 — The repair before a command waits for the rebuilds a sync leaves

Follow-up to session 5634 (#8245), which merged at its first head while its search of random histories was still running. That search then found one more fault in the code that merged.

**What failed.** Three devices, the injected failed write, seed 10400910: "A deletes page0; B moves page1 to space1; B moves page0 to space1; B drags block1 to page1; A syncs from B and cannot write what came; A deletes the last deleted for good". A's delete for good was refused with `FOREIGN KEY constraint failed`. The repair that runs before a command (`recovery/owed_rows.rs`) had written the rows, so block1 was under page1, and its `page_id` still named page0: the debounced rebuild fills that in after a sync. The purge deletes by the parent chain and the stale `page_id` held page0's row. Nothing is lost and a second try succeeds once the rebuild has run, but with the gate the refusal was certain, where after a normal sync it needs a command inside the debounce window.

**The fix.** A replay that wrote rows ends the rebuild debounce and waits for the materializer's queues (`fire_pending_inbound_rebuild`, `flush`) before the command goes on, as a session does before it tells the views. The wait is taken only after a failed import, and fails only at shutdown.

Session 5634's log says the gate "closes the window before the next sync"; it left this part open.

What ran: the history pinned as the third of `a_sync_whose_rows_were_not_written_costs_nothing`, red on the merged code with the refusal above and green with the fix; clippy; the related Rust tests. The searches of random histories and their seeds are in the pull request.
