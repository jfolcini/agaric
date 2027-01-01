/**
 * The *Edit as Markdown* buffer's document: the page's markdown
 * as plain-text lines, each carrying the id of the block that starts on it. A
 * line is text alone, with no marks, input rules or node conversions, so it
 * shows its markdown as typed, and the ids travel beside the text, never in it.
 *
 * An id belongs to the start of its line and follows it through every edit, as
 * the save reads it (`read_by_line`): a block is the one whose id the line it
 * starts on carries. So Enter keeps the id on the line where the text it splits
 * starts, joining two lines keeps the first line's (D-e) and drops the second's,
 * and a cut takes the id of each line whose start it removes with its line
 * break or the rest of its text, so pasting that text where a line starts
 * moves the block, while a cut of only a line's start leaves the line its id.
 * Dragging lines within the buffer moves them as a cut and a paste do. A line
 * whose start no edit moved keeps the id it has; a new line has none. A paste
 * or a drop brings in only the page's own ids, so lines from another page's
 * buffer are new blocks.
 */

import { Extension, type JSONContent, Node } from '@tiptap/core'
import Text from '@tiptap/extension-text'
import type { NodeType, Node as PMNode, Schema } from '@tiptap/pm/model'
import { Fragment, Slice } from '@tiptap/pm/model'
import { type Command, Plugin, TextSelection, type Transaction } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'

import { ComposedWord } from '@/editor/extensions/composed-word'
import { KeyboardPaste } from '@/editor/extensions/keyboard-paste'
import { copiedReference, openedBrackets } from '@/editor/extensions/ref-paste'
import { ShiftEnterInput } from '@/editor/extensions/shift-enter-input'
import { UndoRedoKeys } from '@/editor/extensions/undo-redo'
import { markdownSource } from '@/editor/inline-turndown'
import { copiedDocumentText, isBufferCopy, SOURCE_LINE_ATTR } from '@/editor/pasted-input'
import {
  fenceAfter,
  fenceBefore,
  frontMatterEnd,
  isBlank,
  siblingHead,
} from '@/editor/source-buffer-blocks'
import { withoutFiles } from '@/editor/source-buffer-document'
import { SourceBufferKeys } from '@/editor/source-buffer-keys'
import { clampSelectionToTokens, SourceBufferUlids } from '@/editor/source-buffer-ulids'
import {
  blockIdOf,
  dragAway,
  idsAfter,
  pasteKeepingIds,
  type Tokens,
  withPageIds,
} from '@/editor/token-ids'
import { rememberCopy } from '@/lib/clipboard'

export interface SourceLines {
  text: string
  /** One entry per line of `text`: the id of the block that starts on it. */
  lineIds: Array<string | null>
}

const SourceDocument = Node.create({
  name: 'doc',
  topNode: true,
  content: 'line+',
  addAttributes() {
    return { propertyNames: { default: [] } }
  },
})

const SourceLine = Node.create({
  name: 'line',
  content: 'text*',
  marks: '',
  // Indentation is markdown here: a pasted line keeps its leading spaces.
  whitespace: 'pre',
  addAttributes() {
    return {
      blockId: {
        default: null,
        parseHTML: (element) => element.getAttribute('data-block-id'),
        renderHTML: (attributes) =>
          attributes['blockId'] == null ? {} : { 'data-block-id': attributes['blockId'] },
      },
    }
  },
  parseHTML() {
    return [{ tag: `div[${SOURCE_LINE_ATTR}]` }]
  },
  renderHTML({ HTMLAttributes }) {
    return ['div', { [SOURCE_LINE_ATTR]: '', ...HTMLAttributes }, 0]
  },
})

/**
 * `lines` as the buffer's document: a line node per line of the text, under its id.
 * `propertyNames` are the names beyond a to z of the page's space (`PageBuffer`).
 */
export function linesContent(
  { text, lineIds }: SourceLines,
  propertyNames: readonly string[] = [],
): JSONContent {
  return {
    type: 'doc',
    attrs: { propertyNames },
    content: text.split('\n').map((line, i) => {
      const node: JSONContent = { type: 'line', attrs: { blockId: lineIds[i] ?? null } }
      if (line !== '') node.content = [{ type: 'text', text: line }]
      return node
    }),
  }
}

/** The buffer's lines: their text joined with `\n`, and each line's id in order. */
export function readLines(doc: PMNode): SourceLines {
  const lines: string[] = []
  const lineIds: Array<string | null> = []
  doc.forEach((line) => {
    lines.push(line.textContent)
    lineIds.push(blockIdOf(line))
  })
  return { text: lines.join('\n'), lineIds }
}

// Indentation, a list marker, then a task checkbox, each followed by blanks or
// the end: the one marker a Document line opens with.
const LIST_PREFIX = /^[ \t]*(?:[-*+]|\d{1,9}[.)])(?:[ \t]+|$)(?:\[[ xX/-]\](?:[ \t]+|$))?/

