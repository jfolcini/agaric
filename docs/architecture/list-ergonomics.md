<!-- markdownlint-disable MD060 -->
# List Ergonomics — Block-level vs Per-line Formatting

The list model decided on #3000: why list-ness is a block attribute, how it is
stored and drawn, and the markdown round-trip contract it relies on. Companion to
`docs/architecture/editor-and-content.md` (content format + serializer contract)
and `docs/features/editor.md` (user-facing editor behaviour).

## Context

Agaric is a block outliner: every block is a row in the `blocks` table, nesting
is `parent_id` + `position`, and structure is edited with indent / dedent
(`PageBlockState.indent` / `dedent` in `src/stores/page-blocks-types.ts`). A
single **roving** ProseMirror editor mounts on the focused block; every other
block renders static (`docs/architecture/editor-and-content.md` § Roving-editor
invariant).

Against that grain, lists were modelled **inside** a block as ProseMirror
`bulletList` / `orderedList` / `listItem` nodes (stock `@tiptap/extension-list`),
with the `-` / `1.` prefix baked into the block's markdown `content` and the
marker drawn by the browser's native CSS list-marker. That is a *second,
in-block* tree competing with the outliner's own — two indentation mechanisms,
two notions of "an item", and a marker whose lifecycle (`splitListItem` on
Enter, native disc on a `<ul>`) is disconnected from every other block. It
produced #2999 (marker and content split onto separate lines).

**Goal:** a block carries as much or as little formatting as the writer wants,
*without forcing one-block-per-line* — one item per block allowed as an option,
not a requirement.

## How the four reference tools handle list/outline writing

| Tool | Unit of structure | List-ness lives as | Marker | Indent mechanism | Grain (item ↔ line) |
| --- | --- | --- | --- | --- | --- |
| **org-mode** | Plain-text lines in one buffer | Line prefix (`-`, `1.`, `+`) in the text itself | The literal character you typed | Leading whitespace on the line | Fully free — a "block" is whatever text you group; soft-wrap and continuation lines are just text |
| **Obsidian** | Markdown file (CodeMirror) | Line prefix in the source text | Rendered from the source marker (live preview) | Leading whitespace | Free — same as any markdown; folding is derived from indentation |
| **Logseq** | Block (outliner, one block per bullet) | **Implicit** — every block *is* a bullet | Always-on bullet dot in the gutter | The block tree (Tab / Shift-Tab) | Rigid — one bullet per block is mandatory; multi-line is a soft break *inside* the block |
| **Notion** | Block | **Block type** attribute (`bulleted_list_item`, `numbered_list_item`) | Drawn by Notion in the content column, computed | The block tree (Tab / Shift-Tab); numbers auto-recompute | Free — `Enter` = new item block, `Shift+Enter` = soft line break inside the block |

The ergonomic lessons:

- **org-mode / Obsidian** feel fluid for *prose-with-lists* because list-ness is
  just text — nothing structural to fight. The cost is that "list" and "content"
  are entangled: every consumer must re-parse prefixes, and the same `-` means
  "bullet" or "literal hyphen" depending on context. Agaric's *current* model is
  effectively this (prefix-in-content) **plus** a redundant PM node tree — the
  worst of both: text entanglement *and* a competing structure.
- **Logseq** feels great for *pure outlining* (frictionless Tab/Enter, one
  thought per bullet) but is coercive: you cannot have a block that is *not* a
  bullet, and you cannot put two list items in one block. That violates #3000's
  "not forced one-block-per-line".
- **Notion** is the closest match to what #3000 asks for: list-ness is a **block
  attribute**, the marker is **computed and drawn in the content column**,
  nesting reuses the **one** block tree, and the **grain dial** (`Enter` vs
  `Shift+Enter`) lets a block hold one item or many lines at the writer's
  discretion. Numbers recompute on reorder because nothing numeric is stored.

