/**
 * Page mode's paste of Markdown text: text of more than one line, with
 * no HTML beside it, comes in as the blocks it reads as. It is read as block
 * mode's paste reads it (`parsePastedText`, the backend's
 * `import::parse_pasted_text`), so both modes make the same blocks from
 * the same text: each list item, paragraph, heading or fence is a block, a
 * nested item one deeper than its item, with its marks and links as marks; the
 * save creates them as it creates typed blocks. They land where block mode's do
 * (`landingOf`). A `- x` or `* x` item is a
 * bulleted block and a `1. x` item a numbered one, the style written once the
 * block is saved, as a typed `- ` writes it (`page-lists.ts`); a `+ x` item is
 * a plain block. A task item keeps its checkbox and its Tasks fields as text,
 * and a property line stays a line of its block's text, each becoming its
 * block's task state or property once the caret has left it (`page-tasks.ts`,
 * `page-properties.ts`).
 *
 * HTML from outside our editors goes the same way: block mode's
 * conversion writes it as Document text (`outlineToDocument`), which is then
 * read as above, or as one line below. So each item of a list is a block where
 * ProseMirror's own paste would put the whole list in one, and text showing
 * Markdown stays text, as block mode keeps it, where ProseMirror's paste rules
 * would read it. A copy from an editor of ours, and HTML that reads as
 * no blocks or as one line of its own text where it lands, keep ProseMirror's
 * own paste.
 *
 * One line (but a list or task line) is read as block mode reads one line
 * (`pasteOneLine`): its marks, links, math and refs land at the caret, its
 * escapes off, with no paste event for the paste rules. A line that reads as its
 * own text, a bare URL, and a line beside a copy of ours or files keep
 * ProseMirror's own paste. So do a paste into code, and lines pasted into a list
 * or a table in a block's content. Lines with no Markdown in them are a block
 * each. Cells pasted in a table fill its cells (`pastesCells`). A plain-text
 * paste (Shift) goes in as ProseMirror reads its text, with no paste event for
 * the paste rules either.
 *
 * Blocks copied or cut in Agaric (`ownCopy`) go through block mode's block path
 * below, which moves the cut ones.
 *
 * Text naming a page or holding a foreign form, which only block mode's block
 * path resolves or writes in Agaric's form (`onlyBlockPathReads`), goes
 * there instead, by the test block mode routes it by: one line block mode
 * sends there (`needsBlockPath`), or lines read as blocks. A paste of text
 * alone (a drop, or HTML beside the text, keeps ProseMirror's own) within one
 * block's text, outside a list or a table in it, is not put in the document:
 * once the page is saved, `paste_blocks` pastes it into that block with the
 * text around the range it was pasted over as the splice, and the page is read
 * again, its pages and tags made. Page mode's undo takes it back but for those
 * pages and tags, which the page's own undo takes too. Refused, it goes in as a
 * plain-text paste puts it.
 *
 * Editing that block while `paste_blocks` runs is the one loss: unsaved text
 * wins over a change from elsewhere to the same text (`remote-patch.ts`), so
 * the block then keeps what was typed, not what was pasted into it, and with
 * several blocks the text after the range is then in it and in the last block
 * pasted. Block mode loses the typed text there instead (`remount` in
 * `paste-into-block.ts`).
 */

import { Extension, type JSONContent } from '@tiptap/core'
import { closeHistory } from '@tiptap/pm/history'
import {
  Fragment,
  type Node as PMNode,
  type NodeType,
  type ResolvedPos,
  type Schema,
  Slice,
} from '@tiptap/pm/model'
import {
  Plugin,
  PluginKey,
  type Selection,
  TextSelection,
  type Transaction,
} from '@tiptap/pm/state'
import { isInTable } from '@tiptap/pm/tables'
import type { Mappable } from '@tiptap/pm/transform'
import type { EditorProps, EditorView } from '@tiptap/pm/view'

