# Session 5320 — Unsaved text is not dropped when the device's own old edits come back

The random test of a user's everyday work lost text in three steps: a device whose edits are all older than the log keeps them (90 days), someone types on it, and it syncs before the app is killed with the text unsaved. The next start dropped the text.

A draft is dropped when its own device has edited the block since: an op past the draft's anchor, the log's highest `seq` when the draft was saved. A compacted log is empty, so the anchor was 0. The sync then brought this device's own old ops back from its peer, as audit records, and each counted as an edit made since.

`write_draft_in_tx` now counts only ops this device wrote itself (`is_replicated = 0`). The query is copied in `draft_recovery_at_10k_ops`, whose guard asked for the same change there.

The anchor stays the log's highest `seq`: the next op this device writes takes a number above every one it ever used, so a real edit is still past an anchor of 0.

Red first, `cargo nextest run -p agaric-sync --lib -E 'test(outlives_its_devices)'` over the old query: `left: [], right: ["block-returned"]`.
