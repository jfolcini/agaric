import { createRequire } from 'node:module'

import type { Locator, Page } from '@playwright/test'

import { expect } from './fixtures'
import { afterFrame } from './navigation'

// ---------------------------------------------------------------------------
// Horizontal-overflow assertion (mobile responsiveness sweep — #1966).
//
// A surface "overflows" on mobile when its content is wider than the viewport
// (or, for a dialog/sheet, wider than the modal's own content box), forcing a
// horizontal scrollbar or bleeding content off-screen. The signal is
// `scrollWidth > clientWidth` on the scroll root, plus, for the page root, any
// box that clips sideways content wider than itself (`collectClipped`).
//
// Intentional horizontal scroll regions (wide tables, code/mermaid blocks,
// carousels marked `overflow-x-auto`/`-scroll`) own their overflow, so their
// descendants are excluded from the geometric offender walk. `scrollWidth`
// alone is not a complete signal for element roots: a nested clipping context
// can keep the root's width looking safe while a descendant's box extends past
// it. The walk therefore remains the element-root assertion and makes the
// culprit row obvious instead of reporting only a width mismatch.
// ---------------------------------------------------------------------------

/** One element that extends past its root's right edge. */
interface OverflowOffender {
  tag: string
  cls: string
  text: string
  right: number
  limit: number
}

/**
 * Assert that `target` (a dialog/sheet/element locator) — or the whole document
 * when `target` is omitted — does not overflow horizontally at the current
 * viewport. The error message lists the widest offending elements with their
 * classes and text so the responsible row is immediately identifiable.
 *
 * `label` is only used to make the failure message say WHICH surface broke.
 */
