/**
 * Property-based round-trip fixpoint tests for the markdown serializer
 * (fast-check), complementing `markdown-serializer.property.test.ts`.
 *
 * That suite fuzzes markdown STRINGS and paragraph-only docs; this one
 * generates random DOCUMENTS from the editor's full block/inline vocabulary —
 * headings, tasks, tables, blockquotes/callouts, lists (with task paragraphs
 * and nesting), code/math blocks, and every inline node kind including
 * hardBreak, math_inline, image and the ref atoms — and pins the storage
 * invariant behind the round-trip fidelity fixes:
 *
 *   serialize(doc) is ALREADY the canonical stored form — reparsing it and
 *   serializing again must be byte-identical (fixpoint), or the drift silently
 *   rewrites content on every open/close cycle.
 *
 * The generators are seeded (fast-check `examples`) with the fixed audit
 * shapes: hardBreak in table cells / headings / tasks, math_inline + digit
 * seam, cross-node `$` seam, `$`/edge-whitespace latex, literal `((ULID))`
 * text, adjacent sibling blockquotes/tables, and the task-in-listItem
 * `- - [ ]` shape.
 */

import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import {
  aligned,
  allStoredText,
  blockRef,
  blockquote,
  bold,
  bulletList,
  codeBlock,
  doc,
  footnoteRef,
  hardBreak,
  heading,
  horizontalRule,
  listItem,
  mathInline,
  paragraph,
  table,
  tableCell,
  tableHeader,
  tableRow,
  task,
  text,
} from '@/editor/__tests__/builders'
import { parse, serialize } from '@/editor/markdown-serializer'
import type {
  BlockLevelNode,
  BlockquoteNode,
  CodeBlockNode,
  DocNode,
  HeadingNode,
  InlineNode,
  ListItemNode,
  MathBlockNode,
  ParagraphNode,
  PMMark,
  TableCellAlign,
  TableNode,
  TodoState,
} from '@/editor/types'

// -- Configuration ------------------------------------------------------------

/**
 * Runs per property. Lower than the 500 of the string-fuzzing suite: each run
 * here builds and round-trips a full multi-block document.
 *
 * `SWEEP_RUNS` overrides this AND `NESTING_NUM_RUNS` below, so the by-hand
 * sweep the two comments ask for is one env var rather than an edit:
 * `SWEEP_RUNS=20000 npx vitest run src/editor/__tests__/markdown-roundtrip.property.test.ts`.
 * CI never sets it; the shipped defaults are what every push pays for.
 */
const NUM_RUNS = Number(process.env['SWEEP_RUNS'] ?? 300)

/*
 * THIS FILE IS UNSEEDED, AND THAT IS THE END OF A STORY (#4059 → #4072).
 *
 * There is deliberately no `seed:` in any `fc.assert` below. #4059 had added
 * one — `PROPERTY_SEED = 4059`, pinning every property in the file — because a
 * 200 000-run sweep (10 distinct random seeds × 20 000 runs) had found three
 * PRE-EXISTING violations that unseeded exploration would eventually surface on
 * an unrelated contributor's PR. The pin was explicitly conditional: "delete it
 * when violations 2 and 3 are fixed, not before". All three are now fixed, so
 * it is deleted.
 *
 *  1. FIXED (#4071/#4076). `serialize(parse('   1. item\n    - item\n3. item'))`
 *     did not converge in one pass — two ordered lists separated by a sibling
 *     paragraph merged and renumbered on the SECOND pass (`1./1.` → `1./2.`),
 *     because serializing normalized the list markers to column 0 and thereby
 *     dropped the item's content column below the paragraph's own leading
 *     indent, so the paragraph was swallowed as nested content. 7 of the 10
 *     seeds. Fixed in `serializeBlockSequence`.
 *  2. FIXED (#4072). A link whose text starts with `!` as the first child of a
 *     blockquote re-read as a callout label and normalized its case:
 *     `> [!a](https://example.com)a` → `> [!A] (https://example.com)a`, which
 *     also destroyed the link. Seeds 1, 6 and 9. Fixed in `CALLOUT_RE`, which
 *     now refuses a `(` directly after the `]` — the one follower a callout
 *     marker never has and a link destination always does.
 *  3. FIXED (#4072). A leading hardBreak in a table cell followed by `>` (or
 *     `#`) was not a fixpoint: the cell degraded the break to a space, the
 *     space talked `serializeParagraph` out of escaping the block marker behind
 *     it, and only then did the string trim remove the space — so pass one
 *     emitted `| > |` and pass two `| \> |`. Seeds 6, 10 and 12. Fixed in
 *     `canonicalCellParagraphs`, which now trims the cell edge at the NODE
 *     level, before any escape decision looks at it.
 *
 * Unseeded exploration is only safe while the properties are true of the whole
 * generated space, so the evidence bar for removing the pin is the same sweep
 * that justified adding it, and then some: 32 distinct random seeds × 20 000
 * runs — 640 000 runs, 3.2× the sweep that found the three violations — green
 * across all 42 tests of this file, with the same sweep reddening at seeds 1,
 * 6, 9, 10 and 12 on the parent commit. Re-run it before touching the
 * parse/serialize pair, and if it ever finds a fourth violation, re-pin here
 * rather than weakening a property.
 *
 * `markdown-serializer.property.test.ts` was never seeded, for the same reason
 * this file no longer is.
 */

// -- Generators ---------------------------------------------------------------

/**
 * Text alphabet: the mark/block delimiters of the locked grammar PLUS the
 * `$` / `!` / digit / paren chars behind the seam-escape fixes, a tab, the
 * `"` and `.` of link titles and sentence ends (#5160 N9), and the `^` of
 * Logseq's highlight (#6033), so the fixpoint property keeps re-exploring
 * exactly the collision space the audit findings came from.
 *
 * The tab makes `#\t` (a heading marker) reachable, not reached: with its
 * escape removed, only the deep-list property below reddens, in about one run
 * in five. The escape's pin is its unit test in `markdown-serializer.test.ts`.
 */
const INTERESTING_CHARS = 'abX 012*`#[\\]()_|~=^<>u$!\t".'

const arbText: fc.Arbitrary<string> = fc
  .array(fc.constantFrom(...INTERESTING_CHARS.split('')), { minLength: 1, maxLength: 8 })
  .map((chars) => chars.join(''))

/** Uppercase ULID (26 Crockford base32 chars). */
const arbUlid: fc.Arbitrary<string> = fc
  .array(fc.constantFrom(...'0123456789ABCDEFGHJKMNPQRSTVWXYZ'.split('')), {
    minLength: 26,
    maxLength: 26,
  })
  .map((chars) => chars.join(''))

