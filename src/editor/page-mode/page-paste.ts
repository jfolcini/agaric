/**
 * Page mode's paste of Markdown text: text of more than one line, with
 * no HTML beside it, comes in as the blocks it reads as. It is read as block
 * mode's paste reads it (`parsePastedText`, the backend's
 * `import::parse_pasted_text`), so both modes make the same blocks from
 * the same text: each list item, paragraph, heading or fence is a block, a
 * nested item one deeper than its item, with its marks and links as marks; the
 * save creates them as it creates typed blocks. A `- x` or `* x` item is a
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
 * would read it. It lands at the selection as it is once the conversion, loaded
 * on first use, answers. A copy from an editor of ours, and HTML that reads as
 * no blocks or as one line of its own text where it lands, keep ProseMirror's
 * own paste.
 *
 * One line (but a list or task line where it starts a block, as block mode
 * reads them) is read as block mode reads one line (`pasteOneLine`): its marks,
 * links, math and refs land at the caret, its escapes off, with no paste event
 * for the paste rules. A line that reads as its own text, a bare URL, a task
 * line, and a line beside a copy of ours or files keep ProseMirror's own paste.
 * So do lines with no Markdown in them, a paste into code, and lines pasted into
 * a list or a table in a block's content. A plain-text paste (Shift) goes in as
 * ProseMirror reads its text, with no paste event for the paste rules either.
 *
 * Text naming a page or holding a foreign form, which only block mode's block
 * path resolves or writes in Agaric's form (`onlyBlockPathReads`), goes
 * there instead, by the test block mode routes it by: one line block mode
 * sends there (`needsBlockPath`), or lines read as blocks. A paste of text
 * alone (a drop, or HTML beside the text, keeps ProseMirror's own) within one
 * block's text, outside a list or a table in it, is not put in the document:
 * once the page is saved, `paste_blocks` pastes it into that block with the
 * text around the range it was pasted over as the splice, and the page is read
 * again, its pages and tags made. Page mode's undo leaves it; the page's undo
 * takes it back. Refused, it goes in as a plain-text paste puts it.
 *
 * Editing that block while `paste_blocks` runs is the one loss: unsaved text
 * wins over a change from elsewhere to the same text (`remote-patch.ts`), so
 * the block then keeps what was typed, not what was pasted into it, and with
 * several blocks the text after the range is then in it and in the last block
 * pasted. Block mode loses the typed text there instead (`remount` in
 * `paste-into-block.ts`).
 */

import { Extension, type JSONContent } from '@tiptap/core'
import {
  Fragment,
  type Node as PMNode,
  type NodeType,
  type ResolvedPos,
  type Schema,
  Slice,
} from '@tiptap/pm/model'
import { Plugin, type Selection, TextSelection } from '@tiptap/pm/state'
import type { Mappable } from '@tiptap/pm/transform'
import type { EditorProps, EditorView } from '@tiptap/pm/view'

import { inlineSize, posBeforeTail } from '@/components/block-tree/paste-into-block'
import {
  needsBlockPath,
  onlyBlockPathReads,
  parseUsableHtmlBody,
  pasteOneLine,
  spliceAround,
} from '@/editor/extensions/html-paste'
import { parse } from '@/editor/markdown-serializer'
import { depthOf, insideListOrTable, PAGE_BLOCK } from '@/editor/page-mode/page-document'
import type { PageListSource } from '@/editor/page-mode/page-lists'
import { type DocumentBlock, parsePastedText } from '@/editor/source-buffer-document'
import { blockIdOf } from '@/editor/token-ids'
import type { PasteInput, PasteSplice } from '@/lib/bindings'
import type { ListStyle } from '@/lib/list-style'
import { logger } from '@/lib/logger'
import { TASK_STATE_TO_MARKER } from '@/lib/task-states'

export interface PastedBlock {
  /** Below the block pasted into: 0 is its level. */
  depth: number
  content: JSONContent[]
  /** The style its list marker gives, written once the block is saved. */
  listStyle: ListStyle
}

/** The leaves under `node`, in order: its text, line breaks and atoms, and its empty blocks. */
function leavesOf(node: JSONContent): JSONContent[] {
  return node.content === undefined ? [node] : node.content.flatMap(leavesOf)
}

/**
 * Whether `text` reads as its own text: every character but whitespace kept, so
 * no marker, delimiter or escape was taken, and none of it marked (a bare URL
 * is a link).
 */
function holdsNoMarkdown(text: string): boolean {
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
 * The blocks Markdown `text` reads as, in order; none when it holds no
 * Markdown, only lines of text, which ProseMirror's paste makes a block each.
 */
export function pastedBlocks(text: string): PastedBlock[] {
  const normalized = text.replace(/\r\n?/g, '\n')
  if (holdsNoMarkdown(normalized)) return []
  const lines = normalized.split('\n')
  return parsePastedText(normalized).map((block) => ({
    depth: block.depth,
    content: blockContent(block, lines),
    listStyle: block.listStyle ?? 'none',
  }))
}

/** A list or task line with text, as block mode tells one: `-`, `*`, `+`, `1.` or `1)`. */
const LIST_LINE = /^\s*(?:[-*+]|\d{1,9}[.)])\s+\S/

