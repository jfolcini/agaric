<!-- markdownlint-disable MD060 -->
# Search & Query System

How Agaric finds blocks by content, by tag, by property, and by reference.

## Full-text search (FTS5)

Backed by SQLite's FTS5 virtual table (`fts_blocks`) with a **trigram tokenizer** (`tokenize = 'trigram case_sensitive 0 remove_diacritics 1'`, so case and accents are ignored). The trigram choice is load-bearing: SQLite's default tokenizer doesn't handle CJK languages; trigrams index any 3-character sliding window regardless of language. A term under 3 characters is not in the index; search, the backlink `Contains` filter and the query engine scan the indexed text for it instead (see [search.md](search.md) § Terms under the trigram floor).

The materializer maintains the FTS index incrementally on every `edit_block` / `create_block`; a full rebuild (`RebuildFtsIndex`) re-strips every block. Optimize scheduling: [operations.md](operations.md) § FTS5 maintenance.

`sanitize_fts_query` strips injection vectors (`NEAR / * / ( ) :`) while preserving quoted phrases and the `NOT` / `OR` / `AND` operators. Cursor pagination on `(rank, block id)`.

Search responses include the matching block plus its parent path (via batched `batch_resolve` IPC — see § N+1 IPC mitigation below).

## Tag queries

Boolean expressions over tags. `TagExpr` (`src-tauri/agaric-store/src/tag_query/mod.rs`) is an n-ary tree with two leaf kinds — an exact tag and a namespace prefix:

```rust
pub enum TagExpr {
    Tag(String),
    Prefix(String),
    And(Vec<TagExpr>),
    Or(Vec<TagExpr>),
    Not(Box<TagExpr>),
}
```

`query_by_tags` builds it from flat tag ids, prefixes and a mode (a query block in the older query text); no command takes a tree from the frontend. Search filters by tag through `SearchFilter` instead ([search.md](search.md)).

**Evaluation strategy:** the whole boolean tree compiles to a **single id-set subquery** — `And → INTERSECT`, `Or → UNION`, `Not → b.id NOT IN (<inner>)` against the non-deleted universe — pushed down as `b.id IN (<subquery>)`, so SQLite applies the cursor / `LIMIT` keyset directly instead of materialising the full matching id-set into Rust. `include_inherited` is resolved by joining against `block_tag_inherited` (the materialised cache); soft-deleted blocks are excluded. There is no depth gate or fallback: the only producer, `commands::tags`, builds trees at most three deep. `fast_path_matches_reference_full_matrix` (`src-tauri/agaric-store/src/tag_query/query.rs`) pins the pushed-down path against the test-only `resolve_expr` oracle.

## Property queries

`query_by_property(key, value, op)` filters by typed property column. The op enum (`CompareOp`, `src-tauri/agaric-store/src/backlink/types.rs`) is `Eq / Neq / Lt / Gt / Lte / Gte / Contains / StartsWith`. Numeric / date comparisons use `value_num` / `value_date`; text comparisons use `value_text` / `value_text_in` (prefix / exact). A comparison with `value_text` folds case in every alphabet (`like_test`, `text_is`), except between a select's options; `value_text_in` is exact.

Property keys reserved for built-ins (`todo_state`, `due_date`, etc.) are denormalised to dedicated columns on `blocks`. Query for these is direct column comparison; non-built-in keys go through `block_properties`.

## Backlinks

Two flavours:

- **Incoming links** (`LinkedReferences`) — every block carrying a `[[ULID]]`, `((ULID))`, or `#[ULID]` pointing at the target. Backed by the `block_links` / `block_tag_refs` caches.
- **Incoming mentions** (`UnlinkedReferences`) — case-insensitive substring matches of the target page's title (and aliases) in other blocks' content. Backed by FTS5 with a post-filter.

### Filter dimensions

`BacklinkFilter` (in `src-tauri/agaric-store/src/backlink/filters.rs`) is the full discriminator. Filters compose freely; the algorithm builds a leaf-set per filter, intersects them, applies a keyset cursor, and only then fetches the `BlockRow`s. This shape (filter → set → cursor → fetch) is the same pattern as the agenda filter.

Cursor pagination uses a block-id keyset (Created sort) or a `(value_{text,num,date}, b.id)` composite keyset with build-time NULLS-LAST handling (property sorts), pushed into SQL, so the database seeks straight to the cursor and returns one page (`LIMIT + 1`) per request instead of the whole filtered set.

