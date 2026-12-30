//! The advanced-query engine: a composable boolean-tree query over
//! all structural filter dimensions, compiled via the shared
//! [`crate::filters`] vocabulary and returned as a cursor-paginated page of
//! blocks.
//!
//! This is the **first end-to-end** advanced query: it takes a
//! [`FilterExpr`] boolean tree (AND / OR / NOT across every shared +
//! metadata leaf), compiles it through [`projection::QueryProjection`]
//! (which delegates each leaf but `last-edited` to
//! [`crate::filters::PagesProjection`] so the SQL is byte-shape-identical to
//! the Pages surface), and runs a keyset-
//! paginated `SELECT … FROM blocks b`.
//!
//! ## Scope (structural + full-text)
//!
//! The first engine was structural-only; later fast-follows added **full-text
//! composition**, **grouping**, and now **aggregation** — global
//! `count` / `sum` / `avg` / `min` / `max` over the full match set and, when
//! `group_by` is set, per-group. The wire shapes reserve forward-compat slots
//! so further extensions stay non-breaking:
//!
//! * [`QueryResultRow::score`] — the ranking channel. `Some(bm25)` when the
//!   request carried a `fulltext` term; `None` for purely structural
//!   queries. A future vector pass may also fill it.
//! * [`SortSource`] — a tagged enum with `Column`, `Property` and `Relevance`
//!   variants.
//!   `Aggregate` / `VectorScore` are reserved for the aggregate / vector
//!   PRs and are intentionally NOT added yet (there is no aggregate or
//!   vector channel to sort on).
//! * [`AdvancedQueryRequest`] carries `fulltext`, `group_by`, AND now
//!   `aggregates`. When `group_by` is `Some`, the response's `groups` field
//!   carries per-bucket counts + a bounded member preview and `rows` is
//!   empty; when `None`, the engine is byte-for-byte the flat structural+FTS engine
//!   (`groups` empty). Requested `aggregates` are computed GLOBALLY (over the
//!   full match set, on the first page only) into
//!   [`AdvancedQueryResponse::aggregates`] and — when grouping — PER-GROUP into
//!   each [`QueryGroup::aggregates`].
//!
//! ## Grouping (this fast-follow)
//!
//! A [`GroupSpec`] picks a dimension ([`GroupKey`]) to bucket the matched
//! rows by — tag, page, state, block-type, priority, a typed property, or a
//! date bucket — and may name a second one to split each bucket by. The engine runs a `GROUP BY <key-expr>` over the SAME
//! predicate as the flat path (structural + optional FTS `MATCH`), returns
//! the buckets ordered by the spec's sort (largest first without one, ties by
//! key) with group-level
//! keyset pagination, and attaches a bounded per-group member PREVIEW (the
//! first N members in the default sort, via a `ROW_NUMBER()` window) so a
//! huge bucket cannot blow the payload. The full member list of one bucket
//! is the flat query with that bucket in [`AdvancedQueryRequest::in_groups`].
//!
//! **Tag multiplicity (documented):** grouping by [`GroupKey::Tag`] joins
//! `block_tags`, so a block with K tags appears in K tag groups and is
//! counted once per group. Every other key is single-valued (one bucket per
//! block).

pub mod engine;
pub mod projection;

#[cfg(test)]
mod random_tests;
#[cfg(test)]
mod scale_tests;
#[cfg(test)]
mod sort_tests;
#[cfg(test)]
mod tests;

use serde::{Deserialize, Serialize};

use crate::filters::FilterExpr;
use crate::pagination::ActiveBlockRow;

pub use engine::compile_and_run;
pub use projection::{QUERY_ALLOWED_KEYS, QueryProjection};

