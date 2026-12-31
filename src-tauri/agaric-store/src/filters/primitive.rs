//! `FilterPrimitive` enum + `Projection` trait.
//!
//! See `crate::filters` module docs for the broader rationale. This file
//! defines the types; per-surface implementations live in their own
//! `impl Projection for PagesProjection` / `SearchProjection` blocks.
//!
//! **Wire format:** [`FilterPrimitive`] (and its value sub-types
//! [`PropertyPredicate`], [`PropertyValue`], [`LastEditedSpec`],
//! [`SnippetSpec`]) is exposed on the IPC boundary via `serde` + `specta::Type`.
//! The enum is internally-tagged (`#[serde(tag = "type")]`, PascalCase
//! variant names) so the regenerated TS renders a clean discriminated
//! union — matching the `BacklinkFilter` convention in
//! `src-tauri/src/backlink/types.rs`. The compilation internals
//! ([`Bind`], [`WhereClause`], [`Projection`], the projection structs)
//! stay backend-only — they are NOT serde/specta.

use super::datetime_operand::LocalDay;
use crate::db::IGNORE_CASE;
use crate::fts::glob_spellings;
use agaric_core::date_validation::{is_valid_iso_date, local_day_start};
use agaric_core::error::{AppError, ValidationCode};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

// ── Primitive enum ────────────────────────────────────────────────────────

/// One filter atom in a compound-filter expression. Variants are tagged
/// so the cross-surface SQL composer can dispatch via match.
///
/// **Wire shape:** internally-tagged on `"type"` with
/// PascalCase variant names, matching `BacklinkFilter`. Every variant is
/// a struct variant (single-field where the prior backend-only shape used
/// a newtype) because `serde`'s internally-tagged representation does not
/// support newtype variants wrapping a primitive — and struct variants
/// give the frontend a self-describing field name (`{ type: "Tag", tag }`
/// rather than a bare positional value).
// NOTE: `Eq` is intentionally NOT derived — #1280 added the `Num { value: f64 }`
// property value (via `PropertyPredicate`), and `f64` is not `Eq`. `PartialEq`
// is sufficient for the tests / round-trip assertions.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(tag = "type")]
pub enum FilterPrimitive {
    /// Shared — block carries this tag, or a tag named under it
    /// (`projects/web` under `projects`), attached or written inline.
    Tag { tag: String },
    /// Shared — block carries `tag` via an ATTACHED `block_tags` row OR an
    /// inline `block_tag_refs` reference (`source_id`), as the legacy
    /// `query_by_tags`/`filtered_blocks_query` paths match. This leaf is the
    /// one tag: unlike for `Tag`, a tag nested under it does not match.
    TagOrRef { tag: String },
    /// Block carries `tag`, or a tag nested under it, attached, written inline
    /// or inherited from an ancestor: the search syntax's `under:`.
    TagUnder { tag: String },
    /// Shared — block's `parent_id` equals `parent` (its direct children).
    ChildOf { parent: String },
    /// Shared — page name matches the GLOB pattern. `exclude=true`
    /// becomes a `NOT IN (...)` sub-select; otherwise an `IN (...)`.
    PathGlob { pattern: String, exclude: bool },
    /// Shared — block carries a property matching this predicate.
    ///
    /// Invalid states are unrepresentable: the predicate is a
    /// single nested [`PropertyPredicate`] enum rather than a separate
    /// `op` + `Option<value>` pair. This guarantees by construction that
    /// `Eq`/`Ne` ALWAYS carry a value and `Exists`/`NotExists` NEVER do —
    /// the "partial" states (`Eq` with no value, `Exists` with a value)
    /// are simply not expressible, so `compile_has_property` needs no
    /// `unsupported()` fallback.
    HasProperty {
        key: String,
        predicate: PropertyPredicate,
    },
    /// Shared — block's `last_modified_at` falls in this window.
    LastEdited { spec: LastEditedSpec },
    /// Shared — block's owning page lives in this space.
    Space { space_id: String },
    /// Shared — block's `priority` is in `values` (or IS NULL when
    /// `is_null`). `exclude=true` negates the membership test. Multi-value
    /// to support the chip vocabulary; the single-value backlink `Priority`
    /// leaf routes to `{ values: [priority], is_null: false, exclude: false }`.
    Priority {
        values: Vec<String>,
        #[serde(default)]
        is_null: bool,
        #[serde(default)]
        exclude: bool,
    },
    /// #1280 — block's `todo_state` is in `values` (or IS NULL when
    /// `is_null`). `exclude=true` negates the membership test. Multi-value
    /// to support the chip vocabulary; the single-value backlink `TodoState`
    /// leaf routes to `{ values: [state], is_null: false, exclude: false }`.
    State {
        values: Vec<String>,
        #[serde(default)]
        is_null: bool,
        #[serde(default)]
        exclude: bool,
    },
    /// #1280 — block's `block_type` is in `values`. `exclude=true` negates.
    /// The single-value backlink `BlockType` leaf routes to
    /// `{ values: [block_type], exclude: false }`.
    BlockType { values: Vec<String>, exclude: bool },
    /// #1280 — block's `due_date` matches the date predicate.
    DueDate { predicate: DatePredicate },
    /// #1280 — block's `scheduled_date` matches the date predicate.
    Scheduled { predicate: DatePredicate },
    /// #1280 — block was created (by ULID-prefix range) at or after `after`
    /// and before `before`. Bounds are ISO dates; the projection converts
    /// each to a ULID prefix and compares `b.id`. Routes the backlink
    /// `CreatedInRange` leaf.
    Created {
        after: Option<String>,
        before: Option<String>,
    },
    // ── #1455 relational / multi-hop predicates ───────────────────
    /// #1455 — block has an OUTBOUND link to the concrete `target` block id.
    /// [`Relation::LinksTo`] takes a filter on the page instead.
    LinksTo { target: String },
    /// #1455 — block has an INBOUND link FROM the page `source`: a link held
    /// by any live block on that page, its title row included (links are
    /// stored against the block that holds them).
    /// [`Relation::LinkedFrom`] takes a filter on the page instead.
    LinkedFrom { source: String },
    /// #1455 — block's PARENT row satisfies the nested `matcher` expression:
    /// `EXISTS (SELECT 1 FROM blocks p WHERE p.id = b.parent_id AND
    /// (<matcher compiled against the parent row `p`>))`. The boxed
    /// [`FilterExpr`](crate::filters::FilterExpr) is compiled against the parent alias `p` rather than the
    /// outer `b`. Recursion (a `HasParentMatching` whose matcher itself
    /// contains another `HasParentMatching`) is bounded by
    /// [`FilterExpr::MAX_DEPTH`](crate::filters::FilterExpr::MAX_DEPTH): the
    /// depth gate descends into the boxed matcher (#1455), so the compile
    /// recursion cannot run away.
    HasParentMatching {
        matcher: Box<crate::filters::FilterExpr>,
    },
    /// A live block that `by` leads to satisfies the nested `matcher`: "on a
    /// page that is tagged `#client`".
    Related {
        by: Relation,
        matcher: Box<crate::filters::FilterExpr>,
    },
    // ── Pages-only ────────────────────────────────────────────────
    /// Pages-only — page has no inbound links AND no outbound links.
    /// (`HasNoInboundLinks` is the looser inbound-only sibling.)
    Orphan,
    /// Pages-only — page has zero non-title descendants. Per
    /// "Page
    /// whose only block is its own title row (zero non-title
    /// descendants)". Backed by `pages_cache.child_block_count == 0`.
    Stub,
    /// Pages-only — page has no inbound links (looser than `Orphan`).
    HasNoInboundLinks,
    // ── Search-only ───────────────────────────────────────────────
    /// Search-only — regex pattern over block content.
    Regex { pattern: String },
    /// Search-only — case-sensitive match toggle (post-FTS filter).
    CaseSensitive { enabled: bool },
    /// Search-only — whole-word match toggle (ASCII `\b` semantics).
    WholeWord { enabled: bool },
    /// Search-only — FTS5 `snippet()` window spec.
    Snippet { spec: SnippetSpec },
}

/// How [`FilterPrimitive::Related`] gets from a block to the block its matcher
/// tests.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(tag = "type")]
pub enum Relation {
    /// The page the block is on. A page is on itself.
    Page,
    /// A page the block's text links to, as `LinksTo` reads it.
    LinksTo,
    /// A page with a link to the block anywhere on it, as `LinkedFrom` reads it.
    LinkedFrom,
    /// A page the block's `key` property holds, alone or in a list.
    Property { key: String },
    /// Any block under the block, at any depth.
    Below,
}

/// Predicate on a `has-property:` primitive.
///
/// Invalid states are unrepresentable: a single internally-tagged
/// enum fuses the operator with its operand. `Eq`/`Ne` carry a
/// mandatory [`PropertyValue`]; `Exists`/`NotExists` carry none. A
/// split shape — `op: PropertyOp` plus `value: Option<PropertyValue>`
/// — would admit two nonsensical combinations (`Eq` with no value,
/// `Exists` with a value) that would each need rejecting at compile
/// time with an `unsupported()` sentinel. Folding the operand into the
/// operator variant keeps those states out of the type entirely.
///
/// **Wire shape:** internally-tagged on `"type"` (PascalCase) so the TS
/// union reads `{ type: "Exists" } | { type: "NotExists" }
/// | { type: "Eq", value: PropertyValue } | { type: "Ne", value: PropertyValue }`.
// NOTE: `Eq` is intentionally NOT derived — see `FilterPrimitive` (the `Num`
// property value carries an `f64`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(tag = "type")]
pub enum PropertyPredicate {
    /// Property key exists (no value comparison).
    Exists,
    /// Property key does NOT exist.
    NotExists,
    /// Property value equals the given operand. `Text` compares
    /// `value_text`; `Ref` compares `value_ref`.
    Eq { value: PropertyValue },
    /// Property value does NOT equal the given operand (the block has no
    /// matching `(key, value)` row). `Text` compares `value_text`; `Ref`
    /// compares `value_ref`.
    Ne { value: PropertyValue },
    /// #1280 — property value is strictly less than the operand. The
    /// compared column is chosen from the [`PropertyValue`] variant (see
    /// `property_value_column`).
    Lt { value: PropertyValue },
    /// #1280 — property value is strictly greater than the operand.
    Gt { value: PropertyValue },
    /// #1280 — property value is less than or equal to the operand.
    Lte { value: PropertyValue },
    /// #1280 — property value is greater than or equal to the operand.
    Gte { value: PropertyValue },
    /// #1280 — property value contains the operand as a substring
    /// (`LIKE '%v%' ESCAPE '\'`). Meaningless on a `Num` value → `1=0`.
    Contains { value: PropertyValue },
    /// #1280 — property value starts with the operand (`LIKE 'v%' ESCAPE
    /// '\'`). Meaningless on a `Num` value → `1=0`.
    StartsWith { value: PropertyValue },
    /// Property value is from `from` to `to`, both included. For a list, one
    /// item is: `Gte` and `Lte` AND-ed would take an item each. Two operands of
    /// different kinds match nothing.
    Between {
        from: PropertyValue,
        to: PropertyValue,
    },
}

/// The right-hand-side value type for `HasProperty`.
///
/// Internally-tagged on `"type"` (PascalCase) so the TS union reads
/// `{ type: "Text", value } | { type: "Ref", value }`.
// NOTE: `Eq` is intentionally NOT derived — the `Num` variant carries an
// `f64`, and `f64` is not `Eq`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(tag = "type")]
pub enum PropertyValue {
    Text {
        value: String,
    },
    /// References another block via `block_properties.value_ref`.
    Ref {
        value: String,
    },
    /// #1280 — a numeric value compared against `block_properties.value_num`.
    /// Bound as [`Bind::Real`] so it keeps its native SQLite REAL affinity.
    Num {
        value: f64,
    },
    /// #1280 — an ISO-TEXT date value compared against
    /// `block_properties.value_date` (a TEXT column). Bound as
    /// [`Bind::Text`] — lexical ISO comparison, same as the backlink
    /// `PropertyDate` leaf.
    Date {
        value: String,
    },
    /// A calendar day against a `datetime` key, which each row reads
    /// by its form ([`LocalDay::test`]). Built by
    /// [`read_datetime_operands`](crate::filters::datetime_operand::read_datetime_operands),
    /// never sent by a client.
    #[serde(skip)]
    #[specta(skip)]
    DatetimeDay(LocalDay),
}

/// #1280 — a predicate over a TEXT-ISO date column (`blocks.due_date`,
/// `blocks.scheduled_date`, or any `YYYY-MM-DD[...]` column). Comparisons
/// are **lexical**: ISO-8601 dates sort the same byte-wise as
/// chronologically, so `'2026-01-02' > '2026-01-01'` holds as a string
/// compare.
///
/// Internally-tagged on `"type"` (PascalCase). The TS union reads
/// `{ type: "IsNull" } | { type: "Before", date } | { type: "After", date }
/// | { type: "OnOrBefore", date } | { type: "OnOrAfter", date }
/// | { type: "On", date } | { type: "Between", from, to }`.
///
/// **`On` and the calendar-day rule:** `On YYYY-MM-DD` means "the whole
/// calendar day". The Pages/Backlink `due_date`/`scheduled_date` columns
/// store *pure* `YYYY-MM-DD` (no time component), so a lexical `= ?` already
/// matches the whole day — that is the form
/// `BacklinkProjection`'s [`compile_due_date`](Projection::compile_due_date) /
/// [`compile_scheduled`](Projection::compile_scheduled) emit, byte-identical
/// to the legacy backlink `DueDate{Eq}` leaf (the resolver oracle treats the
/// column as DATE-exact).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(tag = "type")]
pub enum DatePredicate {
    /// The column is NULL (unset).
    IsNull,
    /// Strictly before the given date (`< 'date'`).
    Before { date: String },
    /// Strictly after the given date (`> 'date'`).
    After { date: String },
    /// On or before the given date (`<= 'date'`).
    OnOrBefore { date: String },
    /// On or after the given date (`>= 'date'`).
    OnOrAfter { date: String },
    /// Exactly on the given calendar day. See the type-level doc for the
    /// day-expansion rule.
    On { date: String },
    /// Inclusive range `BETWEEN 'from' AND 'to'`.
    Between { from: String, to: String },
}

/// `edited:` time-window spec.
///
/// Internally-tagged on `"type"` (PascalCase) so the TS union reads
/// `{ type: "Rolling", days } | { type: "Range", start, end }
/// | { type: "OlderThan", days }`.
///
/// The existing variants already cover the full last-edited bucket
/// vocabulary, so no `LastEditedBucket` variant is needed — the parser
/// maps each chip token to one of these variants:
///
/// | Chip token            | Variant                  |
/// |-----------------------|--------------------------|
/// | `edited:today`        | `Rolling { days: 1 }`    |
/// | `edited:this-week`    | `Rolling { days: 7 }`    |
/// | `edited:this-month`   | `Rolling { days: 30 }`   |
/// | `edited:older`        | `OlderThan { days: 30 }` |
/// | `edited:7d`           | `Rolling { days: 7 }`    |
/// | `edited:>=YYYY-MM-DD` | `Range { .. }`           |
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(tag = "type")]
pub enum LastEditedSpec {
    /// Rolling N-days window. `Today`, `ThisWeek`, `ThisMonth` map to
    /// 1 / 7 / 30. Custom values are accepted but documented as
    /// "rolling, not calendar".
    Rolling { days: u32 },
    /// Absolute date range (ISO 8601 dates, inclusive on both ends).
    Range { start: String, end: String },
    /// Older than the given rolling N-days window (the inverse of
    /// `Rolling`). Used by the `edited:older` chip.
    OlderThan { days: u32 },
}

impl LastEditedSpec {
    /// Reject a `Range` bound the compiler cannot parse. Every surface that
    /// accepts a spec from IPC or a persisted query runs this at its boundary,
    /// because `compile_last_edited_against` panics on a malformed
    /// bound rather than silently matching nothing.
    ///
    /// Bounds compare against `op_log.created_at` (full ISO timestamps), so a
    /// bare calendar date (`YYYY-MM-DD`) or a full RFC 3339 timestamp is
    /// accepted. The error carries `ValidationCode::InvalidDateFilter`, the
    /// code the frontend keys on.
    ///
    /// This runs `last_edited_bound_ms` — the same parse the compiler runs, so
    /// anything this accepts, the compiler can parse. Checking a looser grammar
    /// here would let a bound through that aborts there.
    pub fn validate(&self) -> Result<(), AppError> {
        let Self::Range { start, end } = self else {
            return Ok(());
        };
        for (label, value, edge) in [
            ("range start", start, DayEdge::Start),
            ("range end", end, DayEdge::End),
        ] {
            if last_edited_bound_ms(value, edge).is_none() {
                return Err(AppError::validation_coded(
                    ValidationCode::InvalidDateFilter,
                    format!("{label} expected YYYY-MM-DD or RFC 3339, got '{value}'"),
                ));
            }
        }
        Ok(())
    }
}

impl FilterPrimitive {
    /// Reject a date this leaf's compiler would panic on, drop or misorder.
    pub fn validate_dates(&self) -> Result<(), AppError> {
        match self {
            Self::LastEdited { spec } => spec.validate(),
            Self::DueDate { predicate } | Self::Scheduled { predicate } => predicate.validate(),
            Self::Created { after, before } => {
                crate::backlink::filters::resolve_range_bound(after.as_ref())?;
                crate::backlink::filters::resolve_range_bound(before.as_ref())?;
                Ok(())
            }
            _ => Ok(()),
        }
    }
}

impl DatePredicate {
    /// Reject a date the lexical compare would misorder (`2026-1-5` sorts after
    /// `2026-10-01`) and a `Between` whose `from` is after its `to`, so a bad
    /// range is an error rather than a silent empty or wrong result.
    pub fn validate(&self) -> Result<(), AppError> {
        let dates = match self {
            Self::IsNull => Vec::new(),
            Self::Before { date }
            | Self::After { date }
            | Self::OnOrBefore { date }
            | Self::OnOrAfter { date }
            | Self::On { date } => vec![date],
            Self::Between { from, to } => vec![from, to],
        };
        for date in dates {
            agaric_core::date_validation::validate_date_format(date)?;
        }
        if let Self::Between { from, to } = self
            && from > to
        {
            return Err(AppError::validation_coded(
                ValidationCode::InvalidDateFilter,
                format!("date range from '{from}' is after to '{to}'"),
            ));
        }
        Ok(())
    }
}

/// Which end of a bare date a `Range` bound is: its first instant on this
/// device, or its last, so that daytime edits on the end day are included.
#[derive(Clone, Copy)]
enum DayEdge {
    Start,
    End,
}

/// Epoch-ms for one `LastEdited` `Range` bound, or `None` when the bound is not
/// a timestamp this can parse.
///
/// A bound that already carries a `T` is a full RFC 3339 instant and converts
/// verbatim; a bare calendar date is that `edge` of the day. Both
/// [`LastEditedSpec::validate`] and [`compile_last_edited_against`] go
/// through here, so the set of strings they accept cannot drift apart.
fn last_edited_bound_ms(value: &str, edge: DayEdge) -> Option<i64> {
    if !is_valid_iso_date(value) {
        let instant = chrono::DateTime::parse_from_rfc3339(value).ok()?;
        return Some(instant.timestamp_millis());
    }
    let day: chrono::NaiveDate = value.parse().ok()?;
    let start_ms = |day| Some(local_day_start(day, &chrono::Local)?.timestamp_millis());
    match edge {
        DayEdge::Start => start_ms(day),
        DayEdge::End => Some(start_ms(day.succ_opt()?)? - 1),
    }
}

