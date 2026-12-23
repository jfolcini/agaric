mod command_tx;
pub mod daily_snapshot;
mod pool;
mod recovery;
pub mod snapshot_restore;

pub use command_tx::*;
// The pure, sqlx-free pool primitives (`DbPools`, `WritePool`, `ReadPool`,
// `base_connect_options`, the acquire/begin logging helpers, the pragma consts,
// `now_ms` / `next_delete_ms`) live in `agaric-store`; re-export them under
// `crate::db`. The local `pool` glob below carries only the app-side remainder
// (`WriteCtx`, `init_pools`, `init_pool`) — the two export disjoint names, so
// the globs don't collide.
// kept: aggregation seam — app `db` module composes store primitives
// (`DbPools`/pragmas/`now_ms`) with app-local `command_tx`/`pool`/`recovery`.
pub use agaric_store::db::*;
pub use pool::*;
// The reserved-key→`blocks`-column mapping (`reserved_key_blocks_column`)
// is the single drift-tested source of truth and is reused by the op-log
// projection (`loro::projection`, in agaric-engine) as well as recovery.
// It lives in `agaric_store::db` so both the app and the engine can reach it;
// the `pub use agaric_store::db::*;` glob above re-exports it.
// Other recovery helpers are crate-internal. Non-test callers reach them via
// their module path (`super::recovery::…` inside `db`); this glob exists only so
// the `tests` module (`db/tests.rs`) — which uses `super::*` per repo
// convention — keeps seeing them unqualified.
#[cfg(test)]
pub(crate) use recovery::*;

#[cfg(test)]
pub(crate) mod tests;
#[cfg(test)]
pub(crate) mod upgrade_tests;
