# Session 4855 — agaric-sync comment-rot sweep, second slice (#7457)

Comment-only pass over the parts of `src-tauri/agaric-sync` that session 4851 left: `recovery/*` (replay, sync inbox, backfills, boot, draft recovery, cache refresh), `sync_daemon/snapshot_transfer.rs` and its tests, `sync_daemon/session_supervisor.rs` and `sync_files.rs`. No code, test logic or string literals changed.

What went in: comments say why in the present tense. "Before #N", "used to", "no longer", review-note labels and dated rulings are gone; concepts that were named only by an issue number carry a descriptive name (the single-device guard, the per-device compaction floor, the poison-slot semantics, the passphrase-proof gate, the repeat-toast suppression). The deleted-wrapper obituary at the top of `sync_files.rs` is removed outright, and the `read_attachment_file` scope note now says what the function does not verify and what would be needed, without the issue history.

Left alone: `RecoveryStatus` field docs in `recovery/mod.rs`, which are specta-exported into `bindings.ts`; issue numbers inside log and assertion string literals; test function names.

Traps: an automatic re-wrap of overlong comment lines must skip one-line marker comments such as `// dynamic-sql:`, which a guard reads as a single line. `cargo clippy -p agaric-sync --all-targets -- -D warnings`, `cargo fmt --all --check` and `cargo doc -p agaric-sync --no-deps` with the CI rustdoc denies ran clean, and the diff was checked to touch only comment and blank lines.