**Conclusion:** adopt the Notion model — list-ness as a block-node attribute —
but keep agaric's markdown-text storage and lossless FE serializer, and keep
agaric's deliberate choice *not* to force a bullet on every block (unlike
Logseq). The marker is therefore information-bearing and must render as a
first-class inline decoration, not as native `<ul>` chrome.

## Decision

1. **List-ness is a block-node attribute** `listStyle: none | bullet | ordered`
   (default `none`). It is **not** a markdown prefix baked into `content`, and
   **not** a ProseMirror `bulletList › listItem` node.
2. **Marker = leading inline decoration** at the start of the block's text line
   (a widget decoration / `::before` in the *content column*), never in the
   gutter. The gutter's hit-targets are already contested and historically
   fragile; a content-column decoration also matches how Notion draws markers.
   Only a list block shows one, in block mode and page mode: a block whose text
   opens with anything but a paragraph shows none whatever `listStyle` it holds,
   and one whose text stops opening with a paragraph leaves the list
   (`showsListMarker`, `src/lib/list-style.ts`). The editor draws it with
   `ListMarkerDecoration`, the static block with `ListMarker`.
   A task is a third list kind: a block holding a task state shows
   its checkbox and no marker, whatever `listStyle` it holds, and is numbered
   as a plain block, so a task ends a numbered run (`shownListStyle`). The
   kinds are exclusive on write: making a block a task clears its list style
   (`clearListStyles`), and making a task bulleted or numbered clears its task
   state (`clearTaskStates`), each once the kind picked is written.
3. **Ordered numbers are computed**, not stored: the number is the block's
   position among consecutive same-`listStyle`, same-depth siblings, recomputed
   on reorder/insert (`src/lib/list-ordinals.ts`). An ordered list inside one
   block's text is different: it keeps the number it starts at and counts on
   from it (`serializeOrderedList`, `parseOrderedList`), so an imported `5.` is not rewritten as `1.`.
4. **Nesting stays the block tree** (Tab / Shift-Tab → indent/dedent). No second
   indent mechanism inside a block.
5. **Grain dial:** `Enter` = new sibling block (fine-grained, one item per
   block); `Shift+Enter` = soft line break inside the block (coarse-grained,
   multi-line block). A block holds as much or as little as the writer wants —
   splitting is optional.
6. **Backspace at line start = strip style, then merge:** first press
   `bullet/ordered → none`; second press merges into the block above. Matches
   Notion.

**Rationale:** at the outliner-block level agaric paints *no* default marker (a
plain paragraph block has no bullet — the native disc only appears for an
in-block `<ul>`).
So a marker is information-bearing (keep both `bullet` and `ordered`), but the
gutter is off-limits — hence an inline content-column decoration rather than
gutter chrome or a schema-bending list node.

### Where the attribute is stored

`listStyle` is a `block_properties` row (`value_text` `bullet` or `ordered`; no
row means `none`) with a built-in `select` definition in
`BUILTIN_PROPERTY_DEFS`; `src/lib/list-style.ts` owns the key and the
read/write helpers. A `blocks` column was rejected: ordered-number computation
needs no indexed SQL over siblings (the sibling set is already in the per-page
store, `PageBlockState.blocks`), and a column costs an `ALTER TABLE`, every
`BlockRow` column list and `query_as!` site, and the generated bindings.
Revisit only if a query must filter or sort blocks by list style in SQL.

## Markdown round-trip (export → import → export)

**Verdict: compatible.** `export ∘ import` is a stable fixpoint (`f(f(x)) = f(x)`)
because both sides share a canonical form. The serializer is already
property-tested for round-trip identity and idempotence
(`docs/architecture/editor-and-content.md` § Custom serializer;
`markdown-roundtrip.property.test.ts`), so the new model must preserve those
invariants.

- **Bullet:** `{bullet,"foo"} → "- foo" → {bullet,"foo"} → "- foo"`. Stable with
  a fixed canonical bullet char (`-`, matching `serializeBulletList`,
  `markdown-serialize.ts`).
