# Session 5634 — A sync that could not write its rows is repaired in the running app

A read of the sync code for release 1.2.0 found two faults with one cause: an import that reached the document while its rows were not written, in an app that went on running. This session fixes both.

**Text was lost.** After such an import the row showed the old text. An edit of that block followed by an undo took the other device's characters out of the document, on every device. A block deleted for good elsewhere kept its row. Only a later sync that brought nothing new, or the next start, repaired it.

Now a live import that fails after the document took it marks the rows owed (`agaric-sync/src/recovery/owed_rows.rs`). The inbox is replayed, with the function the start uses, before the next command opens its transaction (`CommandTx::begin_immediate`) and when the next session starts in either role. A replay that fails is tried again at each session's start; the commands in between are let through.

**A very large first sync never completed.** The driver put 120 s around each `handle_message`, which holds the import and the write of its rows. Cut there, the document had the import and the rows did not, and every retry did the same work to the same end. The clock is gone: a dispatch is the device's own work and waits for no peer. The device pulled from waits for the puller's `SyncComplete` without its receive clock too, or the fault would only have moved there. The device that pulls still cuts a peer that sends nothing for 180 s.

Decisions and traps:

- Undoing the import in the document when its rows fail was read and dropped: the rollback machinery is tied to command transactions, op ids and export holds, and the item ruled out a rewrite of how imports write rows.
- The gate is in `CommandTx`, not in `begin_immediate_logged`: the replay opens that kind of transaction itself.
- The command gate closes the window before the next sync for the editor, which sends each edit with the text it started from. A write without that text, made from a screen that still shows the old row (a rename, an MCP edit), replaces the whole text after the repair, as it would after a sync.
- The debt is kept per database file in the process, as the write turns are. It needs no table.
- A replay in the app counts toward the quarantine as a start does. A slot that failed five times is in the quarantine and its rows are still owed, so the count of what is left reads both tables; the next replay takes back what the document holds.
- A device that hangs while it saves, with its connection alive, holds one responder permit and that peer's lock on the other device until it exits. QUIC's keep-alive ends the wait for a device that is gone. A keep-alive frame of our own would be a new sync message.
- The random histories typed without the text the editor sends. With the injected fault that showed a loss no fix at the command can prevent, because the harness reads the row before it issues the command. Typing in the harness now carries its base, as in the app. A step made from a row that the repair then takes away is refused, as the app refuses it; to know that, the harness runs the repair itself before the step, so the gate in `CommandTx` has a test of its own (`a_command_writes_the_rows_a_sync_owed_before_its_own`).
- nextest ends a test after 60 s. The searches run the test binary itself.
- Clippy measured every command's future as too large once the gate was in it: the replay is boxed where it is called.

What ran: the pinned history red without the replay (the edit and undo loses the character) and without the session's replay (the purge leaves the devices different); the command gate, the two session-start calls, the retry rule and the quarantine count each red by mutation; the first-sync test red on the old code for the device that pulls and, with only the dispatch clock removed, for the device pulled from; clippy; the related Rust tests. The searches of random histories and their seeds are in the pull request.
