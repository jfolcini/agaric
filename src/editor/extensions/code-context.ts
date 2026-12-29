/** Whether a place in the document is code, where Markdown and picker signs are typed as they stand. */

import { InputRule } from '@tiptap/core'
import type { EditorState } from '@tiptap/pm/state'

/** Whether `pos` is in a code block or inline code, where TipTap runs no input rule either. */
export function inCode(state: EditorState, pos: number): boolean {
  const $pos = state.doc.resolve(pos)
  if ($pos.parent.type.spec.code) return true
  return ($pos.nodeBefore ?? $pos.nodeAfter)?.marks.some((mark) => mark.type.spec.code) ?? false
}

/** Whether a backtick typed before `pos` in its textblock still waits for the one that makes it code. */
export function inUnclosedCode(state: EditorState, pos: number): boolean {
  const $pos = state.doc.resolve(pos)
  let backticks = 0
  $pos.parent.content.cut(0, $pos.parentOffset).forEach((node) => {
    if (node.marks.some((mark) => mark.type.spec.code)) return
    backticks += node.text?.match(/`/g)?.length ?? 0
  })
  return backticks % 2 === 1
}

/** `rule`, but for what it finds in code still being typed: made a mark there, it would lose its signs. */
export function outsideUnclosedCode(rule: InputRule): InputRule {
  return new InputRule({
    find: rule.find,
    undoable: rule.undoable,
    handler: (props) =>
      inUnclosedCode(props.state, props.range.from) ? null : rule.handler(props),
  })
}
