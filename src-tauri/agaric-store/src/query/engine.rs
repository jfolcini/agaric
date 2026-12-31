//! The advanced-query engine: compile a [`FilterExpr`] tree into a
//! keyset-paginated `SELECT … FROM blocks b` and run it.
//!
//! ## Pipeline
//!
//! 1. **Depth gate** — [`FilterExpr::validate_depth`] rejects pathological
//!    nesting BEFORE the unbounded `compile_expr` recursion.
//! 2. **Allow-list gate** — every leaf key in the tree must be in
//!    [`QUERY_ALLOWED_KEYS`]; an unsupported key (e.g. `orphan`) is rejected
//!    with [`AppError::Validation`] before compilation.
//! 3. **Compile** — [`QueryProjection::compile_expr`](crate::filters::CompileExpr::compile_expr) folds the tree into one
//!    [`WhereClause`](crate::filters::WhereClause); an `unsupported()` result is rejected (defence in
//!    depth — the gate already caught it).
//! 4. **Assemble** — `FROM blocks b WHERE b.space_id = ? AND
//!    b.deleted_at IS NULL AND <not under a template page> AND <not a saved
//!    view> AND (<compiled>)`
//!    (the template guard is dropped when the filter asks for the `template` or
//!    `journal-template` property, see `names_template_property`), with the
//!    anonymous `?`
//!    placeholders renumbered to explicit `?N` so the space bind + filter
//!    binds + keyset binds never collide (mirrors
//!    `commands::pages::compile_pages_filters`). When the request carries a
//!    `fulltext` term the FROM becomes `fts_blocks fts JOIN blocks b ON
//!    b.id = fts.block_id` and `fts_blocks MATCH ?1` (the sanitised query)
//!    is AND-composed in front of the structural predicate — the MATCH ∩
//!    the structural WHERE. The MATCH takes the `?1` slot and the space +
//!    filter binds shift one slot right. A term under the trigram floor is
//!    the search box's substring test, AND-ed after the filter; a text of
//!    only such terms has no MATCH and keeps the plain FROM.
//! 5. **Sort + keyset** — the default keyset is `b.id DESC` (or, with a
//!    `fulltext` term, `fts.rank ASC` relevance-first) terminating in
//!    `b.id`; each requested [`SortKey`] maps to a literal column, a joined property
//!    value or the `bm25` rank and always terminates in `b.id`. The cursor encodes the
//!    full sort tuple of the last row.
//! 6. **Count** — the FIRST page (no cursor) computes `total_count` via a
//!    `COUNT(*)` over the same predicate + binds; cursor pages skip it.

use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use std::collections::HashMap;
use std::sync::LazyLock;

use crate::db::reserved_key_blocks_column;
use crate::filters::primitive::{
    Bind, FilterPrimitive, PropertyPredicate, last_edited_ms_sql, ulid_created_ms_sql,
};
use crate::filters::{CompileExpr, FilterExpr, SqlFragment};
use crate::fts::glob_filter::prepare_globs;
use crate::fts::{ParsedQuery, parse_query, shown_text_contains};
use crate::pagination::ActiveBlockRow;
use agaric_core::error::AppError;

use super::projection::{QUERY_ALLOWED_KEYS, QueryProjection};
use super::{
    AdvancedQueryRequest, AdvancedQueryResponse, AggOp, AggregateColumn, AggregateResult,
    AggregateSpec, AggregateTarget, DateBucketUnit, DateField, GroupKey, GroupSpec, InGroup,
    QueryGroup, QueryResultRow, SortColumn, SortKey, SortSource,
};

/// Default page size when the request leaves `limit` unset.
pub const DEFAULT_LIMIT: i64 = 50;

/// Maximum page size a request may ask for.
pub const MAX_LIMIT: i64 = 200;

/// Per-group member-preview cap in the GROUPED path. Each bucket on the page
/// carries at most this many member rows (the first N in the default sort,
/// selected via a `ROW_NUMBER()` window) so a single huge bucket cannot blow
/// the response payload. The full member list of one bucket is a follow-up
/// "expand group" flat query scoped to that bucket's key.
pub const GROUP_MEMBER_PREVIEW: i64 = 10;

/// How many of a group's own groups a page carries, when groups nest.
pub const SUBGROUP_PREVIEW: i64 = 10;

/// Cursor schema version. Bump when the encoded cursor's field layout or
/// keyset semantics change so stale cursors are rejected on decode.
const CURSOR_VERSION: u8 = 1;

/// [`CURSOR_VERSION`] for the cursor over groups.
const GROUP_CURSOR_VERSION: u8 = 2;

// ───────────────────────────────────────────────────────────────────────────
// Sort exprs
// ───────────────────────────────────────────────────────────────────────────

/// The `LastEdited` sort key: a correlated seek on `op_log(block_id,
/// created_at)` per candidate, never a pre-aggregated join, which would
/// materialise the whole op_log however selective the WHERE is. `0` covers a
/// non-ULID id with no op.
static LAST_EDITED_EXPR: LazyLock<String> =
    LazyLock::new(|| format!("COALESCE({}, 0)", last_edited_ms_sql("b.id")));

/// A resolved sort term: the SQL expression to ORDER BY and its direction.
struct SortTerm {
    /// The SQL expression, its only user input a bound `?N`.
    expr: String,
    /// `true` for DESC.
    desc: bool,
    /// The `bm25` relevance, whose cursor value is compared within a band.
    is_rank: bool,
}

/// The ORDER BY terms with the joins and binds they read through.
struct ResolvedSort {
    terms: Vec<SortTerm>,
    /// `LEFT JOIN`s for the FROM clause, each at most one row per block, with a
    /// leading space.
    joins: String,
    /// The binds of `joins` and the term expressions, numbered from the
    /// `next_pos` the sort was resolved at.
    binds: Vec<Bind>,
}

/// How a property's values are ordered: its declared type and options, or
/// neither for a key the space does not define.
#[derive(Default)]
struct SortDefinition {
    value_type: Option<String>,
    /// A `select`'s options, as the JSON array the definition stores; no other type has any.
    options: Option<String>,
}

/// One component of an encoded keyset cursor.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "t", content = "v")]
enum CursorValue {
    Text(String),
    Int(i64),
    /// A REAL — the full-text `bm25` rank. Compared with an epsilon band
    /// (see [`strict_clause`] / [`eq_clause`]) so float-precision drift
    /// between the serialised cursor rank and SQLite's recomputation does
    /// not skip or duplicate a row at the page boundary.
    Real(f64),
    /// A REAL sort value as its bits, so it reads back exactly: `serde_json`
    /// parses a decimal a unit off at times, which would end a page inside a
    /// run of ties.
    Num(u64),
    Null,
}

/// Epsilon band for the full-text `bm25` rank keyset comparison, as a fraction
/// of the cursor's rank. Mirrors the band in `fts::search::fts_fetch_rows`:
/// two ranks within it are treated as equal and fall through to the `b.id`
/// tiebreak, so float-precision drift between the serialised cursor rank and
/// SQLite's recomputation cannot re-emit or skip the boundary row.
const RANK_EPSILON: f64 = 1e-9;

/// The decoded keyset cursor: the sort-tuple values of the last row of the
/// previous page, in ORDER BY order. `id` is always the final element (the
/// tiebreaker), but it is included in `values` like any other term.
#[derive(Debug, Clone, Serialize, Deserialize)]
struct QueryCursor {
    version: u8,
    /// One value per [`SortTerm`], in the same order as the resolved ORDER
    /// BY. Used to rebuild the keyset predicate.
    values: Vec<CursorValue>,
}

impl QueryCursor {
    fn encode(&self) -> Result<String, AppError> {
        let json = serde_json::to_string(self)?;
        Ok(URL_SAFE_NO_PAD.encode(json.as_bytes()))
    }

    fn decode(s: &str) -> Result<Self, AppError> {
        let bytes = URL_SAFE_NO_PAD
            .decode(s)
            .map_err(|e| AppError::validation(format!("invalid cursor: {e}")))?;
        let json = String::from_utf8(bytes)
            .map_err(|e| AppError::validation(format!("invalid cursor UTF-8: {e}")))?;
        let cursor: QueryCursor = serde_json::from_str(&json)
            .map_err(|e| AppError::validation(format!("invalid cursor JSON: {e}")))?;
        if cursor.version != CURSOR_VERSION {
            return Err(AppError::validation(format!(
                "cursor: unsupported version {} (expected {CURSOR_VERSION})",
                cursor.version
            )));
        }
        Ok(cursor)
    }
}

/// The definitions of the property keys `sort` names, the built-in ones first.
/// A key kept in a block column sorts by that column and needs none.
async fn read_sort_definitions(
    pool: &SqlitePool,
    space_id: &str,
    sort: &[SortKey],
) -> Result<HashMap<String, SortDefinition>, AppError> {
    let mut defs = HashMap::new();
    for key in sort {
        let SortSource::Property { key } = &key.source else {
            continue;
        };
        if property_column(key).is_some() {
            continue;
        }
        let def = match crate::op::builtin_property_def(key) {
            Some(def) => SortDefinition {
                value_type: Some(def.value_type.to_string()),
                options: def.options_json(),
            },
            None => sqlx::query_as!(
                SortDefinition,
                r#"SELECT value_type AS "value_type: Option<String>", options
                   FROM property_definitions WHERE space_id = ? AND key = ?"#,
                space_id,
                key
            )
            .fetch_optional(pool)
            .await?
            .unwrap_or_default(),
        };
        defs.insert(key.clone(), def);
    }
    Ok(defs)
}

/// The place of `value` in the options array bound at `?{pos}`, and any other
/// value as it is: a number sorts before text, so the options come first.
fn option_rank(value: &str, pos: usize) -> String {
    format!("COALESCE((SELECT o.key FROM json_each(?{pos}) o WHERE o.value = {value}), {value})")
}

/// Text in [`TEXT_ORDER`](crate::db::TEXT_ORDER); a value that is not text is
/// compared as before.
fn in_text_order(value: &str) -> String {
    format!("{value} COLLATE {}", crate::db::TEXT_ORDER)
}

/// The sort expression of property `key`, its joins appended to `sort`.
///
/// One row of `block_properties` holds one value column, so the COALESCE is
/// whichever is set; a page is its title, a list its first item. The storage
/// class orders values of different kinds: numbers (a checkbox is 0 or 1)
/// before text.
fn property_sort_expr(
    key: &str,
    def: &SortDefinition,
    sort: &mut ResolvedSort,
    first: usize,
) -> String {
    let bind = |binds: &mut Vec<Bind>, value: &str| {
        binds.push(Bind::Text(value.to_string()));
        first + binds.len() - 1
    };
    // Named by the bind's place, which no other property of this sort shares.
    let n = bind(&mut sort.binds, key);
    let item = format!("json_extract(sp{n}.value_list, '$[0]')");
    let page = if def.value_type.as_deref() == Some("ref") {
        format!("COALESCE(sp{n}.value_ref, {item})")
    } else {
        format!("sp{n}.value_ref")
    };
    sort.joins.push_str(&format!(
        " LEFT JOIN block_properties sp{n} ON sp{n}.block_id = b.id AND sp{n}.key = ?{n} \
          LEFT JOIN blocks sr{n} ON sr{n}.id = {page}"
    ));
    let value = format!(
        "COALESCE(sp{n}.value_num, sp{n}.value_bool, sp{n}.value_date, \
         NULLIF(sp{n}.value_text, ''), \
         IIF(sr{n}.id IS NULL, {item}, NULLIF(sr{n}.content, '')))"
    );
    let ranked = match &def.options {
        Some(options) => option_rank(&value, bind(&mut sort.binds, options)),
        None => value,
    };
    in_text_order(&ranked)
}