/**
 * The list prefix `line` starts with: its length, and the prefix Enter starts
 * the next line with, `null` when the line holds nothing else and Enter ends
 * the list. `null` for a line that is no list item.
 */
function listContinuation(line: string): { length: number; next: string | null } | null {
  const prefix = LIST_PREFIX.exec(line)?.[0]
  if (prefix === undefined) return null
  if (line.slice(prefix.length).trim() === '') return { length: prefix.length, next: null }
  const next = prefix
    .replace(/\d+(?=[.)])/, (n) => String(Number(n) + 1))
    .replace(/\[[^\]]\]/, '[ ]')
  return { length: prefix.length, next }
}

/**
 * A blank line under the empty line the cursor is on when a list line follows
 * it: what is typed there would be a paragraph right above the list, and a
 * numbered item past the first cannot interrupt a paragraph, so the rest of
 * the list would read as that paragraph's lines.
 */
function separateFromList(tr: Transaction): void {
  const { $from } = tr.selection
  const next = tr.doc.maybeChild($from.index(0) + 1)
  if (next !== null && LIST_PREFIX.test(next.textContent)) {
    tr.insert($from.after(), $from.parent.type.create())
  }
}

/**
 * Enter: split the line at the cursor, as page mode's Enter makes a new block.
 * A list line goes on with its marker on the new line, and a line
 * holding only its marker loses it, ending the list, as GitHub and Obsidian
 * do, with a blank line left so what is typed next is a block of its
 * own, and another under the cursor where a list line follows. Any other line
 * with text before the cursor starts a sibling of the block it is in, at that
 * block's depth, as the writer places one (`siblingHead`): after a blank line,
 * at the block's column, with a list block's style or a heading's level; with
 * none before the cursor, the line moves down with the caret at its text, as
 * page mode's Enter at a block's start leaves it; in the front matter and in
 * a fenced code block, where a line is no block, Enter breaks the line and
 * nothing more.
 */
