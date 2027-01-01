/**
 * TipTap extensions: math_inline and math_block nodes.
 *
 * `math_inline` — an atomic INLINE node for `$…$` math. `attrs.latex` holds the
 * raw LaTeX. Rendered via a React node view (`MathInlineNodeView`) that draws
 * the formula with KaTeX (lazy-loaded) and exposes a raw-source editor.
 *
 * `math_block` — an atomic BLOCK node for `$$…$$` display math. Same attr/node-
 * view shape, rendered in KaTeX display mode.
 *
 * Both round-trip through the markdown serializer (`$…$` / `$$…$$`); the nodes
 * are atoms so the LaTeX is edited only through the node view, never as inline
 * ProseMirror text.
 */

import { Extension, InputRule, mergeAttributes, Node } from '@tiptap/core'
import { NodeSelection, Plugin } from '@tiptap/pm/state'
import { ReactNodeViewRenderer } from '@tiptap/react'

import { inUnclosedCode } from '@/editor/extensions/code-context'
import { MathBlockNodeView, MathInlineNodeView } from '@/editor/extensions/MathNodeView'
import {
  onWrittenMathBlock,
  openMathSource,
  selectedMath,
  writtenMath,
} from '@/editor/selected-math'

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    mathInline: {
      insertInlineMath: (latex: string) => ReturnType
    }
    mathBlock: {
      insertBlockMath: (latex: string) => ReturnType
    }
  }
}

export const MathInline = Node.create({
  name: 'math_inline',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,

  addAttributes() {
    return {
      latex: {
        default: '',
        parseHTML: (el) => el.getAttribute('data-latex') ?? '',
        renderHTML: (attrs) => ({ 'data-latex': attrs['latex'] as string }),
      },
    }
  },

  parseHTML() {
    return [{ tag: 'span[data-type="math-inline"]' }]
  },

  renderHTML({ node, HTMLAttributes }) {
    return [
      'span',
      mergeAttributes(HTMLAttributes, { 'data-type': 'math-inline' }),
      `$${node.attrs['latex'] as string}$`,
    ]
  },

  addNodeView() {
    return ReactNodeViewRenderer(MathInlineNodeView)
  },

  // Typing `$…$` converts to an inline-math node (mirrors the markdown parse
  // rule): the opening `$` must be followed by a non-space, non-digit char (so
  // `$5` currency is left as text), and the closing `$` is the just-typed char.
  // A custom InputRule (not nodeInputRule) is used so the `$` delimiters are
  // consumed — nodeInputRule preserves a captured group's surrounding text.
  addInputRules() {
    const type = this.type
    return [
      new InputRule({
        // Not the second `$` of a `$$`, whose own closing pair makes it display math.
        find: /(?<!\$)\$([^\s$0-9][^$]*?)\$$/,
        handler: ({ state, range, match }) => {
          // Keep `$…$` literal inside code contexts (a code block, or
          // text carrying the inline-code mark). Defense-in-depth: TipTap's
          // `InputRule.run` already declines rules in those contexts before this
          // handler fires, so this guard makes the behavior explicit and
          // self-contained rather than relying on that vendored internal.
          const $from = state.doc.resolve(range.from)
          const codeMark = state.schema.marks['code']
          if (
            $from.parent.type.spec.code ||
            (codeMark != null && codeMark.isInSet($from.marks())) ||
            inUnclosedCode(state, range.from)
          ) {
            return
          }
          const latex = match[1] ?? ''
          state.tr.replaceWith(range.from, range.to, type.create({ latex }))
        },
      }),
    ]
  },

  addCommands() {
    return {
      insertInlineMath:
        (latex: string) =>
        ({ commands }) =>
          commands.insertContent({ type: this.name, attrs: { latex } }),
    }
  },
})

export const MathBlock = Node.create({
  name: 'math_block',
  group: 'block',
  atom: true,
  selectable: true,
  draggable: true,

  addAttributes() {
    return {
      latex: {
        default: '',
        parseHTML: (el) => el.getAttribute('data-latex') ?? '',
        renderHTML: (attrs) => ({ 'data-latex': attrs['latex'] as string }),
      },
    }
  },

  parseHTML() {
    return [{ tag: 'div[data-type="math-block"]' }]
  },

  renderHTML({ node, HTMLAttributes }) {
    return [
      'div',
      mergeAttributes(HTMLAttributes, { 'data-type': 'math-block' }),
      `$$${node.attrs['latex'] as string}$$`,
    ]
  },

  addNodeView() {
    return ReactNodeViewRenderer(MathBlockNodeView)
  },

  // Typing a single-line `$$ … $$` (the whole line) converts to a display-math
  // block. A custom InputRule (not nodeInputRule) so the `$$` delimiters are
  // consumed. TipTap matches only the text before the caret, so text after the
  // fence is checked for apart: the atom replaces the whole enclosing textblock.
  addInputRules() {
    const type = this.type
    return [
      new InputRule({
        find: /^\$\$\s*([^$]+?)\s*\$\$$/,
        handler: ({ state, range, match }) => {
          const latex = (match[1] ?? '').trim()
          const $from = state.doc.resolve(range.from)
          // Keep `$$…$$` literal inside code contexts (defense-in-depth;
          // TipTap's `InputRule.run` already declines rules in a code block /
          // inline-code mark, but we guard explicitly here too).
          const codeMark = state.schema.marks['code']
          if (
            $from.parent.type.spec.code ||
            (codeMark != null && codeMark.isInSet($from.marks()))
          ) {
            return
          }
          if (range.to !== $from.end()) return
          // Replace the entire enclosing textblock (paragraph) with the atom.
          const blockStart = $from.before($from.depth)
          const blockEnd = $from.after($from.depth)
          const node = type.create({ latex })
          writtenMath.add(node)
          const { tr } = state
          tr.replaceWith(blockStart, blockEnd, node)
          // In page mode the caret would land in the block after it.
          tr.setSelection(NodeSelection.create(tr.doc, blockStart))
        },
      }),
    ]
  },

  addCommands() {
    return {
      insertBlockMath:
        (latex: string) =>
        ({ commands }) =>
          commands.insertContent({ type: this.name, attrs: { latex } }),
    }
  },
})

/**
 * The keys on a selected equation: Enter or F2 opens its LaTeX, and text typed there goes
 * nowhere, where ProseMirror would put it in the equation's place. The Enter after a display
 * equation just written is page mode's, which starts a line under it (`underSelected`).
 */
export const MathKeys = Extension.create({
  name: 'mathKeys',
  // Ahead of page mode's Enter (`page-keys.ts`), which splits the block over the selection.
  priority: 1001,
  addProseMirrorPlugins() {
    return [
      new Plugin({
        props: {
          handleKeyDown(view, event) {
            if (event.key !== 'Enter' && event.key !== 'F2') return false
            if (event.ctrlKey || event.metaKey || event.altKey) return false
            if (selectedMath(view.state) === null) return false
            const startsLine = event.key === 'Enter' && !event.shiftKey
            if (startsLine && onWrittenMathBlock(view.state)) return false
            openMathSource(view, view.state.selection.from)
            return true
          },
          handleTextInput: (view) => selectedMath(view.state) !== null,
        },
        view: () => ({
          update(view, before) {
            const left = selectedMath(before)
            if (left !== null && left !== selectedMath(view.state)) writtenMath.delete(left)
          },
        }),
      }),
    ]
  },
})