import { inlineSize, posBeforeTail } from '@/components/block-tree/paste-into-block'
import {
  LIST_LINE_RE,
  onlyBlockPathReads,
  pastedLine,
  pasteOneLine,
  spliceAround,
} from '@/editor/extensions/html-paste'
import { pastedTaskParagraph } from '@/editor/extensions/task-paste'
import { htmlToDocument } from '@/editor/inline-turndown'
import { parse } from '@/editor/markdown-serializer'
import {
  blockIndex,
  depthOf,
  insideListOrTable,
  PAGE_BLOCK,
} from '@/editor/page-mode/page-document'
import { treeRows } from '@/editor/page-mode/page-keys'
import type { PageListSource } from '@/editor/page-mode/page-lists'
import { ownCopy, type PastedBlocksInput, parseUsableHtmlBody } from '@/editor/pasted-input'
import { type DocumentBlock, parsePastedText } from '@/editor/source-buffer-document'
import { pastesCells } from '@/editor/table-edit'
import { blockIdOf, holdsContent, holdsId } from '@/editor/token-ids'
import { onOneLine, typeInto } from '@/editor/type-ahead'
import type { PasteInput, PasteSplice } from '@/lib/bindings'
import type { ListStyle } from '@/lib/list-style'
import { logger } from '@/lib/logger'
import { pasteAgainBelow, rememberPaste } from '@/lib/paste-again'
import { TASK_STATE_TO_MARKER } from '@/lib/task-states'

export interface PastedBlock {
  /** Below the block pasted into: 0 is its level. */
  depth: number
  content: JSONContent[]
  /** The style its list marker gives, written once the block is saved. */
  listStyle: ListStyle
  /** Whether it is a paragraph and no more: no item, task, heading or property. */
  plain: boolean
}

/** The leaves under `node`, in order: its text, line breaks and atoms, and its empty blocks. */
function leavesOf(node: JSONContent): JSONContent[] {
  return node.content === undefined ? [node] : node.content.flatMap(leavesOf)
}

/**
 * Whether `text` reads as its own text: every character but whitespace kept, so
 * no marker, delimiter or escape was taken, and none of it marked (a bare URL
 * is a link). A `+` or `1)` line does not, which a block's own Markdown keeps as text.
 */
function holdsNoMarkdown(text: string): boolean {
  if (text.split('\n').some((line) => LIST_LINE_RE.test(line))) return false
  const leaves = leavesOf(parse(text) as JSONContent)
  const read = leaves.map((leaf) => leaf.text ?? '').join('')
  return (
    leaves.every((leaf) => !leaf.marks?.length) &&
    read.replace(/\s/g, '') === text.replace(/\s/g, '')
  )
}

/**
 * `block` of `lines` as page mode holds a new one: its checkbox, Tasks fields
 * and property lines as text.
 */
function blockContent(block: DocumentBlock, lines: readonly string[]): JSONContent[] {
  const checkbox = block.todoState === null ? '' : `[${TASK_STATE_TO_MARKER[block.todoState]}] `
  const properties = block.propertyLines
    .filter((line) => line !== block.line)
    .map((line) => `\n${(lines[line - 1] as string).trimStart()}`)
  const text = `${checkbox}${block.contentAsWritten}${properties.join('')}`
  return (parse(text).content ?? []) as JSONContent[]
}

/**
 * The blocks `text` reads as, in order: each filled line one when it holds no Markdown, unless it
 * is `written` as Document text, where a blank line parts two blocks.
 */
export function pastedBlocks(text: string, written = false): PastedBlock[] {
  const normalized = text.replace(/\r\n?/g, '\n')
  if (!written && holdsNoMarkdown(normalized)) {
    return filledLines(normalized).map((line) => ({
      depth: 0,
      content: [{ type: 'paragraph', content: [{ type: 'text', text: line }] }],
      listStyle: 'none',
      plain: true,
    }))
  }
  const lines = normalized.split('\n')
  return parsePastedText(normalized).map((block) => {
    const content = blockContent(block, lines)
    return {
      depth: block.depth,
      content,
      listStyle: block.listStyle ?? 'none',
      plain:
        block.depth === 0 &&
        block.listStyle === null &&
        block.todoState === null &&
        block.propertyLines.length === 0 &&
        content.every((node) => node.type === 'paragraph'),
    }
  })
}

/** The lines of `text` that hold something. */
function filledLines(text: string): string[] {
  return text.split(/\r\n?|\n/).filter((line) => line.trim() !== '')
}

/**
 * What makes one line with text a list item, as block mode tells one (`-`, `*`, `+`, `1.` or `1)`),
 * or a heading, whose `#`s it captures.
 */
