# Filter primitives — the shared cross-surface filter compiler

Every structural filter in Agaric — Pages, Search, Backlinks, and the
advanced-query surface — compiles through **one** vocabulary. The contract is
one sentence:

> A `FilterPrimitive` is a **value**; a `Projection` is **how that value
> compiles to SQL** for a given surface.

The `FilterPrimitive` / `Projection` engine is the **single filter compiler
shared across four surfaces**, each with its own `Projection` impl and its own
`ALLOWED_KEYS` gate:

| Surface | Projection | Lives in |
|---------|------------|----------|
| Pages   | `PagesProjection` | [`src-tauri/agaric-store/src/filters/primitive.rs`](../../src-tauri/agaric-store/src/filters/primitive.rs) |
| Search (FTS) | `SearchProjection` | [`src-tauri/agaric-store/src/filters/primitive.rs`](../../src-tauri/agaric-store/src/filters/primitive.rs) |
| Backlinks | `BacklinkProjection` | [`src-tauri/agaric-store/src/backlink/projection.rs`](../../src-tauri/agaric-store/src/backlink/projection.rs) |
| Advanced query | `QueryProjection` | [`src-tauri/agaric-store/src/query/projection.rs`](../../src-tauri/agaric-store/src/query/projection.rs) |

The primitive types live in
[`src-tauri/agaric-store/src/filters/primitive.rs`](../../src-tauri/agaric-store/src/filters/primitive.rs)
and are re-exported from
[`src-tauri/agaric-store/src/filters/mod.rs`](../../src-tauri/agaric-store/src/filters/mod.rs); the
boolean-tree composition lives in
[`src-tauri/agaric-store/src/filters/expr.rs`](../../src-tauri/agaric-store/src/filters/expr.rs).

This document is the architecture reference. For the user-facing facet guide,
see [`docs/PAGES.md`](../PAGES.md). For the Pages view data flow, see
[`docs/architecture/pages-view.md`](pages-view.md).

## The primitive enum

`FilterPrimitive` is a tagged enum grouped by which surface(s) admit it. The
**shared** and metadata groups are what make the engine cross-surface; the
other groups are surface specialties.

| Group | Variants |
|-------|----------|
| **Shared** | `Tag`, `TagOrRef`, `PathGlob { pattern, exclude }` (the page's own row on Pages; the title of the block's page on Search and the advanced query), `HasProperty { key, predicate: PropertyPredicate }`, `LastEdited { spec: LastEditedSpec }`, `Space { space_id }`, `Priority { values, is_null, exclude }` |
| **Metadata** | `State { values, is_null, exclude }`, `BlockType { values, exclude }`, `DueDate { predicate: DatePredicate }`, `Scheduled { predicate: DatePredicate }`, `Created { after, before }` |
| **Advanced query only** | `TagUnder { tag }` (what `Tag` matches, or inherited; key `tag-under`), `ChildOf { parent }`, `LinksTo { target }`, `LinkedFrom { source }`, `HasParentMatching { matcher: FilterExpr }`, `Related { by: Relation, matcher: FilterExpr }` |
| **Pages-only** | `Orphan`, `Stub`, `HasNoInboundLinks` |
| **Search-only** | `Regex`, `CaseSensitive`, `WholeWord`, `Snippet { spec: SnippetSpec }` |

### Value sub-types

- **`Tag`** matches the tag and every live tag of its space named under it
  (`projects` finds `projects/web`, ASCII case folded): the names are the only
  hierarchy, read by `TAG_AND_NESTED_IDS_SQL`. Pages, Search and the advanced
  query share the leaf. A block carries a tag attached (`block_tags`) or written
  inline (`block_tag_refs`), except a query block's inline tags, which name what
  it looks for: it would list itself. A tag in the Trash is still carried where it is
  attached, and no longer where a text names it. `TagOrRef`, the leaf a tag's own page lists by,
  matches the one tag, carried the same two ways, a query block's inline tags
  included, as the Tags list counts it.
- **`State`, `Priority`** with no value and no `is_null` filter nothing. A
  **`BlockType`** with no value finds nothing, and with `exclude` everything.
- **`PathGlob`** takes the pattern as typed. Every surface reads it with
  `prepare_globs`: the case of letters folded (outside a `[class]`, by spelling
  out each case of a letter `LOWER()` leaves), anywhere in the title when it holds no
  wildcard, `a, b` and `{a,b}` as either. The compilers take the prepared
  pattern. A pattern with nothing in it filters nothing. A block on no page (a
  tag) has no title: no pattern finds it, and `exclude` keeps it.