/// The sort expression of a block column. A closed map to literals, so a sort
/// column is never a user string.
fn column_sort_expr(name: SortColumn, sort: &mut ResolvedSort, first: usize) -> String {
    match name {
        // ULID id == creation order.
        SortColumn::Created => "b.id".to_string(),
        SortColumn::LastEdited => LAST_EDITED_EXPR.clone(),
        SortColumn::Position => "b.position".to_string(),
        SortColumn::Priority => "b.priority".to_string(),
        SortColumn::Title => {
            // Named by the term's place: a sort may name the title twice.
            let n = sort.terms.len();
            sort.joins.push_str(&format!(
                " LEFT JOIN pages_cache pc{n} ON pc{n}.page_id = b.page_id"
            ));
            format!("pc{n}.title_sort_key")
        }
        SortColumn::Content => in_text_order("NULLIF(b.content, '')"),
        SortColumn::DueDate => "b.due_date".to_string(),
        SortColumn::ScheduledDate => "b.scheduled_date".to_string(),
        SortColumn::TaskState => {
            let options = crate::op::builtin_property_def("todo_state")
                .and_then(crate::op::BuiltinPropertyDef::options_json)
                .expect("todo_state is a built-in select");
            sort.binds.push(Bind::Text(options));
            option_rank("b.todo_state", first + sort.binds.len() - 1)
        }
    }
}

/// The column of a property a block keeps in one, and never in `block_properties`.
fn property_column(key: &str) -> Option<SortColumn> {
    match key {
        "todo_state" => Some(SortColumn::TaskState),
        "priority" => Some(SortColumn::Priority),
        "due_date" => Some(SortColumn::DueDate),
        "scheduled_date" => Some(SortColumn::ScheduledDate),
        _ => None,
    }
}

/// Resolve the request's [`SortKey`]s into ordered [`SortTerm`]s, ALWAYS
/// terminating in the `b.id` tiebreaker so the keyset is total. Binds are
/// numbered from `first`.
///
/// Defaults:
/// * `sort` empty + `has_fulltext` → relevance-first (`fts.rank ASC`,
///   lower=better), then `b.id`.
/// * `sort` empty + no full-text → the recency keyset (`b.id DESC`).
///
/// Rejects [`SortSource::Relevance`] when `has_fulltext` is `false` — there
/// is no rank column to sort on without a `MATCH`.
fn resolve_sort(
    sort: &[SortKey],
    has_fulltext: bool,
    defs: &HashMap<String, SortDefinition>,
    first: usize,
) -> Result<ResolvedSort, AppError> {
    let mut resolved = ResolvedSort {
        terms: Vec::with_capacity(sort.len() + 1),
        joins: String::new(),
        binds: Vec::new(),
    };
    let relevance = |desc| SortTerm {
        // bm25: lower is a better match, so ascending means best-first.
        expr: "fts.rank".to_string(),
        desc,
        is_rank: true,
    };
    for key in sort {
        let expr = match &key.source {
            SortSource::Column { name } => column_sort_expr(*name, &mut resolved, first),
            SortSource::Property { key } => {
                if let Some(name) = property_column(key) {
                    column_sort_expr(name, &mut resolved, first)
                } else {
                    let undeclared = SortDefinition::default();
                    let def = defs.get(key).unwrap_or(&undeclared);
                    property_sort_expr(key, def, &mut resolved, first)
                }
            }
            SortSource::Relevance if has_fulltext => {
                resolved.terms.push(relevance(key.desc));
                continue;
            }
            SortSource::Relevance => {
                return Err(AppError::validation(
                    "InvalidSort: `Relevance` requires a `fulltext` term to rank on".to_string(),
                ));
            }
        };
        resolved.terms.push(SortTerm {
            expr,
            desc: key.desc,
            is_rank: false,
        });
        if matches!(
            key.source,
            SortSource::Column {
                name: SortColumn::Title
            }
        ) {
            // Titles that differ only in case or accents share a key: each
            // page keeps its blocks together, whatever the next term is.
            resolved.terms.push(SortTerm {
                expr: "b.page_id".to_string(),
                desc: true,
                is_rank: false,
            });
        }
    }
    if resolved.terms.is_empty() && has_fulltext {
        resolved.terms.push(relevance(false));
    }
    if !resolved.terms.iter().any(|term| term.expr == "b.id") {
        // Final tiebreaker. DESC so the bare "no sort" case is newest-first
        // (ULID order).
        resolved.terms.push(SortTerm {
            expr: "b.id".to_string(),
            desc: true,
            is_rank: false,
        });
    }
    Ok(resolved)
}

// ───────────────────────────────────────────────────────────────────────────
// Row fetch
// ───────────────────────────────────────────────────────────────────────────

/// Fetched row: the [`ActiveBlockRow`], its relevance, and its value for each
/// sort term, which the cursor encodes.
struct EngineRow {
    block: ActiveBlockRow,
    /// `fts.rank` (`bm25`) on the full-text path; `NULL` (→ `None`) on the
    /// structural path: the per-row [`QueryResultRow::score`].
    rank: Option<f64>,
    sort_values: Vec<CursorValue>,
}

/// The column a sort term's value is selected under.
fn sort_alias(i: usize) -> String {
    format!("__s{i}")
}

impl EngineRow {
    fn read(row: &sqlx::sqlite::SqliteRow, terms: &[SortTerm]) -> Result<Self, AppError> {
        use sqlx::{FromRow as _, Row as _};
        let sort_values = terms
            .iter()
            .enumerate()
            .map(|(i, term)| cursor_value(row, sort_alias(i).as_str(), term.is_rank))
            .collect::<Result<_, _>>()?;
        Ok(Self {
            block: ActiveBlockRow::from_row(row)?,
            rank: row.try_get("__rank")?,
            sort_values,
        })
    }
}

/// `row`'s value under `alias` in the storage class it has, for one property's
/// values can be of several.
fn cursor_value(
    row: &sqlx::sqlite::SqliteRow,
    alias: &str,
    is_rank: bool,
) -> Result<CursorValue, sqlx::Error> {
    use sqlx::{Row as _, TypeInfo as _, ValueRef as _};
    let raw = row.try_get_raw(alias)?;
    if raw.is_null() {
        return Ok(CursorValue::Null);
    }
    let class = raw.type_info().name().to_string();
    Ok(match class.as_str() {
        "INTEGER" => CursorValue::Int(row.try_get(alias)?),
        "REAL" if is_rank => CursorValue::Real(row.try_get(alias)?),
        "REAL" => CursorValue::Num(row.try_get::<f64, _>(alias)?.to_bits()),
        _ => CursorValue::Text(row.try_get(alias)?),
    })
}

// ───────────────────────────────────────────────────────────────────────────
// Engine
// ───────────────────────────────────────────────────────────────────────────

/// Recursively gate every leaf in `expr`: the key against
/// [`QUERY_ALLOWED_KEYS`], and every date it carries. The first offender is
/// rejected with [`AppError::Validation`].
fn gate_leaves(expr: &FilterExpr) -> Result<(), AppError> {
    match expr {
        FilterExpr::Leaf { primitive } => {
            let key = primitive.allowed_key();
            if !QUERY_ALLOWED_KEYS.contains(key) {
                return Err(AppError::validation_coded(
                    agaric_core::error::ValidationCode::InvalidFilter,
                    format!("`{key}` is not a valid filter on the advanced-query surface"),
                ));
            }
            // A malformed `last-edited` bound would panic in the compiler;
            // reject it here like the Pages and Search surfaces do.
            // The compiler drops a malformed `created` bound, widening the
            // match, and compares due/scheduled dates lexically.
            primitive.validate_dates()?;
            // An unsupported key could slip in by a nested filter.
            primitive.matcher().map_or(Ok(()), gate_leaves)
        }
        FilterExpr::And { children } | FilterExpr::Or { children } => {
            for child in children {
                gate_leaves(child)?;
            }
            Ok(())
        }
        FilterExpr::Not { child } => gate_leaves(child),
    }
}

/// Bind a single [`Bind`] onto a `query_as` chain.
fn bind_as<'q, O>(
    q: sqlx::query::QueryAs<'q, sqlx::Sqlite, O, sqlx::sqlite::SqliteArguments>,
    bind: &Bind,
) -> sqlx::query::QueryAs<'q, sqlx::Sqlite, O, sqlx::sqlite::SqliteArguments> {
    match bind {
        Bind::Text(s) => q.bind(s.clone()),
        Bind::Int(i) => q.bind(*i),
        Bind::Real(r) => q.bind(*r),
    }
}

/// Bind a single [`Bind`] onto a `query_scalar` chain (the COUNT query).
fn bind_scalar<'q, O>(
    q: sqlx::query::QueryScalar<'q, sqlx::Sqlite, O, sqlx::sqlite::SqliteArguments>,
    bind: &Bind,
) -> sqlx::query::QueryScalar<'q, sqlx::Sqlite, O, sqlx::sqlite::SqliteArguments> {
    match bind {
        Bind::Text(s) => q.bind(s.clone()),
        Bind::Int(i) => q.bind(*i),
        Bind::Real(r) => q.bind(*r),
    }
}

// (helpers above bind owned values, so the `'q` lifetime on the arguments is
// satisfied without borrowing from `bind`.)

/// Build the keyset WHERE fragment for a cursor over the resolved sort
/// terms, expanding the lexicographic row comparison into OR-of-AND form
/// (the standard keyset technique). Each `?` is renumbered from `next_pos`
/// and its bind appended to `binds`.
///
/// For terms `t0, t1, … tn` with directions and cursor values `v0 … vn`, a
/// row is "after" the cursor iff:
///
/// ```text
///   (t0 ▷ v0)
///   OR (t0 = v0 AND t1 ▷ v1)
///   OR (t0 = v0 AND t1 = v1 AND t2 ▷ v2)
///   …
/// ```
///
/// where `▷` is `>` for ASC and `<` for DESC. NULLs sort LAST (`NULLS LAST`
/// emulation): the `=` comparison uses `IS` semantics so a NULL prior term
/// still threads to the next term, and the strict comparison treats NULL as
/// the greatest value.
fn keyset_predicate(
    terms: &[SortTerm],
    cursor: &QueryCursor,
    next_pos: &mut usize,
) -> (String, Vec<Bind>) {
    let mut binds: Vec<Bind> = Vec::new();
    let mut ors: Vec<String> = Vec::new();

    for i in 0..terms.len() {
        let mut and_clauses: Vec<String> = Vec::new();
        // Equality prefix for terms 0..i.
        for (j, term) in terms.iter().enumerate().take(i) {
            let val = &cursor.values[j];
            and_clauses.push(eq_clause(&term.expr, val, next_pos, &mut binds));
        }
        // Strict comparison on term i.
        let term = &terms[i];
        let val = &cursor.values[i];
        and_clauses.push(strict_clause(
            &term.expr, term.desc, val, next_pos, &mut binds,
        ));
        ors.push(format!("({})", and_clauses.join(" AND ")));
    }

    (format!("({})", ors.join(" OR ")), binds)
}