## Inline query blocks

A block whose whole text is `{{query …}}` renders the query's results in place of its text (`StaticBlock` → `QueryResult`). The text after the `{{query` marker is one of three forms, told apart in this order (#6628):

1. **`v2:<base64url(JSON)>`**: the builder's advanced mode for a filter the search syntax cannot say, a `FilterExpr` with its `table` / `columns` (`src/lib/inline-query-spec.ts`). Export writes it as `v2n:<names> <description>` and import reads it back (`src-tauri/src/commands/pages/inline_query_md.rs`).
2. **The older query text** (`parseQueryExpression`, `src/lib/query-utils.ts`): `tag:prefix`, `property:k=v`, `type:tag expr:…`, `type:property key:… value:…`, `type:backlinks target:…`. `resolveLegacyQueryToFilterExpr` translates it to a `FilterExpr` where faithful; the rest keeps the legacy per-type IPCs. Frozen: read, never extended.
3. **The search syntax**, read by the search box's own parser (`src/lib/search-query/`, no prefix of its own) and compiled to a `FilterExpr` by `compileQueryText` (`src/lib/query-text.ts`): each tag token is a `Tag` leaf (the name looked up in the space as the search box looks it up, or a `#[ULID]` chip's own id; a name no tag holds is an `Or` of the tags nested under it), states and priorities one `State` / `Priority` leaf per sign, `prop:` a typed `HasProperty` (`infer_property_value`'s typing, plus a `Ref` for `[[…]]`, text for a quoted value, `today` as the day the query runs, `this-page` as a `Ref` to the page the block is on, and the operator the text has), `created:`, `block-type:`, `links-to:` and `linked-from:` the leaf of that name (`this-page` the block's page), `on-page:(…)`, `below:(…)`, `links-to:(…)`, `linked-from:(…)` and `prop:KEY:(…)` a `Related` leaf and `parent:(…)` a `HasParentMatching` one over what the text between the parentheses compiles to (`tokenize` keeps it in the word, `parseQuery` reads it as a query of its own; `parse`, the search box's, refuses it), a page title in `[[…]]` looked up with `resolve_page_title`, `due:` / `scheduled:` a `DatePredicate`, a relative bucket resolved on the day the query runs (`resolveNamedDate`, `src/lib/search-query/resolve-date.ts`, a port of `resolve_named_range` that the mock's search shares), `edited:` a `LastEdited` leaf whose date is sent as the instants its local day starts and ends at (`parseEditedValue`, `src/lib/last-edited.ts`; the engine reads a bare date as a UTC day). `under:` makes each tag a `TagUnder` leaf (what a `Tag` leaf matches, or inherited: `SearchProjection::compile_tag_under`, the SQL search runs for `under:`). `path:` / `not-path:` are `PathGlob` leaves over the patterns `prepareGlobs` yields (the engine binds a pattern as it stands), the names to keep in one `Or`; on this surface `PathGlob` reads the title of the block's page, as search does. The words outside every token are the request's `fulltext`. A text whose `OR` joins filters, or whose `NOT` stands before one (#6742, [OR and NOT between filters](../SEARCH.md#or-and-not-between-filters)) compiles its tree (`compileFilterTree` in `src/lib/search-query/compile-filter.ts`, which the search box's `filter_expr` shares): each AND run as above, joined by `And` / `Or` / `Not` nodes, each tag token as its own leaf (`tag:` a `Tag`, `under:` a `TagUnder`). Every form runs on `run_advanced_query`, and `conformance/fixtures/query_text_tokens_match_search.json` and `query_text_conditions_match_search.json` hold each token the search box takes to the rows `search_blocks` returns for the same text (`query_related_blocks.json` holds the others).

`isLegacyQueryText` decides between 2 and 3. Both texts have `tag:`, with different meanings: the older one's is a name prefix, attached or inline, repeats OR'd; the search syntax's is the tag or one nested under it, attached or inline, repeats AND'd. A block is the older text when it uses a key only that text reads (`property`, `type`, `expr`, `key`, `value`, `target`, `operator`, `date`) or its only keyed words are `tag:` words without `#` (the older text skips a word with no key), which is every block stored before the search syntax, so none changes its results; the search serializer always writes `tag:#…`. `table:`, `columns:` and `sort:` are view words both texts carry; the reader blanks them before parsing, and the search box never registers them.

A token the parser refuses, or a tag or page name the space does not have, is an error naming it and its column, never an empty result. A text with neither a filter nor a word to search for is an error too, not the whole space.

The stored text is the block's content: sync, *Edit as Markdown*, the MCP tools and the Markdown export carry it unchanged, a `#[ULID]` chip exported as `#name` as anywhere else. Results refetch on graph-structure changes and property events (`useQueryExecution`).

## Visual query builder

`BacklinkFilterBuilder` and `QueryBuilderModal` are the two visual surfaces. `QueryBuilderModal`'s simple mode writes the older query text, except a picked tag, which goes in as its `#[ULID]` chip: by name the older text would also list the tags that start with it. Its advanced mode writes the search syntax when the filter is a tree of `And`, `Or` and `Not` over leaves the syntax has a token for, and a `v2:` payload otherwise, and says which. `filterToQueryText` (`src/lib/query-text.ts`) writes the words node by node, an `Or` inside an `And` in parentheses, a tag as its `#[ULID]` chip, and keeps them only when `compileQueryText` reads them back as the same tree (nested nodes of one kind flattened, children in any order) and `isLegacyQueryText` does not claim them: an empty group, a leaf with no token (`edited` older than a number of days no word has), or a value holding a `"` stays `v2:`. The text `5` is written `"5"`, which the reader keeps as text. The modal opens a search-syntax block in advanced mode with the filter it compiles to; a block the text cannot compile (`this-page` among them, as the modal passes no page), or one holding what the form has no control for (`CompiledQueryText.textOnly`: free text, `under:`, a range of property values, a relative date or `today`, which the form would save as today's dates, and a name standing for its nested tags, which it would save as today's tags), is not opened, since saving the form would overwrite it. A stored `v2:` block is rewritten as text only when it is saved from the builder.

## Pagination invariant

Every list IPC is **cursor-paginated**, never offset-paginated. The cursor is opaque (base64-encoded JSON of the sort tuple). Offset pagination was rejected because:

- It silently returns inconsistent results when the underlying set mutates between pages (concurrent edits / sync).
- It can't survive deletion of pre-cursor rows.

Out-of-range limits are **loudly rejected, never silently clamped**: the backend surfaces `AppError::Validation` for any limit outside its cap — `PageRequest::new` accepts `[1, 200]` (`MAX_PAGE_SIZE`), the cap `list_property_loss_values` takes too; `list_blocks` and `search_blocks` cap at 100 (`MAX_SEARCH_RESULTS` for the latter); `list_projected_agenda` at 500. On the frontend, the `SafeLimit` branded type (`src/lib/safe-limit.ts`) makes the pagination-aware helpers in `src/lib/ipc-helpers.ts` reject a plain `number` at compile time: literals go through `safeLimit()` / the per-IPC cap helpers, which throw at the call site on a bad value, and dynamically-derived limits go through `clampLimit()` — the one deliberate clamping path, for restored/computed values that should degrade rather than throw mid-render. That compile-time guarantee stops at those helpers — the generated `src/lib/bindings.ts` types every paginated `limit` as plain `number | null`, so a direct `commands.*` call is not caught by the type system and relies solely on the backend's runtime `AppError::Validation` rejection; `src/__tests__/limit-literal-guard.test.ts` is what covers those call sites.

## N+1 IPC mitigation

Two batched IPCs the system relies on heavily:

- **`batch_resolve(ids: Vec<BlockId>, scope: SpaceScope)`** — resolves N ULIDs to titles in one call. Used everywhere chips render (page links, tag refs, block refs), instead of a per-chip `get_block` fan-out.
- **`get_batch_properties(block_ids: Vec<BlockId>)`** — fetches properties for N blocks at once. Used by `BatchPropertiesProvider` to populate property chips across an agenda or backlink list.

Both are the pattern: every read surface that would have called `get_X` per row hoists the call to the parent, batches, and passes a map down via React context. Each refuses more than `MAX_BATCH_BLOCK_IDS` ids per call (mirrored in `src/lib/ipc-helpers.ts`), so a caller that can hold more sends them in chunks, as `fetchAndCacheLinks` does.