/// SQL for the creation time (epoch-ms) embedded in a block id: a ULID's
/// first 10 Crockford base32 chars are its big-endian creation ms. NULL when
/// `id_expr` is not a 26-char ULID, so a caller's `COALESCE` falls through.
pub fn ulid_created_ms_sql(id_expr: &str) -> String {
    const CROCKFORD: &str = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
    let time_chars = "[0-9A-HJKMNP-TV-Z]".repeat(9);
    let digits: Vec<String> = (1..=10_u32)
        .map(|i| {
            let weight = 32_i64.pow(10 - i);
            format!("(instr('{CROCKFORD}', substr({id_expr}, {i}, 1)) - 1) * {weight}")
        })
        .collect();
    // `length`, not GLOB `?`: `SqlFragment` splits a fragment on every `?`.
    format!(
        "CASE WHEN length({id_expr}) = 26 AND {id_expr} GLOB '[0-7]{time_chars}*' \
         THEN {} END",
        digits.join(" + ")
    )
}

/// SQL for a block's last-edited time (epoch-ms): its newest op, else its
/// creation time. Op-log compaction deletes old ops, so the op log alone would
/// make every block untouched for 90 days read as never edited.
pub fn last_edited_ms_sql(id_expr: &str) -> String {
    format!(
        "COALESCE((SELECT MAX(created_at) FROM op_log WHERE block_id = {id_expr}), {})",
        ulid_created_ms_sql(id_expr)
    )
}

/// The `LastEdited` comparison against `last_edited`, an epoch-ms SQL
/// expression that is never NULL.
///
/// **End-of-day inclusivity:** the Range `end` bound is a *user-facing
/// calendar window* — selecting `… AND 2026-03-01` means "up to and including
/// all of March 1st". A bare (`YYYY-MM-DD`) `end` is the last instant of that
/// day on this device, a bare `start` its first.
/// A full RFC 3339 bound (also accepted by
/// [`LastEditedSpec::validate`]) is converted verbatim.
///
/// The "now − N days" boundary is computed in SQLite as epoch-ms:
/// `CAST(strftime('%s','now',?) AS INTEGER) * 1000` (the `?` is the
/// `-N days` modifier), matching the column's units.
fn compile_last_edited_against(spec: &LastEditedSpec, last_edited: &str) -> WhereClause {
    // Every surface runs `LastEditedSpec::validate` at its boundary,
    // against this same function, so `None` here means a validation bypass.
    // An epoch-0 bound matches nothing, so the user's filter would quietly
    // return the wrong rows — fail loudly in every build instead.
    fn to_ms(value: &str, edge: DayEdge) -> i64 {
        last_edited_bound_ms(value, edge).unwrap_or_else(|| {
            panic!(
                "last_edited Range bound must be a timestamp \
                 `LastEditedSpec::validate` accepts, got '{value}'"
            )
        })
    }
    match spec {
        LastEditedSpec::Rolling { days } => WhereClause::new(
            format!("{last_edited} >= (CAST(strftime('%s', 'now', ?) AS INTEGER) * 1000)"),
            vec![Bind::Text(format!("-{days} days"))],
        ),
        LastEditedSpec::OlderThan { days } => WhereClause::new(
            format!("{last_edited} < (CAST(strftime('%s', 'now', ?) AS INTEGER) * 1000)"),
            vec![Bind::Text(format!("-{days} days"))],
        ),
        LastEditedSpec::Range { start, end } => WhereClause::new(
            format!("{last_edited} >= ? AND {last_edited} <= ?"),
            vec![
                Bind::Int(to_ms(start, DayEdge::Start)),
                Bind::Int(to_ms(end, DayEdge::End)),
            ],
        ),
    }
}

/// Snippet-rendering parameters threaded through to the FTS5 `snippet()`
/// builtin. The SQL composition lives in `fts::search`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct SnippetSpec {
    pub max_tokens: u32,
    pub left_marker: String,
    pub right_marker: String,
}

// ── Where-clause composition ──────────────────────────────────────────────

/// SQL fragment produced by a `Projection::compile_*` call. Always a
/// boolean-valued expression: the caller AND-joins multiple fragments.
///
/// `binds` holds the positional parameter values in left-to-right
/// order. The composer threads them into the final `sqlx::query_as`
/// via a single `bind` chain. An `Unsupported` clause is the projection's
/// way of saying "this primitive doesn't apply on my surface" — the
/// caller MUST filter these out at parse time (allow-list gate) so they
/// never reach SQL.
#[derive(Debug, Clone, PartialEq)]
pub struct WhereClause {
    pub sql: String,
    pub binds: Vec<Bind>,
    /// Explicit "this projection does not support this primitive" flag —
    /// a dedicated field rather than grepping `sql` for an
    /// `/* UNSUPPORTED */` substring, which would misread any normal
    /// fragment containing that exact text. `false` for every real
    /// fragment; only [`WhereClause::unsupported`] sets it `true`.
    pub unsupported: bool,
}

impl WhereClause {
    pub fn new(sql: impl Into<String>, binds: Vec<Bind>) -> Self {
        Self {
            sql: sql.into(),
            binds,
            unsupported: false,
        }
    }

    /// Sentinel value for "this projection does not support this
    /// primitive". Distinct from a true `WHERE 1=0` because callers
    /// should never emit this to SQL — the allow-list gate is the
    /// production-side protection. The cross-surface default `compile_*`
    /// methods (Pages-only on Search, Search-only on Pages) return this;
    /// `HasProperty` itself never does — both surfaces compile it.
    pub fn unsupported() -> Self {
        Self {
            sql: String::from("1=0 /* UNSUPPORTED */"),
            binds: Vec::new(),
            unsupported: true,
        }
    }

    /// Reads the explicit boolean flag instead of substring-matching
    /// the SQL text.
    pub fn is_unsupported(&self) -> bool {
        self.unsupported
    }
}

/// Bind shape for `WhereClause::binds`. Three scalars cover every
/// primitive we currently emit; future primitives can extend.
#[derive(Debug, Clone, PartialEq)]
pub enum Bind {
    Text(String),
    Int(i64),
    /// A real (`f64`) value. Emitted by the property `Num`-valued
    /// predicates routed through `BacklinkProjection` so a numeric property
    /// value keeps its native SQLite affinity rather than being stringified.
    Real(f64),
}

// ── Projection trait ─────────────────────────────────────────────────────

/// The canonical row alias every surface's base `SELECT … FROM … <alias>`
/// binds the block row to (`b`). It is the DEFAULT alias each `compile_*`
/// leaf emits its column references against. The advanced-query
/// `has-parent-matching` path is the only caller that supplies a different
/// alias (`p1`, `p2`, … for successive parent levels) so a compiled sub-
/// expression references the parent row directly at COMPILE time, instead of
/// a byte-rewrite of already-emitted SQL.
pub const DEFAULT_ROW_ALIAS: &str = "b";

/// Per-surface compiler. Implementations decide which primitives are
/// supported and how each compiles to SQL on their schema.
///
/// Every `compile_*` leaf takes the row `alias` its column references are
/// emitted against. Callers pass [`DEFAULT_ROW_ALIAS`] (`b`) for the base
/// row; the advanced-query parent-matching path passes a per-level parent
/// alias so the sub-expression is compiled directly onto the parent row.
pub trait Projection {
    /// Primitive keys this projection's parser accepts. Tokens outside
    /// this set are rejected at parse time with a typed error before
    /// they reach `compile_*`. The constant is also surfaced to the
    /// frontend (via the chip-row's Add-Filter popover allowlist).
    fn allowed_keys() -> &'static HashSet<&'static str>
    where
        Self: Sized;

    fn compile_tag(&self, tag: &str, alias: &str) -> WhereClause;
    fn compile_tag_or_ref(&self, tag: &str, alias: &str) -> WhereClause;
    fn compile_child_of(&self, parent: &str, alias: &str) -> WhereClause;
    fn compile_path_glob(&self, pattern: &str, exclude: bool, alias: &str) -> WhereClause;
    fn compile_has_property(
        &self,
        key: &str,
        predicate: &PropertyPredicate,
        alias: &str,
    ) -> WhereClause;
    fn compile_last_edited(&self, spec: &LastEditedSpec, alias: &str) -> WhereClause;
    fn compile_space(&self, space_id: &str, alias: &str) -> WhereClause;
    fn compile_priority(
        &self,
        values: &[String],
        is_null: bool,
        exclude: bool,
        alias: &str,
    ) -> WhereClause;

    fn compile_tag_under(&self, _tag: &str, _alias: &str) -> WhereClause {
        WhereClause::unsupported()
    }

    // Shared metadata primitives; default to `unsupported` so a
    // projection only opts in by overriding (currently `BacklinkProjection`).
    fn compile_state(
        &self,
        _values: &[String],
        _is_null: bool,
        _exclude: bool,
        _alias: &str,
    ) -> WhereClause {
        WhereClause::unsupported()
    }
    fn compile_block_type(&self, _values: &[String], _exclude: bool, _alias: &str) -> WhereClause {
        WhereClause::unsupported()
    }
    fn compile_due_date(&self, _predicate: &DatePredicate, _alias: &str) -> WhereClause {
        WhereClause::unsupported()
    }
    fn compile_scheduled(&self, _predicate: &DatePredicate, _alias: &str) -> WhereClause {
        WhereClause::unsupported()
    }
    fn compile_created(
        &self,
        _after: Option<&str>,
        _before: Option<&str>,
        _alias: &str,
    ) -> WhereClause {
        WhereClause::unsupported()
    }

    // #1455 relational predicates — default to `unsupported` so a projection
    // only opts in by overriding (`SearchProjection`, which `QueryProjection` reads).
    fn compile_links_to(&self, _target: &str, _alias: &str) -> WhereClause {
        WhereClause::unsupported()
    }
    fn compile_linked_from(&self, _source: &str, _alias: &str) -> WhereClause {
        WhereClause::unsupported()
    }
    /// Compile `has-parent-matching`. The boxed sub-expression must be
    /// compiled against the PARENT row (alias `p`), not the outer `b`, so this
    /// needs `Self: Sized` to recurse through `compile_expr`. The default is
    /// `unsupported()`; only `QueryProjection` overrides it. The recursion is
    /// bounded by the caller's `FilterExpr::validate_depth` gate, which now
    /// descends into the boxed matcher.
    fn compile_has_parent_matching(
        &self,
        _matcher: &crate::filters::FilterExpr,
        _alias: &str,
    ) -> WhereClause
    where
        Self: Sized,
    {
        WhereClause::unsupported()
    }
    /// `related:` — default `unsupported()`; the advanced query implements it.
    fn compile_related(
        &self,
        _by: &Relation,
        _matcher: &crate::filters::FilterExpr,
        _alias: &str,
    ) -> WhereClause {
        WhereClause::unsupported()
    }

    // Pages-only — default to `unsupported`.
    fn compile_orphan(&self, _alias: &str) -> WhereClause {
        WhereClause::unsupported()
    }
    fn compile_stub(&self, _alias: &str) -> WhereClause {
        WhereClause::unsupported()
    }
    fn compile_has_no_inbound_links(&self, _alias: &str) -> WhereClause {
        WhereClause::unsupported()
    }

    // Search-only — default to `unsupported`.
    fn compile_regex(&self, _pattern: &str, _alias: &str) -> WhereClause {
        WhereClause::unsupported()
    }
    fn compile_case_sensitive(&self, _enabled: bool, _alias: &str) -> WhereClause {
        WhereClause::unsupported()
    }
    fn compile_whole_word(&self, _enabled: bool, _alias: &str) -> WhereClause {
        WhereClause::unsupported()
    }
    fn compile_snippet(&self, _spec: &SnippetSpec, _alias: &str) -> WhereClause {
        WhereClause::unsupported()
    }

    /// Compile a single primitive against the base row alias
    /// ([`DEFAULT_ROW_ALIAS`], `b`). Defaulted so per-surface impls just need
    /// the `compile_*` overrides.
    fn compile(&self, p: &FilterPrimitive) -> WhereClause
    where
        Self: Sized,
    {
        self.compile_on_alias(p, DEFAULT_ROW_ALIAS)
    }

    /// Compile a single primitive so its column references are emitted against
    /// `alias`. This is the alias-parameterised form of [`compile`](Projection::compile);
    /// the advanced-query `has-parent-matching` path calls it with a per-level
    /// parent alias (`p1`, `p2`, …) so a compiled sub-expression references the
    /// parent row directly, rather than post-hoc rewriting the emitted SQL.
    fn compile_on_alias(&self, p: &FilterPrimitive, alias: &str) -> WhereClause
    where
        Self: Sized,
    {
        match p {
            FilterPrimitive::Tag { tag } => self.compile_tag(tag, alias),
            FilterPrimitive::TagOrRef { tag } => self.compile_tag_or_ref(tag, alias),
            FilterPrimitive::TagUnder { tag } => self.compile_tag_under(tag, alias),
            FilterPrimitive::ChildOf { parent } => self.compile_child_of(parent, alias),
            FilterPrimitive::PathGlob { pattern, exclude } => {
                self.compile_path_glob(pattern, *exclude, alias)
            }
            FilterPrimitive::HasProperty { key, predicate } => {
                self.compile_has_property(key, predicate, alias)
            }
            FilterPrimitive::LastEdited { spec } => self.compile_last_edited(spec, alias),
            FilterPrimitive::Space { space_id } => self.compile_space(space_id, alias),
            FilterPrimitive::Priority {
                values,
                is_null,
                exclude,
            } => self.compile_priority(values, *is_null, *exclude, alias),
            FilterPrimitive::State {
                values,
                is_null,
                exclude,
            } => self.compile_state(values, *is_null, *exclude, alias),
            FilterPrimitive::BlockType { values, exclude } => {
                self.compile_block_type(values, *exclude, alias)
            }
            FilterPrimitive::DueDate { predicate } => self.compile_due_date(predicate, alias),
            FilterPrimitive::Scheduled { predicate } => self.compile_scheduled(predicate, alias),
            FilterPrimitive::Created { after, before } => {
                self.compile_created(after.as_deref(), before.as_deref(), alias)
            }
            FilterPrimitive::LinksTo { target } => self.compile_links_to(target, alias),
            FilterPrimitive::LinkedFrom { source } => self.compile_linked_from(source, alias),
            FilterPrimitive::HasParentMatching { matcher } => {
                self.compile_has_parent_matching(matcher, alias)
            }
            FilterPrimitive::Related { by, matcher } => self.compile_related(by, matcher, alias),
            FilterPrimitive::Orphan => self.compile_orphan(alias),
            FilterPrimitive::Stub => self.compile_stub(alias),
            FilterPrimitive::HasNoInboundLinks => self.compile_has_no_inbound_links(alias),
            FilterPrimitive::Regex { pattern } => self.compile_regex(pattern, alias),
            FilterPrimitive::CaseSensitive { enabled } => {
                self.compile_case_sensitive(*enabled, alias)
            }
            FilterPrimitive::WholeWord { enabled } => self.compile_whole_word(*enabled, alias),
            FilterPrimitive::Snippet { spec } => self.compile_snippet(spec, alias),
        }
    }
}

impl FilterPrimitive {
    /// Relative SQL-plan cost, used to order the
    /// compiled WHERE fragments so the index-backed primitives narrow the
    /// row set before the full-scan ones run. Lower = cheaper = emitted
    /// first.
    ///
    /// The mapping mirrors the plan's "SARGable?" / "Index hit" table:
    ///
    /// - **0 (index-backed):** `Tag`, `HasProperty`, `Space`,
    ///   `Stub`, `HasNoInboundLinks` — each hits an existing index
    ///   (`idx_block_props_key`, `idx_block_links_target_source`,
    ///   `idx_blocks_page_id`) or reads a materialised `pages_cache`
    ///   column.
    /// - **1 (per-row, cheap):** `Priority` (a single equality scan over
    ///   `blocks.priority`, no dedicated index) and `LastEdited` (on Search
    ///   and the advanced query a correlated `MAX(created_at)` subquery over
    ///   `op_log`, served per-row via `idx_op_log_block_created`; on Pages a
    ///   column compare — ranked by its costlier form).
    /// - **2 (GLOB):** `PathGlob`, always. It compiles to
    ///   `LOWER(title) GLOB ?` (#1320-A — the SAME dialect as Search;
    ///   `GLOB` + brace + `[class]` semantics). On Pages a pattern with a
    ///   literal head adds a range on `idx_pages_cache_title_nocase`,
    ///   but an unanchored one (every bare word, which
    ///   `prepare_globs` wraps as `*word*`) and every Search pattern still
    ///   scan `pages_cache`, so `PathGlob` ranks last among the SQL
    ///   primitives and never runs before a SARGable clause.
    /// - **3 (post-filter / correlated-subquery / non-SQL):** `Orphan`
    ///   plus the Search-only toggles (`Regex`, `CaseSensitive`,
    ///   `WholeWord`, `Snippet`). `Orphan`'s *inbound* half reads the
    ///   materialised `pc.inbound_link_count` (cheap), but its *outbound*
    ///   half is a page-wide `NOT EXISTS` over a **3-table correlated
    ///   subquery** (`block_links` ⋈ `blocks src` ⋈ `blocks tgt`,
    ///   correlated on `src.page_id = b.id`) with **no materialised
    ///   counterpart yet** — see `compile_orphan`. That outbound term
    ///   dominates the clause, so `Orphan` ranks in the expensive tier and
    ///   is emitted *after* any genuinely index-backed clause that can
    ///   Pre-narrow the page set (; matches the cost-ordering
    ///   rationale in `docs/architecture/filters.md`). The Search-only
    ///   toggles are never seen on the Pages surface (allowed-keys gate
    ///   rejects them) but rank here too so they never precede a SARGable
    ///   clause if a future surface admits them. When an
    ///   `outbound_link_count` column is eventually materialised, `Orphan`
    ///   becomes a pure index read and can drop back to `0`.
    #[must_use]
    pub fn cost_hint(&self) -> u8 {
        match self {
            FilterPrimitive::Tag { .. }
            // `TagOrRef` is `Tag` without the nested tags: a UNION of two
            // index-backed sub-selects (`block_tags.tag_id` +
            // `idx_block_tag_refs_tag`) — same index-backed tier as `Tag`.
            | FilterPrimitive::TagOrRef { .. }
            // One more index-backed arm, over `block_tag_inherited`.
            | FilterPrimitive::TagUnder { .. }
            // `ChildOf` is `b.parent_id = ?`, served by the `parent_id`
            // index — an index-backed equality, same tier as `Tag`.
            | FilterPrimitive::ChildOf { .. }
            | FilterPrimitive::HasProperty { .. }
            | FilterPrimitive::Space { .. }
            | FilterPrimitive::Stub
            | FilterPrimitive::HasNoInboundLinks
            // `DueDate`/`Scheduled` hit the partial indexes
            // `idx_blocks_due` / `idx_blocks_scheduled`; `Created` is a
            // `b.id` (PK) range — all genuinely index-backed.
            | FilterPrimitive::DueDate { .. }
            | FilterPrimitive::Scheduled { .. }
            | FilterPrimitive::Created { .. } => 0,
            // `Priority` is a per-row equality; `LastEdited` is at worst a
            // per-row correlated `MAX()` subquery (served via
            // `idx_op_log_block_created`) — both rank above a full LIKE scan.
            // `State`/`BlockType` are per-row column membership
            // tests with no dedicated index, ranking with `Priority`.
            FilterPrimitive::Priority { .. }
            | FilterPrimitive::LastEdited { .. }
            | FilterPrimitive::State { .. }
            // `LinksTo`/`LinkedFrom` are `EXISTS` subqueries served
            // by the `block_links` primary key / `idx_block_links_target`
            // (`LinkedFrom` adds a primary-key lookup of the source row to
            // read its page); cheap, but a correlated `EXISTS`
            // ranks just above a per-row column test.
            | FilterPrimitive::LinksTo { .. }
            | FilterPrimitive::LinkedFrom { .. }
            | FilterPrimitive::BlockType { .. } => 1,
            // `PathGlob` scans `pages_cache` unless its pattern has a
            // literal head (see the doc above). Ranked highest among the SQL
            // primitives.
            FilterPrimitive::PathGlob { .. } => 2,
            // `Orphan`'s outbound half is a 3-table correlated subquery with
            // No materialised counterpart — expensive tier,
            // emitted after any index-backed clause that can pre-narrow.
            FilterPrimitive::Orphan
            // `HasParentMatching` is a correlated `EXISTS` over a
            // re-scan of `blocks` whose body is itself an arbitrary compiled
            // sub-tree (potentially nested); emit it after any index-backed
            // clause that can pre-narrow the candidate rows.
            | FilterPrimitive::HasParentMatching { .. }
            | FilterPrimitive::Related { .. }
            | FilterPrimitive::Regex { .. }
            | FilterPrimitive::CaseSensitive { .. }
            | FilterPrimitive::WholeWord { .. }
            | FilterPrimitive::Snippet { .. } => 3,
        }
    }