/// `expr IS NOT DISTINCT FROM ?` — NULL-safe equality so a NULL prior term
/// still matches (SQLite spells it `expr IS ?`).
///
/// For the full-text `bm25` rank ([`CursorValue::Real`]) the equality is an
/// epsilon band (`ABS(expr - ?) <= RANK_EPSILON * ABS(?)`) rather than exact `IS`, so
/// a boundary rank that drifts by float precision still threads to the
/// `b.id` tiebreak instead of being skipped (mirrors the `fts::search`
/// cursor's epsilon tiebreak).
fn eq_clause(expr: &str, val: &CursorValue, next_pos: &mut usize, binds: &mut Vec<Bind>) -> String {
    match val {
        CursorValue::Null => format!("{expr} IS NULL"),
        CursorValue::Real(r) => {
            let p = *next_pos;
            *next_pos += 1;
            binds.push(Bind::Real(*r));
            format!("ABS({expr} - ?{p}) <= {RANK_EPSILON:e} * ABS(?{p})")
        }
        v => {
            let p = push_bind(v, next_pos, binds);
            format!("{expr} IS ?{p}")
        }
    }
}

/// Strict keyset comparison on one term, consistent with `NULLS LAST`
/// ordering in BOTH directions (the ORDER BY emits `… NULLS LAST`):
///
/// * ASC, value non-NULL: `(expr > ? OR expr IS NULL)` — larger real values,
///   then the NULL tail, are all "after".
/// * DESC, value non-NULL: `(expr < ? OR expr IS NULL)` — smaller real
///   values, then the NULL tail, are all "after".
/// * value NULL (either direction): the cursor sits in the NULL tail, which
///   is the LAST slot, so no row is strictly after it on this term → `1=0`.
///   (The tie at NULL still threads to the next term via the `eq_clause`
///   `IS NULL` equality in the OR-of-AND expansion.)
fn strict_clause(
    expr: &str,
    desc: bool,
    val: &CursorValue,
    next_pos: &mut usize,
    binds: &mut Vec<Bind>,
) -> String {
    match val {
        CursorValue::Null => "1=0".to_string(),
        // The `bm25` rank's strict comparison must CLEAR the epsilon
        // band, not just beat the bare value: a boundary rank that drifts
        // into the band must fall through to the `b.id` tiebreak (via
        // `eq_clause`) rather than satisfy this strict arm and re-emit. So
        // ASC requires `rank > ? + eps` and DESC `rank < ? - eps`. Rank is
        // never NULL on the full-text path, so no `IS NULL` tail.
        CursorValue::Real(r) => {
            let p = *next_pos;
            *next_pos += 1;
            binds.push(Bind::Real(*r));
            if desc {
                format!("{expr} < ?{p} - {RANK_EPSILON:e} * ABS(?{p})")
            } else {
                format!("{expr} > ?{p} + {RANK_EPSILON:e} * ABS(?{p})")
            }
        }
        v => {
            let p = push_bind(v, next_pos, binds);
            let op = if desc { "<" } else { ">" };
            format!("({expr} {op} ?{p} OR {expr} IS NULL)")
        }
    }
}

/// Push a non-NULL cursor value as a bind and return its `?N` position.
fn push_bind(val: &CursorValue, next_pos: &mut usize, binds: &mut Vec<Bind>) -> usize {
    let p = *next_pos;
    *next_pos += 1;
    match val {
        CursorValue::Text(s) => binds.push(Bind::Text(s.clone())),
        CursorValue::Int(i) => binds.push(Bind::Int(*i)),
        CursorValue::Num(bits) => binds.push(Bind::Real(f64::from_bits(*bits))),
        // Real (the bm25 rank) is bound inline by `strict_clause`/`eq_clause`
        // because it needs the epsilon band, so it never reaches here.
        CursorValue::Real(_) => unreachable!("push_bind called with Real"),
        CursorValue::Null => unreachable!("push_bind called with Null"),
    }
    p
}

/// Map a SQLite error to [`AppError`], translating an FTS5 `MATCH`-syntax
/// parse error into [`AppError::Validation`] (a user-facing "bad query")
/// while every other database error keeps its [`AppError::Database`]
/// discriminant. Mirrors the canonical check in `fts::search::fts_fetch_rows`:
/// the error must originate from the driver, carry the
/// generic `SQLITE_ERROR` code, AND start with FTS5's canonical `fts5: `
/// message prefix. Used only on the full-text path's queries.
fn map_fts_error(e: sqlx::Error) -> AppError {
    let is_fts5_parse_error = matches!(&e, sqlx::Error::Database(db) if {
        let code_match = matches!(db.code().as_deref(), Some("1" | "SQLITE_ERROR"));
        let prefix_match = db.message().starts_with("fts5: ");
        code_match && prefix_match
    });
    if is_fts5_parse_error {
        AppError::validation(format!(
            "Invalid search query: check for unmatched quotes or special characters. \
             Details: {e}"
        ))
    } else {
        AppError::Database(e)
    }
}

/// Read every page-name pattern of `expr` as search and the Pages view read
/// one: any case, anywhere in the title without a wildcard, `a,b` and `{a,b}`
/// as either. A pattern already prepared stays as it is. One with nothing in
/// it filters nothing.
fn prepare_path_globs(expr: &mut FilterExpr) -> Result<(), AppError> {
    match expr {
        FilterExpr::Leaf {
            primitive: FilterPrimitive::PathGlob { pattern, exclude },
        } => {
            let exclude = *exclude;
            let children: Vec<FilterExpr> = prepare_globs(std::slice::from_ref(pattern))?
                .into_iter()
                .map(|pattern| FilterExpr::leaf(FilterPrimitive::PathGlob { pattern, exclude }))
                .collect();
            *expr = if exclude || children.is_empty() {
                FilterExpr::And { children }
            } else {
                FilterExpr::Or { children }
            };
            Ok(())
        }
        FilterExpr::Leaf { primitive } => {
            primitive.matcher_mut().map_or(Ok(()), prepare_path_globs)
        }
        FilterExpr::And { children } | FilterExpr::Or { children } => {
            children.iter_mut().try_for_each(prepare_path_globs)
        }
        FilterExpr::Not { child } => prepare_path_globs(child),
    }
}

/// Compile and run an advanced query.
#[tracing::instrument(skip_all, err)]
pub async fn compile_and_run(
    pool: &SqlitePool,
    mut request: AdvancedQueryRequest,
) -> Result<AdvancedQueryResponse, AppError> {
    // 1. Depth gate — bound the unbounded compile recursion.
    request.filter.validate_depth()?;

    // 2. Leaf gate — reject unsupported keys and malformed values before compiling.
    gate_leaves(&request.filter)?;

    // 2b. Operands on the space's `datetime` keys, as stored instants.
    crate::filters::datetime_operand::read_datetime_operands(
        pool,
        Some(std::slice::from_ref(&request.space_id)),
        &mut request.filter,
    )
    .await?;

    // 2c. Page-name patterns, as the box in the builder takes them.
    prepare_path_globs(&mut request.filter)?;

    let limit = validate_limit(request.limit)?;

    // 3 + 4. One compiled predicate, and the bind numbering that goes with it.
    let ctx = compile_query_ctx(&request)?;

    // 4b. GROUPED dispatch. When the request carries a `group_by`, the engine
    //     buckets the matched rows by the spec's dimension and returns the
    //     grouped page (group-level keyset pagination + a bounded per-group
    //     member preview); `rows` stays empty. It runs against the same `ctx`
    //     the flat path uses, which is what makes "grouping composes with both
    //     structural filters and full-text" a property of the code rather than
    //     a promise in a comment. The flat path below is UNCHANGED (full
    //     backward compat) when `group_by` is `None`.
    if let Some(spec) = request.group_by.as_ref() {
        return run_grouped(pool, spec, &request, &ctx, limit).await;
    }

    // Decode the cursor (if any) and resolve the sort terms. (Flat path only;
    // the grouped path above decodes its own group-level cursor.)
    let cursor = match request.cursor.as_deref() {
        Some(s) => Some(QueryCursor::decode(s)?),
        None => None,
    };
    let sort = request_sort(pool, &request, &ctx, ctx.next_pos).await?;
    if let Some(c) = cursor.as_ref()
        && c.values.len() != sort.terms.len()
    {
        return Err(AppError::validation(
            "cursor: sort-key count does not match this request's sort".to_string(),
        ));
    }

    let (total_count, aggregates) =
        first_page_scalars(pool, &ctx, &request.aggregates, cursor.as_ref()).await?;
    let rows = fetch_flat_page(pool, &ctx, &sort, cursor.as_ref(), limit).await?;
    flat_page_response(rows, limit, total_count, aggregates)
}

/// The request's sort, its binds numbered from `first`.
async fn request_sort(
    pool: &SqlitePool,
    request: &AdvancedQueryRequest,
    ctx: &QueryCtx,
    first: usize,
) -> Result<ResolvedSort, AppError> {
    // A query of only short terms has no MATCH to rank on: every row ties on
    // relevance, as in the search box's scan, so that key orders nothing.
    let unranked = request.fulltext.is_some() && !ctx.has_fulltext();
    let sort: Vec<SortKey> = request
        .sort
        .iter()
        .filter(|key| !(unranked && matches!(key.source, SortSource::Relevance)))
        .cloned()
        .collect();
    let defs = read_sort_definitions(pool, &request.space_id, &sort).await?;
    resolve_sort(&sort, ctx.has_fulltext(), &defs, first)
}

/// Validate the requested page size, mirroring `PageRequest::new`'s policy:
/// out of range is rejected, never clamped (invariant 10).
fn validate_limit(limit: Option<i64>) -> Result<i64, AppError> {
    match limit {
        Some(l) if (1..=MAX_LIMIT).contains(&l) => Ok(l),
        Some(l) => Err(AppError::validation(format!(
            "advanced query limit must be in [1, {MAX_LIMIT}]; got {l}"
        ))),
        None => Ok(DEFAULT_LIMIT),
    }
}

/// Parse the full-text query the way the search box does, or `None` when the
/// request carries no full-text term.
///
/// A query left with nothing to search for (only operators, or only short
/// terms beside an `OR`) is REJECTED rather than dropped, because dropping it
/// would silently widen the query to the whole structural set.
fn parse_fulltext(raw: Option<&str>) -> Result<Option<ParsedQuery>, AppError> {
    let Some(raw) = raw else { return Ok(None) };
    let parsed = parse_query(raw);
    if parsed.match_expr.is_empty() && parsed.short_terms.is_empty() {
        return Err(AppError::validation(
            "Invalid search query: no searchable terms".to_string(),
        ));
    }
    Ok(Some(parsed))
}

/// A query block's text names the word it looks for, and is no result of it.
fn query_block_guard(request: &AdvancedQueryRequest) -> &'static str {
    if request.fulltext.is_some() {
        " AND b.content NOT GLOB '{{query *}}'"
    } else {
        ""
    }
}