/** The lines of `text` that hold something. */
function filledLines(text: string): string[] {
  return text.split(/\r\n?|\n/).filter((line) => line.trim() !== '')
}

/**
 * Text worth reading as blocks: more than one line holding something, or one
 * list line where it starts its block. After text it stays the text pasted,
 * where its item would drop the marker.
 */
function holdsLines(text: string, startsBlock: boolean): boolean {
  return filledLines(text).length > 1 || (startsBlock && LIST_LINE.test(text))
}

/** `blocks` as a slice of new blocks under `depth`. */
function blocksSlice(schema: Schema, blocks: readonly PastedBlock[], depth: number): Slice {
  const type = schema.nodes[PAGE_BLOCK] as NodeType
  const nodes = blocks.map((block) =>
    type.create(
      { blockId: null, depth: depth + block.depth },
      Fragment.fromJSON(schema, block.content),
    ),
  )
  return new Slice(Fragment.from(nodes), 0, 0)
}

/** A paste's blocks' styles, and whether it starts its block, which then takes the first one's. */
interface PastedStyles {
  styles: ListStyle[]
  atBlockStart: boolean
}

/** Whether `$pos` is where its block's text starts. */
function startsItsBlock($pos: ResolvedPos): boolean {
  return $pos.depth >= 2 && $pos.index(1) === 0 && $pos.parentOffset === 0
}

/** What `text`, pasted at `$context`, brings in; null leaves it to ProseMirror's own paste. */
function pastedSlice(
  text: string,
  $context: ResolvedPos,
  plain: boolean,
): { slice: Slice; styles: PastedStyles } | null {
  const atBlockStart = startsItsBlock($context)
  if (plain || !holdsLines(text, atBlockStart) || insideListOrTable($context)) return null
  const blocks = pastedBlocks(text)
  if (blocks.length === 0) return null
  const depth = $context.depth === 0 ? 0 : depthOf($context.node(1))
  return {
    slice: blocksSlice($context.doc.type.schema, blocks, depth),
    styles: { styles: blocks.map((block) => block.listStyle), atBlockStart },
  }
}

/**
 * The ids of `doc`'s blocks, in order: the id rules give each block one in the
 * dispatch that makes it.
 */
function blockIds(doc: PMNode): string[] {
  return doc.children.map((node) => blockIdOf(node) as string)
}

/**
 * Paste `slice`, whose blocks have no ids for the id rules (`page-block-ids.ts`)
 * to keep, then give each block it landed as the style its item gave: the block
 * the paste was in, which the first joins, and the new ones after it, in order.
 * The first only when the paste starts its block, as block mode's anchor takes
 * it only there. It is no paste event to the paste rules: its text was read as
 * Markdown already, and a delimiter that read escaped stays text, as in block
 * mode.
 */
function pasteWithStyles(
  view: EditorView,
  slice: Slice,
  { styles, atBlockStart }: PastedStyles,
  setStyle: PageListSource['setStyle'],
): void {
  const { state } = view
  const { $from } = state.selection
  const anchor = $from.depth >= 1 ? blockIdOf($from.node(1)) : null
  const before = new Set(blockIds(state.doc))
  view.dispatch(state.tr.replaceSelection(slice).scrollIntoView())
  const ids = blockIds(view.state.doc).filter((id) => id === anchor || !before.has(id))
  ids.forEach((id, k) => {
    // A paste lands as its anchor and one new block per pasted block, one style each.
    const style = styles[k] as ListStyle
    if (style !== 'none' && (k > 0 || atBlockStart)) setStyle(id, style)
  })
}

/**
 * A paste on its way through block mode's block path: its text, and the range of its block it
 * was pasted over, which its holder keeps mapped through each change until it lands.
 */
export interface BlockPathPaste {
  blockId: string
  text: string
  from: number
  to: number
}

/**
 * Whether `text`, pasted over `selection`, goes through block mode's block path: it names a page
 * or holds a foreign form, as one line block mode sends there or as lines read as blocks, pasted
 * within one block's text and outside a list or a table in it, which the splice would cut.
 */
export function goesToBlockPath(text: string, { $from, $to }: Selection): boolean {
  if ($from.depth < 2 || $from.index(0) !== $to.index(0) || insideListOrTable($from)) return false
  return (
    needsBlockPath(text) || (holdsLines(text, startsItsBlock($from)) && onlyBlockPathReads(text))
  )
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
export function pasteAsText(view: EditorView, { from, to, text }: BlockPathPaste): void {
  const { doc } = view.state
  view.dispatch(
    view.state.tr.setSelection(TextSelection.between(doc.resolve(from), doc.resolve(to))),
  )
  view.pasteText(text)
}

/** Block mode's paste into a block, the page store's: the content blocks pasted, none if refused. */
export type PasteBlocks = (
  anchorBlockId: string,
  input: PasteInput,
  splice: PasteSplice,
) => Promise<string[]>

/** What a paste through `paste_blocks` landed as: its blocks, and the text it ended them with. */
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
    const ids = await pasteBlocks(paste.blockId, { kind: 'text', text: paste.text }, splice)
    if (ids.length > 0) return { ids, after: splice.after }
  }
  pasteAsText(view, paste)
  return null
}