    /// The filter this primitive holds for another block, if it holds one.
    #[must_use]
    pub fn matcher(&self) -> Option<&crate::filters::FilterExpr> {
        match self {
            FilterPrimitive::HasParentMatching { matcher }
            | FilterPrimitive::Related { matcher, .. } => Some(matcher),
            _ => None,
        }
    }

    /// [`matcher`](Self::matcher), to rewrite in place.
    pub fn matcher_mut(&mut self) -> Option<&mut crate::filters::FilterExpr> {
        match self {
            FilterPrimitive::HasParentMatching { matcher }
            | FilterPrimitive::Related { matcher, .. } => Some(matcher),
            _ => None,
        }
    }

    /// The allowed-keys token for this primitive, used by the
    /// per-surface allow-list gate. Mirrors the `&'static str` keys in
    /// [`PAGES_ALLOWED_KEYS`] / [`SEARCH_ALLOWED_KEYS`].
    #[must_use]
    pub fn allowed_key(&self) -> &'static str {
        match self {
            FilterPrimitive::Tag { .. } => "tag",
            // Ref-inclusive tag leaf — shares the `tag` allowed-key with `Tag`.
            FilterPrimitive::TagOrRef { .. } => "tag",
            FilterPrimitive::TagUnder { .. } => "tag-under",
            // Direct-children structural leaf — advanced-query-only key
            // (see `QUERY_ALLOWED_KEYS`).
            FilterPrimitive::ChildOf { .. } => "child-of",
            FilterPrimitive::PathGlob { .. } => "path",
            FilterPrimitive::HasProperty { .. } => "has-property",
            FilterPrimitive::LastEdited { .. } => "last-edited",
            FilterPrimitive::Space { .. } => "space",
            FilterPrimitive::Priority { .. } => "priority",
            FilterPrimitive::State { .. } => "state",
            FilterPrimitive::BlockType { .. } => "block-type",
            FilterPrimitive::DueDate { .. } => "due-date",
            FilterPrimitive::Scheduled { .. } => "scheduled",
            FilterPrimitive::Created { .. } => "created",
            FilterPrimitive::LinksTo { .. } => "links-to",
            FilterPrimitive::LinkedFrom { .. } => "linked-from",
            FilterPrimitive::HasParentMatching { .. } => "has-parent-matching",
            FilterPrimitive::Related { .. } => "related",
            FilterPrimitive::Orphan => "orphan",
            FilterPrimitive::Stub => "stub",
            FilterPrimitive::HasNoInboundLinks => "has-no-inbound-links",
            FilterPrimitive::Regex { .. } => "regex",
            FilterPrimitive::CaseSensitive { .. } => "case-sensitive",
            FilterPrimitive::WholeWord { .. } => "whole-word",
            FilterPrimitive::Snippet { .. } => "snippet",
        }
    }
}

// ── Glob → LIKE translation ──────────────────────────────────────────────

// ── Property-value column mapping ─────────────────────────────────────────

/// Map a [`PropertyValue`] to the `block_properties` column
/// it compares against plus the bound operand (carrying its native
/// affinity via [`Bind`]). The 4-column mapping:
///
/// | `PropertyValue` | column        | bind          |
/// |-----------------|---------------|---------------|
/// | `Text`          | `value_text`  | `Bind::Text`  |
/// | `Ref`           | `value_ref`   | `Bind::Text`  |
/// | `Num`           | `value_num`   | `Bind::Real`  |
/// | `Date`          | `value_date`  | `Bind::Text`  |
///
/// `Eq`/`Ne` and the `Lt`/`Gt`/`Lte`/`Gte` comparisons share this mapping;
/// only the surrounding `EXISTS`/`NOT EXISTS` wrapper + the SQL operator
/// differ. `Contains`/`StartsWith` build their own `LIKE` bind instead.
fn property_value_column(value: &PropertyValue) -> (&'static str, Bind) {
    match value {
        PropertyValue::Text { value } => ("value_text", Bind::Text(value.clone())),
        PropertyValue::Ref { value } => ("value_ref", Bind::Text(value.clone())),
        PropertyValue::Num { value } => ("value_num", Bind::Real(*value)),
        PropertyValue::Date { value } | PropertyValue::DatetimeDay(LocalDay { day: value, .. }) => {
            ("value_date", Bind::Text(value.clone()))
        }
    }
}

/// The text `held` is the text `operand`, whatever the case of its letters,
/// as `like_test` reads them: what *is* finds, *contains* finds too. The
/// options of a select, `key` in the space `space`, are told apart by case.
/// `operand` appears twice, so a bare `?` takes the value twice.
#[must_use]
pub fn text_is(held: &str, operand: &str, space: &str, key: &str) -> String {
    format!(
        "({held} = {operand} COLLATE {IGNORE_CASE} AND ({held} = {operand} OR NOT EXISTS \
         (SELECT 1 FROM property_definitions d WHERE d.space_id = {space} \
         AND d.key = {key} AND d.value_type = 'select')))"
    )
}

/// How a column is tested for a text that holds `value` (`contains`) or starts
/// with it, whatever the case of its letters: the operator, what follows its
/// operand, and the pattern to bind. `LIKE` folds ASCII letters only, so a
/// `value` with other letters is a `GLOB` that spells out their cases.
pub(crate) fn like_test(value: &str, contains: bool) -> (&'static str, &'static str, String) {
    if let Some(mut pattern) = glob_spellings(value, false) {
        if !contains {
            pattern.remove(0); // the `*` it begins with
        }
        return ("GLOB", "", pattern);
    }
    let escaped = agaric_core::sql_utils::escape_like(value);
    let head = if contains { "%" } else { "" };
    ("LIKE", " ESCAPE '\\'", format!("{head}{escaped}%"))
}

/// One item of the JSON array in `list` (a `block_properties.value_list`
/// column) satisfies `test`, as in `li.value {test}` (`= ?`, `< ?`,
/// `LIKE ? ESCAPE '\'`). Only the items of the compared value's kind count:
/// numbers for a `numeric` value, strings otherwise. That guard is the list's
/// `{col} IS NOT NULL`: SQLite orders every number below every text, so
/// without it `<` would match a number item against a text bound.
#[must_use]
pub fn any_list_item(list: &str, numeric: bool, test: &str) -> String {
    any_list_item_where(list, numeric, &format!("li.value {test}"))
}

/// [`any_list_item`] with a whole condition on the item `li.value`.
#[must_use]
pub fn any_list_item_where(list: &str, numeric: bool, condition: &str) -> String {
    let item_type = if numeric {
        "IN ('integer', 'real')"
    } else {
        "= 'text'"
    };
    format!("EXISTS (SELECT 1 FROM json_each({list}) li WHERE li.type {item_type} AND {condition})")
}

/// `{exists}` a row of `key` whose scalar or one of whose string items is
/// `{op}` `day`, each read by its form ([`LocalDay::test`]).
fn compile_property_day(
    key: &str,
    day: &LocalDay,
    op: &str,
    exists: &str,
    alias: &str,
) -> WhereClause {
    let mut binds = vec![Bind::Text(key.to_string())];
    let mut bind = |value: &str| {
        binds.push(Bind::Text(value.to_owned()));
        "?".to_owned()
    };
    let scalar = day.test("value_date", op, &mut bind);
    let item = any_list_item_where("value_list", false, &day.test("li.value", op, &mut bind));
    WhereClause::new(
        format!(
            "{exists} (SELECT 1 FROM block_properties \
             WHERE block_id = {alias}.id AND key = ? AND ({scalar} OR {item}))"
        ),
        binds,
    )
}

/// `Eq` (`negate = false`) or `Ne` (`negate = true`): a row of the key whose
/// scalar equals the value, or whose list holds an item that does.
/// `Ne` is its `NOT EXISTS`, so a block without the key matches it.
///
/// A day also equals the same day held as text, which is how a key with no
/// definition holds one: a value typed into a filter is a `Date` by its shape
/// alone. A text is equal as [`text_is`] says, and the text `true` or `false`
/// likewise equals a ticked or an unticked checkbox.
fn compile_property_eq(key: &str, value: &PropertyValue, negate: bool, alias: &str) -> WhereClause {
    let exists = if negate { "NOT EXISTS" } else { "EXISTS" };
    if let PropertyValue::DatetimeDay(day) = value {
        return compile_property_day(key, day, "=", exists, alias);
    }
    let (col, bind) = property_value_column(value);
    if let PropertyValue::Text { value: text } = value {
        let checkbox = match text.as_str() {
            "true" => " OR value_bool = 1",
            "false" => " OR value_bool = 0",
            _ => "",
        };
        let is = |held: &str| {
            text_is(
                held,
                "?",
                &format!("{alias}.space_id"),
                "block_properties.key",
            )
        };
        let item = any_list_item_where("value_list", false, &is("li.value"));
        return WhereClause::new(
            format!(
                "{exists} (SELECT 1 FROM block_properties \
                 WHERE block_id = {alias}.id AND key = ? AND ({}{checkbox} OR {item}))",
                is(col)
            ),
            vec![
                Bind::Text(key.to_string()),
                bind.clone(),
                bind.clone(),
                bind.clone(),
                bind,
            ],
        );
    }
    let item = any_list_item(
        "value_list",
        matches!(value, PropertyValue::Num { .. }),
        "= ?",
    );
    let mut binds = vec![Bind::Text(key.to_string()), bind.clone()];
    let as_other = match value {
        PropertyValue::Date { .. } => {
            binds.push(bind.clone());
            " OR value_text = ?"
        }
        _ => "",
    };
    binds.push(bind);
    WhereClause::new(
        format!(
            "{exists} (SELECT 1 FROM block_properties \
             WHERE block_id = {alias}.id AND key = ? AND ({col} = ?{as_other} OR {item}))"
        ),
        binds,
    )
}

/// Compile an ordered comparison (`<`/`>`/`<=`/`>=`) over a single
/// property column, guarding the column `IS NOT NULL` so a row missing the
/// value never spuriously matches (mirrors the backlink `PropertyNum`/
/// `PropertyDate`/`PropertyText` resolver semantics, which only consider
/// rows whose value column is non-NULL), or over any item of the row's list.
fn compile_property_compare(
    key: &str,
    op: &str,
    value: &PropertyValue,
    alias: &str,
) -> WhereClause {
    if let PropertyValue::DatetimeDay(day) = value {
        return compile_property_day(key, day, op, "EXISTS", alias);
    }
    let (col, bind) = property_value_column(value);
    let item = any_list_item(
        "value_list",
        matches!(value, PropertyValue::Num { .. }),
        &format!("{op} ?"),
    );
    WhereClause::new(
        format!(
            "EXISTS (SELECT 1 FROM block_properties \
             WHERE block_id = {alias}.id AND key = ? \
               AND (({col} IS NOT NULL AND {col} {op} ?) OR {item}))"
        ),
        vec![Bind::Text(key.to_string()), bind.clone(), bind],
    )
}

/// Compile `Between`: the scalar column, or one item of the row's list, is from
/// `from` to `to`, a day read per row as [`compile_property_day`] reads it.
fn compile_property_between(
    key: &str,
    from: &PropertyValue,
    to: &PropertyValue,
    alias: &str,
) -> WhereClause {
    let col = property_value_column(from).0;
    if col != property_value_column(to).0 {
        return WhereClause::new("1=0", Vec::new());
    }
    let mut binds = vec![Bind::Text(key.to_string())];
    let mut within = |held: &str| {
        [(from, ">="), (to, "<=")]
            .map(|(bound, op)| match bound {
                PropertyValue::DatetimeDay(day) => day.test(held, op, &mut |value: &str| {
                    binds.push(Bind::Text(value.to_owned()));
                    "?".to_owned()
                }),
                _ => {
                    binds.push(property_value_column(bound).1);
                    format!("{held} {op} ?")
                }
            })
            .join(" AND ")
    };
    let scalar = within(col);
    let item = any_list_item_where(
        "value_list",
        matches!(from, PropertyValue::Num { .. }),
        &within("li.value"),
    );
    WhereClause::new(
        format!(
            "EXISTS (SELECT 1 FROM block_properties \
             WHERE block_id = {alias}.id AND key = ? AND (({scalar}) OR {item}))"
        ),
        binds,
    )
}

/// Compile a substring (`Contains`) or prefix (`StartsWith`) match
/// ([`like_test`]), on the scalar column or on any string item of the
/// row's list. On a `Num` value the predicate is meaningless
/// (a numeric column has no substring), so it short-circuits to `1=0` —
/// exactly as the backlink `PropertyNum` resolver returns the empty set.
fn compile_property_like(
    key: &str,
    value: &PropertyValue,
    contains: bool,
    alias: &str,
) -> WhereClause {
    let (col, raw) = match value {
        PropertyValue::Text { value } => ("value_text", value.clone()),
        PropertyValue::Ref { value } => ("value_ref", value.clone()),
        PropertyValue::Date { value } => ("value_date", value.clone()),
        PropertyValue::Num { .. } | PropertyValue::DatetimeDay(_) => {
            return WhereClause::new("1=0", Vec::new());
        }
    };
    let (op, escape, pattern) = like_test(&raw, contains);
    let item = any_list_item("value_list", false, &format!("{op} ?{escape}"));
    WhereClause::new(
        format!(
            "EXISTS (SELECT 1 FROM block_properties \
             WHERE block_id = {alias}.id AND key = ? \
               AND (({col} IS NOT NULL AND {col} {op} ?{escape}) OR {item}))"
        ),
        vec![
            Bind::Text(key.to_string()),
            Bind::Text(pattern.clone()),
            Bind::Text(pattern),
        ],
    )
}

/// The text a column-backed key's `blocks` column is compared with. Those
/// columns hold text, so a `Num` is its shortest decimal form: `1`, as
/// `priority` stores it, not `1.0`.
pub(crate) fn column_text(value: &PropertyValue) -> String {
    match value {
        PropertyValue::Text { value }
        | PropertyValue::Ref { value }
        | PropertyValue::Date { value }
        | PropertyValue::DatetimeDay(LocalDay { day: value, .. }) => value.clone(),
        PropertyValue::Num { value } => value.to_string(),
    }
}

/// `HasProperty` on a key migration 0088 keeps out of `block_properties`
/// (`db::reserved_key_blocks_column`), compiled against `column`, its
/// alias-qualified `blocks` column. A NULL column is a key the block does not
/// hold, so each predicate reads as its `block_properties` form does.
pub(crate) fn compile_column_property(column: &str, predicate: &PropertyPredicate) -> WhereClause {
    let compare = |op: &str, value: &PropertyValue| {
        WhereClause::new(
            format!("{column} {op} ?"),
            vec![Bind::Text(column_text(value))],
        )
    };
    let like = |value: &PropertyValue, contains: bool| {
        let (op, escape, pattern) = like_test(&column_text(value), contains);
        WhereClause::new(
            format!("{column} {op} ?{escape}"),
            vec![Bind::Text(pattern)],
        )
    };
    match predicate {
        PropertyPredicate::Exists => WhereClause::new(format!("{column} IS NOT NULL"), Vec::new()),
        PropertyPredicate::NotExists => WhereClause::new(format!("{column} IS NULL"), Vec::new()),
        PropertyPredicate::Eq { value } => compare("=", value),
        PropertyPredicate::Ne { value } => WhereClause::new(
            format!("({column} IS NULL OR {column} <> ?)"),
            vec![Bind::Text(column_text(value))],
        ),
        PropertyPredicate::Lt { value } => compare("<", value),
        PropertyPredicate::Gt { value } => compare(">", value),
        PropertyPredicate::Lte { value } => compare("<=", value),
        PropertyPredicate::Gte { value } => compare(">=", value),
        PropertyPredicate::Contains { value } => like(value, true),
        PropertyPredicate::StartsWith { value } => like(value, false),
        PropertyPredicate::Between { from, to } => WhereClause::new(
            format!("({column} >= ? AND {column} <= ?)"),
            vec![Bind::Text(column_text(from)), Bind::Text(column_text(to))],
        ),
    }
}

