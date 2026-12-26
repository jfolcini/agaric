<!-- markdownlint-disable MD013 MD060 -->
# The SQL-only fallback

Every op apply routes through `apply_op_projected`
(`src-tauri/agaric-engine/src/apply/kernel.rs`), which applies the op to the
vault's Loro engine and projects the result to SQL in one transaction. When the
engine does not hold the block the op names, or the parent a create or move
puts it under, the op is written to SQL alone.

## Why it exists

No local command leaves a block out of the engine: a page is created with its
space, and one created without a space enters the engine as well. What is left
is a row that got into SQL some other way, which is a gap: the block does not
sync. The op is still applied, because refusing it would lose what the user
typed. So the fallback warns and never fails, and may not become an error or a
`debug_assert!`.

`on_engine_block` (`src-tauri/agaric-engine/src/apply/loro_apply.rs`) is the one
place that decides it for an op on a block; `apply_create_block_via_loro` and
`move_block_in_engine` decide it for a parent.

## What the two arms share

Both arms write SQL through the same projection
(`src-tauri/agaric-engine/src/loro/projection.rs`), so the shape of a write
cannot drift between them. Three ops project what the engine reads back, and so
need a second function to say the same from the payload
(`src-tauri/agaric-engine/src/apply/sql_only.rs`): `apply_create_block_sql_only`,
`apply_edit_block_sql_only` and `apply_move_block_sql_only`. Every other op is
projected from its payload, on either arm.

A move that would put a block under itself is probed by
`agaric_store::block_descendants::move_would_cycle` on both the command and the
apply path. The command refuses it; the apply warns and does nothing, because an
error there would stop the replay.

## What differs

**The `position` of a create or a move.** The engine arm ranks the whole sibling
group (`reproject_dense_positions`). The fallback has no tree to rank by and
writes a provisional rank, `index + 1`. The integrity check reports the gap, and
`create_edit_convergence_tests.rs` and `move_convergence_tests.rs` pin it.

## Instrumentation

`sql_only_fallback::record(op)` bumps a process-global monotonic `AtomicU64` and
emits a `warn!` with the op type, which reaches the log at the default level.
The cascade of a delete, a restore or a move out of the Trash records each
member the engine lacks (`known_absent_from_engine`). It counts decisions, not
blocks: a delete of a block the engine lacks records once from its own apply
and once from its cascade.

A test that means to cover the engine asserts a zero delta on
`sql_only_fallback::count()`. Without it, a fixture that never seeded the engine
passes on the fallback.
