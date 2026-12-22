/**
 * The block and caret being edited, kept while a dialog has the focus: the blur
 * saves the block and empties its roving editor, so a link inserted from the
 * command palette has to reopen it where the caret was.
 */
import type { Node as PMNode } from '@tiptap/pm/model'
import type { Editor } from '@tiptap/react'

import { getActiveEditor, getActiveRoving } from '@/editor/active-editor'
import { parse } from '@/editor/markdown-serializer'
import { useBlockStore } from '@/stores/blocks'
import { forEachPageStore } from '@/stores/page-blocks'

/** Reopens the held block with its caret; null, changing nothing, when its text is not the held one. */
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
 * A document but for its marks, which take no positions: the save moves a bold
 * run's trailing space out of the bold.
 */
function unmarked(doc: PMNode): string {
  const parts: string[] = []
  doc.descendants((node, pos) => {
    parts.push(node.text ?? `\n${pos} ${node.type.name} ${JSON.stringify(node.attrs)}\n`)
  })
  return parts.join('')
}

/** Null when no block's roving editor has the focus. */
export function holdCaret(): ReopenHeldCaret | null {
  const editor = getActiveEditor()
  const roving = getActiveRoving()
  if (!editor?.isFocused || !roving?.activeBlockId) return null
  const blockId = roving.activeBlockId
  const { from, to } = editor.state.selection
  const held = unmarked(editor.state.doc)
  return () => {
    const text = storedText(blockId)
    if (editor.isDestroyed || roving.activeBlockId !== null || text === undefined) return null
    if (unmarked(editor.schema.nodeFromJSON(parse(text))) !== held) return null
    useBlockStore.getState().setFocused(blockId)
    roving.mount(blockId, text)
    editor.commands.setTextSelection({ from, to })
    return editor
  }
}
