//! [`QueryProjection`]: the advanced-query surface's
//! [`Projection`] impl.
//!
//! The advanced query runs over `FROM blocks b` (the `b` alias), exactly
//! like [`PagesProjection`]. Every shared + metadata leaf therefore
//! DELEGATES to `PagesProjection`'s compiler so the SQL is byte-shape-
//! identical to the Pages surface (mirroring how
//! [`crate::filters::SearchProjection`] delegates `compile_has_property` /
//! `compile_space`). The exceptions delegate to `SearchProjection`, whose
//! rows are blocks too: `last-edited` (Pages reads `pages_cache`, which a
//! block row lacks) and `path` (Pages matches the page row; a query matches
//! every block on the page).
//!
//! What the advanced query supports:
//!
//! * **Shared:** `tag`, `tag-under` (search's `under:`), `path`, `has-property` (incl. typed Num/Date and the
//!   ordered/`Contains`/`StartsWith` predicates), `last-edited`, `space`,
//!   `priority`.
//! * **Metadata:** `state`, `block-type`, `due-date`, `scheduled`,
//!   `created`.
//!
//! What it does NOT support (kept as the trait default `unsupported()`):
//!
//! * **Pages-only physical leaves** — `orphan`, `stub`,
//!   `has-no-inbound-links`. These read a `pc.*` (`pages_cache`) alias that
//!   the advanced-query `FROM blocks b` does not join, AND they are
//!   page-grain predicates that don't generalise to arbitrary block rows.
//! * **Search-only leaves** — `regex`, `case-sensitive`, `whole-word`,
//!   `snippet`. Those belong to the full-text fast-follow.

use std::collections::HashSet;

use crate::filters::primitive::{Bind, DatePredicate, FilterPrimitive, Relation};
use crate::filters::{
    FilterExpr, LastEditedSpec, PagesProjection, Projection, PropertyPredicate, SearchProjection,
    WhereClause,
};

/// The advanced-query projection. Compiles every shared + #1280-metadata
/// leaf by delegating to [`PagesProjection`] (both compile on the `b`
/// alias), except `last-edited` and `path` (see the module docs). Pages-only physical
/// leaves and Search-only leaves fall through to the trait's `unsupported()`
/// default.
#[derive(Debug, Clone, Copy, Default)]
pub struct QueryProjection;

/// The keys an advanced query accepts: the shared vocabulary plus the #1280
/// metadata leaves. Deliberately EXCLUDES the Pages-only surface-physical
/// leaves (`orphan` / `stub` / `has-no-inbound-links`) and the Search-only
/// leaves — both groups compile to `unsupported()` on this surface, and the
/// engine's allow-list gate rejects them before compilation with a typed
/// validation error.
pub static QUERY_ALLOWED_KEYS: std::sync::LazyLock<HashSet<&'static str>> =
    std::sync::LazyLock::new(|| {
        HashSet::from([
            // Shared.
            "tag",
            "tag-under",
            "path",
            "has-property",
            "last-edited",
            "space",
            "priority",
            // #1280 metadata.
            "state",
            "block-type",
            "due-date",
            "scheduled",
            "created",
            // #1455 relational / multi-hop predicates.
            "links-to",
            "linked-from",
            "has-parent-matching",
            "related",
            // Direct-children structural leaf (`b.parent_id = ?`).
            "child-of",
        ])
    });

impl Projection for QueryProjection {
    fn allowed_keys() -> &'static HashSet<&'static str> {
        &QUERY_ALLOWED_KEYS
    }

