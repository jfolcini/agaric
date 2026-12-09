# Session 4769 — a purge records its page, and the page's History reads it

Issue #7394. Sessions 4752 and 4758 (#7384, #7390) made the vault-wide History keep a purged block's ops; a page's own History, opened from the page menu, still listed none of them. Its listing walks the page's rows, and a purge deletes the block's. The maintainer chose to record the page on the purge.

## Design

- `PurgeBlockPayload` gains `page_id`, the page the purged root sat on, omitted when absent, so a purge without it keeps the bytes and hash it was stored with. No new op type, no `ENGINE_FORMAT_VERSION` bump, no migration.
- One writer: `purge_op_payload`, which all three purge commands call, from the root's `blocks.page_id` that `capture_purge_engine_fanout` now reads with the space. A page's `page_id` is itself, so a purged page records none. MCP has no purge, and sync stores a peer's op as the text it sent.
- `list_single_page_history` gains a `purged_blocks` CTE: the root and the `descendants` of every purge that records this page. The root's ops include the purge op. It is a third arm of the statement's `MULTI-INDEX OR`, built once from the purge ops through #7390's `idx_op_log_purge_ops`.
- The undo group (`enumerate_undo_group_in_tx`) and point-in-time restore keep to the page's live rows: they have their own statements and were not changed. Reverting a purged block's op from a History row is #7388.
- A purge made before this field records no page and stays out of the page's History. So do a purged block's attachment deletes and renames, which resolve through a row.

## Traps

- `space_page` answers with the existing page when its title is taken, so two calls return one page. The first red of the command test was for the wrong reason: it purged the page it then listed. The test now titles each page, and the red was re-shown by putting main's reader and main's writer back, one at a time.
- `NULLIF(page_id, id)` has no type sqlx can infer; the page is compared in Rust.
- `just gen-sqlx` after a compile error prunes every query it did not reach. Restore `.sqlx` and regenerate once the workspace compiles.
- A plan assertion on `SCAN purge` by substring also matches `SCAN purged_blocks`, the walk of the materialised list.
- The mock's `pageSubtreeIds` also scopes the undo group, so the purged ids are a separate set used by the History listing only.
- `history-purge.spec.ts` is on `REAL_BACKEND_SPECS`, so the mock lane does not run it; the mock is pinned by vitest and the conformance fixture.
- `CONFORMANCE_UPDATE=1` reordered two keys in two unrelated fixtures that `oxfmt` did not put back; they were checked out.

## Tests

- Commands: for each purge command, a block purged from a live page keeps its ops and its purge in that page's History, with a block purged under it; a block purged from another page and a purged page are not listed; the purged page's op carries no `page_id`.
- Store: the plan test pins that both halves of `purged_blocks` seek `idx_op_log_purge_ops` and nothing scans the purge ops or the log, with statistics and without.
- Hash: session 4752's pin covers the new field; it is red with the field's `skip_serializing_if` dropped.
- Conformance: `query_history_purge.json` gained a page-History step, authored by the backend and reproduced by the mock.
- Mock: `history-purge-space.test.ts` has the page-History case and the purged-page case.
- e2e, bridge: `history-purge.spec.ts` deletes a block, purges it from Trash, opens the page's History from the page menu and finds the block's create and its purge. Red on main's backend: the row count for the purged block's text was 0.
- Falsified, each as one restoring command: the reader arm; the writer's field; the page-is-itself filter; each half of `purged_blocks`; the page predicate; each purge command's call site; the field's `skip_serializing_if`; each mock hunk, and the mock's reader against the fixture.
- Ran: the whole workspace under nextest, the doc-tests, `cargo clippy --workspace --all-targets -- -D warnings`, `SQLX_OFFLINE=true cargo check --workspace --all-targets`, `vitest run src/lib/tauri-mock`, `npm run typecheck`, `npm run lint`, and `history-purge`, `history-page-scope`, `history-advanced` and `history-revert` on the bridge.

## Review

- Finding: `interactive_slo` times `list_single_page_history` and PR CI runs no SLO lane. Disposition: done, not code. `scheduled-deep-checks.yml` was dispatched on the branch with `lanes=bench-slo` (run 48294961374) and the PR merges on its result.
- Note: a purged block's rows are now in a page's History too, so reverting one (#7388) is reachable from there as from the vault-wide view. Passed to the session fixing #7388; nothing to change here.
- Two pending notes from #7338 in the same test file went in as a second commit: the plan pins refuse a `CORRELATED LIST SUBQUERY`, and the every-space test's comment follows #7390.