/// Canonical Pages SQL for a multi-value text-membership leaf
/// (`state:` over `b.todo_state`), byte-shape identical to the legacy FTS
/// metadata oracle. INCLUDE mirrors
/// `fts::metadata_filter::append_text_in_or_null`; EXCLUDE mirrors
/// `append_text_not_in_or_not_null`. See the `compile_state` doc for the
/// per-branch rationale. An empty-and-null-less filter degenerates to the
/// no-op `1=1` (the legacy helpers emit no clause at all in that case).
fn in_or_null(column: &str, values: &[String], is_null: bool, exclude: bool) -> WhereClause {
    if values.is_empty() && !is_null {
        // Legacy helpers return early (emit nothing) → no-op.
        return WhereClause::new("1=1", Vec::new());
    }
    let placeholders = std::iter::repeat_n("?", values.len())
        .collect::<Vec<_>>()
        .join(", ");
    let mut parts: Vec<String> = Vec::new();
    if exclude {
        // EXCLUDE semantics. The shape depends on `is_null`:
        //
        // - `is_null == false` (plain `not-state:DONE`): keep NULL-state rows
        //   (they "are not in the excluded set"), so the NULL branch lives
        //   OUTSIDE the IN list, OR-joined — `(col IS NULL OR col NOT IN (…))`.
        //   This also sidesteps the 3-valued `NOT IN (…, NULL)` trap.
        //
        // - `is_null == true` (`not-state:DONE,none`): the user asked to
        //   exclude the listed values AND the NULL bucket. The two conditions
        //   must be AND-joined: `(col IS NOT NULL AND col NOT IN (…))`. The
        //   previous code OR-joined a `col IS NULL OR col NOT IN (…)` part with
        //   a `col IS NOT NULL` part, which is a tautology (every row hits one
        //   side or the other) — so the filter silently matched every row
        //   instead of excluding anything.
        if is_null {
            if values.is_empty() {
                // `not-state:none` only → drop NULL-state rows.
                parts.push(format!("{column} IS NOT NULL"));
            } else {
                // Exclude the listed values AND the NULL bucket.
                parts.push(format!(
                    "{column} IS NOT NULL AND {column} NOT IN ({placeholders})"
                ));
            }
        } else if !values.is_empty() {
            // Plain exclude: NULL branch OUTSIDE the IN list, OR-joined so
            // NULL-state rows are KEPT.
            parts.push(format!(
                "{column} IS NULL OR {column} NOT IN ({placeholders})"
            ));
        }
    } else {
        // `append_text_in_or_null`.
        if !values.is_empty() {
            parts.push(format!("{column} IN ({placeholders})"));
        }
        if is_null {
            parts.push(format!("{column} IS NULL"));
        }
    }
    WhereClause::new(
        format!("({})", parts.join(" OR ")),
        values.iter().cloned().map(Bind::Text).collect(),
    )
}

/// Canonical Pages SQL for a [`DatePredicate`] over a TEXT-ISO date
/// `column` (`b.due_date` / `b.scheduled_date`), byte-shape identical to the
/// legacy `fts::metadata_filter::append_date_predicate` oracle. Every
/// comparison (`On`/`Before`/`After`/`OnOrBefore`/`OnOrAfter`/`Between`)
/// guards `column IS NOT NULL` first; `On` is the legacy **exact** `= ?`
/// (DateOp::Eq) — the Pages/FTS columns store pure `YYYY-MM-DD`, so an exact
/// compare already matches the whole day. This is
/// the one shape that DEVIATES from `BacklinkProjection::compile_due_date`'s
/// guard-less `b.col = ?`: the legacy FTS oracle guards `IS NOT NULL`, and
/// matching that oracle is the contract for the Search-path cutover.
fn pages_date_predicate(predicate: &DatePredicate, column: &str) -> WhereClause {
    match predicate {
        DatePredicate::IsNull => WhereClause::new(format!("{column} IS NULL"), Vec::new()),
        DatePredicate::On { date } => WhereClause::new(
            format!("({column} IS NOT NULL AND {column} = ?)"),
            vec![Bind::Text(date.clone())],
        ),
        DatePredicate::Before { date } => WhereClause::new(
            format!("({column} IS NOT NULL AND {column} < ?)"),
            vec![Bind::Text(date.clone())],
        ),
        DatePredicate::After { date } => WhereClause::new(
            format!("({column} IS NOT NULL AND {column} > ?)"),
            vec![Bind::Text(date.clone())],
        ),
        DatePredicate::OnOrBefore { date } => WhereClause::new(
            format!("({column} IS NOT NULL AND {column} <= ?)"),
            vec![Bind::Text(date.clone())],
        ),
        DatePredicate::OnOrAfter { date } => WhereClause::new(
            format!("({column} IS NOT NULL AND {column} >= ?)"),
            vec![Bind::Text(date.clone())],
        ),
        DatePredicate::Between { from, to } => WhereClause::new(
            format!("({column} IS NOT NULL AND {column} BETWEEN ? AND ?)"),
            vec![Bind::Text(from.clone()), Bind::Text(to.clone())],
        ),
    }
}

/// `[lo, hi)` bounds on `title COLLATE NOCASE` holding every title whose
/// `LOWER(title)` matches the GLOB `pattern`. NOCASE folds ASCII only, as
/// `LOWER()` does, so a match's NOCASE key starts with the pattern's literal
/// head `lo`; UTF-8 byte order is code-point order, so it sorts below `hi`,
/// `lo` with its last char bumped by one (NOCASE folding `hi` only raises
/// it). `None` when there is no head to bound: the pattern opens with `*`,
/// `?` or `[`, or the head's last char has no successor.
fn glob_literal_prefix_range(pattern: &str) -> Option<(String, String)> {
    let lo = pattern
        .split_once(['*', '?', '['])
        .map_or(pattern, |(head, _)| head);
    let mut head_chars = lo.chars();
    let last = head_chars.next_back()?;
    let bumped = char::from_u32(u32::from(last) + 1)?;
    Some((lo.to_owned(), format!("{}{bumped}", head_chars.as_str())))
}

// ── Allowed-keys constants ───────────────────────────────────────────────

/// Pages-surface allowed tokens. Shared + Pages-only.
pub static PAGES_ALLOWED_KEYS: std::sync::LazyLock<HashSet<&'static str>> =
    std::sync::LazyLock::new(|| {
        HashSet::from([
            "tag",
            "path",
            "has-property",
            "last-edited",
            "space",
            "priority",
            "orphan",
            "stub",
            "has-no-inbound-links",
        ])
    });

/// Search-surface allowed tokens. Shared + Search-only.
pub static SEARCH_ALLOWED_KEYS: std::sync::LazyLock<HashSet<&'static str>> =
    std::sync::LazyLock::new(|| {
        HashSet::from([
            "tag",
            "path",
            "has-property",
            "last-edited",
            "space",
            "priority",
            "regex",
            "case-sensitive",
            "whole-word",
            "snippet",
            "created",
            "links-to",
            "linked-from",
        ])
    });

// ── Per-surface projection structs ───────────────────────────────────────

/// Pages-surface projection: emits the SQL fragments each `FilterPrimitive`
/// compiles to when the query runs over the Pages view.
#[derive(Debug, Clone, Copy, Default)]
pub struct PagesProjection;

impl PagesProjection {
    /// [`Projection::compile_path_glob`] tested on `column`, a page id,
    /// instead of `{alias}.id`.
    pub fn compile_path_glob_on(&self, column: &str, pattern: &str, exclude: bool) -> WhereClause {
        // #1320-A — Pages now uses the SAME `LOWER(title) GLOB ?` dialect as
        // Search (after #1320), so both surfaces share `GLOB` + brace +
        // `[class]` semantics. This is the SINGLE-pattern fragment for ONE
        // already-prepared pattern: the caller (`compile_pages_filters`)
        // runs `prepare_globs` to brace-expand / substring-wrap /
        // ASCII-lowercase the raw pattern, then OR/AND-joins the per-pattern
        // fragments this method emits. The `pattern` is therefore bound
        // VERBATIM (`Bind::Text(pattern.to_string())`, NO `glob_to_like`).
        //
        // A pattern with a literal head also gets a `title COLLATE NOCASE`
        // range, so the sub-select searches `idx_pages_cache_title_nocase`
        // instead of scanning `pages_cache`; the GLOB stays the
        // predicate.
        let op = if exclude { "NOT IN" } else { "IN" };
        let glob = Bind::Text(pattern.to_string());
        match glob_literal_prefix_range(pattern) {
            Some((lo, hi)) => WhereClause::new(
                format!(
                    "{column} {op} (SELECT page_id FROM pages_cache \
                     WHERE title COLLATE NOCASE >= ? AND title COLLATE NOCASE < ? \
                     AND LOWER(title) GLOB ?)"
                ),
                vec![Bind::Text(lo), Bind::Text(hi), glob],
            ),
            None => WhereClause::new(
                format!(
                    "{column} {op} (SELECT page_id FROM pages_cache WHERE LOWER(title) GLOB ?)"
                ),
                vec![glob],
            ),
        }
    }
}

/// The tag ids a `Tag` leaf matches: the tag, and every live tag of its space
/// named under it (`projects` finds `projects/web`, in any case). The names
/// are the only hierarchy.
pub(crate) const TAG_AND_NESTED_IDS_SQL: &str = "SELECT n.id FROM blocks p JOIN blocks n \
     ON n.id = p.id OR (n.block_type = 'tag' AND n.deleted_at IS NULL \
     AND n.space_id IS p.space_id \
     AND substr(n.content, 1, length(p.content) + 1) = (p.content || '/') COLLATE NOCASE) \
     WHERE p.id = ?";

/// The `Tag` leaf Pages and Search share: the block carries the tag or one
/// nested under it, attached or written inline. A tag in the text of a query
/// block is what the query looks for: without the `GLOB` it would list itself.
fn compile_tag_and_nested(tag: &str, alias: &str) -> WhereClause {
    compile_tag_holders(tag, alias, "")
}

/// [`compile_tag_and_nested`], with `more` holders joined to the union.
fn compile_tag_holders(tag: &str, alias: &str, more: &str) -> WhereClause {
    // MATERIALIZED: the names are scanned once, not once per arm.
    WhereClause::new(
        format!(
            "{alias}.id IN (WITH wanted(id) AS MATERIALIZED ({TAG_AND_NESTED_IDS_SQL}) \
             SELECT block_id FROM block_tags WHERE tag_id IN wanted \
             UNION SELECT r.source_id FROM block_tag_refs r JOIN blocks q ON q.id = r.source_id \
             WHERE r.tag_id IN wanted AND q.content NOT GLOB '{{{{query *}}}}'{more})"
        ),
        vec![Bind::Text(tag.to_string())],
    )
}

impl Projection for PagesProjection {
    fn allowed_keys() -> &'static HashSet<&'static str> {
        &PAGES_ALLOWED_KEYS
    }
    fn compile_tag(&self, tag: &str, alias: &str) -> WhereClause {
        compile_tag_and_nested(tag, alias)
    }
    fn compile_tag_or_ref(&self, tag: &str, alias: &str) -> WhereClause {
        WhereClause::new(
            format!(
                "{alias}.id IN (SELECT block_id FROM block_tags WHERE tag_id = ? \
                 UNION SELECT source_id FROM block_tag_refs WHERE tag_id = ?)"
            ),
            vec![Bind::Text(tag.to_string()), Bind::Text(tag.to_string())],
        )
    }
    fn compile_child_of(&self, parent: &str, alias: &str) -> WhereClause {
        WhereClause::new(
            format!("{alias}.parent_id = ?"),
            vec![Bind::Text(parent.to_string())],
        )
    }
    fn compile_path_glob(&self, pattern: &str, exclude: bool, alias: &str) -> WhereClause {
        // Pages keeps the `b.id` alias (Search uses `b.page_id`).
        self.compile_path_glob_on(&format!("{alias}.id"), pattern, exclude)
    }
    fn compile_has_property(
        &self,
        key: &str,
        predicate: &PropertyPredicate,
        alias: &str,
    ) -> WhereClause {
        // Every valid predicate × value combo compiles; there is no
        // `unsupported()` fallback. Invalid states (Eq/Ne without a value,
        // Exists/NotExists with one) are unrepresentable by construction
        // of `PropertyPredicate`.
        //
        // - Exists / NotExists test the key alone.
        // - Eq / Ne over `Text` compare `block_properties.value_text`.
        // - Eq / Ne over `Ref` compare `block_properties.value_ref` (a
        //   column that has existed since migration 0001).
        // - Every value comparison also holds when one item of the row's
        //   `value_list` satisfies it, and `Ne` when none is equal.
        if let Some(column) = crate::db::reserved_key_blocks_column(key) {
            return compile_column_property(&format!("{alias}.{column}"), predicate);
        }
        match predicate {
            PropertyPredicate::Exists => WhereClause::new(
                format!(
                    "EXISTS (SELECT 1 FROM block_properties WHERE block_id = {alias}.id AND key = ?)"
                ),
                vec![Bind::Text(key.to_string())],
            ),
            PropertyPredicate::NotExists => WhereClause::new(
                format!(
                    "NOT EXISTS (SELECT 1 FROM block_properties \
                     WHERE block_id = {alias}.id AND key = ?)"
                ),
                vec![Bind::Text(key.to_string())],
            ),
            PropertyPredicate::Eq { value } => compile_property_eq(key, value, false, alias),
            PropertyPredicate::Ne { value } => compile_property_eq(key, value, true, alias),
            PropertyPredicate::Lt { value } => compile_property_compare(key, "<", value, alias),
            PropertyPredicate::Gt { value } => compile_property_compare(key, ">", value, alias),
            PropertyPredicate::Lte { value } => compile_property_compare(key, "<=", value, alias),
            PropertyPredicate::Gte { value } => compile_property_compare(key, ">=", value, alias),
            PropertyPredicate::Contains { value } => compile_property_like(key, value, true, alias),
            PropertyPredicate::StartsWith { value } => {
                compile_property_like(key, value, false, alias)
            }
            PropertyPredicate::Between { from, to } => {
                compile_property_between(key, from, to, alias)
            }
        }
    }
    fn compile_last_edited(&self, spec: &LastEditedSpec, _alias: &str) -> WhereClause {
        // The page-wide value the "Recently modified" sort reads, so the
        // filter and the sort agree on a page whose child was edited after
        // its title. NOT NULL: a page no op touched holds its ULID creation
        // time (0 or 1 for a non-ULID id, i.e. the epoch), so Rolling and
        // Range exclude it and OlderThan includes it.
        compile_last_edited_against(spec, "pc.last_edited_ms")
    }
    /// **Intentionally redundant on the Pages surface.** The Pages
    /// IPC (`commands::pages::list_pages_with_metadata_inner`) is already
    /// space-scoped: its base SELECT filters `pc.space_id = ?1` (the page's
    /// `blocks.space_id`, mirrored onto `pages_cache` by migration 0124)
    /// against the request's `space_id` before any compiled filter runs.
    /// A `Space` primitive therefore re-applies the same predicate the
    /// request already enforces — a no-op for the request's own space, and
    /// (because a page lives in exactly one space) a guaranteed
    /// empty-result if a *different* space is named.
    ///
    /// It is kept rather than removed for **cross-surface / saved-view
    /// parity**: `Space` is a shared primitive that Search genuinely needs
    /// (Search is not pre-scoped the way Pages is), and a saved view built
    /// on one surface must round-trip to the other without dropping
    /// primitives. Compiling it here keeps the Pages projection a total
    /// implementation of the shared vocabulary. The `Space` test
    /// asserts this fragment is emitted (not `unsupported()`).
    fn compile_space(&self, space_id: &str, alias: &str) -> WhereClause {
        WhereClause::new(
            format!("{alias}.space_id = ?"),
            vec![Bind::Text(space_id.to_string())],
        )
    }
    fn compile_priority(
        &self,
        values: &[String],
        is_null: bool,
        exclude: bool,
        alias: &str,
    ) -> WhereClause {
        // Canonical Pages SQL for the `priority:` leaf, byte-shape identical
        // to the LEGACY FTS metadata oracle (`append_text_in_or_null` /
        // `append_text_not_in_or_not_null`, column `b.priority`) so routing
        // the Search metadata path through this projection is a
        // zero-behaviour-change cutover. See `compile_state` for the
        // per-branch INCLUDE/EXCLUDE/is_null rationale (identical shape).
        in_or_null(&format!("{alias}.priority"), values, is_null, exclude)
    }
    fn compile_state(
        &self,
        values: &[String],
        is_null: bool,
        exclude: bool,
        alias: &str,
    ) -> WhereClause {
        // Canonical Pages SQL for the `state:` leaf, byte-shape
        // identical to the LEGACY FTS metadata oracle
        // (`fts::metadata_filter::append_text_in_or_null` /
        // `append_text_not_in_or_not_null`, column `b.todo_state`) so
        // routing the Search metadata path through this projection is a
        // zero-behaviour-change cutover.
        //
        // INCLUDE (`!exclude`) — `append_text_in_or_null`:
        //   `(col IN (?,…) OR col IS NULL)`. Empty values + `!is_null` emits
        //   NO clause (a no-op `1=1`), exactly as the legacy helper returns
        //   early. With only `is_null` → `(col IS NULL)`; with only values →
        //   `(col IN (?,…))`.
        //
        // EXCLUDE — `append_text_not_in_or_not_null`:
        //   `(col IS NULL OR col NOT IN (?,…))` — the `IS NULL` branch lives
        //   OUTSIDE the `IN` list by design (NULL-state rows count as "not in
        //   the excluded set"), which also sidesteps the 3-valued
        //   `NOT IN (…, NULL)` trap. When the `is_null` flag is set
        //   (`not-state:DONE,none`) the user is excluding the listed values AND
        //   the NULL bucket, so the two conditions are AND-joined:
        //   `(col IS NOT NULL AND col NOT IN (?,…))` (the previous
        //   OR-join was a tautology that matched every row). With only the
        //   `none` sentinel (no values) → `(col IS NOT NULL)`. Empty values +
        //   `!is_null` emits a no-op `1=1`.
        in_or_null(&format!("{alias}.todo_state"), values, is_null, exclude)
    }
    fn compile_block_type(&self, values: &[String], exclude: bool, alias: &str) -> WhereClause {
        // `b.block_type` is NOT NULL, so there is no `none`/NULL
        // sentinel. Empty `values` degenerates to the identity of the join:
        // an empty INCLUDE matches nothing (`1=0`), an empty EXCLUDE excludes
        // nothing (`1=1`) — mirroring `BacklinkProjection::compile_block_type`'s
        // empty-set short-circuit on the include side.
        if values.is_empty() {
            return WhereClause::new(if exclude { "1=1" } else { "1=0" }, Vec::new());
        }
        let placeholders = std::iter::repeat_n("?", values.len())
            .collect::<Vec<_>>()
            .join(", ");
        let op = if exclude { "NOT IN" } else { "IN" };
        WhereClause::new(
            format!("{alias}.block_type {op} ({placeholders})"),
            values.iter().cloned().map(Bind::Text).collect(),
        )
    }
    fn compile_due_date(&self, predicate: &DatePredicate, alias: &str) -> WhereClause {
        pages_date_predicate(predicate, &format!("{alias}.due_date"))
    }
    fn compile_scheduled(&self, predicate: &DatePredicate, alias: &str) -> WhereClause {
        pages_date_predicate(predicate, &format!("{alias}.scheduled_date"))
    }
    fn compile_created(
        &self,
        after: Option<&str>,
        before: Option<&str>,
        alias: &str,
    ) -> WhereClause {
        // ULID-prefix range over `b.id`, reusing the SAME
        // `parse_iso_to_ms` + `ms_to_ulid_prefix` conversion as
        // `BacklinkProjection::compile_created` so the two surfaces agree
        // byte-for-byte on the `Created` leaf. Each present bound becomes a
        // 10-char ULID prefix compared against the block id PK
        // (`b.id >= ?` for `after`, `b.id < ?` for `before`). Neither bound →
        // `1=1`. A malformed-but-present bound is treated as absent (the
        // `and_then` drops it); the Pages caller validates bounds loudly
        // upstream before routing, matching the BacklinkProjection contract.
        let after_prefix = after
            .and_then(crate::backlink::filters::parse_iso_to_ms)
            .map(crate::backlink::filters::ms_to_ulid_prefix);
        let before_prefix = before
            .and_then(crate::backlink::filters::parse_iso_to_ms)
            .map(crate::backlink::filters::ms_to_ulid_prefix);

        let mut clauses: Vec<String> = Vec::new();
        let mut binds: Vec<Bind> = Vec::new();
        if let Some(lo) = after_prefix {
            clauses.push(format!("{alias}.id >= ?"));
            binds.push(Bind::Text(lo));
        }
        if let Some(hi) = before_prefix {
            clauses.push(format!("{alias}.id < ?"));
            binds.push(Bind::Text(hi));
        }
        let sql = if clauses.is_empty() {
            "1=1".to_string()
        } else {
            format!("({})", clauses.join(" AND "))
        };
        WhereClause::new(sql, binds)
    }
    fn compile_orphan(&self, alias: &str) -> WhereClause {
        // Orphan := no inbound block-link edges AND no outbound block-link
        // edges, both scoped page-wide. The inbound side is index-served
        // via the materialised `pc.inbound_link_count`. The outbound side
        // has no materialised counterpart yet (the materializer maintains
        // the page-level inbound aggregate only) — keep the `NOT EXISTS`
        // here, and file a follow-up to materialise an
        // `outbound_link_count` if measurement shows this term dominating.
        //
        // **Page-wide outbound semantic**:
        // `block_links.source_id` is the *content* block that
        // authored the link, not the page block. Links normally live in the
        // body, so the outbound `NOT EXISTS` MUST cover every non-deleted
        // block on the page (`src.page_id = b.id`), mirroring the page-wide
        // inbound semantic below — not just edges typed on the page's title
        // row (`source_id = b.id`). That requires
        // `source_id IN (SELECT id FROM blocks WHERE page_id = …)`.
        //
        // **Inbound semantic** (migration 0070 excludes same-page,
        // self, and deleted-source edges — mirroring `backlink/grouped.rs`):
        // `pc.inbound_link_count` aggregates `block_links` edges whose
        // target is the page block *or any non-deleted descendant block*
        // (see migration 0069 lines 56-64 + the metadata IPC SELECT at
        // `commands/pages.rs:1660-1697`). Block-reference
        // `((ULID))` edges into a descendant content block therefore count
        // as inbound. The alignment is **intentional**: it makes the filter
        // match the inbound-link count rendered in `<DensityRow>` and
        // the `MostLinked` sort, so a user clicking `orphan:` after
        // seeing "0 ↗" on a row always agrees with the surfaced count.
        //
        // **Outbound target filtering:** the outbound `NOT
        // EXISTS` also joins the link's *target* block and requires
        // `tgt.deleted_at IS NULL` (a link into a soft-deleted target is
        // moot — the edge no longer reaches a live block) and excludes
        // same-page edges (`tgt.page_id != b.id` — a link from one block on
        // the page to another block on the same page is internal navigation,
        // not an outbound link to elsewhere). This mirrors the inbound-count
        // fix, which already excludes same-page / deleted-source edges from
        // `pc.inbound_link_count`. Purged targets need no handling: the
        // `block_links` FK cascades on delete, so an edge to a purged block
        // no longer exists.
        WhereClause::new(
            format!(
                "COALESCE(pc.inbound_link_count, 0) = 0 \
                 AND NOT EXISTS ( \
                   SELECT 1 FROM block_links bl \
                   JOIN blocks src ON bl.source_id = src.id \
                   JOIN blocks tgt ON bl.target_id = tgt.id \
                   WHERE src.page_id = {alias}.id AND src.deleted_at IS NULL \
                     AND tgt.deleted_at IS NULL AND tgt.page_id != {alias}.id \
                 )"
            ),
            Vec::new(),
        )
    }
    fn compile_stub(&self, _alias: &str) -> WhereClause {
        // Stub: a page whose only block is its own title row, i.e. zero
        // non-title descendants. The comparison is served by the
        // materialised `pc.child_block_count` column.
        WhereClause::new("COALESCE(pc.child_block_count, 0) = 0", Vec::new())
    }
    fn compile_has_no_inbound_links(&self, _alias: &str) -> WhereClause {
        // Looser companion to Orphan: zero inbound block-link edges,
        // outbound side ignored. Same materialised column — and same
        // "page OR any non-deleted descendant" semantic, with same-page /
        // Self / deleted sources excluded — as the inbound
        // half of Orphan; see that fn's doc comment for the
        // Alignment rationale.
        WhereClause::new("COALESCE(pc.inbound_link_count, 0) = 0", Vec::new())
    }
}