const LINK_HREFS: readonly string[] = [
  'https://example.com',
  'https://a.com/path?q=1&x=2',
  'https://ex.com/page(1)',
  // #5160 N9: hrefs the bare destination form would misread as a title, or
  // lose a layer of `<…>` from, so they are written in `<…>` form.
  'https://x.com "title"',
  '<https://x.com>',
]

/** A mark set (code exclusive, matching the serializer's contract). */
const arbMarks: fc.Arbitrary<PMMark[]> = fc
  .tuple(
    fc.subarray([
      { type: 'bold' } as PMMark,
      { type: 'italic' } as PMMark,
      { type: 'strike' } as PMMark,
      { type: 'highlight' } as PMMark,
      { type: 'underline' } as PMMark,
      { type: 'code' } as PMMark,
    ]),
    fc.option(fc.constantFrom(...LINK_HREFS), { nil: undefined }),
  )
  .map(([marks, href]) => {
    if (marks.some((m) => m.type === 'code')) return marks.filter((m) => m.type === 'code')
    return href === undefined ? marks : marks.concat({ type: 'link', attrs: { href } } as PMMark)
  })

const arbTextNode: fc.Arbitrary<InlineNode> = fc.tuple(arbText, arbMarks).map(([t, marks]) => {
  const node = { type: 'text' as const, text: t }
  return marks.length > 0 ? Object.assign({}, node, { marks }) : node
})

/**
 * math_inline latex: includes edge spaces, leading digits, `$` and backslashes
 * — exactly the shapes the latex sanitizer must defuse. Whitespace-only latex
 * is excluded: it emits NOTHING (pinned example-based), which can leave two
 * delimiter-wrapped neighbours (e.g. code spans) string-adjacent — an
 * invisible degenerate atom with no canonical string form of its own.
 */
const arbMathInline: fc.Arbitrary<InlineNode> = fc
  .array(fc.constantFrom(...'ab01 ^_\\$+='.split('')), { minLength: 1, maxLength: 6 })
  .map((chars) => chars.join(''))
  .filter((latex) => latex.trim() !== '')
  .map((latex) => ({ type: 'math_inline' as const, attrs: { latex } }))

const arbImage: fc.Arbitrary<InlineNode> = fc
  .tuple(arbText, fc.constantFrom(...LINK_HREFS))
  .map(([alt, src]) => ({ type: 'image' as const, attrs: { alt, src } }))

/** A block_link label (#5160 D9): anything but `]` and a newline, never empty. */
const arbLinkLabel = fc
  .array(fc.constantFrom(...'ab |#[(*_ 0'.split('')), { minLength: 1, maxLength: 8 })
  .map((chars) => chars.join(''))

const arbInlineNode: fc.Arbitrary<InlineNode> = fc.oneof(
  { weight: 6, arbitrary: arbTextNode },
  { weight: 1, arbitrary: arbUlid.map((id) => ({ type: 'tag_ref' as const, attrs: { id } })) },
  {
    weight: 1,
    arbitrary: fc
      .tuple(arbUlid, fc.option(arbLinkLabel, { nil: undefined }))
      .map(([id, label]) =>
        label === undefined
          ? { type: 'block_link' as const, attrs: { id } }
          : { type: 'block_link' as const, attrs: { id, label } },
      ),
  },
  { weight: 1, arbitrary: arbUlid.map((id) => ({ type: 'block_ref' as const, attrs: { id } })) },
  { weight: 2, arbitrary: arbMathInline },
  { weight: 1, arbitrary: arbImage },
  { weight: 1, arbitrary: fc.constant({ type: 'hardBreak' } as InlineNode) },
)

/** Order-insensitive signature of a mark set (for adjacency merging). */
function marksKey(marks: readonly PMMark[] | undefined): string {
  return [...(marks ?? [])]
    .map((m) => JSON.stringify(m))
    .toSorted()
    .join('|')
}

/**
 * Merge adjacent text nodes carrying identical marks — the parser-canonical
 * form (both the parser and a live PM doc coalesce them). Without this the
 * generator can build docs no editor produces, e.g. `code('a') + code('a')`,
 * which serialize as two separate backtick spans but reparse as one.
 */
function mergeAdjacentSameMarkText(content: InlineNode[]): InlineNode[] {
  const merged: InlineNode[] = []
  for (const node of content) {
    const last = merged.at(-1)
    if (
      node.type === 'text' &&
      last?.type === 'text' &&
      marksKey(last.marks) === marksKey(node.marks)
    ) {
      merged[merged.length - 1] = { ...last, text: last.text + node.text }
    } else {
      merged.push(node)
    }
  }
  return merged
}

const arbInlineContent: fc.Arbitrary<InlineNode[]> = fc
  .array(arbInlineNode, { minLength: 1, maxLength: 5 })
  .map(mergeAdjacentSameMarkText)

const TODO_STATES: readonly TodoState[] = ['TODO', 'DOING', 'DONE', 'CANCELLED']

/**
 * A paragraph, occasionally carrying a todoState (a task block, #1435).
 *
 * FIXED (#1436/#4156): this generator used to filter out any paragraph whose
 * serialized form began with a bare `* ` — an italic whose text begins with a
 * space used to land exactly that at column 0 (`italic(' a')` → `* a*`),
 * which reparsed as a bulletList wherever block dispatch runs. The serializer
 * now moves the boundary of any mark whose delimiter could not flank
 * (`fitMarksToFlanking`, #5160 N9), so it never emits an opener before a space,
 * and the filter is gone: these properties assert the STRING invariants, never
 * doc identity, so the shapes it used to hide are checked rather than skipped.
 */
const arbParagraph: fc.Arbitrary<ParagraphNode> = fc
  .tuple(arbInlineContent, fc.option(fc.constantFrom(...TODO_STATES), { nil: undefined }))
  .map(([content, todoState]): ParagraphNode =>
    todoState === undefined
      ? { type: 'paragraph' as const, content }
      : { type: 'paragraph' as const, attrs: { todoState }, content },
  )

const arbPlainParagraph: fc.Arbitrary<ParagraphNode> = arbInlineContent.map(
  (content): ParagraphNode => ({ type: 'paragraph' as const, content }),
)

const arbHeading: fc.Arbitrary<HeadingNode> = fc
  .tuple(fc.integer({ min: 1, max: 3 }), arbInlineContent)
  .map(([level, content]) => ({ type: 'heading' as const, attrs: { level }, content }))

const arbCodeBlock: fc.Arbitrary<CodeBlockNode> = fc
  .tuple(
    fc
      .array(
        fc
          .array(fc.constantFrom(...'ab 01`'.split('')), { minLength: 0, maxLength: 6 })
          .map((chars) => chars.join('')),
        { minLength: 1, maxLength: 3 },
      )
      .map((lines) => lines.join('\n')),
    fc.option(fc.constantFrom('js', 'python'), { nil: undefined }),
  )
  .map(([code, language]) => {
    const attrs = language === undefined ? undefined : { language }
    if (code.length === 0) {
      return attrs ? { type: 'codeBlock' as const, attrs } : { type: 'codeBlock' as const }
    }
    return attrs
      ? { type: 'codeBlock' as const, attrs, content: [{ type: 'text' as const, text: code }] }
      : { type: 'codeBlock' as const, content: [{ type: 'text' as const, text: code }] }
  })