/// A composable advanced query: a boolean [`FilterExpr`] tree over the
/// structural filter dimensions, scoped to one space, with an optional
/// multi-key sort and keyset cursor.
///
/// The `filter` defaults to `And { children: [] }` — the TRUE expression
/// (`1=1`), i.e. "every block in the space". Template pages and their blocks,
/// and the journal template's tasks, are left out unless `filter` names the
/// `template` or `journal-template` property, and saved views (#6544) always
/// are. `sort`
/// defaults to empty (the engine applies its default keyset on `b.id DESC`).
/// `limit` defaults to the engine's [`engine::DEFAULT_LIMIT`].
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AdvancedQueryRequest {
    /// The space the query is scoped to. Always applied as
    /// `b.space_id = ?` regardless of any `Space` leaf in `filter`.
    pub space_id: String,
    /// The boolean filter tree. Defaults to the TRUE expression
    /// (`And { children: [] }`) so an omitted filter returns every block in
    /// the space.
    #[serde(default = "default_filter")]
    pub filter: FilterExpr,
    /// Ordered sort keys. Each key terminates in the `b.id` tiebreaker so
    /// the keyset is always stable. Empty → the engine's default keyset.
    #[serde(default)]
    pub sort: Vec<SortKey>,
    /// Opaque keyset cursor from a prior page's `next_cursor`. `None` =
    /// first page.
    #[serde(default)]
    pub cursor: Option<String>,
    /// Page size. `None` → [`engine::DEFAULT_LIMIT`]; bounded by
    /// [`engine::MAX_LIMIT`].
    #[serde(default)]
    pub limit: Option<i64>,
    /// Optional full-text term. When `Some(q)`, the query composes an FTS5
    /// `MATCH` over `fts_blocks` (sanitised via the shared FTS sanitiser)
    /// INTERSECTED with the structural `filter`, exposes the per-row `bm25`
    /// relevance via [`QueryResultRow::score`], and defaults the sort to
    /// [`SortSource::Relevance`] (best-first) when no explicit `sort` is
    /// given. A term under three characters is a substring of the block's
    /// indexed text, as in search; a text of only such terms has no `MATCH`,
    /// so no score, and a `Relevance` sort key orders nothing. When `None`,
    /// the query is purely structural (full backward compat with the structural-only
    /// engine) and [`SortSource::Relevance`] is rejected.
    #[serde(default)]
    pub fulltext: Option<String>,
    /// Optional grouping. When `Some`, the engine runs the GROUPED path:
    /// it buckets the matched rows by the [`GroupSpec`]'s dimension and
    /// returns [`AdvancedQueryResponse::groups`] (per-bucket count + a
    /// bounded member preview) with group-level keyset pagination, leaving
    /// [`AdvancedQueryResponse::rows`] empty. When `None` (the default), the
    /// engine runs the FLAT path exactly as before (full backward compat).
    #[serde(default)]
    pub group_by: Option<GroupSpec>,
    /// Optional aggregates (`count` / `sum` / `avg` / `min` / `max`). Computed
    /// GLOBALLY over the full match set into [`AdvancedQueryResponse::aggregates`]
    /// and, when `group_by` is set, PER-GROUP into each [`QueryGroup::aggregates`]
    /// (same order as this list). Non-numeric property/column values are SKIPPED
    /// by the numeric-skip guard (see [`engine`]), so e.g. `avg` divides by the
    /// numeric count, not the row count. Empty (the default) → no aggregates and
    /// the response's `aggregates` slots stay empty (full backward compat).
    #[serde(default)]
    pub aggregates: Vec<AggregateSpec>,
    /// Only the rows in each of these groups: all of one group's rows, for a
    /// group whose preview has the first of them, a nested one's by the pair on
    /// each level.
    #[serde(default)]
    pub in_groups: Vec<InGroup>,
    /// Whether a [`DateBucketUnit::Week`] runs Sunday to Saturday, as the
    /// user's week does, rather than Monday to Sunday.
    #[serde(default)]
    pub week_starts_sunday: bool,
}

/// One group, by what it is grouped by and its [`QueryGroup::key`].
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct InGroup {
    pub by: GroupKey,
    pub key: String,
}

/// The default `filter` — `And { children: [] }` is the TRUE expression
/// (`compile_expr` yields `1=1` for an empty AND).
fn default_filter() -> FilterExpr {
    FilterExpr::And {
        children: Vec::new(),
    }
}

/// A grouping directive: bucket the matched rows by one dimension, or by a
/// second one inside each bucket of the first.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct GroupSpec {
    /// The dimension to bucket by.
    pub key: GroupKey,
    /// The dimension each bucket is split by, into [`QueryGroup::groups`].
    #[serde(default)]
    pub inner: Option<GroupKey>,
    /// The order of the buckets, on both levels. `None` → the largest first.
    #[serde(default)]
    pub sort: Option<GroupSort>,
}

/// The number groups are ordered by. Ties go to the larger group, then to the
/// key; a group with no value comes last in either direction.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct GroupSort {
    /// Which of the request's `aggregates`, by index. `None` → the row count.
    #[serde(default)]
    pub aggregate: Option<u32>,
    /// Highest first when `true` (default lowest first).
    #[serde(default)]
    pub desc: bool,
}

