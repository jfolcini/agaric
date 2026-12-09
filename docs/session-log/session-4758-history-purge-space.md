# Session 4758 — a purge records the blocks purged with it

Issue #7343, the second half of the History › Purge fix. Session 4752 (#7384) recorded a purge's space on its op and listed the ops of a block purged as a descendant in every space, because a purge op names only its root. The maintainer had chosen the exact form before that merged: record the purged blocks' ids too, with the index the query needs. The decision reached this session after #7384 was open, and #7384 merged at its first head, so this is the follow-up.

Session 4752's log says descendants' ops are listed in every space and that scoping them "needs a migration; the choice is on the issue". That rule is replaced here: it now holds only for purges written before these fields.

## Design

- `PurgeBlockPayload` gains `descendants`: the ids of the blocks purged with the root, sorted, omitted when empty, so a purge without it keeps the bytes it was stored as. The three purge commands set it from the cohort `capture_purge_engine_fanout` already read. It is sorted because the subtree walk's order is the planner's and the payload is hashed.
- The History arm changed shape. It was a probe of the walked block's own ops for a purge; it is now one uncorrelated subquery a statement, the blocks purged from other spaces (roots and descendants), and an op whose block has no row is listed unless it is in that list.
- Migration 0138 adds `idx_op_log_purge_ops`, a partial index on purge ops, so building the list does not read the whole log. The plan test pins that both halves of the list seek it and nothing scans.
- The payload grows with the subtree, about 29 bytes a block, which the maintainer accepted. It is one bound parameter, so `MAX_SQL_PARAMS` does not apply, and sync frames cap far above it (`MAX_LORO_SYNC_PAYLOAD_SIZE`). A History row carries its payload to the frontend, so a very large purge's row is that much larger.
- Purges written between #7384 and this change (no release fell between them) record a space and no descendants: their root is scoped and their descendants are listed in every space, as for older purges.
- Not fixed: a page's own History still leaves out a block purged from it. Its CTE starts from live rows, and the purge records the root's space, not its page.

## Sync

Unchanged from session 4752: no `ENGINE_FORMAT_VERSION` bump. A peer's op is stored as the text it sent and checked against its hash, and never decoded or applied, so an older build stores `descendants` like any other text.

## Traps

- The plan test asserted no `LIST SUBQUERY` at all, to keep the space's block ids from being materialised. It now asserts exactly one, the purged list.
- The oracle's arm is written differently from production's on purpose: a per-row probe of every purge.
- `BlockId` has no ordering; the ids are sorted as strings before they are wrapped.
- The mock's payload builder returns a plain record: an interface is not assignable to `pushOp`'s `Record<string, unknown>`, and the linter refuses a type alias.
- `sqlx::migrate!` does not see a new `.sql`: every crate that calls it was touched before the tests ran.

## Tests

- Store: a purged descendant's ops are listed in the space its purge records and not in another, read one row a page so both statements run.
- Commands: each of the three purge commands writes the descendants in id order, over a subtree whose walk order is not id order, and a descendant's ops are listed in its space only.
- Hash: the pin from session 4752 still holds with the new field; it is red with the field's `skip_serializing_if` dropped.
- Migration: 0138 indexes the purge ops a vault already holds.
- Mock: both purge handlers record the descendants and `inSpace` reads them; `history-purge-space.test.ts` gained the descendant case, and the conformance fixture is unchanged in what it expects.
- e2e: `history-purge.spec.ts` now purges a page with a child block and checks the child's op is in Personal's History and not in Work's.
- Falsified, each as one restoring command: the sort removed; each half of the purged list (roots, descendants) removed from the first-page statement, then from the cursor statement; each of the arm's two guards; each purge command's call site passing no cohort; the field's `skip_serializing_if` dropped; the migration indexing another op type; each mock hunk; and on the bridge, the descendants half removed.
- Ran: the whole workspace under nextest, `just clippy`, `SQLX_OFFLINE=true cargo check --workspace --all-targets`, `vitest run src/lib/tauri-mock`, `npm run typecheck`, `npm run lint`, and the History and Trash specs on the bridge.
