# Session 5325 — Boot writes unsaved text back in one step

The random test of a user's everyday work, run with devices that are killed at any commit, lost text in two steps: a block another device wrote is being edited, the app is killed before the edit is saved, and the next start is killed while it writes the unsaved text back. Afterwards the text was gone, and in other histories the sync between the two devices refused for good ("op ids reused with other content").

Boot committed the draft's op first and applied it to the document afterwards. To cover a kill in between it cleared the `loro.boots_from_saved_rows` marker, so that the next boot replays the op log. That boot drops every `loro_doc_delta` row and builds the documents from their snapshots, and what a peer sent since the last snapshot is in no snapshot and in no op a boot replays. So the block was not in the document, the replayed edit had nothing to write to, and new writes took op ids the peer already held.

`recover_single_draft` now writes the op, the text and the document's delta in one transaction, as `flush_draft_inner` does. The marker is not touched, and the code that watched the queue in between is gone.

Decisions:

- **The other replay boots stay.** A replay that aborted, a parked op and a rollback past an import still clear the marker (`docs/architecture/data-and-events.md` lists them). Each follows an error, not a kill alone.
- **The draft's op does not move the apply cursor**, as a command's does not; a save pass moves it. The first version moved it, and the review found what that broke: a start killed before it refreshed the search index left the index without the text, since the next boot refreshes only what is past the cursor. `recovered_draft_is_applied_and_the_cursor_waits_for_a_save_620` and `recover_at_boot_includes_replay_step` follow. Red first in the last step of `a_draft_is_written_back_with_its_delta_or_not_at_all`: the index holds `None`. What moves the cursor also raises the page's "Last edited", so the recovery now does that itself, as a command's commit does; the real-app lane found it missing (`pages_cache.last_edited_ms`), and the same test is red without it: `left: 1`.

Tests changed because they pinned the two steps: `recover_single_draft_returns_err_when_enqueue_fails_1322` is deleted (nothing is enqueued), `a_draft_is_written_back_with_the_marker_cleared_6521` became `a_draft_is_written_back_with_its_delta_or_not_at_all`, and the second half of `only_a_draft_whose_op_committed_unapplied_keeps_boot_on_the_replay_6521` is gone with the state it made.

Red first, `cargo nextest run -p agaric-sync --lib -E 'test(a_draft_is_written_back_with)'` over the old `boot.rs` and `draft_recovery.rs`: `left: None, right: Some("from the peer, and typed here")`, the block is in no document after the boot that follows.