/// Compile the boolean filter tree into the one predicate every statement in
/// this query runs against, and number its binds.
///
/// Bind numbering, which the rest of the engine depends on: with full-text
/// `?1` is the MATCH expression and `?2` the space id, so the filter's binds
/// start at `?3`; without it `?1` is the space id and the filter binds start
/// at `?2`. The compiled fragment is composed via a structured [`SqlFragment`]
/// whose placeholders are numbered in a single arithmetic pass, and a
/// `?`/bind-count drift is a release-active hard error.
fn compile_query_ctx(request: &AdvancedQueryRequest) -> Result<QueryCtx, AppError> {
    let where_clause = QueryProjection.compile_expr(&request.filter);
    if where_clause.is_unsupported() {
        // Defence in depth — the gate already rejected unsupported keys.
        return Err(AppError::validation_coded(
            agaric_core::error::ValidationCode::InvalidFilter,
            "filter shape is not supported on the advanced-query surface",
        ));
    }

    // Full-text composition. When `fulltext` is `Some`, the query INTERSECTS
    // an FTS5 `MATCH` with the structural predicate: the base FROM becomes
    // `fts_blocks fts JOIN blocks b ON b.id = fts.block_id` and
    // `fts_blocks MATCH ?1` is AND-composed in front of the structural WHERE.
    // The `bm25` rank (`fts.rank`) becomes the per-row `score` and the
    // relevance sort source.
    // A term under the trigram floor is the search box's substring test on
    // the block's indexed text, AND-ed after the filter. A query of
    // only such terms has no MATCH, so it runs on the structural path.
    let text = parse_fulltext(request.fulltext.as_deref())?;
    let (match_sanitized, short_terms) = match text {
        Some(t) => (
            (!t.match_expr.is_empty()).then_some(t.match_expr),
            t.short_terms,
        ),
        None => (None, Vec::new()),
    };
    let has_fulltext = match_sanitized.is_some();

    let space_pos = if has_fulltext { 2 } else { 1 };
    let mut next_pos = space_pos + 1; // first free slot after the space bind
    let filter_fragment = SqlFragment::from_where_clause(where_clause);
    let filter_sql = filter_fragment.render(&mut next_pos);
    let mut filter_binds = filter_fragment.into_binds();
    let short_terms_sql = if short_terms.is_empty() {
        String::new()
    } else {
        let (sql, patterns) = shown_text_contains(&short_terms, next_pos);
        next_pos += patterns.len();
        filter_binds.extend(patterns.into_iter().map(Bind::Text));
        format!(" AND {sql}")
    };
    let mut in_groups_sql = String::new();
    for InGroup { by, key } in &request.in_groups {
        let (key_expr, join, bind) = group_key_expr(by, request.week_starts_sunday, 1, next_pos);
        filter_binds.extend(bind);
        filter_binds.push(Bind::Text(key.clone()));
        next_pos = space_pos + 1 + filter_binds.len();
        let key_pos = next_pos - 1;
        // The one-row FROM gives the key's join a table to hang from.
        in_groups_sql.push_str(&format!(
            " AND EXISTS (SELECT 1 FROM (SELECT 1){join} \
             WHERE COALESCE({key_expr}, '') = ?{key_pos})"
        ));
    }

    let (from_clause, match_prefix) = if has_fulltext {
        (
            "fts_blocks fts JOIN blocks b ON b.id = fts.block_id",
            "fts_blocks MATCH ?1 AND ",
        )
    } else {
        ("blocks b", "")
    };
    let query_block_guard = query_block_guard(request);

    // Template pages hold placeholders, not notes: leave them out as the
    // agenda does, unless the filter asks for templates by name. A journal
    // template that is not also marked as a template loses only its tasks.
    let template_guard = if names_template_property(&request.filter, true) {
        ""
    } else {
        " AND NOT EXISTS (SELECT 1 FROM block_properties tp \
           WHERE tp.block_id = b.page_id AND tp.value_text = 'true' AND (tp.key = 'template' \
             OR tp.key = 'journal-template' AND b.todo_state IS NOT NULL))"
    };

    Ok(QueryCtx {
        from_clause,
        predicate: format!(
            "{match_prefix}b.space_id = ?{space_pos} AND b.deleted_at IS NULL{template_guard}{query_block_guard} \
             AND {} AND ({filter_sql}){short_terms_sql}{in_groups_sql}",
            crate::filters::NOT_SAVED_VIEW
        ),
        space_id: request.space_id.clone(),
        next_pos,
        match_sanitized,
        filter_binds,
        week_starts_sunday: request.week_starts_sunday,
    })
}

/// Whether `expr` selects blocks that carry the `template` or
/// `journal-template` property, the one way a query asks for template pages and
/// the blocks under them. `positive`
/// flips under each `Not`: "not a template" asks to leave them out.
fn names_template_property(expr: &FilterExpr, positive: bool) -> bool {
    match expr {
        FilterExpr::Leaf {
            primitive: FilterPrimitive::HasProperty { key, predicate },
        } => {
            let absent = matches!(
                predicate,
                PropertyPredicate::NotExists | PropertyPredicate::Ne { .. }
            );
            matches!(key.as_str(), "template" | "journal-template") && positive != absent
        }
        FilterExpr::Leaf { primitive } => primitive
            .matcher()
            .is_some_and(|matcher| names_template_property(matcher, positive)),
        FilterExpr::And { children } | FilterExpr::Or { children } => children
            .iter()
            .any(|child| names_template_property(child, positive)),
        FilterExpr::Not { child } => names_template_property(child, !positive),
    }
}

/// FIRST page only (no cursor): the `total_count` and the GLOBAL aggregates
/// are two INDEPENDENT read-only scalar queries over the SAME bound predicate
/// (each un-limited, no keyset / ORDER BY / LIMIT). Aggregates over the full
/// match set are invariant across cursor pages, so both sit behind the same
/// first-page guard. They share no mutable state — each clones the binds it
/// needs onto its own statement — so they run CONCURRENTLY on two separate
/// read-pool connections via `tokio::try_join!` instead of two serial awaits.
///
/// POOL BUDGET (weighed per #2282 carve-out): the read pool is
/// `max_connections(4)` (`db/pool.rs::init_pools`) and is SHARED with the
/// search palette, backlinks, and the page browser — its own docs flag
/// saturation at 4 connections under bursty typing
/// (`SLOW_SEARCH_ACQUIRE_WARN_MS`). Four is not comfortably larger than the
/// small-pool threshold, so we parallelise ONLY the two cheap scalar reads
/// (count + aggregate) and keep the heavier row fetch serial. This caps a
/// single advanced query's first page at 2 concurrent read connections,
/// leaving 2 for the other surfaces sharing the pool.
async fn first_page_scalars(
    pool: &SqlitePool,
    ctx: &QueryCtx,
    specs: &[AggregateSpec],
    cursor: Option<&QueryCursor>,
) -> Result<(Option<i64>, Vec<AggregateResult>), AppError> {
    if cursor.is_some() {
        return Ok((None, Vec::new()));
    }
    let (count, aggregates) = tokio::try_join!(
        match_set_count(pool, ctx),
        global_aggregates(pool, ctx, specs)
    )?;
    Ok((Some(count), aggregates))
}

/// `COUNT(*)` over the same predicate + binds as the fetch.
async fn match_set_count(pool: &SqlitePool, ctx: &QueryCtx) -> Result<i64, AppError> {
    let count_sql = format!(
        "SELECT COUNT(*) FROM {} WHERE {}",
        ctx.from_clause, ctx.predicate
    );
    // dynamic-sql: WHERE is the runtime-compiled FilterExpr tree + optional FTS5 MATCH (macro form cannot express it); all values are bound params.
    let mut q = sqlx::query_scalar::<_, i64>(sqlx::AssertSqlSafe(count_sql.as_str()));
    if let Some(m) = ctx.match_sanitized.as_ref() {
        q = q.bind(m.clone()); // ?1 = MATCH
    }
    q = q.bind(&ctx.space_id); // ?space_pos
    for b in &ctx.filter_binds {
        q = bind_scalar(q, b);
    }
    // On the full-text path an FTS5 MATCH-syntax error must surface as
    // Validation, not Database.
    if ctx.has_fulltext() {
        q.fetch_one(pool).await.map_err(map_fts_error)
    } else {
        Ok(q.fetch_one(pool).await?)
    }
}

/// One page of rows: the keyset resume predicate (when resuming), the
/// `ORDER BY`, and the `LIMIT`, bound and fetched.
async fn fetch_flat_page(
    pool: &SqlitePool,
    ctx: &QueryCtx,
    sort: &ResolvedSort,
    cursor: Option<&QueryCursor>,
    limit: i64,
) -> Result<Vec<EngineRow>, AppError> {
    // The sort's binds, numbered from `ctx.next_pos`, come first. The keyset
    // binds and the LIMIT bind share ONE counter, and the order is
    // load-bearing: `limit_pos` is whatever slot is free AFTER
    // `keyset_predicate` has claimed its own. Read it before that call and
    // every cursor page binds its limit into the first keyset slot instead.
    let mut next_pos = ctx.next_pos + sort.binds.len();
    let (keyset_sql, keyset_binds) = match cursor {
        Some(c) => {
            let (sql, binds) = keyset_predicate(&sort.terms, c, &mut next_pos);
            (format!(" AND {sql}"), binds)
        }
        None => (String::new(), Vec::new()),
    };
    let limit_pos = next_pos; // LIMIT ?N
    let fetch_from = format!("{}{}", ctx.from_clause, sort.joins);
    let sort_select: String = sort
        .terms
        .iter()
        .enumerate()
        .map(|(i, term)| format!(", {} AS {}", term.expr, sort_alias(i)))
        .collect();

    let fetch_sql = format!(
        "SELECT {cols}, \
           {rank_select} AS __rank{sort_select} \
         FROM {fetch_from} \
         WHERE {predicate}{keyset_sql} \
         ORDER BY {order_by} \
         LIMIT ?{limit_pos}",
        cols = crate::pagination::block_row_columns::BLOCK_ROW_RUNTIME_SELECT_WITH_B_ALIAS,
        // `__rank` carries `fts.rank` (bm25) on the full-text path and `NULL`
        // on the structural path — selected unconditionally so `EngineRow` has
        // a stable column count. `CAST(NULL AS REAL)` keeps the column's
        // declared type REAL so sqlx decodes it as `Option<f64>` either way.
        rank_select = if ctx.has_fulltext() {
            "fts.rank"
        } else {
            "CAST(NULL AS REAL)"
        },
        predicate = ctx.predicate,
        order_by = order_by_clause(&sort.terms),
    );

    // dynamic-sql: keyset body varies with the runtime sort mode + compiled FilterExpr tree + optional FTS5 MATCH (macro form cannot express it); all values are bound params.
    let mut q = sqlx::query(sqlx::AssertSqlSafe(fetch_sql.as_str()));
    if let Some(m) = ctx.match_sanitized.as_ref() {
        q = q.bind(m.clone()); // ?1 = MATCH
    }
    q = q.bind(&ctx.space_id); // ?space_pos
    for b in ctx
        .filter_binds
        .iter()
        .chain(&sort.binds)
        .chain(&keyset_binds)
    {
        q = bind_raw(q, b);
    }
    q = q.bind(limit + 1); // probe-for-more

    // On the full-text path an FTS5 MATCH-syntax error must surface as
    // Validation, not Database. (On the first page the COUNT above already
    // catches it, but cursor pages skip the COUNT, so map here too.)
    let rows = if ctx.has_fulltext() {
        q.fetch_all(pool).await.map_err(map_fts_error)?
    } else {
        q.fetch_all(pool).await?
    };
    rows.iter()
        .map(|row| EngineRow::read(row, &sort.terms))
        .collect()
}

/// `NULLS LAST` in both directions so the ORDER BY matches the keyset
/// predicate's NULL handling (SQLite's default is NULLS FIRST for ASC, which
/// would disagree with `strict_clause`).
fn order_by_clause(terms: &[SortTerm]) -> String {
    terms
        .iter()
        .map(|t| {
            format!(
                "{} {} NULLS LAST",
                t.expr,
                if t.desc { "DESC" } else { "ASC" }
            )
        })
        .collect::<Vec<_>>()
        .join(", ")
}

/// Trim the probe-for-more row, build the next cursor from the last kept
/// row's sort tuple, and fold the rest into the response.
fn flat_page_response(
    mut rows: Vec<EngineRow>,
    limit: i64,
    total_count: Option<i64>,
    aggregates: Vec<AggregateResult>,
) -> Result<AdvancedQueryResponse, AppError> {
    let limit_usize = usize::try_from(limit).unwrap_or(usize::MAX);
    let has_more = rows.len() > limit_usize;
    if has_more {
        rows.truncate(limit_usize);
    }
    let next_cursor = if has_more {
        let last = rows.last_mut().expect("has_more implies non-empty");
        let values = std::mem::take(&mut last.sort_values);
        Some(
            QueryCursor {
                version: CURSOR_VERSION,
                values,
            }
            .encode()?,
        )
    } else {
        None
    };

    Ok(AdvancedQueryResponse {
        rows: rows
            .into_iter()
            .map(|r| QueryResultRow {
                score: r.rank, // bm25 on the full-text path; `None` structurally.
                block: r.block,
            })
            .collect(),
        groups: Vec::new(), // flat mode — no group buckets.
        next_cursor,
        has_more,
        total_count,
        aggregates,
    })
}

