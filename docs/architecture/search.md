<!-- markdownlint-disable MD060 -->
# Search architecture

The architectural contract behind the search panel. Workflow + UI conventions live in [`docs/SEARCH.md`](../SEARCH.md) (user-facing) and [`docs/UX.md`](../UX.md) (panel placement); this file documents the **shape of the pipeline**.

The search stack has three layers — FTS5 trigram index in SQLite, a typed Tauri IPC surface (`SearchFilter` request, `SearchBlockRow` response), and a grouped-by-page React renderer reusing the existing `CollapsibleGroupList` primitive.

## FTS5 trigram pipeline

The index is a single virtual table, `fts_blocks`, last made again in migration `0143_fts_ignore_accents.sql`:

```sql
CREATE VIRTUAL TABLE fts_blocks USING fts5(
  block_id UNINDEXED,
  stripped,
  tokenize = 'trigram case_sensitive 0 remove_diacritics 1'
);
```

The `stripped` column carries the text the editor shows for the block, not its raw markdown, so a search matches what the user sees (`strip_for_fts_with_maps` in `src-tauri/agaric-store/src/fts/strip.rs`). Markup delimiters are removed; backslash escapes outside code are decoded, so `arr\[0\]` indexes as `arr[0]`; code keeps its text as written; a `#[ULID]` becomes its tag's name, a `[[ULID]]` its label or else its page's title, and a `((ULID))` its target's whole first line, the text the block-ref chip shows before it truncates (a soft-deleted target keeps it; a purged one indexes as nothing once the referrer is re-indexed). The case-sensitive and whole-word toggles re-check matches against the raw content, so with either on, a match on decoded or resolved text is dropped. An edit to a page, a tag or a block-ref target re-strips the blocks that reference it (`reindex_fts_references`). The strip is a versioned derivation (`Derivation::FtsStrip` in `agaric-store/src/derivations.rs`): a full rebuild records its version, and boot rebuilds the index when the recorded version is not the code's, so a change to the strip rules bumps the version and every vault re-strips once on its next boot. Only block content is indexed: attachment bytes never reach `fts_blocks`, so the text inside an attached file is not searchable. That limit is deliberate for now (#5364). The `case_sensitive 0` flag is required for the trigram tokenizer to fold case; without it FTS5 falls back to exact-case matching on the trigram alphabet.

`remove_diacritics 1` makes the index read an accented ASCII letter as the letter (`é` as `e`); `ø`, `ß`, `ά` and `й` stay as they are. Rust follows the same rule through `without_accent` (`agaric-core/src/text_utils.rs`), and `accent_folding_matches_the_index_tokenizer` compares the two over the whole BMP. `parse_query` takes the accents off each term after it has looked for operators, so the Danish `ånd` is a word and not `AND`. A migration that remakes the table leaves it empty and deletes the `derivation.fts_strip` record, so the next boot rebuilds it; a rebuild cut short leaves the record unfinished and runs again at the boot after.

Trigrams give substring matching for free — a query of `alp` matches `alpha`, `alphabet`, `cephalopod` — but they pay for it in index size (every overlapping three-character window of every block) and in worst-case match selectivity (short queries have many candidate trigrams). The pagination cap (`MAX_SEARCH_RESULTS` in `src-tauri/agaric-store/src/fts/search/constants.rs`) keeps that cost bounded.

### Terms under the trigram floor

A term shorter than `TRIGRAM_MIN_LEN` *Unicode scalars* (`chars().count()`, so a 2-character CJK word is measured as 2, not by byte length) emits no trigram and cannot be in the MATCH expression. `parse_query` (`src-tauri/agaric-store/src/fts/search/sanitizer.rs`) returns those terms beside the expression, and `build_fts_fetch` (`fetch.rs`) answers them with a substring test on the block's indexed text, the `stripped` column:

- **The predicate** (`shown_text_contains`, in `filter_builder.rs`) is `EXISTS (SELECT 1 FROM fts_blocks_content s WHERE s.c0 = b.id AND …)`, a `LIKE` on `s.c1` per term. It reads FTS5's content table by `block_id` through `idx_fts_blocks_content_block`, so one block is tested at a time. A `LIKE` on `fts_blocks` itself scans the whole index before the first row and leaves the result to be sorted.
- **Beside a MATCH**, that predicate narrows the MATCH's rows. Order, cursor and snippet projection are the MATCH's.
- **Alone**, the query has no MATCH. The same builder emits a walk of `blocks` instead, with the same structural filters, `ORDER BY b.id DESC`, a keyset on `b.id`, a constant `search_rank` and a `NULL` snippet. The placeholder layout and row shape are the MATCH query's, so the cursor path, the toggle post-filter and the palette's partitioned scan page it unchanged. The scan is pinned to the primary key (`INDEXED BY sqlite_autoindex_blocks_1`): it stops at the page limit, so a term most blocks hold reads one page and no term reads more than one pass over the table. Left to the planner it took the space index and sorted every match.
- `LIKE` folds ASCII case only, where the trigram index folds every script, so a term with other spellings (an accented letter, a non-ASCII letter's other case) also gets a `GLOB` with a class per letter (`glob_spellings`). `GLOB` is many times slower, so it runs only on a text that is not all ASCII. In a vault where most blocks hold an accent, a two-letter term few blocks hold can pass the 200 ms target at 100K blocks; the probes below run on ASCII text and do not show it.
- With every toggle off, `highlight_short_term_rows` (`toggle_filter.rs`) gives the rows of a query that has a short term a snippet and `match_offsets` for all its terms. The terms are matched in the text the editor shows (`shown_text` in `strip.rs`, the strip the index runs), and the snippet is that text, so a match in a tag's or a linked page's name marks its letters. `match_offsets` map each match back to the raw content: a copied byte maps to itself, so a term split by markup marks `foo**bar`, and a match in a resolved name, which has no raw counterpart, marks the whole token.
- A short term in a query with an `OR` anywhere, or after `NOT`, stays out of the query (`short_term_stands_alone`): FTS5 binds the implicit AND tighter than OR, so in `cats OR dogs ab` a required `ab` would drop the `cats` rows, and requiring the operand of a `NOT` would invert it. The query is the free text alone: an `OR` between filters goes to `filter_expr`, so it does not count. A bare `or` outside an operator position stays dropped; a quoted `"or"` is a short term.

The backlink `Contains` filter (`resolve_contains`, `backlink/filters.rs`) and the query engine's text filter (`parse_fulltext`, `query/engine.rs`), which a query block's free text reaches, take the same split from `parse_query` and the same predicate. Beside a MATCH it narrows the MATCH's rows. Alone, the backlink filter walks `blocks` by id, pinned to the primary key, and stops at its row cap; the query engine runs on its structural path with the predicate AND-ed after the filter, so it has no rank, and a `Relevance` sort key, on which every row would tie, is dropped. A query left with nothing to search for (only operators, or only short terms beside an `OR`) is still refused there. Replace across pages sends its text to search as quoted phrases, so a phrase under three characters reaches the search path as a short term.

The cost is measured by the `search_blocks (2-char term, …)` probes in `src-tauri/benches/interactive_slo.rs`.

FTS5 addresses rows by rowid only, and `block_id` is `UNINDEXED`, so a writer replacing or removing a block's row looks its rowid up in FTS5's shadow table `fts_blocks_content` (`id` is the rowid, `c0` the `block_id`) through `idx_fts_blocks_content_block` (migration 0131) instead of scanning the index. A migration that drops and recreates `fts_blocks` drops that index with it and must recreate it.

The synchronous primary-state writer does **not** maintain `fts_blocks`. The materializer rebuilds the FTS row asynchronously on every block insert / update / soft-delete, through its background queue (`UpdateFtsBlock` / `RemoveFtsBlock`); a failed `UpdateFtsBlock` persists to `materializer_retry_queue`. The search query therefore lags the write by one materializer flush, never zero — the same lag every materialized view in the app pays.

### Snippets

Every row a pattern found carries a `snippet`: the text the editor shows for the block, names in place of ids, with each match between the Private-Use-Area sentinels U+E000 / U+E001 (`SNIPPET_HL_OPEN` / `SNIPPET_HL_CLOSE`). They cannot occur in user content, so a literal `<mark>` typed into a block is never mistaken for a highlight boundary. The MCP `search` tool converts them to `<mark>` / `</mark>` for its agent-facing output.

A block of up to `SNIPPET_WHOLE_CHARS` letters is sent whole, and the row cuts what does not fit; a longer one is cut around its match, with `…` at each cut end. Two places make it:

- **The FTS query** (`snippet_select_expr`): `highlight()` for a short text, `snippet()` for a long one, both over the `stripped` column. The window of `snippet()` is measured in **trigrams**, so about as many letters, and 64 is the most it takes.
- **`mark_snippets`** (`toggle_filter.rs`), for short terms and the toggles, whose matches FTS5 cannot mark.

For page-title-only hits (block with no content body), `snippet()` may return `NULL` on the SQL side; the frontend treats `snippet: None` as "render the page title verbatim, no highlight" and the row still navigates correctly on click.

## IPC shapes

The Tauri command `search_blocks` takes a typed request struct and returns a typed response page. Both shapes are defined in `src-tauri/agaric-store/src/search_types.rs` (and re-exported from `src-tauri/src/commands/queries.rs`, which owns `search_blocks_inner`); they round-trip through `tauri-specta` into `src/lib/bindings.ts`:

```rust
// Request — appended to, never re-shaped. Every field but `scope` carries
// #[serde(default)] so the tauri-specta-regenerated frontend wrappers stay
// compatible when a follow-up field lands ahead of its consumer. Only the
// base fields are shown; later filter dimensions append more.
pub struct SearchFilter {
    pub parent_id: Option<String>,
    pub tag_ids: Vec<String>,
    // Required: an explicit non-empty list of spaces
    // ({"kind":"spaces","space_ids":[…]}) or every space ({"kind":"all_spaces"}).
    // An omitted scope or an empty list fails to deserialize.
    pub scope: SearchScope,
    // Follow-up plans append fields here, each with #[serde(default)].
}

// Response — one row per matching block, paginated via PageResponse<T>.
// Standalone struct (NOT a sub-type of ActiveBlockRow); it mirrors the
// ActiveBlockRow columns by value so the wire format is a strict superset.
pub struct SearchBlockRow {
    pub id: ActiveBlockId,
    pub block_type: String,
    pub content: Option<String>,
    pub parent_id: Option<String>,
    pub position: Option<i64>,
    pub deleted_at: Option<i64>,
    pub todo_state: Option<String>,
    pub priority: Option<String>,
    pub due_date: Option<String>,
    pub scheduled_date: Option<String>,
    pub page_id: Option<String>,
    // Snippet field:
    pub snippet: Option<String>,  // U+E000 / U+E001 sentinel boundaries, never HTML-parsed
    // UTF-16 match offsets into `content` from the toggle/regex pass or the
    // short-term highlight; empty otherwise.
    pub match_offsets: Vec<MatchOffset>,
    // Follow-ups append optional fields here with #[serde(default)].
}
```

`tag_ids` matches the tags a block carries, attached (`block_tags`) or written inline as `#[ULID]` (`block_tag_refs`), each id standing for its tag and the tags named under it (`projects` for `projects/web`; `FilterPrimitive::Tag`, `TAG_AND_NESTED_IDS_SQL`). `tag_any_of` adds groups of ids a block passes by matching one of: the app sends one for a `tag:` name no tag holds, with the ids of the tags nested under it. `SearchFilter::tags_match_inline_and_inherited` widens every tag of both to inherited tags too (`add_any_tag_via_projection`). The MCP `search` tool always sets it; the app sets it for a query with an `under:#tag` chip, which the Tags view's "Search everything under #tag" link opens. It is one flag for the whole filter, so the parser turns a `tag:#` chip beside an `under:` one invalid rather than let it widen silently. `excluded_tag_ids` (`not-tag:`) drops the blocks a `tag_ids` entry would keep: one `NOT` over `FilterPrimitive::Tag` leaves, compiled by `SearchProjection::compile_expr` in `add_metadata`, so every surface (FTS, regex, filter-only, partitioned) applies it. The flag never widens it: matching inherited tags too would turn `under:#a not-tag:#b` into "under a, not under b", a different filter from the one beside `tag:`, so `not-tag:` never reads inheritance and is valid beside `under:`. In a query whose `OR` joins filters it is a `Not` node of `filter_expr`.

Two invariants ride on this contract:

1. **`SearchFilter` is the canonical extension struct.** New filter dimensions land as additional fields on this struct — never as new positional arguments on the Tauri command. The struct keeps the command signature fixed (`pool`, `query`, `cursor`, `limit`, `filter`) under `tauri-specta`'s argument ceiling, however many filter dimensions exist. `QueryByPropertyRequest` in `src-tauri/src/commands/mod.rs` is the same pattern applied to `query_by_property`.
2. **`SearchBlockRow.snippet` carries sentinel boundaries, not HTML.** The frontend never feeds this string to `dangerouslySetInnerHTML`. Instead `parseSnippet` in `src/components/search/SnippetHighlight.tsx` (rendered by `SearchResultBlockRow.tsx`) splits the string on the sentinel pairs and emits alternating React text nodes and `<mark>` elements. React escapes any stray `<`, `&`, `script`, etc. as text content, so the snippet path has no XSS surface.

Errors propagate through the existing `AppError` shape — `{ kind, message, code? }` per `src-tauri/agaric-core/src/error.rs`, where `kind` is the typed `AppErrorKind` string-literal union in `bindings.ts`. Typed validation errors (e.g., invalid glob patterns) are built with `AppError::validation_coded(ValidationCode::InvalidGlob, reason)`: the sub-kind travels in a structured `code` field (`ValidationCode` union), and `message` carries the bare human reason — the frontend discriminates with `validationCode(err) === ValidationCode.InvalidGlob`, **not** by parsing a message prefix. Uncoded validation errors keep the two-field `{ kind, message }` envelope (the `code` field is omitted, never `null`). The shape is not a `kind`-tagged union of payloads because the manual `Serialize` impl predates that pattern; do not retrofit it without a coordinated migration.

## Grouped-render layer

The result list reuses `src/components/common/CollapsibleGroupList.tsx` — the same primitive backing the backlinks panel's groups. **Do not fork a search-only grouped list.** The component takes:

- `expandedGroups: Record<string, boolean>` (owned by `useSearchResults`) driving `aria-expanded` chevrons,
- a `renderHeaderExtra` slot for the breadcrumb + match-count beside the page title,
- a `renderBlock` slot the search panel parametrises with `<SearchResultBlockRow row={…} />`.

The orchestration above `CollapsibleGroupList` is two orchestration components:

- `src/components/search/SearchResultGroups.tsx` — wraps `CollapsibleGroupList` with the search a11y model (the `role="region"` container, per-group `aria-activedescendant` resolution from the parent's flat `focusedIndex`, and the page-name-only "1 match (in name)" counter rule). It also exports the pure `groupResultsByPage(rows, pageTitles)` helper that buckets the flat `SearchBlockRow[]` into `SearchResultGroup[]`, preserving relevance order at both group and row level. It supplies `CollapsibleGroupList`'s `renderGroupList` slot with the virtualizer below rather than letting the primitive mount every row eagerly.
- `src/components/search/VirtualizedResultListbox.tsx` — one expanded page-group's `role="listbox"`, windowed with `@tanstack/react-virtual`, keeping the per-group listbox, roles, `data-testid`s, and the roving `aria-activedescendant` contract. The load-bearing a11y detail: `scrollToIndex` mounts the focused row before `aria-activedescendant` points at it, so the active descendant id always resolves to a live DOM node even though only the visible window plus overscan is mounted; `measureElement` corrects the height estimate after first paint.

The search panel groups its flat `SearchBlockRow[]` by `page_id` before handing it to `CollapsibleGroupList`. Pages whose only match is on the page title itself (no content hits) render as a single header row with no children — the `renderBlock` slot is called zero times for that group. The match-count summary above the first group (`N matches in M pages`, via `ResultCountSummary`) is i18n-driven; see the `search.matchCount` and `search.pageCount` plural keys in `src/lib/i18n/search.ts`.

The page-header click navigates to the page; a block-row click navigates to the block. Expand-state is preserved across re-renders within the same query and reset on query change — the query string is the dependency that drives the reset.

## Accessibility role model

The search result tree uses a per-group listbox arrangement, not a single tree, to keep compatibility with the existing roving-tabindex keyboard model (`useListKeyboardNavigation`):

- The outermost container around all groups carries `role="region"` with `aria-label={t('search.resultsRegionLabel')}` — so screen readers announce entering the search-results area.
- Each `<SearchResultGroup>` is its own `role="listbox"`, named by its page's title. Its block rows are `role="option"`. The group's chevron button carries `aria-expanded` reflecting the expand state.

`role="tree"` was considered and rejected. It demands per-row `aria-level`, `aria-posinset`, and `aria-setsize` accounting on every node, plus a typeahead-search behaviour that conflicts with the search input itself. The per-group listbox arrangement preserves the existing `aria-activedescendant`-based keyboard model without a parallel ARIA layer.

Cross-group keyboard traversal (arrow keys flowing from the last row of group N to the first row of group N+1) comes from `useSearchResults` flattening the expanded groups' rows (`visibleRows`) into one list for `useListKeyboardNavigation`. The flattening recomputes on every expand/collapse so a collapsed group's rows are not reachable by arrow-key.

## Inline filter syntax

The query string is the canonical model of search state. Chips and IPC fields are projections of a parsed AST. The pipeline is:

```text
input string ──tokenize──▶ raw tokens ──classify──▶ SearchQueryAST {filters, freeText, expr?}
                                                          │
                                                          ├──▶ chip projection (FilterChipRow)
                                                          ├──▶ autocomplete (caret offset)
                                                          ├──▶ astToFilterProjection ──▶ SearchFilter IPC
                                                          ├──▶ compileFilterTree ──▶ SearchFilter.filter_expr (expr only)
                                                          └──▶ compileQueryText ──▶ FilterExpr (a query block's text)
```

Pure modules under `src/lib/search-query/`:

- `tokenize.ts` — lexes whitespace-delimited words and `"…"` quoted phrases, attaching `[startCol, endCol)` spans. Mirrors the FTS5 sanitiser's quoting rules so the parser doesn't pre-process operator syntax.
- `registry.ts` — token-prefix recogniser table. Each recogniser owns one prefix (`tag:`, `path:`, `not-path:`) and returns either a concrete `FilterToken` or an `invalid` token with a typed error string. The longest prefix wins; new prefixes register here (`registerTokenPrefix`) without touching the core parser.
- `classify.ts` — walks the raw token stream, asks the registry, and stitches the surviving free-text spans into `freeText`.
- `classify-word.ts` — what both readings share: a word's filter, the free-text rebuild and the two flagging rules.
- `compile-filter.ts` — parsed filters to a `FilterExpr`, for a query block's text and the search box's `filter_expr`. It imports nothing from the editor: the search box imports it, and the editor's modules would otherwise follow into the entry chunk.
- `or-query.ts` — the grammar of a query holding the word `OR`, which `parse` hands it instead: `OR` between filters, parentheses, the implicit AND binding tighter. It adds `expr`, a tree of AND/OR nodes over indices into `filters`, when an OR between filters remains; `filters` stays the flat chip list. A group whose flaw depends on its context (a word, a one-sided `OR`) is one invalid token spanning the group, so serialising a flattened tree cannot change how it reads. The search box sends a query with `expr` as one `SearchFilter.filter_expr`, spliced by `add_metadata` as one parenthesised `SearchProjection::compile_expr` clause; every other query sends the flat fields.

The round-trip invariant — `parse(serialize(parse(s))) === parse(s)` for any `s` — is enforced by `fast-check` property tests in `__tests__/serialize.test.ts`. Direct equality `serialize(parse(s)) === s` only holds for canonical inputs (the `#tag` bare alias normalises to `tag:#tag` on the way out, by design).

Validation errors come in two flavours:

- **Frontend-cheap**: glob shape checks (unbalanced brackets, nested braces, escape sequences) live in `glob-validate.ts` (`validateGlob`), which `register.ts`'s `path:` / `not-path:` parsers call; failures surface as `invalid` chips with `InvalidGlob:`-prefixed error strings. The chip renders red with the typed message as the tooltip.
- **Backend authoritative**: `src-tauri/agaric-store/src/fts/glob_filter.rs` re-validates and brace-expands. Failures return `AppError::validation_coded(ValidationCode::InvalidGlob, …)`; the frontend keys on the structured `code` (`ValidationCode.InvalidGlob`) regardless of which side caught the error. The `InvalidGlob:` label in the client-side chip copy (`glob-validate.ts`) is display text built via `prefixed()`, not a wire prefix.

### AST → SQL projection

Page-name globs resolve against `pages_cache.title` (a much smaller scan target than `blocks WHERE block_type='page'`) with SQLite's native `GLOB`. The dynamic SQL emits one `b.page_id IN (SELECT page_id FROM pages_cache WHERE LOWER(title) GLOB ?)` clause per pattern, OR-joined for include; for exclude, `(b.page_id IS NULL OR b.page_id NOT IN (…))`, AND-joined. `LOWER(title)` folds ASCII case; the pattern is brace-expanded, substring-wrapped and lowercased in Rust before binding. The search clause scans `pages_cache` (no index serves `GLOB`), which is fine at that table's size.

Brace expansion is hand-rolled (no `glob` crate dependency) and capped at `EXPANSION_CAP` patterns per token. Comma-separated values are split at top level (commas inside `{...}` belong to brace alternatives, not the separator).

## Toggle row pipeline

The three search toggles (`case_sensitive`, `whole_word`, `is_regex`) all land as `#[serde(default)] bool` fields on `SearchFilter`. They drive one module — `src-tauri/agaric-store/src/fts/toggle_filter.rs` — that sits between `search_blocks_inner` and the candidate-set sources. A blank free-text query that carries at least one structural filter is handled first (see *Filter-only search* below); otherwise the dispatch is binary:

- **`is_regex == false`** → `search_fts` (the FTS5 path) is called first; if `case_sensitive` or `whole_word` is on, the result rows are passed through `apply_post_filter` with a literal-escaped regex, both without accents (`Shown::without_accents` maps each match back to the raw letters): the toggles narrow by case and word edge alone. The filter narrows matches and attaches `match_offsets`; rows without a match are dropped. `mark_toggle_rows` then maps each match of the kept rows to the shown text for the snippet: a match in an id marks the name shown for it, and one only in markup marks nothing.
- **`is_regex == true`** → `search_fts` is **bypassed entirely** (FTS5 MATCH cannot accept a regex). A separate recency-ordered scan over `blocks` (filtered by tags / space / path globs and any structural metadata predicates) returns up to `REGEX_PRE_FILTER_CAP` candidates; each is matched against the user's regex.

### Filter-only search

A search whose free-text is blank/whitespace but which carries at least one structural filter (`tag:`, `path:`, `state:`, `prop:`, a parent, a block-type, …) is a **filter-only** query. FTS5 MATCH cannot express "match everything", so `search_with_toggles` / `search_with_toggles_partitioned` short-circuit BEFORE the FTS/regex dispatch and run `filter_only_scan` — a plain `b.id DESC` (recency-ordered) scan over `blocks` applying exactly the same structural filters the other paths apply, with no pattern match. It is **mode-independent**: with no pattern there is nothing for FTS or a regex to match, so the `is_regex` / `case_sensitive` / `whole_word` toggles don't change the result.

- The cursor path (`fts_fetch_filter_only_page`) paginates on a strictly-less `b.id < ?cursor` predicate (id-only `Cursor::for_id`), derives `has_more` from a `limit + 1` probe, and keys `next_cursor` on the last *returned* (post-truncate) row.
- The partitioned path (`fts_fetch_filter_only_partitioned`) runs the pages partition (`block_type = 'page'`) and the unrestricted blocks partition, each with its own `limit + 1` probe; the palette doesn't paginate, so no cursor is emitted.
- The space `scope` does NOT count as a user filter — a blank query with only a scope still returns empty, never the whole space; `SearchScope::AllSpaces` simply applies no space filter.

### Caps

The regex pipeline is bounded by pattern length, the `RegexBuilder` size /
DFA-size limits, the per-row offset count, and the regex-mode pre-filter scan
limit: the documented `pub const`s at the top of
`src-tauri/agaric-store/src/fts/toggle_filter.rs` (`MAX_PATTERN_LEN`,
`REGEX_SIZE_LIMIT_BYTES`, `REGEX_DFA_SIZE_LIMIT_BYTES`, `MAX_OFFSETS_PER_BLOCK`,
`REGEX_PRE_FILTER_CAP`).

### UTF-16 offset emission

`regex::Match::{start,end}` returns byte offsets into a UTF-8 buffer. JavaScript strings are UTF-16 code units (`.length`, `.charCodeAt`, `.substring` all use UTF-16 indices). The conversion happens in Rust before serialising, via `byte_to_utf16_offsets` (one walk of the string, builds a `byte → utf16` table on the fly). Frontend renderers MUST treat `MatchOffset.start` / `end` as JS string indices — no further conversion.

ASCII passthrough is free (`len_utf16 == 1`, `byte == utf16_index`). CJK (3 bytes UTF-8, 1 UTF-16 unit per char) and emoji (4 bytes UTF-8, 2 UTF-16 units = surrogate pair) diverge; the test suite exercises both.

### Regex composition

`compose_literal_pattern` (non-regex path) escapes user input via `regex::escape` so a user typing `a.b*c` searches for the literal `a.b*c`, not the regex `a<any>b<repeat>c`. The regex-mode path takes the user's input verbatim. Whole word wraps the pattern in `\b{start-half}` / `\b{end-half}`: no Unicode word character on either side, the rule find in page applies (`matcher.ts` `isWholeWord`).

### Regex-mode SQL path

The recency-ordered scan reuses the same parent / tag / space / path-glob filters (and the structural metadata predicates) as `search_fts`. Ordering is `b.id DESC` — ULID prefixes are time-sortable, and `blocks` doesn't carry a `created_at` column. The cursor field on the response is always `None` because there's no rank to encode; "Load more" is disabled in regex mode (the candidate set is already capped at `REGEX_PRE_FILTER_CAP`).

### Regex matches raw content, FTS matches the stripped index

Regex mode and FTS mode see **different text for the same block**. FTS5 matches the `fts_blocks.stripped` column — markup-stripped, reference-resolved, NFC-normalised (written by `strip_for_fts_with_maps`). Regex mode runs the user's pattern against the **raw `blocks.content`** column instead. The authoritative contract is the comment block at the top of `regex_mode_query` in `src-tauri/agaric-store/src/fts/toggle_filter.rs`. Four concrete consequences:

1. **Reference tokens are visible to regex, invisible to FTS.** A `#[ULID]` tag/page reference stays verbatim in `blocks.content` but is resolved to its target name in the stripped index. A regex on a tag or page *name* therefore MISSES a block that only references that name via `#[ULID]` — FTS would match it. (Use the `tag:` structural filter instead of a regex when you want reference-aware tag matching.)
2. **Raw markdown/markup is matchable by regex only.** Link wrappers, formatting markers, and other syntax the strip pass removes are still present in `blocks.content`, so only a regex can match them.
3. **NFC vs NFD.** `blocks.content` is stored as the user typed it (may be NFD, e.g. a macOS paste); the stripped index is NFC. The regex *pattern* is NFC-normalised before compilation (cheap, safe), but the stored content on this path is **not** re-normalised — a regex against NFD-stored content can still diverge from the FTS index.
4. **Accents.** The index ignores them, a regex does not.

Changing the scanned column (stripped vs raw) is a deliberate out-of-scope behaviour change; the code comment is the documented contract.

### Frontend rendering

`SearchResultBlockRow` and the palette's `SearchModeGroups` draw `row.snippet` through `SnippetHighlight`, never `dangerouslySetInnerHTML`. A palette row is one line and a Search row two, so `maxLead` cuts a long text before the first match to its last words, which keeps the match in sight; a result list wide enough for the whole text shows it (`wholeWhenWide`), except beside a priority or a date, which take part of the row. `match_offsets` index the raw `content`, ids and markup included: they are for the MCP `search` tool, whose callers edit that text.

### History store

Per-space MRU list at `agaric:search-history` (Zustand persist). Dedupes on insert; capped at `MAX_HISTORY`. Submission triggers `push`; the dropdown surfaces entries when the input is focused AND empty. The cycling hook (`useSearchHistoryCycling`) owns the `↑`/`↓` browse-mode state machine. When `↑` / `↓` is ambiguous, autocomplete-open wins, then history recall, then result-list navigation; document any new precedence-claiming surface here.

## Property / metadata filters

The `state:`, `priority:`, `due:`, `scheduled:`, `edited:`, `prop:` token family maps to `SearchFilter`'s `state_filter`, `priority_filter`, `due_filter`, `scheduled_filter`, `last_edited`, `property_filters`, `excluded_property_filters`, and the `not-state:` / `not-priority:` inversion to `excluded_state_filter`, `excluded_priority_filter`. All carry `#[serde(default)]`. They compile to `EXISTS` sub-selects against `block_properties` and to direct comparisons on `blocks.todo_state` / `blocks.priority` / `blocks.due_date` / `blocks.scheduled_date`.

### Date filter resolution

`due:today` / `due:this-week` etc. are resolved against `chrono::Local::now().date_naive()` inside `fts::metadata_filter::prepare_metadata`. The SQL only ever sees concrete date bounds. `this-week` / `next-week` start on Monday, or on Sunday when `SearchFilter.week_starts_on_sunday` is set: the app sends its week-start setting (`getWeekStartDay`) on every search, and the frontend's own resolution for an `OR` query's tree and for query blocks (`resolve-date.ts`) reads the same setting. MCP `search` cannot read it and always uses Monday. Test-injected `today` is threaded through `prepare_metadata_with_today` so date-clock churn doesn't flake snapshot tests.

Bucket vocabulary is locked at: `today`, `yesterday`, `overdue`, `this-week`, `this-month`, `next-week`, `older`, `none`. Unknown buckets or unparseable dates surface as `AppError::validation_coded(ValidationCode::InvalidDateFilter, …)`; the frontend keys on the structured `code` (`ValidationCode.InvalidDateFilter`).

### `state:none` / `priority:none` semantics

A literal `none` value (case-insensitive) in `state_filter` / `priority_filter` is split out in `prepare_metadata` and emitted as a `column IS NULL` branch in the SQL disjunction. **A custom state literally named `"none"` would match the `IS NULL` shadow** — documented limitation; a real custom state must be named differently to avoid that overlap.

### Property column mapping

`prop:KEY=VALUE` matches by type, chosen from the value as typed (`fts::filter_builder::infer_property_value`): a finite number compares `value_num`, an ISO `YYYY-MM-DD` date `value_date` or `value_text` (a key with no definition holds a day as text), anything else `value_text`, ASCII case folded unless the key is a select; a list property matches when any of its items equals the value. A `[[Page]]`, a comparison, a range, `today` and a quoted value have no `SearchFilter` field: the frontend sends them typed, as leaves of `filter_expr`. In `prop:KEY=VALUE` itself `value_ref` is never compared, so a ULID-shaped value is text; `true` and `false` also match `value_bool`. The filter compiles through `SearchProjection::compile_has_property`, which delegates to the Pages view's SQL. `not-prop:KEY=VALUE` is that clause's `NOT EXISTS`, so a block without the key matches it; an empty value tests whether the key exists. A `prop:` on a `datetime` property matches the local day (#6758).

Property keys are case-sensitive (`block_properties` PK is `(block_id, key)` with no `COLLATE NOCASE`).

### Excluded states / priorities

`not-state:VALUE` / `not-priority:VALUE` chips project to `excluded_state_filter` / `excluded_priority_filter`. The SQL composer emits `(column IS NULL OR column NOT IN (…))` — **NULL-inclusive inversion by design**: a "blocks not in DONE" query returns blocks with no state set at all, not excludes them. The `not-state:none` sentinel flips to `column IS NOT NULL`.

## Related files

- `src/components/SearchPanel.tsx` — orchestrator: input, debounce, IPC call, group + render.
- `src/components/SearchPanel/useSearchResults.ts` — extracted results pipeline: AST→IPC projection, TanStack `useInfiniteQuery` (with event-driven live-refresh via `useBlockPropertyEvents`), breadcrumbs, grouping, roving nav, navigation.
- `src/components/SearchPanel/useSearchHistoryControls.ts` — extracted per-space history surface: store wiring, recall cycling, handlers.
- `src/components/SearchPanel/searchFilterParams.ts` — pure AST→`searchBlocks` filter-param projection.
- `src/components/search/filter-forms/` — the forms of *Add filter* only Search has (state / priority / dates / prop + include-exclude); the rest are in `src/components/filters/forms/`.
- `src/components/search/SearchResultGroups.tsx` — group orchestration over `CollapsibleGroupList` + `groupResultsByPage`.
- `src/components/search/VirtualizedResultListbox.tsx` — per-group virtualized `role="listbox"`.
- `src/components/search/SearchResultBlockRow.tsx` + `SnippetHighlight.tsx` — snippet / offset → React-node renderer.
- `src/components/search/ResultCountSummary.tsx` — "N matches in M pages" header.
- `src/components/search/SearchToggleRow.tsx` — three toggle buttons.
- `src/components/search/SearchHistoryDropdown.tsx` — recent-queries listbox.
- `src/components/common/CollapsibleGroupList.tsx` — the grouped-list primitive (reused, never forked).
- `src/components/help/SearchHelpDialog.tsx` — in-app `?` help.
- `src/stores/search-history.ts` — Zustand-persisted per-space history.
- `src/hooks/useSearchHistoryCycling.ts` — `↑`/`↓` browse state machine.
- `src-tauri/agaric-store/src/search_types.rs` — `SearchFilter`, `SearchBlockRow`, `MatchOffset` type definitions (re-exported from `commands/queries.rs`).
- `src-tauri/src/commands/queries.rs` — `search_blocks_inner`.
- `src-tauri/agaric-store/src/fts/search/` — FTS5 query construction (`fetch.rs`) + `snippet()` projection (`constants.rs`).
- `src-tauri/agaric-store/src/fts/toggle_filter.rs` — `SearchToggles`, `search_with_toggles`, regex pipeline.
- `src-tauri/agaric-store/src/fts/glob_filter.rs` — page-name glob parser + brace-expansion.
- `src-tauri/migrations/0143_fts_ignore_accents.sql` — index definition + tokenizer config.
- `src/lib/search-query/` — inline filter syntax parser, AST, serialiser, autocomplete.
- `src/components/search/FilterChipRow.tsx` — AST → chip projection.
- `src/components/search/FilterHelperPopover.tsx` — Search's rows of the *Add filter* menu (`src/components/filters/AddFilterMenu.tsx`).
