/**
 * Clipboard-HTML → Agaric-Markdown blocks (MVP), written as Document text.
 *
 * Pasting from a web page (or another rich editor) puts an HTML fragment on the
 * clipboard under `text/html`. This module walks that fragment into one
 * {@link OutlineBlock} per block-level element, each with its nesting depth and,
 * for a list item, its marker and checkbox, then writes them as the Document
 * text a copy writes ({@link outlineToDocument}), which `pasteBlocks` sends as
 * `{ kind: 'text' }`. The backend reads it as it reads any pasted text, so a
 * pasted `<ul>` / `<ol>` item is a bulleted or numbered block with its
 * `listStyle`, and a heading owns nothing.
 *
 * The walk is deliberately a DOM walk rather than a single `turndown(html)`
 * call: the block STRUCTURE (which block, how deeply nested, which list) is the
 * walk's, and Turndown renders only each element's INLINE content
 * (bold/italic/code/strike/links).
 *
 * MVP scope: headings (`h1`–`h6`), paragraphs, lists (`ul`/`ol`, incl.
 * nesting), links, and the `bold`/`italic`/`code`/`strike` inline marks.
 *
 * Also: `<table>` → a GFM pipe table block; `<pre>`/`<pre><code>`
 * → a fenced ```` ``` ```` code block (carrying a `language-xxx` language);
 * `<img>` → `![alt](src)` (src http(s)-clamped, else dropped); `<blockquote>`
 * → `>`-prefixed lines (the parser's callout/blockquote construct); a `<ul>`
 * whose items hold `<input type=checkbox>` → `- [ ]` / `- [x]` task blocks.
 *
 * Tables and code fences are MULTI-LINE markdown but each stays ONE block (the
 * parser builds a single `table` / `codeBlock` node from the multi-line
 * string); the Document writer keeps a block's lines together. Any other
 * element is descended into where it holds blocks, and is inline content where
 * it does not.
 *
 * Security: the HTML is UNTRUSTED and there is no sanitizer in the paste path,
 * so the Turndown instance must be built via {@link createInlineTurndown},
 * which strips `script`/`style`/`noscript` and clamps link hrefs to http(s).
 * Image `src` is clamped here via the SAME {@link isValidHttpUrl} — a
 * `javascript:`/`data:` image src is dropped rather than emitted.
 */

import { normalizeClipboardHtml } from '@/editor/clipboard-html'
import { isValidHttpUrl } from '@/editor/extensions/external-link'
import { tableDelimiterCell } from '@/editor/markdown-common'
import { DocumentLayout, pushDocumentLines } from '@/editor/source-buffer-document'
import type { TableCellAlign } from '@/editor/types'
import { TASK_STATE_TO_MARKER } from '@/lib/task-states'

/**
 * Converts one element's INLINE content to single-line Agaric markdown
 * (bold/italic/code/strike/links). Injected so the DOM walk stays free of a
 * hard Turndown dependency and is unit-testable with a real configured
 * instance. Implemented by {@link createInlineTurndown} over `service.turndown`.
 */
export type InlineToMarkdown = (el: Element) => string

/** A block produced by the walk: its markdown content, nesting depth and list marker. */
export interface OutlineBlock {
  /** Agaric markdown, with no list marker or checkbox. */
  content: string
  /** 0 = top-level paste block; each nested list level adds one. */
  depth: number
  /** A list item's marker, `- ` or `N. `; a task item's is `- `. */
  listMarker?: string
  /** A task list item's state, from its checkbox. */
  todoState?: 'TODO' | 'DONE'
}

/** The block as one line of Markdown: its list marker and checkbox, then its content. */
export function outlineLine(block: OutlineBlock): string {
  const checkbox = block.todoState ? `[${TASK_STATE_TO_MARKER[block.todoState]}] ` : ''
  return `${block.listMarker ?? ''}${checkbox}${block.content}`
}

