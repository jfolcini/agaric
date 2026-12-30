/**
 * TipTap extension: convert pasted clipboard HTML to Agaric Markdown,
 * and route pasted markdown text to the block-paste path.
 *
 * Pasting from a web page (or another rich editor) carries a `text/html`
 * fragment on the clipboard. The browser's / ProseMirror's default paste either
 * drops the formatting or lands literal text. This handler intercepts the paste,
 * converts the HTML to Agaric's markdown subset, and inserts STRUCTURED content:
 *
 *   - one line (a paragraph, or into a block that holds text also a heading or
 *     a list item, without its marker) → inserted inline at the caret as real
 *     marks (bold/italic/code/strike/links);
 *   - multi-block (several blocks, or any nesting) → written as Document text
 *     (`outlineToDocument`) and routed through the block-creation
 *     path: `dispatchBlockCommand('PASTE_BLOCKS', …)` → the focused BlockTree's
 *     `pasteBlocks(focusedBlockId, { kind: 'text', … })`, which the backend
 *     reads as it reads pasted text, list markers as list styles.
 *
 * Blocks copied or cut in Agaric (`ownCopy`) take that route before
 * anything else is read, as `{ kind: 'blocks', … }`.
 *
 * With no usable HTML, plain text of more than one line, or one list line,
 * takes the same route as `{ kind: 'text', … }`, so the backend reads it as the
 * Edit as Markdown buffer is read instead of ProseMirror escaping its markers
 * into literal paragraphs, and so does one line naming a page, as only that
 * route resolves the name. Any other single line is read as inline markdown at
 * the caret; a lone task line in an empty block stays with `TaskPaste` and a
 * bare URL with `ExternalLink`.
 *
 * The payload carries the block's text before and after the selection, and the
 * backend decides from it and from what is pasted where the blocks go: into the
 * text, or above or below the block (`PasteSplice::landing`). It also carries
 * the block as a plain-text paste
 * would leave it, for the toast's "Paste as text". Ctrl/Cmd+Shift+V pastes the
 * text as literal lines, directly; browsers send only `text/plain` for it, so
 * the chord is read on keydown. Inside a table or a list in the block's
 * content, a paste that would make blocks takes that literal path too: the
 * splice would cut the table or list in two. Cells pasted in a table fill its
 * cells instead (`pastesCells`).
 *
 * No regressions: any other paste without USABLE `text/html` (absent, empty, or
 * only a bare wrapper) returns `false` so the existing handlers (`task-paste`,
 * `external-link`) and the plain-text fallback run unchanged. It
 * MUST therefore be ordered BEFORE `TaskPaste` and `ExternalLink` in the editor
 * extension list (they share the same `handlePaste` chain).
 *
 * Bundle gate: Turndown is loaded via dynamic `import()` INSIDE the
 * handler, so it stays out of the main chunk and only loads on the first HTML
 * paste.
 *
 * Scope: headings, paragraphs, lists (incl. nesting), links, and
 * bold/italic/code/strike marks; plus tables, fenced code blocks,
 * Images, blockquotes/callouts and task lists. See
 * `html-to-blocks.ts` for the per-construct emission.
 */

import { Extension, findParentNodeClosestToPos } from '@tiptap/core'
import { closeHistory } from '@tiptap/pm/history'
import type { Node as PMNode, ResolvedPos } from '@tiptap/pm/model'
import { Fragment, Slice } from '@tiptap/pm/model'
import { type EditorState, Plugin } from '@tiptap/pm/state'
import { Transform } from '@tiptap/pm/transform'
import type { EditorView } from '@tiptap/pm/view'