const arbBlockquote: fc.Arbitrary<BlockquoteNode> = fc
  .tuple(
    fc.array(arbPlainParagraph, { minLength: 1, maxLength: 2 }),
    fc.option(fc.constantFrom('info', 'warning'), { nil: undefined }),
  )
  .map(([content, calloutType]) =>
    calloutType === undefined
      ? { type: 'blockquote' as const, content }
      : { type: 'blockquote' as const, attrs: { calloutType }, content },
  )

const arbTable: fc.Arbitrary<TableNode> = fc
  .tuple(fc.integer({ min: 1, max: 2 }), fc.integer({ min: 1, max: 2 }))
  .chain(([rows, cols]) =>
    fc
      .tuple(
        fc.array(
          fc.array(
            arbInlineContent.map((content) => ({ type: 'paragraph' as const, content })),
            { minLength: cols, maxLength: cols },
          ),
          { minLength: rows, maxLength: rows },
        ),
        // #6277 — a column's alignment sits on every one of its cells.
        fc.array(fc.constantFrom<TableCellAlign | null>(null, 'left', 'right', 'center'), {
          minLength: cols,
          maxLength: cols,
        }),
      )
      .map(([rowCells, aligns]) => ({
        type: 'table' as const,
        content: rowCells.map((cells, r) => ({
          type: 'tableRow' as const,
          content: cells.map((p, c) => {
            const cell =
              r === 0
                ? { type: 'tableHeader' as const, content: [p] }
                : { type: 'tableCell' as const, content: [p] }
            const align = aligns[c]
            return align ? aligned(align, cell) : cell
          }),
        })),
      })),
  )

/** A list item: leading (possibly task) paragraph, occasionally a nested list. */
const arbListItem: fc.Arbitrary<ListItemNode> = fc
  .tuple(arbParagraph, fc.option(arbPlainParagraph, { nil: undefined }))
  .map(([para, nestedPara]) =>
    nestedPara === undefined
      ? { type: 'listItem' as const, content: [para] }
      : {
          type: 'listItem' as const,
          content: [
            para,
            {
              type: 'bulletList' as const,
              content: [{ type: 'listItem' as const, content: [nestedPara] }],
            },
          ],
        },
  )

const arbBulletList: fc.Arbitrary<BlockLevelNode> = fc
  .array(arbListItem, { minLength: 1, maxLength: 3 })
  .map((items) => ({ type: 'bulletList' as const, content: items }))

// #6530: a list keeps the number it starts at; 1 is the start a list without `attrs` has.
const arbOrderedList: fc.Arbitrary<BlockLevelNode> = fc
  .tuple(fc.array(arbListItem, { minLength: 1, maxLength: 3 }), fc.integer({ min: 0, max: 999 }))
  .map(([items, start]) =>
    start === 1
      ? { type: 'orderedList' as const, content: items }
      : { type: 'orderedList' as const, attrs: { start }, content: items },
  )

/** Block math latex (kept `$`-free and edge-trimmed: the block fence takes the
 * body verbatim and re-trims on parse, so only trimmed bodies are canonical). */
const arbMathBlock: fc.Arbitrary<MathBlockNode> = fc
  .array(fc.constantFrom(...'abx 01^\\'.split('')), { minLength: 1, maxLength: 8 })
  .map((chars) => chars.join('').trim())
  .filter((latex) => latex.length > 0)
  .map((latex) => ({ type: 'math_block' as const, attrs: { latex } }))

const arbBlock: fc.Arbitrary<BlockLevelNode> = fc.oneof(
  { weight: 5, arbitrary: arbParagraph },
  { weight: 2, arbitrary: arbHeading },
  { weight: 1, arbitrary: arbCodeBlock },
  { weight: 2, arbitrary: arbBlockquote },
  { weight: 2, arbitrary: arbTable },
  { weight: 2, arbitrary: arbBulletList },
  { weight: 1, arbitrary: arbOrderedList },
  { weight: 1, arbitrary: fc.constant({ type: 'horizontalRule' } as BlockLevelNode) },
  { weight: 1, arbitrary: arbMathBlock },
)

const arbDoc: fc.Arbitrary<DocNode> = fc
  .array(arbBlock, { minLength: 1, maxLength: 3 })
  .map((content) => ({ type: 'doc' as const, content }))

/**
 * Adjacent same-type siblings of the GREEDY block productions (blockquote,
 * table, orderedList) merge on reparse by canonical policy — for tables and
 * ordered lists the merge also normalizes the string (separator row dropped /
 * items renumbered), and for blockquotes a callout absorbed into a plain quote
 * has its `[!INFO]` re-emitted as escaped literal text — so those docs converge
 * in one pass instead of already being a fixpoint. They are exercised by the
 * convergence property below and excluded from the strict-fixpoint property.
 *
 * RECURSIVE (#4053): the merge rule is a property of a node's CHILD list, not
 * of the document's top level. Two ordered lists nested inside a blockquote or
 * a list item renumber exactly like top-level ones (`> 1. a` / `> 1. b` →
 * `> 1. a` / `> 2. b`), so a top-level-only walk let them through the exclusion
 * and the strict-fixpoint property failed on a known, accepted normalization.
 *
 * `bulletList` is deliberately NOT in the set: adjacent bullet lists merge too,
 * but nothing renumbers, so the STRING is a fixpoint and excluding them would
 * only cost coverage. Pinned by the bullet-list seeds in `FIXPOINT_SEEDS`.
 *
 * `table` stays in the set even though `splitTableRuns` (#4012 item 1) does
 * split SOME adjacent-table runs back apart — only those whose width changes
 * at the boundary, where the merged reading would be malformed GFM. Such a
 * pair is already a strict fixpoint, so keeping `table` here is merely
 * conservative (it costs a little coverage, exactly as excluding `bulletList`
 * would); a same-width pair genuinely merges and must stay excluded. The
 * split half is pinned by name in `markdown-roundtrip-fidelity.test.ts`.
 */
function hasGreedyAdjacency(node: DocNode | BlockLevelNode | ListItemNode): boolean {
  const greedy = new Set<string>(['blockquote', 'table', 'orderedList'])
  const children = (node.content ?? []) as readonly BlockLevelNode[]
  for (let i = 1; i < children.length; i++) {
    const prev = children[i - 1] as BlockLevelNode
    const cur = children[i] as BlockLevelNode
    if (prev.type === cur.type && greedy.has(cur.type)) return true
  }
  return children.some((c) => typeof c === 'object' && 'content' in c && hasGreedyAdjacency(c))
}

