/** F6 and Shift+F6: the focus goes round the sidebar, the page and the side pane, each back to where it was. */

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

/** Moves the focus to the next (1) or previous (-1) part. False when there is no other. */
export function focusPart(step: -1 | 1): boolean {
  const shown = PARTS.filter(({ selector }) => document.querySelector(selector) !== null)
  if (shown.length < 2 || isOverlayOpen()) return false
  const focused = document.activeElement
  // What floats over the page, as the editor's toolbar, is outside of every part.
  const from = shown.find(({ selector }) => focused?.closest(selector)) ?? PAGE
  const to = shown.at((shown.indexOf(from) + step) % shown.length)
  if (to === undefined) return false
  left.set(from, rememberFocus())
  const part = document.querySelector(to.selector)
  if (left.get(to)?.giveBack() && part?.contains(document.activeElement)) return true
  const entry = to.entry.map((selector) => part?.querySelector(selector)).find(Boolean)
  if (entry instanceof HTMLElement) giveFocusTo(entry)
  return true
}
