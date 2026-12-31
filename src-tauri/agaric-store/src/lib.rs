// Test bodies are exempt from the 70-code-line ceiling and the `debug_assert!`
// ban; production functions over the ceiling carry `#[expect]` so the marker
// expires when the function is split.
#![cfg_attr(test, allow(clippy::too_many_lines, clippy::disallowed_macros))]
//! `agaric-store` — persistence + read/query layer. Sits between
//! `agaric-core` (pure foundation) and the `agaric` app crate.

pub mod cancellation;
// `op` — op-type / op-payload value types (the op-log record shape). Pure:
// depends only on `agaric-core` (`error`, `hash`, `ulid`) + serde/specta.
pub mod op;
// `task_locals` — crate-wide tokio task-locals (op-append provenance + actor
// identity). Depends only on the sibling `op` module.
pub mod task_locals;
// `db` — pure, sqlx-free SQLite pool primitives (pool value types, slow-acquire
// logging helpers, connect-options builder + pragma consts, epoch-ms clocks),
// plus `db::durability`, the barrier sync runs before it sends.
pub mod db;
pub mod link_metadata;
// `issue_status` — issue and PR status of external links, cached in
// `link_metadata`'s issue columns; the configured hosts and their tokens.
pub mod issue_status;
// `op_log` — op-log writer / reader (append, bypass, payload, query, record).
// Carries `sqlx::query!` macros, cached in the workspace-root `.sqlx`.
pub mod op_log;
pub mod property_names;
// `space` — `SpaceId`/`SpaceScope` newtype + space-scoped query helpers.
pub mod space;
// `block_descendants` — shared recursive descendant/ancestor CTEs, exposed as
// `#[macro_export]` `macro_rules!` (`descendants_cte_*!`, `ancestors_cte_*!`)
// that land at the crate root.
pub mod block_descendants;
// `peer_refs` — peer-ref read/write helpers + pending-pairing marker.
pub mod peer_refs;
// `tag_inheritance_macros` — the `#[macro_export]` `tag_inh_*!` CTE macros that
// emit `tag_inheritance`'s sqlx queries. MUST precede `tag_inheritance`.
pub mod tag_inheritance_macros;
// `tag_inheritance` — incremental maintenance of the `block_tag_inherited`
// cache. Built entirely on the `tag_inh_*!` macro family above.
pub mod tag_inheritance;

// `pagination` — cursor-based keyset pagination (the paginated query
// functions + cursor codec). Leaf read module.
pub mod pagination;
// `tag_query` — tag search / prefix-resolve read queries. Builds on the
// sibling `tag_inheritance` + `pagination` modules.
pub mod tag_query;

// `recurrence_math` — pure recurrence date-math (interval shift + per-block
// occurrence projection). No DB, no async, chrono only. Sits below `cache`,
// whose `projected_agenda` module projects recurrence dates through it.
pub mod recurrence_math;
// `cache` — the read/rebuild cache (tags, pages, agenda, projected agenda,
// block/page links, block-tag refs). Carries `sqlx::query!` macros.
pub mod cache;

// `derivations` — the version of each rule a cache stores the output of, and
// the record a vault-wide rebuild leaves of it.
pub mod derivations;

// The search/query cluster — `fts`, `filters`, `backlink`, `query` — plus the
// shared `search_types` DTOs they consume. The four modules depend on each
// other (`fts ⇄ filters`, `backlink ⇄ filters/fts`, `query → filters/fts`).
//
// `search_types` — shared search row / filter DTOs (specta-exported wire
// shapes). A pure leaf consumed by `fts` / `filters`.
pub mod search_types;
// `filters` — structural filter primitives + boolean `FilterExpr` assembly.
pub mod filters;
// `fts` — FTS5 full-text search backend (strip / index / search / toggles /
// partitioned scan). Carries the bulk of the cluster's `sqlx::query!` sites.
pub mod fts;
// `backlink` — backlink read/query (filters, grouping, projection, sort). Has
// an insta snapshot suite (`backlink/snapshots/`).
pub mod backlink;
// `query` — composable advanced-query engine (FilterExpr boolean tree +
// grouping / aggregation), built on `filters` + `fts`.
pub mod query;

// `soft_delete` — `is_deleted` + `soft_delete_block`. Pure: pool + AppError +
// sqlx only (plus the sibling `db::next_delete_ms` clock). The
// materializer-coupled orchestration (cascade / restore / synthesize) lives in
// the app crate.
pub mod soft_delete;

// Cross-space reference validation: blocks/spaces SQL over `cache` (regex REs),
// `db` (`MAX_SQL_PARAMS`), `space` (`resolve_block_space`), and `op`
// (`SPACE_PROPERTY_KEY`); no engine/loro/Tauri deps.
pub mod cross_space_validation;

// `test_support` — recovery-free test scaffolding (temp-file WAL `test_pool`
// + `insert_block` + space helpers). Compiled for the store's own test build
// and, via the `test-util` feature, for downstream crates' test builds.
#[cfg(any(test, feature = "test-util"))]
pub mod test_support;
