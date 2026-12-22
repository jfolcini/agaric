# Session 4890 — Attachment files that were deleted mid-add, or stayed broken

Four findings from reading the code, none reproduced beforehand, no issue. Each got a test that failed on the predicted assertion before its fix.

**1. The orphan sweep deleted a file being added.** `write_attachment_bytes` and the meeting path publish the file under its final name before the row commits, and `process_walked_attachment` deleted any unreferenced file; only `.tmp-` siblings were spared while young. The sweep now leaves every unreferenced file alone until its mtime is `UNREFERENCED_REAP_AFTER` old (the constant `TRANSFER_TEMP_REAP_AFTER` renamed, same value). The temp-name exemption, its marker constants and its counter are deleted: the age gate covers them, and keeping both made "a young temp is kept" true for two reasons. Cost: an orphan is reclaimed by the first pass after it turns that old, not the next pass. Every GC fixture that expects a reclaim is now backdated with `age_past_reap_window` (test-util); a stranded quarantine file keeps the orphan's mtime through `rename`, so it is still collected.

**2. Re-adding bytes whose stored file was gone stayed broken.** `resolve_attachment_blob` returned the blob row's path without looking at the disk, so the new row pointed at a missing file and the fresh copy was collected later. It now asks `sync_files::local_blob_path_if_present` (file present at the blob's length), which the sync receive path already used, and otherwise upserts the mapping onto the copy just written. `attachment_blob_backfill.rs` had the same flaw twice: it picked the canonical copy by existence alone, and `INSERT OR IGNORE` kept a mapping whose file was gone. It now picks by length and moves a dead mapping with a plain `UPDATE`. Trap: `repoint_stale_blob_mapping` looked reusable there, but it deletes a conflicting mapping on the premise that the bytes were just hash-verified, which the backfill has not done.

**3. The hash backfill hashed a truncated file.** It now compares the hashed length with `attachments.size_bytes` and leaves the row unhashed on a mismatch (counted with the missing files).

**4. One refused offer ended the file phase.** Verified real: the hash-against-row refusal, the size refusal and the commit-time hash check each returned `Err` out of the receive loop, so every file after the bad one was blocked each session. The protocol has no decline message, so a refused file is now drained and ACKed, the way `decline_unknown_offer` already did, and the phase goes on; `FileReceived` means "move on", not "stored". The commit-time site was not in the brief; it is the one a sender hits when its stored hash no longer matches its bytes, every session. `docs/architecture/sync-protocol-spec.md` says the same.

Tests that pinned the old contract: `protocol_hash_mismatch_no_ack_returns_err`, `protocol_size_mismatch_no_ack_returns_err` and `an_offer_of_other_bytes_than_the_add_is_refused_5608` are deleted (three new tests cover the same refusals plus the file after them), and `an_offer_of_other_bytes_is_not_linked_to_a_blob_held_under_its_hash_5608` now expects an ACK and zero files received. The #3325 temp tests are rewritten on the age gate.

Reds, before the fixes:

```bash
cd src-tauri && cargo nextest run --workspace --no-fail-fast -E 'test(cleanup_orphaned_attachments_keeps_a_file_whose_row_has_not_committed_yet) | test(backfill_leaves_a_truncated_file_unhashed) | test(backfill_moves_a_mapping_whose_file_is_gone_to_a_surviving_copy) | test(backfill_passes_over_a_truncated_file_for_the_canonical_copy) | test(re_adding_bytes_whose_stored_file_is_gone_stores_them_again) | test(does_not_block_the_files_after)'
```

- sweep: "the pass deleted a file published moments ago, whose row was about to commit"
- hash backfill: `left: 1, right: 0`, "a truncated file is not hashed"
- blob backfill: mapping stayed on `attachments/lost.bin`; canonical was the truncated `attachments/a.bin`
- re-add: "the re-added attachment reads back: Io(… NotFound …)"
- sync, three tests: "one refused file must not end the file phase: InvalidOperation(file_offer.size_mismatch / file_offer.hash_mismatch / hash_mismatch …)"

Mutants, `cargo mutants --in-place --in-diff` over the changed lines in a throwaway worktree (these files are outside `examine_globs`, so the weekly lane never sees them): see the PR body for the counts per crate.

Ran: the reds above; `cargo nextest run --workspace` filtered to attachment, sync_files, backfill, purge, reconciliation, blob and sync_daemon tests (938 passed); `cargo clippy --workspace --all-targets -- -D warnings`; `just gen-sqlx`. Trap for the next change to `receive_offered_file`: it sits at clippy's `too_many_lines` limit, and extracting an `async` helper that takes the writer pushed four `sync_daemon` test futures over `large_futures`; the extracted piece is the synchronous `tally_received_file` for that reason.