const HEADING_TAGS = new Set(['H1', 'H2', 'H3', 'H4', 'H5', 'H6'])
const BLOCK_CONTAINER_TAGS = new Set(['DIV', 'SECTION', 'ARTICLE', 'MAIN', 'BODY', 'HTML'])
/** What makes an element not listed here a wrapper of blocks rather than inline content. */
const BLOCK_SELECTOR = [
  ...HEADING_TAGS,
  ...BLOCK_CONTAINER_TAGS,
  'P',
  'UL',
  'OL',
  'TABLE',
  'PRE',
  'BLOCKQUOTE',
  'HR',
].join(',')
/**
 * Executable / presentational elements whose CONTENT must never leak into a
 * block (untrusted HTML). Dropped in the DOM walk itself — `el.innerHTML` of a
 * `<script>` is bare text by the time Turndown sees it, so Turndown's own
 * `.remove(...)` (which matches the element, not its text) cannot catch these.
 */
const DROP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT'])

/** Collapse runs of whitespace (incl. newlines from the source HTML) to single spaces. */
function squashWhitespace(s: string): string {
  return s.replace(/\s+/g, ' ').trim()
}

/** `el`'s inline content, a line for each its line breaks make. */
function inlineLines(el: Element, inline: InlineToMarkdown): string {
  return inline(el)
    .split('\n')
    .map(squashWhitespace)
    .filter((line) => line !== '')
    .join('\n')
}

/**
 * Escape a table cell's inline markdown so a literal `|` inside the cell is not
 * read as a column separator (the parser unescapes `\|` → `|` per cell). Also
 * collapses whitespace so a multi-line cell stays on its single table row.
 *
 * Backslash is escaped FIRST (`\` → `\\`), before the pipe escape introduces
 * its own backslashes: otherwise a literal trailing `\` in the cell content
 * would escape the following column-delimiter `|` and silently merge two cells
 * (the parser's `splitRowOnUnescapedPipes` treats `\x` as a verbatim pair).
 * Escaping it first turns it into `\\` — a verbatim pair the splitter consumes
 * without shielding the real separator. The parser only unescapes `\|` (not
 * `\\`), so a literal backslash renders as `\\`; that fidelity nit is
 * acceptable for the rare case of a backslash inside a pasted table cell, and
 * is far better than dropping a column boundary.
 */
function escapeTableCell(s: string): string {
  return squashWhitespace(s).replace(/\\/g, '\\\\').replace(/\|/g, '\\|')
}

/** A cell's column alignment (#6277), from `text-align` or the legacy `align` attribute. */
function cellAlign(cell: Element): TableCellAlign | null {
  const value = (
    (cell as HTMLElement).style?.textAlign ||
    cell.getAttribute('align') ||
    ''
  ).toLowerCase()
  return value === 'left' || value === 'right' || value === 'center' ? value : null
}

/**
 * Emit a GFM pipe table block from a `<table>`. One `OutlineBlock`
 * whose content is the multi-line ` | a | b |\n| --- | --- |\n| 1 | 2 | ` form
 * the parser's {@link parseTable} accepts: the first row is the header, the
 * `--- ` separator row is required (and skipped by the parser), data rows
 * follow. Cells render their INLINE content via `inline` (bold/links/…). A
 * table with no cell rows contributes nothing.
 */
function walkTable(
  table: Element,
  depth: number,
  inline: InlineToMarkdown,
  out: OutlineBlock[],
): void {
  const rows = Array.from(table.querySelectorAll('tr'))
  const matrix: string[][] = []
  // A column's alignment is its first cell's that has one, as `serializeTable` reads it.
  const aligns: (TableCellAlign | null)[] = []
  for (const row of rows) {
    const cells = Array.from(row.children).filter((c) => c.tagName === 'TD' || c.tagName === 'TH')
    if (cells.length === 0) continue
    for (const [i, cell] of cells.entries()) aligns[i] ??= cellAlign(cell)
    matrix.push(cells.map((c) => escapeTableCell(inline(c))))
  }
  if (matrix.length === 0) return

  const columnCount = matrix.reduce((max, r) => Math.max(max, r.length), 0)
  const toRow = (cells: string[]): string => {
    const padded = Array.from({ length: columnCount }, (_, i) => cells[i] ?? '')
    return `| ${padded.join(' | ')} |`
  }
  const lines: string[] = [toRow(matrix[0] as string[])]
  lines.push(
    `| ${Array.from({ length: columnCount }, (_, i) => tableDelimiterCell(aligns[i])).join(' | ')} |`,
  )
  for (let r = 1; r < matrix.length; r++) lines.push(toRow(matrix[r] as string[]))

  out.push({ content: lines.join('\n'), depth })
}

