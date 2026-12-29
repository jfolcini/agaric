/**
 * Block mode: a `---` typed as the start of a block's one line is a divider, which is all its
 * block holds. The stock rule leaves the caret in a paragraph under the rule, inside the
 * same block, where Enter goes on in the wrong place; here the next block is made at once, as Enter
 * makes it, with the text that stood after the caret. Page mode's own is in `page-divider.ts`.
 */

import { Extension, InputRule } from '@tiptap/core'
import type { NodeType } from '@tiptap/pm/model'
import { NodeSelection, TextSelection } from '@tiptap/pm/state'

/** What makes a divider, as in TipTap's `HorizontalRule`. */
export const DIVIDER_RE = /^(?:---|—-|___\s|\*\*\*\s)$/

export interface DividerInputRuleOptions {
  /** What makes the block below the editor's, as Enter does; null where the surface makes none, which keeps the stock rule. */
  nextBlock: () => (() => void) | null
}

export const DividerInputRule = Extension.create<DividerInputRuleOptions>({
  name: 'dividerInputRule',
  // Ahead of the stock rule, which still makes a rule inside a quote or among other paragraphs.
  priority: 1001,
  addInputRules() {
    return [
      new InputRule({
        find: DIVIDER_RE,
        handler: ({ state }) => {
          const { $from } = state.selection
          const makeNext = this.options.nextBlock()
          if (makeNext === null || $from.depth !== 1 || state.doc.childCount !== 1) return null
          const { horizontalRule, paragraph } = state.schema.nodes as Record<string, NodeType>
          const rest = $from.parent.content.cut($from.parentOffset)
          const { tr } = state
          const rule = (horizontalRule as NodeType).create()
          tr.replaceWith(0, tr.doc.content.size, [
            rule,
            ...(rest.size === 0 ? [] : [(paragraph as NodeType).create(null, rest)]),
          ])
          tr.setSelection(
            rest.size === 0
              ? NodeSelection.create(tr.doc, 0)
              : TextSelection.create(tr.doc, rule.nodeSize + 1),
          )
          // Out of this dispatch: it saves the block and moves the editor to the next one.
          queueMicrotask(makeNext)
          return undefined
        },
      }),
    ]
  },
})