- **`PropertyPredicate`** — an internally-tagged enum that fuses the operator
  with its operand, so an `Eq`-without-value or `Exists`-with-value state is
  unrepresentable. The vocabulary is `Exists` / `NotExists` /
  `Eq { value }` / `Ne { value }` and the ordered + substring
  comparators `Lt` / `Gt` / `Lte` / `Gte` / `Contains` / `StartsWith` (each
  carrying a `PropertyValue`), and `Between { from, to }`, which one value has to
  satisfy at both ends: two comparisons would let two items of a list each meet one.
- **`PropertyValue`** — `Text { value }` (`Eq` / `Ne` fold case in every
  alphabet, by the `IGNORE_CASE` collation, except a select's options: `text_is`;
  `Contains` / `StartsWith` fold it too, by a `GLOB` that spells out the cases
  where `LIKE`, which folds ASCII only, would miss them: `like_test`) / `Ref { value }`,
  `Num { value: f64 }` (compared against `block_properties.value_num`, bound as
  a SQLite REAL) and `Date { value }` (lexical ISO compare against
  `value_date`; `Eq` / `Ne` also read `value_text`, where a key with no
  definition holds a day; a day asked of a `datetime` key does not find a day
  the key kept as text, which does not fit it). The texts `true` and `false`
  under `Eq` / `Ne` also read `value_bool`. `Contains` / `StartsWith` over a `Num` are meaningless and
  compile to `1=0`, except on a column-backed key (below).
- A `HasProperty` key migration 0088 keeps out of `block_properties` reads its
  `blocks` column instead (`todo_state`, `priority`, `due_date`,
  `scheduled_date`, and `space` as `space_id`; `db::reserved_key_blocks_column`),
  with every operand compared as text (`compile_column_property`): there
  `Contains` / `StartsWith` over a `Num` is a `LIKE` on the number's text.
- A row whose value is a list (`block_properties.value_list`) matches a
  comparison when one of its items does, and `Ne` when none is equal. A
  `Text` / `Ref` / `Date` value compares the string items, a `Num` the number
  items (`any_list_item`), so neither kind reaches the other. On the backlink
  surface `Ne` needs the key, as on a scalar row: a list matches when it holds
  an item of the value's kind and none is equal. `Exists` / `NotExists` test
  the key.
- **`DatePredicate`** — a predicate over a TEXT-ISO date column
  (`b.due_date`, `b.scheduled_date`): `IsNull` / `Before` / `After` /
  `OnOrBefore` / `OnOrAfter` / `On` / `Between`. Comparisons are **lexical** —
  ISO-8601 dates sort byte-wise the same as chronologically. The Pages/Backlink
  `due-date` / `scheduled` columns store pure `YYYY-MM-DD`, so `On` compiles to
  the DATE-exact `= ?` form (which already matches the whole calendar day),
  staying byte-identical with the backlink resolver oracle.
- **`LastEditedSpec`** — `Rolling { days }` / `Range { start, end }` /
  `OlderThan { days }`. Pages compares the page-wide `pages_cache.last_edited_ms`
  its "Last edited" sort reads; Search and the advanced query compare the
  block's own newest op, else its ULID creation time (`last_edited_ms_sql`).
- **`SnippetSpec`** — FTS5 `snippet()` window parameters.

### Wire format

The enum and its serde-exposed sub-types derive `Serialize` / `Deserialize` /
`specta::Type` with **internal tagging** (`#[serde(tag = "type")]`), so the
generated TypeScript binding in [`src/lib/bindings.ts`](../../src/lib/bindings.ts) is a discriminated
union of the shape `{ type: "Orphan" } | { type: "Tag"; tag: string } | …`.
Newtype variants are declared as single-field struct variants
(`Tag { tag: String }`, not `Tag(String)`) because serde's internal tagging
cannot represent a newtype-of-primitive — this matches the `BacklinkFilter`
convention. `FilterPrimitive` is `PartialEq` but **not** `Eq`: the
`Num { value: f64 }` operand makes `Eq` underivable.

## The Projection trait

`Projection` is the per-surface compiler. Each surface decides which primitives
it supports and how each one compiles to SQL on its schema:

- The shared leaves — `compile_tag`, `compile_tag_or_ref`, `compile_child_of`,
  `compile_path_glob`, `compile_has_property`, `compile_last_edited`,
  `compile_space`, `compile_priority` — are required methods.
- Every other leaf (metadata, advanced-query-only, Pages-only, Search-only)
  **defaults to `WhereClause::unsupported()`** on the trait, so a surface opts
  in only by overriding it.