const splitLine: Command = (state, dispatch) => {
  const tr = state.tr.deleteSelection()
  const { $from } = tr.selection
  if (!$from.parent.isTextblock) return false
  const text = $from.parent.textContent
  const before = text.slice(0, $from.parentOffset)
  const moved = text.slice($from.parentOffset)
  const index = $from.index(0)
  const list = listContinuation(text)
  const texts: string[] = []
  tr.doc.forEach((line) => texts.push(line.textContent))
  const inCode = fenceAfter(fenceBefore(tr.doc, index), before) !== null
  if (inCode || index < frontMatterEnd(texts)) {
    tr.split($from.pos)
  } else if (list !== null && $from.parentOffset >= list.length) {
    if (list.next === null) {
      tr.delete($from.start(), $from.end()).split($from.start())
      separateFromList(tr)
    } else {
      tr.split($from.pos).insertText(list.next)
    }
  } else if (isBlank(before) && !isBlank(moved)) {
    // The indentation is the block's place, so the text moved keeps it.
    tr.split($from.pos).insertText(before)
    const head = list?.length ?? /^[ \t]*(?:#{1,6}[ \t]+)?/.exec(text)?.[0].length ?? 0
    tr.setSelection(TextSelection.create(tr.doc, tr.selection.from - before.length + head))
  } else if (list !== null || isBlank(before)) {
    tr.split($from.pos)
  } else {
    // The text moved starts the sibling: its own blanks would place it elsewhere.
    const blanks = /^[ \t]*/.exec(moved)?.[0].length ?? 0
    const sibling = siblingHead(tr.doc, index, moved.length > blanks)
    tr.split($from.pos)
    if (sibling.blank) tr.split(tr.selection.from)
    tr.delete(tr.selection.from, tr.selection.from + blanks).insertText(sibling.head)
    if (sibling.blank && moved.length === blanks) separateFromList(tr)
  }
  dispatch?.(tr.scrollIntoView())
  return true
}

function lineType(schema: Schema): NodeType {
  return schema.topNodeType.contentMatch.defaultType as NodeType
}

/** `text` as pasted lines: one per line of it, none with an id. */
function textLines(schema: Schema, text: string): Slice {
  const lines = text
    .split(/\r\n?|\n/)
    .map((line) => lineType(schema).create(null, line === '' ? null : schema.text(line)))
  return new Slice(Fragment.from(lines), 1, 1)
}

/**
 * The text a paste or a drop holds: a copy of ours as the Document text it was made from, a web
 * page's as Markdown.
 */
function textIn(data: DataTransfer | null): string {
  const [html, plain] = [data?.getData('text/html') ?? '', data?.getData('text/plain') ?? '']
  const own = copiedDocumentText(html, plain)
  return own === null ? (markdownSource(html) ?? plain) : withoutFiles(own)
}

/** What a paste or a drop brings in: a buffer's lines, or anything else as its text (D-a). */
function incoming(
  schema: Schema,
  data: DataTransfer | null,
  slice: Slice,
  pageIds: ReadonlySet<string | null>,
): Slice {
  const html = data?.getData('text/html') ?? ''
  return isBufferCopy(html) ? withPageIds(slice, pageIds) : textLines(schema, textIn(data))
}

/**
 * Paste `slice` over `tr`'s selection as a text editor pastes lines: its first
 * line joins the text before the cursor, its last the text after. Pasted where
 * a line starts, a cut line pasted there is a move (`pasteKeepingIds`).
 */
function pasteLines(tr: Transaction, slice: Slice): Transaction {
  const lines =
    slice.content.firstChild?.isTextblock === true ? new Slice(slice.content, 1, 1) : slice
  const { $from } = tr.selection
  return pasteKeepingIds(tr, lines, $from.parent.isTextblock && $from.parentOffset === 0)
}

/** A line's first token is its first character, or its end; its last, its last character. */
const LINE_TOKENS: Tokens = {
  first: (_line, offset) => offset + 1,
  last: (line, offset) => offset + Math.max(line.content.size, 1),
}

/** `Shift+Enter`: break the line at the cursor, a line break in the same block (#5160 D3, #5691 D1). */
export const breakLine: Command = (state, dispatch) => {
  const tr = state.tr.deleteSelection()
  const { $from } = tr.selection
  if (!$from.parent.isTextblock) return false
  dispatch?.(tr.split($from.pos).scrollIntoView())
  return true
}

interface SourceBufferOptions {
  /** The page's line ids as the buffer loaded them: the only ids a paste or a drop brings in. */
  pageIds: ReadonlySet<string | null>
}

/** The lines of `slice` as typed. */
const linesText = ({ content }: Slice): string => content.textBetween(0, content.size, '\n')

/** A picture cut out of the text keeps its file, for where it is pasted (`deleteRemovedPictures`). */
function rememberLines({ state }: EditorView): void {
  if (state.selection.empty) return
  const text = linesText(state.selection.content())
  rememberCopy({ documentText: text, html: '', text })
}

const SourceBufferBehaviour = Extension.create<SourceBufferOptions>({
  name: 'sourceBuffer',
  // Ahead of TipTap's own Enter, clipboard and drop handling.
  priority: 1000,
  addOptions() {
    return { pageIds: new Set() }
  },
  addKeyboardShortcuts() {
    return {
      Enter: ({ editor }) => splitLine(editor.state, editor.view.dispatch),
      'Shift-Enter': ({ editor }) => breakLine(editor.state, editor.view.dispatch),
    }
  },
  addProseMirrorPlugins() {
    const { pageIds } = this.options
    return [
      new Plugin({
        appendTransaction(transactions, oldState, newState) {
          if (!transactions.some((tr) => tr.docChanged)) return null
          const ids = idsAfter(transactions, oldState.doc, newState.doc, LINE_TOKENS)
          const tr = newState.tr
          newState.doc.forEach((line, offset, i) => {
            if (blockIdOf(line) !== ids[i]) tr.setNodeAttribute(offset, 'blockId', ids[i])
          })
          return tr.docChanged ? tr : null
        },
        props: {
          // The lines as typed, one per line: no id leaves the buffer as text (D-a).
          clipboardTextSerializer: linesText,
          handleDOMEvents: { copy: rememberLines, cut: rememberLines },
          clipboardTextParser: (text, $context) => textLines($context.doc.type.schema, text),
          handlePaste(view, event, slice) {
            const pasted = incoming(view.state.schema, event.clipboardData, slice, pageIds)
            const { tr, selection } = view.state
            // A copied reference takes the `((` or `[[` it was pasted after with
            // it, but not in a fence, where those are code.
            const text = textIn(event.clipboardData)
            const inFence = fenceBefore(tr.doc, selection.$from.index(0)) !== null
            const start =
              inFence || copiedReference(text) === null ? null : openedBrackets(view.state)
            if (start !== null) tr.delete(start, selection.from)
            // A paste that would split a ULID token lands beside it.
            view.dispatch(pasteLines(clampSelectionToTokens(tr), pasted))
            return true
          },
          handleDrop(view, event, slice, moved) {
            const dropped = incoming(view.state.schema, event.dataTransfer, slice, pageIds)
            const at = view.posAtCoords({ left: event.clientX, top: event.clientY })
            if (at === null || dropped.size === 0) return false
            const tr = view.state.tr
            if (moved) dragAway(tr, LINE_TOKENS)
            tr.setSelection(TextSelection.near(tr.doc.resolve(tr.mapping.map(at.pos))))
            view.focus()
            view.dispatch(pasteLines(tr, dropped).setMeta('uiEvent', 'drop'))
            return true
          },
        },
      }),
    ]
  },
})

/** The buffer's extensions, for a page whose lines carried `pageIds` as loaded. */
export function sourceBufferExtensions(pageIds: ReadonlyArray<string | null>) {
  return [
    SourceDocument,
    SourceLine,
    Text,
    UndoRedoKeys,
    SourceBufferBehaviour.configure({ pageIds: new Set(pageIds) }),
    SourceBufferKeys,
    SourceBufferUlids,
    ShiftEnterInput,
    KeyboardPaste,
    ComposedWord,
  ]
}