// -- Seeds: the fixed round-trip audit shapes ----------------------------------

const ULID = '01HZ00000000000000000BLOCK'

/**
 * Finding shapes whose serialization is already a strict fixpoint. New seeds go in
 * issue-number order, each under a comment naming its issue.
 */
const FIXPOINT_SEEDS: readonly DocNode[] = [
  // #2412: hardBreak inside a table cell (degrades to a space, table stays intact)
  doc(
    table(
      tableRow(
        tableHeader(paragraph(text('a'), hardBreak(), text('b'))),
        tableHeader(paragraph(text('h2'))),
      ),
      tableRow(tableCell(paragraph(text('c'))), tableCell(paragraph(text('d')))),
    ),
  ),
  // #2413: math_inline immediately followed by digit text (currency-closer seam)
  doc(paragraph(mathInline('x'), text('5 apples'))),
  // #2414: hardBreak inside a heading
  doc(heading(2, text('line one'), hardBreak(), text('line two'))),
  // #2415: hardBreak inside a task paragraph
  doc(task('TODO', text('buy milk'), hardBreak(), text('and eggs'))),
  // #2416: cross-node `$` seam (node-final literal `$` before a marked node)
  doc(paragraph(text('Prices: 5$'), bold('or 10$'))),
  // #2417: math_inline latex containing `$` and edge whitespace
  doc(paragraph(mathInline('a$b'), text(' and '), mathInline(' x '))),
  // #2418: literal ((ULID)) text alongside a live block_ref
  doc(paragraph(text(`see ((${ULID})) here `), blockRef(ULID))),
  // #2419: adjacent sibling blockquotes (doc merges; the STRING is already stable)
  doc(blockquote(paragraph(text('first quote'))), blockquote(paragraph(text('second quote')))),
  // #2420: task paragraph as first child of a listItem (`- - [ ]`)
  doc(bulletList(listItem(task('TODO', text('buy milk'))), listItem(paragraph(text('plain'))))),
  // #4019: a list followed by a sibling paragraph whose text starts with a
  // SPACE. `- \\` + `\n` + ` a` — the item text is an escaped backslash, so the
  // trailing run is even and the next line is not a hard-break continuation
  // either. The one-space line must stay a sibling paragraph; the parser used
  // to absorb any non-zero indent as nested item content and re-emit it at the
  // two-space nest indent. Both the one-space form and its two-space twin
  // (genuinely nested content) are pinned as strings in
  // `markdown-serializer.test.ts`.
  doc(bulletList(listItem(paragraph(text('\\')))), paragraph(text(' a'))),
  // #4019, the two-space twin: the paragraph IS nested content of the item
  doc(bulletList(listItem(paragraph(text('\\')), paragraph(text('a'))))),
  // #4019, the marker-indent twin (found by fuzzing the same adjacency): a
  // paragraph indented past the parser's 3-space marker tolerance can come back
  // DEDENTED into that tolerance, so the leading marker must be escaped at
  // every indent, not only at 0-3. As a SIBLING of the list the paragraph is no
  // longer absorbed at all (#4071 defuses the indent), but the dedent is still
  // real for a paragraph that is genuinely the item's nested content — the
  // second seed — so the widened escape is still what keeps both stable.
  doc(bulletList(listItem(paragraph(text('a')))), paragraph(text('     - [x] a'))),
  doc(bulletList(listItem(paragraph(text('a')), paragraph(text('     - [x] a'))))),
  // #4049: the same adjacency with a leading `_`. Nested inside the item (the
  // second seed) the text is re-emitted dedented, which moves the `_` from
  // "preceded by a space" to the start of the text node. The inline-escape
  // verdict must not notice; it keys on WORD-ness alone, and a space and a
  // string edge are equally not-a-word.
  doc(bulletList(listItem(paragraph(text('a')))), paragraph(text('  _ '))),
  doc(bulletList(listItem(paragraph(text('a')), paragraph(text('  _ '))))),
  // #4049, its tab twin, from the same sweep.
  doc(bulletList(listItem(paragraph(text('a')))), paragraph(text('  _\t'))),
  // #4049, the table-cell arm found by the post-fix sweep: a cell TRIMS its
  // edge whitespace, so `_ ` comes back as `_`; and a hardBreak inside a cell
  // degrades to a space, so `text('_') · hardBreak · text('a')` comes back as
  // the single node `_ a`. Both move the `_`'s neighbours between "whitespace"
  // and "string edge", and neither may change the escape verdict.
  doc(table(tableRow(tableHeader(paragraph(text('_ ')))))),
  doc(
    table(
      tableRow(
        tableHeader(paragraph(text('a'))),
        tableHeader(paragraph(text('_'), hardBreak(), text('a'), hardBreak())),
      ),
    ),
  ),
  // #4053: adjacent BULLET lists merge like every greedy production, but
  // nothing renumbers, so the string is already a fixpoint. Pinned at both
  // levels because `hasGreedyAdjacency` deliberately leaves `bulletList` out of
  // the exclusion set and this is what justifies that.
  doc(bulletList(listItem(paragraph(text('a')))), bulletList(listItem(paragraph(text('b'))))),
  doc(
    bulletList(
      listItem(
        paragraph(text('p')),
        bulletList(listItem(paragraph(text('a')))),
        bulletList(listItem(paragraph(text('b')))),
      ),
    ),
  ),
  // #4071: a list, a sibling paragraph whose own text is indented a whole nest
  // level, and a SECOND list. Serializing normalizes the markers to column 0,
  // which drops the item's content column below the paragraph's indent — so
  // before the defuse the paragraph was swallowed on reparse, the two lists
  // fused into one and the second renumbered, on the SECOND pass only. Pinned
  // for both list kinds: the ordered pair is what renumbers, and the bullet
  // pair is what proves the fix is about the indent and not about numbering.
  doc(
    { type: 'orderedList', content: [listItem(paragraph(text('a')))] },
    paragraph(text('    - item')),
    { type: 'orderedList', content: [listItem(paragraph(text('b')))] },
  ),
  doc(
    bulletList(listItem(paragraph(text('a')))),
    paragraph(text('    > quoted')),
    bulletList(listItem(paragraph(text('b')))),
  ),
  // #4071/#4076, the tab arm of the same defuse: a paragraph whose LEADING
  // whitespace run holds a tab never comes back verbatim (the importer rewrites
  // such a run as the columns it occupies), so it must be escaped wherever it
  // sits — with no list in front of it, on a paragraph's CONTINUATION line, and
  // as a list item's non-first child. These shapes are only reachable because
  // `\<tab>` decodes; leaving them unescaped would have traded one
  // second-pass convergence for another.
  doc(paragraph(text('\tx'))),
  doc(paragraph(text('a')), paragraph(text('\tx'))),
  doc(paragraph(text('a'), hardBreak(), text('\tb'))),
  doc(bulletList(listItem(paragraph(text('a')), paragraph(text('\tx'))))),
  // #5160 D2: a hardBreak is a bare `\n`, so every line of a paragraph is a
  // line the block parser dispatches, and two sibling paragraphs need a blank
  // line between them. The break at a paragraph's edge, or doubled, keeps the
  // legacy marker so no line of the paragraph is empty.
  doc(paragraph(text('a'), hardBreak(), text('b'))),
  doc(paragraph(text('a')), paragraph(text('b'))),
  doc(paragraph(text('a'), hardBreak(), text('- b'))),
  doc(paragraph(text('a'), hardBreak(), text('# b'))),
  doc(paragraph(text('a'), hardBreak(), text('b', [{ type: 'italic' }]))),
  doc(paragraph(text('a'), hardBreak(), text(' b', [{ type: 'italic' }]))),
  doc(paragraph(hardBreak(), text('a'))),
  doc(paragraph(text('a'), hardBreak())),
  doc(paragraph(text('a'), hardBreak(), hardBreak(), text('b'))),
  doc(blockquote(paragraph(text('a')), paragraph(text('b')))),
  doc(bulletList(listItem(paragraph(text('p')), paragraph(text('a')), paragraph(text('b'))))),
  // #6033: a literal `^^` that could pair, escaped so the backend does not
  // read it as Logseq's highlight: mid-line, at a trimmed line's start, across
  // a mark's seam and in a cell.
  doc(paragraph(text('a ^^b^^ c'))),
  doc(paragraph(text('^^b'), hardBreak(), text('  ^^c^^'))),
  doc(paragraph(text('^^'), bold('x'), text('^^'))),
  doc(table(tableRow(tableHeader(paragraph(text('^^a^^')))))),
  // #6033: a `~~~` fence and a `***` / `___` rule are blocks, so a paragraph
  // of that text, a dash run trailing whitespace, and code holding a tilde
  // fence must come back as written.
  doc(paragraph(text('~~~'))),
  doc(paragraph(text('a'), hardBreak(), text('~~~js'))),
  doc(paragraph(text('***'))),
  doc(paragraph(text('___'))),
  doc(paragraph(text('--- '))),
  doc(paragraph(text('a'), hardBreak(), text('---\u00A0'))),
  doc(codeBlock('~~~\nx\n~~~')),
  doc(paragraph(text('a')), horizontalRule(), paragraph(text('b'))),
  // #6033: a callout's `-` / `+` fold marker follows its type, which may be
  // hyphenated, and a title opening with `-` after the space stays title text.
  doc({
    type: 'blockquote',
    attrs: { calloutType: 'faq', calloutFold: '-' },
    content: [paragraph(text('t'))],
  }),
  doc({
    type: 'blockquote',
    attrs: { calloutType: 'my-type', calloutFold: '+' },
    content: [paragraph(text('t'))],
  }),
  doc({
    type: 'blockquote',
    attrs: { calloutType: 'faq', calloutFold: '-' },
    content: [paragraph(text('Why?'), hardBreak(), text('Because.'))],
  }),
  doc({ type: 'blockquote', attrs: { calloutType: 'faq', calloutFold: '-' } }),
  doc({ type: 'blockquote', attrs: { calloutType: 'note' }, content: [paragraph(text('-x'))] }),
  // #6033: a footnote reference, the literal text that reads as one, definition
  // blocks, a reference inside bold, and a `(` after a reference, which would
  // otherwise read as a link.
  doc(paragraph(footnoteRef('1'))),
  doc(paragraph(text('[^1]'))),
  doc(paragraph(footnoteRef('a-b'), text(': x'))),
  doc(paragraph(bold('a '), footnoteRef('1'), bold(' b'))),
  doc(paragraph(footnoteRef('note'), text(': see '), bold('this'), text(' and [^1]'))),
  doc(paragraph(footnoteRef('1'), text('(x)'))),
  // #6277: a header-only aligned table, whose delimiter is all it has after the header.
  doc(table(tableRow(aligned('right', tableHeader(paragraph(text('a'))))))),
  // #6530: a link's and an image's title, with the `"` and `\` its `"…"` form escapes.
  doc(
    paragraph(
      text('t', [{ type: 'link', attrs: { href: 'https://x.com', title: 'say "hi" a\\' } }]),
      { type: 'image', attrs: { alt: 'i', src: 'p.png', title: 'b\\' } },
    ),
  ),
]