/// Search-surface projection: compiles each `FilterPrimitive` to the SQL
/// fragment used when the query runs over the Search view.
#[derive(Debug, Clone, Copy, Default)]
pub struct SearchProjection;

impl Projection for SearchProjection {
    fn allowed_keys() -> &'static HashSet<&'static str> {
        &SEARCH_ALLOWED_KEYS
    }
    fn compile_tag(&self, tag: &str, alias: &str) -> WhereClause {
        compile_tag_and_nested(tag, alias)
    }
    fn compile_tag_under(&self, tag: &str, alias: &str) -> WhereClause {
        // `under:`: what `tag:` finds, and what inherits such a tag.
        compile_tag_holders(
            tag,
            alias,
            " UNION SELECT block_id FROM block_tag_inherited WHERE tag_id IN wanted",
        )
    }
    fn compile_tag_or_ref(&self, tag: &str, alias: &str) -> WhereClause {
        // Mirrors `compile_tag`'s `b.id` alias (Search's tag leaf, like Pages,
        // keys on `b.id`); ref-inclusive UNION of attached + inline refs.
        WhereClause::new(
            format!(
                "{alias}.id IN (SELECT block_id FROM block_tags WHERE tag_id = ? \
                 UNION SELECT source_id FROM block_tag_refs WHERE tag_id = ?)"
            ),
            vec![Bind::Text(tag.to_string()), Bind::Text(tag.to_string())],
        )
    }
    fn compile_child_of(&self, parent: &str, alias: &str) -> WhereClause {
        // Mirrors `compile_tag`'s `b` block alias; `parent_id` is a column on
        // the block row, so the direct-children predicate is identical to Pages.
        WhereClause::new(
            format!("{alias}.parent_id = ?"),
            vec![Bind::Text(parent.to_string())],
        )
    }
    fn compile_path_glob(&self, pattern: &str, exclude: bool, alias: &str) -> WhereClause {
        // #1320 Search reads `GLOB` + brace + `[class]` patterns. This emits
        // the fragment of one pattern:
        //   `b.page_id IN (SELECT page_id FROM pages_cache
        //                  WHERE LOWER(title) GLOB ?)`, or for an exclude
        //   `(b.page_id IS NULL OR b.page_id NOT IN (…))`
        // The `pattern` is ALREADY brace-expanded, substring-wrapped and
        // ASCII-lowercased by `prepare_globs` (the column-side `LOWER()`
        // folds ASCII only, so both sides agree per #381) — this method
        // does NOT itself preprocess. The caller
        // (`add_page_globs_via_projection`) OR-joins the include fragments
        // and AND-joins the exclude fragments to reproduce the legacy
        // set-union / set-difference semantics.
        //
        // Pages (`PagesProjection::compile_path_glob`) adds a title range;
        // Search does not.
        let named = "(SELECT page_id FROM pages_cache WHERE LOWER(title) GLOB ?)";
        let sql = if exclude {
            // A block on no page (a tag) has no title to leave it out by.
            format!("({alias}.page_id IS NULL OR {alias}.page_id NOT IN {named})")
        } else {
            format!("{alias}.page_id IN {named}")
        };
        WhereClause::new(sql, vec![Bind::Text(pattern.to_string())])
    }
    fn compile_has_property(
        &self,
        key: &str,
        predicate: &PropertyPredicate,
        alias: &str,
    ) -> WhereClause {
        // Identical to PagesProjection for now — the value/op semantics
        // are shared. Per-surface column differences emerge later.
        PagesProjection.compile_has_property(key, predicate, alias)
    }
    fn compile_last_edited(&self, spec: &LastEditedSpec, alias: &str) -> WhereClause {
        // A block's own newest op, else its ULID creation time. Only a
        // non-ULID id with no op leaves that NULL; COALESCE it to the epoch
        // (`0`) in every variant, so Rolling and Range exclude it and
        // OlderThan includes it rather than NULL dropping it from all three.
        let last_edited = format!(
            "COALESCE({}, 0)",
            last_edited_ms_sql(&format!("{alias}.id"))
        );
        compile_last_edited_against(spec, &last_edited)
    }
    fn compile_space(&self, space_id: &str, alias: &str) -> WhereClause {
        PagesProjection.compile_space(space_id, alias)
    }
    fn compile_priority(
        &self,
        values: &[String],
        is_null: bool,
        exclude: bool,
        alias: &str,
    ) -> WhereClause {
        PagesProjection.compile_priority(values, is_null, exclude, alias)
    }
    // The search metadata leaves (`state:` / `block-type:` /
    // `due-date:` / `scheduled:`) DELEGATE to the canonical `PagesProjection`
    // SQL (merged in A2), exactly as `compile_space` / `compile_has_property`
    // already delegate. The A2 SQL was authored byte-shape-identical to the
    // legacy FTS metadata oracle (`fts::metadata_filter::append_text_in_or_null`
    // / `append_text_not_in_or_not_null` / `append_date_predicate`, column
    // alias `b`), so routing the FTS path through these is a zero-behaviour-
    // change cutover. Both projections use the `b` alias, so the fragment is
    // alias-compatible verbatim — no rewrite needed.
    fn compile_state(
        &self,
        values: &[String],
        is_null: bool,
        exclude: bool,
        alias: &str,
    ) -> WhereClause {
        PagesProjection.compile_state(values, is_null, exclude, alias)
    }
    fn compile_block_type(&self, values: &[String], exclude: bool, alias: &str) -> WhereClause {
        PagesProjection.compile_block_type(values, exclude, alias)
    }
    fn compile_due_date(&self, predicate: &DatePredicate, alias: &str) -> WhereClause {
        PagesProjection.compile_due_date(predicate, alias)
    }
    fn compile_scheduled(&self, predicate: &DatePredicate, alias: &str) -> WhereClause {
        PagesProjection.compile_scheduled(predicate, alias)
    }
    fn compile_created(
        &self,
        after: Option<&str>,
        before: Option<&str>,
        alias: &str,
    ) -> WhereClause {
        PagesProjection.compile_created(after, before, alias)
    }
    // A query block names the page it looks for, which is no link to it, as
    // `compile_tag_holders` leaves out the tag one names.
    fn compile_links_to(&self, target: &str, alias: &str) -> WhereClause {
        // Outbound: this block authored a link whose target is `target`.
        WhereClause::new(
            format!(
                "{alias}.id IN (SELECT l.source_id FROM block_links l WHERE l.target_id = ?) \
                 AND {alias}.content NOT GLOB '{{{{query *}}}}'"
            ),
            vec![Bind::Text(target.to_string())],
        )
    }
    fn compile_linked_from(&self, source: &str, alias: &str) -> WhereClause {
        // Inbound from the page `source`. A link is stored against the block
        // that holds it, so any live block on the page counts, its title row
        // included: the page scoping `PagesProjection::compile_orphan` uses.
        // `IN` reads that page once; an `EXISTS` on `l.target_id = {alias}.id`
        // reads it again for every candidate row.
        WhereClause::new(
            format!(
                "{alias}.id IN (SELECT l.target_id FROM blocks src \
                   JOIN block_links l ON l.source_id = src.id \
                 WHERE src.page_id = ? AND src.deleted_at IS NULL \
                   AND src.content NOT GLOB '{{{{query *}}}}')"
            ),
            vec![Bind::Text(source.to_string())],
        )
    }
    fn compile_regex(&self, pattern: &str, _alias: &str) -> WhereClause {
        // Search uses a post-FTS regex pass: this is wired to the
        // existing `is_regex` path in `fts::search`.
        WhereClause::new(
            "1=1 /* REGEX: handled by post-filter */",
            vec![Bind::Text(pattern.to_string())],
        )
    }
    fn compile_case_sensitive(&self, enabled: bool, _alias: &str) -> WhereClause {
        WhereClause::new(format!("1=1 /* CASE_SENSITIVE = {enabled} */"), Vec::new())
    }
    fn compile_whole_word(&self, enabled: bool, _alias: &str) -> WhereClause {
        WhereClause::new(format!("1=1 /* WHOLE_WORD = {enabled} */"), Vec::new())
    }
    fn compile_snippet(&self, _spec: &SnippetSpec, _alias: &str) -> WhereClause {
        WhereClause::new("1=1 /* SNIPPET */", Vec::new())
    }
}

