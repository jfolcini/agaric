# Session 4850 — agaric-engine comment-rot sweep (#7457)

Comment-only pass over `src-tauri/agaric-engine` for #7457 (BE-ENGINE-2 and the first slice of BE-ENGINE-3 in the architecture review). No code, test logic or string literals changed.

What went in: the `lib.rs`, `Cargo.toml` and `apply/mod.rs` headers no longer narrate the finished crate split ("Wave E0/E1", "THE INVERSION", "re-exports so every existing path resolves unchanged"). Only `pub use agaric_engine::materializer;` is still a re-export, and the app-side shims (`bootstrap_spaces`, `handle_recurrence_in_tx`) are named as app-side orchestration. `loro/revert.rs` pointed at `materializer/handlers/loro_apply.rs`; the file is `apply/loro_apply.rs`. `materializer/handlers/{mod,loro_apply,sql_only}.rs` lost their "pre-split paths" and "moved DOWN" shim narration.

Pruned module by module, keeping one why per site and a bare issue number only where the why needs it: `materializer/dispatch.rs`, `coordinator.rs`, `consumer.rs` (the `record_failure_with_retry` / `let _ = persisted;` block, the 2026-05 dated incident), `retry_queue.rs` up to the sweep/apply-op gates, `materializer/mod.rs`, `apply/kernel.rs` up to `apply_op_tx`, `apply/sql_only_fallback.rs` (the duplicated "`EngineUninit` is GONE" paragraph is now one sentence), `loro/revert.rs`.

Not done, left for the next sweep PRs: the rest of `retry_queue.rs`, `apply/kernel.rs` past `apply_op_tx`, `apply/{loro_apply,sql_only,pages_cache}.rs`, `materializer/handlers/{apply,task_handlers,attachments}.rs`, `materializer/{metrics,dedup,change_feed}.rs`, and everything under `loro/` except `revert.rs`.

Traps: removing a comment between two `use` lines can merge rustfmt groups and reorder them, so `materializer/mod.rs` and `handlers/mod.rs` keep a one-line separator comment. A full-workspace `just clippy` was OOM-killed in this environment; `cargo clippy -p agaric-engine --all-targets --features test-util`, `cargo fmt --all --check` and `cargo doc -p agaric-engine --document-private-items` ran clean (no new unresolved links). The diff was checked to touch only comment and blank lines (plus `#` comment lines in `Cargo.toml`).
