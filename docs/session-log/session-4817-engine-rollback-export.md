# Session 4817 — A sync export waits for an open transaction (#7457)

A command writes the Loro engine before it commits, releasing the engine lock between its writes, and a rollback rewinds the engine under the same peer id. `prepare_outgoing` exported through `with_engine` with no look at the open rollback checkpoints, so a sync round landing between a command's first engine write and its abort (a batch whose second spec fails validation) sent the peer ops this device then rewound and re-minted with other content. The peer kept the rolled-back write and dropped the one that reused its ids.

## What shipped

- `export_settled` in `agaric-sync/src/sync_protocol/loro_sync.rs`: both export arms run their closure only when `LoroEngineRegistry::has_open_checkpoint()` reads false under the space's engine lock. A transaction records its checkpoint under that lock before its first write, so the check has no gap. While one is open the export releases the lock, sleeps a millisecond and retries, as `no_rewind_since` does; after `EXPORT_SETTLE` (the writer's busy timeout) it returns `AppError::PoolTimedOut`, the error a writer waiting on the same transaction gets. It never returns `Ok(None)`: that reports the space as refused to the frontend.
- The format stamp `export_snapshot` writes sits in the same closure, so it can no longer land inside a transaction's window and be rewound with it.
- `has_open_checkpoint` is the one new accessor; `no_rewind_since` reads through it.

## Decisions and traps

- The counter is registry-wide, not per space. Read under one space's lock it is still exact for "this space has none"; the cost is that an export also waits for a transaction on another space, for as long as that transaction runs. A per-space count needs new state on the registry and was not worth it.
- The tombstone mirror runs under the SQL write lock, so it cannot meet a transaction in its apply phase. A transaction whose COMMIT failed and that has not yet rewound is still possible there; not touched.
- The tests call `prepare_outgoing` with an empty tombstone set so no await precedes the export: before the fix the export has run by its first poll, whatever order `join!` polls in.

## Red first

`just test-be -E 'test(_7457)'` before the fix, 3 failed:

- `a_snapshot_export_waits_for_an_open_transaction_7457` and `an_update_export_waits_for_an_open_transaction_7457`: "the peer holds what this device committed, and not the write it rolled back", left `[A1, B2]`, right `[A1, C3]`.
- `an_export_gives_up_on_a_transaction_that_stays_open_7457`: "an export must not carry a write that may yet roll back", the export was `Ok`.

## Suites run

- `just test-be -E 'test(_7457) | test(prepare_outgoing) | test(_6521) | package(agaric-sync)'`: 1155 passed.
- `just clippy`: clean.
- A wider run over the app crate's sync tests hit a full disk and was not repeated; CI runs them.