    // ── Shared leaves — delegate to PagesProjection on the given `alias`. ──
    fn compile_tag(&self, tag: &str, alias: &str) -> WhereClause {
        PagesProjection.compile_tag(tag, alias)
    }
    fn compile_tag_or_ref(&self, tag: &str, alias: &str) -> WhereClause {
        PagesProjection.compile_tag_or_ref(tag, alias)
    }
    fn compile_tag_under(&self, tag: &str, alias: &str) -> WhereClause {
        SearchProjection.compile_tag_under(tag, alias)
    }
    fn compile_child_of(&self, parent: &str, alias: &str) -> WhereClause {
        PagesProjection.compile_child_of(parent, alias)
    }
    fn compile_path_glob(&self, pattern: &str, exclude: bool, alias: &str) -> WhereClause {
        // A query's rows are blocks: the glob is on the title of the block's
        // page, as in search. Pages matches the page row itself.
        SearchProjection.compile_path_glob(pattern, exclude, alias)
    }
    fn compile_has_property(
        &self,
        key: &str,
        predicate: &PropertyPredicate,
        alias: &str,
    ) -> WhereClause {
        PagesProjection.compile_has_property(key, predicate, alias)
    }
    fn compile_last_edited(&self, spec: &LastEditedSpec, alias: &str) -> WhereClause {
        // Pages reads the page-wide `pc.last_edited_ms`; a block row has no `pc`.
        SearchProjection.compile_last_edited(spec, alias)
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

    // ── #1280 metadata leaves — delegate to PagesProjection. ──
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

    // ── #1455 relational / multi-hop predicates ───────────────────────
    //
    // Bind ordering: every fragment below appends its `Bind` values in the
    // SAME left-to-right order the `?` placeholders appear in its SQL. The
    // engine's structured assembler ([`SqlFragment`](crate::filters::SqlFragment))
    // numbers the placeholders `?1, ?2, …` in textual (bind) order in one
    // arithmetic pass, so as long as each fragment keeps that
    // invariant the engine's positional binding lines up exactly — no
    // `?N`-index collision between the outer query and these subqueries.
    fn compile_links_to(&self, target: &str, alias: &str) -> WhereClause {
        SearchProjection.compile_links_to(target, alias)
    }
    fn compile_linked_from(&self, source: &str, alias: &str) -> WhereClause {
        SearchProjection.compile_linked_from(source, alias)
    }
    fn compile_has_parent_matching(&self, matcher: &FilterExpr, alias: &str) -> WhereClause {
        // `EXISTS (SELECT 1 FROM blocks p1 WHERE p1.id = <alias>.parent_id
        // AND (<matcher compiled directly against the parent row>))`.
        //
        // The matcher is compiled AT COMPILE TIME against the parent alias
        // (every `compile_*` leaf now takes the row alias, so no
        // post-hoc byte-rewrite of emitted SQL is needed). Nested
        // `has-parent-matching` is handled by `compile_parent_matching` (below)
        // with a per-LEVEL alias (`p1`, `p2`, …) so an inner parent-row never
        // shadows an outer one (`p2.id = p1.parent_id`). `alias` is the outer
        // row this predicate is attached to (`b` at the top level); level 1 is
        // the first parent level.
        compile_parent_matching(matcher, alias, 1)
    }
    fn compile_related(&self, by: &Relation, matcher: &FilterExpr, alias: &str) -> WhereClause {
        compile_related_at(by, matcher, alias, 1)
    }

    // Pages-only physical leaves (orphan / stub / has-no-inbound-links) and
    // Search-only leaves keep the trait's `unsupported()` default — the
    // advanced-query `FROM blocks b` does not join `pages_cache`, and those
    // primitives are page-grain / full-text concerns. The engine's
    // allow-list gate rejects their keys before they reach `compile`.
}

/// Compile the `has-parent-matching` EXISTS subquery at nesting
/// `level` (1 = the immediate parent). Returns the `EXISTS (…)` fragment that
/// tests whether the row referenced by the `outer` alias's `parent_id` matches
/// `matcher`. The caller (`compile_has_parent_matching`) supplies the outer
/// alias `b` and `level = 1`; the recursion supplies the current `p{level}`
/// alias as `outer` for deeper levels — each level gets a DISTINCT `p{level}`
/// alias so an inner parent row never shadows an outer one (the `?N` /
/// alias-collision hazard the issue flags).
fn compile_parent_matching(matcher: &FilterExpr, outer: &str, level: usize) -> WhereClause {
    let parent = format!("p{level}");
    let inner = compile_expr_on_alias(matcher, &parent, level);
    if inner.is_unsupported() {
        return WhereClause::unsupported();
    }
    // The only join term is `{parent}.id = {outer}.parent_id` — no bind. The
    // matcher's binds are the ONLY binds, appended in `inner`'s emission
    // order; the assembler assigns their `?N` slots in that same textual order.
    WhereClause::new(
        format!(
            "EXISTS (SELECT 1 FROM blocks {parent} \
             WHERE {parent}.id = {outer}.parent_id AND ({}))",
            inner.sql
        ),
        inner.binds,
    )
}

/// `related` at nesting `level`, which names the tested row as in
/// [`compile_parent_matching`]. The subquery does not read the outer row, so
/// SQLite runs it once for the whole query and not once per block. A link or a
/// property can lead to a page moved to another space, which passes nothing;
/// the space is compared beside the id for that reason.
fn compile_related_at(
    by: &Relation,
    matcher: &FilterExpr,
    outer: &str,
    level: usize,
) -> WhereClause {
    let row = format!("p{level}");
    let inner = compile_expr_on_alias(matcher, &row, level);
    if inner.is_unsupported() {
        return WhereClause::unsupported();
    }
    let matching = format!("{row}.deleted_at IS NULL AND ({})", inner.sql);
    let page = format!("{row}.block_type = 'page' AND {matching}");
    let here = format!("({outer}.id, {outer}.space_id)");
    let mut binds = inner.binds;
    let sql = match by {
        Relation::Page => {
            format!("{outer}.page_id IN (SELECT {row}.id FROM blocks {row} WHERE {page})")
        }
        Relation::LinksTo => format!(
            "{here} IN (SELECT l.source_id, {row}.space_id FROM blocks {row} \
               JOIN block_links l ON l.target_id = {row}.id WHERE {page}) \
             AND {outer}.content NOT GLOB '{{{{query *}}}}'"
        ),
        Relation::LinkedFrom => format!(
            "{here} IN (SELECT l.target_id, src.space_id FROM blocks src \
               JOIN block_links l ON l.source_id = src.id \
             WHERE src.page_id IN (SELECT {row}.id FROM blocks {row} WHERE {page}) \
               AND src.deleted_at IS NULL \
               AND src.content NOT GLOB '{{{{query *}}}}')"
        ),
        Relation::Property { key } => {
            binds.insert(0, Bind::Text(key.clone()));
            format!(
                "{here} IN (SELECT bp.block_id, {row}.space_id FROM block_properties bp \
                   LEFT JOIN json_each(bp.value_list) li \
                   JOIN blocks {row} ON {row}.id = COALESCE(bp.value_ref, li.value) \
                 WHERE bp.key = ? AND {page})"
            )
        }
        // Up from every match, so the matcher runs once and not once per
        // block above it.
        Relation::Below => format!(
            "{outer}.id IN (WITH RECURSIVE above(id, depth) AS (\
               SELECT {row}.parent_id, 1 FROM blocks {row} \
               WHERE {row}.parent_id IS NOT NULL AND {matching} \
               UNION SELECT up.parent_id, above.depth + 1 FROM above \
                 JOIN blocks up ON up.id = above.id \
               WHERE up.parent_id IS NOT NULL AND above.depth < 100) \
             SELECT id FROM above)"
        ),
    };
    WhereClause::new(sql, binds)
}

/// Compile a [`FilterExpr`] so every leaf references `alias.` directly.
/// Mirrors [`CompileExpr::compile_expr`](crate::filters::CompileExpr::compile_expr)'s
/// AND/OR/NOT folding (including the 3-valued `NOT COALESCE((…), 0)`
/// complement) but compiles each leaf onto `alias` AT COMPILE TIME (#2320 —
/// via [`Projection::compile_on_alias`], no post-hoc SQL rewrite) and, for a
/// nested `has-parent-matching` or `related` leaf, descends at `level + 1`
/// with `alias` as the outer row.
fn compile_expr_on_alias(expr: &FilterExpr, alias: &str, level: usize) -> WhereClause {
    match expr {
        FilterExpr::Leaf {
            primitive: FilterPrimitive::HasParentMatching { matcher },
        } => compile_parent_matching(matcher, alias, level + 1),
        FilterExpr::Leaf {
            primitive: FilterPrimitive::Related { by, matcher },
        } => compile_related_at(by, matcher, alias, level + 1),
        FilterExpr::Leaf { primitive } => QueryProjection.compile_on_alias(primitive, alias),
        FilterExpr::And { children } => combine_on_alias(children, alias, level, " AND ", "1=1"),
        FilterExpr::Or { children } => combine_on_alias(children, alias, level, " OR ", "1=0"),
        FilterExpr::Not { child } => {
            let c = compile_expr_on_alias(child, alias, level);
            if c.is_unsupported() {
                return WhereClause::unsupported();
            }
            WhereClause::new(format!("NOT COALESCE(({}), 0)", c.sql), c.binds)
        }
    }
}

/// AND/OR-join children, each compiled on `alias` (mirrors
/// `CompileExpr::combine`). Empty list yields the supplied identity.
fn combine_on_alias(
    children: &[FilterExpr],
    alias: &str,
    level: usize,
    joiner: &str,
    identity: &str,
) -> WhereClause {
    if children.is_empty() {
        return WhereClause::new(identity.to_string(), Vec::new());
    }
    let mut sql = String::new();
    let mut binds: Vec<Bind> = Vec::new();
    for (i, child) in children.iter().enumerate() {
        let c = compile_expr_on_alias(child, alias, level);
        if c.is_unsupported() {
            return WhereClause::unsupported();
        }
        if i > 0 {
            sql.push_str(joiner);
        }
        sql.push('(');
        sql.push_str(&c.sql);
        sql.push(')');
        binds.extend(c.binds);
    }
    WhereClause::new(sql, binds)
}

// Assembly equivalence: the structured `SqlFragment` path must render
// a multi-fragment advanced-query filter to BYTE-IDENTICAL SQL as the former
// char-by-char `?`→`?N` renumber. The golden string below was captured from
// `origin/main`'s renumber over the exact same tree.
#[cfg(test)]
mod assembly_equivalence {
    use super::*;
    use crate::filters::primitive::PropertyValue;
    use crate::filters::{CompileExpr, SqlFragment};