/// The dimension an advanced query groups by. Internally-tagged on `"type"`.
///
/// Every variant resolves to a fixed SQL group-key expression built from
/// STATIC column literals; the only user-controlled inputs are bound as `?`
/// parameters ([`GroupKey::Property`]'s `key`, [`GroupKey::DateBucket`]'s
/// `source`/`unit` — and `unit` maps to a literal date function, never
/// interpolated). No user string is ever spliced in as an identifier, so
/// grouping cannot inject SQL.
///
/// **Multiplicity:** [`GroupKey::Tag`] is the only MULTI-valued key — a
/// block with K tags lands in K groups. All others are single-valued.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(tag = "type")]
pub enum GroupKey {
    /// Group by tag (`block_tags.tag_id`). Joins `block_tags`, so a block
    /// appears once per tag it carries (documented multiplicity).
    Tag,
    /// Group by owning page (`b.page_id`). Blocks with no page bucket under
    /// the rendered key `"none"`.
    Page,
    /// Group by todo state (`b.todo_state`); NULL state → the `"none"`
    /// bucket.
    State,
    /// Group by block type (`b.block_type`), always non-NULL.
    BlockType,
    /// Group by priority (`b.priority`); NULL → the `"none"` bucket.
    Priority,
    /// Group by a typed property's `value_text` (correlated lookup on
    /// `block_properties` keyed by `key`); blocks lacking the property →
    /// the `"none"` bucket. `key` is BOUND as a `?` parameter.
    Property {
        /// The property key to read `value_text` for.
        key: String,
    },
    /// Group by a calendar bucket over a date column. `source` selects the
    /// column / op-log timestamp; `unit` selects the granularity.
    /// Blocks with no date in the source → the `"none"` bucket.
    DateBucket {
        /// Which date the bucket is computed over.
        source: DateField,
        /// The calendar granularity (day / week / month).
        unit: DateBucketUnit,
    },
}

/// The date column / timestamp a [`GroupKey::DateBucket`] buckets over.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum DateField {
    /// `b.due_date` (TEXT ISO `YYYY-MM-DD`).
    Due,
    /// `b.scheduled_date` (TEXT ISO `YYYY-MM-DD`).
    Scheduled,
    /// Creation time: the epoch-ms embedded in the block's ULID id, as the
    /// `Created` sort uses, on the device's calendar.
    Created,
    /// Last-edited time: the LATEST `op_log.created_at` (epoch-ms) for the
    /// block, else its creation time once compaction pruned its ops, on the
    /// device's calendar.
    LastEdited,
}

/// The calendar granularity of a [`GroupKey::DateBucket`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum DateBucketUnit {
    /// One bucket per calendar day, rendered `YYYY-MM-DD`.
    Day,
    /// One bucket per week, rendered as its first day, `YYYY-MM-DD`.
    Week,
    /// One bucket per calendar month, rendered `YYYY-MM`.
    Month,
}

// ───────────────────────────────────────────────────────────────────────────
// Aggregation
// ───────────────────────────────────────────────────────────────────────────

/// One requested aggregate: an operator over an optional target.
///
/// `Count` with no `target` is `COUNT(*)` (every matched row); `Count` WITH a
/// target counts the rows whose target value is numeric (non-NULL after the
/// numeric-skip coercion). `Sum` / `Avg` / `Min` / `Max` REQUIRE a numeric
/// target — without one the aggregate yields `None` (there is nothing to fold).
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AggregateSpec {
    /// The aggregate operator.
    pub op: AggOp,
    /// What to aggregate over. `None` is only meaningful for [`AggOp::Count`]
    /// (→ `COUNT(*)`); the fold operators with no target yield `None`.
    #[serde(default)]
    pub target: Option<AggregateTarget>,
}

/// The closed set of aggregate operators.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum AggOp {
    /// Row count (`COUNT(*)` with no target, else `COUNT(<numeric expr>)`).
    /// Result lands in [`AggregateResult::count`] (an `i64`).
    Count,
    /// Numeric sum. Result lands in [`AggregateResult::value`] (an `f64`).
    Sum,
    /// Numeric average over the NUMERIC rows (the non-numeric rows are skipped,
    /// so the denominator is the numeric count, not the row count).
    Avg,
    /// Numeric minimum.
    Min,
    /// Numeric maximum.
    Max,
}

