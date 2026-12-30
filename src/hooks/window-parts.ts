/** F6 and Shift+F6: the focus goes round the sidebar, the page and the side pane, each back to where it was. */

import { isSuggestionPopupVisible } from '@/editor/use-block-keyboard'
import { afterPress } from '@/hooks/useEditorBlur'
import { giveFocusTo } from '@/hooks/useFocusOnClose'
import { rememberFocus, type RememberedFocus } from '@/hooks/useReturnFocus'
import { isOverlayOpen } from '@/stores/back-handlers'

interface Part {
  selector: string
  /** Takes the focus where the part has none to go back to, the first that there is. */
  entry: readonly string[]
}

const PAGE: Part = { selector: '[data-slot="sidebar-inset"]', entry: ['#main-content'] }

const PARTS: readonly Part[] = [
  {
    selector: '[data-slot="sidebar-container"]',
    entry: ['[aria-current="page"]', '[data-sidebar="menu-button"]'],
  },
  PAGE,
  { selector: '[data-slot="side-pane"]', entry: ['[data-slot="scroll-area-viewport"]'] },
]

const left = new Map<Part, RememberedFocus>()

/** Remembers what has the focus in `part`, and keeps a block left empty until the focus is back there. */
function leave(part: Part): void {
  const remembered = rememberFocus()
  remembered.hold()
  left.set(part, remembered)
  const onFocusIn = ({ target }: FocusEvent): void => {
    if (!(target as Element).closest(part.selector)) return
    document.removeEventListener('focusin', onFocusIn)
    // Whoever goes on from here does not go back to where they were.
    left.delete(part)
    afterPress(remembered.letGo)
  }
  document.addEventListener('focusin', onFocusIn)
}

/** Moves the focus to the next (1) or previous (-1) part, if there is another. */
export function focusPart(step: -1 | 1): void {
  // Focus mode hides the sidebar, and leaves it in the document.
  const shown = PARTS.filter(({ selector }) => document.querySelector(selector)?.checkVisibility())
  if (shown.length < 2 || isOverlayOpen() || isSuggestionPopupVisible()) return
  const focused = document.activeElement
  // What floats over the page, as the editor's toolbar, is outside of every part.
  const from = shown.find(({ selector }) => focused?.closest(selector)) ?? PAGE
  const to = shown.at((shown.indexOf(from) + step) % shown.length)
  if (to === undefined) return
  leave(from)
  const part = document.querySelector(to.selector)
  if (left.get(to)?.giveBack() && part?.contains(document.activeElement)) return
  const entry = to.entry.map((selector) => part?.querySelector(selector)).find(Boolean)
  if (entry instanceof HTMLElement) giveFocusTo(entry)
}
