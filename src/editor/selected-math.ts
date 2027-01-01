/**
 * The equation the selection is on, and opening its LaTeX field from outside the node view
 * (`MathNodeView.tsx`). Types only from ProseMirror: `use-block-keyboard.ts` runs before the
 * editor chunk loads.
 */

import type { Node as PMNode } from '@tiptap/pm/model'
import type { EditorState, NodeSelection } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'

/** The equation `state` has selected as a node, or null. */
export function selectedMath({ selection }: Pick<EditorState, 'selection'>): PMNode | null {
  if (!('node' in selection)) return null
  const { node } = selection as NodeSelection
  return node.type.name === 'math_block' || node.type.name === 'math_inline' ? node : null
}

/**
 * Equations just written, by typing one or closing its LaTeX field, until the selection
 * leaves them (`MathKeys`).
 */
export const writtenMath = new WeakSet<PMNode>()

/**
 * Whether block mode's Enter opens the LaTeX of the equation selected: after one just
 * written it starts the next block, as after any text.
 */
export function enterOpensMath(state: Pick<EditorState, 'selection'>): boolean {
  const node = selectedMath(state)
  return node !== null && !writtenMath.has(node)
}

/**
 * Whether a display equation just written is selected, where page mode's Enter starts a line under
 * it. Not one in a line of text, which a split over the selection would delete.
 */
export function onWrittenMathBlock(state: Pick<EditorState, 'selection'>): boolean {
  const node = selectedMath(state)
  return node?.type.name === 'math_block' && writtenMath.has(node)
}

/** Open the LaTeX field of the equation at `pos`, as a press on it does. */
export function openMathSource(view: EditorView, pos: number): void {
  const dom = view.nodeDOM(pos)
  if (dom instanceof HTMLElement) dom.querySelector<HTMLElement>('[data-math-open]')?.click()
}
