# Session 4588 — positional undo and History timed on a spread op log; `undo_page_op` deleted

An audit flagged two queries that read the whole op log: the positional undo fallback (`undo_page_group` → `enumerate_undo_group_in_tx`, under `BEGIN IMMEDIATE`) and the per-page History sheet (`list_single_page_history`). `history_bench` and `undo_redo` could not show either, because they put every op on one page. This session continued a local session's three WIP commits.

**Probes.** `interactive_slo` gains measurement-only probes on an op log spread over 1 000 pages of 100K blocks, at 100K and 300K ops: positional undo, and History on a dense and a sparse page; plus cross-page `move_block` and `add_tag`, command and settled. Release without LTO, bundled SQLite 3.54.1, a 4-core cloud container, bands across three to five runs:

| Probe | 100K ops | 300K ops |
|---|---|---|
| History, dense page | 11.1–11.7 ms | 31.5–33.2 ms |
| History, sparse page | 11.0–11.5 ms | 32.0–32.2 ms |
| Positional undo | 44–50 ms | 96–100 ms |

History plans `SCAN ol` plus a temp B-tree with or without `ANALYZE`, so a dense page stops no earlier than a sparse one. The `list_single_page_history` comment claimed `LIMIT 51` short-circuits the scan; it is rewritten, and the same claim in `list_block_history`'s doc is deleted. Cross-page `move_block` takes 103–131 ms and settles in 2.2–2.3 s of whole-vault rebuilds; `add_tag` takes 2.5 ms and settles in 39–96 ms.

**The index question.** A partial index `ON op_log(op_type) WHERE op_type IN ('delete_attachment', 'rename_attachment')`, tried only in a local harness, turns both queries into a `MULTI-INDEX OR` without `ANALYZE`: History 1.6–1.9 ms at 100K ops and 3.0–3.3 ms at 300K, undo 10.5–12.1 ms and 15.9–19.6 ms. It is a migration, so it went to the maintainer as a question and is not in this PR.

**Trap.** `EXPLAIN QUERY PLAN` on a pooled connection printed the pre-index plan while the timed calls used the index: the connection still held its cached schema. Run a read on the same connection first.

**`undo_page_op` deleted.** Nothing has called it since the frontend moved to `undo_op` / `undo_ops` by ref, with `undo_page_group` as the positional fallback. Tests, benches and conformance fixtures moved to those commands. The backend runs on a real clock, so a fixture's group undo uses a 60 s window and reaches back to the page's first op. An edit there has no prior text to restore, so `undo_page_scoping` now creates blocks instead of editing seeded ones. `undo_page_birth` lost its past-the-content step, because the #3083 ratchet rejects a `[]` return; `page_undo_stops_at_the_pages_birth_5259` pins that case.

Ran: `cargo nextest run --workspace` in two partitions (4291 + 4284 passed), `cargo clippy --workspace --all-targets -- -D warnings`, `SQLX_OFFLINE=true cargo check --workspace --all-targets`, `just gen-sqlx`, `just gen-bindings`, the conformance regeneration, vitest on every changed test file and the conformance suites, two mock falsifications (an unscoped group enumeration reddens `undo_page_scoping` and `undo_page_birth`; dropping the attachment-owner probe reddens `attachment_writes`), the four new probes and both `redo_page_op` bench groups locally. An independent review also ran the bridge's undo specs on the real backend: 45 passed.