// ── Tests ─────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pages_projection_allows_shared_and_pages_keys_only() {
        let allowed = PagesProjection::allowed_keys();
        for k in [
            "tag",
            "path",
            "has-property",
            "last-edited",
            "space",
            "priority",
            "orphan",
            "stub",
            "has-no-inbound-links",
        ] {
            assert!(allowed.contains(k), "Pages must allow `{k}`");
        }
        for k in ["regex", "case-sensitive", "whole-word", "snippet"] {
            assert!(!allowed.contains(k), "Pages must NOT allow `{k}`");
        }
    }

    #[test]
    fn search_projection_allows_shared_and_search_keys_only() {
        let allowed = SearchProjection::allowed_keys();
        for k in [
            "tag",
            "path",
            "has-property",
            "last-edited",
            "space",
            "priority",
            "regex",
            "case-sensitive",
            "whole-word",
            "snippet",
        ] {
            assert!(allowed.contains(k), "Search must allow `{k}`");
        }
        for k in ["orphan", "stub", "has-no-inbound-links"] {
            assert!(!allowed.contains(k), "Search must NOT allow `{k}`");
        }
    }

    /// -C — exhaustive consistency check across the three
    /// hand-written allowed-key sites (`allowed_key()`,
    /// `PAGES_ALLOWED_KEYS`, `SEARCH_ALLOWED_KEYS`). Every
    /// `FilterPrimitive` variant's `allowed_key()` token MUST appear in at
    /// least one surface's static set — otherwise a typo would permanently
    /// mis-gate that primitive on every surface. The match below is
    /// exhaustive, so adding a variant without an `allowed_key()` arm (and
    /// a slot in this list) fails to compile.
    #[test]
    fn every_primitive_allowed_key_belongs_to_a_surface_set() {
        let all = [
            FilterPrimitive::Tag { tag: "t".into() },
            FilterPrimitive::TagOrRef { tag: "t".into() },
            FilterPrimitive::TagUnder { tag: "t".into() },
            FilterPrimitive::ChildOf { parent: "p".into() },
            FilterPrimitive::PathGlob {
                pattern: "p".into(),
                exclude: false,
            },
            FilterPrimitive::HasProperty {
                key: "k".into(),
                predicate: PropertyPredicate::Exists,
            },
            FilterPrimitive::LastEdited {
                spec: LastEditedSpec::Rolling { days: 7 },
            },
            FilterPrimitive::Space {
                space_id: "s".into(),
            },
            FilterPrimitive::Priority {
                values: vec!["A".into()],
                is_null: false,
                exclude: false,
            },
            FilterPrimitive::State {
                values: vec!["TODO".into()],
                is_null: false,
                exclude: false,
            },
            FilterPrimitive::BlockType {
                values: vec!["task".into()],
                exclude: false,
            },
            FilterPrimitive::DueDate {
                predicate: DatePredicate::On {
                    date: "2026-01-01".into(),
                },
            },
            FilterPrimitive::Scheduled {
                predicate: DatePredicate::IsNull,
            },
            FilterPrimitive::Created {
                after: Some("2026-01-01".into()),
                before: None,
            },
            FilterPrimitive::LinksTo {
                target: "01TARGET00000000000000000T".into(),
            },
            FilterPrimitive::LinkedFrom {
                source: "01SOURCE00000000000000000S".into(),
            },
            FilterPrimitive::HasParentMatching {
                matcher: Box::new(crate::filters::FilterExpr::Leaf {
                    primitive: FilterPrimitive::State {
                        values: vec!["TODO".into()],
                        is_null: false,
                        exclude: false,
                    },
                }),
            },
            FilterPrimitive::Related {
                by: Relation::Page,
                matcher: Box::new(crate::filters::FilterExpr::leaf(FilterPrimitive::Orphan)),
            },
            FilterPrimitive::Orphan,
            FilterPrimitive::Stub,
            FilterPrimitive::HasNoInboundLinks,
            FilterPrimitive::Regex {
                pattern: "x".into(),
            },
            FilterPrimitive::CaseSensitive { enabled: true },
            FilterPrimitive::WholeWord { enabled: true },
            FilterPrimitive::Snippet {
                spec: SnippetSpec {
                    max_tokens: 5,
                    left_marker: "<".into(),
                    right_marker: ">".into(),
                },
            },
        ];
        // Compile-time exhaustiveness guard — if a variant is added,
        // this match must gain an arm, forcing the author to extend
        // `all` above too.
        for prim in &all {
            #[allow(clippy::match_same_arms)]
            match prim {
                FilterPrimitive::Tag { .. }
                | FilterPrimitive::TagOrRef { .. }
                | FilterPrimitive::TagUnder { .. }
                | FilterPrimitive::ChildOf { .. }
                | FilterPrimitive::PathGlob { .. }
                | FilterPrimitive::HasProperty { .. }
                | FilterPrimitive::LastEdited { .. }
                | FilterPrimitive::Space { .. }
                | FilterPrimitive::Priority { .. }
                | FilterPrimitive::State { .. }
                | FilterPrimitive::BlockType { .. }
                | FilterPrimitive::DueDate { .. }
                | FilterPrimitive::Scheduled { .. }
                | FilterPrimitive::Created { .. }
                | FilterPrimitive::LinksTo { .. }
                | FilterPrimitive::LinkedFrom { .. }
                | FilterPrimitive::HasParentMatching { .. }
                | FilterPrimitive::Related { .. }
                | FilterPrimitive::Orphan
                | FilterPrimitive::Stub
                | FilterPrimitive::HasNoInboundLinks
                | FilterPrimitive::Regex { .. }
                | FilterPrimitive::CaseSensitive { .. }
                | FilterPrimitive::WholeWord { .. }
                | FilterPrimitive::Snippet { .. } => {}
            }
        }
        for prim in &all {
            let key = prim.allowed_key();
            assert!(
                PAGES_ALLOWED_KEYS.contains(key)
                    || SEARCH_ALLOWED_KEYS.contains(key)
                    || crate::backlink::projection::BACKLINK_ALLOWED_KEYS.contains(key)
                    // The relational predicates (`links-to` /
                    // `linked-from` / `has-parent-matching`) live ONLY on the
                    // advanced-query surface (QUERY_ALLOWED_KEYS); they are not
                    // (yet) offered on Pages / Search / Backlink.
                    || crate::query::QUERY_ALLOWED_KEYS.contains(key),
                "`{key}` (allowed_key of {prim:?}) is in none of \
                 PAGES_ALLOWED_KEYS / SEARCH_ALLOWED_KEYS / BACKLINK_ALLOWED_KEYS / QUERY_ALLOWED_KEYS"
            );
        }
    }

    #[test]
    fn pages_projection_compiles_shared_primitives() {
        let p = PagesProjection;
        let where_tag = p.compile(&FilterPrimitive::Tag {
            tag: "01TAG000000000000000000T1".into(),
        });
        assert!(where_tag.sql.contains("block_tags"));
        assert_eq!(where_tag.binds.len(), 1);

        let where_priority = p.compile(&FilterPrimitive::Priority {
            values: vec!["A".into()],
            is_null: false,
            exclude: false,
        });
        assert_eq!(where_priority.sql, "(b.priority IN (?))");

        let where_space = p.compile(&FilterPrimitive::Space {
            space_id: "01SPACE0001".into(),
        });
        assert!(where_space.sql.contains("b.space_id = ?"));
    }

    #[test]
    fn pages_projection_supports_orphan_stub_and_has_no_inbound() {
        let p = PagesProjection;
        for prim in [
            FilterPrimitive::Orphan,
            FilterPrimitive::Stub,
            FilterPrimitive::HasNoInboundLinks,
        ] {
            let w = p.compile(&prim);
            assert!(
                !w.is_unsupported(),
                "Pages must support {prim:?} (got unsupported)"
            );
        }
    }

    /// Snapshot the exact SQL fragments emitted by
    /// the three Pages-only grooming primitives. These reference the
    /// materialised `pages_cache` columns, not live correlated
    /// subqueries. The composition site MUST
    /// have `pages_cache pc` joined on `pc.page_id = b.id` in scope.
    #[test]
    fn pages_only_primitives_emit_materialised_pages_cache_sql() {
        let p = PagesProjection;

        let orphan = p.compile(&FilterPrimitive::Orphan);
        assert_eq!(
            orphan.sql,
            "COALESCE(pc.inbound_link_count, 0) = 0 \
             AND NOT EXISTS ( \
               SELECT 1 FROM block_links bl \
               JOIN blocks src ON bl.source_id = src.id \
               JOIN blocks tgt ON bl.target_id = tgt.id \
               WHERE src.page_id = b.id AND src.deleted_at IS NULL \
                 AND tgt.deleted_at IS NULL AND tgt.page_id != b.id \
             )",
            "Orphan must read the materialised inbound count from pages_cache, \
             scope its outbound NOT EXISTS page-wide (every non-deleted block), \
             and filter the target: live target + not same-page"
        );
        assert!(orphan.binds.is_empty(), "Orphan takes no binds");

        let stub = p.compile(&FilterPrimitive::Stub);
        assert_eq!(
            stub.sql, "COALESCE(pc.child_block_count, 0) = 0",
            "Stub must compare child_block_count == 0 (\"zero non-title descendants\")"
        );
        assert!(stub.binds.is_empty(), "Stub takes no binds");

        let hnil = p.compile(&FilterPrimitive::HasNoInboundLinks);
        assert_eq!(
            hnil.sql, "COALESCE(pc.inbound_link_count, 0) = 0",
            "HasNoInboundLinks must read the materialised inbound count from pages_cache"
        );
        assert!(hnil.binds.is_empty(), "HasNoInboundLinks takes no binds");

        // Regression guard — the correlated-subquery shapes must NOT reappear.
        for w in [&orphan, &stub, &hnil] {
            assert!(
                !w.sql.contains("d.page_id = b.id"),
                "fragment must not regress to the COUNT(*) subquery shape: `{}`",
                w.sql
            );
        }
        assert!(
            !stub.sql.contains("block_links"),
            "Stub must not touch block_links: `{}`",
            stub.sql
        );
        assert!(
            !hnil.sql.contains("block_links"),
            "HasNoInboundLinks must not touch block_links: `{}`",
            hnil.sql
        );
    }

    /// Confirms the LastEditedSpec variants already
    /// cover the full bucket vocabulary so no new variant is needed.
    /// See the doc comment on `LastEditedSpec` for the chip-token map.
    #[test]
    fn last_edited_spec_covers_bucket_vocabulary() {
        let p = PagesProjection;
        // `today` → Rolling { days: 1 }
        let today = p.compile(&FilterPrimitive::LastEdited {
            spec: LastEditedSpec::Rolling { days: 1 },
        });
        assert_eq!(today.binds, vec![Bind::Text("-1 days".to_string())]);
        // `this-week` → Rolling { days: 7 }
        let week = p.compile(&FilterPrimitive::LastEdited {
            spec: LastEditedSpec::Rolling { days: 7 },
        });
        assert_eq!(week.binds, vec![Bind::Text("-7 days".to_string())]);
        // `this-month` → Rolling { days: 30 }
        let month = p.compile(&FilterPrimitive::LastEdited {
            spec: LastEditedSpec::Rolling { days: 30 },
        });
        assert_eq!(month.binds, vec![Bind::Text("-30 days".to_string())]);
        // `older` → OlderThan { days: 30 }
        let older = p.compile(&FilterPrimitive::LastEdited {
            spec: LastEditedSpec::OlderThan { days: 30 },
        });
        assert!(older.sql.contains('<'), "OlderThan must use `<` comparator");
        assert_eq!(older.binds, vec![Bind::Text("-30 days".to_string())]);
    }

    #[test]
    fn search_projection_rejects_pages_only_primitives_via_default_unsupported() {
        let p = SearchProjection;
        for prim in [
            FilterPrimitive::Orphan,
            FilterPrimitive::Stub,
            FilterPrimitive::HasNoInboundLinks,
        ] {
            let w = p.compile(&prim);
            assert!(
                w.is_unsupported(),
                "Search must NOT support {prim:?} (got `{}`)",
                w.sql
            );
        }
    }

    #[test]
    fn pages_projection_rejects_search_only_primitives_via_default_unsupported() {
        let p = PagesProjection;
        for prim in [
            FilterPrimitive::Regex {
                pattern: "foo".into(),
            },
            FilterPrimitive::CaseSensitive { enabled: true },
            FilterPrimitive::WholeWord { enabled: true },
            FilterPrimitive::Snippet {
                spec: SnippetSpec {
                    max_tokens: 5,
                    left_marker: "<".into(),
                    right_marker: ">".into(),
                },
            },
        ] {
            let w = p.compile(&prim);
            assert!(
                w.is_unsupported(),
                "Pages must NOT support {prim:?} (got `{}`)",
                w.sql
            );
        }
    }

    #[test]
    fn has_property_compiles_for_all_predicate_value_combos() {
        // Every valid predicate × value combo compiles to real SQL;
        // none falls through to `unsupported()`. Covers the Ref/Ne case.
        let p = PagesProjection;

        let eq_text = FilterPrimitive::HasProperty {
            key: "kind".into(),
            predicate: PropertyPredicate::Eq {
                value: PropertyValue::Text {
                    value: "note".into(),
                },
            },
        };
        let w = p.compile(&eq_text);
        assert!(!w.is_unsupported());
        assert!(w.sql.contains("EXISTS") && w.sql.contains("value_text = ?"));
        // The key, then the value twice for the scalar and twice for an item.
        assert_eq!(w.binds.len(), 5);

        let exists = FilterPrimitive::HasProperty {
            key: "kind".into(),
            predicate: PropertyPredicate::Exists,
        };
        let w = p.compile(&exists);
        assert!(!w.is_unsupported());
        assert!(w.sql.contains("EXISTS"));
        assert_eq!(w.binds.len(), 1);

        let not_exists = FilterPrimitive::HasProperty {
            key: "kind".into(),
            predicate: PropertyPredicate::NotExists,
        };
        let w = p.compile(&not_exists);
        assert!(!w.is_unsupported());
        assert!(w.sql.contains("NOT EXISTS"));

        let ne_text = FilterPrimitive::HasProperty {
            key: "kind".into(),
            predicate: PropertyPredicate::Ne {
                value: PropertyValue::Text {
                    value: "draft".into(),
                },
            },
        };
        let w = p.compile(&ne_text);
        assert!(!w.is_unsupported());
        assert!(w.sql.contains("NOT EXISTS") && w.sql.contains("value_text = ?"));

        // Eq/Ne over a `Ref` value compare `value_ref`.
        let eq_ref = FilterPrimitive::HasProperty {
            key: "parent".into(),
            predicate: PropertyPredicate::Eq {
                value: PropertyValue::Ref {
                    value: "01REF".into(),
                },
            },
        };
        let w = p.compile(&eq_ref);
        assert!(!w.is_unsupported());
        assert!(w.sql.contains("EXISTS") && w.sql.contains("value_ref = ?"));
        assert_eq!(w.binds.len(), 3);

        let ne_ref = FilterPrimitive::HasProperty {
            key: "parent".into(),
            predicate: PropertyPredicate::Ne {
                value: PropertyValue::Ref {
                    value: "01REF".into(),
                },
            },
        };
        let w = p.compile(&ne_ref);
        assert!(!w.is_unsupported());
        assert!(w.sql.contains("NOT EXISTS") && w.sql.contains("value_ref = ?"));
        assert_eq!(w.binds.len(), 3);
    }

    #[test]
    fn last_edited_rolling_vs_older_than_compile_different_clauses() {
        let p = PagesProjection;
        let rolling = p.compile(&FilterPrimitive::LastEdited {
            spec: LastEditedSpec::Rolling { days: 7 },
        });
        let older = p.compile(&FilterPrimitive::LastEdited {
            spec: LastEditedSpec::OlderThan { days: 7 },
        });
        assert!(rolling.sql.contains(">="));
        assert!(older.sql.contains('<'));
        // Both bind a "-7 days" sentinel.
        assert_eq!(rolling.binds, vec![Bind::Text("-7 days".to_string())]);
        assert_eq!(older.binds, vec![Bind::Text("-7 days".to_string())]);
    }

    #[test]
    fn last_edited_validate_rejects_what_the_compiler_cannot_parse() {
        for (start, end, offender) in [
            ("not-a-date", "2026-03-01", "range start"),
            ("2026-03-01", "", "range end"),
            ("2026-03-01T00:00:00Z", "2026-03-01T25:00:00Z", "range end"),
            // chrono's `%Y-%m-%d` ignores zero-padding and leading space, but
            // the derived `2026-3-1T00:00:00Z` is not RFC 3339 — the grammar
            // gap that made a stored inline query abort the app.
            ("2026-3-1", "2026-03-31", "range start"),
            ("2026-03-01", " 2026-03-31", "range end"),
        ] {
            let spec = LastEditedSpec::Range {
                start: start.into(),
                end: end.into(),
            };
            match spec.validate() {
                Err(AppError::Validation { code, message }) => {
                    assert_eq!(code, Some(ValidationCode::InvalidDateFilter));
                    assert!(message.contains(offender), "got: {message}");
                }
                other => panic!("expected Err(Validation) for {start:?}..{end:?}, got {other:?}"),
            }
        }
        for (start, end) in [
            ("2026-03-01", "2026-03-31"),
            ("2026-03-01T00:00:00Z", "2026-03-31T23:59:59+02:00"),
        ] {
            LastEditedSpec::Range {
                start: start.into(),
                end: end.into(),
            }
            .validate()
            .unwrap();
        }
        LastEditedSpec::Rolling { days: 7 }.validate().unwrap();
        LastEditedSpec::OlderThan { days: 30 }.validate().unwrap();
    }

    #[test]
    #[should_panic(expected = "must be a timestamp `LastEditedSpec::validate` accepts")]
    fn last_edited_range_unvalidated_bound_hard_errors_in_release() {
        // Reaching `compile_last_edited` with a bound
        // `LastEditedSpec::validate` would have rejected means a validation
        // bypass; an epoch-0 fallback would silently match nothing.
        let _ = PagesProjection.compile(&FilterPrimitive::LastEdited {
            spec: LastEditedSpec::Range {
                start: "not-a-date".into(),
                end: "2026-03-01".into(),
            },
        });
    }

    #[test]
    fn last_edited_range_extends_bare_end_date_to_end_of_day() {
        // A bare `YYYY-MM-DD` end is extended to the last
        // instant of that day so daytime edits on the end day are INCLUDED.
        // Bounds are converted to INTEGER epoch-ms (matching
        // `op_log.created_at`); a bare `start` is the day's midnight. Both
        // are this device's. The clause is `>= start_ms AND <= end_ms`.
        let local = |text: &str| {
            let at: chrono::NaiveDateTime = text.parse().unwrap();
            let at = at.and_local_timezone(chrono::Local).unwrap();
            Bind::Int(at.timestamp_millis())
        };
        let p = PagesProjection;
        let bare = p.compile(&FilterPrimitive::LastEdited {
            spec: LastEditedSpec::Range {
                start: "2026-02-01".into(),
                end: "2026-03-01".into(),
            },
        });
        assert!(
            bare.sql.contains(">= ?") && bare.sql.contains("<= ?"),
            "Range must compile to `>= ? AND <= ?` (not a verbatim BETWEEN); got: {}",
            bare.sql
        );
        assert_eq!(
            bare.binds,
            vec![
                local("2026-02-01T00:00:00"),
                local("2026-03-01T23:59:59.999"),
            ],
            "a bare-date end must be extended to end-of-day; bare start anchored at midnight"
        );

        // A full RFC 3339 `end` is converted verbatim — the caller asked for
        // an exact instant, no end-of-day extension.
        let rfc = p.compile(&FilterPrimitive::LastEdited {
            spec: LastEditedSpec::Range {
                start: "2026-02-01T00:00:00Z".into(),
                end: "2026-03-01T12:00:00Z".into(),
            },
        });
        assert_eq!(
            rfc.binds,
            vec![
                Bind::Int(1_769_904_000_000), // 2026-02-01T00:00:00Z
                Bind::Int(1_772_366_400_000), // 2026-03-01T12:00:00Z
            ],
            "an RFC 3339 end must be converted verbatim (no extension)"
        );
    }

    #[test]
    fn last_edited_all_variants_coalesce_no_op_log_to_common_epoch() {
        // The "no op-log ⇒ epoch" rule must be uniform: ALL
        // three variants COALESCE the block's last-edited expression to the
        // SAME epoch sentinel — the INTEGER epoch-ms `0` — so a
        // no-op-log block is handled consistently (excluded by
        // Rolling/Range, included by OlderThan). Omitting the COALESCE in
        // Rolling/Range would silently drop such blocks (NULL → false)
        // while OlderThan kept them — an asymmetry.
        const EPOCH: &str = ", 0)"; // COALESCE(..., 0)
        let p = SearchProjection;
        for spec in [
            LastEditedSpec::Rolling { days: 7 },
            LastEditedSpec::OlderThan { days: 7 },
            LastEditedSpec::Range {
                start: "2026-01-01".into(),
                end: "2026-02-01".into(),
            },
        ] {
            let wc = p.compile(&FilterPrimitive::LastEdited { spec: spec.clone() });
            assert!(
                wc.sql.contains("COALESCE"),
                "{spec:?} must COALESCE the last-edited expression; got: {}",
                wc.sql
            );
            assert!(
                wc.sql.contains(EPOCH),
                "{spec:?} must COALESCE to the common epoch sentinel {EPOCH}; got: {}",
                wc.sql
            );
        }
    }

    #[test]
    fn cross_surface_compatibility_tag_compiles_identically() {
        // The `tag:` primitive is shared and MUST compile to the same
        // SQL fragment on both surfaces — this is the load-bearing
        // invariant for the saved-views round-trip (Pages → Search).
        let tag = FilterPrimitive::Tag {
            tag: "01TAG".into(),
        };
        let pages = PagesProjection.compile(&tag);
        let search = SearchProjection.compile(&tag);
        assert_eq!(pages.sql, search.sql);
        assert_eq!(pages.binds, search.binds);
    }

    #[test]
    fn tag_or_ref_emits_union_of_attached_and_inline_refs() {
        // It must UNION the attached `block_tags` rows with the inline
        // `block_tag_refs` (`source_id`) references, binding the tag id TWICE
        // (once per sub-select).
        let prim = FilterPrimitive::TagOrRef {
            tag: "01TAG000000000000000000T1".into(),
        };
        for proj_sql in [
            PagesProjection.compile(&prim),
            SearchProjection.compile(&prim),
            crate::query::QueryProjection.compile(&prim),
        ] {
            assert!(proj_sql.sql.contains("block_tags"));
            assert!(proj_sql.sql.contains("UNION"));
            assert!(proj_sql.sql.contains("block_tag_refs"));
            assert!(proj_sql.sql.contains("source_id"));
            assert_eq!(proj_sql.binds.len(), 2, "tag id bound once per sub-select");
            assert_eq!(
                proj_sql.binds,
                vec![
                    Bind::Text("01TAG000000000000000000T1".into()),
                    Bind::Text("01TAG000000000000000000T1".into()),
                ]
            );
        }
    }

    #[test]
    fn child_of_emits_parent_id_equality() {
        // `ChildOf` is the direct-children structural leaf: it compiles to a
        // plain `b.parent_id = ?` equality (one Text bind), identical across
        // every surface (`parent_id` is a column on the block row).
        let prim = FilterPrimitive::ChildOf {
            parent: "01PARENT0000000000000000P1".into(),
        };
        for proj_sql in [
            PagesProjection.compile(&prim),
            SearchProjection.compile(&prim),
            crate::query::QueryProjection.compile(&prim),
        ] {
            assert_eq!(proj_sql.sql, "b.parent_id = ?");
            assert_eq!(
                proj_sql.binds,
                vec![Bind::Text("01PARENT0000000000000000P1".into())],
            );
        }
    }

    #[test]
    fn where_clause_unsupported_sentinel_is_detectable() {
        let unsup = WhereClause::unsupported();
        assert!(unsup.is_unsupported());
        let normal = WhereClause::new("1=1", Vec::new());
        assert!(!normal.is_unsupported());
    }

    #[test]
    fn cost_hint_orders_index_backed_before_full_scan() {
        // Index-backed primitives are cheapest (0).
        assert_eq!(FilterPrimitive::Tag { tag: "t".into() }.cost_hint(), 0);
        assert_eq!(FilterPrimitive::Stub.cost_hint(), 0);
        assert_eq!(FilterPrimitive::HasNoInboundLinks.cost_hint(), 0);
        assert_eq!(
            FilterPrimitive::Space {
                space_id: "s".into()
            }
            .cost_hint(),
            0
        );
        // Priority — per-row equality, cheap (1).
        assert_eq!(
            FilterPrimitive::Priority {
                values: vec!["A".into()],
                is_null: false,
                exclude: false,
            }
            .cost_hint(),
            1
        );
        // LastEdited — at worst a per-row correlated MAX() subquery (served via
        // idx_op_log_block_created), ranks with Priority above the true
        // index anti-joins (1), not at 0.
        assert_eq!(
            FilterPrimitive::LastEdited {
                spec: LastEditedSpec::Rolling { days: 7 }
            }
            .cost_hint(),
            1
        );
        // Every `PathGlob` ranks 2 whatever its anchoring: the rank is per
        // primitive, and a leading wildcard (`*foo*`) or a bare word
        // (`alpha` → `*alpha*`) still scans `pages_cache`.
        assert_eq!(
            FilterPrimitive::PathGlob {
                pattern: "foo*".into(),
                exclude: false
            }
            .cost_hint(),
            2
        );
        assert_eq!(
            FilterPrimitive::PathGlob {
                pattern: "*foo*".into(),
                exclude: false
            }
            .cost_hint(),
            2
        );
        assert_eq!(
            FilterPrimitive::PathGlob {
                pattern: "alpha".into(),
                exclude: false
            }
            .cost_hint(),
            2
        );
        // `Orphan` ranks in the expensive tier (3): its outbound half is a
        // 3-table correlated subquery with no materialised counterpart yet
        // (; matches docs/architecture/filters.md). It must
        // sort AFTER the genuinely index-backed clauses so they pre-narrow.
        assert_eq!(FilterPrimitive::Orphan.cost_hint(), 3);
        // Search-only post-filters are ranked last (3).
        assert_eq!(
            FilterPrimitive::Regex {
                pattern: "x".into()
            }
            .cost_hint(),
            3
        );
    }

    #[test]
    fn filter_primitive_serde_round_trip_is_internally_tagged() {
        // Struct variant with a single field → `{ "type": "Tag", "tag": … }`.
        let tag = FilterPrimitive::Tag {
            tag: "01TAG".into(),
        };
        let json = serde_json::to_string(&tag).unwrap();
        assert_eq!(json, r#"{"type":"Tag","tag":"01TAG"}"#);
        let back: FilterPrimitive = serde_json::from_str(&json).unwrap();
        assert_eq!(back, tag);

        // Unit variant → just the tag.
        let orphan = FilterPrimitive::Orphan;
        assert_eq!(
            serde_json::to_string(&orphan).unwrap(),
            r#"{"type":"Orphan"}"#
        );

        // Nested internally-tagged sub-type.
        let le = FilterPrimitive::LastEdited {
            spec: LastEditedSpec::Range {
                start: "2026-01-01".into(),
                end: "2026-02-01".into(),
            },
        };
        let json = serde_json::to_string(&le).unwrap();
        let back: FilterPrimitive = serde_json::from_str(&json).unwrap();
        assert_eq!(back, le);
    }

    #[test]
    fn allowed_key_matches_surface_static_sets() {
        // Every primitive's `allowed_key()` is present in at least one
        // surface's allow-list — the gate uses this token to admit/reject.
        for prim in [
            FilterPrimitive::Tag { tag: "t".into() },
            FilterPrimitive::Orphan,
            FilterPrimitive::Regex {
                pattern: "x".into(),
            },
        ] {
            let key = prim.allowed_key();
            assert!(
                PAGES_ALLOWED_KEYS.contains(key) || SEARCH_ALLOWED_KEYS.contains(key),
                "`{key}` must be in some surface allow-list"
            );
        }
        // Pages-only key is not in the Search set.
        assert!(PAGES_ALLOWED_KEYS.contains(FilterPrimitive::Orphan.allowed_key()));
        assert!(!SEARCH_ALLOWED_KEYS.contains(FilterPrimitive::Orphan.allowed_key()));
    }

    // ── #1280 A2 — canonical Pages SQL for the new metadata leaves ────────
    // Each test pins the emitted SQL + binds AND, where the canonical form
    // must equal the legacy `fts::metadata_filter` oracle, documents the
    // matching shape.

    #[test]
    fn pages_state_include_emits_in_or_null() {
        let p = PagesProjection;
        // Values only → `(col IN (?, ?))`, matching
        // `append_text_in_or_null` (no IS NULL part).
        let w = p.compile(&FilterPrimitive::State {
            values: vec!["TODO".into(), "DOING".into()],
            is_null: false,
            exclude: false,
        });
        assert_eq!(w.sql, "(b.todo_state IN (?, ?))");
        assert_eq!(
            w.binds,
            vec![Bind::Text("TODO".into()), Bind::Text("DOING".into())]
        );

        // Values + none-sentinel → `(col IN (?) OR col IS NULL)`.
        let w = p.compile(&FilterPrimitive::State {
            values: vec!["TODO".into()],
            is_null: true,
            exclude: false,
        });
        assert_eq!(w.sql, "(b.todo_state IN (?) OR b.todo_state IS NULL)");
        assert_eq!(w.binds, vec![Bind::Text("TODO".into())]);

        // none-sentinel only → `(col IS NULL)`.
        let w = p.compile(&FilterPrimitive::State {
            values: vec![],
            is_null: true,
            exclude: false,
        });
        assert_eq!(w.sql, "(b.todo_state IS NULL)");
        assert!(w.binds.is_empty());

        // Empty + no-null → no-op `1=1` (legacy helper emits no clause).
        let w = p.compile(&FilterPrimitive::State {
            values: vec![],
            is_null: false,
            exclude: false,
        });
        assert_eq!(w.sql, "1=1");
        assert!(w.binds.is_empty());
    }

    #[test]
    fn pages_state_exclude_keeps_null_outside_the_in_list() {
        let p = PagesProjection;
        // Exclude values → `(col IS NULL OR col NOT IN (?, ?))`. The IS NULL
        // Branch is OUTSIDE the IN list (legacy / 3-valued NOT IN trap
        // guard) so NULL-state rows are KEPT, not dropped.
        let w = p.compile(&FilterPrimitive::State {
            values: vec!["DONE".into(), "CANCELLED".into()],
            is_null: false,
            exclude: true,
        });
        assert_eq!(
            w.sql,
            "(b.todo_state IS NULL OR b.todo_state NOT IN (?, ?))"
        );
        assert_eq!(
            w.binds,
            vec![Bind::Text("DONE".into()), Bind::Text("CANCELLED".into())]
        );
        // The NULL element is never inside the IN list.
        assert!(!w.sql.contains("IN (?, ?, b.todo_state IS NULL)"));

        // Exclude values + none-sentinel (`not-state:DONE,none`) → AND-join
        // `col IS NOT NULL` with the `NOT IN` test so the listed values AND the
        // NULL bucket are BOTH excluded (the previous OR-join was a
        // tautology that matched every row).
        let w = p.compile(&FilterPrimitive::State {
            values: vec!["DONE".into()],
            is_null: true,
            exclude: true,
        });
        assert_eq!(
            w.sql,
            "(b.todo_state IS NOT NULL AND b.todo_state NOT IN (?))"
        );
        assert_eq!(w.binds, vec![Bind::Text("DONE".into())]);

        // Exclude none-sentinel only → `(col IS NOT NULL)`.
        let w = p.compile(&FilterPrimitive::State {
            values: vec![],
            is_null: true,
            exclude: true,
        });
        assert_eq!(w.sql, "(b.todo_state IS NOT NULL)");
        assert!(w.binds.is_empty());

        // Exclude empty + no-null → no-op `1=1`.
        let w = p.compile(&FilterPrimitive::State {
            values: vec![],
            is_null: false,
            exclude: true,
        });
        assert_eq!(w.sql, "1=1");
    }

    #[test]
    fn pages_state_matches_legacy_metadata_oracle_shape() {
        // The canonical Pages `state:` SQL must reproduce the legacy
        // `fts::metadata_filter::append_text_in_or_null` /
        // `append_text_not_in_or_not_null` boolean shape (the legacy helpers
        // are module-private, so — like the BacklinkProjection byte-identity
        // tests — the expected boolean is pasted verbatim from those helpers
        // with the positional `?N` collapsed to `?` and the leading
        // "\n           AND " stripped, since the projection emits a
        // self-contained fragment the Pages composer AND-joins).
        //
        // INCLUDE: `append_text_in_or_null` builds
        //   `({col} IN (?, ?) OR {col} IS NULL)` for values + is_null.
        let pages = PagesProjection.compile(&FilterPrimitive::State {
            values: vec!["TODO".into(), "DOING".into()],
            is_null: true,
            exclude: false,
        });
        assert_eq!(
            pages.sql,
            "(b.todo_state IN (?, ?) OR b.todo_state IS NULL)"
        );

        // EXCLUDE: `append_text_not_in_or_not_null` builds
        //   `({col} IS NULL OR {col} NOT IN (?))` — NULL OUTSIDE the IN list.
        let pages = PagesProjection.compile(&FilterPrimitive::State {
            values: vec!["DONE".into()],
            is_null: false,
            exclude: true,
        });
        assert_eq!(
            pages.sql,
            "(b.todo_state IS NULL OR b.todo_state NOT IN (?))"
        );
    }

    #[test]
    fn pages_block_type_include_and_exclude() {
        let p = PagesProjection;
        let inc = p.compile(&FilterPrimitive::BlockType {
            values: vec!["task".into(), "note".into()],
            exclude: false,
        });
        assert_eq!(inc.sql, "b.block_type IN (?, ?)");
        assert_eq!(
            inc.binds,
            vec![Bind::Text("task".into()), Bind::Text("note".into())]
        );

        let exc = p.compile(&FilterPrimitive::BlockType {
            values: vec!["task".into()],
            exclude: true,
        });
        assert_eq!(exc.sql, "b.block_type NOT IN (?)");
        assert_eq!(exc.binds, vec![Bind::Text("task".into())]);

        // block_type is NOT NULL → no `IS NULL` sentinel ever appears.
        assert!(!inc.sql.contains("IS NULL"));
        assert!(!exc.sql.contains("IS NULL"));

        // Empty include matches nothing; empty exclude excludes nothing.
        let inc_empty = p.compile(&FilterPrimitive::BlockType {
            values: vec![],
            exclude: false,
        });
        assert_eq!(inc_empty.sql, "1=0");
        let exc_empty = p.compile(&FilterPrimitive::BlockType {
            values: vec![],
            exclude: true,
        });
        assert_eq!(exc_empty.sql, "1=1");
    }

    #[test]
    fn pages_due_date_all_variants_guard_is_not_null() {
        let p = PagesProjection;
        let on = p.compile(&FilterPrimitive::DueDate {
            predicate: DatePredicate::On {
                date: "2026-03-01".into(),
            },
        });
        // Canonical Pages form: `On` is exact `=` WITH the legacy
        // `IS NOT NULL` guard — matching the FTS oracle (DateOp::Eq), and
        // DEVIATING from BacklinkProjection's guard-less `b.due_date = ?`.
        assert_eq!(on.sql, "(b.due_date IS NOT NULL AND b.due_date = ?)");
        assert_eq!(on.binds, vec![Bind::Text("2026-03-01".into())]);

        for (pred, op) in [
            (
                DatePredicate::Before {
                    date: "2026-03-01".into(),
                },
                "<",
            ),
            (
                DatePredicate::After {
                    date: "2026-03-01".into(),
                },
                ">",
            ),
            (
                DatePredicate::OnOrBefore {
                    date: "2026-03-01".into(),
                },
                "<=",
            ),
            (
                DatePredicate::OnOrAfter {
                    date: "2026-03-01".into(),
                },
                ">=",
            ),
        ] {
            let w = p.compile(&FilterPrimitive::DueDate { predicate: pred });
            assert_eq!(
                w.sql,
                format!("(b.due_date IS NOT NULL AND b.due_date {op} ?)")
            );
            assert_eq!(w.binds, vec![Bind::Text("2026-03-01".into())]);
        }

        let between = p.compile(&FilterPrimitive::DueDate {
            predicate: DatePredicate::Between {
                from: "2026-03-01".into(),
                to: "2026-03-31".into(),
            },
        });
        assert_eq!(
            between.sql,
            "(b.due_date IS NOT NULL AND b.due_date BETWEEN ? AND ?)"
        );
        assert_eq!(
            between.binds,
            vec![
                Bind::Text("2026-03-01".into()),
                Bind::Text("2026-03-31".into())
            ]
        );

        let is_null = p.compile(&FilterPrimitive::DueDate {
            predicate: DatePredicate::IsNull,
        });
        assert_eq!(is_null.sql, "b.due_date IS NULL");
        assert!(is_null.binds.is_empty());
    }

    #[test]
    fn pages_scheduled_uses_scheduled_date_column() {
        let p = PagesProjection;
        let w = p.compile(&FilterPrimitive::Scheduled {
            predicate: DatePredicate::OnOrAfter {
                date: "2026-04-01".into(),
            },
        });
        assert_eq!(
            w.sql,
            "(b.scheduled_date IS NOT NULL AND b.scheduled_date >= ?)"
        );
        assert_eq!(w.binds, vec![Bind::Text("2026-04-01".into())]);
        // Distinct column from due_date.
        assert!(!w.sql.contains("due_date"));
    }

    #[test]
    fn pages_due_date_matches_legacy_date_predicate_oracle() {
        // The Pages `due-date:`/`scheduled:` SQL must reproduce the legacy
        // `fts::metadata_filter::append_date_predicate` shape: the column is
        // guarded `IS NOT NULL` and `On` (legacy `Op{DateOp::Eq}`) is an
        // EXACT `=` — NOT the half-open day expansion. The legacy emitter is
        // module-private, so the expected boolean is pasted verbatim (the
        // legacy text minus its leading "\n           AND " and with the
        // positional `?1` collapsed to `?`), then wrapped in the parens the
        // projection adds.
        //
        // Legacy `Op` body: `{col} IS NOT NULL AND {col} = ?`.
        let pages = PagesProjection.compile(&FilterPrimitive::DueDate {
            predicate: DatePredicate::On {
                date: "2026-03-01".into(),
            },
        });
        assert_eq!(pages.sql, "(b.due_date IS NOT NULL AND b.due_date = ?)");

        // Legacy `Range` body: `{col} IS NOT NULL AND {col} BETWEEN ? AND ?`.
        let pages = PagesProjection.compile(&FilterPrimitive::DueDate {
            predicate: DatePredicate::Between {
                from: "2026-03-01".into(),
                to: "2026-03-31".into(),
            },
        });
        assert_eq!(
            pages.sql,
            "(b.due_date IS NOT NULL AND b.due_date BETWEEN ? AND ?)"
        );
    }

    #[test]
    fn pages_created_ulid_prefix_range_matches_backlink() {
        let p = PagesProjection;
        // Both bounds → `(b.id >= ? AND b.id < ?)` with the SAME ULID
        // prefixes the BacklinkProjection produces.
        let both = p.compile(&FilterPrimitive::Created {
            after: Some("2026-01-01".into()),
            before: Some("2026-02-01".into()),
        });
        assert_eq!(both.sql, "(b.id >= ? AND b.id < ?)");
        let lo = crate::backlink::filters::ms_to_ulid_prefix(
            crate::backlink::filters::parse_iso_to_ms("2026-01-01").unwrap(),
        );
        let hi = crate::backlink::filters::ms_to_ulid_prefix(
            crate::backlink::filters::parse_iso_to_ms("2026-02-01").unwrap(),
        );
        assert_eq!(both.binds, vec![Bind::Text(lo), Bind::Text(hi)]);

        // Only after → `(b.id >= ?)`.
        let after_only = p.compile(&FilterPrimitive::Created {
            after: Some("2026-01-01".into()),
            before: None,
        });
        assert_eq!(after_only.sql, "(b.id >= ?)");
        assert_eq!(after_only.binds.len(), 1);

        // Only before → `(b.id < ?)`.
        let before_only = p.compile(&FilterPrimitive::Created {
            after: None,
            before: Some("2026-02-01".into()),
        });
        assert_eq!(before_only.sql, "(b.id < ?)");
        assert_eq!(before_only.binds.len(), 1);

        // Neither → `1=1`.
        let none = p.compile(&FilterPrimitive::Created {
            after: None,
            before: None,
        });
        assert_eq!(none.sql, "1=1");
        assert!(none.binds.is_empty());

        // Malformed bound is treated as absent (drops to no-op for that side).
        let bad = p.compile(&FilterPrimitive::Created {
            after: Some("not-a-date".into()),
            before: None,
        });
        assert_eq!(bad.sql, "1=1");
        assert!(bad.binds.is_empty());
    }

    #[test]
    fn pages_typed_property_predicates_compile() {
        // The typed comparisons (Lt/Gt/Lte/Gte) + Contains +
        // Num/Date values compile to real SQL on the Pages surface (the
        // shared `compile_property_compare` / `compile_property_like`
        // helpers, guarding `IS NOT NULL`).
        let p = PagesProjection;

        // Num ordered comparison → `value_num … < ?` with a Real bind.
        let lt_num = p.compile(&FilterPrimitive::HasProperty {
            key: "count".into(),
            predicate: PropertyPredicate::Lt {
                value: PropertyValue::Num { value: 3.5 },
            },
        });
        assert!(!lt_num.is_unsupported());
        assert!(
            lt_num
                .sql
                .contains("value_num IS NOT NULL AND value_num < ?")
        );
        assert_eq!(
            lt_num.binds,
            vec![Bind::Text("count".into()), Bind::Real(3.5), Bind::Real(3.5)]
        );

        // Date ordered comparison → `value_date >= ?`.
        let gte_date = p.compile(&FilterPrimitive::HasProperty {
            key: "when".into(),
            predicate: PropertyPredicate::Gte {
                value: PropertyValue::Date {
                    value: "2026-01-01".into(),
                },
            },
        });
        assert!(
            gte_date
                .sql
                .contains("value_date IS NOT NULL AND value_date >= ?")
        );

        // Contains over Text → `LIKE ? ESCAPE '\'` with `%…%`.
        let contains = p.compile(&FilterPrimitive::HasProperty {
            key: "label".into(),
            predicate: PropertyPredicate::Contains {
                value: PropertyValue::Text {
                    value: "ab%c".into(),
                },
            },
        });
        assert!(contains.sql.contains("LIKE ? ESCAPE '\\'"));
        assert_eq!(
            contains.binds,
            vec![
                Bind::Text("label".into()),
                Bind::Text("%ab\\%c%".into()),
                Bind::Text("%ab\\%c%".into())
            ]
        );

        // StartsWith over Text → `v%`.
        let starts = p.compile(&FilterPrimitive::HasProperty {
            key: "label".into(),
            predicate: PropertyPredicate::StartsWith {
                value: PropertyValue::Text {
                    value: "pre".into(),
                },
            },
        });
        assert_eq!(starts.binds[1], Bind::Text("pre%".into()));

        // Contains over a Num value is meaningless → `1=0`.
        let contains_num = p.compile(&FilterPrimitive::HasProperty {
            key: "count".into(),
            predicate: PropertyPredicate::Contains {
                value: PropertyValue::Num { value: 3.0 },
            },
        });
        assert_eq!(contains_num.sql, "1=0");
        assert!(contains_num.binds.is_empty());
    }

    /// SQLite decodes a ULID's creation ms exactly as the Rust
    /// decoder does, and anything that is not a 26-char ULID decodes to NULL.
    #[tokio::test]
    async fn ulid_created_ms_sql_matches_rust_decoder() {
        let pool = sqlx::SqlitePool::connect("sqlite::memory:").await.unwrap();
        let sql = format!("SELECT {}", ulid_created_ms_sql("?1"));
        let fresh = ulid::Ulid::generate().to_string();
        for id in [
            "00000000000000000000000000",
            "01ARZ3NDEKTSV4RRFFQ69G5FAV",
            "01J9Z3K4M5N6P7Q8R9S0T1V2W3",
            "7ZZZZZZZZZZZZZZZZZZZZZZZZZ",
            fresh.as_str(),
        ] {
            let got: Option<i64> = sqlx::query_scalar(sqlx::AssertSqlSafe(sql.as_str()))
                .bind(id)
                .fetch_one(&pool)
                .await
                .unwrap();
            let want =
                crate::backlink::filters::ulid_to_ms(id).map(|ms| i64::try_from(ms).unwrap());
            assert!(want.is_some(), "{id} is a ULID");
            assert_eq!(got, want, "decode of {id}");
        }
        for id in [
            "FTS-COHORT-P",
            "01B1000000000000000000000",
            "01ARZ3NDEKTSV4RRFFQ69G5FAVX",
            "01arz3ndektsv4rrffq69g5fav",
            "01IRZ3NDEKTSV4RRFFQ69G5FAV",
            "8ZZZZZZZZZZZZZZZZZZZZZZZZZ",
        ] {
            let got: Option<i64> = sqlx::query_scalar(sqlx::AssertSqlSafe(sql.as_str()))
                .bind(id)
                .fetch_one(&pool)
                .await
                .unwrap();
            assert_eq!(got, None, "{id} is not a ULID");
        }
    }
}