// ───────────────────────────────────────────────────────────────────────────
// Aggregation
// ───────────────────────────────────────────────────────────────────────────

/// `v` as a number when its text is one (`3`, `3.5`, `-2`), else NULL, which
/// the folds skip and `COUNT(expr)` does not count. A date or a version is
/// text: CAST alone would read `2026-01-05` as 2026.
///
/// `v` is a static SQL expression, never a user string.
fn numeric_coerce(v: &str) -> String {
    format!(
        "CASE WHEN {v} GLOB '*[0-9]*' AND {v} NOT GLOB '*[^0-9.-]*' \
         AND {v} NOT GLOB '?*-*' AND {v} NOT GLOB '*.*.*' THEN CAST({v} AS REAL) END"
    )
}

/// A resolved aggregate: the SQL expression to place in a SELECT list and the
/// operator it computes (drives result decoding). The property-key bind (if
/// any) is threaded separately by the caller.
struct AggTerm {
    /// The literal SQL aggregate expression (e.g. `COUNT(*)`, `SUM(<coerced>)`).
    expr: String,
    /// The operator (so the decoded scalar lands in `value` vs `count`).
    op: AggOp,
}

/// The numeric sub-expression an [`AggregateTarget`] folds over, plus the
/// optional property-key bind it needs.
///
/// * [`AggregateColumn::Priority`] → `b.priority` (TEXT) numeric-coerced.
/// * [`AggregateColumn::Position`] → `b.position` (INTEGER) numeric-coerced
///   (harmless for an already-numeric column; keeps one code path).
/// * [`AggregateTarget::Property`] → `COALESCE(value_num,
///   <numeric-coerced value_text>)`, computed INSIDE one correlated
///   `block_properties` lookup keyed by a bound `?{pos}` (the table's PK is
///   `(block_id, key)`, so at most one row matches — `value_num` and
///   `value_text` are read from that SAME row). Migration `0062`'s
///   exactly-one-value-column CHECK lets a row fill one column, so the two
///   `COALESCE` branches never both contribute: a `number` value folds from
///   `value_num`, a text-stored numeric from `value_text`. `value_text` folds
///   only where it is the key's own column, under an undeclared or text-like
///   type: under a type with a column of its own (the built-in definition's,
///   else the row's space's) it holds the strings that type does not take,
///   which the guard can pass (`"7"`).
fn agg_target_expr(target: &AggregateTarget, pos: usize) -> (String, Option<Bind>) {
    match target {
        AggregateTarget::Column { name } => {
            let col = match name {
                AggregateColumn::Priority => "b.priority",
                AggregateColumn::Position => "b.position",
            };
            (numeric_coerce(col), None)
        }
        // The one task field with numbers in it; `block_properties` never has its key.
        AggregateTarget::Property { key } if key == "priority" => {
            (numeric_coerce("b.priority"), None)
        }
        AggregateTarget::Property { key } => {
            let declared = crate::op::builtin_property_def(key).map_or_else(
                || {
                    format!(
                        "(SELECT d.value_type FROM property_definitions d \
                         WHERE d.space_id = b.space_id AND d.key = ?{pos})"
                    )
                },
                |def| format!("'{}'", def.value_type),
            );
            // An undeclared key's NULL type is not IN the list, so it folds.
            let coalesced = format!(
                "COALESCE(value_num, CASE WHEN {declared} IN \
                 ('number', 'date', 'datetime', 'boolean', 'ref') THEN NULL ELSE {} END)",
                numeric_coerce("value_text")
            );
            let lookup = format!(
                "(SELECT {coalesced} FROM block_properties WHERE block_id = b.id AND key = ?{pos})"
            );
            (lookup, Some(Bind::Text(key.clone())))
        }
    }
}

/// Resolve the request's [`AggregateSpec`]s into ordered SQL [`AggTerm`]s plus
/// the property-key binds (in expression order), starting bind numbering at
/// `next_pos` (advanced past each property bind consumed).
///
/// SQL shapes:
/// * `Count` no target → `COUNT(*)`.
/// * `Count` w/ target → `COUNT(<numeric-coerced>)` — counts the rows whose
///   target is numeric (the coercion NULLs the rest).
/// * `Sum`/`Avg`/`Min`/`Max` w/ target → `SUM(<coerced>)` etc.
/// * `Sum`/`Avg`/`Min`/`Max` with NO target → `MAX(NULL)` (nothing to fold) → the
///   decoded `value` is `None`.
fn resolve_aggregates(specs: &[AggregateSpec], next_pos: &mut usize) -> (Vec<AggTerm>, Vec<Bind>) {
    let mut terms: Vec<AggTerm> = Vec::with_capacity(specs.len());
    let mut binds: Vec<Bind> = Vec::new();
    for spec in specs {
        let expr = match (&spec.op, spec.target.as_ref()) {
            (AggOp::Count, None) => "COUNT(*)".to_string(),
            (AggOp::Count, Some(t)) => {
                let (e, b) = agg_target_expr(t, *next_pos);
                if let Some(b) = b {
                    *next_pos += 1;
                    binds.push(b);
                }
                format!("COUNT({e})")
            }
            (op, Some(t)) => {
                let (e, b) = agg_target_expr(t, *next_pos);
                if let Some(b) = b {
                    *next_pos += 1;
                    binds.push(b);
                }
                let f = match op {
                    AggOp::Sum => "SUM",
                    AggOp::Avg => "AVG",
                    AggOp::Min => "MIN",
                    AggOp::Max => "MAX",
                    AggOp::Count => unreachable!("Count handled above"),
                };
                format!("{f}({e})")
            }
            // Nothing to fold. An aggregate all the same: a bare `NULL` would
            // select no row where nothing matches, and the fetch would fail.
            (_, None) => "MAX(NULL)".to_string(),
        };
        terms.push(AggTerm { expr, op: spec.op });
    }
    (terms, binds)
}

/// One row of decoded aggregate scalars — a flat list of nullable text cells,
/// one per [`AggTerm`], read positionally (the column count is dynamic, so we
/// decode each as a nullable string and parse per the term's operator). Each
/// aggregate column is aliased `a0`, `a1`, … in SELECT order.
fn agg_alias(i: usize) -> String {
    format!("a{i}")
}

/// `, CAST(<expr>) AS aN` per aggregate — each decodes uniformly as a
/// nullable f64 (see the global query for the COUNT-is-INTEGER rationale).
fn agg_columns(terms: &[AggTerm]) -> String {
    terms
        .iter()
        .enumerate()
        .map(|(i, t)| format!(", CAST({} AS REAL) AS {}", t.expr, agg_alias(i)))
        .collect()
}

/// Bind a single [`Bind`] onto an untyped `query` chain (the aggregate query
/// reads a dynamic column count, so it uses the untyped `sqlx::query`).
fn bind_raw<'q>(
    q: sqlx::query::Query<'q, sqlx::Sqlite, sqlx::sqlite::SqliteArguments>,
    bind: &Bind,
) -> sqlx::query::Query<'q, sqlx::Sqlite, sqlx::sqlite::SqliteArguments> {
    match bind {
        Bind::Text(s) => q.bind(s.clone()),
        Bind::Int(i) => q.bind(*i),
        Bind::Real(r) => q.bind(*r),
    }
}

/// Run the GLOBAL aggregate query over the SAME predicate + binds as the flat
/// fetch (un-limited, no keyset / ORDER BY / LIMIT): `SELECT <agg exprs…> FROM
/// <from> WHERE <predicate>`. The aggregate property-key binds (`agg_binds`)
/// follow the space + filter binds, exactly as their `?N` slots were numbered
/// in [`resolve_aggregates`]. Returns the decoded results in request order.
///
/// Empty `terms` → an empty result (the SELECT would be invalid), short-circuited
/// by the caller; this fn assumes `terms` is non-empty.
#[allow(clippy::too_many_arguments)]
async fn run_aggregate_query(
    pool: &SqlitePool,
    from_clause: &str,
    predicate: &str,
    space_id: &str,
    match_sanitized: Option<&str>,
    has_fulltext: bool,
    filter_binds: &[Bind],
    terms: &[AggTerm],
    agg_binds: &[Bind],
) -> Result<Vec<AggregateResult>, AppError> {
    use sqlx::Row as _;
    // `CAST(… AS REAL)` so EVERY aggregate column decodes uniformly as a
    // nullable f64 — `COUNT(*)` is otherwise an INTEGER column and sqlx's
    // strict decoder refuses to read it as `Option<f64>`. `CAST(NULL AS REAL)`
    // stays NULL, so the all-non-numeric / empty-set folds keep their `None`.
    let select_list = terms
        .iter()
        .enumerate()
        .map(|(i, t)| format!("CAST({} AS REAL) AS {}", t.expr, agg_alias(i)))
        .collect::<Vec<_>>()
        .join(", ");
    let agg_sql = format!("SELECT {select_list} FROM {from_clause} WHERE {predicate}");
    // dynamic-sql: aggregate SELECT list is the runtime AggregateSpec set over the compiled FilterExpr tree + optional FTS5 MATCH (macro form cannot express it); all values are bound params.
    let mut q = sqlx::query(sqlx::AssertSqlSafe(agg_sql.as_str()));
    if let Some(m) = match_sanitized {
        q = q.bind(m.to_string()); // ?1 = MATCH
    }
    q = q.bind(space_id.to_string()); // ?space_pos
    for b in filter_binds {
        q = bind_raw(q, b);
    }
    for b in agg_binds {
        q = bind_raw(q, b);
    }
    let row = if has_fulltext {
        q.fetch_one(pool).await.map_err(map_fts_error)?
    } else {
        q.fetch_one(pool).await?
    };
    let cells: Vec<Option<f64>> = (0..terms.len())
        .map(|i| row.try_get::<Option<f64>, _>(i))
        .collect::<Result<_, _>>()?;
    Ok(decode_aggregates(terms, &cells))
}

/// Decode one fetched aggregate row (the dynamic `a0…aN` columns, each pulled
/// as `Option<f64>`) into [`AggregateResult`]s, mapping `Count` → `count`
/// (rounded to `i64`) and the fold operators → `value`.
fn decode_aggregates(terms: &[AggTerm], cells: &[Option<f64>]) -> Vec<AggregateResult> {
    terms
        .iter()
        .zip(cells)
        .map(|(t, cell)| match t.op {
            AggOp::Count => AggregateResult {
                op: t.op,
                value: None,
                // COUNT is a non-negative integer; SQLite returns it as such,
                // decoded here through f64 then rounded back (always exact for
                // counts well under 2^53). The explicit clamp keeps the cast
                // total (clippy `cast_possible_truncation`); real counts never
                // approach the bound.
                #[allow(clippy::cast_possible_truncation)]
                count: Some(cell.map_or(0, |v| {
                    v.round().clamp(i64::MIN as f64, i64::MAX as f64) as i64
                })),
            },
            _ => AggregateResult {
                op: t.op,
                value: *cell,
                count: None,
            },
        })
        .collect()
}

// ───────────────────────────────────────────────────────────────────────────
// Grouped path (#1280 grouping fast-follow)
// ───────────────────────────────────────────────────────────────────────────