    fn leaf(p: FilterPrimitive) -> FilterExpr {
        FilterExpr::leaf(p)
    }

    /// Byte-for-byte golden of `origin/main`'s renumber over the tree below,
    /// starting at `?3` (the advanced-query filter's first free slot with no
    /// full-text term: `?1` = space_id, filter binds start at `?2`… here the
    /// harness starts numbering at 3 to mirror the full-text layout).
    /// `LAST_EDITED` stands for `last_edited_ms_sql("b.id")`, `NESTED_TAGS_n`
    /// for `TAG_AND_NESTED_IDS_SQL` bound at `?n`.
    const GOLDEN_NUM: &str = "(b.id IN (WITH wanted(id) AS MATERIALIZED (NESTED_TAGS_3) SELECT block_id FROM block_tags WHERE tag_id IN wanted UNION SELECT r.source_id FROM block_tag_refs r JOIN blocks q ON q.id = r.source_id WHERE r.tag_id IN wanted AND q.content NOT GLOB '{{query *}}')) AND (EXISTS (SELECT 1 FROM block_properties WHERE block_id = b.id AND key = ?4 AND ((value_num IS NOT NULL AND value_num > ?5) OR EXISTS (SELECT 1 FROM json_each(value_list) li WHERE li.type IN ('integer', 'real') AND li.value > ?6)))) AND (((b.todo_state IN (?7))) OR (NOT COALESCE((b.block_type IN (?8)), 0))) AND (COALESCE(LAST_EDITED, 0) >= (CAST(strftime('%s', 'now', ?9) AS INTEGER) * 1000)) AND (b.id IN (SELECT l.source_id FROM block_links l WHERE l.target_id = ?10) AND b.content NOT GLOB '{{query *}}') AND (EXISTS (SELECT 1 FROM blocks p1 WHERE p1.id = b.parent_id AND ((p1.id IN (WITH wanted(id) AS MATERIALIZED (NESTED_TAGS_11) SELECT block_id FROM block_tags WHERE tag_id IN wanted UNION SELECT r.source_id FROM block_tag_refs r JOIN blocks q ON q.id = r.source_id WHERE r.tag_id IN wanted AND q.content NOT GLOB '{{query *}}')) AND (EXISTS (SELECT 1 FROM blocks p2 WHERE p2.id = p1.parent_id AND ((p2.todo_state IS NULL OR p2.todo_state NOT IN (?12))))))))";

