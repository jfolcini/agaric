/**
 * Page mode's dividers, typed (`---`) or picked (`/divider`, *Turn into*): the rule is a block of
 * its own, and the caret goes to a block below it, as in block mode. Both come after the blocks under the
 * one they are made from, as block mode's new blocks do.
 */

import { Extension, InputRule } from '@tiptap/core'
import { Fragment, type NodeType } from '@tiptap/pm/model'
import { type EditorState, TextSelection, type Transaction } from '@tiptap/pm/state'

import { DIVIDER_RE } from '@/editor/extensions/divider-input-rule'
import { serialize } from '@/editor/markdown-serializer'
import {
  blockDocJson,
  blockIndex,
  depthOf,
  startOf,
  subtreeEnd,
} from '@/editor/page-mode/page-document'
import { inOwnTextblock } from '@/editor/page-mode/page-keys'

/**
 * Put a divider in the block at `index`, in place of what it holds, or with `keep` in a new block
 * below it, and `rest` in a new block below the divider, with the caret at its start.
 */
function putDivider(tr: Transaction, index: number, keep: boolean, rest: Fragment): void {
  const { horizontalRule, pageBlock, paragraph } = tr.doc.type.schema.nodes as Record<
    string,
    NodeType
  >
  const block = tr.doc.child(index)
  const rule = (horizontalRule as NodeType).create()
  if (!keep) {
    const start = startOf(tr.doc, index)
    tr.replaceWith(start + 1, start + block.nodeSize - 1, rule)
  }
  const attrs = { blockId: null, depth: depthOf(block) }
  const below = (pageBlock as NodeType).create(attrs, (paragraph as NodeType).create(null, rest))
  const at = startOf(tr.doc, subtreeEnd(tr.doc, index))
  const made = keep ? [(pageBlock as NodeType).create(attrs, rule), below] : [below]
  tr.insert(at, made)
  // Past the opening of the block and of its paragraph.
  const caret = at + Fragment.from(made).size - below.nodeSize + 2
  tr.setSelection(TextSelection.create(tr.doc, caret)).scrollIntoView()
}

/** The divider command on block `id`: below its words, or in it when it holds none. */
export function insertDivider(state: EditorState, id: string): Transaction | null {
  const index = blockIndex(state.doc, id)
  if (index === null) return null
  const keep = serialize(blockDocJson(state.doc.child(index))).trim() !== ''
  const { tr } = state
  putDivider(tr, index, keep, Fragment.empty)
  return tr
}

export const PageDividerRule = Extension.create({
  name: 'pageDividerRule',
  // Ahead of the stock rule, as block mode's `DividerInputRule`.
  priority: 1001,
  addInputRules() {
    return [
      new InputRule({
        find: DIVIDER_RE,
        handler: ({ state }) => {
          const { $from } = state.selection
          if (!inOwnTextblock($from) || $from.node(1).childCount !== 1) return null
          const rest = $from.parent.content.cut($from.parentOffset)
          putDivider(state.tr, $from.index(0), false, rest)
          return undefined
        },
      }),
    ]
  },
})
