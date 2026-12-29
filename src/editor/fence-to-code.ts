// Types only: `BlockTree` reaches this file, and ProseMirror stays out of its chunk.
import type { Command } from '@tiptap/pm/state'

/** Three backticks and at most a language's name. */
const FENCE_RE = /^```([\w+#.-]*)$/

/**
 * Enter after a typed fence that is all of its block starts the code block, as the space after it does
 * (TipTap's input rule). Block mode's Enter and page mode's both take the key before that rule.
 */
export const fenceToCode: Command = ({ selection, schema, tr }, dispatch) => {
  const { $from, empty } = selection
  const { codeBlock } = schema.nodes
  const { parent } = $from
  const alone = $from.depth > 0 && $from.node(-1).childCount === 1
  if (!codeBlock || !empty || !alone || parent.type.name !== 'paragraph') return false
  const fence =
    $from.parentOffset === parent.content.size ? FENCE_RE.exec(parent.textContent) : null
  // A chip beside the backticks is no text.
  if (fence === null || fence[0].length !== parent.content.size) return false
  tr.delete($from.start(), $from.end())
  tr.setBlockType($from.start(), $from.start(), codeBlock, { language: fence[1] || null })
  dispatch?.(tr.scrollIntoView())
  return true
}