/** Shapes that normalize (string changes once) before becoming stable. */
const CONVERGENCE_SEEDS: readonly DocNode[] = [
  // adjacent sibling tables: the absorbed table's header becomes a data row
  // and its separator becomes a literal (escaped) `---` data row (#3274)
  doc(
    table(tableRow(tableHeader(paragraph(text('a'))))),
    table(tableRow(tableHeader(paragraph(text('b'))))),
  ),
  // adjacent ordered lists: items renumber into one list
  doc(
    { type: 'orderedList', content: [listItem(paragraph(text('a')))] },
    { type: 'orderedList', content: [listItem(paragraph(text('b')))] },
  ),
  // #4053: the same renumbering one level down, inside a blockquote —
  // `> 1. a` / `> 1. b` → `> 1. a` / `> 2. b`. The top-level-only exclusion let
  // this shape into the strict-fixpoint property; it belongs here.
  doc(
    blockquote(
      { type: 'orderedList', content: [listItem(paragraph(text('a')))] },
      { type: 'orderedList', content: [listItem(paragraph(text('b')))] },
    ),
  ),
  // …and inside a list item, the other container the recursion reaches.
  doc(
    bulletList(
      listItem(
        paragraph(text('p')),
        { type: 'orderedList', content: [listItem(paragraph(text('a')))] },
        { type: 'orderedList', content: [listItem(paragraph(text('b')))] },
      ),
    ),
  ),
]

// -- Properties ---------------------------------------------------------------

describe('property: serialize→parse→serialize is a strict fixpoint', () => {
  it('the first serialize of any generated doc is byte-identical after a reparse', () => {
    fc.assert(
      fc.property(
        arbDoc.filter((d) => !hasGreedyAdjacency(d)),
        (d) => {
          const md1 = serialize(d)
          const md2 = serialize(parse(md1))
          expect(md2).toBe(md1)
        },
      ),
      {
        numRuns: NUM_RUNS,
        examples: FIXPOINT_SEEDS.map((d) => [d] as [DocNode]),
      },
    )
  })
})

