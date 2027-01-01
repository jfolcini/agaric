/**
 * Copying text highlighted over blocks that are not being edited. The browser
 * draws the highlight and holds it; its own copy would carry the app's markup
 * and lose the nesting. This takes the same words from the blocks' content, in
 * the forms every copy has (`block-clipboard.ts`). `highlight-remove.ts` removes
 * the words it copies.
 */

import type { Schema } from '@tiptap/pm/model'

import { rowsIn } from '@/components/block-tree/use-block-drag-select'
import { highlightIn, posOfSpan, type TextSpan } from '@/editor/click-caret'
import { notifyUnknownNodeTypeToast } from '@/editor/markdown-serialize-toast'
import { parse, serialize } from '@/editor/markdown-serializer'
import type { DocNode } from '@/editor/types'
import { extraPropertiesOf } from '@/hooks/useExtraBlockProperties'
import { unwrap } from '@/lib/app-error'
import { commands } from '@/lib/bindings'
import { writeCopy } from '@/lib/clipboard'
import type { ListStyle } from '@/lib/list-style'
import type { FlatBlock } from '@/lib/tree-utils'
import { forEachPageStore } from '@/stores/page-blocks'

interface HighlightedBlock {
  block: FlatBlock
  style: ListStyle
  span: TextSpan
  /** The highlight ends in an embed, a query or a diagram, or at a picture: `span` cannot tell where. */
  cutInto: boolean
  /** The highlight ends before what is attached to the block, which shows under its text. */
  attachedAfter: boolean
  /** The highlight starts after its last letter. */
  touched: boolean
}

const WHOLE: TextSpan = { from: null, to: null }

/** Whether `box` shows words, a picture or a divider from `start`, or its own, up to `end`, or its own. */
function shows(box: Node, start?: [Node, number], end?: [Node, number]): boolean {
  const part = document.createRange()
  part.selectNodeContents(box)
  // A point that is not in the box leaves nothing on its side.
  if (start) part.setStart(...start)
  if (end) part.setEnd(...end)
  return part.toString().trim() !== '' || part.cloneContents().querySelector('img, hr') !== null
}

/** The blocks the page's highlight covers, in the order shown, each with its part of it. */
export function highlightedBlocks(): HighlightedBlock[] {
  const selection = getSelection()
  if (selection === null || selection.isCollapsed) return []
  const range = selection.getRangeAt(0)
  const end: [Node, number] = [range.endContainer, range.endOffset]
  const showsOutside = (box: Node) =>
    shows(box, undefined, [range.startContainer, range.startOffset]) || shows(box, end)
  return rowsIn(document).flatMap((row) => {
    if (!range.intersectsNode(row)) return []
    let block: FlatBlock | undefined
    forEachPageStore((_pageId, store) => {
      block ??= store.getState().blocksById.get(row.getAttribute('data-block-id') ?? '')
    })
    if (block === undefined) return []
    // A row out of view, a query's or an embed's shows no text of its own: it goes whole, unless
    // the highlight is of words inside it, which are not this block's.
    const text = row.querySelector(`.block-static[data-block-id="${block.id}"]`)
    if (text === null && row.contains(range.commonAncestorContainer)) return []
    const span = text === null ? WHOLE : highlightIn(text, block.content ?? '')
    if (span === null) return []
    const box = text ?? row
    const attached = row.querySelector('[data-testid="attachment-section"]')
    return [
      {
        block,
        style: row.dataset['list'] as ListStyle,
        span,
        // In front of a picture that starts the text, `span` ends after it.
        cutInto: showsOutside(box) && ((!span.from && !span.to) || !shows(box, undefined, end)),
        attachedAfter: attached !== null && showsOutside(attached),
        touched: !shows(box, [range.startContainer, range.startOffset]),
      },
    ]
  })
}

/** The words highlighted in one row that are not its block's own, such as an embed's; '' for none. */
export function highlightedWords(): string {
  const selection = getSelection()
  if (selection === null || selection.isCollapsed) return ''
  const root = selection.getRangeAt(0).commonAncestorContainer
  const inRow = rowsIn(document).some((row) => row.contains(root))
  return inRow ? selection.toString() : ''
}

/**
 * `blocks` with their documents, and where the highlighted part of each is. Less a first or last
 * one that is only touched: a highlight can end before a block's first letter, or start after its last.
 */
export function highlightedParts(blocks: readonly HighlightedBlock[], schema: Schema) {
  const parts = blocks.map((highlighted) => {
    const doc = schema.nodeFromJSON(parse(highlighted.block.content ?? ''))
    return { ...highlighted, doc, ...posOfSpan(doc, highlighted.span) }
  })
  if (parts.length > 1 && parts.at(-1)?.from === parts.at(-1)?.to) parts.pop()
  if (parts.length > 1 && parts[0]?.from === parts[0]?.to) parts.shift()
  return parts
}

export type HighlightedPart = ReturnType<typeof highlightedParts>[number]

/** Whether the highlight takes all of a block, and so what is attached to it. */
function isWhole({ doc, from, to, cutInto, attachedAfter }: HighlightedPart): boolean {
  const all = posOfSpan(doc, WHOLE)
  return !cutInto && !attachedAfter && from <= all.from && to >= all.to
}

/** Copy `blocks`' highlighted words, and the files of the blocks highlighted whole, less those of `staying`. */
export async function copyHighlight(
  blocks: readonly HighlightedBlock[],
  schema: Schema,
  staying: ReadonlySet<string> = new Set(),
): Promise<void> {
  const [{ copiedForms, copiedTextForms, documentTextOf }, { selectedText }, { TextSelection }] =
    await Promise.all([
      import('@/editor/block-clipboard'),
      import('@/editor/extensions/copy-forms'),
      import('@tiptap/pm/state'),
    ])
  const parts = highlightedParts(blocks, schema)
  const [only] = parts
  if (only === undefined) return
  if (parts.length === 1) {
    const selection = TextSelection.create(only.doc, only.from, only.to)
    const text = selectedText({ doc: only.doc, selection, schema })
    await writeCopy(copiedTextForms(text, serialize(text, notifyUnknownNodeTypeToast)))
    return
  }
  const ids = parts
    .filter((part) => isWhole(part) && !staying.has(part.block.id))
    .map(({ block }) => block.id)
  const [attached, properties] = await Promise.all([
    commands.listAttachmentsBatch(ids).then(unwrap),
    commands.getBatchProperties(ids).then(unwrap),
  ])
  const shown = parts.map(({ block, style, doc, from, to }) => ({
    depth: block.depth,
    style,
    todoState: block.todo_state,
    doc: doc.cut(from, to).toJSON() as DocNode,
    files: attached[block.id] ?? [],
    properties: extraPropertiesOf(properties[block.id] ?? []),
  }))
  await writeCopy(copiedForms(documentTextOf(shown)))
}
