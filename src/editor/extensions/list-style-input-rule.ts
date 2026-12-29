/**
 * TipTap extension: a typed `- `, `* `, `+ ` or `1. ` at the start of a block.
 *
 * The space after the marker sets the block's `listStyle` property and takes the marker out of
 * the text: a list item is a paragraph with a style (`src/lib/list-style.ts`), whose
 * marker is drawn from the property. `CheckboxInputRule` then reads the `[ ] ` typed after it, so
 * `- [ ] ` is a task. TipTap's own list rules stay for a quote and for a later paragraph of a block,
 * which are not the block's list style.
 *
 * A phone's keyboard can bring the space together with what follows it (` milk`), or a whole
 * line in one composition, so the text after the marker is kept, whatever its length. A block that
 * began with the marker before the text came keeps it: Ctrl+Z gave it back, or it was stored as text.
 *
 * Ctrl+Z gives back the marker as text, and with it the style the block had (`changed`).
 * Page mode has the same rules in its own list keys (`page-lists.ts`).
 */

import { type Editor, Extension, InputRule } from '@tiptap/core'
import { isHistoryTransaction } from '@tiptap/pm/history'
import type { Node as PMNode } from '@tiptap/pm/model'
import { type EditorState, Plugin } from '@tiptap/pm/state'

import { listMarkerOf } from '@/editor/extensions/list-marker-decoration'
import type { ListStyle } from '@/lib/list-style'

const MARKER_RE = /^(?:\s*[-+*]|(\d+)\.)\s/
/** Not on Enter, whose text is `\n`, and not a whole checkbox, which is a task once the block is left. */
const TYPED_RE = /^(?:\s*[-+*]\s(?!\[[ xX/-]\]\s)|\d+\.\s)[^\n]*$/

/** The marker `block`, a document of one block or a page mode block, starts with as text. */
function markerOf(block: PMNode | null | undefined): RegExpExecArray | null {
  const first = block?.firstChild
  return first?.type.name === 'paragraph' ? MARKER_RE.exec(first.textContent) : null
}

/** The block the caret is in the text of, `depth` deep in the document: the document itself, or a page mode block. */
const blockAt = ({ selection: { $from } }: EditorState, depth: number): PMNode | null =>
  $from.depth === depth + 1 ? $from.node(depth) : null

/** Whether the text before the caret starts with a marker, so what is typed there types none. */
function pastMarker(state: EditorState, depth: number): boolean {
  const marker = markerOf(blockAt(state, depth))
  return marker !== null && state.selection.$from.parentOffset >= marker[0].length
}

/** What a surface's blocks are to the rule: page mode's document holds many, block mode's is one. */
export interface MarkedBlocks {
  /** How deep in the document a block is. */
  depth: number
  idOf: (block: PMNode) => string | null
  styleOf: (id: string) => ListStyle
  setStyle: (id: string, style: ListStyle) => void
}

/** One editor's typed list markers: the input rule, and the styles it gave, for undo and redo. */
export class TypedListMarkers {
  private readonly given = new Map<string, { was: ListStyle; is: ListStyle; undone: boolean }>()
  private markedBeforeComposition = false

  rule(editor: Editor, { depth, idOf, styleOf, setStyle }: MarkedBlocks): InputRule {
    return new InputRule({
      find: TYPED_RE,
      // Backspace takes the style off, rather than giving the marker back.
      undoable: false,
      handler: ({ state }) => {
        const block = blockAt(state, depth)
        const id = block === null ? null : idOf(block)
        const marker = markerOf(block)
        const { $from } = state.selection
        if (id === null || marker === null || $from.index(depth) !== 0) return null
        const live = editor.state
        // Once a composition ends its text is in the document already; typed text comes with the rule.
        const marked =
          state.doc === live.doc ? this.markedBeforeComposition : pastMarker(live, depth)
        if (marked) return null
        state.tr.delete($from.start(), $from.start() + marker[0].length)
        const style = marker[1] === undefined ? 'bullet' : 'ordered'
        this.given.set(id, { was: styleOf(id), is: style, undone: false })
        setStyle(id, style)
        return undefined
      },
    })
  }

  /** What tells the rule whether a composition found the marker there. */
  plugin(depth: number): Plugin {
    return new Plugin({
      props: {
        handleDOMEvents: {
          compositionstart: ({ state }) => {
            this.markedBeforeComposition = pastMarker(state, depth)
            return false
          },
        },
      },
    })
  }

  /** The editor's history is gone. */
  forget(): void {
    this.given.clear()
  }

  /** The styles an undo or a redo sets, `blockIn` finding a block in the document before it and in the one after. */
  changed(
    history: boolean,
    blockIn: (when: 'before' | 'after', id: string) => PMNode | null,
  ): [id: string, style: ListStyle][] {
    const styles: [id: string, style: ListStyle][] = []
    for (const [id, given] of this.given) {
      if (!history) {
        // There is no redo past an edit.
        if (given.undone) this.given.delete(id)
        continue
      }
      const was = markerOf(blockIn('before', id)) !== null
      const is = markerOf(blockIn('after', id)) !== null
      if (was === is || is === given.undone) continue
      given.undone = is
      styles.push([id, is ? given.was : given.is])
    }
    return styles
  }
}

export interface ListStyleInputRuleOptions {
  onListStyle: ((style: ListStyle) => void) | null
}

/** Block mode's document is its one block. */
const THE_BLOCK = ''

export const ListStyleInputRule = Extension.create<
  ListStyleInputRuleOptions,
  { typed: TypedListMarkers }
>({
  name: 'listStyleInputRule',
  // Ahead of TipTap's own list rules.
  priority: 1001,

  addOptions() {
    return { onListStyle: null }
  },

  addStorage() {
    return { typed: new TypedListMarkers() }
  },

  addInputRules() {
    return [
      this.storage.typed.rule(this.editor, {
        depth: 0,
        idOf: () => THE_BLOCK,
        styleOf: () => listMarkerOf(this.editor.state).style,
        setStyle: (_, style) => this.options.onListStyle?.(style),
      }),
    ]
  },

  addProseMirrorPlugins() {
    return [this.storage.typed.plugin(0)]
  },

  onTransaction({ transaction }) {
    const history = isHistoryTransaction(transaction)
    const { typed } = this.storage
    if (!transaction.docChanged) {
      // How `mount` empties the history: what this held was the last block's.
      if (history) typed.forget()
      return
    }
    const docs = { before: transaction.before, after: this.editor.state.doc }
    for (const [, style] of typed.changed(history, (when) => docs[when])) {
      // Out of this dispatch: the marker the write shows is one too.
      queueMicrotask(() => this.options.onListStyle?.(style))
    }
  },
})