- **Ordered:** the number is computed → import **discards** the literal and
  re-derives from position → export always emits positional numbers. `1./2./3.`
  is a fixpoint; non-canonical input (`1./1./1.`, `3./7.`) normalises on the
  first pass and is stable thereafter.

Three requirements to actually get idempotence:

1. **Canonical export** — fixed bullet char, fixed indent width
   (`LIST_NEST_INDENT = '  '`, `markdown-common.ts` — shared by both halves,
   since the parser dedents by exactly one level of it), positional numbers.
   Otherwise the first pass converges but is not a no-op.
2. **Escape marker-like plain content** — a `listStyle: none` block whose text
   literally starts with `-` or `1.` must be escaped on export (`\- …`) and
   unescaped on import, or it round-trips *into* a list. The two list markers
   are escaped after **any** leading indent (`serializeParagraph`'s `^( *)-` /
   `^( *)(\d+)\.` productions, each requiring a following space), not only at
   column 0: a paragraph nested in a list item is exported indented and
   re-imported *dedented* by the item's content column, so an indent too deep
   to be a marker on the way out lands inside the import tolerance (below) on
   the way back in. Heading / blockquote / horizontal rule need no such
   widening — those productions are anchored at column 0.

   **Escape leading whitespace too** (`serializeBlockSequence`,
   `markdown-serialize.ts`). A paragraph is the only block whose
   stored text can *begin* with whitespace, and leading whitespace is also how
   a list item's nested content is spelled, so an unescaped one can be read
   back as structure rather than content. Export therefore prefixes `\` to a
   paragraph line whose leading whitespace would not survive the reparse — when
   the paragraph follows a list sibling and its indent reaches a whole
   `LIST_NEST_INDENT` (the item would swallow it, fusing two lists or
   re-dispatching the dedented text as some other block), whenever the
   leading whitespace run contains a **tab** (the importer rewrites such a run
   as the columns it occupies, so the bytes never come back — this arm applies
   to every line of a multi-line paragraph, and at any position), and on every
   line of a paragraph that is a list item's **non-leading child**,
   where import drops whatever indentation the item dedent leaves rather than
   storing it as text — so there the escape is the only way a leading space is
   text, and one space is already enough to need it. `\<space>` and
   `\<tab>` are escapable on import (`isEscapableChar`) and decode to the bare
   character, so the escape is invisible in the document and stable under
   re-export. It is a *visible* character in the exported file, which is the
   deliberate trade: the alternative is silent re-parenting.

   **Latent bug to fix as part of this work:** `stripBlockMarker`
   (`src/lib/block-type-convert.ts`) strips `-` / `1.` **unconditionally**,
   so a plain block beginning with those characters loses them. The parser side
   already guards this correctly — `leading-block-markers.test.ts` asserts that
   `- bullet-ish`, `1. ordered-ish`, etc. round-trip back to a plain paragraph —
   so the fix is to bring `stripBlockMarker` (and the `convertBlockContent` path,
   same file) in line with that escaping contract.

   The *indent* half of that divergence is closed: `detectBlockType` /
   `stripBlockMarker` and `processCheckboxSyntax`
   (`src/lib/block-utils.ts`) build their list-marker regexes from the same
   `MARKER_INDENT_SRC` fragment as the parser, so an indented marker is
   classified identically on both sides.
3. **Import tolerance: up to `MAX_MARKER_INDENT` spaces before a marker**
   (`markdown-parse/vocab.ts`). CommonMark allows up to three spaces before a
   block start; a fourth begins indented-code territory. That tolerance is what
   makes foreign markdown nested by **four** spaces import as a real sub-list:
   the importer strips exactly one content column (two spaces) per level, so
   such a sub-list reaches the recursive parse still carrying two residual
   spaces. User-visible: a marker indented by one to three spaces starts a list;
   at four or more it is paragraph text, and is re-exported escaped
   (`\-` at that same indent). By the same arithmetic a single nesting step of
   six spaces or more (from a marker at column 0) also lands outside the
   tolerance and imports as paragraph text rather than as a sub-list — our own
   export never emits that, but a foreign document can. What the dedent leaves
   on such a line is indentation, not text, so it is dropped: `- parent` +
   six-space `- child` stores the paragraph `- child` and re-exports it as
   `\- child` at the one-level nest indent.
4. **Indentation is counted in COLUMNS, and a tab is a column count** — a tab
   advances to the next 4-column stop (CommonMark §2.2), not to a fixed number
   of spaces (`leadingIndent`, `markdown-common.ts`, shared by both halves;
   `dedentColumns`, `markdown-parse/parser.ts`). Two
   consequences follow from the arithmetic above: a tab-indented
   marker is *never* a marker on its own line (a tab inside leading whitespace
   always reaches column 4, past the tolerance), while a tab-indented **child**
   of an item at column 0 is a real sub-list, because one content column of
   dedent spends half the tab and leaves two residual columns — the same two
   the four-space case leaves. A tab that is not indentation (inside inline
   text, or inside fenced code content) is stored byte for byte; a paragraph's
   *unescaped* leading whitespace is indentation and is stored as the columns
   it occupies, which is what gives a tab-indented foreign paragraph a fixed
   point at all — except on a list item's nested lines, where the item dedent
   has already spent the indentation and the rest is dropped. An **escaped** leading tab (`\<tab>`, item 2 above) is content
   and is stored as the tab — which is why export has to re-escape it, or the
   next import would measure it as columns and the pair would converge only on
   the second pass.
5. **Line endings are not part of the document** — `parse` consumes `\r\n` as
   one line ending (`splitLines`, `markdown-parse/parser.ts`), so a
   document written by a Windows editor imports as its LF twin instead of
   leaving a `\r` on every line, where it both defeats the `^…$`-anchored
   productions and lands inside stored text. Import therefore normalises CRLF
   to LF once, like every other normalisation on this list. A **lone** `\r` is
   content, not a line ending — that diverges from CommonMark §2.3 deliberately,
   because promoting a stray control character to a block boundary is not
   recoverable whereas keeping it is.

**Known divergence — the Rust block grammar decides both axes differently.**
Rules 4 and 5 describe the TypeScript parser, which reads a block's STORED
content (the editor and the at-rest renderer). A markdown file read from disk,
a source-mode buffer and a paste of more than one line all go through the Rust
grammar instead (`src-tauri/agaric-engine/src/import/`), which
decides:

- **Lone `\r`** — `parse_logseq_markdown` and `source_outline` normalise `\r\n`
  to `\n` and then *every remaining* `\r` to `\n`, i.e. CommonMark §2.3: a lone
  CR is a line ending and splits the block. The TS parser keeps it as content
  (rule 5). So `a\rb` is two blocks imported from disk and one paragraph holding
  a CR once stored.
- **Tabs are kept, and a tab reaches the next tab stop** — the grammar stores
  tabs as written (a fence keeps its blank lines and tabs verbatim).
  Depth is not arithmetic on the indentation but the stack of open blocks: a new
  block nests under the innermost open block whose content column it reaches
  (`Scan::pop_to`, `Open::owns_from`), so `- a` / four-space `- b` / eight-space
  `- c` is depths 0, 1, 2, and so is the same outline indented by one tab per
  level. `indent_columns` advances a tab to the next multiple of four columns on
  the way in, as CommonMark's tab stops do, so `1. a` / tab `1. b` nests too,
  and `dedent` spends it the same way when a continuation
  line is folded into its block, so a tab that starts before the content column
  is indentation and a tab past it stays in the text. A tab after a marker —
  `-\t`, `#\t`, `key::\t` — is the marker's space in every mode.

