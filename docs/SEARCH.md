<!-- markdownlint-disable MD060 -->
# Search

Agaric ships with three complementary search surfaces:

- **In-page find (`Ctrl+F`)** — browser-style find-in-page toolbar that highlights matches in the current page (this surface; see [In-page find](#in-page-find) below).
- **Find across pages (`Ctrl+Shift+F`)** — the full-text-search view that scans every block and page title in the current space. It does not look inside attachments: the text of an attached file (a Markdown note, a transcript, a PDF) is not indexed, so its words are not found. The block that holds the file is searched as usual.
- **Palette (`Cmd/Ctrl+K`)** — quick navigation across pages and recent blocks (see [Quick palette](#quick-palette) below).

For the across-pages surface: open the panel from the sidebar (or with `Ctrl+Shift+F`), type a query of three or more characters, and results stream in grouped by page. Matches inside snippets are highlighted; the page header doubles as a navigation target so you can jump straight to the parent. Structured filters can be typed directly into the input (`tag:#urgent path:Journal/*`) or added via the **Add filter** button above the chip row — see [Filter syntax](#filter-syntax) below.

For an in-app reference, click the `?` button in the search toolbar — it opens a help dialog covering the find-across-pages sections (Filter syntax, Toggles, Regex syntax, Boolean operators, and Tips). The Quick palette, In-page find, and Mobile sections below are documentation-only.

## Quick palette

`Cmd/Ctrl+K` opens a lightweight dialog (Sheet on mobile) for fast navigation. It complements the find-across-pages view: the palette is for jumping to a page or block you already have in mind; the view is for systematic searches. The palette intentionally has no filter chips and no `Aa` / `Ab|` / `.*` toggles — type, see results, jump.

Behaviour:

- **Empty input** surfaces your recent pages (the same list `SearchPanel` shows). Selecting one navigates to it.
- **Typed query** fires one `searchBlocksPartitioned` call per keystroke window. The backend runs two parallel scans server-side — a page-only partition (`page_limit + 1` probe, default 8) and an unrestricted partition (`block_limit + 1` probe, default 40) — and returns both in a single IPC round-trip with `pages.has_more` / `blocks.has_more` flags that signal per-partition exhaustion independently. The frontend merges by `page_id`, caps each group at 2 block matches, and caps the total to 8 page groups. Surplus matches inside a group surface as a "+N more in this page" pill; surplus pages do not render — the escalation footer is the user's path to more.
- **Ranking** uses the FTS5 candidate set, then post-FTS reorders by a 4-band rule (exact title → prefix title → contains-in-title → content-only) blended with a hand-rolled Jaro-Winkler similarity on the page title (`0.7 * band + 0.3 * JW`). The JW boost forgives typos like `alfa` → `Alpha` without filtering anything out — fuzzy is additive.
- **Click behaviour.** Plain click navigates the active tab; `Cmd/Ctrl+click` (or middle-click) opens the target in a new tab.
- **Keyboard.** `↑` / `↓` walk the flattened result list (page header → its block hits → next page header). `Enter` activates; `Cmd/Ctrl+Enter` activates in a new tab. `Esc` closes.
- **`[[page]]` autocomplete.** Typing `[[` followed by ≥ 1 character switches the palette into page-link mode: only the pages query fires, and `Enter` inserts `[[Page Title]]` into the **previously focused block** (the editor block that had focus when Cmd+K opened) and closes the palette. If there's no editor focus when the palette opens, the link-insertion path silently no-ops; you still get to navigate. If no page matches, the palette surfaces an inline "No page named …" hint.
- **Debounce** is ~80 ms (palette UX is type-ahead — VSCode's `Cmd+P`, Linear, Raycast all run sub-100 ms). The find-across-pages view's 300 ms debounce is deliberately different — it's a deliberate-refinement surface, not a type-ahead one.
- **Escalation footer.** "Search in all pages with toggles → Ctrl+Shift+F" — clicking opens the find-across-pages view with the current query pre-filled. Note that the binding is `Ctrl+Shift+F` (`Ctrl+F` is reclaimed for in-page find).

The palette does not surface tags, parentless blocks, or recent blocks (only recent **pages**). Future iterations may extend this beyond the locked-in v1 scope.

## In-page find

`Ctrl+F` (or `Cmd+F` on macOS) opens a thin toolbar. On desktop it sits in the header, so it covers nothing: in its row left of Today and Search, or, in the Journal, whose row is full, on a line of its own under them. On a phone it floats below the header. It highlights every match in the currently-rendered page (Journal, PageEditor, …) in real time as you type. The current match gets a stronger accent and the page auto-scrolls to keep it in view.

Where the view shows block trees, find searches the blocks' text in the page store (`src/lib/in-page-find/block-text.ts`), not the DOM (#6557): rows scrolled out of view, rows past the mount cap and children of a collapsed block all count, and the chrome around the blocks (buttons, the References sections) does not. Moving to a match mounts its row, expanding its collapsed ancestors, then scrolls to it. A view with no block tree (page mode, the journal month grid) is still searched as rendered DOM text.

### Bindings

| Key | Action |
|---|---|
| `Ctrl+F` | Open the in-page find toolbar. The current text selection (if any) seeds the query; otherwise the previous query is restored. |
| `Ctrl+Shift+F` | Open the find-across-pages view (formerly the only `Ctrl+F` target). |
| `F3` / `Shift+F3` | Next / previous match — works while the toolbar is open, even with focus outside the input. |
| `Enter` / `Shift+Enter` | Next / previous match — when the toolbar input is focused. |
| `Esc` or the toolbar `✕` button | Close the toolbar; focus returns to the element you were on before. |
| `Ctrl+H` | Open the toolbar with its replace row (see [Replace](#replace)). On macOS it is the Control key: `Cmd+H` hides the app. |

### Toggles

The toolbar shows the across-pages search view's own toggle row, so the two surfaces work alike:

- **`Aa` — Case-sensitive.** Disabled by default. ASCII letters fold via `String.prototype.toLocaleLowerCase` (Unicode-safe in modern engines).
- **`Ab|` — Whole word.** Restricts matches whose boundary letters are word chars (`[A-Za-z0-9_]`). Wraps around literal queries and post-filters regex matches.
- **`.*` — Regex.** Uses the JavaScript native `RegExp` engine. Compiles with the `gu` flags by default (`giu` when case-insensitive). Inline `(?s)` / `(?m)` flags are supported per pattern.

Matches do NOT span block boundaries — each block is searched on its own, so a query will not match from the end of one block into the next. Within a block, a match may cross formatting (`**bold**tail` matches `boldtail`). On the DOM path each text node is searched independently.

### Replace

The toolbar's replace toggle, or `Ctrl+H`, shows a second row: the replacement text, **Replace** (`Enter` in the field) and **Replace all** (`Ctrl+Alt+Enter`). Replace changes the current match and moves to the next one, past the text it put in, so a replacement that itself matches is not replaced again. Replace all changes every match in the page, rows that are not mounted included. Case, whole word and regex apply as they do to find; in regex mode the replacement takes `$1`, `$<name>`, `$&` and `$$` as `String.prototype.replace` does. In plain mode the replacement is inserted as typed: Markdown in it is text, not formatting.

Where find searches block text, a replace rewrites each changed block's stored Markdown (`src/lib/in-page-find/replace.ts`): the block is parsed, the match replaced in its text, and the block saved through the page store's `edit`, as typing saves it, after the focused block's pending typing is flushed. A match across formatting takes the formatting of its first character (`**ne**edle` becomes `**pin**`). Replace all is one undo step: its edits share one undo entry per page, so one `Ctrl+Z` takes back every block it changed (a run that writes more ops than one undo entry holds, `MAX_COALESCED_UNDO_REFS` in `src/stores/undo.ts`, takes one `Ctrl+Z` per chunk). A save that fails stops the run, leaving the blocks after it as they were, and the row says how many were replaced before it.

A match is replaced only when it lies wholly in the block's own text. One in a chip's label (a tag, a page link, a block reference), or one that runs into a chip, across a line break or from one paragraph of a block into the next, is found but left as it is, and the row says how many such matches there are. Links and tags are ids, so rewriting their label would rename nothing.

In page mode the page is one editor, which find walks as rendered text: a replace is one edit in that editor (`src/lib/in-page-find/replace-in-editor.ts`), saved as typing is and taken back by one undo in it; a match in a chip or in the page title is left as it is. A view with nothing to edit (*Edit as Markdown*, the journal's month grid) says replace is not available there.

### Regex caps (in-page)

Because JavaScript's `RegExp` is backtracking-based, an adversarial pattern could otherwise hang the page. The matcher (`src/lib/in-page-find/matcher.ts`) bounds the worst case with several caps; the exact values are `const`s there, so read them from the code rather than from a number here:

1. **Pattern length** — over-long patterns reject with an inline error.
2. **Text length** — over-long blocks (or text nodes, on the DOM path) are skipped in regex mode. The toolbar surfaces a "{n} long passages skipped" notice once per walk.
3. **Per-`exec` scan window** — each match attempt only looks at a bounded slice of a node, so no single `exec` can backtrack unboundedly (#2030).
4. **Aggregate time budget** — a walk that exceeds it stops early and reports `timedOut` rather than freezing the page.
5. **Cooperative chunking** — on the DOM path, the matcher walks the DOM in small batches via `requestIdleCallback`, yielding between chunks. Typing again before the walk completes aborts the in-flight pass.

For long pages, anchor your regex (`^foo`, `bar$`, or `\bword\b`) to keep matches fast.

### Browser compatibility for visual highlighting

The yellow highlight that paints over matches is rendered via the **CSS Custom Highlight Registry** (`CSS.highlights` + `Highlight` + `Range`). It's the modern, DOM-mutation-free way to paint over text. The matcher, counter, and `F3` / `Shift+F3` navigation work on every supported platform; only the visual highlight depends on the Custom Highlight API.

| Platform | WebView | Highlight visible? |
|---|---|---|
| Windows 10 1803+ | WebView2 (auto-updates) | yes |
| macOS 11 Big Sur | Safari 14–16.6 | **no** |
| macOS 12 Monterey | Safari 15 (or 17.4 on macOS 12.3+ via update) | maybe |
| macOS 13 Ventura+ | Safari 17.4+ | yes |
| Ubuntu 22.04 / Debian 12 | webkit2gtk 2.40 | **no** |
| Ubuntu 24.04 / Fedora 39+ | webkit2gtk 2.46+ | yes |
| Android | Chrome WebView 105+ | yes |

Users on the **no**-highlight rows still get a fully functional in-page find: the counter updates, `F3` cycles matches, the editor scrolls to each match. The yellow background just doesn't paint. Updating the OS or distribution to a recent version (or installing a current Safari) restores the highlight.

### Regex differences between surfaces

The in-page find toolbar and the find-across-pages view use different regex engines, with different feature sets. **This is a known limitation.** Patterns may behave differently in the two surfaces:

- **In-page find** uses JavaScript's native `RegExp`:
  - Supports lookaround (`(?=…)`, `(?<=…)`, `(?!…)`, `(?<!…)`).
  - Supports backreferences (`\1`, `\k<name>`).
  - `\b` / `\d` / `\w` are Unicode-aware by default (we set the `u` flag).
  - Backtracking-based — the caps above bound worst-case time.
- **Find across pages** uses the Rust `regex` crate (regex mode):
  - Linear-time guaranteed (no catastrophic backtracking).
  - **No lookaround**, **no backreferences**.
  - `\b` is ASCII-only by default; use `(?u:\b)` for Unicode word boundaries.

Pattern portability between the two surfaces is roughly the intersection of these feature sets. If you're going to share a pattern across surfaces, stick to the Rust subset.

## Filter syntax

The find-across-pages view supports a small filter vocabulary that mixes freely with free-text and the FTS5 boolean operators. The query string is the canonical model — every chip the UI renders is a projection of the parsed AST, and copy-pasting a query reproduces every filter exactly.

A query block takes the same syntax as its text (`{{query tag:#work state:TODO}}`, [Tags & links](features/tags-and-links.md#inline-query-blocks)) and returns the blocks the search box returns for it; a relative date (`due:this-week`) is read on the day the query runs. The case, whole-word and regex toggles belong to the search box alone.

**Filter-only queries.** A query made up of only filter tokens — no free-text and no regex pattern — still searches: it returns every block matching the filters, most-recent first. For example, `tag:#urgent state:TODO` on its own lists the open `#urgent` blocks. This behaves the same in regex mode: with no pattern there is nothing for the regex to match, so only the filters apply.

### Token vocabulary

| Token | Meaning | Notes |
|---|---|---|
| `tag:#name` | Block carries the tag `name`, or a tag nested under it (`name/sub`, `name/sub/deeper`), attached. | Repeats AND-combine. `name` need not be a tag itself when tags are nested under it. There is no spelling for the one tag without its nested tags. |
| `#name` | Bare alias for `tag:#name`. | Equivalent shape. |
| `under:#name` | Block carries the tag, or a tag nested under it, attached, written inline as `#name`, or inherited from its page or a parent block. | What a tag's "Search everything under #tag" link opens (#5679). Repeats AND-combine. Cannot sit beside `tag:#` or a bare `#name`: the whole query's tags widen at once, so those chips turn invalid. |
| `not-tag:#name` | Block carries neither the tag `name` nor a tag nested under it, attached. | The negation of `tag:#name`: the blocks it would keep are dropped. Repeats drop a block carrying any of them. Inline and inherited tags do not count, even beside `under:`. A name that is no tag and has none nested under it drops nothing. |
| `path:GLOB` | Page-name glob include. | Comma-separated entries OR-combine inside one token. Quote a glob containing spaces: `path:"Meeting Notes/*"` (see *Values with spaces*). |
| `not-path:GLOB` | Page-name glob exclude. | AND-joined with `path:`. Same quoting rule as `path:`. |
| `state:VALUE` | Block's `todo_state` is `VALUE`. | Repeats OR-combine (`state IN (…)`). Custom states allowed. `state:none` matches `todo_state IS NULL`. |
| `not-state:VALUE` | Block's `todo_state` is **not** `VALUE`. | NULL-inclusive inversion: `(todo_state IS NULL OR todo_state NOT IN (…))`. Repeats AND-extend the exclusion set. `not-state:none` flips to `todo_state IS NOT NULL`. |
| `priority:VALUE` | Block's `priority` is `VALUE`. | Repeats OR-combine. `priority:none` matches `priority IS NULL`. |
| `not-priority:VALUE` | Block's `priority` is **not** `VALUE`. | Symmetric to `not-state:` — NULL-inclusive inversion. |
| `due:RANGE` | Block's `due_date` matches `RANGE`. | See *Date predicates* below. |
| `scheduled:RANGE` | Block's `scheduled_date` matches `RANGE`. | Same shape as `due:`. |
| `prop:KEY=VALUE` | Block has property `KEY` with the given value (matches across `value_text` / `value_num` / `value_date` / `value_ref`). | Multiple `prop:` tokens AND-combine. `prop:KEY=` (empty value) matches "block has the key at all". On a key declared Date & time, the value is a moment read in the device's time zone (`prop:start=2026-11-14T09:30`, that minute), and a day alone is that whole local day (`prop:start=2026-11-14`). `prop:` takes `=` only; before and after go through the query builder or the older query text, `{{query property:start>2026-11-14T09:30}}`. |
| `not-prop:KEY=VALUE` | Block does NOT have that property/value. | AND-joined exclusion. |
| `"phrase"` | Quoted phrase passed verbatim to FTS5. | A phrase under three characters is matched as a short term (see *Short terms*). |
| `AND` / `OR` / `NOT` | Boolean operators between words (FTS5 syntax). | `OR` between filters, and parentheses, are the filter grammar: see *OR between filters*. |

### OR between filters

`OR` joins filters too (#6742): `tag:#work OR tag:#home`. This grammar applies only to a query that holds the word `OR` (in any case); a query without one reads exactly as described above, and a `(` or `)` in it is plain text.

- **The implicit AND binds tighter than `OR`**, as in FTS5: `state:TODO tag:#work OR tag:#home` is *(TODO and work) or home*.
- **Parentheses group:** `state:TODO (tag:#work OR tag:#home)` is *TODO and (work or home)*. A parenthesis starts or ends a word, or is a word of its own. A value that starts or ends with one is quoted (`tag:#"a)"`). In such a query a quote right before `)` closes: `(tag:#x OR tag:#"my tag")`.
- **Inside one AND run nothing changes:** repeated `state:`, `priority:` and `path:` still OR, repeated `tag:` and `prop:` still AND, and each run takes one `due:` and one `scheduled:` (`due:today OR due:overdue` is fine). `under:` and `tag:` may sit in different branches.
- **Free text is one full-text expression**, with FTS5's own `OR` and `NOT`, AND-ed with the filters. An `OR` joins two words or two filters, never one of each: `meeting (tag:#work OR tag:#home)` searches *meeting* among either tag. A word inside an OR of filters, or inside a group of them, turns invalid (`meeting tag:#work OR tag:#home` would read *(meeting and work) or home*, which search cannot run).
- **Words in parentheses** are the full-text expression when the parentheses hold every word of the query: `(cats OR dogs) tag:#work`. Written without them, `cats OR dogs tag:#work` turns `cats` and `dogs` invalid.
- **No negation of a filter or group:** a `not-` prefix negates one token, and `NOT` before a filter or a group turns invalid. `-` is a plain character.
- An unbalanced parenthesis, empty parentheses, and an `OR` with nothing on one side turn invalid.

A query block reads the same grammar. The builder's *Advanced* tab writes it for a group set to *Any*, and reopens such a text as its groups.

### Values with spaces

The tokeniser splits the query on whitespace, so a filter value that itself contains spaces must be wrapped in `"..."`:

- `prop:KEY="VALUE WITH SPACES"` — e.g. `prop:status="in progress"` (#152).
- `path:"GLOB WITH SPACES"` / `not-path:"GLOB WITH SPACES"` — e.g. `path:"Meeting Notes/*"` (#718).
- `tag:#"TAG WITH SPACES"` / `under:#"TAG WITH SPACES"` / `not-tag:#"TAG WITH SPACES"` — a multi-word tag name, one named before new tag names lost whitespace (#3288, #6278).

The quotes are syntax, not part of the value: the parser strips one surrounding pair, and the serialiser re-adds quotes whenever the value contains whitespace, is itself `"`-wrapped (so a stripped pair isn't stripped again on the next parse), or holds a `"` that would otherwise stay unclosed — so chips, copy-paste, and the Add filter popover all round-trip exactly. A word whose `"` never closes (`prop:status="in` while you are still typing) is free text, not a chip, until the closing quote arrives: its extent depends on whatever follows it. An unquoted value simply ends at the first space (`path:Meeting Notes/*` is the chip `path:Meeting` plus the free text `Notes/*`).

The other filter values (`state:`, `priority:`, `due:`, `scheduled:` and their negations) have no whitespace in their vocabularies and take no quoting.

There is no escape syntax for a literal `"` *inside* a quoted value. The Add filter forms therefore reject values containing `"` (both the property-value form (#152) and the path-glob form (#718)). A hand-typed value that mixes `"` with whitespace (e.g. `path:a" b"`) is parsed by the tokeniser's literal-quote rules; the serialiser emits it in whichever form re-parses to the same value.

### Autocomplete

Typing a recognised filter prefix — `state:`, `priority:`, `due:`, `scheduled:`, `tag:#`, `prop:`, `path:` and their `not-` counterparts — in the search input opens a small popover anchored next to the caret. The popover lists value suggestions filtered by the partial value typed after the prefix. Focus stays in the input throughout — the popover is a passive guide, never a focus trap; typing, deleting, and caret movement all keep working as normal.

Filter-prefix autocomplete works in **regex mode** too: the prefixes are real structural filters there, and only the free-text remainder is the regex. The popover stays closed only when the caret sits in that free-text/regex portion.

| Prefix | Source | Notes |
|---|---|---|
| `state:` / `not-state:` | Static: `TODO`, `DOING`, `DONE`, `CANCELLED`, `none` | Same vocabulary the parser accepts. |
| `priority:` / `not-priority:` | The priority levels (`PRIORITY_LEVELS` = `1`, `2`, `3`), plus `none` | Same vocabulary the parser accepts. |
| `due:` / `scheduled:` | Static bucket list: `today`, `yesterday`, `overdue`, `this-week`, `this-month`, `next-week`, `older`, `none` | Bucket keywords only — explicit ISO dates and comparison operators aren't suggested. |
| `tag:#` / `under:#` / `not-tag:#` / `#` | `listTagsByPrefix` IPC (150 ms debounce) | Returns up to 20 tags matching the typed prefix. |
| `prop:` / `not-prop:` (key side) | Shared property-keys cache — `block_properties` `DISTINCT key`s for the current space | Lazily fetched on first `prop:` open per session+space; invalidates on `block:properties-changed`. |
| `prop:KEY=` (value side) | Not yet suggested — open as a follow-up. | The popover stays closed for `prop:KEY=` until value suggestions land. |
| `path:` / `not-path:` | Per-space MRU of past path globs (localStorage `agaric:pathHistory:v1:<spaceId>`) | Newest-first, dedup-with-jump-to-top, capped at 30 entries per space. Recorded on submit when the query contains `path:` or `not-path:` tokens. |

Keyboard model:

- `↑` / `↓` — move the highlight up / down. Wraps both directions.
- `Enter` — apply the highlighted value, replacing the typed value portion of the token and appending a trailing space.
- `Tab` — same as `Enter`. UX convention; Tab does NOT move focus while the popover is open with a highlighted value.
- `Esc` — close the popover. Focus stays in the input. Typing another character re-opens the popover.
- Picking a value via mouse click also fires the same insertion + trailing space.

`↑` / `↓` cycle through search history only when the input is empty AND the popover is closed. The popover wins when both conditions could apply.

When the `.*` toggle is on, the value-suggestion popover is disabled. Structural filters still parse and apply in regex mode (only the remaining free text is the regex pattern — see [Regex mode and structural filters](#regex-mode-and-structural-filters)), but the `state:` / `priority:` / etc. value popover stays closed so it never collides with regex metacharacters in the free-text portion.

The input declares ARIA 1.1 combobox-with-listbox semantics:

- `role="combobox"`, `aria-autocomplete="list"`, `aria-haspopup="listbox"`.
- `aria-expanded` toggles with the popover's visibility.
- `aria-controls` references the live listbox id; `aria-activedescendant` follows the highlighted option's id. Both ids are generated by `cmdk` (the underlying combobox library) and surfaced via a small bridge so the input stays the canonical accessible name for the combobox.

Caret-anchored autocomplete is desktop-tuned — the caret-tracking math assumes a pointer-and-keyboard layout. Touch devices reach search through the mobile Sheet (see [Mobile](#mobile) below), whose "Across all pages" segment uses the palette surface and carries no filter-value popover, so the caret-tracking path doesn't run there.

The popover anchors at the start of the value portion (the character after the prefix's colon or `#`), so it stays put as the user types more characters. Moving the caret outside the active token closes the popover.

### Date predicates

`due:` and `scheduled:` accept three shapes:

- **Bucket keyword** — one of `today`, `yesterday`, `overdue`, `this-week`, `this-month`, `next-week`, `older`, `none`. Resolved against today's date in Rust at query time; week starts on Monday (mirrors the agenda view's convention).
- **Absolute ISO date** — `due:2026-05-17` is equivalent to `due:=2026-05-17` (calendar-validated).
- **Comparison form** — `<`, `<=`, `=`, `>=`, `>` followed by an ISO date: `due:>=2026-01-01`.

Invalid dates surface as a red chip with the typed error `InvalidDateFilter: …`.

### Property filter typing

`prop:KEY=VALUE` matches across the four user-facing typed columns automatically (`value_text`, `value_num`, `value_date`, `value_ref`). The backend parses `VALUE` into each variant and binds `NULL` for the variants that don't parse, so only intentional matches fire:

- `prop:priority=1` matches `value_num = 1`.
- `prop:due-date=2026-05-17` matches `value_date = '2026-05-17'`.
- `prop:author=01HKQ2RWWWGM34RTGFE9XCRYZ4` matches `value_ref = '01HKQ…'` (ULID column, uppercased at bind time).
- `prop:status=draft` matches `value_text = 'draft'` (v1 behaviour).

The mutually-exclusive `exactly_one_value` CHECK on `block_properties` (migration `0062`) means at most one branch ever fires per row. `value_bool` is internal (not user-typed) and remains out of scope.

**Property keys are case-sensitive** — `block_properties.PRIMARY KEY (block_id, key)` has no `COLLATE NOCASE`. `prop:Foo=...` and `prop:foo=...` are distinct queries. Autocomplete shows keys verbatim.

### Scheduled-date semantics for repeating tasks

`scheduled:` matches the literal `blocks.scheduled_date` column. Repeating-task `next_repeat` resolution is owned by the agenda projection; threading the dynamically-computed occurrence into search would duplicate that logic and is deferred to a follow-up plan. Today: a task with a literal `scheduled_date = 2026-05-17` matches `scheduled:this-week` only when 2026-05-17 falls in this week.

### Glob matching

Page-name globs use SQLite's native `GLOB` syntax against `pages_cache.title`:

- `*` — zero or more characters.
- `?` — exactly one character.
- `[abc]` / `[a-z]` — character class.
- `{a,b,c}` — top-level brace expansion (no nesting; max 64 expanded patterns per token).

Bare tokens without metacharacters (e.g. `path:Journal`) wrap automatically to `*Journal*` for a substring match. Globs are **case-insensitive** by default: the SQL clause matches `LOWER(title)` against a pattern that was already lowercased Rust-side with `to_ascii_lowercase()` — deliberately ASCII-only, for symmetry with SQLite's own `LOWER`.

### Worked examples

| Query | Effect |
|---|---|
| `TODO path:Journal/2026-* tag:#urgent` | TODO mentions in 2026-Journal pages, tagged urgent. |
| `tag:#meeting not-path:Archive/**` | Meetings outside the archive subtree. |
| `tag:#project not-tag:#done` | Project blocks not tagged done. |
| `tag:#work OR tag:#home` | Blocks tagged either. |
| `path:{Journal,Notes}/*` | Pages in either `Journal/` or `Notes/`. |
| `state:TODO priority:1 due:this-week` | High-priority open tasks due this week. |
| `state:TODO state:DOING due:overdue` | Anything overdue that isn't done. |
| `not-state:DONE due:overdue` | Overdue items that haven't shipped, including no-state blocks. |
| `scheduled:none state:TODO` | Open tasks with no schedule yet. |
| `prop:status=blocked not-prop:archived=true` | Blocked items, excluding archived. |
| `prop:assignee=` | Blocks that carry an `assignee` property (any value). |

### Behavioural error states

- `path:[unclosed` → invalid chip with `InvalidGlob: unbalanced bracket`.
- `path:{a,{b,c}}` → invalid chip with `InvalidGlob: brace nesting not supported`.
- `tag:` (no value) → invalid chip with `tag: value required`.
- `foo:bar` (unknown prefix) → invalid chip with `unknown filter key 'foo:'`.
- `due:tomorrowish` → invalid chip with `InvalidDateFilter: unknown date 'tomorrowish'`.
- `due:>=2026-13-99` → invalid chip with `InvalidDateFilter: expected YYYY-MM-DD …`.
- `prop:status` (no `=`) → invalid chip with `prop: expected 'key=value'`.
- `prop:=value` (empty key) → invalid chip with `prop: key cannot be empty`.

Invalid chips render with destructive styling, an `aria-invalid` marker, and the typed error as the hover tooltip. When a rejection originates server-side, the frontend keys on the structured `code` field (`ValidationCode.InvalidGlob`, #2251) rather than a message prefix; the `InvalidGlob:` label seen in the chip tooltip is client-side display copy built by `glob-validate.ts`.

### `path:` is title-substring, not exact-page

`path:` matches against the page **title** with substring semantics by default, not a single exact page. `path:"Project Alpha"` (quoted — the title contains a space, see *Values with spaces*) matches `Project Alpha`, `Project Alpha 2`, and `Old Project Alpha`. For an exact-page filter, use the page's inline link form `[[Project Alpha]]` in the query (FTS5 matches verbatim) or pair `path:` with a unique substring.

## Toggles

The toggle row sits to the right of the search input — three pressable buttons matching VS Code's find-in-files family:

| Toggle | Icon | Effect |
|---|---|---|
| **Case-sensitive** | `Aa` | The post-FTS filter narrows results to case-sensitive matches. The FTS5 trigram index is `case_sensitive 0`, so enabling this toggle forces a regex pass over the candidate set even when no other toggle is on — i.e. it has a non-zero cost on every keystroke. |
| **Whole word** | `Ab\|` | The post-FTS filter wraps the query in ASCII word boundaries (`(?-u:\b)`). **CJK content does NOT match** — CJK characters are not ASCII word characters, so the boundary never asserts. Documented v1 limitation. |
| **Regex** | `.*` | The free-text portion of the query is treated as a Rust [`regex`] pattern verbatim (structural filter tokens are still parsed out and applied — see [Regex mode and structural filters](#regex-mode-and-structural-filters)). The FTS5 MATCH path is **bypassed entirely** — there's no FTS-index acceleration; wall-time scales with the structurally-filtered block count. |

Toggle state persists in `localStorage` (`agaric:searchToggles:v1`) so opening a fresh window restores your preference. State does NOT survive a save — a saved search is `(query, toggles)`, not just `(query)`.

## Replace across pages

The replace toggle beside the search modes, or `Ctrl+H` with the focus in the Search view, opens a replace row under the search box. While it is open, the text in the search box is the literal text to find, with the case and whole-word toggles: search operators and quotes in it are plain characters, except that one quoted phrase is found without its quotes. Filter chips still narrow where to look, and the search stays in the active space. Regex mode is not replaced in. A text of one or two characters is found as search finds a [short term](#short-terms), so a short text can match many blocks: the count below waits for all of them, and the limit on one run applies as for any text.

The result list becomes the preview: only the blocks a replace would change, each showing its change and ticked. A click, `Space` or `Enter` on a row unticks or ticks it, and the checkbox in a page's header does so for every row of that page. The button reads **Replace in N blocks across M pages** and asks before it writes. Every match is loaded first, and a search with more matching blocks than one run writes (`MAX_BATCH_BLOCK_IDS`) is refused with a note to narrow it: a run never does part of the matches.

The same code as the in-page [Replace](#replace) computes each block's new text, so the two change the same things: a match in a link, tag or block reference is found and left as it is, and counted in the row. A page title or a tag name holding the text is counted and left too; rename the page or tag for that.

The run is one write (`edit_blocks_batch`, one transaction): every ticked block or none. Each block is sent with the content the search returned, and a block edited or deleted since, on this device or through sync, is left alone and counted in the toast. The toast's **Undo** takes the whole run back on every page; after the toast is gone, `Ctrl+Z` on a page opened later undoes that page's part, and History lists the run's edits.

## Regex syntax

The find-across-pages view uses the Rust [`regex`] crate. Key differences from JavaScript's `RegExp`:

- **Linear-time guarantees** — there is no catastrophic backtracking.
- **No lookaround** — `(?=…)`, `(?!…)`, `(?<=…)`, `(?<!…)` are not supported.
- **No backreferences** — `\1`, `\k<name>` are not supported.
- **`\b` is ASCII-only by default.** Use `(?u:\b)` for Unicode word boundaries. The whole-word toggle wraps the query in the ASCII variant.
- **Inline flags** `(?i)` / `(?m)` / `(?s)` / `(?x)` work as expected. The case-sensitive toggle injects `(?i)` (disabled) or `(?-i)` (enabled) at the start of the composed pattern.
- **Unicode classes** like `\p{Han}` work; precompile UCD tables ship with the binary.

### Regex caps (backend)

To bound worst-case compile time and matched-output size, the backend applies a
set of caps: a pattern-length limit (over-long patterns reject up front with
`AppError::validation_coded(ValidationCode::InvalidRegex, …)`), the `RegexBuilder` size and
DFA-size limits, a per-block match-offset cap (surplus matches are silently
dropped), and a regex-mode pre-filter row count that bounds the SQL scan
(most-recent-first ordering by `b.id DESC`, since ULID prefixes are time-sortable
and `blocks` carries no `created_at`). The exact values and their rationale are
the documented `pub const`s in `src-tauri/agaric-store/src/fts/toggle_filter.rs`
(`MAX_PATTERN_LEN`, `REGEX_SIZE_LIMIT_BYTES`, `REGEX_DFA_SIZE_LIMIT_BYTES`,
`MAX_OFFSETS_PER_BLOCK`, `REGEX_PRE_FILTER_CAP`) — read them from the code rather
than a number here, which would drift.

Regex compile errors surface inline next to the input with a red border; the frontend discriminates them by the structured `code` (`ValidationCode.InvalidRegex`, #2251) and surfaces the bare `message` reason (no prefix).

### Regex mode and structural filters

In regex mode, structural filters **still apply**. Every filter token in the vocabulary above is parsed out of the query and applied as a structural SQL filter on the pre-filter scan; only the remaining free text is treated as the regex pattern, matched against block content. So `tag:#urgent ^TODO` with the `.*` toggle on runs the regex `^TODO` only over blocks tagged `#urgent` — the filter is not part of the pattern, and you can type it anywhere in the query.

What regex mode gives up is the *full-text* path: the FTS5 candidate set is unused, so the scan returns the most-recent blocks within those structural filters (up to a fixed candidate cap) and applies the regex to each. FTS5 boolean operators (`AND` / `OR` / `NOT`) become literal text there. Structural filters are therefore the most effective way to keep a regex query fast.

### Regex matches raw content, not the stripped FTS text

The regex runs against the **raw block content** — the same text you typed, before the markup-stripping and reference-resolution that the full-text index applies. This has three practical consequences:

- **Tag/page references by name.** A regex on a tag or page *name* will not match a block that only references it via the underlying reference token (FTS resolves the reference to its name; the raw content keeps the token). Use the `tag:` filter for reference-aware tag matching.
- **Raw markup is matchable by regex only.** Link syntax and formatting markers that full-text search strips out are still present in the raw content, so a regex can match them.
- **Unicode normalisation.** Content pasted in a decomposed Unicode form (NFD — common from macOS) may not match a regex written in the composed form (NFC), even though full-text search (which normalises to NFC) would match it.

## Boolean operators

Non-regex queries pass through the FTS5 sanitiser, which preserves three operators (case-insensitive on input, uppercase on the wire):

- `AND` — explicit intersection (FTS5's default, but useful for clarity).
- `OR` — union, e.g. `cats OR dogs`.
- `NOT` — negation, requires a following token: `meeting NOT cancelled`.

A quoted phrase is matched as written, its short words included: `"sprint plan 2x"` matches that exact phrase.

### Short terms

The full-text index holds three-character runs, so a term of one or two characters (`UI`, `Q3`, `东京`) is not in it. Search finds such a term by scanning the same indexed text for it instead (#6752):

- **Alone**, a query of short terms lists the blocks holding all of them, newest first; there is no relevance order.
- **Beside longer words**, each short term narrows the full-text matches to the blocks that also hold it, in the usual relevance order.
- The scan reads the text the editor shows, as full-text search does: a link or tag is its name, and markup and the ids behind references are not text.
- Matches are highlighted in the block's raw text, so a term found only in a link's or tag's name is found and not highlighted.
- A short term in a query whose words hold `OR`, or after `NOT`, is left out of the query: only a required term can be scanned for. An `OR` between filters does not count, so `ui (tag:#a OR tag:#b)` still requires *ui*. A bare `or` is read as the operator; quote it (`"or"`) to search for the word.
- The case-sensitive and whole-word toggles apply to short terms too. Whole word is what makes `ui` find *UI* and not *build*.
- A query block's text, the Advanced Query's full-text box and the References panel's *Contains* filter take short terms the same way, and so does [replace across pages](#replace-across-pages).

Boolean operators **don't work inside regex mode** — there the free-text remainder is the regex pattern; `AND` / `OR` in it are matched as literal text. (Structural filters like `tag:` / `path:` still apply — see [Regex mode and structural filters](#regex-mode-and-structural-filters).)

## Tips

- **Recall recent queries with `↑` / `↓`.** When the input is empty and focused, the history dropdown surfaces the last 20 submitted queries (most-recent first). `↑` walks backward, `↓` forward; pressing past the newest entry clears the input. Per-space partitioning — queries from another space stay invisible.
- **History dedupes.** Submitting the same query twice doesn't accumulate duplicates; the existing entry moves to the front.
- **Clear history.** The dropdown's footer wipes the per-space MRU list. Other spaces stay untouched.
- **Toggle state persists, history is per-space.** A `tag:` reference is space-specific, so cross-space recall would silently no-match. Toggle preferences are global because their effect (case / whole-word / regex semantics) is space-agnostic.
- **Filter syntax is sanitiser-friendly.** `tag:#name` survives a literal-mode round-trip; recalling a `tag:` query from history rebuilds the chip row exactly.

## Mobile

Desktop drives three search surfaces with three keybindings: `Ctrl+F` opens in-page find, `Cmd/Ctrl+K` opens the palette, `Ctrl+Shift+F` opens the find-in-files view. Touch devices can't reach any of those on their own. The mobile search Sheet collapses all three into a single Sheet behind one icon (`<SearchSheetTrigger />`, magnifying-glass, top-right of the header). The icon mounts when `useShouldShowMobileChrome()` is true — a touch phone, or a touch tablet with no hardware keyboard (see [Known limitations](#known-limitations)). Desktop keeps its keybindings and puts `<HeaderSearchButton />` in the same header slot; it opens the palette, and its tooltip names the palette and find-in-page bindings.

The Sheet has two segments rendered as a Radix `ToggleGroup`:

- **In this page** — embeds the find-in-page toolbar (`<InPageFind variant="embedded" />`). Same matcher, same highlight pipeline; only the chrome differs from the header toolbar.
- **Across all pages** — embeds the palette search via the inner `<PaletteBody>` component (the same body that mounts inside the overlay `<CommandPalette>` shell, exported from `src/components/common/CommandPalette.tsx`; no `variant` prop). Same cmdk surface, same partitioned IPC, same escalation footer. Tapping the footer fires `setPendingViewQuery(query)` → `onClose()` → `setView('search')`; the Sheet tears down, the find-in-files view picks up the query.

The default segment is context-aware: `defaultModeForView()` returns `'in-page'` for the Journal and page-editor views (the user is reading a page), `'all-pages'` everywhere else.

### Lifecycle

The Sheet owns a `useSearchSheetStore` (`open`, `mode`, `query`). A single `useEffect` bridges to the two embedded stores:

- Open in `'in-page'` mode → `useInPageFindStore.open$()`, palette stays closed.
- Open in `'all-pages'` mode → `useCommandPaletteStore.open$()`, in-page-find stays closed.
- Sheet close or segment switch → cleanup closes whichever store was active; the next entry re-opens cleanly.

Two safety nets:

- The `if (!open) return` guard prevents the mount-time effect from clobbering a pre-existing desktop session (Ctrl+F or Cmd+K opened *before* the Sheet was first activated).
- The in-page-find toolbar has a `variant` prop (`'header'`, `'overlay'` or `'embedded'`); the palette uses the inner `<PaletteBody>` directly in the Sheet (no `variant` prop). The App-level `<InPageFind>` and the desktop `<CommandPalette>` shell each return `null` (or close) when the Sheet is open in their respective modes, so matcher / IPC effects never run twice for the same surface.

### Known limitations

- **Tablet / hardware-keyboard detection.** The trigger also renders on a keyboard-less tablet: `useHasHardwareKeyboard` runs a `navigator.keyboard` + first-keydown probe, and `useShouldShowMobileChrome` shows the touch trigger when `isTouch && (phoneLayout || (isTablet && !hasKeyboard))`.

[`regex`]: https://docs.rs/regex/latest/regex/