/// The compiled predicate every statement in one query runs against, and the
/// bind numbering they share. Built once by [`compile_query_ctx`] and used by
/// BOTH the flat and the grouped path, so the two cannot drift apart.
struct QueryCtx {
    /// `blocks b` or the `fts_blocks fts JOIN blocks b …` full-text FROM.
    from_clause: &'static str,
    /// The assembled `… WHERE` predicate (`?N` numbered, sans the group key
    /// bind / keyset / LIMIT).
    predicate: String,
    /// The space id. Its `?N` slot is already rendered into `predicate`, so
    /// every statement binds it positionally rather than by number.
    space_id: String,
    /// The first FREE `?N` slot after the space + filter binds — where the
    /// group-key bind (property key) and the keyset/LIMIT binds begin.
    next_pos: usize,
    /// The sanitised FTS `MATCH` query (bound at `?1`) on the full-text path.
    match_sanitized: Option<String>,
    /// The compiled filter binds (bound in order after the space bind).
    filter_binds: Vec<Bind>,
    /// [`AdvancedQueryRequest::week_starts_sunday`].
    week_starts_sunday: bool,
}

impl QueryCtx {
    /// Whether the full-text path is active — it drives the `?1` MATCH bind,
    /// the `fts.rank` select, and the FTS5 error mapping. DERIVED rather than
    /// stored beside `match_sanitized`: two fields that must agree are two
    /// fields that can disagree.
    fn has_fulltext(&self) -> bool {
        self.match_sanitized.is_some()
    }
}

/// The bucket a date falls in, as SQL. `date` is what SQLite's date functions
/// take first: the value, with its modifiers. A week is named by its first day,
/// so that the one around New Year is one bucket.
fn date_bucket_sql(unit: DateBucketUnit, week_starts_sunday: bool, date: &str) -> String {
    match unit {
        DateBucketUnit::Day => format!("strftime('%Y-%m-%d', {date})"),
        DateBucketUnit::Week => {
            let first = u8::from(!week_starts_sunday);
            format!("date({date}, '-6 days', 'weekday {first}')")
        }
        DateBucketUnit::Month => format!("strftime('%Y-%m', {date})"),
    }
}

/// The group key as SQL. Every grouped statement reuses the SAME rendered
/// expression, join and bind — passing them as one value is what keeps the
/// three of them agreeing on the key they group, partition and filter by.
struct GroupKeySql<'a> {
    /// The rendered `COALESCE(<key>, '')`, reused verbatim in SELECT /
    /// GROUP BY / HAVING / PARTITION BY / IN.
    expr: &'a str,
    /// The join the key needs (`" JOIN block_tags …"`), or empty.
    join: &'a str,
    /// The property binds of the key: one for each level that groups by one.
    binds: &'a [Bind],
}

impl GroupKeySql<'_> {
    /// The first `?N` slot after the group key's own bind, for the two grouped
    /// statements that number their binds from it.
    fn first_free_pos(&self, ctx: &QueryCtx) -> usize {
        ctx.next_pos + self.binds.len()
    }
}

/// A number as `propertyRowDisplay` shows it: `3`, not REAL `3.0`; `3.5`
/// stays. NULL stays NULL.
fn canonical_number(expr: &str) -> String {
    format!(
        "CASE WHEN {expr} = CAST({expr} AS INTEGER) THEN CAST(CAST({expr} AS INTEGER) AS TEXT) \
         ELSE CAST({expr} AS TEXT) END"
    )
}

/// Resolve a [`GroupKey`] into its SQL group-key expression, an optional
/// `JOIN` clause, and an optional bound parameter.
///
/// The returned `key_expr` is the RAW key SQL (callers wrap it in
/// `COALESCE(<expr>, '')` so a NULL/absent key renders as the `""` bucket,
/// which no property value can be: an empty one is refused). It is built
/// ENTIRELY from static column literals + literal date functions, so it is
/// safe to repeat verbatim wherever the group key appears (SELECT / GROUP BY /
/// PARTITION BY / IN). The
/// `block_properties` lookup is materialised in the JOIN clause (a PK seek,
/// one row per list item), so it is evaluated ONCE per candidate row instead
/// of re-run at every occurrence; the op_log MIN/MAX date buckets
/// deliberately stay correlated scalar subqueries — see the comment on the
/// `Created`/`LastEdited` arms for the measured reason.
///
/// The ONLY user-controlled input ([`GroupKey::Property`]'s `key`) is returned
/// as a [`Bind`] placed at the explicit `?{pos}` slot IN THE JOIN's `ON` clause
/// — never interpolated as an identifier — so grouping cannot inject SQL.
/// `pos` is that `?N` slot; the bind appears once (in the JOIN) and is
/// positional, so its number is independent of textual placement.
///
/// `level` numbers the joined aliases, so two levels can join the same table.
fn group_key_expr(
    key: &GroupKey,
    week_starts_sunday: bool,
    level: u8,
    pos: usize,
) -> (String, String, Option<Bind>) {
    let (gp, gi) = (format!("gp{level}"), format!("gi{level}"));
    match key {
        GroupKey::Tag => (
            format!("bt{level}.tag_id"),
            format!(" JOIN block_tags bt{level} ON bt{level}.block_id = b.id"),
            None,
        ),
        GroupKey::Page => ("b.page_id".to_string(), String::new(), None),
        GroupKey::State => ("b.todo_state".to_string(), String::new(), None),
        GroupKey::BlockType => ("b.block_type".to_string(), String::new(), None),
        GroupKey::Priority => ("b.priority".to_string(), String::new(), None),
        // A task field's value is in its column, never in `block_properties`.
        GroupKey::Property { key } if let Some(column) = reserved_key_blocks_column(key) => {
            (format!("b.{column}"), String::new(), None)
        }
        GroupKey::Property { key } => (
            // One LEFT JOIN (`block_properties` is keyed `(block_id, key)`, so at
            // most one row matches), looked up once per candidate row and reused
            // wherever the key appears (SELECT / GROUP BY / PARTITION BY / IN);
            // the key stays a bound `?{pos}` in the ON clause, never an
            // interpolated identifier. A list row joins one `gi` row per item,
            // so its block sits in each item's group, as `Tag` puts a block in
            // each of its tags' groups; an item the list repeats joins
            // at its first place only, so the block sits in its group once. Exactly one value column is
            // non-NULL, so the COALESCE yields whichever is set, rendered as
            // `propertyRowDisplay` shows it: a number (`value_num` or a number
            // item) in canonical form (`3`, not REAL `3.0`; `3.5` stays) and
            // `value_bool` as `true`/`false`, where a stored 0 is a value, not
            // an absence. An absent key falls through to the `""` bucket.
            format!(
                "COALESCE({gp}.value_text, {}, {gp}.value_date, {gp}.value_ref, \
                 CASE {gp}.value_bool WHEN 1 THEN 'true' WHEN 0 THEN 'false' END, \
                 CASE {gi}.type WHEN 'text' THEN {gi}.value ELSE {} END)",
                canonical_number(&format!("{gp}.value_num")),
                canonical_number(&format!("{gi}.value")),
            ),
            format!(
                " LEFT JOIN block_properties {gp} ON {gp}.block_id = b.id AND {gp}.key = ?{pos} \
                 LEFT JOIN json_each({gp}.value_list) {gi} ON NOT EXISTS (\
                 SELECT 1 FROM json_each({gp}.value_list) gj \
                 WHERE gj.key < {gi}.key AND gj.value = {gi}.value)"
            ),
            Some(Bind::Text(key.clone())),
        ),
        GroupKey::DateBucket { source, unit } => {
            let date = match source {
                DateField::Due => "b.due_date".to_string(),
                DateField::Scheduled => "b.scheduled_date".to_string(),
                // Created is the ULID's embedded epoch-ms (as the Created sort);
                // LastEdited is the newest op, else that creation time. Both are
                // instants, so their day is the device's.
                //
                // DELIBERATELY a correlated scalar subquery, NOT a pre-aggregated
                // `LEFT JOIN (SELECT block_id, MIN|MAX(created_at) … GROUP BY
                // block_id)`. SQLite cannot push the join predicate into an
                // aggregate subquery: it MATERIALIZEs the whole derived table (a
                // full covering-index scan of op_log plus an automatic index)
                // once per statement, regardless of how selective the WHERE is.
                // Measured on a 500k-row op_log: 100-block candidate set — 0.3 ms
                // correlated vs 100 ms materialised; 50k-block set — 72 ms vs
                // 165 ms. The correlated form is a per-row
                // `idx_op_log_block_created` seek (`EXPLAIN QUERY PLAN`: `SEARCH
                // op_log USING COVERING INDEX … (block_id=?)`), so even repeated
                // up to 3× per row (SELECT / PARTITION BY / IN in the member
                // preview) it is orders of magnitude cheaper for the filtered
                // candidate sets grouped queries run over.
                // NULL only for a non-ULID id with no op → the `""` bucket.
                DateField::Created => {
                    format!(
                        "{} / 1000, 'unixepoch', 'localtime'",
                        ulid_created_ms_sql("b.id")
                    )
                }
                DateField::LastEdited => {
                    format!(
                        "{} / 1000, 'unixepoch', 'localtime'",
                        last_edited_ms_sql("b.id")
                    )
                }
            };
            (
                date_bucket_sql(*unit, week_starts_sunday, &date),
                String::new(),
                None,
            )
        }
    }
}

/// One decoded group-level keyset cursor: where the last group on the previous
/// page stands in the order of [`group_order`].
#[derive(Debug, Clone, Serialize, Deserialize)]
struct GroupCursor {
    version: u8,
    /// The bits of the number that group is ordered by, which JSON's decimals
    /// need not give back; `None` when it has none.
    sort: Option<u64>,
    /// The last group's full bucket count.
    count: i64,
    /// The last group's rendered key.
    key: String,
}

impl GroupCursor {
    fn encode(&self) -> Result<String, AppError> {
        let json = serde_json::to_string(self)?;
        Ok(URL_SAFE_NO_PAD.encode(json.as_bytes()))
    }

    fn decode(s: &str) -> Result<Self, AppError> {
        let bytes = URL_SAFE_NO_PAD
            .decode(s)
            .map_err(|e| AppError::validation(format!("invalid group cursor: {e}")))?;
        let json = String::from_utf8(bytes)
            .map_err(|e| AppError::validation(format!("invalid group cursor UTF-8: {e}")))?;
        let cursor: GroupCursor = serde_json::from_str(&json)
            .map_err(|e| AppError::validation(format!("invalid group cursor JSON: {e}")))?;
        if cursor.version != GROUP_CURSOR_VERSION {
            return Err(AppError::validation(format!(
                "group cursor: unsupported version {} (expected {GROUP_CURSOR_VERSION})",
                cursor.version
            )));
        }
        Ok(cursor)
    }
}

/// One group bucket fetched from the GROUP BY query: the rendered key, its
/// full count, and its per-group aggregate results (decoded from the dynamic
/// `a0…aN` columns; empty when no aggregates were requested).
struct GroupBucketRow {
    gkey: String,
    /// The number the group is ordered by.
    gsort: Option<f64>,
    gcount: i64,
    aggregates: Vec<AggregateResult>,
}

/// One previewed member row plus the rendered group key it belongs to (so
/// members distribute back into their buckets).
///
/// A LEANER shape than the flat path's [`EngineRow`]: the grouped cursor keys
/// on `(gcount, gkey)` and only ever reads each member's block + relevance
/// score, so the preview projection omits the sort values [`EngineRow`] carries
/// for the flat keyset.
#[derive(sqlx::FromRow)]
struct GroupMemberRow {
    #[sqlx(flatten)]
    block: ActiveBlockRow,
    /// `fts.rank` (`bm25`) on the full-text path; `NULL` (→ `None`) on the
    /// structural path. Becomes the member's [`QueryResultRow::score`].
    #[sqlx(rename = "__rank")]
    rank: Option<f64>,
    gkey: String,
}

