/**
 * Highlighter — paints {@link FindMatch} ranges onto the page via the
 * CSS Custom Highlight Registry (`CSS.highlights`). Non-destructive:
 * no DOM mutation but for the room under the find bar, no React tree changes, no `dangerouslySetInnerHTML`.
 *
 * The registry exposes two named highlights:
 *
 *  - `find-match` — every match.
 *  - `find-match-current` — the single match at the current index;
 *    drawn with a stronger accent so the user can spot the cursor.
 *
 * Styling is injected at runtime by {@link ensureHighlightStyles} (once,
 * the first time a supported browser paints) rather than living in
 * `src/index.css`. The `::highlight()` pseudo is a valid Custom Highlight
 * API selector, but the build's CSS minifier (lightningcss) doesn't
 * recognise it and emits a spurious "not a valid pseudo-element" warning
 * on every build; keeping the rules with the feature that owns them, and
 * out of the statically-minified stylesheet, removes that warning without
 * touching the global CSS pipeline.
 *
 * ## Graceful degradation
 *
 * Older WebViews and the `happy-dom` test environment don't expose
 * `CSS.highlights`. Every function in this module guards on
 * {@link isSupported} and no-ops cleanly when the API is missing —
 * the matcher still produces counts, only the visual highlight is
 * skipped. Scroll-into-view falls back to scrolling the `node.parentElement`.
 */

import type { FindMatch } from '@/lib/in-page-find/matcher'
import { shouldReduceMotion } from '@/lib/preferences'
import { scrollParentY } from '@/lib/scroll-parent'

const HIGHLIGHT_ALL = 'find-match'
const HIGHLIGHT_CURRENT = 'find-match-current'

/**
 * Styles for the two named highlights. Injected once at runtime (see the
 * module docstring for why these don't live in `src/index.css`). Every match
 * takes the search match's soft yellow pair (`--status-pending`, as Search's
 * `.search-result-mark`), not the hover fill, and the current match the same
 * pair inverted; neither is the user highlight (`--highlight`). The
 * current-match pseudo wins on overlap because it's registered after the
 * all-matches highlight and carries the heavier (underlined) style. `::highlight()`
 * paints over text without inserting boxes, so there's no reflow as the
 * match set changes while typing.
 */
const HIGHLIGHT_STYLES = `
::highlight(${HIGHLIGHT_ALL}) {
  background-color: var(--status-pending);
  color: var(--status-pending-foreground);
}
::highlight(${HIGHLIGHT_CURRENT}) {
  background-color: var(--status-pending-foreground);
  color: var(--status-pending);
  text-decoration: underline;
  text-decoration-thickness: 2px;
  text-underline-offset: 2px;
}
`

let stylesInjected = false

/**
 * Inject {@link HIGHLIGHT_STYLES} into `<head>` exactly once. Idempotent
 * across calls (module flag) and across hot-reloads / duplicate module
 * instances (a `data-` attribute marker). No-op when there's no `document`
 * (non-DOM environments); callers already gate on {@link isSupported}.
 */
function ensureHighlightStyles(): void {
  if (stylesInjected) return
  const doc = (globalThis as { document?: Document }).document
  if (!doc?.head) return
  if (doc.querySelector('style[data-in-page-find]')) {
    stylesInjected = true
    return
  }
  const style = doc.createElement('style')
  style.setAttribute('data-in-page-find', '')
  style.textContent = HIGHLIGHT_STYLES
  doc.head.append(style)
  stylesInjected = true
}

interface HighlightLike {
  add(range: Range): unknown
  clear(): void
  size: number
}

interface CSSHighlights {
  set(name: string, highlight: HighlightLike): unknown
  delete(name: string): boolean
  has(name: string): boolean
  get(name: string): HighlightLike | undefined
}

interface CSSWithHighlights {
  highlights?: CSSHighlights
}

type HighlightCtor = new (...ranges: Range[]) => HighlightLike

function getRegistry(): CSSHighlights | null {
  const css = (globalThis as { CSS?: CSSWithHighlights }).CSS
  return css?.highlights ?? null
}

function getHighlightCtor(): HighlightCtor | null {
  const ctor = (globalThis as { Highlight?: HighlightCtor }).Highlight
  return ctor ?? null
}

/** Returns true when the CSS Custom Highlight API is usable in this environment. */
export function isSupported(): boolean {
  return getRegistry() !== null && getHighlightCtor() !== null
}

/**
 * Build a `Range` for a {@link FindMatch}. Returns `null` when the
 * underlying text node has been detached / orphaned mid-walk (rare —
 * happens when React re-renders the page between match collection and
 * range construction).
 */