describe('property: one parse pass reaches the canonical fixed point', () => {
  // Docs WITH greedy same-type adjacency are allowed here: the sibling merge
  // may rewrite the string once (absorbed table row escaping, ordered renumbering),
  // after which serialize∘parse must be byte-stable forever.
  it('serialize(parse(·)) converges after at most one normalization pass', () => {
    fc.assert(
      fc.property(arbDoc, (d) => {
        const md1 = serialize(d)
        const md2 = serialize(parse(md1))
        const md3 = serialize(parse(md2))
        expect(md3).toBe(md2)
      }),
      {
        numRuns: NUM_RUNS,
        examples: [...FIXPOINT_SEEDS, ...CONVERGENCE_SEEDS].map((d) => [d] as [DocNode]),
      },
    )
  })
})

describe('property: structural round-trip for the fixed audit shapes', () => {
  // The generated-doc properties above assert the STRING invariant; the fixed
  // audit shapes additionally guarantee full doc identity (or the pinned
  // canonical normalization) — kept here as explicit generative seeds so a
  // future serializer change re-runs them under the same roof.
  it.each(FIXPOINT_SEEDS.map((d, i) => [i, d] as const))(
    'seed[%i] parse(serialize(doc)) re-serializes byte-identically',
    (_i, d) => {
      const md = serialize(d)
      expect(serialize(parse(md))).toBe(md)
    },
  )
})

describe('#6277 a table keeps its GFM column alignment', () => {
  const ALIGNED = '| a | b | c | d |\n| :--- | ---: | :---: | --- |\n| 1 | 2 | 3 | 4 |'

  it('a stored aligned table re-serializes byte-identically', () => {
    expect(serialize(parse(ALIGNED))).toBe(ALIGNED)
  })

  it('the short delimiter forms converge on the canonical one in one pass', () => {
    expect(serialize(parse('| a | b | c | d |\n|:-|-:|:-:|-|\n| 1 | 2 | 3 | 4 |'))).toBe(ALIGNED)
  })

  it('an aligned table doc reads back as itself', () => {
    const d = doc(
      table(
        tableRow(
          aligned('left', tableHeader(paragraph(text('a')))),
          tableHeader(paragraph(text('b'))),
        ),
        tableRow(aligned('left', tableCell(paragraph(text('1')))), tableCell(paragraph(text('2')))),
      ),
    )
    expect(parse(serialize(d))).toEqual(d)
  })
})

describe('#6277 C3 an edit writes back the stored form', () => {
  it.each([
    ['a heading that starts with an ordinal', '### 1. Clean up'],
    ['a heading that starts with a dash', '### - x'],
    ['a heading that starts with a plus', '### + x'],
    ['a heading that starts with a quote marker', '### > x'],
    ['a heading that starts with a hash', '## # x'],
  ])('%s', (_name, md) => {
    expect(serialize(parse(md))).toBe(md)
  })
})

// -- #4053: the exclusion predicate itself ------------------------------------
/**
 * An exclusion that silently stops covering what it names is the expensive
 * failure mode: the property keeps passing until a generator grows an arm that
 * reaches the uncovered shape, and then it reddens on a random seed for a
 * reason that is a known, accepted normalization. So the predicate is asserted
 * directly, not only through the properties it filters.
 */
describe('#4053 hasGreedyAdjacency excludes nested adjacency, not just top-level', () => {
  const ol = (t: string): BlockLevelNode => ({
    type: 'orderedList',
    content: [listItem(paragraph(text(t)))],
  })

  it('excludes adjacent ordered lists at the top level', () => {
    expect(hasGreedyAdjacency(doc(ol('a'), ol('b')))).toBe(true)
  })

  it('excludes adjacent ordered lists inside a blockquote', () => {
    expect(hasGreedyAdjacency(doc(blockquote(ol('a'), ol('b'))))).toBe(true)
  })

  it('excludes adjacent ordered lists inside a list item', () => {
    expect(
      hasGreedyAdjacency(doc(bulletList(listItem(paragraph(text('p')), ol('a'), ol('b'))))),
    ).toBe(true)
  })

  it('excludes adjacent tables inside a list item', () => {
    const t = table(tableRow(tableHeader(paragraph(text('a')))))
    expect(hasGreedyAdjacency(doc(bulletList(listItem(paragraph(text('p')), t, t))))).toBe(true)
  })

  it('does NOT exclude adjacent bullet lists (they merge without renumbering)', () => {
    const ul = (t: string): BlockLevelNode => ({
      type: 'bulletList',
      content: [listItem(paragraph(text(t)))],
    })
    expect(hasGreedyAdjacency(doc(ul('a'), ul('b')))).toBe(false)
    expect(
      hasGreedyAdjacency(doc(bulletList(listItem(paragraph(text('p')), ul('a'), ul('b'))))),
    ).toBe(false)
  })

  it('does NOT exclude non-adjacent or mixed greedy siblings', () => {
    expect(hasGreedyAdjacency(doc(ol('a'), paragraph(text('x')), ol('b')))).toBe(false)
    expect(hasGreedyAdjacency(doc(blockquote(paragraph(text('a')), paragraph(text('b')))))).toBe(
      false,
    )
  })

  it('the nested renumbering it now catches really is not a fixpoint', () => {
    const md1 = serialize(doc(blockquote(ol('a'), ol('b'))))
    expect(md1).toBe('> 1. a\n> 1. b')
    expect(serialize(parse(md1))).toBe('> 1. a\n> 2. b')
  })
})

// -- #4019: the marker-indent / nesting instrument ----------------------------
/**
 * The generators that discriminated the #4019 fix, committed so the evidence is
 * reproducible by a reviewer and re-run by CI against future changes.
 *
 * The properties above fuzz DOCUMENTS at one nesting level over our own output.
 * The fix #4019 landed is about the two places that is not enough:
 *
 *  - the serializer's leading-marker escape must be strictly WIDER than the
 *    parser's marker-indent tolerance, because a paragraph nested in a list
 *    item is emitted indented and re-parsed dedented by the item's content
 *    column — so marker-ness has to be invariant under that dedent at every
 *    depth, not just at depth 1 (P2), and
 *  - `collectListItem`'s dedent must be the exact inverse of `indentLines` for
 *    heterogeneous item children and deep structures (P1), including for
 *    FOREIGN indentation the exporter never emits (P3: tabs, CRLF, 0-8-space
 *    nesting steps, nested blockquotes).
 *
 * All three ran at a fixed seed with a named `hasKnownIssue4049Drift`
 * exclusion while #4049 was open. #4049 is fixed — the serializer's `_` escape
 * verdict now keys on word-ness alone and so survives every dedent, trim and
 * node-coalescing the round trip performs (`underscoreNeedsEscape`) — so the
 * exclusion is GONE: 10 × 20 000 runs across distinct random seeds produced no
 * underscore drift in either property file. The seed pin that outlived that
 * exclusion is gone too, now that its three unrelated violations are fixed
 * (see the unseeded note at the top of the file).
 */