/**
 * Leave the caret where a text editor does once `landed` is in the document, as block mode's
 * paste does: in its last block, before the text that followed the range pasted over, in view.
 * Only while the caret is still in the block pasted into.
 */
export function caretAtJoin(view: EditorView, paste: BlockPathPaste, { ids, after }: Landed): void {
  const { doc, selection } = view.state
  const { $head } = selection
  if ($head.depth < 1 || blockIdOf($head.node(1)) !== paste.blockId) return
  let at = -1
  doc.forEach((node, pos) => {
    if (blockIdOf(node) === ids.at(-1)) at = pos
  })
  const block = at === -1 ? null : doc.nodeAt(at)
  if (block === null) return
  const inBlock = posBeforeTail(block, inlineSize(doc.type.schema.nodeFromJSON(parse(after))))
  const pos = inBlock === null ? at + block.nodeSize - 1 : at + 1 + inBlock
  view.dispatch(
    view.state.tr.setSelection(TextSelection.near(doc.resolve(pos), -1)).scrollIntoView(),
  )
}

/** Clipboard `html` from outside our editors, parsed; null for a copy of ours or HTML holding no text. */
function outsideHtml(html: string): ParentNode | null {
  return html.includes('data-pm-slice') ? null : parseUsableHtmlBody(html)
}

/** `body` as the Document text block mode's HTML paste writes. */
async function documentText(body: ParentNode): Promise<string> {
  const [{ createInlineTurndown }, outline] = await Promise.all([
    import('@/editor/inline-turndown'),
    import('@/editor/html-to-blocks'),
  ])
  return outline.outlineToDocument(outline.htmlBodyToOutline(body, createInlineTurndown().inline))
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
    let read: PastedStyles | null = null
    let routed: (() => void) | null = null
    // Whether the text parsed is a paste's, set by each paste's and drop's DOM event before its
    // parse: a drop of text is parsed too, at the drop point, and no `handlePaste` follows it, so
    // a drop claimed here would be lost.
    let pasting: boolean
    // Whether this paste is a plain-text one (Shift, or `pasteText`): set by the parse, which
    // ProseMirror runs before `handlePaste` for a paste it reads as text, and cleared by each
    // paste's DOM event and by the `handlePaste` that reads it.
    let plainPaste: boolean
    const setStyle: PageListSource['setStyle'] = (id, style) => lists?.setStyle(id, style)
    // ProseMirror's own paste, whose event carries no clipboard, so it is not converted again.
    const pasteOwn = (view: EditorView, html: string): void => {
      if (!view.isDestroyed) view.pasteHTML(html)
    }
    const pasteConverted = async (view: EditorView, html: string, body: ParentNode) => {
      try {
        const text = await documentText(body)
        if (view.isDestroyed) return
        const pasted = pastedSlice(text, view.state.selection.$from, false)
        if (pasted !== null) {
          // Open at both ends, as ProseMirror leaves the slice of a text paste, so the first block
          // joins the block pasted into, which keeps its id.
          const slice = Slice.maxOpen(pasted.slice.content)
          pasteWithStyles(view, slice, pasted.styles, setStyle)
        } else if (filledLines(text).length !== 1 || !pasteOneLine(view, text)) {
          pasteOwn(view, html)
        }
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
        const paste = { blockId, text, from: selection.from, to: selection.to }
        routed = () => blockPath(paste)
        return Slice.empty
      }
      const pasted = pastedSlice(text, $context, plain)
      read = pasted?.styles ?? null
      return pasted?.slice ?? null
    }
    return [
      new Plugin({
        props: {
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
              view.dispatch(view.state.tr.replaceSelection(slice).scrollIntoView())
              return true
            }
            // With no clipboard, ProseMirror's own `pasteHTML` (`pasteText` is plain, taken above).
            const clipboard = event.clipboardData
            if (clipboard === null) return false
            const html = clipboard.getData('text/html')
            const body = inCode ? null : outsideHtml(html)
            if (body !== null) {
              void pasteConverted(view, html, body)
              return true
            }
            const styles = read
            read = null
            if (styles !== null) {
              pasteWithStyles(view, slice, styles, setStyle)
              return true
            }
            // Files beside the line go to the block, as block mode's: `page-tasks.ts`, after this.
            if (inCode || html !== '' || clipboard.files.length > 0) return false
            const text = clipboard.getData('text/plain')
            return filledLines(text).length === 1 && pasteOneLine(view, text)
          },
        },
      }),
    ]
  },
})
