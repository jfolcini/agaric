/**
 * The block and caret being edited, kept while a dialog has the focus: the blur
 * saves the block and empties its roving editor, so a link inserted from the
 * command palette has to reopen it where the caret was.
 */
import type { Node as PMNode, ResolvedPos } from '@tiptap/pm/model'
import type { Editor } from '@tiptap/react'

import { getActiveEditor, getActiveRoving } from '@/editor/active-editor'
import type { TextPoint, TextSpan } from '@/editor/click-caret'
import { useBlockStore } from '@/stores/blocks'
import { forEachPageStore } from '@/stores/page-blocks'

/**
 * Reopens the held block with its caret, at the end of the text when what held the caret is gone
 * (leaving a block takes a property line or a second paragraph out of it). Null, changing nothing,
 * when the block is gone.
 */
export type ReopenHeldCaret = () => Editor | null

function storedText(blockId: string): string | undefined {
  let text: string | undefined
  forEachPageStore((_pageId, store) => {
    const block = store.getState().blocksById.get(blockId)
    if (block !== undefined) text = block.content ?? ''
  })
  return text
}

/**
 * Where position `pos` of `held` is in `now`; null when it is in what differs. A mark or a kind of
 * block that changed before it counts, once the text changed too.
 */
function mapped(pos: number, held: PMNode, now: PMNode): number | null {
  // Marks and the kind of block take no positions: the save moves a bold run's trailing space out
  // of the bold, and a task's marker out of the text.
  if (now.content.size === held.content.size && now.textContent === held.textContent) return pos
  const start = held.content.findDiffStart(now.content)
  const end = held.content.findDiffEnd(now.content)
  if (start === null || end === null || pos <= start) return pos
  // What the start matched, the end may have matched again.
  const overlap = Math.max(0, start - Math.min(end.a, end.b))
  return pos >= end.a + overlap ? pos + end.b - end.a : null
}

/** The block being edited and what is selected in it; null when no block's roving editor has the focus. */
export function editedSpan(): { blockId: string; span: TextSpan } | null {
  const editor = getActiveEditor()
  const blockId = getActiveRoving()?.activeBlockId
  if (!editor?.isFocused || !blockId) return null
  const { $from, $to } = editor.state.selection
  const point = (at: ResolvedPos): TextPoint => ({
    textOffset: at.doc.textBetween(0, at.pos, '', () => '').length,
    bias: at.nodeBefore?.isText ? 'before' : 'after',
  })
  return { blockId, span: { from: point($from), to: point($to) } }
}

/** Null when no block's roving editor has the focus. */
export function holdCaret(): ReopenHeldCaret | null {
  const editor = getActiveEditor()
  const roving = getActiveRoving()
  if (!editor?.isFocused || !roving?.activeBlockId) return null
  const blockId = roving.activeBlockId
  const { from, to } = editor.state.selection
  const held = editor.state.doc
  return () => {
    const text = storedText(blockId)
    if (editor.isDestroyed || roving.activeBlockId !== null || text === undefined) return null
    useBlockStore.getState().setFocused(blockId)
    roving.mount(blockId, text)
    const now = editor.state.doc
    const start = mapped(from, held, now)
    const end = mapped(to, held, now)
    editor.commands.setTextSelection(
      start === null || end === null ? now.content.size : { from: start, to: end },
    )
    return editor
  }
}