/// What an [`AggregateSpec`] aggregates over. Internally-tagged on `"type"`.
///
/// `Column` is a closed set of numeric-ish block columns (never a
/// user-supplied identifier). `Property` aggregates the per-block NUMERIC
/// value of a typed property; its `key` is BOUND as a `?` parameter, never
/// interpolated. So aggregation cannot inject SQL.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(tag = "type")]
pub enum AggregateTarget {
    /// Aggregate a fixed numeric-ish block column (closed [`AggregateColumn`]).
    Column {
        /// Which column to aggregate.
        name: AggregateColumn,
    },
    /// Aggregate the numeric value of a typed property (`block_properties`),
    /// keyed by `key`. Non-numeric values are SKIPPED by the numeric guard.
    Property {
        // `agg_target_expr` folds `COALESCE(value_num,
        // <numeric-coerced value_text>)` read off the single `(block_id, key)`
        // row, `value_text` only for an undeclared or text-like key.
        //
        // Deliberately a `//` comment and not part of the `///` below:
        // tauri-specta copies doc comments verbatim into
        // `src/lib/bindings.ts`, so every `///` edit here is a generated-file
        // edit too.
        /// The property key whose stored value is folded (numeric-coerced).
        key: String,
    },
}

/// The closed set of block columns an aggregate may fold. Closed (rather than a
/// free `String`) so an aggregate column can NEVER be a user-controlled string
/// spliced into SQL.
///
/// Both columns are numeric-coerced through the same numeric-skip guard as a
/// property: `priority` is a TEXT column (it stores `select` values like
/// `"1"`/`"2"`/`"3"` — or non-numeric labels, which are skipped), and
/// `position` is INTEGER.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum AggregateColumn {
    /// `b.priority` (TEXT; numeric-coerced, non-numeric labels skipped).
    Priority,
    /// `b.position` (INTEGER).
    Position,
}

/// One aggregate's computed result, in request order.
///
/// [`AggOp::Count`] fills `count` (the integer row/numeric count); the fold
/// operators ([`AggOp::Sum`] / `Avg` / `Min` / `Max`) fill `value` (the `f64`
/// result), which is `None` when the set is empty or every contributing value
/// was non-numeric (so SQLite's aggregate saw only NULLs).
#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AggregateResult {
    /// The operator this result is for (echoes the request, same order).
    pub op: AggOp,
    /// The `f64` result of a fold operator (`Sum` / `Avg` / `Min` / `Max`);
    /// `None` for `Count` and for a fold over an empty / all-non-numeric set.
    pub value: Option<f64>,
    /// The integer result of [`AggOp::Count`]; `None` for the fold operators.
    #[serde(default)]
    pub count: Option<i64>,
}

/// One sort key: a source plus a direction. Keys are applied
/// left-to-right; the engine always appends `b.id` as the final
/// tiebreaker so the resulting keyset is total.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct SortKey {
    /// What to sort by.
    pub source: SortSource,
    /// Descending when `true` (default ascending).
    #[serde(default)]
    pub desc: bool,
}

/// The thing a [`SortKey`] orders by.
///
/// Internally-tagged on `"type"`. `Column` sorts on a fixed block column,
/// `Property` on any property's value.
/// `Relevance` sorts on the full-text `bm25` rank and is ONLY valid when the
/// request carries a `fulltext` term — the engine rejects it otherwise
/// (there is no rank channel to sort on). `Aggregate` (group-by aggregate)
/// and `VectorScore` (vector similarity) remain RESERVED for later
/// fast-follows.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(tag = "type")]
pub enum SortSource {
    /// Sort by a fixed, closed-set block column. The column name is NEVER a
    /// user-supplied string — it is a [`SortColumn`] enum the engine maps to
    /// a literal SQL column, so SQL injection through a sort key is
    /// impossible by construction.
    Column { name: SortColumn },
    /// Sort by a property's value, in the order of its type: numbers by size,
    /// dates by time, a select in its options' order, a checkbox unchecked
    /// first, a page by its title, text without regard to case or accents, a
    /// list by its first item. Where a key holds both, numbers come before
    /// text. A block without the property is last in both directions.
    Property { key: String },
    /// Sort by full-text relevance (`fts.rank`, a `bm25` score — lower is
    /// better). Only valid when the request carries a `fulltext` term;
    /// otherwise the engine rejects it with a validation error.
    Relevance,
}