Each `compile_*` returns a `WhereClause { sql, binds, unsupported }` — a
boolean-valued SQL fragment, its positional bind values, and an explicit
"unsupported" flag. `WhereClause::unsupported()` is a sentinel
(`1=0 /* UNSUPPORTED */` with `unsupported: true`); it must never reach SQL.
The allow-list gate (below) is the production guard; the sentinel is
defence-in-depth.

`Bind` is the three-affinity bind shape: `Text(String)` / `Int(i64)` /
`Real(f64)` (the last carrying numeric property values).

### The four projections

- **`PagesProjection`** implements the shared leaves, all three Pages-only
  physical leaves (`orphan` / `stub` / `has-no-inbound-links`, which read the
  materialised `pages_cache` counts), **and** the metadata leaves (so the
  advanced-query surface can delegate to it). It compiles on the `b` block
  alias over `pages_cache pc CROSS JOIN blocks b`.
- **`SearchProjection`** implements the shared leaves plus the Search-only
  specialties, and is **wired into the FTS query path**
  ([`src-tauri/agaric-store/src/fts/filter_builder.rs`](../../src-tauri/agaric-store/src/fts/filter_builder.rs)):
  the structural side of a search — `space`, `tag`, page-name glob,
  `last-edited`, `state`, `block-type`, `due-date`, `scheduled` — is routed
  through `SearchProjection` rather than a parallel hand-built SQL path. Both
  surfaces share the `LOWER(title) GLOB ?` page-name dialect. Pages
  keys on `b.id` (the Pages list on `pc.page_id`, through
  `PagesProjection::compile_path_glob_on`) and Search on `b.page_id`; Pages also
  bounds a pattern's literal head on `idx_pages_cache_title_nocase`.
  A search whose `OR` or `NOT` applies to filters, or that has a condition with no
  `SearchFilter` field of its own (a comparison, a page, a block type), sends them as one
  `SearchFilter.filter_expr`, compiled by `compile_expr`; `prepare_metadata`
  accepts only the leaves the search syntax writes.
- **`BacklinkProjection`** ([`backlink/projection.rs`](../../src-tauri/agaric-store/src/backlink/projection.rs))
  compiles the correlated backlink leaf fragments: `has-property`, `priority`,
  and the metadata set (`state` / `block-type` / `due-date` / `scheduled`
  / `created`). The backlink resolver's `compile_backlink_filter` is where the
  shared boolean tree's complement logic comes from (see below).
- **`QueryProjection`** ([`query/projection.rs`](../../src-tauri/agaric-store/src/query/projection.rs))
  is the advanced-query surface. It supports the shared and metadata leaves and
  **delegates them to `PagesProjection`** (both compile on the `b` alias), so
  the advanced query's SQL is byte-shape-identical to the Pages surface. The
  exceptions delegate to `SearchProjection`, whose rows are blocks too:
  `last-edited` (Pages reads the page-wide `pages_cache` column), `path` (Pages
  matches the page row), `tag-under`, `links-to` and `linked-from`. It compiles
  `has-parent-matching` and `related` itself. `related` (the page the block is on, one it links to, one that links to it, one a property holds, or any block below it: `Relation`) is a
  subquery that does not read the outer row, so SQLite runs the matcher once per
  query and not once per block. Pages-only
  physical leaves and Search-only leaves fall through to `unsupported()`.

## Per-surface allow-list gate

Each surface declares a static key set; a primitive's `allowed_key()` maps it to
its token, and the surface rejects any primitive whose key is not in its set
with `AppError::Validation`:

- `PAGES_ALLOWED_KEYS` — the shared keys plus `orphan` / `stub` /
  `has-no-inbound-links`.
- `SEARCH_ALLOWED_KEYS` — the shared keys plus `regex` / `case-sensitive` /
  `whole-word` / `snippet` and, for the search syntax, `created` / `links-to` /
  `linked-from`.
- `BACKLINK_ALLOWED_KEYS` — `has-property` / `priority` plus the metadata
  keys (`state` / `block-type` / `due-date` / `scheduled` / `created`).
- `QUERY_ALLOWED_KEYS` — the shared keys plus the metadata keys and the
  advanced-query-only keys (`tag-under` / `child-of` / `links-to` /
  `linked-from` / `has-parent-matching` / `related`). Deliberately **excludes** the Pages-only physical leaves and the Search-only
  leaves (both compile to `unsupported()` on this surface).