export async function expectNoHorizontalOverflow(
  page: Page,
  target?: Locator,
  label = 'document',
): Promise<void> {
  const TOLERANCE = 1 // sub-pixel layout rounding headroom

  // What an observer measures, as the width of a table that leaves the column, follows a resize
  // in the next frame, before it is painted.
  await afterFrame(page)

  // In-page collector for a dialog/sheet element. Returns the scroll/client
  // widths plus the worst offenders (in-flow elements whose right edge passes the
  // limit and that are NOT inside an intentional horizontal-scroll container).
  //
  // Unlike the page-root collector below, this does NOT gate the walk on
  // `scrollWidth > clientWidth`. In Dialog/Sheet layouts a nested clipping
  // context can keep the asserted root at `scrollWidth === clientWidth` while
  // a descendant's geometric box still extends beyond its right edge. Such
  // clipped content is unreachable on a real phone, not automatically safe,
  // so we always walk and let the offender check itself be the signal.
  const collectFromElement = (root: Element, tol: number) => {
    const limit = root.getBoundingClientRect().right
    const scrollWidth = root.scrollWidth
    const clientWidth = root.clientWidth

    // A hard-clipped sub-container may suppress its descendants only through
    // the explicit `data-overflow-clip="intentional"` contract. The marker is
    // honored only when computed `overflow-x` is `hidden` or `clip`; it MUST
    // NOT be put on a container that can hide content users need to read or
    // focus. Starting at `node`'s clipping ancestor and stopping before `root`
    // keeps the marked container measurable and prevents a marker on the
    // assertion target from disabling the whole check.
    //
    // Whether `el` establishes a CSS containing block for a `position:
    // absolute` descendant (CSS Position spec, "Fixed/Absolute positioning
    // layout model" — `contain`/`content-visibility`/`filter`/
    // `backdrop-filter`/`perspective`/`transform`/`translate`/`scale`/
    // `rotate`/`will-change` all establish one in addition to
    // `position !== static`).
    // `position: fixed`'s containing-block rules differ slightly, but fixed
    // nodes are never evaluated here (skipped as noise below), so that
    // distinction doesn't matter for this walk.
    //
    // Under-reporting a property here is a live bug, not pedantry: the walk
    // then starts ABOVE the node's real containing block, so the marked clip
    // that genuinely hides the node is never consulted and the guard reports a
    // phantom offender. Over-reporting is the mirror bug — the walk stops at a
    // box that does not clip the node and a real overflow is swallowed. Every
    // entry below was confirmed by measuring where an abs child actually lands
    // in Chromium (see the fixtures in `horizontal-overflow-helper.spec.ts`).
    const establishesContainingBlock = (style: CSSStyleDeclaration): boolean => {
      if (style.position !== 'static') return true
      if (style.transform !== 'none') return true
      // The independent transform properties (CSS Transforms 2). These are NOT
      // reflected in computed `transform` — an element with `translate: 12px`
      // still reads `transform: none` — so the check above cannot see them.
      // That gap is live rather than theoretical here: the project is on
      // Tailwind v4, whose `translate-*` / `scale-*` / `rotate-*` utilities emit
      // the LONGHANDS and never `transform:`. Compare against `'none'`
      // for the same reason as `backdrop-filter` below: the computed value on an
      // untransformed element is the non-empty string `'none'`, so a truthiness
      // test would make every element a containing block.
      if (style.translate !== 'none') return true
      if (style.scale !== 'none') return true
      if (style.rotate !== 'none') return true
      // `content-visibility: auto | hidden` applies layout/paint containment to
      // the box, which establishes a containing block — but, unlike `contain:`,
      // it does NOT surface in computed `contain` (measured: a
      // `content-visibility: auto` box reads `contain: none`), so the regex
      // below never sees it. `visible` is the only value that does not contain.
      if (style.contentVisibility === 'auto' || style.contentVisibility === 'hidden') return true
      if (style.filter !== 'none') return true
      // Filter Effects 2 gives a non-`none` `backdrop-filter` the same
      // containing-block powers as `filter`, and Chromium implements it. The
      // repo's `backdrop-blur-*` surfaces include UNPOSITIONED ones
      // (`GraphFilterBar`, `LocalGraphControl`), so nothing else in this
      // predicate covers them. Compare against `'none'` rather than
      // testing truthiness: the computed value on an unfiltered element is the
      // non-empty string `'none'`, so `if (style.backdropFilter)` would make
      // EVERY element a containing block and swallow real overflow.
      if (style.backdropFilter !== 'none') return true
      if (style.perspective !== 'none') return true
      if (
        style.willChange
          .split(',')
          .map((v) => v.trim())
          // `'backdrop-filter'` is its own token — a `v === 'filter'` check
          // does not match it. Same for `translate`/`scale`/`rotate`, which are
          // separate properties from `transform`, and for `contain`.
          // This list is NOT "any will-change": measured in Chromium 151,
          // `will-change: content-visibility` and `will-change: opacity` do NOT
          // establish a containing block, and the must-still-flag fixtures in
          // `horizontal-overflow-helper.spec.ts` hold that line.
          .some((v) =>
            [
              'transform',
              'translate',
              'scale',
              'rotate',
              'filter',
              'backdrop-filter',
              'perspective',
              'contain',
            ].includes(v),
          )
      )
        return true
      if (/\b(layout|paint|strict|content)\b/.test(style.contain)) return true
      // Deliberately NOT `container-type`. It looks like it belongs (the old
      // "size containers apply layout containment" reading, still repeated in
      // places), but the CSSWG resolved that `container-type` forces only an
      // independent formatting context — abs descendants escape a query
      // container (csswg-drafts #10102), and Chromium behaves that way:
      // measured, an abs child of a `container-type: size | inline-size` box
      // resolves against the ICB, not the container. Adding it would suppress
      // real overflow. Note that computed `contain` reads `none` on a query
      // container, so the regex above never sees `container-type` either way.
      return false
    }

    // The next ancestor to test when walking `el`'s *clipping* chain — the
    // CSS containing-block chain, not the DOM-parent chain. A `static`/
    // `relative` box stays in normal flow, so its DOM parent is also its
    // clipping ancestor (plain `parentElement` is correct and cheap). A
    // `position: absolute` box is laid out — and clipped — relative to its
    // nearest containing-block ancestor, which is frequently NOT
    // `parentElement`: an unpositioned `data-overflow-clip` wrapper sitting
    // between the two does not actually clip it, so the walk must skip past
    // it rather than counting it as covering the node.
    //
    // `style` is the caller's already-computed style for `el`. Every call site
    // has one in hand (the walk computes it for its own fixed/sticky skip and
    // its `overflow-x` read), and `getComputedStyle` forces style resolution,
    // so taking it as a parameter keeps this to ONE computation per node per
    // assertion instead of two.
    const nextClipAncestor = (el: Element, style: CSSStyleDeclaration): Element | null => {
      if (style.position !== 'absolute') return el.parentElement
      let p = el.parentElement
      while (p) {
        if (establishesContainingBlock(getComputedStyle(p))) return p
        p = p.parentElement
      }
      return null
    }

    const offenders: OverflowOffender[] = []
    for (const node of Array.from(root.querySelectorAll('*'))) {
      const style = getComputedStyle(node)
      // Fixed/sticky elements don't expand the scroll box; skip as noise.
      if (style.position === 'fixed' || style.position === 'sticky') continue
      // Skip anything living inside an intentional horizontal scroller.
      let inScroll = false
      let p: Element | null = nextClipAncestor(node, style)
      while (p && p !== root && root.contains(p)) {
        const pStyle = getComputedStyle(p)
        const ox = pStyle.overflowX
        const intentionalHardClip =
          p.getAttribute('data-overflow-clip') === 'intentional' &&
          (ox === 'hidden' || ox === 'clip')
        if (ox === 'auto' || ox === 'scroll' || intentionalHardClip) {
          inScroll = true
          break
        }
        p = nextClipAncestor(p, pStyle)
      }
      if (inScroll) continue
      const r = node.getBoundingClientRect()
      if (r.width === 0 || r.height === 0) continue
      if (r.right > limit + tol) {
        offenders.push({
          tag: node.tagName.toLowerCase(),
          cls: typeof node.className === 'string' ? node.className : '',
          text: (node.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 50),
          right: Math.round(r.right),
          limit: Math.round(limit),
        })
      }
    }
    return { scrollWidth, clientWidth, limit, offenders }
  }

  // The app shell and every vertical `ScrollArea` clip sideways
  // (`overflow-x: hidden`), so a view wider than its column never reaches the
  // document: it is cut off where the user cannot scroll to it. Any box that
  // clips content wider than itself is that defect. Not a defect: a box the
  // user can scroll (`auto` / `scroll`, the deliberate tables and code
  // blocks), a text ellipsis, a visually hidden box (`sr-only` clips itself to
  // nothing), and a `data-overflow-clip` marker.
  const collectClipped = (tol: number): string[] => {
    const describe = (el: Element) => {
      const testid = el.getAttribute('data-testid') ?? el.getAttribute('data-slot')
      const cls = typeof el.className === 'string' ? el.className.slice(0, 80) : ''
      return `<${el.tagName.toLowerCase()}${testid ? ` [${testid}]` : ''} class="${cls}">`
    }
    const clipped: string[] = []
    for (const node of Array.from(document.body.querySelectorAll<HTMLElement>('*'))) {
      if (node.scrollWidth <= node.clientWidth + tol) continue
      const style = getComputedStyle(node)
      if (style.overflowX !== 'hidden' && style.overflowX !== 'clip') continue
      if (style.textOverflow === 'ellipsis') continue
      if (style.clipPath !== 'none' || style.getPropertyValue('clip') !== 'auto') continue
      if (node.dataset['overflowClip'] === 'intentional') continue
      // Name the outermost descendant that reaches furthest past the box.
      let culprit: Element | null = null
      let culpritRight = node.getBoundingClientRect().right + tol
      for (const d of Array.from(node.querySelectorAll('*'))) {
        const dr = d.getBoundingClientRect()
        if (dr.width > 0 && dr.height > 0 && dr.right > culpritRight) {
          culprit = d
          culpritRight = dr.right
        }
      }
      const text = (culprit?.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 40)
      const widest = culprit
        ? `; widest: ${describe(culprit)} right=${Math.round(culpritRight)} "${text}"`
        : ''
      clipped.push(
        `${describe(node)} clips ${node.scrollWidth}px of content to ${node.clientWidth}px${widest}`,
      )
    }
    return clipped
  }

  const result = target
    ? await target.evaluate(collectFromElement, TOLERANCE)
    : await page.evaluate((tol) => {
        const root = document.documentElement
        const limit = window.innerWidth
        const scrollWidth = root.scrollWidth
        const clientWidth = root.clientWidth
        const offenders: OverflowOffender[] = []
        if (scrollWidth > clientWidth + tol) {
          for (const node of Array.from(document.body.querySelectorAll<HTMLElement>('*'))) {
            const style = getComputedStyle(node)
            if (style.position === 'fixed' || style.position === 'sticky') continue
            let inScroll = false
            let p: HTMLElement | null = node.parentElement
            while (p && p !== document.body) {
              const ox = getComputedStyle(p).overflowX
              if (ox === 'auto' || ox === 'scroll') {
                inScroll = true
                break
              }
              p = p.parentElement
            }
            if (inScroll) continue
            const r = node.getBoundingClientRect()
            if (r.width === 0 || r.height === 0) continue
            if (r.right > limit + tol) {
              offenders.push({
                tag: node.tagName.toLowerCase(),
                cls: typeof node.className === 'string' ? node.className : '',
                text: (node.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 50),
                right: Math.round(r.right),
                limit: Math.round(limit),
              })
            }
          }
        }
        return { scrollWidth, clientWidth, limit, offenders }
      }, TOLERANCE)

  const worst = result.offenders
    .toSorted((a: OverflowOffender, b: OverflowOffender) => b.right - a.right)
    .slice(0, 6)
    .map(
      (o: OverflowOffender) =>
        `    <${o.tag} class="${o.cls}"> right=${o.right} > ${o.limit}  "${o.text}"`,
    )
    .join('\n')

  const detail = worst ? `\n  Widest offenders:\n${worst}` : ''

  if (target) {
    // Element root: `scrollWidth > clientWidth` is NOT a valid overflow
    // signal here (see the comment on `collectFromElement` above), so the
    // offender list collected by an unconditional walk is the assertion
    // itself. Clipped content still counts as a failure.
    expect(
      result.offenders.length,
      `Horizontal overflow on ${label}: ${result.offenders.length} element(s) extend past the surface's right edge (${result.limit}px).${detail}`,
    ).toBe(0)
  } else {
    // Page root: `scrollWidth > clientWidth` on `document.documentElement`
    // is a valid, meaningful overflow signal (the document doesn't clip its
    // own overflow), so this is the first assertion for the whole-document case;
    // the second catches what the app shell and ScrollArea viewports clip before
    // it can reach the document.
    expect(
      result.scrollWidth,
      `Horizontal overflow on ${label}: scrollWidth=${result.scrollWidth} > clientWidth=${result.clientWidth}.${detail}`,
    ).toBeLessThanOrEqual(result.clientWidth + TOLERANCE)
    expect(
      await page.evaluate(collectClipped, TOLERANCE),
      `Horizontal overflow on ${label}: content cut off by a box that cannot scroll sideways`,
    ).toEqual([])
  }
}