/// The closed set of columns an advanced query may sort on. Closed (rather
/// than a free `String`) so a sort column can NEVER be a user-controlled
/// string spliced into SQL.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum SortColumn {
    /// Creation order. The block `id` is a ULID, whose lexical order is
    /// creation order, so `Created` maps to `b.id`.
    Created,
    /// Last-edited time: `MAX(op_log.created_at)` over the block, else its
    /// ULID creation time (matching `SearchProjection::compile_last_edited`).
    LastEdited,
    /// Sibling position (`b.position`). NULL positions sort last.
    Position,
    /// `b.priority`. NULL priorities sort last.
    Priority,
    /// Title of the page the block is on, in the Pages view's Alphabetical
    /// order (`pages_cache.title_sort_key`). Blocks on no page sort last.
    Title,
    /// The block's text, which is a page's own title, without regard to case or
    /// accents. A block with none sorts last.
    Content,
    /// `b.due_date`. Blocks without one sort last.
    DueDate,
    /// `b.scheduled_date`. Blocks without one sort last.
    ScheduledDate,
    /// `b.todo_state` in the order of the built-in states, then any other as
    /// text. Blocks that are no task sort last.
    TaskState,
}

/// One row of an advanced-query page: a block plus its forward-compat
/// ranking score.
///
/// `block` is flattened so the wire shape is `{ ...ActiveBlockRow, score }`
/// — a stable superset of [`ActiveBlockRow`].
#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct QueryResultRow {
    /// The matched block.
    #[serde(flatten)]
    pub block: ActiveBlockRow,
    /// The ranking channel. `Some(bm25)` when the request carried a
    /// `fulltext` term (lower is a better match); `None` for purely
    /// structural queries. A future vector pass may also fill it.
    #[serde(default)]
    pub score: Option<f64>,
}

/// One group bucket of a grouped advanced query.
///
/// `key` is the RENDERED group key — a tag id, page id, todo state /
/// priority string, block type, date-bucket label (`YYYY-MM-DD`, a week's
/// being its Monday, or `YYYY-MM`), or the literal `"none"` for the NULL/absent
/// bucket. `count` is the FULL bucket size (every matched row in the group,
/// not just the previewed members). `members` is a BOUNDED preview — the
/// first N members in the engine's default sort — so a huge bucket cannot
/// blow the payload; the full member list of one bucket is a follow-up
/// "expand group" flat query scoped to that key.
#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct QueryGroup {
    /// The rendered group key (or `"none"` for the NULL/absent bucket).
    pub key: String,
    /// The full size of this bucket (independent of the member preview cap).
    pub count: i64,
    /// A bounded preview of this bucket's member rows (at most
    /// [`engine::GROUP_MEMBER_PREVIEW`]).
    pub members: Vec<QueryResultRow>,
    /// Per-group aggregate results, in the SAME order as the request's
    /// `aggregates`. Computed over THIS bucket's rows (the numeric-skip guard
    /// applies). Empty when no aggregates were requested.
    #[serde(default)]
    pub aggregates: Vec<AggregateResult>,
    /// With [`GroupSpec::inner`], the first [`engine::SUBGROUP_PREVIEW`] groups
    /// inside this one, each with its own members; `members` is then empty.
    #[serde(default)]
    pub groups: Vec<QueryGroup>,
    /// With [`GroupSpec::inner`], how many groups are inside this one.
    #[serde(default)]
    pub group_count: Option<i64>,
}

/// The paginated result of an advanced query.
///
/// In FLAT mode (`group_by` absent) `rows` carries the page and `groups` is
/// empty. In GROUPED mode (`group_by` present) `groups` carries the bucket
/// page and `rows` is empty. `next_cursor` / `has_more` / `total_count`
/// describe whichever axis is paged (rows in flat mode, groups in grouped
/// mode — `total_count` is the total GROUP count in grouped mode).
#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AdvancedQueryResponse {
    /// The page of matched rows (FLAT mode). Empty in grouped mode.
    pub rows: Vec<QueryResultRow>,
    /// The page of group buckets (GROUPED mode). Empty in flat mode.
    #[serde(default)]
    pub groups: Vec<QueryGroup>,
    /// Opaque cursor for the next page, or `None` at the end. In grouped
    /// mode this is the GROUP-level keyset cursor.
    pub next_cursor: Option<String>,
    /// `true` when a further page exists.
    pub has_more: bool,
    /// Total matching rows ignoring the cursor/limit, computed on the FIRST
    /// page only; `None` on cursor pages. In grouped mode this is the total
    /// number of GROUPS over the same predicate.
    pub total_count: Option<i64>,
    /// GLOBAL aggregate results (over the full match set, ignoring the
    /// cursor/limit), in the SAME order as the request's `aggregates`. Like
    /// `total_count`, computed on the FIRST page only (aggregates over the full
    /// set are invariant across cursor pages) and empty on cursor pages. Also
    /// empty when no aggregates were requested.
    #[serde(default)]
    pub aggregates: Vec<AggregateResult>,
}