The gate is the trust boundary: on Pages, the *Add filter* menu
([`src/components/PageBrowser/AddFilterPopover.tsx`](../../src/components/PageBrowser/AddFilterPopover.tsx))
only offers allowed filters, but the backend allow-list — not the UI — is what
rejects an out-of-vocabulary primitive on the wire.

**Invariant:** admitting a primitive on one surface and not another is a
*deliberate diff* in both `ALLOWED_KEYS` **and** the `Projection` impl. A
cross-surface consistency test asserts that every routed key is present in its
surface's allow-list, so adding a primitive without registering its key (or its
`compile_*`) is caught.

## Boolean composition — `FilterExpr`

[`FilterExpr`](../../src-tauri/agaric-store/src/filters/expr.rs) is the boolean tree over
`FilterPrimitive` leaves: `Leaf` / `And { children }` / `Or { children }` /
`Not { child }`. A flat chip-row `Vec<FilterPrimitive>` is exactly
`FilterExpr::And { children: [Leaf, …] }` (built by `FilterExpr::all`), so the
existing flat-conjunction surfaces lift losslessly; the tree only **adds** the
ability to nest `Or` / `Not`.

`compile_expr` is a blanket extension on every `Projection`: it recurses the
tree, compiling each leaf and joining the fragments with SQL booleans:

- **`And`** joins children with ` AND `, parenthesising each and ordering them
  cheapest first (`child_cost`); empty `And` is the identity `1=1` (TRUE).
- **`Or`** joins with ` OR `, parenthesising each; empty `Or` is the identity
  `1=0` (FALSE).
- **`Not`** wraps its child in the **3-valued complement**
  `NOT COALESCE((…), 0)` — `COALESCE` folds a NULL (a LEFT-JOIN miss / unknown)
  to 0 *before* negating, so `Not` is the set complement over non-deleted rows
  rather than SQL's `NOT NULL = NULL` (which would silently drop the row). This
  is lifted verbatim from the backlink resolver's `compile_backlink_filter`, so
  the two boolean compilers agree.
- **Unsupported propagation** — if any leaf is unsupported on the projection,
  the *whole* expression compiles to `unsupported()`; the allow-list gate then
  rejects it as a unit rather than silently emitting a `1=0` conjunct.

### Depth guard

