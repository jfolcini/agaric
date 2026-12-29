/**
 * The equation the selection is on, and opening its LaTeX field from outside the node view
 * (`MathNodeView.tsx`). Types only from ProseMirror: `use-block-keyboard.ts` runs before the
 * editor chunk loads.
 */

import type { EditorState, NodeSelection } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'

/** The position of the equation `state` has selected as a node, or null. */
export function selectedMath({ selection }: Pick<EditorState, 'selection'>): number | null {
  if (!('node' in selection)) return null
  const { type } = (selection as NodeSelection).node
  return type.name === 'math_block' || type.name === 'math_inline' ? selection.from : null
}

/** Open the LaTeX field of the equation at `pos`, as a press on it does. */
export function openMathSource(view: EditorView, pos: number): void {
  const dom = view.nodeDOM(pos)
  if (dom instanceof HTMLElement) dom.querySelector<HTMLElement>('[data-math-open]')?.click()
}