import { isOneAddress } from '@/editor/extensions/external-link'
import { pastedTaskParagraph } from '@/editor/extensions/task-paste'
import type { OutlineBlock } from '@/editor/html-to-blocks'
import { notifyUnknownNodeTypeToast } from '@/editor/markdown-serialize-toast'
import { parseLine, serialize } from '@/editor/markdown-serializer'
import { ownCopy, parseUsableHtmlBody } from '@/editor/pasted-input'
import { parsePastedText } from '@/editor/source-buffer-document'
import { pastesCells } from '@/editor/table-edit'
import type { DocNode } from '@/editor/types'
import type { PasteInput, PasteSplice } from '@/lib/bindings'
import { chordKey } from '@/lib/keyboard-config/match'
import { logger } from '@/lib/logger'
import { scanNameTokens } from '@/lib/name-tokens'
import { dispatchBlockCommand } from '@/stores/block-command-bus'
import { useBlockStore } from '@/stores/blocks'

/**
 * The `PASTE_BLOCKS` payload: what to paste, into which block, where in its
 * text, and the block as a plain-text paste would leave it (`asText`, for the
 * toast's "Paste as text").
 */
export interface PasteBlocksDetail {
  input: PasteInput
  targetBlockId: string | null
  splice: PasteSplice
  asText: string
}

/**
 * Perform the async HTML → blocks conversion and insert the result. Runs AFTER
 * the handler has already claimed the paste (preventDefault via returning true),
 * so on any failure we fall back to inserting the plain-text payload to avoid
 * silently dropping the user's content.
 *
 * The conversion is async (dynamic `import()` + DOM walk), and the single-block
 * roving editor view is unmounted on blur / navigation / Android suspend,
 * so the view may be DESTROYED by the time this resolves. Dispatching against a
 * destroyed view throws, so we early-return on `view.isDestroyed` after the
 * `import()` and in the plain-text fallback, which a rejected `import()` reaches
 * (mirroring the picker-plugin `editor.view?.isDestroyed` convention).
 *
 * `targetBlockId` is the focused block captured SYNCHRONOUSLY at paste time; it
 * is threaded into the `PASTE_BLOCKS` payload so the receiver can no-op when
 * focus has since moved to a different block, rather than routing structured
 * content into whatever block happens to be focused at resolution time.
 *
 * `precomputedBody`: `handlePaste` already parses `html` once (via
 * `parseUsableHtmlBody`) to decide usability, so it passes that SAME parsed
 * `body` here to avoid a redundant second `DOMParser` pass over the identical
 * string. Omitted, this parses `html` itself, as direct test calls rely on.
 *
 * `literal` — the caret sits in a table or a list inside the block, where the
 * block path's splice would cut it in two: what would become blocks goes in as
 * the plain text's literal lines instead, as a text paste does there. With no
 * plain text (a clipboard carrying only `text/html`) the blocks' text goes in,
 * one line each, list markers included.
 *
 * @internal Exported for testing.
 */