function rangeFor(match: FindMatch): Range | null {
  const doc = match.node.ownerDocument
  if (!doc) return null
  try {
    const range = doc.createRange()
    range.setStart(match.node, match.start)
    range.setEnd(match.endNode ?? match.node, match.end)
    return range
  } catch {
    // Offsets exceeded nodeValue.length (node was edited between
    // match collection and paint). Skip silently — the next walk
    // will refresh.
    return null
  }
}

/**
 * Replace the current highlight set with the given matches and current index.
 *
 * Idempotent: calling `paint([], -1)` (or `clear()`) leaves the page in a
 * clean state. The function is safe to call from React effects during
 * cleanup.
 */
export function paint(matches: FindMatch[], currentIndex: number): void {
  const registry = getRegistry()
  const Ctor = getHighlightCtor()
  if (!registry || !Ctor) return

  // Inject the highlight styles on first paint (idempotent). Done here,
  // after the support guard, so unsupported environments never touch the
  // DOM and the rules stay out of the statically-minified stylesheet.
  ensureHighlightStyles()

  // Always rebuild from scratch — `Highlight.clear()` then `add()` per
  // range is the documented pattern, and the cost is O(N) DOM-free.
  const all = new Ctor()
  let current: HighlightLike | null = null
  if (currentIndex >= 0 && currentIndex < matches.length) {
    current = new Ctor()
  }

  for (let i = 0; i < matches.length; i++) {
    const match = matches[i]
    if (!match) continue
    const range = rangeFor(match)
    if (!range) continue
    if (i === currentIndex && current) {
      current.add(range)
    } else {
      all.add(range)
    }
  }

  registry.set(HIGHLIGHT_ALL, all)
  if (current) {
    registry.set(HIGHLIGHT_CURRENT, current)
  } else {
    registry.delete(HIGHLIGHT_CURRENT)
  }
}

/** Clear all in-page-find highlights. Safe to call when unsupported. */
export function clear(): void {
  const registry = getRegistry()
  if (!registry) return
  registry.delete(HIGHLIGHT_ALL)
  registry.delete(HIGHLIGHT_CURRENT)
}

/**
 * At the page's top there is nothing left to scroll, so where the find `bar` lies over `range`
 * there, `container` starts lower by what the bar covers, until `giveRoomBack`.
 */
function makeRoomUnder(
  bar: HTMLElement,
  range: Range,
  container: HTMLElement,
  scroller: HTMLElement,
): void {
  const from = scroller.scrollTop
  // The bar stands lower there than over a page scrolled down.
  scroller.scrollTo({ top: 0, behavior: 'instant' })
  const match = range.getBoundingClientRect()
  const over = bar.getBoundingClientRect()
  scroller.scrollTo({ top: from, behavior: 'instant' })
  const covered = over.bottom - match.top
  const apart = match.bottom <= over.top || match.right <= over.left || match.left >= over.right
  if (covered <= 0 || apart) return
  const padding = Number.parseFloat(getComputedStyle(container).paddingTop) || 0
  container.style.paddingTop = `${padding + covered + 8}px`
}

/** Take the room `scrollIntoViewMatch` made back out of `container`, what is on the screen staying. */
export function giveRoomBack(container: HTMLElement): void {
  if (container.style.paddingTop === '') return
  const scroller = scrollParentY(container)
  const { bottom } = container.getBoundingClientRect()
  container.style.paddingTop = ''
  scroller?.scrollBy({
    top: container.getBoundingClientRect().bottom - bottom,
    behavior: 'instant',
  })
}

/**
 * Scroll the given match to the middle of the view, away from the find `bar` at its top.
 *
 * The match's element is scrolled, as a Range cannot be, but for one higher than the view, whose
 * middle can be a screen away from the match. `behavior: 'smooth'` is suppressed when the user
 * prefers reduced motion (`shouldReduceMotion()`).
 */
export function scrollIntoViewMatch(
  match: FindMatch,
  bar: HTMLElement | null,
  container: HTMLElement | null,
): void {
  const parent = match.node.parentElement
  if (!parent) return
  const behavior = shouldReduceMotion() ? 'auto' : 'smooth'
  const range = rangeFor(match)
  // Not the match's own, which in a table is the table's box.
  const scroller = container && scrollParentY(container)
  if (range !== null && container !== null && scroller !== null) {
    if (bar !== null) makeRoomUnder(bar, range, container, scroller)
    const view = scroller.getBoundingClientRect()
    if (parent.getBoundingClientRect().height > view.height) {
      const { top, bottom } = range.getBoundingClientRect()
      scroller.scrollBy({ top: (top + bottom - view.top - view.bottom) / 2, behavior })
      return
    }
  }
  parent.scrollIntoView({ behavior, block: 'center', inline: 'nearest' })
}
