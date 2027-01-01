/**
 * An Android keyboard reads the line through Chromium, which gives it a chip's text as if it were
 * typed there. It takes the word the caret touches for the one being written: behind the link
 * `Pictures`, an `s` is sent as `Picturess`, all of which the line then got after the link. A space
 * of no width at each end of a chip ends that word. No-break, or a line could break beside it.
 */

import { isAndroid } from '@tiptap/core'

/** What a chip shows for `content`: in place of the chip's own text, for `replaceChildren`. */
export function withChipEdges(...content: (string | Node)[]): (string | Node)[] {
  if (!isAndroid()) return content
  // In one element, or a flex chip lays out each on its own and hangs below its line.
  const word = document.createElement('span')
  word.append(chipEdge(), ...content, chipEdge())
  return [word]
}

function chipEdge(): HTMLElement {
  const edge = document.createElement('span')
  edge.className = 'chip-edge'
  edge.setAttribute('data-find-skip', '')
  edge.textContent = '\u00A0'
  return edge
}
