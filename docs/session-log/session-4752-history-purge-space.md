# Session 4752 — a purge records its space, so History lists it

Issue #7343, the backend defect its journal-pages report found: History › Purge listed nothing. The space-scoped History query (`list_global_history`, `agaric-store/src/pagination/history.rs`) kept an op only when its block's `blocks` row was in the active space, and `purge_block` deletes that row, so the purge and every earlier op of the purged blocks left every space's History.

## Design

The maintainer chose to record the space on the purge, as a field on the existing op: no new op type, table or migration.

- `PurgeBlockPayload.space_id` is optional and omitted when absent, so a purge without one is stored as the bytes it always was. The three purge commands set it from the root's `blocks.space_id`, which `capture_purge_engine_fanout` already read before the cascade; the capture now runs before the op is appended.
- Both History statements gained one arm: an op whose block has no row is listed unless a `purge_block` of that block records another space. The probe runs only for a block with no row and seeks `idx_op_log_block_created`; the plan test pins that line.
- An op whose space no purge records is listed in every space. That is the maintainer's rule for purges from before the field, and it also covers a block purged as a descendant: a purge op names only its root, and no index finds "the purge that took block X", so a descendant's ops cannot be told from a pre-field purge's. Scoping them needs the cohort on the payload and an index to find purges by, which is a migration; the choice is on the issue.
- Left as they are: a page's own History (its CTE starts from live rows, so a block purged from a live page is not in it), and the attachment arms, which resolve an attachment's block through a row, so a purged block's attachment deletes and renames stay out of History.

## Sync

No `ENGINE_FORMAT_VERSION` bump. A peer's ops reach `op_log` only as audit rows through `ingest_replicated_record`, which stores the payload text as sent and checks it against its hash; only `set_property` is decoded there. A build from before the field stores `space_id` like any other text, and never applies a foreign op. The Loro document, which the format version guards, does not change. A peer's purge scopes History here exactly as a local one does, since the probe does not filter on `is_replicated`.

## Traps

- The oracle walk's fixture holds a block with no row (`GHOST`), which every space now lists: the oracle SQL gained the arm in `NOT IN` form and the counts moved by GHOST's op count in each space, which a re-run of the fixture's generator confirmed independently.
- The hash pin's constant came from running the test on the build before the field existed.
- `CONFORMANCE_UPDATE=1` rewrote two unrelated fixtures' key order (`query_search_blocks_modes`, `tag_properties`), which `oxfmt` did not put back; they were restored with `git checkout`.
- Session number 4732, assigned up front, was taken on `main` by the time of the commit; `next-session-log.mjs` gave this one.
- `e2e/history-advanced.spec.ts` (journal-pages) left Purge out of its filter walk with a comment describing this defect; the comment now points at the new spec.

## Tests

- Store: a purged block's ops are listed in the space its purge records and not in another, with the purge from a second device; ops of a purge without a space, and of a block no purge names, are listed in every space. Each is read one row a page, so both statements are exercised.
- Hash: a purge without a space keeps its stored bytes and the hash the previous build gave them.
- Commands: each of `purge_block`, `purge_blocks_by_ids` and `purge_all_deleted` writes the space and is listed under History › Purge in its space only. A peer's purge carrying a field this build does not know is stored as sent and scopes History.
- Mock: `purge_block` and `purge_blocks_by_ids` record the space and `inSpace` reads it; pinned by the conformance fixture `query_history_purge.json` (commands through IPC, so the backend authors the op) and by `history-purge-space.test.ts` for the second space the harness does not have.
- e2e: `history-purge.spec.ts` on `REAL_BACKEND_SPECS` purges a page from Trash and reads History in both spaces.
- Falsified, each as one restoring command: the recorded space ignored; the arm removed from the first-page statement, then from the cursor statement; each of the arm's two guards; each purge command's call site; `skip_serializing_if` dropped; both mock hunks; and on the bridge, the arm removed, purge rows excluded, and the recorded space ignored, one per spec assertion.
- Ran: the whole workspace under nextest, `just clippy`, `SQLX_OFFLINE=true cargo check --workspace --all-targets`, `vitest run src/lib/tauri-mock`, `npm run typecheck`, `npm run lint`.