export async function convertAndInsert(
  view: EditorView,
  html: string,
  plainText: string,
  targetBlockId: string | null,
  precomputedBody?: ParentNode,
  literal = false,
): Promise<void> {
  // The view may have been destroyed between claiming the paste and now.
  if (view.isDestroyed) return
  try {
    // Lazy-load Turndown + the converter so they stay out of the main chunk and
    // only load on the first HTML paste.
    const [{ createInlineTurndown }, outline] = await Promise.all([
      import('@/editor/inline-turndown'),
      import('@/editor/html-to-blocks'),
    ])

    // The dynamic import is itself a turn, so re-check after it resolves.
    if (view.isDestroyed) return

    const body = precomputedBody ?? new DOMParser().parseFromString(html, 'text/html').body
    const { inline } = createInlineTurndown()
    const blocks = outline.htmlBodyToOutline(body, inline)
    const first = blocks[0]

    if (first === undefined) {
      // Usable-looking HTML that yielded no blocks (e.g. only unsupported
      // elements). Fall back to the plain-text payload rather than nothing.
      insertPlainText(view, plainText)
      return
    }

    // One line → insert inline at the caret so the marks land in the current
    // block (no new block created). Browsers and word processors copy a part of
    // a heading or a list item inside its element, so in a block that keeps text
    // those are a line too; anywhere else they become their own typed blocks,
    // unless the caret is in a table or a list, where they go in as literal
    // lines.
    const line = blocks.length === 1 ? asLine(first, view) : null
    const single = line !== null
    if (single || literal) {
      // The single roving TipTap view can be handed to a DIFFERENT block
      // during the async conversion turn WITHOUT being destroyed (the view object
      // survives; only its document / active block changes), so `isDestroyed`
      // does not catch a focus handoff. The inline insert lands at the CURRENT
      // caret, so re-check that the focused block still matches the paste-time
      // `targetBlockId` before splicing marks; if focus has moved, abort rather
      // than corrupt whatever block is now focused. Mirrors the multi-block
      // receiver's guard (useBlockTreeEventListeners.ts) and the picker-handoff
      // precedent. `targetBlockId == null` keeps prior behaviour.
      if (targetBlockId != null && useBlockStore.getState().focusedBlockId !== targetBlockId) {
        logger.warn('htmlPaste', 'Discarding inline HTML paste: focus moved since paste', {
          targetBlockId,
          focusedBlockId: useBlockStore.getState().focusedBlockId,
        })
        return
      }
      if (single) insertInlineMarkdown(view, line)
      else {
        const lines = plainText.length > 0 ? plainText : blocks.map(outline.outlineLine).join('\n')
        insertLiteralLines(view, lines)
      }
      return
    }

    // Multi-block (or nested / heading / list) → materialize via the focused
    // BlockTree's `pasteBlocks`, as the Document text a copy of those blocks
    // writes. Routed through the focus-keyed block command bus so exactly the
    // owning tree handles it. The captured `targetBlockId` lets the receiver
    // reject the paste if focus has since moved.
    const text = outline.outlineToDocument(blocks)
    dispatchPasteBlocks(view, { kind: 'text', text }, plainText, targetBlockId)
  } catch (err) {
    logger.warn('htmlPaste', 'conversion failed; falling back to plain text', undefined, err)
    insertPlainText(view, plainText)
  }
}

/**
 * A list line with text, `-`, `*`, `+`, `1.` or `1)` and a space: the shape
 * copy writes for one bulleted or numbered block.
 */
export const LIST_LINE_RE = /^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+\S/

/**
 * Plain text to paste as blocks rather than into the editor: more than one
 * non-blank line, or one list line. Any other single line stays inline, and a
 * lone `-` is just a dash.
 */
function isBlockPaste(text: string): boolean {
  const lines = text.split(/\r?\n/).filter((line) => line.trim() !== '')
  return lines.length > 1 || lines.some((line) => LIST_LINE_RE.test(line))
}

/** Whether `text` is a task line and the block is empty, which `TaskPaste` turns into the task. */
function isTaskPasteLine(text: string, { doc, selection }: EditorState): boolean {
  return selection.empty && doc.content.size <= 2 && pastedTaskParagraph(text) !== null
}

/**
 * Logseq's `^^` highlight, LaTeX's `\(` / `\[` math and Obsidian's `![[` embed,
 * which the block path rewrites.
 */