const AXE_PATH = createRequire(import.meta.url).resolve('axe-core')

interface AxeNode {
  html: string
  target: string[]
}

interface AxeRuleResult {
  id: string
  nodes: AxeNode[]
}

interface AxeResults {
  violations: AxeRuleResult[]
  passes: AxeRuleResult[]
  incomplete: AxeRuleResult[]
}

interface AxeRunOptions {
  runOnly?: string[]
  rules?: Record<string, { enabled: boolean }>
}

/**
 * Run the bundled axe-core in the page over the element `scope` selects, or the
 * whole document when it is omitted. A `scope` that matches nothing throws: a run
 * over no element would report no violations.
 *
 * It first waits for the view pane to finish fading in: axe reads the colours as the
 * fade blends them, and `toBeVisible` ignores opacity.
 */
export async function runAxe(
  page: Page,
  scope?: string,
  options: AxeRunOptions = {},
): Promise<AxeResults> {
  await expect(page.getByTestId('view-transition-wrapper')).toHaveCSS('opacity', '1')
  if (!(await page.evaluate(() => 'axe' in window))) await page.addScriptTag({ path: AXE_PATH })
  return page.evaluate(
    async ({ selector, opts }) => {
      const context = selector === null ? document : document.querySelector(selector)
      if (context === null) throw new Error(`runAxe: no element matches ${selector}`)
      const { axe } = window as unknown as {
        axe: { run: (c: Document | Element, o: AxeRunOptions) => Promise<AxeResults> }
      }
      return axe.run(context, opts)
    },
    { selector: scope ?? null, opts: options },
  )
}