const LINE_MARKER = /^(?:\s*(?:[-*+]|\d{1,9}[.)])|(#{1,6}))\s+(?=\S)/

/** Whether `selection` leaves nothing of the block it is in, or is of whole blocks. */
function leavesBlank({ $from, $to }: Selection): boolean {
  if ($from.depth === 0) return true
  const before = $from.node(1).cut(0, $from.pos - $from.start(1))
  return !holdsContent(before) && !holdsContent($to.node(1).cut($to.pos - $to.start(1)))
}

/**
 * The blocks to paste for `text`, or null where it goes in as text: one line, or front matter alone,
 * which reads as no block. A list line is a block, but one `fromHtml` in a block that keeps text is a
 * part of an item, copied inside its element as browsers copy it, unless it is a task. A heading is
 * one where nothing else is.
 */
function asBlocks(text: string, selection: Selection, fromHtml: boolean): PastedBlock[] | null {
  if (insideListOrTable(selection.$from)) return null
  const isBlock = (line: string): boolean => {
    const marker = LINE_MARKER.exec(line)
    if (marker === null) return false
    if (leavesBlank(selection)) return true
    const isTask = pastedTaskParagraph(line.replace(LINE_MARKER, '- ')) !== null
    return marker[1] === undefined && (!fromHtml || isTask)
  }
  const lines = filledLines(text)
  if (lines.length < 2 && !lines.some(isBlock)) return null
  const blocks = pastedBlocks(text, fromHtml)
  return blocks.length === 0 ? null : blocks
}

/** `blocks` as new blocks under `depth`. */
function blockNodes(schema: Schema, blocks: readonly PastedBlock[], depth: number): PMNode[] {
  const type = schema.nodes[PAGE_BLOCK] as NodeType
  return blocks.map((block) =>
    type.create(
      { blockId: null, depth: depth + block.depth },
      Fragment.fromJSON(schema, block.content),
    ),
  )
}

/** Where a paste goes: in the text at the caret, in an empty block's place, or beside the block. */
type Landing = 'inText' | 'inPlace' | 'above' | 'below'

/** Where `blocks` go at `pos` of `block`, as the backend's `PasteSplice::landing` has it. */
function landingOf(blocks: readonly PastedBlock[], block: PMNode, pos: number): Landing {
  const inside = holdsContent(block.cut(0, pos)) && holdsContent(block.cut(pos))
  const joins = blocks.length === 1 || inside
  if (joins && blocks.every((pasted) => pasted.plain)) return 'inText'
  return landingBeside(block, pos)
}

/** Where blocks that join no text go at `pos` of `block`. */
function landingBeside(block: PMNode, pos: number): Landing {
  if (holdsContent(block.cut(0, pos))) return 'below'
  return holdsContent(block.cut(pos)) ? 'above' : 'inPlace'
}

/** The position after the block at `index` of `doc` and what is nested under it. */
function endOfOutline(doc: PMNode, index: number): number {
  let end = 0
  let past = false
  doc.forEach((node, offset, i) => {
    past ||= i > index && depthOf(node) <= depthOf(doc.child(index))
    if (!past) end = offset + node.nodeSize
  })
  return end
}

/** Whether `slice` is whole blocks cut from this page, as `page-copy.ts` hands them on. */
const holdsWholeBlocks = ({ content, openStart }: Slice): boolean =>
  openStart === 0 && content.firstChild?.type.name === PAGE_BLOCK

/** What made room for a paste yet to land, whose undo takes both back. */
const roomKey = new PluginKey<Transaction | null>()

/** Marks a paste put in here, which has no `uiEvent` as ProseMirror's own has. */
const LANDED = 'pageModePaste'

/** Whether `tr` puts pasted or dropped text into the document. */
export const isPaste = (tr: Transaction): boolean =>
  tr.getMeta(LANDED) === true || ['paste', 'drop'].includes(tr.getMeta('uiEvent'))

/** Mark `tr` as making room for the paste that follows it. */
export const makeRoom = (tr: Transaction): Transaction => closeHistory(tr).setMeta(roomKey, tr)

/**
 * Paste `nodes`, blocks at the depth of the one pasted into, over the selection in one
 * transaction, the caret at their end, where `landing` says. In an empty block's place the first
 * takes that block's id if it has none. Resolves where each went, none in the text.
 */
function landNodes(
  view: EditorView,
  text: string,
  nodesAt: (depth: number) => PMNode[],
  landing: (block: PMNode, pos: number) => Landing,
): number[] {
  const tr = view.state.tr.setMeta(LANDED, true)
  const room = roomKey.getState(view.state)
  // One undo with what made room for it, else its own, apart from what was typed just before.
  if (room) tr.setMeta('appendedTransaction', room).setMeta(roomKey, null)
  else closeHistory(tr)
  // Whole blocks deleted leave an empty one in their place.
  const { $from } = tr.deleteSelection().selection
  const block = $from.node(1)
  const pos = $from.pos - $from.start(1)
  const place = landing(block, pos)
  const again =
    place === 'below' && !holdsContent(block.cut(pos))
      ? pasteAgainBelow(text, blockIdOf(block), treeRows(tr.doc))
      : null
  const index = again === null ? $from.index(0) : (blockIndex(tr.doc, again) as number)
  const depth = depthOf(tr.doc.child(index))
  const nodes = nodesAt(depth)
  if (place === 'inText') {
    // The caret, and not a rule after what was deleted, which the deletion selects.
    tr.setSelection(TextSelection.create(tr.doc, $from.pos))
    // Open at both ends, as ProseMirror leaves the slice of a text paste.
    view.dispatch(tr.replaceSelection(Slice.maxOpen(Fragment.from(nodes))).scrollIntoView())
    return []
  }
  const start = $from.before(1)
  const beside = place === 'inPlace' ? nodes.slice(1) : nodes
  let at = place === 'above' ? start : endOfOutline(tr.doc, index)
  tr.insert(at, beside)
  const places: number[] = []
  if (place === 'inPlace') {
    const [node] = nodes as [PMNode]
    const first = blockIdOf(node) === null ? block.type.create(block.attrs, node.content) : node
    tr.replaceWith(start, start + block.nodeSize, first)
    at += first.nodeSize - block.nodeSize
    places.push(start)
  }
  for (const node of beside) {
    places.push(at)
    at += node.nodeSize
  }
  const last = places.at(-1) as number
  const end = last + (tr.doc.nodeAt(last) as PMNode).nodeSize - 1
  tr.setSelection(TextSelection.near(tr.doc.resolve(end), -1))
  view.dispatch(tr.scrollIntoView())
  const pasted = places.map((p) => view.state.doc.nodeAt(p) as PMNode)
  const top = pasted.findLast((node) => depthOf(node) === depth)
  const idOf = (node: PMNode | undefined): string => blockIdOf(node as PMNode) as string
  rememberPaste(text, idOf(pasted.at(-1)), idOf(top))
  return places
}

/** Paste whole blocks cut from this page: the same blocks, under their ids, moved. */
function pasteCutBlocks(view: EditorView, text: string, { content }: Slice): void {
  const cut: PMNode[] = []
  content.forEach((node) => cut.push(node))
  const top = Math.min(...cut.map(depthOf))
  landNodes(
    view,
    text,
    (depth) =>
      cut.map((node) =>
        node.type.create({ ...node.attrs, depth: depth + depthOf(node) - top }, node.content),
      ),
    landingBeside,
  )
}

/**
 * Paste `blocks` over the selection, then give each its list style. They have no ids for the id
 * rules (`page-block-ids.ts`) to keep, but an empty block whose place they take keeps its own. It is no paste event to the paste rules: its text
 * was read as Markdown already, and a delimiter that read escaped stays text, as in block mode.
 */
function pasteBlocksAt(
  view: EditorView,
  text: string,
  blocks: readonly PastedBlock[],
  setStyle: PageListSource['setStyle'],
): void {
  const { schema } = view.state
  const places = landNodes(
    view,
    text,
    (depth) => blockNodes(schema, blocks, depth),
    (block, pos) => landingOf(blocks, block, pos),
  )
  if (places.length === 0) return
  const { doc } = view.state
  blocks.forEach(({ listStyle }, k) => {
    const id = blockIdOf(doc.nodeAt(places[k] as number) as PMNode) as string
    if (listStyle !== 'none') setStyle(id, listStyle)
  })
}

/**
 * A paste on its way through block mode's block path: what it brings, and the range of its block it
 * was pasted over, which its holder keeps mapped through each change until it lands.
 */
export interface BlockPathPaste {
  blockId: string
  input: PasteInput
  from: number
  to: number
  /** What made room for it, one undo with it. */
  over?: Transaction | null | undefined
}

/**
 * Whether block mode's block path can paste over `selection`: within one block's text, and
 * outside a list or a table in it, which the splice would cut.
 */
function takesBlockPath({ $from, $to }: Selection): boolean {
  return $from.depth >= 2 && $from.index(0) === $to.index(0) && !insideListOrTable($from)
}

/** Whether `text`, pasted over `selection`, names a page or holds a foreign form, which only it reads. */
export function goesToBlockPath(text: string, selection: Selection): boolean {
  if (!takesBlockPath(selection) || !onlyBlockPathReads(text)) return false
  // It refuses text that reads as no block, front matter alone.
  return parsePastedText(text).length > 0
}

/** Keep `paste` on the range it was pasted over, before any text typed at it. */
export function mapPaste(paste: BlockPathPaste, mapping: Mappable): void {
  paste.from = mapping.map(paste.from, -1)
  paste.to = mapping.map(paste.to, -1)
}

/**
 * Its block's text before and after the range `paste` was pasted over, as block mode's splice;
 * null once the range has left its block.
 */
export function pageSplice(doc: PMNode, { blockId, from, to }: BlockPathPaste): PasteSplice | null {
  const $from = doc.resolve(from)
  if ($from.depth < 1 || blockIdOf($from.node(1)) !== blockId) return null
  const start = $from.start(1)
  const block = $from.node(1)
  if (to > start + block.content.size) return null
  return spliceAround(block, from - start, to - start)
}

/** Put `paste`'s text over its range as a plain-text paste (Shift) puts it. */
export function pasteAsText(view: EditorView, { from, to, input }: BlockPathPaste): void {
  const { doc } = view.state
  view.dispatch(
    view.state.tr.setSelection(TextSelection.between(doc.resolve(from), doc.resolve(to))),
  )
  view.pasteText(input.text)
}

/** Block mode's paste into a block, the page store's: the content blocks pasted, none if refused. */
export type PasteBlocks = (
  anchorBlockId: string,
  input: PasteInput,
  splice: PasteSplice,
) => Promise<string[]>

/** What a paste through `paste_blocks` landed as: its blocks, and the text it joined to their end. */
export interface Landed {
  ids: string[]
  after: string
}

/**
 * Paste `paste` into its block, which the backend holds as the document shows it, through
 * `paste_blocks`. Resolves what it landed as; null when its range left the block or the backend
 * refused it (the store logs and tells which), and its text then goes in as text, so none is lost.
 */
export async function landOnBlockPath(
  view: EditorView,
  paste: BlockPathPaste,
  pasteBlocks: PasteBlocks,
): Promise<Landed | null> {
  const splice = pageSplice(view.state.doc, paste)
  if (splice !== null) {
    const ids = await pasteBlocks(paste.blockId, paste.input, splice)
    if (ids.length > 0) return { ids, after: ids.includes(paste.blockId) ? splice.after : '' }
  }
  pasteAsText(view, paste)
  return null
}

/**
 * Leave the caret at the end of what was pasted once `landed` is in the document, as block
 * mode's paste does, in view. Only while the caret is still in the block pasted into, or that
 * block is gone: a moved block took the place of an empty one. `typed`, what was typed since the
 * paste, goes there in any case.
 */
export function caretAtJoin(
  view: EditorView,
  paste: BlockPathPaste,
  { ids, after }: Landed,
  typed = '',
): void {
  const { doc, selection } = view.state
  const { $head } = selection
  const caretIn = $head.depth < 1 ? null : blockIdOf($head.node(1))
  const left = caretIn !== paste.blockId && holdsId(doc, paste.blockId)
  if (left && typed === '') return
  let at = -1
  doc.forEach((node, pos) => {
    if (blockIdOf(node) === ids.at(-1)) at = pos
  })
  const block = at === -1 ? null : doc.nodeAt(at)
  if (block === null) {
    typeInto(view, typed)
    return
  }
  const inBlock = posBeforeTail(block, inlineSize(doc.type.schema.nodeFromJSON(parse(after))))
  const pos = inBlock === null ? at + block.nodeSize - 1 : at + 1 + inBlock
  const join = TextSelection.near(doc.resolve(pos), -1)
  if (left) {
    const text = onOneLine(typed)
    if (text === '') return
    const { schema, tr } = view.state
    // A pasted divider is selected: the text goes under it.
    if (join.empty) tr.insertText(text, join.from)
    else tr.insert(join.to, schema.node('paragraph', null, schema.text(text)))
    view.dispatch(tr)
    return
  }
  view.dispatch(view.state.tr.setSelection(join).scrollIntoView())
  // Without the focus no key acts, so no Enter.
  typeInto(view, view.hasFocus() ? typed : onOneLine(typed))
}

/** Clipboard `html` from outside our editors, parsed; null for a copy of ours or HTML holding no text. */
function outsideHtml(html: string): Element | null {
  return html.includes('data-pm-slice') ? null : parseUsableHtmlBody(html)
}

export interface PagePasteOptions {
  lists: PageListSource | undefined
  /** Takes a paste for block mode's block path; none keeps every paste in the document. */
  blockPath: ((paste: BlockPathPaste) => void) | undefined
}

/**
 * Page mode's paste of Markdown text, which gives a list item `lists`' style (none gives none),
 * and of text only block mode's block path reads, which goes to `blockPath`.
 */
export const PagePaste = Extension.create<PagePasteOptions>({
  name: 'pagePaste',
  // Ahead of the id rules (`page-block-ids.ts`), whose paste lands the blocks with no style.
  priority: 101,
  addProseMirrorPlugins() {
    const { lists, blockPath } = this.options
    // What this paste's text read as, and its hand-over to the block path; each paste's DOM event
    // clears both, so no other paste takes them.
    let read: PastedBlock[] | null = null
    let routed: (() => void) | null = null
    // Whether the text parsed is a paste's, set by each paste's and drop's DOM event before its
    // parse: a drop of text is parsed too, at the drop point, and no `handlePaste` follows it, so
    // a drop claimed here would be lost.
    let pasting: boolean
    // Whether this paste is a plain-text one (Shift, or `pasteText`): set by the parse, which
    // ProseMirror runs before `handlePaste` for a paste it reads as text, and cleared by each
    // paste's DOM event and by the `handlePaste` that reads it, as `pasteOwn` fires none.
    let plainPaste: boolean
    const setStyle: PageListSource['setStyle'] = (id, style) => lists?.setStyle(id, style)
    // ProseMirror's own paste, whose event carries no clipboard, so it is not converted again.
    const pasteOwn = (view: EditorView, html: string): boolean => view.pasteHTML(html)
    /** Paste `text`, what `html` holds as Document text. */
    const pasteDocument = (view: EditorView, html: string, text: string, ours: boolean): void => {
      const { selection } = view.state
      const blocks = asBlocks(text, selection, true)
      const line = leavesBlank(selection) ? text : text.replace(LINE_MARKER, '')
      if (blocks !== null) pasteBlocksAt(view, text, blocks, setStyle)
      else if (filledLines(text).length !== 1 || !pasteOneLine(view, line, ours))
        pasteOwn(view, html)
    }
    const pasteConverted = (view: EditorView, html: string, body: Element, plain: string) => {
      try {
        const text = htmlToDocument(body)
        // Code would break a table's row, or a list's item, in lines of its own; a list, only a row.
        const breaks = body.querySelector(isInTable(view.state) ? 'pre, ul, ol' : 'pre') !== null
        if (breaks && insideListOrTable(view.state.selection.$from))
          view.pasteText(plain || body.textContent)
        // ProseMirror's own paste reads what the conversion made of another app's HTML too.
        else pasteDocument(view, body.innerHTML, text, false)
      } catch (err) {
        logger.warn('pagePaste', 'HTML conversion failed; pasting it as it is', undefined, err)
        pasteOwn(view, html)
      }
    }
    const parser = (
      text: string,
      $context: ResolvedPos,
      plain: boolean,
      view: EditorView,
    ): Slice | null => {
      plainPaste = plain
      const { selection } = view.state
      if (pasting && blockPath !== undefined && !plain && goesToBlockPath(text, selection)) {
        const blockId = blockIdOf(selection.$from.node(1)) as string
        const { from, to } = selection
        const input: PasteInput = { kind: 'text', text }
        routed = () => blockPath({ blockId, input, from, to })
        return Slice.empty
      }
      if (plain) return null
      if (pasting) {
        read = asBlocks(text, selection, false)
        return read === null ? null : Slice.empty
      }
      // A drop, which ProseMirror lands itself.
      if (filledLines(text).length < 2 || insideListOrTable($context)) return null
      const blocks = pastedBlocks(text)
      // Front matter reads as no block.
      if (blocks.length === 0) return null
      const depth = $context.depth === 0 ? 0 : depthOf($context.node(1))
      const nodes = blockNodes($context.doc.type.schema, blocks, depth)
      return new Slice(Fragment.from(nodes), 0, 0)
    }
    /** Blocks of ours from another page or block mode, handed to the block path; false for the rest. */
    const pasteOwnBlocks = (view: EditorView, own: PastedBlocksInput): boolean => {
      const { $from, $to } = view.state.selection
      if (blockPath === undefined || insideListOrTable($from)) return false
      if ($from.index(0) !== $to.index(0)) view.dispatch(makeRoom(view.state.tr.deleteSelection()))
      const over = roomKey.getState(view.state)
      const { selection } = view.state
      if (!takesBlockPath(selection)) return false
      const blockId = blockIdOf(selection.$from.node(1)) as string
      const { from, to } = selection
      view.dispatch(view.state.tr.setMeta(roomKey, null))
      blockPath({ blockId, input: own, from, to, over })
      return true
    }
    return [
      new Plugin<Transaction | null>({
        key: roomKey,
        state: {
          init: () => null,
          apply(tr, room) {
            const made = tr.getMeta(roomKey)
            if (made !== undefined) return made
            return tr.docChanged && tr.getMeta('appendedTransaction') !== room ? null : room
          },
        },
        props: {
          transformPastedText: pastedLine,
          // ProseMirror reads the text itself when this returns null (`someProp`), which the type leaves out.
          clipboardTextParser: parser as NonNullable<EditorProps['clipboardTextParser']>,
          handleDOMEvents: {
            paste: () => {
              read = null
              routed = null
              pasting = true
              plainPaste = false
              return false
            },
            drop: () => {
              pasting = false
              return false
            },
          },
          handlePaste(view, event, slice) {
            // Whoever inserts it, one undo takes back the paste and not the words typed just before.
            if (!roomKey.getState(view.state)) view.dispatch(closeHistory(view.state.tr))
            const route = routed
            routed = null
            if (route !== null) {
              route()
              return true
            }
            const plain = plainPaste
            plainPaste = false
            const inCode = view.state.selection.$from.parent.type.spec.code
            // No paste event for the paste rules, which would read the plain text's delimiters.
            if (plain && !inCode) {
              view.dispatch(
                view.state.tr.replaceSelection(slice).setMeta(LANDED, true).scrollIntoView(),
              )
              return true
            }
            // With no clipboard, ProseMirror's own `pasteHTML` (`pasteText` is plain, taken above).
            const clipboard = event.clipboardData
            if (clipboard === null) return false
            const html = clipboard.getData('text/html')
            const text = clipboard.getData('text/plain')
            const own = inCode || html.includes('data-pm-slice') ? null : ownCopy(html, text)
            // Cells go to the table's own paste (`TableMoveKeys`), later in this chain.
            if (pastesCells(view.state.selection.$from, own, html, text)) return false
            if (own !== null) {
              if (own.kind === 'blocks' && pasteOwnBlocks(view, own)) return true
              const literal = insideListOrTable(view.state.selection.$from)
              if (literal && filledLines(own.text).length > 1) view.pasteText(text)
              else pasteDocument(view, html, own.text, true)
              return true
            }
            if (holdsWholeBlocks(slice) && takesBlockPath(view.state.selection)) {
              pasteCutBlocks(view, text, slice)
              return true
            }
            const body = inCode ? null : outsideHtml(html)
            if (body !== null) {
              pasteConverted(view, html, body, text)
              return true
            }
            const blocks = read
            read = null
            if (blocks !== null) {
              pasteBlocksAt(view, text, blocks, setStyle)
              return true
            }
            // Files beside the line go to the block, as block mode's: `page-tasks.ts`, after this.
            if (inCode || html !== '' || clipboard.files.length > 0) return false
            return filledLines(text).length === 1 && pasteOneLine(view, text, false)
          },
        },
      }),
    ]
  },
})