The two agree on the common case — a single leading tab is one level under both
— but not beyond it. `- p` followed by `\t\t- deep` is a **child block of
`- p`** to the grammar (depth 1: the stack holds only `- p`, and the bullet
reaches its content column) and a
**continuation paragraph inside `- p`** to the TS parser (two tabs → column 8,
dedented by one content column, still far past the three-space marker tolerance,
so it is text: the serializer re-emits it as `\- deep` at the one-level nest
indent). A mixed space-then-tab indent diverges the same way. The TS parser meets
such a shape only in a block's stored content, since the grammar has already
split a file or a paste into blocks.

Nothing pins the divergence — the document-lines vectors pin the grammar's tab
stops, not the TS parser's, and no vector covers CR handling — and neither
behaviour is obviously the wrong one to pick: the grammar's nesting under the
innermost open block matches Logseq's on-disk convention, while the parser's
column arithmetic matches CommonMark. Reconciling them is a
decision about which convention owns the on-disk format, deliberately **not**
made here.

**Caveat — the coarse (multi-line) block option.** Intra-block soft breaks
(`Shift+Enter`) and indentation-based child nesting both want indentation in
markdown. This is idempotent **only** if exporter and importer honour, byte for
byte, **CommonMark's list-item continuation rule**: a line indented to the
item's *content column* is a lazy continuation / soft break (same block); a line
that is itself a deeper marker is a child block. `collectListItem`
(`markdown-parse/parser.ts`) implements the "content column = marker width"
half of that convention: it measures the column from the item's **own**
marker and dedents nested lines by exactly one content column. Indentation
beyond that column is still indentation, not content: it is dropped rather than
stored, so a four-space continuation line imports as `continued` rather than
keeping the dedent's two residual spaces in the text. The remaining half — a continuation line JOINING the
item's paragraph instead of becoming a second one, and lazy continuation across
an unindented line — is still unimplemented and must be pinned down before
building the coarse option; the single-line model needs no such rule and should
ship first.