/** The ids of the axe rules violated inside `scope` (see `runAxe`). */
export async function axeViolations(
  page: Page,
  scope?: string,
  options?: AxeRunOptions,
): Promise<string[]> {
  return (await runAxe(page, scope, options)).violations.map((v) => v.id)
}

/**
 * Whether a tap 21 px left, right, above and below `el`'s centre reaches it: a
 * 44 px box less a pixel, which a neighbour's text may overhang. Probed with
 * `elementFromPoint`, so a 36 px control's invisible hit area (`touch-hit-area`)
 * counts and a neighbour drawn over the control does not.
 */
export async function hits44(el: Locator): Promise<boolean[]> {
  await el.scrollIntoViewIfNeeded()
  return el.evaluate((node) => {
    const r = node.getBoundingClientRect()
    const cx = r.left + r.width / 2
    const cy = r.top + r.height / 2
    const d = 21
    return [
      [cx - d, cy],
      [cx + d, cy],
      [cx, cy - d],
      [cx, cy + d],
    ].map(([x, y]) => node.contains(document.elementFromPoint(x ?? 0, y ?? 0)))
  })
}

export async function expect44(el: Locator, name: string): Promise<void> {
  // A menu that is still closing covers what it opened over.
  await expect
    .poll(() => hits44(el), `${name}: left, right, top, bottom of a 44 px box`)
    .toEqual([true, true, true, true])
}

/** The id of what scrolls `list`: `main-content` when that is the page. */
export function scrollerOf(list: Locator): Promise<string | undefined> {
  return list.evaluate((el) => el.closest('[data-slot="scroll-area-viewport"]')?.id)
}

/** The colour a custom property such as `--primary` resolves to on the page. */
export function tokenColor(page: Page, token: string): Promise<string> {
  return page.evaluate((name) => {
    const probe = document.createElement('i')
    probe.style.color = `var(${name})`
    document.body.append(probe)
    const { color } = getComputedStyle(probe)
    probe.remove()
    return color
  }, token)
}

/**
 * For `addInitScript` or `evaluate`: a theme by its stored name, in the Plain look, or
 * Light or Dark in another look, as `spore-light` or `fly-agaric-dark`.
 */
export function storeTheme(theme: string) {
  const [, look = 'plain', shade = theme] = /^(spore|fly-agaric|foxfire)-(.*)$/.exec(theme) ?? []
  localStorage.setItem('agaric:look', look)
  localStorage.setItem('theme-preference', shade)
}