// ── EXPLAIN QUERY PLAN tests (async, real DB) ────────────────────────────
//
// Assert each Pages-only grooming primitive composes
// into a query plan that hits an indexed `pages_cache` row read rather
// than a correlated-subquery shape. Mirrors the
// `most_linked_query_plan_uses_pages_cache_not_block_links` snapshot in
// `src-tauri/tests/commands/list_pages_with_metadata_tests.rs`.
//
// We assert *presence* and *absence* of table-name tokens in the plan,
// not the full plan string — SQLite is allowed to reword
// "SCAN" vs "SEARCH USING INDEX" across patch versions, and the
// load-bearing contract is "uses pages_cache, not a block_links scan
// for the inbound side".
#[cfg(test)]
mod explain_query_plan_tests {
    use super::*;
    use crate::test_support::{TEST_SPACE_ID, ensure_test_space, test_pool};
    use sqlx::SqlitePool;

    /// Seed enough page rows that SQLite picks a representative plan
    /// (it sometimes collapses on empty tables) and seed the
    /// `pages_cache` row the materializer would write in production.
    async fn seed_pages(pool: &SqlitePool, n: u32) {
        for i in 0..n {
            let id = format!("01PAGE000000000000000F{i:04}");
            // Space membership lives in `blocks.space_id` (the
            // column the query plans filter on), not a
            // `block_properties(key='space')` row.
            sqlx::query(
                "INSERT INTO blocks (id, block_type, content, parent_id, position, page_id, space_id) \
                 VALUES (?, 'page', ?, NULL, ?, ?, ?)",
            )
            .bind(&id)
            .bind(format!("p{i}"))
            .bind(i64::from(i))
            .bind(&id)
            .bind(TEST_SPACE_ID)
            .execute(pool)
            .await
            .unwrap();
            sqlx::query(
                "INSERT OR IGNORE INTO pages_cache \
                     (page_id, title, updated_at, inbound_link_count, child_block_count) \
                 VALUES (?, ?, 1735689600000, 0, 0)",
            )
            .bind(&id)
            .bind(format!("p{i}"))
            .execute(pool)
            .await
            .unwrap();
        }
    }