/// A sort by a summary the query does not compute is refused.
fn validate_group_sort(spec: &GroupSpec, request: &AdvancedQueryRequest) -> Result<(), AppError> {
    if let Some(index) = spec.sort.as_ref().and_then(|sort| sort.aggregate)
        && index as usize >= request.aggregates.len()
    {
        return Err(AppError::validation(format!(
            "groups cannot be sorted by summary {index}: the query has {}",
            request.aggregates.len()
        )));
    }
    Ok(())
}

/// Run the grouped path: bucket the matched rows by `spec`'s dimension,
/// paginate over GROUPS (keyset on [`group_order`]), and attach a
/// bounded per-group member preview.
async fn run_grouped(
    pool: &SqlitePool,
    spec: &GroupSpec,
    request: &AdvancedQueryRequest,
    ctx: &QueryCtx,
    limit: i64,
) -> Result<AdvancedQueryResponse, AppError> {
    // The group keys' property binds (if any) occupy the first free slots after
    // the space + filter binds; every subsequent bind follows them.
    let (raw_key_expr, join, key_bind) =
        group_key_expr(&spec.key, ctx.week_starts_sunday, 1, ctx.next_pos);
    let key_binds: Vec<Bind> = key_bind.into_iter().collect();
    // The rendered key: NULL/absent → the `""` bucket. Reused verbatim in
    // SELECT / GROUP BY / HAVING / PARTITION BY / IN so a single key bind (if
    // any) feeds every occurrence.
    let gkey_expr = format!("COALESCE({raw_key_expr}, '')");
    let key_sql = GroupKeySql {
        expr: &gkey_expr,
        join: &join,
        binds: &key_binds,
    };
    validate_group_sort(spec, request)?;

    let group_cursor = match request.cursor.as_deref() {
        Some(s) => Some(GroupCursor::decode(s)?),
        None => None,
    };

    // FIRST page only: the bucket count is invariant across cursor pages.
    let total_count: Option<i64> = if group_cursor.is_none() {
        Some(grouped_total_count(pool, ctx, &key_sql).await?)
    } else {
        None
    };

    // FIRST page only, like `total_count`. The same helper the flat path uses:
    // these aggregates are over the UN-grouped match set either way.
    let aggregates: Vec<AggregateResult> = if group_cursor.is_none() {
        global_aggregates(pool, ctx, &request.aggregates).await?
    } else {
        Vec::new()
    };

    let mut buckets = fetch_group_buckets(
        pool,
        ctx,
        &key_sql,
        &request.aggregates,
        spec.sort.as_ref(),
        group_cursor.as_ref(),
        limit,
    )
    .await?;

    let limit_usize = usize::try_from(limit).unwrap_or(usize::MAX);
    let has_more = buckets.len() > limit_usize;
    if has_more {
        buckets.truncate(limit_usize);
    }

    if buckets.is_empty() {
        return Ok(AdvancedQueryResponse {
            rows: Vec::new(),
            groups: Vec::new(),
            next_cursor: None,
            has_more: false,
            total_count,
            aggregates,
        });
    }

    let page_keys: Vec<String> = buckets.iter().map(|b| b.gkey.clone()).collect();
    let groups = match &spec.inner {
        None => {
            let by_key = fetch_member_preview(pool, ctx, request, &key_sql, &page_keys).await?;
            with_members(&buckets, by_key)
        }
        Some(inner) => {
            nested_groups(
                pool, ctx, &key_sql, inner, request, spec, &buckets, &page_keys,
            )
            .await?
        }
    };

    grouped_page_response(&buckets, groups, has_more, total_count, aggregates)
}

/// The page's groups, each split by `inner`.
#[allow(clippy::too_many_arguments)]
async fn nested_groups(
    pool: &SqlitePool,
    ctx: &QueryCtx,
    outer: &GroupKeySql<'_>,
    inner: &GroupKey,
    request: &AdvancedQueryRequest,
    spec: &GroupSpec,
    buckets: &[GroupBucketRow],
    page_keys: &[String],
) -> Result<Vec<QueryGroup>, AppError> {
    let (raw_key_expr, join, bind) =
        group_key_expr(inner, ctx.week_starts_sunday, 2, outer.first_free_pos(ctx));
    let inner_expr = format!("COALESCE({raw_key_expr}, '')");
    let join = format!("{}{join}", outer.join);
    let binds: Vec<Bind> = outer.binds.iter().cloned().chain(bind).collect();
    // Both levels as one key, so the members of an inner group are fetched as
    // those of an outer one are. U+001F is in no key a label shows.
    let path_expr = format!("({} || char(31) || {inner_expr})", outer.expr);
    let path = GroupKeySql {
        expr: &path_expr,
        join: &join,
        binds: &binds,
    };
    let subgroups = fetch_subgroups(
        pool,
        ctx,
        outer.expr,
        &inner_expr,
        &path,
        &request.aggregates,
        spec.sort.as_ref(),
        page_keys,
    )
    .await?;
    let paths: Vec<String> = subgroups
        .iter()
        .map(|g| group_path(&g.outer, &g.bucket.gkey))
        .collect();
    let mut members = fetch_member_preview(pool, ctx, request, &path, &paths).await?;
    let mut inside: rustc_hash::FxHashMap<String, (i64, Vec<QueryGroup>)> =
        rustc_hash::FxHashMap::default();
    for (group, path) in subgroups.iter().zip(&paths) {
        let entry = inside
            .entry(group.outer.clone())
            .or_insert_with(|| (group.siblings, Vec::new()));
        entry.1.push(query_group(
            &group.bucket,
            members.remove(path).unwrap_or_default(),
        ));
    }
    Ok(buckets
        .iter()
        .map(|bucket| {
            // Empty when a write between the two reads took the group's last block.
            let (count, groups) = inside.remove(&bucket.gkey).unwrap_or_default();
            QueryGroup {
                groups,
                group_count: Some(count),
                ..query_group(bucket, Vec::new())
            }
        })
        .collect())
}

fn group_path(outer: &str, inner: &str) -> String {
    format!("{outer}\u{1f}{inner}")
}

/// The number groups are ordered by, as SQL, and the order that reads it as
/// `gsort`: [`super::GroupSort`]'s, the group without a value last.
fn group_order(sort: Option<&super::GroupSort>, terms: &[AggTerm]) -> (String, &'static str) {
    let number = match sort.and_then(|sort| sort.aggregate) {
        Some(index) => terms[index as usize].expr.as_str(),
        None => "COUNT(*)",
    };
    let order = if sort.is_none_or(|sort| sort.desc) {
        "gkey = '', gsort DESC NULLS LAST, gcount DESC, gkey ASC"
    } else {
        "gkey = '', gsort ASC NULLS LAST, gcount DESC, gkey ASC"
    };
    (format!("CAST({number} AS REAL)"), order)
}

/// How many buckets the match set has in total — the grouped page's
/// `total_count`.
async fn grouped_total_count(
    pool: &SqlitePool,
    ctx: &QueryCtx,
    key: &GroupKeySql<'_>,
) -> Result<i64, AppError> {
    let count_sql = format!(
        "SELECT COUNT(*) FROM (SELECT {gkey} AS gkey FROM {from}{join} \
         WHERE {pred} GROUP BY gkey)",
        gkey = key.expr,
        from = ctx.from_clause,
        join = key.join,
        pred = ctx.predicate,
    );
    // dynamic-sql: GROUP-BY key + WHERE are the runtime GroupKey + compiled FilterExpr tree + optional FTS5 MATCH (macro form cannot express it); all values are bound params.
    let mut q = sqlx::query_scalar::<_, i64>(sqlx::AssertSqlSafe(count_sql.as_str()));
    if let Some(m) = ctx.match_sanitized.as_ref() {
        q = q.bind(m.to_string()); // ?1 = MATCH
    }
    q = q.bind(&ctx.space_id); // ?space_pos
    for b in &ctx.filter_binds {
        q = bind_scalar(q, b);
    }
    for b in key.binds {
        q = bind_scalar(q, b);
    }
    if ctx.has_fulltext() {
        q.fetch_one(pool).await.map_err(map_fts_error)
    } else {
        Ok(q.fetch_one(pool).await?)
    }
}

/// The GLOBAL aggregate fold, for either path.
///
/// Computed over the un-grouped predicate / FROM with NO group-key join, so a
/// multi-valued tag key does not double-count. A separate statement with its
/// OWN bind numbering (a local position counter), so whichever numbering its
/// caller is spending — the flat page's or the group page's — is untouched.
async fn global_aggregates(
    pool: &SqlitePool,
    ctx: &QueryCtx,
    specs: &[AggregateSpec],
) -> Result<Vec<AggregateResult>, AppError> {
    if specs.is_empty() {
        return Ok(Vec::new());
    }
    let mut agg_pos = ctx.next_pos;
    let (terms, binds) = resolve_aggregates(specs, &mut agg_pos);
    run_aggregate_query(
        pool,
        ctx.from_clause,
        &ctx.predicate,
        &ctx.space_id,
        ctx.match_sanitized.as_deref(),
        ctx.has_fulltext(),
        &ctx.filter_binds,
        &terms,
        &binds,
    )
    .await
}

/// The `HAVING` that resumes [`group_order`] after `cursor`, and its binds.
fn group_keyset(
    cursor: &GroupCursor,
    sort: Option<&super::GroupSort>,
    next_pos: &mut usize,
) -> (String, Vec<Bind>) {
    let mut binds: Vec<Bind> = Vec::new();
    let mut bind = |b: Bind| {
        binds.push(b);
        *next_pos += 1;
        *next_pos - 1
    };
    let count = bind(Bind::Int(cursor.count));
    let gkey = bind(Bind::Text(cursor.key.clone()));
    let tie = format!("(gcount < ?{count} OR (gcount = ?{count} AND gkey > ?{gkey}))");
    let having = match cursor.sort {
        None => format!("(gsort IS NULL AND {tie})"),
        Some(bits) => {
            let value = bind(Bind::Real(f64::from_bits(bits)));
            let after = if sort.is_none_or(|sort| sort.desc) {
                "<"
            } else {
                ">"
            };
            format!(
                "gsort {after} ?{value} OR gsort IS NULL \
                   OR (gsort = ?{value} AND {tie})"
            )
        }
    };
    // The group without a value comes after every other, so no cursor is past it.
    (format!(" HAVING (gkey = '' OR {having})"), binds)
}

