# Session 4837 — Dead code in the engine and sync crates

Set out to delete the engine and sync dead code from the #7457 architecture review (BE-ENGINE-5, BE-SYNC-2, -7, -8, -11, -12).

- `Materializer::dispatch_op` had only test callers, and its doc named a snapshot-transfer caller that no longer exists. It and `enqueue_background_tasks`, its only remaining user, now sit behind `cfg(any(test, feature = "test-util"))`. Every consumer outside the crate already enables `test-util`.
- `SyncMessage::OpLogBatchChunked` is gone, and the receiver no longer reads the `op_log_replication` / `op_log_batch_chunked` flags. Every peer that passes the engine-format gate sends both as `true`. Both fields stay on the wire, always sent `true`: 1.0.10, the latest release and also on engine format 9, still decides from them whether to stream us its op-log audit tail and any batch above `OP_LOG_BATCH_INLINE_MAX_BYTES`. Dropping them would not break deserialisation, because the fields are `serde(default)` and nothing sets `deny_unknown_fields`. It would silently stop a 1.0.10 peer from replicating to us.
- The brief's premise was wrong about `OP_LOG_BATCH_INLINE_MAX_BYTES`. The constant is still the size `batch_ops_for_wire` partitions batches by, so it stays, with its doc rewritten. Only its capability-gate role went.
- The `Arc<T>` blanket impl of `SyncEventSink` takes `?Sized`, so `SharedEventSink` and its two wrapper tests are gone.
- `SessionLimits::default()` uses `transport::session::RECV_TIMEOUT`. The private copy in `driver.rs` and the spec row that warned about it are deleted.
- Deleted the two dead `#[allow(unused_imports)]` and the false comment in `sync_daemon/mod.rs`. `sync_daemon` is `pub mod`, so the re-exports were never unused.
- Snapshot catch-up resolves the peer identity once, in `catchup_peer_identity`. The unused `_send` of `receive_loro_snapshot_catchup` is gone, which left `send` unused in `try_receive_snapshot_catchup`. The offer side's `_recv`, kept only for the same "matching prefix" reason, went too.

Tests: deleted `streamer_omits_op_log_batch_for_incapable_peer_2481` and `streamer_skips_oversized_op_record_for_chunked_incapable_peer_2593`, which pinned the removed gates. `start_advertises_op_log_replication_capability_2481` now also asserts `op_log_batch_chunked`. Red: `just falsify` on `start()` with that flag set to `false` failed at "start() must advertise op_log_batch_chunked=true".

Ran `cargo nextest run -p agaric-sync -p agaric-engine` (2496 passed), `cargo clippy --workspace --all-targets -- -D warnings`, and `cargo doc` with the CI link denies on both crates. A full-workspace nextest run filled the shared disk, so the dependent crates got clippy only. `just e2e-related` picks whole lanes, which leaves them to CI.
