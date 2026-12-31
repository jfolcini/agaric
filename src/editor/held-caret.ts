/**
 * The block and caret being edited, kept while a dialog has the focus: the blur
 * saves the block and empties its roving editor, so a link inserted from the
 * command palette has to reopen it where the caret was.
 */
import type { Node as PMNode, ResolvedPos } from '@tiptap/pm/model'
import type { Editor, TiptapEditorHTMLElement } from '@tiptap/react'

import { getActiveEditor, getActiveRoving } from '@/editor/active-editor'
import type { TextPoint, TextSpan } from '@/editor/click-caret'
import { takesBuiltQuery } from '@/lib/query-utils'
import { useBlockStore } from '@/stores/blocks'
import { forEachPageStore } from '@/stores/page-blocks'

/**
 * Reopens the held block with its caret, at the end of the text when what held the caret is gone
 * (leaving a block takes a property line or a second paragraph out of it). Null, changing nothing,
 * when the block is gone, blocks have been selected since, or a query was written to it, whose list
 * the open text would hide.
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

/** By block, what will give its caret back once it closes. */
const holds = new Map<string, Set<Promise<void>>>()

/** Keeps block `blockId`, left empty, from being cleaned up until the returned function is called. */
export function keepHeldBlock(blockId: string): () => void {
  let resolve = (): void => {}
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  const all = holds.get(blockId) ?? new Set()
  holds.set(blockId, all.add(promise))
  return () => {
    all.delete(promise)
    if (all.size === 0) holds.delete(blockId)
    resolve()
  }
}

/** Whether something will give block `blockId` its caret back. */
export function isHeldBlock(blockId: string): boolean {
  return holds.has(blockId)
}

/** Resolves once nothing is left that may give block `blockId` its caret back. */
export async function heldBlockLetGo(blockId: string): Promise<void> {
  for (let all = holds.get(blockId); all; all = holds.get(blockId)) await Promise.all(all)
}

/**
 * Gives block `blockId` the focus: its editor where one has opened meanwhile, else at its start, if
 * what kept it from its caret also closed it. An editor still to come takes the focus itself. False
 * where the block is gone, or blocks have been selected since.
 */
export function openAgain(blockId: string): boolean {
  const { focusedBlockId, selectedBlockIds, setFocused } = useBlockStore.getState()
  if (focusedBlockId === blockId) {
    const text = document.querySelector<TiptapEditorHTMLElement>(
      `[data-block-id="${blockId}"] .ProseMirror`,
    )
    text?.editor?.view.focus()
    return true
  }
  if (focusedBlockId !== null || selectedBlockIds.length > 0) return false
  if (storedText(blockId) === undefined) return false
  setFocused(blockId, 'start')
  return true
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
  const heldText = roving.getMarkdown()?.trim()
  return () => {
    const text = storedText(blockId)
    const { selectedBlockIds, setFocused } = useBlockStore.getState()
    if (editor.isDestroyed || roving.activeBlockId !== null || text === undefined) return null
    if (selectedBlockIds.length > 0) return null
    if (text !== '' && text.trim() !== heldText && takesBuiltQuery(text)) return null
    setFocused(blockId)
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