    #[test]
    fn structured_assembly_is_byte_identical_to_legacy_renumber() {
        let expr = FilterExpr::And {
            children: vec![
                leaf(FilterPrimitive::Tag { tag: "TAGX".into() }),
                leaf(FilterPrimitive::HasProperty {
                    key: "score".into(),
                    predicate: PropertyPredicate::Gt {
                        value: PropertyValue::Num { value: 2.0 },
                    },
                }),
                FilterExpr::Or {
                    children: vec![
                        leaf(FilterPrimitive::State {
                            values: vec!["TODO".into()],
                            is_null: false,
                            exclude: false,
                        }),
                        FilterExpr::Not {
                            child: Box::new(leaf(FilterPrimitive::BlockType {
                                values: vec!["page".into()],
                                exclude: false,
                            })),
                        },
                    ],
                },
                leaf(FilterPrimitive::LastEdited {
                    spec: LastEditedSpec::Rolling { days: 7 },
                }),
                leaf(FilterPrimitive::LinksTo {
                    target: "BLK1".into(),
                }),
                leaf(FilterPrimitive::HasParentMatching {
                    matcher: Box::new(FilterExpr::And {
                        children: vec![
                            leaf(FilterPrimitive::Tag { tag: "PTAG".into() }),
                            leaf(FilterPrimitive::HasParentMatching {
                                matcher: Box::new(leaf(FilterPrimitive::State {
                                    values: vec!["DONE".into()],
                                    is_null: false,
                                    exclude: true,
                                })),
                            }),
                        ],
                    }),
                }),
            ],
        };
        let wc = QueryProjection.compile_expr(&expr);
        assert!(!wc.is_unsupported());
        let bind_count = wc.binds.len();
        // The production assembly path: structured fragment, arithmetic
        // renumber in one pass.
        let fragment = SqlFragment::from_where_clause(wc);
        let mut next = 3usize;
        let rendered = fragment.render(&mut next);
        let nested_tags = crate::filters::primitive::TAG_AND_NESTED_IDS_SQL;
        let golden = GOLDEN_NUM
            .replace("LAST_EDITED", &crate::filters::last_edited_ms_sql("b.id"))
            .replace("NESTED_TAGS_3", &nested_tags.replace('?', "?3"))
            .replace("NESTED_TAGS_11", &nested_tags.replace('?', "?11"));
        assert_eq!(rendered, golden, "renumbered SQL must be byte-identical");
        assert_eq!(bind_count, 10, "bind count unchanged");
        assert_eq!(fragment.param_count(), 10, "fragment param count == binds");
        assert_eq!(next, 13, "next free slot after 10 placeholders from ?3");
    }
}
