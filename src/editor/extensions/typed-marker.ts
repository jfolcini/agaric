/**
 * A marker typed at a block's start: whether it comes with the text being typed or was there before
 * it, and what taking it out of the text gave the block, for undo and redo.
 */

import { isHistoryTransaction, undoDepth } from '@tiptap/pm/history'
import type { Node as PMNode } from '@tiptap/pm/model'
import { type EditorState, Plugin, type Transaction } from '@tiptap/pm/state'

/**
 * A phone's keyboard can bring a marker's space together with what follows it, so an input rule reads the
 * marker with the text after it, and would read one the block keeps as text again on every key.
 */
export class MarkerBefore {
  private readonly past: (state: EditorState) => boolean
  private beforeComposition = false

  /** `past` says whether the text before the caret starts with a marker. */
  constructor(past: (state: EditorState) => boolean) {
    this.past = past
  }

  /** Whether the marker was there, for a rule handed `state` in an editor that is at `live`. */
  isIn(state: EditorState, live: EditorState): boolean {
    // Once a composition ends its text is in the document already; typed text comes with the rule.
    return state.doc === live.doc ? this.beforeComposition : this.past(live)
  }

  /** What tells it whether a composition found the marker there. */
  plugin(): Plugin {
    return new Plugin({
      props: {
        handleDOMEvents: {
          compositionstart: ({ state }) => {
            this.beforeComposition = this.past(state)
            return false
          },
        },
      },
    })
  }
}

/** The styles, `S`, that markers taken out of the text gave their blocks: an undo gives a marker back, and with it the style before. */
export class TakenMarkers<S> {
  private readonly given = new Map<string, { was: S; is: S; undone: boolean }>()
  /** The editor's undo depth after the last change: an undo lowers it, a redo raises it. */
  private depth = 0
  private readonly marked: (block: PMNode | null) => boolean

  /** `marked` says whether a block's text starts with a marker. */
  constructor(marked: (block: PMNode | null) => boolean) {
    this.marked = marked
  }

  /** A marker taken out of block `id` turned its style from `was` to `is`. */
  give(id: string, was: S, is: S): void {
    this.given.set(id, { was, is, undone: false })
  }

  /** The editor's history is gone. */
  forget(): void {
    this.given.clear()
    this.depth = 0
  }

  /** The styles `tr`, which led to `state`, sets if it is an undo or a redo; `blockIn` finds a block in a document. */
  changed(
    tr: Transaction,
    state: EditorState,
    blockIn: (doc: PMNode, id: string) => PMNode | null,
  ): [id: string, style: S][] {
    const styles: [id: string, style: S][] = []
    const history = isHistoryTransaction(tr)
    const undoing = undoDepth(state) < this.depth
    this.depth = undoDepth(state)
    for (const [id, given] of this.given) {
      if (!history) {
        // There is no redo past an edit.
        if (given.undone) this.given.delete(id)
        continue
      }
      // An undo gives the marker back once, and a redo takes it again; one that goes further is neither.
      const was = this.marked(blockIn(tr.before, id))
      const is = this.marked(blockIn(state.doc, id))
      if (was === is || is !== undoing || given.undone === undoing) continue
      given.undone = undoing
      styles.push([id, undoing ? given.was : given.is])
    }
    return styles
  }
}
