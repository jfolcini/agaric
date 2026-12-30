/**
 * TipTap extension: a typed `- `, `* `, `+ `, `1. ` or `1) ` at the start of a block.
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
import type { EditorState, Plugin, Transaction } from '@tiptap/pm/state'

import { listMarkerOf } from '@/editor/extensions/list-marker-decoration'
import { GivenByMarker, MarkerBefore } from '@/editor/extensions/typed-marker'
import type { ListStyle } from '@/lib/list-style'

const MARKER_RE = /^(?:\s*[-+*]|(\d+)[.)])\s/
/** Not on Enter, whose text is `\n`, and not a whole checkbox: `CheckboxInputRule`'s, or in page mode the save's. */
const TYPED_RE = /^(?:\s*[-+*]\s(?!\[[ xX/-]?\]\s)|\d+[.)]\s)[^\n]*$/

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
  idOf: (block: PMNode) => string | null
  styleOf: (id: string) => ListStyle
  setStyle: (id: string, style: ListStyle) => void
}

/** One editor's typed list markers: the input rule, and the styles it gave, for undo and redo. */
export class TypedListMarkers {
  private readonly given = new GivenByMarker<ListStyle>()
  private readonly blockDepth: number
  private readonly before: MarkerBefore

  /** `blockDepth` is how deep in the document a block is. */
  constructor(blockDepth: number) {
    this.blockDepth = blockDepth
    this.before = new MarkerBefore((state) => pastMarker(state, blockDepth))
  }

  rule(editor: Editor, { idOf, styleOf, setStyle }: MarkedBlocks): InputRule {
    const depth = this.blockDepth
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
        if (this.before.isIn(state, editor.state)) return null
        state.tr.delete($from.start(), $from.start() + marker[0].length)
        const style = marker[1] === undefined ? 'bullet' : 'ordered'
        this.given.give(id, styleOf(id), style)
        setStyle(id, style)
        return undefined
      },
    })
  }

  plugin(): Plugin {
    return this.before.plugin()
  }

  /** The editor's history is gone. */
  forget(): void {
    this.given.forget()
  }

  /** The styles `tr`, which led to `state`, sets if it is an undo or a redo; `blockIn` finds a block in a document. */
  changed(
    tr: Transaction,
    state: EditorState,
    blockIn: (doc: PMNode, id: string) => PMNode | null,
  ): [id: string, style: ListStyle][] {
    return this.given.changed(tr, state, (doc, id) => markerOf(blockIn(doc, id)) !== null)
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
    return { typed: new TypedListMarkers(0) }
  },

  addInputRules() {
    return [
      this.storage.typed.rule(this.editor, {
        idOf: () => THE_BLOCK,
        styleOf: () => listMarkerOf(this.editor.state).style,
        setStyle: (_, style) => this.options.onListStyle?.(style),
      }),
    ]
  },

  addProseMirrorPlugins() {
    return [this.storage.typed.plugin()]
  },

  onTransaction({ transaction }) {
    const { typed } = this.storage
    if (!transaction.docChanged) {
      // How `mount` empties the history: what this held was the last block's.
      if (isHistoryTransaction(transaction)) typed.forget()
      return
    }
    for (const [, style] of typed.changed(transaction, this.editor.state, (doc) => doc)) {
      // Out of this dispatch: the marker the write shows is one too.
      queueMicrotask(() => this.options.onListStyle?.(style))
    }
  },
})
