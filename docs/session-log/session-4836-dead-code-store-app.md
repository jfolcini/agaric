# Session 4836 — delete dead code and vacuous guards in the store and app crates

Set out to close the three deletions of #7457 (BE-STORE-1, BE-STORE-2, BE-APP-7), each premise re-derived by grepping every caller before deleting.

- **Drift guards.** `space_filter_canonical.rs` and the position-keyset drift tests compared inlined SQL to a canonical copy after normalising away exactly what could differ, so only whitespace or a zero-hit scan could fail them. Deleted the module, `POSITION_KEYSET_*_CANONICAL`, both `position_keyset_drift` modules (including `first_child_window_order_matches_canonical`, which compared against the same const), the `space_filter_canonical` entry in `scripts/test-related-rust.sh`'s source-reader pick, and every pointer comment and doc sentence naming them.
- **tag_query depth gate.** `query_by_tags` builds trees at most three deep, so `MAX_DEPTH`, `MAX_PUSHDOWN_DEPTH`, `validate_depth` and the materialise-then-`json_each` fallback in `eval_tag_query` never ran; `TagExpr::depth` existed only for that gate and went too. `resolve_expr` stays as the `#[cfg(test)]` oracle the differential tests use (with its imports). Deleted the tests that only drove the gate and the cutover.
- **App crate.** `AppLifecycle` was managed and never read; `recurrence/parser.rs` was a re-export shim whose one user is `recurrence/tests.rs`, now importing `agaric_engine::recurrence::shift_date`; `handle_recurrence` has only test callers, so `#[cfg(test)]` replaces `#[allow(dead_code)]` (and gates its imports).
- Left alone as agreed: `RecordingEmitter::is_empty` and the shutdown flags.
- Not touched: `src-tauri/benches/AGENTS.md` still names the deleted `space_filter_canonical.rs` (nested AGENTS.md needs the maintainer).

Verified: `cargo clippy --workspace --all-targets -- -D warnings` clean; `cargo nextest run --workspace -E 'test(tag_query) | test(pagination) | test(recurrence)'` 363 passed, 0 failed; `cargo fmt --check` clean. Deletions only, so no red test.