/**
 * Runs per nesting property. Sized by mutation, not by feel: with the
 * parse/serialize pair broken one way at a time (CRLF split, tab columns, the
 * marker-escape width at indent 3 for `-` and for `1.`, the straddling-tab
 * dedent, the item-continuation indent, blank lines inside an indented item),
 * the dedicated property for each mutant failed within 550 runs in every one
 * of six random-seed trials; the slowest were the two marker-escape widths in
 * the marker-like-paragraph property. 1 000 keeps about twice that headroom.
 * The one rarer mutant (the two-space-led paragraph after a list in
 * `needsWhitespaceDefuse`) is also pinned deterministically by the #4049
 * fixpoint repro in `markdown-serializer.test.ts`. Cost is linear in the count;
 * `SWEEP_RUNS` (see `NUM_RUNS`) raises it for the by-hand sweep.
 */
const NESTING_NUM_RUNS = Number(process.env['SWEEP_RUNS'] ?? 1000)

// -- P1: deep, heterogeneous list structures ---------------------------------

/** Deepest list nesting generated. The serializer indents one level per step. */
const MAX_GENERATED_LIST_DEPTH = 4

/**
 * A list item's NON-leading children — the "heterogeneous item children" arm.
 * A list item is not just "paragraph + sub-list": the serializer indents every
 * non-leading child by one `LIST_NEST_INDENT`, and the parser must dedent each
 * back by exactly one content column whatever its kind. Code blocks and
 * blockquotes are the interesting ones: their own productions are anchored at
 * column 0, so they can only survive the round trip if the dedent restores that
 * column exactly.
 */
function arbListItemChild(depth: number): fc.Arbitrary<BlockLevelNode> {
  const kinds: fc.Arbitrary<BlockLevelNode>[] = [arbPlainParagraph, arbCodeBlock, arbBlockquote]
  if (depth < MAX_GENERATED_LIST_DEPTH) kinds.push(arbNestedList(depth + 1))
  return fc.oneof(...kinds)
}

/** A bullet/ordered list whose items carry heterogeneous children, to `depth`. */
function arbNestedList(depth: number): fc.Arbitrary<BlockLevelNode> {
  const arbItem: fc.Arbitrary<ListItemNode> = fc
    .tuple(
      arbParagraph,
      fc.array(arbListItemChild(depth), { minLength: 0, maxLength: depth === 1 ? 2 : 1 }),
    )
    .map(([lead, rest]) => ({ type: 'listItem' as const, content: [lead, ...rest] }))
  return fc
    .tuple(fc.boolean(), fc.array(arbItem, { minLength: 1, maxLength: 2 }))
    .map(([ordered, items]) => ({
      type: ordered ? ('orderedList' as const) : ('bulletList' as const),
      content: items,
    }))
}

const arbDeepListDoc: fc.Arbitrary<DocNode> = fc
  .array(arbNestedList(1), { minLength: 1, maxLength: 2 })
  .map((content) => ({ type: 'doc' as const, content }))
  // Adjacent ordered-list siblings merge and renumber (a one-pass
  // normalization, covered by the convergence property above), so they are not
  // strict fixpoints and belong to that property, not this one. This generator
  // is where a list item's children can BE adjacent greedy siblings, which is
  // why the exclusion has to recurse (#4053).
  .filter((d) => !hasGreedyAdjacency(d))

describe('property (#4019): deep, heterogeneous list nesting is a strict fixpoint', () => {
  it('a depth-4 list with mixed item children re-serializes byte-identically', () => {
    fc.assert(
      fc.property(arbDeepListDoc, (d) => {
        const md1 = serialize(d)
        expect(serialize(parse(md1))).toBe(md1)
      }),
      { numRuns: NESTING_NUM_RUNS },
    )
  })
})

// -- P2: marker-ness is invariant under the item dedent ----------------------

/** The three leading list markers, at every indent from 0 to past the tolerance. */
const arbMarkerLikeText: fc.Arbitrary<string> = fc
  .tuple(
    fc.integer({ min: 0, max: 7 }),
    fc.constantFrom('- ', '* ', '1. ', '7. ', '- [ ] ', '- [x] ', '- [/] '),
    fc.constantFrom('x', 'a b', 'y1'),
  )
  .map(([indent, marker, body]) => `${' '.repeat(indent)}${marker}${body}`)

/**
 * A paragraph whose literal TEXT looks like a list marker, buried at a random
 * depth in a list. This is the shape the fix is about: it is emitted indented
 * by `depth` levels and re-parsed dedented one level per recursion step, so an
 * indent too deep to be a marker on the way out can land inside the parser's
 * tolerance on the way back in. It must come back a PARAGRAPH — structural
 * identity, not merely a stable string.
 */
const arbBuriedMarkerDoc: fc.Arbitrary<DocNode> = fc
  .tuple(arbMarkerLikeText, fc.integer({ min: 0, max: MAX_GENERATED_LIST_DEPTH }))
  .map(([markerText, depth]) => {
    let node: BlockLevelNode = { type: 'paragraph', content: [{ type: 'text', text: markerText }] }
    for (let i = 0; i < depth; i++) {
      node = {
        type: 'bulletList',
        content: [
          {
            type: 'listItem',
            content: [{ type: 'paragraph', content: [{ type: 'text', text: 'p' }] }, node],
          },
        ],
      }
    }
    return { type: 'doc' as const, content: [node] }
  })

describe('property (#4019): a marker-like paragraph never resurrects as a list', () => {
  it('survives as a paragraph at every indent and nesting depth', () => {
    fc.assert(
      fc.property(arbBuriedMarkerDoc, (d) => {
        const md = serialize(d)
        expect(parse(md)).toEqual(d)
        expect(serialize(parse(md))).toBe(md)
      }),
      { numRuns: NESTING_NUM_RUNS },
    )
  })
})

// -- P3: foreign markdown import converges in one pass ------------------------

/**
 * Markdown as a FOREIGN tool writes it, which is where the marker-indent
 * tolerance earns its keep — indentation our own exporter never emits (tabs,
 * 4- and 8-space nesting steps), CRLF line endings, and blockquote nesting
 * around all of it. Import is allowed to NORMALIZE such a document once (that
 * is what canonical storage means); it must then be a fixed point forever, or
 * every open/close cycle rewrites the user's content.
 *
 * The alphabet is deliberately narrow — the inline grammar is fuzzed by the
 * properties above; what is under test here is line SHAPE.
 */
