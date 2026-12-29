/** Whether a marker at a block's start comes with the text being typed, or was there before it. */

import { type EditorState, Plugin } from '@tiptap/pm/state'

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
