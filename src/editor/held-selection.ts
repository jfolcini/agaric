/**
 * A selection held while a block's document is replaced: the block remounts as it is
 * indented or moved, or its text is written anew as another kind (a heading, a quote).
 * Each end is the textblock it is in, by its order, and how far into it: the wrappers a
 * kind adds shift positions, never these.
 */

import type { Node as PMNode } from '@tiptap/pm/model'
import type { Editor } from '@tiptap/react'

interface TextPlace {
  block: number
  offset: number
}

export interface HeldSelection {
  anchor: TextPlace
  head: TextPlace
}

function textblocks(root: PMNode): { start: number; size: number }[] {
  const found: { start: number; size: number }[] = []
  root.descendants((node, pos) => {
    if (node.isTextblock) found.push({ start: pos + 1, size: node.content.size })
    return !node.isTextblock
  })
  return found
}

/** The places of `anchor` and `head`, positions in `root`'s content; null when either is in no text of it. */
export function holdSelection(
  root: PMNode,
  { anchor, head }: { anchor: number; head: number },
): HeldSelection | null {
  const blocks = textblocks(root)
  const placeOf = (pos: number): TextPlace | null => {
    const block = blocks.findLastIndex(({ start }) => start <= pos)
    const at = blocks[block]
    return at === undefined || pos > root.content.size
      ? null
      : { block, offset: Math.min(pos - at.start, at.size) }
  }
  const from = placeOf(anchor)
  const to = placeOf(head)
  return from === null || to === null ? null : { anchor: from, head: to }
}

/** What is selected in `editor`; null without one. */
export function holdEditorSelection(editor: Editor | null): HeldSelection | null {
  return editor && holdSelection(editor.state.doc, editor.state.selection)
}

/** Where `held` is in `root`'s content, `from` its anchor; past the text there is, the text's end. */
export function heldIn(
  root: PMNode,
  { anchor, head }: HeldSelection,
): { from: number; to: number } | null {
  const blocks = textblocks(root)
  const last = blocks.at(-1)
  if (last === undefined) return null
  const posOf = ({ block, offset }: TextPlace): number => {
    const at = blocks[block]
    return at === undefined ? last.start + last.size : at.start + Math.min(offset, at.size)
  }
  return { from: posOf(anchor), to: posOf(head) }
}