`compile_expr` recurses **unbounded** and is an infallible pure SQL builder, so
depth validation is a separate, caller-invoked gate. `FilterExpr::validate_depth`
rejects a tree whose nesting exceeds `FilterExpr::MAX_DEPTH` (50,
mirroring the backlink resolver's bound) with `AppError::Validation`. Callers
building a tree from **untrusted** input (the advanced-query IPC) MUST call it
before `compile_expr`. Depth counts **nesting**, not breadth — a 1000-leaf-wide
single `And` is fine; only nesting can overflow the recursion.

## The advanced-query engine

The advanced-query surface is the first end-to-end consumer of the full stack:
a composable boolean tree over every shared + metadata dimension, optionally
intersected with full-text, returned as a keyset-paginated page of blocks.

- **Command:** `run_advanced_query`
  ([`src-tauri/src/commands/advanced_query.rs`](../../src-tauri/src/commands/advanced_query.rs))
  is a thin IPC wrapper over `query::compile_and_run`
  ([`src-tauri/agaric-store/src/query/engine.rs`](../../src-tauri/agaric-store/src/query/engine.rs)).
- **Request:** `AdvancedQueryRequest { space_id, filter, sort, cursor, limit, fulltext, group_by, aggregates, in_groups }`.
  `filter` is a `FilterExpr` defaulting to `And { children: [] }` (the TRUE
  expression → every block in the space but template pages and their blocks,
  the journal template's tasks, and saved views). `fulltext`, `group_by` and `aggregates` are optional.
- **Response:** `AdvancedQueryResponse { rows, groups, next_cursor, has_more, total_count, aggregates }`,
  where each `QueryResultRow` is an `ActiveBlockRow` flattened with a `score`.
  A `group_by` request runs the grouped path (`run_grouped`): `groups` carries
  the bucket page and `rows` stays empty. `GroupSpec::inner` splits each bucket
  by a second key into its own `groups` (at most `SUBGROUP_PREVIEW`, with
  `group_count` for the rest), and `GroupSpec::sort` orders both levels by the
  row count or by one of the request's aggregates. A bucket's `members` are its
  first `GROUP_MEMBER_PREVIEW` rows; a flat request naming the bucket in
  `in_groups` (one pair of key and value per level) has all of them.

### Pipeline

1. **Depth gate** — `validate_depth` rejects pathological nesting before the
   unbounded compile.
2. **Allow-list gate** — every leaf key must be in `QUERY_ALLOWED_KEYS`; an
   unsupported key (e.g. `orphan`) is rejected with `AppError::Validation`.
   Then `datetime` operands and page-name patterns are read as typed.
3. **Compile** — `QueryProjection::compile_expr` folds the tree into one
   `WhereClause` (an `unsupported()` result is rejected defensively).
4. **Assemble** — `FROM blocks b WHERE b.space_id = ? AND b.deleted_at IS NULL
   AND <not under a template page> AND <not a saved view> AND (<compiled>)`,
   the template guard, which also covers the tasks of the journal template,
   dropped when the filter asks for blocks carrying the `template` or
   `journal-template` property, not when it negates it (as the agenda does,
   a template's placeholder blocks are not notes), with the anonymous `?`
   placeholders renumbered to explicit `?N` so the space, filter, keyset (and
   MATCH) binds never collide (mirroring `compile_pages_filters`).
5. **Full-text composition** — when `fulltext` is `Some`, the FROM becomes
   `fts_blocks fts JOIN blocks b ON b.id = fts.block_id` and `fts_blocks MATCH ?1`
   (the **sanitised** query) is AND-composed in front of the structural
   predicate — the MATCH **∩** the structural WHERE. The per-row `bm25` rank
   (`fts.rank`, lower = better) fills the `score` channel and becomes the
   relevance sort source. An FTS5 parse error surfaces as `AppError::Validation`,
   not `Database`.
6. **Sort + keyset** — `SortSource::Column { name: SortColumn }` maps each key
   to a *literal* column (the `SortColumn` enum is closed, so a sort key
   can never be a user string spliced into SQL); `Title` is the title of the
   page the block is on, then `b.page_id`, so pages whose titles sort the same
   keep their blocks apart; `Content` is the block's own text.
   `SortSource::Property { key }`
   binds its key and joins that property's one row (and the page a `ref`
   names), in the order of its type: numbers by size (a checkbox is 0 or 1),
   dates by time, a select by its option's place, a page by its title, a list by
   its first item. Under one key numbers come before text, and a missing value is
   last in both directions. Text sorts in the `TEXT_ORDER` collation
   (`db::TEXT_ORDER`), the order of `title_sort_key`. `SortSource::Relevance` sorts
   on `fts.rank` and is **rejected unless** a `fulltext` term is present. Every
   sort terminates in the `b.id` tiebreaker so the keyset is total; the default
   is `b.id DESC` (newest-first), or relevance-first when full-text is present.
   The opaque cursor encodes the full sort tuple of the last row (with an
   epsilon band of `1e-9` times the rank on the float rank, so precision drift
   never skips or re-emits a boundary row, and different ranks stay apart
   however small they are).
7. **Count** — `total_count` (and the global `aggregates`) are computed over the
   same predicate on the **first** page only; cursor pages skip them.

## The vector / hybrid seam (designed, not built)

The wire shapes reserve forward-compat slots so a future semantic-search /
hybrid stage lands non-breaking — **none of this is implemented today**:

- `QueryResultRow::score` is a generic ranking channel. Today it carries the
  full-text `bm25` rank (or `None` for purely structural queries); a future
  vector pass could fill the same channel.
- `SortSource` is a tagged enum with only `Column`, `Property` and `Relevance` built. Its
  doc reserves `Aggregate` and `VectorScore` (vector similarity) variants,
  intentionally **not** added. Grouped queries run through the separate
  `run_grouped` path rather than a `SortSource::Aggregate`, and there is no
  vector channel to sort on yet.
- A future hybrid retrieval stage — a `vec0` (sqlite-vec) nearest-neighbour pass
  fused with the existing `bm25` channel via Reciprocal-Rank Fusion (RRF) — would
  slot in alongside the FTS5 `MATCH`, feeding a `VectorScore` sort source and the
  same `score` channel. This is a **documented design seam**, not a commitment.

## Frontend and remaining paths

The advanced-query UI is the recursive And/Or/Not builder
([`src/components/AdvancedQuery/FilterGroup.tsx`](../../src/components/AdvancedQuery/FilterGroup.tsx))
and saved views
([`src/components/AdvancedQuery/SavedViews.tsx`](../../src/components/AdvancedQuery/SavedViews.tsx)).

The Search-only specialties (`regex` / `case-sensitive` /
`whole-word` / `snippet`) run through FTS directly; only the structural subset
routes through `SearchProjection`.