/**
 * Emit a fenced code block from a `<pre>`. Carries the language from a
 * `language-xxx` class on the `<pre>` or its inner `<code>`. The code text is
 * taken RAW from `textContent` (no inline conversion — a code block is opaque),
 * and the fence length grows past any backtick run inside the code so the block
 * cannot be closed early (CommonMark variable-length fence; the parser accepts
 * 3+ backticks). One block; empty code contributes nothing.
 */
function walkPre(pre: Element, depth: number, out: OutlineBlock[]): void {
  const codeEl = pre.querySelector('code') ?? pre
  const language = extractCodeLanguage(pre) ?? extractCodeLanguage(codeEl)
  // `textContent` preserves the source newlines (unlike the whitespace-squashing
  // inline path). Trim only a single trailing newline (common in `<pre>`).
  const raw = codeEl.textContent ?? ''
  const code = raw.replace(/\n$/, '')
  if (code.length === 0) return

  // Grow the fence past the longest backtick run in the code so it can't close
  // the block prematurely (min 3 per the parser).
  let longest = 0
  for (const run of code.match(/`+/g) ?? []) longest = Math.max(longest, run.length)
  const fence = '`'.repeat(Math.max(3, longest + 1))
  const open = language ? `${fence}${language}` : fence
  out.push({ content: `${open}\n${code}\n${fence}`, depth })
}

/** Read a `language-xxx` / `lang-xxx` class and return `xxx` (parser-safe chars only). */
function extractCodeLanguage(el: Element): string | null {
  for (const cls of Array.from(el.classList)) {
    const m = cls.match(/^(?:language|lang)-(.+)$/)
    if (m && /^[a-zA-Z0-9_+\-#.]+$/.test(m[1] as string)) return m[1] as string
  }
  return null
}

/**
 * Emit an image as `![alt](src)` with the `src` clamped to http(s)
 * via the SAME {@link isValidHttpUrl} the link path uses — a `javascript:` /
 * `data:` / other-scheme (or empty) src is DROPPED (returns false, no block).
 * The alt is whitespace-squashed; `]`/`\` in the alt are escaped so the
 * `![…](…)` shape round-trips through the parser's `unescapeImageAlt`.
 */
function imageMarkdown(img: Element): string | null {
  const src = img.getAttribute('src') ?? ''
  if (!isValidHttpUrl(src)) return null
  const alt = squashWhitespace(img.getAttribute('alt') ?? '').replace(/([\\\]])/g, '\\$1')
  return `![${alt}](${src})`
}

/**
 * Emit a blockquote as `>`-prefixed lines. The quote's block children
 * each become one `>` line (paragraphs / list items flattened to their inline
 * markdown); the parser's {@link parseBlockquote} rebuilds the blockquote node
 * from the consecutive `> ` lines. One block; an empty quote contributes
 * nothing.
 */
function walkBlockquote(
  quote: Element,
  depth: number,
  inline: InlineToMarkdown,
  out: OutlineBlock[],
): void {
  // Reuse the block walk to split the quote into its constituent lines, then
  // prefix each with `> `. Nested depth inside the quote is flattened (the
  // blockquote is a single block here), so all inner lines sit at depth 0.
  const inner: OutlineBlock[] = []
  walkChildren(quote, 0, inline, inner)
  const lines = inner.flatMap((block) => outlineLine(block).split('\n'))
  if (lines.length === 0) {
    // No block children — fall back to the quote's own inline text.
    const text = squashWhitespace(inline(quote))
    if (text.length === 0) return
    lines.push(text)
  }
  const quoted = lines.map((l) => `> ${l}`).join('\n')
  out.push({ content: quoted, depth })
}

/**
 * Find the NEAREST nested lists inside an `<li>` — every `<ul>`/`<ol>` descendant
 * that is not itself nested inside another list under the same item, in document
 * order. Unlike `el.children`, this also reaches a list WRAPPED in a non-list
 * element (e.g. `<li><div><ul>…</ul></div></li>`, common in web exports), so the
 * recursion is symmetric with the `querySelectorAll('ul, ol')` removal that
 * strips nested lists from the item's own text. Without this, a wrapped nested
 * list is stripped from the text AND never recursed into — its items are lost
 * (the paste must be lossless).
 *
 * Each returned list is visited exactly once at the right (one-deeper) depth:
 * lists deeper inside a returned list are left for that list's own recursion.
 */
function nearestNestedLists(li: Element): Element[] {
  const lists: Element[] = []
  for (const list of Array.from(li.querySelectorAll('ul, ol'))) {
    // Skip lists that live inside another list still within this `<li>` — they
    // belong to that inner list's recursion, not this item's.
    let ancestor = list.parentElement
    let nestedInList = false
    while (ancestor && ancestor !== li) {
      if (ancestor.tagName === 'UL' || ancestor.tagName === 'OL') {
        nestedInList = true
        break
      }
      ancestor = ancestor.parentElement
    }
    if (!nestedInList) lists.push(list)
  }
  return lists
}

function isList(el: Element): boolean {
  return el.tagName === 'UL' || el.tagName === 'OL'
}

/**
 * Walk any `<ul>`/`<ol>`, a task list or a plain one. A list written directly
 * inside another, as Google Docs and Word write a sub-list, nests under the
 * item before it.
 */
function walkAnyList(list: Element, depth: number, inline: InlineToMarkdown, out: OutlineBlock[]) {
  if (isTaskList(list)) walkTaskList(list, depth, inline, out)
  else walkList(list, list.tagName === 'OL', depth, inline, out)
}

/**
 * Detect whether a `<ul>`/`<ol>` is a GFM task list — at least one `<li>`
 * directly containing a `<input type="checkbox">`. Such lists emit task blocks
 * (one per item) rather than plain bullets.
 */
function isTaskList(list: Element): boolean {
  for (const li of Array.from(list.children)) {
    if (li.tagName !== 'LI') continue
    if (li.querySelector(':scope > input[type="checkbox"]')) return true
  }
  return false
}

/**
 * Walk a task `<ul>`/`<ol>`, emitting a TODO (unchecked) / DONE (checked) task
 * Per item. The checkbox `<input>` is stripped from the item's text
 * so only the label remains. Nested lists recurse one level deeper (preserving
 * the outline nesting model); a nested task list stays a task list, a nested
 * plain list stays plain.
 */
function walkTaskList(
  list: Element,
  depth: number,
  inline: InlineToMarkdown,
  out: OutlineBlock[],
): void {
  for (const node of Array.from(list.childNodes)) {
    if (node.nodeType !== node.ELEMENT_NODE) continue
    const el = node as Element
    if (isList(el)) {
      walkAnyList(el, depth + 1, inline, out)
      continue
    }
    if (el.tagName !== 'LI') continue

    const checkbox = el.querySelector(':scope > input[type="checkbox"]')
    const checked = checkbox instanceof HTMLInputElement ? checkbox.checked : false

    // The item's OWN text excludes nested lists and the checkbox input.
    const clone = el.cloneNode(true) as Element
    for (const nested of Array.from(clone.querySelectorAll('ul, ol'))) nested.remove()
    for (const box of Array.from(clone.querySelectorAll('input'))) box.remove()
    const text = inlineLines(clone, inline)
    out.push({ content: text, depth, listMarker: '- ', todoState: checked ? 'DONE' : 'TODO' })

    // Recurse into the NEAREST nested lists inside this `<li>` (including ones
    // wrapped in a non-list element) so they match the lists stripped from the
    // item's text — see {@link nearestNestedLists}.
    for (const childList of nearestNestedLists(el)) walkAnyList(childList, depth + 1, inline, out)
  }
}

/** `holder`, an empty element, with copies of `nodes` in it. */
function holding(holder: Node, nodes: Iterable<Node>): Element {
  const element = holder as Element
  element.append(...Array.from(nodes, (node) => node.cloneNode(true)))
  return element
}

/** `inline` for the blocks `link` holds: a block cannot sit in a link, so its text does. */
function linkedInline(link: Element, inline: InlineToMarkdown): InlineToMarkdown {
  return (el) =>
    el.textContent.trim()
      ? inline(holding(el.cloneNode(), [holding(link.cloneNode(), el.childNodes)]))
      : inline(el)
}

/**
 * Walk the children of `parent`, appending one {@link OutlineBlock} per
 * recognised block-level element at the given `depth`. A container
 * (`div`/`section`/…), or any other element holding blocks (`<b><p>…</p></b>`),
 * is descended into so its block children are still found; each run of inline
 * content directly under one is a paragraph block.
 */
function walkChildren(
  parent: ParentNode,
  depth: number,
  inline: InlineToMarkdown,
  out: OutlineBlock[],
): void {
  // Converted once, as one element's content: on its own an inline element
  // would lose its mark or link, and the spaces at its edges.
  let inlineRun: Node[] = []
  const flushInline = (): void => {
    const [first] = inlineRun
    if (first === undefined) return
    const holder = (first.ownerDocument as Document).createElement('p')
    const md = inlineLines(holding(holder, inlineRun), inline)
    if (md.length > 0) out.push({ content: md, depth })
    inlineRun = []
  }

  for (const node of Array.from(parent.childNodes)) {
    if (node.nodeType === node.TEXT_NODE) {
      inlineRun.push(node)
      continue
    }
    if (node.nodeType !== node.ELEMENT_NODE) continue
    const el = node as Element
    const tag = el.tagName

    // Security: drop executable/presentational elements outright (their text
    // must never become block content). Defence-in-depth with Turndown's own
    // `.remove(...)`, which only catches them when nested inside a converted
    // element's innerHTML.
    if (DROP_TAGS.has(tag)) continue

    if (HEADING_TAGS.has(tag)) {
      flushInline()
      const level = Number(tag[1])
      const text = squashWhitespace(inline(el))
      if (text.length > 0) out.push({ content: `${'#'.repeat(level)} ${text}`, depth })
      continue
    }

    if (tag === 'P') {
      flushInline()
      const text = inlineLines(el, inline)
      if (text.length > 0) out.push({ content: text, depth })
      continue
    }

    if (tag === 'UL' || tag === 'OL') {
      flushInline()
      walkAnyList(el, depth, inline, out)
      continue
    }

    if (tag === 'TABLE') {
      flushInline()
      walkTable(el, depth, inline, out)
      continue
    }

    if (tag === 'PRE') {
      flushInline()
      walkPre(el, depth, out)
      continue
    }

    if (tag === 'BLOCKQUOTE') {
      flushInline()
      walkBlockquote(el, depth, inline, out)
      continue
    }

    if (tag === 'IMG') {
      // A block-level (standalone) image becomes its own `![alt](src)` block.
      // A non-http(s) src is dropped (security). Images sitting inline within a
      // paragraph are handled by Turndown's inline conversion instead.
      flushInline()
      const md = imageMarkdown(el)
      if (md) out.push({ content: md, depth })
      continue
    }

    if (tag === 'HR') {
      // A thematic break becomes a `---` divider block; the parser's
      // `parseHorizontalRule` rebuilds the `horizontalRule` node. Without this
      // the `<hr>` is silently dropped and the blocks on either side merge,
      // losing the divider on paste (the paste must be lossless).
      flushInline()
      out.push({ content: '---', depth })
      continue
    }

    if (BLOCK_CONTAINER_TAGS.has(tag)) {
      // A wrapper element: flush any pending inline text, then descend so its
      // block children are emitted at the SAME depth (the wrapper is not itself
      // a block).
      flushInline()
      walkChildren(el, depth, inline, out)
      continue
    }

    if (el.querySelector(BLOCK_SELECTOR)) {
      flushInline()
      walkChildren(el, depth, tag === 'A' ? linkedInline(el, inline) : inline, out)
      continue
    }

    inlineRun.push(el)
  }

  flushInline()
}

/** Walk a `<ul>`/`<ol>`, emitting one block per `<li>` and recursing nested lists. */
function walkList(
  list: Element,
  ordered: boolean,
  depth: number,
  inline: InlineToMarkdown,
  out: OutlineBlock[],
): void {
  let ordinal = 1
  for (const node of Array.from(list.childNodes)) {
    if (node.nodeType !== node.ELEMENT_NODE) continue
    const el = node as Element
    if (isList(el)) {
      walkAnyList(el, depth + 1, inline, out)
      continue
    }
    if (el.tagName !== 'LI') continue

    // The item's OWN inline text excludes any nested list — clone the `<li>`,
    // drop nested `ul`/`ol`, and Turndown the remainder for the marker line.
    const clone = el.cloneNode(true) as Element
    for (const nested of Array.from(clone.querySelectorAll('ul, ol'))) nested.remove()
    const text = inlineLines(clone, inline)
    const listMarker = ordered ? `${ordinal}. ` : '- '
    // Always emit the item (even when empty) so a nested list keeps a parent.
    out.push({ content: text, depth, listMarker })
    ordinal += 1

    // Recurse into the NEAREST nested lists inside this `<li>` (including ones
    // wrapped in a non-list element), one level deeper so `pasteBlocks` nests
    // them under this item's block. Using the nearest descendants — not just
    // `el.children` — keeps the recursion symmetric with the
    // `querySelectorAll('ul, ol')` removal above, so a WRAPPED nested list is
    // not silently dropped.
    for (const childList of nearestNestedLists(el)) walkAnyList(childList, depth + 1, inline, out)
  }
}

/**
 * Convert a clipboard HTML fragment into a list of {@link OutlineBlock}s in
 * document order. `inline` renders each element's inline content (see
 * {@link createInlineTurndown}). The `body` is parsed from `html` by the caller
 * (so this stays DOM-agnostic and testable with any `DOMParser`).
 *
 * Returns `[]` when nothing block-like (and no text) is present — the caller
 * treats that as "not usable HTML" and falls back to the normal paste path.
 */
export function htmlBodyToOutline(body: ParentNode, inline: InlineToMarkdown): OutlineBlock[] {
  normalizeClipboardHtml(body)
  const out: OutlineBlock[] = []
  walkChildren(body, 0, inline, out)
  return out
}

/**
 * `blocks` as the Document text a copy writes (`get_blocks_source`), which a
 * paste reads back as these blocks: each list item with its marker and
 * checkbox, nested under its item, every block escaped where its text would
 * read as something else. A first block opening with `---` is a `+` item, as
 * bare it would open front matter.
 */
export function outlineToDocument(blocks: readonly OutlineBlock[]): string {
  const lines: string[] = []
  const layout = new DocumentLayout()
  for (const block of blocks) {
    const opensRule = lines.length === 0 && block.content.startsWith('---')
    const place = layout.place(
      block.depth,
      block.listMarker ?? '',
      block.todoState ?? null,
      opensRule,
    )
    if (place.blank) lines.push('')
    pushDocumentLines(lines, place.indent, place.marker, place.taskMarker, block.content)
  }
  return lines.map((line) => `${line}\n`).join('')
}