## Legacy in-block lists and remaining work

Existing documents still contain in-block `bulletList` / `orderedList` nodes and
`-` / `1.` prefixes in `blocks.content`; the TipTap `BulletList` / `OrderedList`
/ `ListItem` extensions stay registered (`use-roving-editor.ts`) and the
serializer and parser still read and write them. Still to do, in order:

1. **Round-trip fix.** Make `stripBlockMarker` / `convertBlockContent` escape
   marker-like plain content per the contract above; extend
   `leading-block-markers.test.ts`.
2. **Legacy list retirement.** Convert legacy content lazily in the FE
   serializer round-trip, with no data migration: a single-item list block
   becomes a `listStyle` block with the marker stripped, a multi-item one is
   split one block per item through the auto-split path (`shouldSplitOnBlur` /
   `splitBlock`, `docs/architecture/editor-and-content.md` § Auto-split on
   blur). Once no content produces in-block list nodes, remove the list
   extensions and collapse the serializer/parser to single-block markers.
3. **Coarse multi-line option.** Only after the CommonMark continuation rule is
   pinned down and mirrored in exporter + importer.

## Verification

- **Serializer round-trip / idempotence:** extend and run
  `src/editor/__tests__/markdown-roundtrip.property.test.ts`,
  `markdown-roundtrip-fidelity.test.ts`, and `leading-block-markers.test.ts`
  (`npx vitest run src/editor/__tests__/markdown-roundtrip*`). The property
  tests must still assert `parse(serialize(parse(md))) == parse(md)` with
  `listStyle` blocks in the arbitrary.
- **Marker rendering:** `src/lib/__tests__/editor-list-marker-css.test.ts`
  (the #2999 guard).
- **End-to-end:** editor Playwright specs (`npx playwright test e2e/*.spec.ts
  --workers=1`, per `docs/architecture/editor-and-content.md`) covering: toolbar
  toggle → marker on same line; Enter → new item; Shift+Enter → soft break;
  Backspace-at-start → strip then merge; reorder → numbers recompute.
- **Data-model:** `set_property`/`get_property` round-trip for `listStyle` via
  the store.
