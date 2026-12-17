# Session 4852 — Prune history from comments in agaric-store and the app crate

Part of the comment sweep in #7457, scoped to `src-tauri/agaric-store/src` and `src-tauri/src` (`sync_host.rs` and `sync_event_sinks.rs` excluded). Comment-only: no code, test logic or asserted string changed.

Removed: issue-number and "Phase N" / "wave S4x" narration, session and review-round notes, comments about deleted code (`space_filter_clause!`, which was cited about nine times and never defined; the `sync_net` / sync TLS certificate paragraphs; the retired COUNT(DISTINCT) tag rationale; "conflict block" claims after `is_conflict` was dropped), and the change-history comments on the `agaric_commands!` list. Each site keeps one short WHY; bare issue numbers stay as pointers.

Traps for a later sweep:

- `src/lib/bindings.ts` copies the rustdoc of every specta-exposed item (commands, `specta::Type` structs and enums, their fields and variants). Editing one without regenerating bindings reds `ts_bindings_up_to_date`, so those docs were left alone and still carry "Phase 0/3/7" and "#109 Phase 2" narration (`search_blocks`, `SearchFilter`, `PageSubtree`, `ActiveBlockRow`, `peer_refs`, `link_metadata`, a few command docs). Clearing them is a doc edit plus `just gen-bindings`.
- Assertion messages and test fn names that mention "legacy", "byte-identical" or `I-Core-6` are string literals tests assert on; they stay.
- The `sync-cert` file still sits in upgraded vaults; removing it is a code change, not part of this sweep.

Ran: `cargo fmt --all --check`, `just clippy` (workspace, `-D warnings`), `cargo doc --document-private-items` (no new warnings; two broken intra-doc links on rewrapped lines fixed with `Self::`), and `ts_bindings_up_to_date`. The diff was checked to touch comment and blank lines only.