    /// Run `EXPLAIN QUERY PLAN` against a SELECT that composes the
    /// given `PagesProjection` primitive into the same JOIN shape the
    /// IPC uses (`commands::pages::list_pages_with_metadata_inner`)
    /// and return the plan as a single newline-joined string.
    async fn explain_for(pool: &SqlitePool, fragment: &str) -> String {
        let sql = format!(
            "EXPLAIN QUERY PLAN \
             SELECT b.id \
             FROM pages_cache pc \
             CROSS JOIN blocks b ON b.id = pc.page_id \
             WHERE pc.space_id = ? \
               AND b.block_type = 'page' AND b.deleted_at IS NULL \
               AND {fragment}"
        );
        let rows: Vec<(i64, i64, i64, String)> = sqlx::query_as(sqlx::AssertSqlSafe(sql.as_str()))
            .bind(TEST_SPACE_ID)
            .fetch_all(pool)
            .await
            .unwrap();
        rows.into_iter()
            .map(|(_, _, _, detail)| detail)
            .collect::<Vec<_>>()
            .join("\n")
    }

    #[tokio::test]
    async fn orphan_primitive_plan_reads_pages_cache() {
        let (pool, _dir) = test_pool().await;
        ensure_test_space(&pool).await;
        seed_pages(&pool, 16).await;
        let frag = PagesProjection.compile(&FilterPrimitive::Orphan).sql;
        let plan = explain_for(&pool, &frag).await;
        eprintln!("[ EXPLAIN Orphan]\n{plan}");
        assert!(
            plan.to_lowercase().contains("pages_cache"),
            "Orphan plan must reference pages_cache; got:\n{plan}"
        );
        // Orphan's outbound term is a page-wide `NOT EXISTS` over
        // `block_links bl JOIN blocks src ON bl.source_id = src.id JOIN
        // blocks tgt ON bl.target_id = tgt.id WHERE src.page_id = b.id` —
        // that subquery IS allowed to touch block_links (it drives from
        // `source_id` via the PK autoindex on (source_id, target_id),
        // Then joins the target block by integer PK). The `tgt` join filters
        // deleted / same-page targets. The previous *inbound* `target_id`
        // index scan (driving the subquery from `block_links.target_id`)
        // must NOT appear — inbound is served by the materialised
        // `pc.inbound_link_count`, so the planner has no reason to drive
        // from the target index.
        assert!(
            !plan.to_lowercase().contains("target_id"),
            "Orphan plan must not scan block_links by target_id (inbound is the materialised count; the outbound tgt join drives from source_id + PK); got:\n{plan}"
        );
    }

    #[tokio::test]
    async fn stub_primitive_plan_reads_pages_cache_not_blocks_subquery() {
        let (pool, _dir) = test_pool().await;
        ensure_test_space(&pool).await;
        seed_pages(&pool, 16).await;
        let frag = PagesProjection.compile(&FilterPrimitive::Stub).sql;
        let plan = explain_for(&pool, &frag).await;
        eprintln!("[ EXPLAIN Stub]\n{plan}");
        assert!(
            plan.to_lowercase().contains("pages_cache"),
            "Stub plan must reference pages_cache; got:\n{plan}"
        );
        // A correlated-subquery shape `(SELECT COUNT(*) FROM blocks d WHERE
        // d.page_id = b.id ...) < 3` would produce a `SCAN blocks AS d`
        // alias in the plan. The materialised shape never aliases
        // `blocks` as `d`.
        assert!(
            !plan.contains(" AS d") && !plan.contains(" d "),
            "Stub plan must not scan the `blocks d` correlated subquery; got:\n{plan}"
        );
        assert!(
            !plan.to_lowercase().contains("block_links"),
            "Stub plan must not touch block_links at all; got:\n{plan}"
        );
    }

    #[tokio::test]
    async fn has_no_inbound_links_primitive_plan_reads_pages_cache() {
        let (pool, _dir) = test_pool().await;
        ensure_test_space(&pool).await;
        seed_pages(&pool, 16).await;
        let frag = PagesProjection
            .compile(&FilterPrimitive::HasNoInboundLinks)
            .sql;
        let plan = explain_for(&pool, &frag).await;
        eprintln!("[ EXPLAIN HasNoInboundLinks]\n{plan}");
        assert!(
            plan.to_lowercase().contains("pages_cache"),
            "HasNoInboundLinks plan must reference pages_cache; got:\n{plan}"
        );
        assert!(
            !plan.to_lowercase().contains("block_links"),
            "HasNoInboundLinks plan must not scan block_links (use materialised inbound count); got:\n{plan}"
        );
    }

    /// Composite check — AND'ing all three Pages-only primitives must
    /// not degrade the plan (e.g. drop `pages_cache` for a temp-b-tree
    /// scan). The planner is allowed to re-order the terms, but it
    /// must still reach the `pages_cache` row.
    #[tokio::test]
    async fn composite_pages_only_primitives_keep_pages_cache_in_plan() {
        let (pool, _dir) = test_pool().await;
        ensure_test_space(&pool).await;
        seed_pages(&pool, 16).await;
        let p = PagesProjection;
        let frag = format!(
            "({}) AND ({}) AND ({})",
            p.compile(&FilterPrimitive::Orphan).sql,
            p.compile(&FilterPrimitive::Stub).sql,
            p.compile(&FilterPrimitive::HasNoInboundLinks).sql,
        );
        let plan = explain_for(&pool, &frag).await;
        eprintln!("[ EXPLAIN composite]\n{plan}");
        assert!(
            plan.to_lowercase().contains("pages_cache"),
            "composite plan must reference pages_cache; got:\n{plan}"
        );
        // Orphan's page-wide outbound `NOT EXISTS (... src.page_id =
        // B.id)` is the only allowed block_links access; its
        // `tgt` join reaches the target block by integer PK, not by driving
        // from the `target_id` index. The plan must not regress to an
        // inbound `target_id` index scan (inbound is the materialised count).
        assert!(
            !plan.to_lowercase().contains("target_id"),
            "composite plan must not scan block_links by target_id; got:\n{plan}"
        );
    }

    /// `PagesProjection::compile_path_glob` pins the SAME
    /// `LOWER(title) GLOB ?` dialect as Search (#1320-A), NOT a
    /// `title COLLATE NOCASE LIKE ? ESCAPE '\'` form. This was a
    /// maintainer-authorised user-visible behaviour change: the Pages
    /// path-glob filter supports `GLOB` + brace + `[class]` semantics
    /// instead of LIKE substring/`%`/`_` semantics. The `pattern` is bound
    /// VERBATIM (the caller `compile_pages_filters` runs `prepare_globs`),
    /// so this method does NOT preprocess. This test pins the compiled
    /// shape and confirms the plan stays on `pages_cache`. It mirrors
    /// `search_path_glob_compiles_to_glob` (which is left UNCHANGED, as it
    /// guards that Search is untouched). A pattern with no literal head,
    /// like the ones here, compiles to the same GLOB as Search.
    #[tokio::test]
    async fn pages_path_glob_compiles_to_glob_not_like() {
        let (pool, _dir) = test_pool().await;
        ensure_test_space(&pool).await;
        seed_pages(&pool, 16).await;

        // INCLUDE → `IN`, exact GLOB fragment + verbatim text bind.
        let inc = PagesProjection.compile(&FilterPrimitive::PathGlob {
            pattern: "*page*".into(),
            exclude: false,
        });
        assert_eq!(
            inc.sql,
            "b.id IN (SELECT page_id FROM pages_cache WHERE LOWER(title) GLOB ?)",
        );
        assert_eq!(inc.binds, vec![Bind::Text("*page*".to_string())]);

        // EXCLUDE → `NOT IN`, same sub-select.
        let exc = PagesProjection.compile(&FilterPrimitive::PathGlob {
            pattern: "*draft*".into(),
            exclude: true,
        });
        assert_eq!(
            exc.sql,
            "b.id NOT IN (SELECT page_id FROM pages_cache WHERE LOWER(title) GLOB ?)",
        );
        assert_eq!(exc.binds, vec![Bind::Text("*draft*".to_string())]);

        // It must be the GLOB dialect, never the old Pages LIKE form, and
        // must keep the Pages `b.id` alias (Search uses `b.page_id`).
        assert!(inc.sql.contains("LOWER(title) GLOB"));
        assert!(!inc.sql.contains("COLLATE NOCASE LIKE"));
        assert!(inc.sql.contains("b.id IN"));

        // The plan stays on pages_cache; `*page*` has no literal head, so
        // there is no title range to seek.
        let plan = explain_for(&pool, &inc.sql).await;
        eprintln!("[#1320-A EXPLAIN PathGlob *page*]\n{plan}");
        assert!(
            plan.to_lowercase().contains("pages_cache"),
            "PathGlob plan must reference pages_cache; got:\n{plan}"
        );
    }

    /// The plain `PagesProjection::compile_path_glob`: the GLOB alone,
    /// scanning `pages_cache`. The oracle the title-range form must agree with.
    fn compile_path_glob_scan_oracle(pattern: &str, exclude: bool, alias: &str) -> WhereClause {
        let op = if exclude { "NOT IN" } else { "IN" };
        WhereClause::new(
            format!("{alias}.id {op} (SELECT page_id FROM pages_cache WHERE LOWER(title) GLOB ?)"),
            vec![Bind::Text(pattern.to_string())],
        )
    }

    async fn page_ids_where(pool: &SqlitePool, wc: &WhereClause) -> Vec<String> {
        let sql = format!(
            "SELECT b.id FROM blocks b WHERE b.block_type = 'page' AND {} ORDER BY b.id",
            wc.sql
        );
        let mut query = sqlx::query_scalar::<_, String>(sqlx::AssertSqlSafe(sql.as_str()));
        for bind in &wc.binds {
            let Bind::Text(text) = bind else {
                panic!("PathGlob binds are text; got {bind:?}");
            };
            query = query.bind(text.clone());
        }
        query.fetch_all(pool).await.unwrap()
    }

    #[test]
    fn glob_literal_prefix_range_bumps_the_last_literal_char() {
        let range = |lo: &str, hi: &str| Some((lo.to_owned(), hi.to_owned()));
        assert_eq!(
            glob_literal_prefix_range("notes/*"),
            range("notes/", "notes0")
        );
        assert_eq!(glob_literal_prefix_range("proj?x"), range("proj", "prok"));
        assert_eq!(glob_literal_prefix_range("café*"), range("café", "cafê"));
        assert_eq!(
            glob_literal_prefix_range("del\u{7f}*"),
            range("del\u{7f}", "del\u{80}")
        );
        assert_eq!(glob_literal_prefix_range("*notes*"), None);
        assert_eq!(glob_literal_prefix_range("[pp]roj*"), None);
        // U+D7FF + 1 is a surrogate, not a char.
        assert_eq!(glob_literal_prefix_range("\u{d7ff}*"), None);
    }

    /// The `title COLLATE NOCASE` range never changes the page set:
    /// over a corpus mixing ASCII case, `@`/`A`/`a` around a bumped char,
    /// non-ASCII case (`é`/`É`), DEL, emoji and a literal `[`, every pattern
    /// selects the same pages as the scan oracle, included and excluded.
    /// Each raw pattern is checked as `prepare_globs` emits it (the Pages
    /// path) and verbatim (the advanced-query path delegates here without
    /// preparing).
    #[tokio::test]
    async fn pages_path_glob_title_range_matches_scan_oracle() {
        const TITLES: &[&str] = &[
            "Notes/child",
            "NOTES/Upper",
            "Notes/",
            "notes",
            "Notes0",
            "notes.x",
            "Projects",
            "proj-x",
            "alpha/x",
            "beta/y",
            "Café/menu",
            "CAFÉ/menu",
            "café",
            "É/acute",
            "é/acute",
            "at@/a",
            "atA/a",
            "ata/a",
            "del\u{7f}/a",
            "del\u{80}/a",
            "emoji\u{1F600}/a",
            "emoji\u{1F601}/a",
            "[lit]/a",
            "Meeting notes/x",
            "\u{d7ff}x",
            "\u{e000}x",
            "",
        ];
        const PATTERNS: &[&str] = &[
            "Notes/*",
            "NOTES/Upper",
            "notes*",
            "{alpha,beta}/*",
            "[pP]roj*",
            "proj?x",
            "Café/*",
            "CAFÉ/*",
            "É*",
            "é/*",
            "at@*",
            "del\u{7f}*",
            "emoji\u{1F600}*",
            "\u{d7ff}*",
            "Meeting?notes/*",
            "notes",
            "*/a",
            "notes/child",
        ];
        let (pool, _dir) = test_pool().await;
        ensure_test_space(&pool).await;
        let mut ids = Vec::with_capacity(TITLES.len());
        for (i, title) in TITLES.iter().enumerate() {
            let id = format!("01PAGE00000000000000GL{i:04}");
            sqlx::query(
                "INSERT INTO blocks (id, block_type, content, parent_id, position, page_id, space_id) \
                 VALUES (?, 'page', ?, NULL, ?, ?, ?)",
            )
            .bind(&id)
            .bind(*title)
            .bind(i64::try_from(i).unwrap())
            .bind(&id)
            .bind(TEST_SPACE_ID)
            .execute(&pool)
            .await
            .unwrap();
            sqlx::query(
                "INSERT INTO pages_cache \
                     (page_id, title, updated_at, inbound_link_count, child_block_count) \
                 VALUES (?, ?, 1735689600000, 0, 0)",
            )
            .bind(&id)
            .bind(*title)
            .execute(&pool)
            .await
            .unwrap();
            ids.push(id);
        }

        let mut narrowed = 0;
        for raw in PATTERNS {
            let mut candidates =
                crate::fts::glob_filter::prepare_globs(&[(*raw).to_string()]).unwrap();
            candidates.push((*raw).to_string());
            for pattern in &candidates {
                if glob_literal_prefix_range(pattern).is_some() {
                    narrowed += 1;
                }
                for exclude in [false, true] {
                    let got = page_ids_where(
                        &pool,
                        &PagesProjection.compile_path_glob(pattern, exclude, "b"),
                    )
                    .await;
                    let want = page_ids_where(
                        &pool,
                        &compile_path_glob_scan_oracle(pattern, exclude, "b"),
                    )
                    .await;
                    assert_eq!(got, want, "pattern {pattern:?} (exclude={exclude})");
                }
            }
        }
        // Every candidate but those opening with a metacharacter or ending
        // on U+D7FF is narrowed. Without this the parity above passes
        // vacuously if the range never fires.
        assert_eq!(narrowed, 28);
        assert_eq!(
            page_ids_where(
                &pool,
                &PagesProjection.compile_path_glob("notes/*", false, "b")
            )
            .await,
            ids[..3].to_vec(),
            "`notes/*` must match Notes/child, NOTES/Upper and Notes/ (ASCII case folds)"
        );
    }

    /// #1320 `SearchProjection::compile_path_glob` pins the LEGACY
    /// `LOWER(title) GLOB ?` dialect, proving the FTS path-glob cutover is byte-for-byte the same
    /// SQL the legacy `append_page_glob_subselect` emits for one pattern.
    /// The pattern is bound verbatim as `Bind::Text` (already prepared by
    /// `prepare_globs` — this compile site does NOT preprocess).
    #[test]
    fn search_path_glob_compiles_to_glob() {
        // INCLUDE → `IN`, exact legacy fragment + verbatim text bind.
        let inc = SearchProjection.compile(&FilterPrimitive::PathGlob {
            pattern: "*foo*".into(),
            exclude: false,
        });
        assert_eq!(
            inc.sql,
            "b.page_id IN (SELECT page_id FROM pages_cache WHERE LOWER(title) GLOB ?)",
        );
        assert_eq!(inc.binds, vec![Bind::Text("*foo*".to_string())]);

        // EXCLUDE → `NOT IN`, same sub-select.
        let exc = SearchProjection.compile(&FilterPrimitive::PathGlob {
            pattern: "*bar*".into(),
            exclude: true,
        });
        assert_eq!(
            exc.sql,
            "(b.page_id IS NULL OR b.page_id NOT IN (SELECT page_id FROM pages_cache WHERE LOWER(title) GLOB ?))",
        );
        assert_eq!(exc.binds, vec![Bind::Text("*bar*".to_string())]);

        // It must be the GLOB dialect, never the Pages LIKE form.
        assert!(inc.sql.contains("LOWER(title) GLOB"));
        assert!(!inc.sql.contains("COLLATE NOCASE LIKE"));
    }
}
