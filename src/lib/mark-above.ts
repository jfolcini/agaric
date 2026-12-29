/**
 * Writes a fact about an element on the ancestor whose style depends on it. `:has()` on an
 * ancestor as wide as the pane or the top bar does it without code, but then the browser
 * restyles everything in it on every change in it.
 */

/** The mounted elements behind each attribute: two bars can stand in the text at once. */
const markers = new Map<string, Set<Element>>()

/**
 * Keeps `name="value"` on the nearest `anchor` above the element until the returned cleanup
 * runs: a `ref` of its own, or the body of a layout effect.
 */
export function markAbove(anchor: string, name: string, value = '') {
  return (el: Element | null): (() => void) | undefined => {
    const target = el?.closest(anchor)
    if (!el || !target) return undefined
    const mounted = markers.get(name) ?? new Set()
    markers.set(name, mounted.add(el))
    target.setAttribute(name, value)
    return () => {
      mounted.delete(el)
      if (mounted.size === 0) target.removeAttribute(name)
    }
  }
}

const PANE = '[data-slot="sidebar-inset"]'

/** A bar of the text's own that stands at the view's top: the row of recent pages gives way. */
export const marksTextBar = markAbove(PANE, 'data-text-bar')

/** A Back in the top bar, which stands in the menu button's place. */
export const marksBack = markAbove('[data-slot="app-header"]', 'data-has-back')

/** The journal day's tasks stand beside its notes. */
export const marksSideTasks = markAbove(PANE, 'data-side-tasks')

/** Where the journal day's picture stands. */
export const marksPicture = (place: string) => markAbove(PANE, 'data-picture', place)

/** The row of recent pages is there, and where the reader is in the view. */
export const marksRecents = (at: string) => markAbove(PANE, 'data-recents-at', at)