const arbForeignLine: fc.Arbitrary<string> = fc
  .tuple(
    fc.constantFrom('', ' ', '  ', '   ', '    ', '      ', '        ', '\t', '\t\t'),
    fc.constantFrom('', '> ', '> > ', '> > > '),
    fc.constantFrom(
      '- item',
      '* item',
      '+ item',
      '1. item',
      '3. item',
      '- [ ] task',
      '- [x] task',
      'plain text',
      // #5160 D2: a second plain line is a hard-break continuation of the
      // first, and the legacy marker form still reads as one.
      'second line',
      'marked line\\',
      '# heading',
      '> quote',
      '```',
      'a | b',
      '---',
      '',
    ),
  )
  .map(([indent, quote, body]) => `${quote}${indent}${body}`)

const arbForeignLines: fc.Arbitrary<readonly string[]> = fc.array(arbForeignLine, {
  minLength: 1,
  maxLength: 8,
})

const arbForeignMarkdown: fc.Arbitrary<string> = fc
  .tuple(arbForeignLines, fc.constantFrom('\n', '\r\n'))
  .map(([lines, eol]) => lines.join(eol))

describe('property (#4019): foreign markdown import converges in one pass', () => {
  it('serialize(parse(·)) is a fixed point after the first normalization', () => {
    fc.assert(
      fc.property(arbForeignMarkdown, (md) => {
        const md1 = serialize(parse(md))
        const md2 = serialize(parse(md1))
        expect(md2).toBe(md1)
      }),
      { numRuns: NESTING_NUM_RUNS },
    )
  })
})

// -- P4: the line ending is not part of the document (#4051) ------------------
// The property above asserts only that a CRLF document CONVERGES; convergence
// is satisfied by converging on the wrong document, which is exactly what a
// `\r` left on the end of a line did (every `^…$` production missed, and the
// `\r` stored inside the text node). The claim that actually needs pinning is
// stronger and structural: the line ending carries no meaning at all.

describe('property (#4051): a CRLF document parses as its LF twin', () => {
  it('is structurally identical, and stores no CR', () => {
    fc.assert(
      fc.property(arbForeignLines, (lines) => {
        const lf = lines.join('\n')
        const parsed = parse(lf.replaceAll('\n', '\r\n'))
        expect(parsed).toEqual(parse(lf))
        // On the STORED CHARACTERS, not on the JSON encoding: in JSON the two
        // characters `\` + `r` are also how a literal backslash followed by
        // `r` in document text encodes, so a `stringify().not.toContain('\\r')`
        // check stops discriminating the day `arbForeignLine`'s alphabet gains
        // a backslash — passing for the wrong reason rather than failing.
        expect(allStoredText(parsed).filter((t) => t.includes('\r'))).toEqual([])
      }),
      { numRuns: NESTING_NUM_RUNS },
    )
  })

  it('holds for a document whose last line has no newline to pair its CR with', () => {
    fc.assert(
      fc.property(arbForeignLines, (lines) => {
        const lf = lines.join('\n')
        expect(parse(`${lf.replaceAll('\n', '\r\n')}\r`)).toEqual(parse(lf))
      }),
      { numRuns: NESTING_NUM_RUNS },
    )
  })
})

// -- P5: a tab is a column, not a character (#4052) ---------------------------

/**
 * The same foreign lines, but indented with a single leading tab or with the
 * spaces that tab occupies. A tab at column 0 advances to column 4
 * (CommonMark §2.2), so the two must parse to the SAME document — that
 * equivalence is what makes a tab-nested sublist import as a sublist.
 *
 * Deliberately restricted to ONE leading tab, and to documents with no code
 * fence, because those are precisely the two places where our column
 * arithmetic is not the strict-CommonMark one and must not be claimed to be:
 *
 *  - a fence's CONTENT keeps its tabs verbatim (they are content, not
 *    indentation), so it is not equivalent to its space-expanded twin — that is
 *    the behaviour #4052 asks for, pinned by example in `markdown-parse.test`;
 *  - a SECOND tab is measured from the column the item dedent re-based to, not
 *    from the document column, so its stop can differ by `contentColumn % 4` —
 *    the approximation documented on `dedentColumns` and pinned by example.
 */
const arbTabIndentedPair: fc.Arbitrary<readonly [string, string]> = fc
  .array(fc.tuple(fc.boolean(), arbForeignLine), { minLength: 1, maxLength: 8 })
  .map((entries) => [
    entries.map(([tabbed, line]) => (tabbed ? `\t${line}` : line)).join('\n'),
    entries.map(([tabbed, line]) => (tabbed ? `    ${line}` : line)).join('\n'),
  ])

describe('property (#4052): a leading tab parses as the columns it occupies', () => {
  it('a tab-indented document parses as its 4-column twin', () => {
    fc.assert(
      fc.property(arbTabIndentedPair, ([tabbed, spaced]) => {
        fc.pre(!tabbed.includes('```'))
        expect(parse(tabbed)).toEqual(parse(spaced))
      }),
      { numRuns: NESTING_NUM_RUNS },
    )
  })

  it('and converges in one pass like any other foreign document', () => {
    fc.assert(
      fc.property(arbTabIndentedPair, ([tabbed]) => {
        const md1 = serialize(parse(tabbed))
        expect(serialize(parse(md1))).toBe(md1)
      }),
      { numRuns: NESTING_NUM_RUNS },
    )
  })
})

// -- #6033: footnote references among any inline nodes ------------------------

/** A footnote label: anything but whitespace, `[`, `]` and `\`, here the chars that mean something nearby. */
const arbFootnoteLabel: fc.Arbitrary<string> = fc
  .array(fc.constantFrom(...'ab1-_*`($|!^'.split('')), { minLength: 1, maxLength: 4 })
  .map((chars) => chars.join(''))

const arbInlineWithFootnotes: fc.Arbitrary<InlineNode[]> = fc
  .array(
    fc.oneof(
      { weight: 4, arbitrary: arbInlineNode },
      { weight: 2, arbitrary: arbFootnoteLabel.map((label) => footnoteRef(label)) },
    ),
    { minLength: 1, maxLength: 5 },
  )
  .map(mergeAdjacentSameMarkText)

const arbFootnoteBlock: fc.Arbitrary<BlockLevelNode> = fc.oneof(
  arbInlineWithFootnotes.map((content) => paragraph(...content)),
  arbInlineWithFootnotes.map((content) => table(tableRow(tableHeader(paragraph(...content))))),
  arbInlineWithFootnotes.map((content) => bulletList(listItem(paragraph(...content)))),
)

describe('property (#6033): footnote references round-trip among any inline nodes', () => {
  it('the first serialize is byte-identical after a reparse', () => {
    fc.assert(
      fc.property(
        fc
          .array(arbFootnoteBlock, { minLength: 1, maxLength: 2 })
          .map((content): DocNode => ({ type: 'doc', content }))
          .filter((d) => !hasGreedyAdjacency(d)),
        (d) => {
          const md1 = serialize(d)
          expect(serialize(parse(md1))).toBe(md1)
        },
      ),
      { numRuns: NUM_RUNS },
    )
  })
})
