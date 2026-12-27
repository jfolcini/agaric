/**
 * Copying text highlighted over blocks that are not being edited. The browser
 * draws the highlight and holds it; its own copy would carry the app's markup
 * and lose the nesting. This takes the same words from the blocks' content, in
 * the forms every copy has (`block-clipboard.ts`).
 */

import type { Schema } from '@tiptap/pm/model'

import { rowsIn } from '@/components/block-tree/use-block-drag-select'
import { highlightIn, posOfSpan, type TextSpan } from '@/editor/click-caret'
import { notifyUnknownNodeTypeToast } from '@/editor/markdown-serialize-toast'
import { parse, serialize } from '@/editor/markdown-serializer'
import type { DocNode } from '@/editor/types'
import { writeCopy } from '@/lib/clipboard'
import type { ListStyle } from '@/lib/list-style'
import type { FlatBlock } from '@/lib/tree-utils'
import { forEachPageStore } from '@/stores/page-blocks'

interface HighlightedBlock {
  block: FlatBlock
  style: ListStyle
  span: TextSpan
}

const WHOLE: TextSpan = { from: null, to: null }

/** The blocks the page's highlight covers, in the order shown, each with its part of it. */
export function highlightedBlocks(): HighlightedBlock[] {
  const selection = getSelection()
  if (selection === null || selection.isCollapsed) return []
  const range = selection.getRangeAt(0)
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
    return [{ block, style: row.dataset['list'] as ListStyle, span }]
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

/** Copy `blocks`' highlighted words. */
export async function copyHighlight(
  blocks: readonly HighlightedBlock[],
  schema: Schema,
): Promise<void> {
  const [{ copiedForms, copiedTextForms, documentTextOf }, { selectedText }, { TextSelection }] =
    await Promise.all([
      import('@/editor/block-clipboard'),
      import('@/editor/extensions/copy-forms'),
      import('@tiptap/pm/state'),
    ])
  const parts = blocks.map(({ block, style, span }) => {
    const doc = schema.nodeFromJSON(parse(block.content ?? ''))
    return { block, style, doc, ...posOfSpan(doc, span) }
  })
  // A highlight can end before the first letter of a block, or start after the last.
  if (parts.length > 1 && parts.at(-1)?.from === parts.at(-1)?.to) parts.pop()
  if (parts.length > 1 && parts[0]?.from === parts[0]?.to) parts.shift()
  const [only] = parts
  if (only === undefined) return
  if (parts.length === 1) {
    const selection = TextSelection.create(only.doc, only.from, only.to)
    const text = selectedText({ doc: only.doc, selection, schema })
    await writeCopy(copiedTextForms(text, serialize(text, notifyUnknownNodeTypeToast)))
    return
  }
  const shown = parts.map(({ block, style, doc, from, to }) => ({
    depth: block.depth,
    style,
    todoState: block.todo_state,
    doc: doc.cut(from, to).toJSON() as DocNode,
  }))
  await writeCopy(copiedForms(documentTextOf(shown)))
}