/// One page of buckets, keyset-ordered by [`group_order`].
///
/// The resume predicate is a `HAVING` rather than a `WHERE` because it filters
/// the GROUPED rows. `gkey` is COALESCE'd, so NULL never occurs in it; it does
/// in `gsort`, which the order puts last.
async fn fetch_group_buckets(
    pool: &SqlitePool,
    ctx: &QueryCtx,
    key: &GroupKeySql<'_>,
    specs: &[AggregateSpec],
    sort: Option<&super::GroupSort>,
    cursor: Option<&GroupCursor>,
    limit: i64,
) -> Result<Vec<GroupBucketRow>, AppError> {
    let mut next_pos = key.first_free_pos(ctx);
    // Named locals so the statement below reads as the one `run_grouped` used
    // to inline, and so `format!`'s inline captures still resolve.
    let (gkey_expr, join, key_binds) = (key.expr, key.join, key.binds);
    // The aggregates' property-key binds occupy the slots RIGHT AFTER the
    // group-key bind, advancing `next_pos`, so the HAVING / LIMIT slots below
    // are numbered past them. Empty specs → no extra columns and no binds.
    let (agg_terms, agg_binds) = resolve_aggregates(specs, &mut next_pos);
    let agg_select = agg_columns(&agg_terms);
    let (gsort_expr, order) = group_order(sort, &agg_terms);
    let (having, cursor_binds) = cursor
        .map(|c| group_keyset(c, sort, &mut next_pos))
        .unwrap_or_default();
    let limit_pos = next_pos;
    let limit_plus_one = limit + 1;

    let group_sql = format!(
        "SELECT {gkey_expr} AS gkey, COUNT(*) AS gcount, {gsort_expr} AS gsort{agg_select} \
         FROM {from}{join} \
         WHERE {pred} GROUP BY gkey{having} \
         ORDER BY {order} LIMIT ?{limit_pos}",
        from = ctx.from_clause,
        pred = ctx.predicate,
    );
    // dynamic-sql: GROUP-BY key + per-group aggregate SELECT + WHERE + keyset HAVING are the runtime GroupKey + AggregateSpec set + compiled FilterExpr tree + optional FTS5 MATCH (macro form cannot express it); all values are bound params.
    let mut q = sqlx::query(sqlx::AssertSqlSafe(group_sql.as_str()));
    if let Some(m) = ctx.match_sanitized.as_ref() {
        q = q.bind(m.to_string()); // ?1 = MATCH
    }
    q = q.bind(&ctx.space_id); // ?space_pos
    for b in &ctx.filter_binds {
        q = bind_raw(q, b);
    }
    for b in key_binds {
        q = bind_raw(q, b);
    }
    // Per-group aggregate property-key binds follow the group-key bind, in the
    // slots `resolve_aggregates` numbered (before the HAVING / LIMIT binds).
    for b in &agg_binds {
        q = bind_raw(q, b);
    }
    for b in &cursor_binds {
        q = bind_raw(q, b);
    }
    q = q.bind(limit_plus_one);
    let bucket_rows: Vec<sqlx::sqlite::SqliteRow> = if ctx.has_fulltext() {
        q.fetch_all(pool).await.map_err(map_fts_error)?
    } else {
        q.fetch_all(pool).await?
    };
    bucket_rows
        .iter()
        .map(|row| decode_bucket(row, &agg_terms))
        .collect()
}

/// A fetched bucket: `gkey`, `gsort`, `gcount`, then the dynamic `a0…aN`
/// aggregate columns.
fn decode_bucket(
    row: &sqlx::sqlite::SqliteRow,
    agg_terms: &[AggTerm],
) -> Result<GroupBucketRow, AppError> {
    use sqlx::Row as _;
    let cells: Vec<Option<f64>> = (0..agg_terms.len())
        .map(|i| row.try_get::<Option<f64>, _>(agg_alias(i).as_str()))
        .collect::<Result<_, _>>()?;
    Ok(GroupBucketRow {
        gkey: row.try_get("gkey")?,
        gsort: row.try_get("gsort")?,
        gcount: row.try_get("gcount")?,
        aggregates: decode_aggregates(agg_terms, &cells),
    })
}

/// A group inside another.
struct SubgroupRow {
    /// The key of the group it is in.
    outer: String,
    /// How many groups are in that one.
    siblings: i64,
    bucket: GroupBucketRow,
}

/// The first `SUBGROUP_PREVIEW` groups by `inner` in each group of `outer_keys`,
/// in the order of [`group_order`]. One windowed statement over the grouped
/// rows; `path` brings both keys' joins and binds.
#[allow(clippy::too_many_arguments)]
async fn fetch_subgroups(
    pool: &SqlitePool,
    ctx: &QueryCtx,
    outer: &str,
    inner: &str,
    path: &GroupKeySql<'_>,
    specs: &[AggregateSpec],
    sort: Option<&super::GroupSort>,
    outer_keys: &[String],
) -> Result<Vec<SubgroupRow>, AppError> {
    use sqlx::Row as _;
    let mut next_pos = path.first_free_pos(ctx);
    let (agg_terms, agg_binds) = resolve_aggregates(specs, &mut next_pos);
    let agg_select = agg_columns(&agg_terms);
    let (gsort_expr, order) = group_order(sort, &agg_terms);
    let keys_pos = next_pos;
    let limit_pos = next_pos + 1;
    let sql = format!(
        "SELECT * FROM ( \
           SELECT *, ROW_NUMBER() OVER (PARTITION BY gouter ORDER BY {order}) AS __rn, \
             COUNT(*) OVER (PARTITION BY gouter) AS siblings \
           FROM ( \
             SELECT {outer} AS gouter, {inner} AS gkey, COUNT(*) AS gcount, \
               {gsort_expr} AS gsort{agg_select} \
             FROM {from}{join} \
             WHERE {pred} AND {outer} IN (SELECT value FROM json_each(?{keys_pos})) \
             GROUP BY gouter, gkey) \
         ) WHERE __rn <= ?{limit_pos} ORDER BY __rn",
        from = ctx.from_clause,
        join = path.join,
        pred = ctx.predicate,
    );
    // dynamic-sql: two GROUP-BY keys + aggregate SELECT + WHERE are the runtime GroupKeys + AggregateSpec set + compiled FilterExpr tree + optional FTS5 MATCH (macro form cannot express it); all values are bound params.
    let mut q = sqlx::query(sqlx::AssertSqlSafe(sql.as_str()));
    if let Some(m) = ctx.match_sanitized.as_ref() {
        q = q.bind(m.to_string()); // ?1 = MATCH
    }
    q = q.bind(&ctx.space_id); // ?space_pos
    for b in ctx.filter_binds.iter().chain(path.binds).chain(&agg_binds) {
        q = bind_raw(q, b);
    }
    q = q
        .bind(serde_json::to_string(outer_keys)?)
        .bind(SUBGROUP_PREVIEW);
    let rows = if ctx.has_fulltext() {
        q.fetch_all(pool).await.map_err(map_fts_error)?
    } else {
        q.fetch_all(pool).await?
    };
    rows.iter()
        .map(|row| {
            Ok(SubgroupRow {
                outer: row.try_get("gouter")?,
                siblings: row.try_get("siblings")?,
                bucket: decode_bucket(row, &agg_terms)?,
            })
        })
        .collect()
}

/// The first `GROUP_MEMBER_PREVIEW` members of each bucket on this page in the
/// request's sort, keyed by group key.
///
/// ONE windowed query scoped to the page's keys, capped per group by a
/// `ROW_NUMBER()` window so a huge bucket cannot blow the payload.
async fn fetch_member_preview(
    pool: &SqlitePool,
    ctx: &QueryCtx,
    request: &AdvancedQueryRequest,
    key: &GroupKeySql<'_>,
    page_keys: &[String],
) -> Result<rustc_hash::FxHashMap<String, Vec<QueryResultRow>>, AppError> {
    let (gkey_expr, join, key_binds) = (key.expr, key.join, key.binds);

    // `IN (?,?,…)` over the page's group keys; binds follow the per-statement
    // prefix (+ key bind).
    let in_start = key.first_free_pos(ctx);
    let in_placeholders = (0..page_keys.len())
        .map(|i| format!("?{}", in_start + i))
        .collect::<Vec<_>>()
        .join(", ");
    let rn_pos = in_start + page_keys.len();
    let sort = request_sort(pool, request, ctx, rn_pos + 1).await?;

    let rank_select = if ctx.has_fulltext() {
        "fts.rank"
    } else {
        "CAST(NULL AS REAL)"
    };
    let member_sql = format!(
        "SELECT * FROM ( \
           SELECT {cols}, \
             {rank_select} AS __rank, \
             {gkey_expr} AS gkey, \
             ROW_NUMBER() OVER (PARTITION BY {gkey_expr} ORDER BY {order}) AS __rn \
           FROM {from}{join}{sort_joins} \
           WHERE {pred} AND {gkey_expr} IN ({in_placeholders}) \
         ) WHERE __rn <= ?{rn_pos}",
        cols = crate::pagination::block_row_columns::BLOCK_ROW_RUNTIME_SELECT_WITH_B_ALIAS,
        order = order_by_clause(&sort.terms),
        from = ctx.from_clause,
        sort_joins = sort.joins,
        pred = ctx.predicate,
    );
    // dynamic-sql: windowed member preview over the runtime GroupKey + compiled FilterExpr tree + optional FTS5 MATCH (macro form cannot express it); all values are bound params.
    let mut mq = sqlx::query_as::<_, GroupMemberRow>(sqlx::AssertSqlSafe(member_sql.as_str()));
    if let Some(m) = ctx.match_sanitized.as_ref() {
        mq = mq.bind(m.to_string()); // ?1 = MATCH
    }
    mq = mq.bind(&ctx.space_id); // ?space_pos
    for b in &ctx.filter_binds {
        mq = bind_as(mq, b);
    }
    for b in key_binds {
        mq = bind_as(mq, b);
    }
    for k in page_keys {
        mq = mq.bind(k.clone());
    }
    mq = mq.bind(GROUP_MEMBER_PREVIEW);
    for b in &sort.binds {
        mq = bind_as(mq, b);
    }
    let member_rows: Vec<GroupMemberRow> = if ctx.has_fulltext() {
        mq.fetch_all(pool).await.map_err(map_fts_error)?
    } else {
        mq.fetch_all(pool).await?
    };

    // Distribute members back into their buckets, preserving the group order
    // (the `buckets` page order). The
    // member query returns rows window-ordered within each partition, but the
    // overall row order across partitions is unspecified, so bucket by key.
    // Trusted internal keys (group-key strings we produced) — use `FxHashMap`
    // per the crate convention (cf. `backlink/grouped.rs`), avoiding the
    // std SipHash cost we don't need for non-adversarial keys.
    use rustc_hash::FxHashMap;
    let mut by_key: FxHashMap<String, Vec<QueryResultRow>> = FxHashMap::default();
    for m in member_rows {
        by_key.entry(m.gkey).or_default().push(QueryResultRow {
            score: m.rank,
            block: m.block,
        });
    }
    Ok(by_key)
}

fn query_group(bucket: &GroupBucketRow, members: Vec<QueryResultRow>) -> QueryGroup {
    QueryGroup {
        key: bucket.gkey.clone(),
        count: bucket.gcount,
        members,
        aggregates: bucket.aggregates.clone(),
        groups: Vec::new(),
        group_count: None,
    }
}

fn with_members(
    buckets: &[GroupBucketRow],
    mut by_key: rustc_hash::FxHashMap<String, Vec<QueryResultRow>>,
) -> Vec<QueryGroup> {
    buckets
        .iter()
        .map(|b| query_group(b, by_key.remove(&b.gkey).unwrap_or_default()))
        .collect()
}

/// The grouped response over the page's `groups`, which `buckets` ends.
fn grouped_page_response(
    buckets: &[GroupBucketRow],
    groups: Vec<QueryGroup>,
    has_more: bool,
    total_count: Option<i64>,
    aggregates: Vec<AggregateResult>,
) -> Result<AdvancedQueryResponse, AppError> {
    let next_cursor = if has_more {
        let last = buckets.last().expect("has_more implies non-empty");
        Some(
            GroupCursor {
                version: GROUP_CURSOR_VERSION,
                sort: last.gsort.map(f64::to_bits),
                count: last.gcount,
                key: last.gkey.clone(),
            }
            .encode()?,
        )
    } else {
        None
    };

    Ok(AdvancedQueryResponse {
        rows: Vec::new(),
        groups,
        next_cursor,
        has_more,
        total_count,
        aggregates,
    })
}
