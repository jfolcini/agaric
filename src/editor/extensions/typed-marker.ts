/**
 * What the rules for a marker typed at a block's start share: whether it comes with the text being typed or
 * was there before it, and what an undo or a redo does to what it gave the block.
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

/** What an editor's typed markers gave their blocks (a list style, a task state), which its history does not hold. */
export class GivenByMarker<T> {
  private readonly given = new Map<string, { was: T; is: T; undone: boolean }>()
  /** The editor's undo depth after the last change: an undo lowers it, a redo raises it. */
  private depth = 0

  give(id: string, was: T, is: T): void {
    this.given.set(id, { was, is, undone: false })
  }

  /** The editor's history is gone. */
  forget(): void {
    this.given.clear()
    this.depth = 0
  }

  /** What the blocks get by `tr`, which led to `state`, if it is an undo or a redo. */
  changed(
    tr: Transaction,
    state: EditorState,
    hasMarker: (doc: PMNode, id: string) => boolean,
  ): [id: string, value: T][] {
    const values: [id: string, value: T][] = []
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
      const was = hasMarker(tr.before, id)
      const is = hasMarker(state.doc, id)
      if (was === is || is !== undoing || given.undone === undoing) continue
      given.undone = undoing
      values.push([id, undoing ? given.was : given.is])
    }
    return values
  }
}