const FOREIGN_FORM_RE = /\^\^|\\[([]|!\[\[/

/**
 * Text only the block path reads in full: naming a page (`[[Name]]`,
 * `[[Name|label]]`, `[label]([[Name]])`), whose name only it resolves, or
 * holding a foreign form only it writes in Agaric's (`^^x^^`, `\(x\)`,
 * `\[x\]`, `![[Note]]`); the block path reads any other text the same, so a
 * false positive (a file's `![[img.png]]`) is harmless. A `#tag` needs no
 * route, as the save makes it a tag.
 */
export function onlyBlockPathReads(text: string): boolean {
  return FOREIGN_FORM_RE.test(text) || scanNameTokens(text).some((token) => token.kind === 'page')
}

/** One line, not a list's, only the block path reads in full (`onlyBlockPathReads`). */
export function needsBlockPath(text: string): boolean {
  const line = text.trim()
  return !LIST_LINE_RE.test(line) && onlyBlockPathReads(line)
}

/** Serialize a ProseMirror doc to the block's markdown. */
function toMarkdown(doc: PMNode): string {
  return serialize(doc.toJSON() as DocNode, notifyUnknownNodeTypeToast)
}

/** A wrapper the cut left with nothing inside: no textblock, no atom. */
function hollow(node: PMNode): boolean {
  if (node.isTextblock || node.isLeaf) return false
  let solid = false
  node.descendants((child) => {
    if (child.isTextblock || child.isLeaf) solid = true
    return !solid
  })
  return !solid
}

/**
 * The block's text before and after the selection: the selected
 * range is in neither, so the paste replaces it. `after` ends the last pasted
 * block, so it is text alone: the tail of the selection's textblock as a plain
 * paragraph, then what follows that textblock. A plain `doc.cut` from the
 * caret would keep the textblock's type and its ancestors, so a heading, a
 * quote or a list item would repeat its marker mid-text.
 */
function pasteSplice(view: EditorView): PasteSplice {
  const { doc, selection } = view.state
  return spliceAround(doc, selection.from, selection.to)
}

/**
 * The splice of a paste over `from`..`to` of `root`, a block's content as its
 * document holds it (`pasteSplice`); page mode's block is one node of its page.
 */
export function spliceAround(root: PMNode, from: number, to: number): PasteSplice {
  const $to = root.resolve(to)
  const paragraph = root.type.schema.nodes['paragraph']
  let after = root.cut(to)
  if ($to.parent.isTextblock && paragraph) {
    let rest = root.cut($to.after()).content
    while (rest.firstChild && hollow(rest.firstChild)) rest = rest.cut(rest.firstChild.nodeSize)
    const tail = paragraph.create(null, $to.parent.cut($to.parentOffset).content)
    after = root.type.create(null, Fragment.from(tail).append(rest))
  }
  return {
    before: toMarkdown(root.cut(0, from)),
    after: toMarkdown(after),
    ...(from !== to && { remaining: toMarkdown(new Transform(root).delete(from, to).doc) }),
  }
}

/**
 * The pasted text as literal lines: text nodes joined by hard breaks, with no
 * markdown read into them (trailing line breaks dropped), but for the lines that
 * are an address, which are links when `link`.
 */
function literalLines(view: EditorView, text: string, link?: boolean): Slice {
  const { schema } = view.state
  const hardBreak = schema.nodes['hardBreak']
  const nodes: PMNode[] = []
  const lines = text.replace(/\r\n?/g, '\n').replace(/\n+$/, '').split('\n')
  lines.forEach((line, index) => {
    if (index > 0 && hardBreak) nodes.push(hardBreak.create())
    const href = link && isOneAddress(line) ? line.trim() : ''
    const mark = href === '' ? undefined : schema.marks['link']?.create({ href })
    const at = line.indexOf(href)
    const around = [line.slice(0, at), line.slice(at + href.length)] as const
    if (around[0] !== '') nodes.push(schema.text(around[0]))
    if (href !== '') nodes.push(schema.text(href, mark ? [mark] : []))
    if (around[1] !== '') nodes.push(schema.text(around[1]))
  })
  return new Slice(Fragment.from(nodes), 0, 0)
}

/** Paste `text` into the block as literal lines, replacing the selection. */
function insertLiteralLines(view: EditorView, text: string, link?: boolean): void {
  view.dispatch(view.state.tr.replaceSelection(literalLines(view, text, link)))
}

/** Route `input` to the block-paste path, spliced at the selection. */
function dispatchPasteBlocks(
  view: EditorView,
  input: PasteInput,
  plainText: string,
  targetBlockId: string | null,
): void {
  const asText = toMarkdown(view.state.tr.replaceSelection(literalLines(view, plainText)).doc)
  const detail: PasteBlocksDetail = { input, targetBlockId, splice: pasteSplice(view), asText }
  dispatchBlockCommand('PASTE_BLOCKS', detail)
}

/**
 * Whether the selection sits in a table or a list inside the block's content.
 * `pasteSplice` cuts the block's doc at the cursor, which would leave two
 * tables, each with rows short of the header's cells, or two lists, so a
 * paste that would make blocks stays literal there.
 */
function inTableOrList($from: ResolvedPos): boolean {
  const found = findParentNodeClosestToPos(
    $from,
    ({ type }) => type.name === 'table' || type.name === 'listItem',
  )
  return found !== undefined
}

/** Ctrl/Cmd+Shift+V, the paste-as-plain-text chord. */
function isPlainPasteChord(event: KeyboardEvent): boolean {
  return (
    (event.ctrlKey || event.metaKey) &&
    event.shiftKey &&
    !event.altKey &&
    chordKey(event).toLowerCase() === 'v'
  )
}

/**
 * A block that must become its OWN typed block, never inlined into the current
 * paragraph: a heading / bullet / ordered item / task, or
 * a multi-line construct (table, fenced code block; they carry a `\n`) or a
 * block-level table / code-fence / blockquote / image leader. Inlining any of
 * these would corrupt them, so they always route through the block-paste path.
 */
function isStructuralLine(content: string): boolean {
  // Multi-line content is always a standalone block (table / code fence).
  if (content.includes('\n')) return true
  return /^(#{1,6} |- |\d+\. |[-*] \[[ xX/-]\]|\||```|>|!\[)/.test(content)
}

/** Whether a paste leaves anything of the block it goes into. */
function keepsText(view: EditorView): boolean {
  const { before, after } = pasteSplice(view)
  return before !== '' || after !== ''
}

/**
 * `block` as a line to insert into the block's text, without the marker of a
 * heading or a list item where the block keeps text; null when it is a block of
 * its own.
 */
function asLine(block: OutlineBlock, view: EditorView): string | null {
  const { content, depth, listMarker, todoState } = block
  if (depth > 0 || todoState !== undefined) return null
  if (listMarker === undefined && !isStructuralLine(content)) return content
  const line = content.replace(/^#{1,6} /, '')
  return isStructuralLine(line) || !keepsText(view) ? null : line
}

/**
 * Insert one line of markdown at the caret as inline content, read as
 * `parseLine` reads it: a line shaped like a block (`* item`) stays inline.
 */
function insertInlineMarkdown(view: EditorView, markdown: string): void {
  const nodes = parseLine(markdown)
  const { schema } = view.state
  try {
    // Splice the INLINE nodes into the current textblock as an open slice.
    // Wrapping them in a paragraph NODE (replaceSelectionWith) would split the
    // parent textblock in three instead of inserting at the caret.
    const fragment = Fragment.from(nodes.map((node) => schema.nodeFromJSON(node)))
    const tr = view.state.tr.replaceSelection(new Slice(fragment, 0, 0))
    view.dispatch(tr)
  } catch (err) {
    logger.warn('htmlPaste', 'inline insert failed; falling back to text', undefined, err)
    insertPlainText(view, markdown)
  }
}

/**
 * Paste one line of plain text as inline markdown at the caret,
 * so a line reads the same as it does pasted as a block: marks, links, images,
 * math and refs. Plain text, a task line and a bare URL are left to the
 * default paste, `TaskPaste` and `ExternalLink`, and so is a line whose nodes
 * this editor's schema cannot hold. Plain words copied in Agaric (`ours`) go in
 * here: the default paste would read them from the HTML, less the spaces at
 * their ends.
 */
export function pasteOneLine(view: EditorView, text: string, ours: boolean): boolean {
  const line = text.split(/\r?\n/).find((l) => l.trim() !== '')
  if (line === undefined || pastedTaskParagraph(text) !== null || isOneAddress(line)) return false
  const nodes = parseLine(line)
  const { schema } = view.state
  let fragment: Fragment
  try {
    fragment = Fragment.from(nodes.map((node) => schema.nodeFromJSON(node)))
  } catch (err) {
    logger.warn(
      'htmlPaste',
      'one-line paste holds nodes the schema lacks; leaving it to the default paste',
      undefined,
      err,
    )
    return false
  }
  if (!ours && fragment.eq(Fragment.from(schema.text(line)))) return false
  view.dispatch(view.state.tr.replaceSelection(new Slice(fragment, 0, 0)))
  return true
}

/**
 * The text ProseMirror's own paste reads, less the line breaks after it, at which it would split the
 * line pasted into: a line copied from a terminal ends in one. Code takes it as copied.
 */
export const pastedLine = (text: string, _plain: boolean, view: EditorView): string =>
  view.state.selection.$from.parent.type.spec.code ? text : text.replace(/([^\r\n])[\r\n]+$/, '$1')

/** Insert raw text at the caret (plain-text fallback). */
function insertPlainText(view: EditorView, text: string): void {
  if (text.length === 0) return
  // The catch-path fallback: a rejected `import()` lands here after the view
  // may have been destroyed mid-conversion.
  if (view.isDestroyed) return
  view.dispatch(view.state.tr.insertText(text))
}

export const HtmlPaste = Extension.create({
  name: 'htmlPaste',

  addProseMirrorPlugins() {
    // Set by the Ctrl/Cmd+Shift+V keydown, read by the paste it fires; any
    // other key clears it.
    let plainPasteChord = false
    return [
      new Plugin({
        props: {
          handleKeyDown: (_view, event) => {
            plainPasteChord = isPlainPasteChord(event)
            return false
          },
          transformPastedText: pastedLine,
          handlePaste: (view, event) => {
            const plain = plainPasteChord
            plainPasteChord = false
            // Whoever inserts it, one undo takes back the paste and not the words typed just before.
            view.dispatch(closeHistory(view.state.tr))
            const { $from } = view.state.selection
            // Inside a code textblock the paste must stay literal: let
            // ProseMirror's default code-context paste insert the text/plain
            // payload into the fence (guard convention: math.ts, query-hint.ts).
            if ($from.parent.type.spec.code) return false

            const clipboard = event.clipboardData
            if (!clipboard) return false
            const plainText = clipboard.getData('text/plain')
            const html = clipboard.getData('text/html')
            const own = ownCopy(html, plainText)
            const inside = inTableOrList($from)
            // Cells go to the table's own paste (`TableMoveKeys`), later in this chain.
            if (!plain && pastesCells($from, own, html, plainText)) return false
            const literal = plain || (inside && (own?.kind === 'blocks' || isBlockPaste(plainText)))
            if (literal && plainText.length > 0) {
              insertLiteralLines(view, plainText, !plain)
              return true
            }

            if (own?.kind === 'blocks') {
              const { focusedBlockId } = useBlockStore.getState()
              dispatchPasteBlocks(view, own, plainText, focusedBlockId)
              return true
            }

            // ONE parse decides usability AND supplies the body
            // `convertAndInsert` walks.
            const body = own === null ? parseUsableHtmlBody(html) : null

            // Capture the focused (paste-target) block id SYNCHRONOUSLY: the
            // conversion is async, so by the time multi-block content is routed
            // through the bus the focus may have moved. Threading the captured
            // id lets the receiver reject a paste into the wrong block.
            const targetBlockId = useBlockStore.getState().focusedBlockId

            if (!body) {
              // No usable HTML → text worth reading as blocks goes to the
              // block-paste path, and one line is read inline at the caret,
              // unless only the block path reads it in full and it is outside
              // a table or a list.
              const text = own?.text ?? plainText
              if (isTaskPasteLine(text, view.state)) return false
              if (!isBlockPaste(text) && (inside || !needsBlockPath(text))) {
                return pasteOneLine(view, text, own !== null)
              }
              // Front matter alone reads as no block, which the block path refuses.
              if (parsePastedText(text).length === 0) insertLiteralLines(view, plainText)
              else dispatchPasteBlocks(view, { kind: 'text', text }, plainText, targetBlockId)
              return true
            }

            // Claim the paste synchronously (the conversion is async). The
            // async path inserts structured content, or the plain-text payload
            // on any failure, so content is never silently dropped.
            void convertAndInsert(view, html, plainText, targetBlockId, body, inside)
            return true
          },
        },
      }),
    ]
  },
})
