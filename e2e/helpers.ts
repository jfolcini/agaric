import { readFileSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, join, relative } from 'node:path'

import { test as baseTest, expect, type Locator, type Page } from '@playwright/test'

import { UNDO_GROUP_WINDOW_MS } from '../src/lib/constants'
import type { TodoState } from '../src/lib/task-states'
import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import { BRIDGE_BINARY, type Bridge, startBridge } from './bridge'
import { COVERAGE_DIR, recordCoverage } from './coverage'

// ---------------------------------------------------------------------------
// Console-error watcher.
//
// Every spec that imports `test` from here gets a `page.on('console', ...)` +
// `page.on('pageerror', ...)` listener and a no-errors assertion at teardown,
// through the auto fixture `consoleErrorGate` below. The smoke spec
// pioneered the pattern; this lifts it to every spec for free so backend
// failures, IPC handler crashes, error-boundary fall-throughs, and
// unhandled rejections cannot pass silently in any E2E suite.
//
// Per-spec opt-out for tests that *deliberately* exercise error paths
// (e.g. `error-scenarios.spec.ts` injects backend failures via the mock):
//   - `getConsoleErrors(page)` returns the live captured array. The test
//     may inspect it and then call `clearConsoleErrors(page)` before the
//     fixture's teardown runs so the deliberate noise does not fail the
//     suite.
//
// Whitelist patterns are deliberately conservative — favicon noise only.
// New entries require a comment with a rationale.
// ---------------------------------------------------------------------------

/**
 * Patterns the watcher silently drops. Each entry MUST cite *why* the noise
 * is benign so the next session can re-evaluate. Adding to this list is the
 * exception; fixing the source is the rule.
 */
const IGNORED_CONSOLE_ERROR_PATTERNS: RegExp[] = [
  // Vite dev server doesn't serve `/favicon.ico`; chromium logs the exact
  // 404 on every page load. We match the literal chromium message so any
  // OTHER 4xx/5xx (broken `<img src>`, missing fonts, dropped attachment
  // URLs, mock 404s, backend 4xx in production) surfaces through the
  // `expectNoConsoleErrors` gate as a real test failure.
  /Failed to load resource:.*\/favicon\.ico/,
]

const consoleErrorsByPage = new WeakMap<Page, string[]>()

function isIgnoredConsoleError(text: string): boolean {
  return IGNORED_CONSOLE_ERROR_PATTERNS.some((re) => re.test(text))
}

/**
 * Register the per-page console + pageerror listeners. Called by
 * `consoleErrorGate`.
 *
 * Listeners are attached *before* any `page.goto()` in the test body so
 * pre-load errors (e.g. early script-tag failures) are captured.
 */
function registerConsoleErrorWatcher(page: Page): void {
  const errors: string[] = []
  consoleErrorsByPage.set(page, errors)

  page.on('console', (msg) => {
    if (msg.type() !== 'error') return
    const text = msg.text()
    if (isIgnoredConsoleError(text)) return
    errors.push(text)
  })

  page.on('pageerror', (err) => {
    const text = `pageerror: ${err.message}`
    if (isIgnoredConsoleError(text)) return
    errors.push(text)
  })
}

/**
 * Get the live array of console errors captured for this page. Mutating
 * the returned array (e.g. `.length = 0`) clears the buffer for the
 * teardown assertion.
 */
export function getConsoleErrors(page: Page): string[] {
  return consoleErrorsByPage.get(page) ?? []
}

/** Clear the captured-errors buffer for this page. */
export function clearConsoleErrors(page: Page): void {
  const errors = consoleErrorsByPage.get(page)
  if (errors) errors.length = 0
}

/**
 * Assert no unexpected console errors were captured. Invoked automatically
 * by `consoleErrorGate`'s teardown.
 */
function expectNoConsoleErrors(page: Page): void {
  const errors = consoleErrorsByPage.get(page) ?? []
  expect(
    errors,
    `Unexpected console errors captured during test:\n  - ${errors.join('\n  - ')}`,
  ).toEqual([])
}

const OPENING_SHEET = '[data-slot="sheet-content"][data-state="open"]:not([data-arrived])'

/**
 * The two soaks that make a race fail within a few runs, in milliseconds: every
 * backend answer up to `E2E_LATE_ANSWERS` late, every animation frame
 * `E2E_LATE_FRAMES` late. Set one at a time, on either lane. A spec that defines
 * `__TAURI_INTERNALS__` itself, as `boot-gate.spec.ts` does, gets no late answers.
 */
const LATE = {
  answers: Number(process.env['E2E_LATE_ANSWERS'] ?? 0),
  frames: Number(process.env['E2E_LATE_FRAMES'] ?? 0),
}

// Runs in the page. The app looks for `__TAURI_INTERNALS__` to choose the mock,
// so the global is caught as it is assigned and stays unset until then. Only the
// first `invoke` is slowed: the bridge wraps that one in its own.
function makeLate({ answers, frames }: typeof LATE): void {
  type Invoke = (cmd: string, ...rest: unknown[]) => Promise<unknown>
  if (frames > 0) {
    window.requestAnimationFrame = (draw) =>
      window.setTimeout(() => draw(performance.now()), frames)
    window.cancelAnimationFrame = (id) => window.clearTimeout(id)
  }
  if (answers === 0) return
  const slowed =
    (invoke: Invoke): Invoke =>
    async (cmd, ...rest) => {
      try {
        return await invoke(cmd, ...rest)
      } finally {
        if (!cmd.startsWith('plugin:')) {
          await new Promise((done) => window.setTimeout(done, Math.random() * answers))
        }
      }
    }
  let internals: object | undefined
  Object.defineProperty(window, '__TAURI_INTERNALS__', {
    configurable: true,
    get: () => internals,
    set: (assigned: object) => {
      if (assigned === internals) return
      internals = assigned
      let invoke: Invoke | undefined
      Object.defineProperty(assigned, 'invoke', {
        configurable: true,
        get: () => invoke,
        set: (next: Invoke) => {
          invoke = invoke === undefined ? slowed(next) : next
        },
      })
    },
  })
}

// An auto fixture, not module-level `beforeEach` / `afterEach`: a worker loads
// this module once, so module-level hooks attach only to the first spec file
// it runs and every later file in that worker goes ungated. A page the test
// opens itself (`page.context().newPage()`) is gated too.
export const test = baseTest.extend<
  {
    arrivedSheets: void
    consoleErrorGate: void
    coverage: void
    lateApp: void
    realBackend: void
    screenshotEvidence: void
  },
  { bridge: Bridge | null; slowMaterializerMs: number }
>({
  // A spec whose view must not re-read before a background cache rebuild has
  // run sets `test.use({ slowMaterializerMs: 1000 })`, and gets a worker whose
  // bridge starts every background batch that much later. No effect on the mock.
  slowMaterializerMs: [0, { scope: 'worker', option: true }],
  // One bridge to the real backend per worker, when a run names its
  // binary (`e2e/bridge.ts`). `null` on the mock.
  bridge: [
    async ({ slowMaterializerMs }, use) => {
      if (BRIDGE_BINARY === undefined) {
        await use(null)
        return
      }
      const bridge = await startBridge(BRIDGE_BINARY, slowMaterializerMs)
      await use(bridge)
      await bridge.stop()
    },
    { scope: 'worker' },
  ],
  // Each test gets a fresh copy of the template vault, and every page of its
  // context is told where the bridge is before the app boots.
  realBackend: [
    async ({ context, bridge }, use) => {
      if (bridge !== null) {
        await bridge.reset()
        await context.addInitScript((url) => {
          ;(window as unknown as Record<string, unknown>)['__AGARIC_BRIDGE__'] = url
        }, bridge.url)
      }
      await use()
    },
    { auto: true },
  ],
  lateApp: [
    async ({ context }, use) => {
      if (LATE.answers > 0 || LATE.frames > 0) await context.addInitScript(makeLate, LATE)
      await use()
    },
    { auto: true },
  ],
  // A press that goes down on a sheet's button mid-slide comes up beside it, so
  // the button gets no click (#7271), and Playwright's stability check can pass
  // mid-slide on a loaded runner. Every action waits here until an opening sheet
  // has arrived; one that is closing holds nothing up. A page the test opens
  // itself does not get this.
  arrivedSheets: [
    async ({ page }, use) => {
      await page.addInitScript((opening) => {
        new MutationObserver(() => {
          for (const sheet of document.querySelectorAll(opening)) {
            const slides = sheet.getAnimations().map((slide) => slide.finished)
            void Promise.allSettled(slides).then(() => sheet.setAttribute('data-arrived', ''))
          }
        }).observe(document, { childList: true, subtree: true })
      }, OPENING_SHEET)
      // Playwright itself waits for the sheet to stop matching once the handler returns.
      await page.addLocatorHandler(page.locator(OPENING_SHEET), async () => {})
      await use()
    },
    { auto: true },
  ],
  // CI sets `PW_SHOT_DIR` and `PW_SHOT_SPECS` (space-separated paths, from
  // `scripts/e2e-related.sh`) on a PR that changes UI files, and a reviewer reads
  // the PNGs of the screens those specs end on. Unset, it does nothing.
  screenshotEvidence: [
    async ({ page }, use, testInfo) => {
      await use()
      const dir = process.env['PW_SHOT_DIR']
      const specs = (process.env['PW_SHOT_SPECS'] ?? '').split(' ')
      if (!dir || testInfo.status !== 'passed') return
      if (!specs.includes(relative(process.cwd(), testInfo.file))) return
      const slug = testInfo.titlePath.slice(1).join(' ').replace(/\W+/g, '-').slice(0, 150)
      try {
        await page.screenshot({
          path: `${dir}/${basename(testInfo.file, '.spec.ts')}--${slug}.png`,
        })
      } catch (err) {
        console.warn(`screenshotEvidence: ${testInfo.title}: ${String(err)}`)
      }
    },
    { auto: true },
  ],
  // `E2E_COVERAGE_DIR` (`just e2e-coverage-map`) records the `src/` files each
  // test executes (`e2e/coverage.ts`). Unset, it does nothing.
  coverage: [
    async ({ context }, use, testInfo) => {
      if (COVERAGE_DIR === undefined) await use()
      else await recordCoverage(COVERAGE_DIR, context, use, testInfo)
    },
    { auto: true },
  ],
  consoleErrorGate: [
    async ({ page, context }, use) => {
      const pages = [page]
      registerConsoleErrorWatcher(page)
      context.on('page', (opened) => {
        pages.push(opened)
        registerConsoleErrorWatcher(opened)
      })
      await use()
      for (const gated of pages) expectNoConsoleErrors(gated)
    },
    { auto: true },
  ],
})

export { expect }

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

// ---------------------------------------------------------------------------
// Portal-scoped locator helpers.
//
// Radix UI primitives render Dialog / AlertDialog / Popover / Sheet / Tooltip
// content into `document.body` via portals. When a test closes an overlay,
// React may keep the DOM node around for a commit or two (e.g. during the
// unmount animation), and the next test can briefly see both the stale and
// the fresh portal container at the same time. Root-level queries like
// `page.getByRole('button', { name: 'Add' })` then either:
//   - match two elements → `toBeVisible()` throws "resolved to N elements"
//   - match the stale one first → the assertion hits the wrong subtree.
//
// The fix is test-side scoping: query WITHIN the active portal container,
// and pick `.last()` so the most-recent portal wins when two coexist briefly.
//
// Prefer these helpers over root `page.getByRole` / `page.getByText` for any
// Query that targets content inside a Radix overlay.
// ---------------------------------------------------------------------------

/** The checked multi-select checkboxes under `scope`: a selected block shows only its checkbox. */
export function selectedCheckboxes(scope: Page | Locator): Locator {
  return scope.getByRole('checkbox', { name: 'Select block', checked: true })
}

/** Active Radix Dialog content (data-slot="dialog-content"). */
export function activeDialog(page: Page): Locator {
  return page.locator('[data-slot="dialog-content"]').last()
}

/** Active Radix AlertDialog content (data-slot="alert-dialog-content"). */
export function activeAlertDialog(page: Page): Locator {
  return page.locator('[data-slot="alert-dialog-content"]').last()
}

/**
 * Choose `choice` in the *State* or *Priority* menu of the bar of selected blocks: a popover, on a
 * phone a bottom sheet.
 */
export async function chooseForSelection(
  page: Page,
  menu: 'State' | 'Priority',
  choice: string,
): Promise<void> {
  await page.getByTestId('batch-toolbar').getByRole('button', { name: menu, exact: true }).click()
  const choices = page.getByRole('dialog', { name: menu, exact: true })
  await choices.getByRole('button', { name: choice, exact: true }).click()
  await expect(choices).toHaveCount(0)
}

/** Active Radix Popover content (data-slot="popover-content"). */
export function activePopover(page: Page): Locator {
  return page.locator('[data-slot="popover-content"]').last()
}

/**
 * Open the *Add filter* menu in `scope` (a popover, a bottom sheet on a phone)
 * and return its content locator, guaranteeing it is visible before the caller
 * interacts with it.
 *
 * Why a helper: a bare `getByRole('Add filter').click()` is racy under the
 * pre-push load — the click can land a frame before Radix wires the trigger,
 * so the popover never opens and the *next* interaction times out with a
 * misleading "element not found" deep inside the popover. Here we click,
 * wait for the popover, and (only if it never appeared) click once more.
 * The re-click fires solely on the not-opened path, so it can't toggle an
 * already-open popover shut.
 */
export async function openAddFilter(page: Page, scope: Page | Locator = page): Promise<Locator> {
  const trigger = scope.getByRole('button', { name: 'Add filter', exact: true })
  const pop = activePopover(page).or(activeSheet(page))
  await trigger.click()
  try {
    await expect(pop).toBeVisible({ timeout: 5000 })
  } catch {
    await trigger.click()
    await expect(pop).toBeVisible({ timeout: 10000 })
  }
  return pop
}

/** Press the row `filter` of the *Add filter* menu in `scope`, and return the popover it is in. */
export async function pickFilterRow(
  page: Page,
  filter: string,
  scope: Page | Locator = page,
): Promise<Locator> {
  const pop = await openAddFilter(page, scope)
  await pop.getByTestId('add-filter-menu').getByText(filter, { exact: true }).click()
  return pop
}

/**
 * Remove the Pages view's default "Exclude journal pages" chip, for a
 * spec whose fixture is a journal page. Call with the Pages view open.
 */
export async function showJournalPages(page: Page): Promise<void> {
  const chip = page.getByRole('group', { name: 'Filter: Exclude journal pages' })
  await chip.getByRole('button', { name: 'Remove filter Exclude journal pages' }).click()
  await expect(chip).toHaveCount(0)
}

/** Active Radix Sheet content (data-slot="sheet-content"). */
export function activeSheet(page: Page): Locator {
  return page.locator('[data-slot="sheet-content"]').last()
}

/** Open a phone's Filters sheet, on Pages, Search or Graph, and return it. */
export async function openFiltersSheet(page: Page): Promise<Locator> {
  await page.getByTestId('filters-button').tap()
  const sheet = page.getByRole('dialog', { name: 'Filters', exact: true })
  await expect(sheet).toBeVisible()
  return sheet
}

/** Add a filter of the Pages menu that needs no value from the open Filters sheet. */
export async function addPagesFilterInSheet(
  page: Page,
  sheet: Locator,
  filter: string,
): Promise<void> {
  await sheet.getByRole('button', { name: 'Add filter', exact: true }).tap()
  const menu = page.getByRole('dialog', { name: 'Add filter', exact: true })
  await menu.getByRole('button', { name: new RegExp(`^${filter}`) }).tap()
  await expect(menu).toBeHidden()
  await expect(sheet.locator('[data-slot="filter-pill"]', { hasText: filter })).toBeVisible()
}

/**
 * Open a user property's sheet from its Settings › Properties row, and
 * return it: a dialog on a wide screen, a bottom sheet on a phone. It holds the
 * property's Name, its options, Change type…, Merge into another property…,
 * Copy to another space… and Delete property.
 */
export async function openPropertySheet(page: Page, key: string): Promise<Locator> {
  await page.getByRole('button', { name: `Edit property ${key}`, exact: true }).click()
  const sheet = activeDialog(page).or(activeSheet(page))
  await expect(sheet).toBeVisible()
  return sheet
}

/**
 * Active `role="dialog"` node. Matches Radix Dialog / Sheet / AlertDialog
 * (all apply role="dialog" internally) as well as hand-rolled pickers such
 * as `TemplatePicker` that set the role manually. Use `activeDialog` /
 * `activeSheet` when a tighter data-slot match is available.
 */
export function activeRoleDialog(page: Page): Locator {
  return page.locator('[role="dialog"]').last()
}

/** Active custom block-context menu (role="menu"). */
export function activeMenu(page: Page): Locator {
  return page.locator('[role="menu"]').last()
}

/**
 * Delete a block through the right-click / long-press context menu.
 *
 * The hover "Delete block" gutter button was removed (2026-06-20); Delete now
 * lives only in `BlockContextMenu`. `block` should be a `sortable-block`
 * locator. Right-clicks to open the menu, then clicks its "Delete" item.
 */
export async function deleteBlockViaContextMenu(page: Page, block: Locator): Promise<void> {
  await block.click({ button: 'right' })
  const menu = page.getByRole('menu', { name: 'Block actions' }).last()
  // Substring (non-exact) match: the menu item's accessible name carries its
  // shortcut hint ("Delete … (when empty)"), so an exact "Delete" matches
  // nothing. This helper is only used single-block (no active selection), so
  // "Delete" is unambiguous — the bulk "Delete N selected" label never renders.
  await menu.getByRole('menuitem', { name: 'Delete' }).click()
}

/** Active TipTap suggestion popup container (ReactRenderer portal). */
export function activeSuggestionPopup(page: Page): Locator {
  return page.locator('[data-testid="suggestion-popup"]').last()
}

/** Active TipTap suggestion list (role="listbox" child of the popup). */
export function activeSuggestionList(page: Page): Locator {
  return page.locator('[data-testid="suggestion-list"]').last()
}

/**
 * Enter in the open picker, which waits for the results of the last letter
 * typed and has the keys till then: what follows starts once it is gone.
 */
export async function pickWithEnter(page: Page) {
  await page.keyboard.press('Enter')
  await expect(activeSuggestionList(page)).toHaveCount(0)
}

/**
 * Wait for the app to fully boot (BootGate resolved, app shell painted).
 *
 * The signal differs by viewport. On desktop the sidebar is pinned and its
 * "Journal" nav button is the shell's first reliably-visible control. On
 * mobile there is NO persistent sidebar at all — the 48px icon rail was
 * retired in favour of the header hamburger, and a closed Sheet mounts
 * nothing — so the hamburger is the mobile equivalent. Accept either, so one
 * helper serves both profiles.
 *
 * `includeHidden`: on a first run the welcome dialog opens over the shell and
 * `aria-hidden`s it, and a role locator then finds no Journal button unless a
 * poll happened to land before the dialog's lazy chunk did.
 */
export async function waitForBoot(page: Page) {
  await page.goto('/')
  const desktopNav = page.getByRole('button', {
    name: 'Journal',
    exact: true,
    includeHidden: true,
  })
  const mobileTrigger = page.getByTestId('mobile-sidebar-trigger')
  await expect(desktopNav.or(mobileTrigger).first()).toBeVisible()
}

/**
 * Open the mobile navigation drawer and return the Sheet locator.
 *
 * Below the 768px breakpoint the sidebar only exists while this Sheet is
 * open. Every mobile spec that needs a sidebar control goes through here.
 */
export async function openMobileSidebar(page: Page): Promise<Locator> {
  const trigger = page.getByTestId('mobile-sidebar-trigger')
  // Back stands in the menu button's place in a Settings section, where it leads to the list, and
  // on an open page, where the way to the drawer is another view.
  if (await phoneMenuOrBack(page)) {
    const toSections = page.getByRole('button', { name: 'Back to all settings', exact: true })
    if (await toSections.isVisible()) await toSections.click()
    else await tapPhoneNavCell(page, 'Journal')
  }
  await expect(trigger).toBeVisible()
  await trigger.click()
  const sheet = page.locator('[data-mobile="true"]')
  await expect(sheet).toBeVisible()
  return sheet
}

/** Waits for the top bar's first button; whether it is a page's Back and not the menu button. */
async function phoneMenuOrBack(page: Page): Promise<boolean> {
  const back = page.locator('[data-bar-back]')
  await expect(
    page.getByTestId('mobile-sidebar-trigger').or(back).filter({ visible: true }),
  ).toBeVisible()
  return back.isVisible()
}

/** What a touch phone's bottom bar goes to; its drawer has the rest. */
const PHONE_NAV_CELLS: ReadonlySet<string> = new Set(['Journal', 'Agenda', 'Pages', 'Search'])

/** A touch phone's bottom bar, once no field's focus hides it, as the keyboard put away leaves it. */
export async function phoneNavBar(page: Page): Promise<Locator> {
  const bar = page.getByTestId('phone-nav-bar')
  // More than once: a menu that closes gives the focus back to the editor a moment later.
  await expect(async () => {
    if (!(await bar.isVisible())) {
      await page.evaluate(() => {
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
      })
    }
    await expect(bar).toBeVisible({ timeout: 500 })
  }).toPass({ timeout: 15_000 })
  return bar
}

/**
 * One retried step: a page just made focuses its first block late, which hides the bar again.
 * The click's limit is one no click that landed reaches, or a second try would look for the
 * bar behind the sheet the first one opened.
 */
async function tapPhoneNavCell(page: Page, name: string): Promise<void> {
  await expect(async () => {
    const bar = await phoneNavBar(page)
    await bar.getByRole('button', { name, exact: true }).click({ timeout: 5000 })
  }).toPass({ timeout: 20_000 })
}

/** The id of what scrolls `list`: `main-content` when that is the page. */
export function scrollerOf(list: Locator): Promise<string | undefined> {
  return list.evaluate((el) => el.closest('[data-slot="scroll-area-viewport"]')?.id)
}

/**
 * Navigate to a top-level view at mobile widths. A touch phone's bottom bar has
 * Journal, Agenda and Pages, and Search as a sheet that leads on to the view.
 * The rest, and everything in a narrow mouse window: hamburger → drawer → tap
 * the destination → wait for the drawer to dismiss itself.
 *
 * Waiting for the dismissal matters twice over: the drawer covers most of the
 * viewport, so any measurement taken before it closes measures the drawer; and
 * the auto-close IS the contract (`AppSidebar`'s `dismissOnMobile`), so a
 * regression that leaves it open fails here rather than silently downstream.
 */
export async function navigateMobile(page: Page, view: string) {
  await phoneMenuOrBack(page)
  if (PHONE_NAV_CELLS.has(view) && (await page.getByTestId('phone-nav-bar').count()) > 0) {
    const cell = page.getByTestId('phone-nav-bar').locator('button', { hasText: view })
    const there = (await cell.getAttribute('aria-current')) !== null
    // On an open page, scrolled down, the lit cell goes to its top first.
    if (view === 'Pages' && there) {
      await page.locator('#main-content').evaluate((el) => el.scrollTo(0, 0))
    }
    await tapPhoneNavCell(page, view)
    if (view === 'Search' && !there) {
      await page.getByTestId('palette-escalation-footer').click()
      await expect(page.getByTestId('search-sheet')).toHaveCount(0)
    }
    return
  }
  const sheet = await openMobileSidebar(page)
  await sheet.getByRole('button', { name: sidebarItemName(view), exact: true }).click()
  await expect(sheet).toHaveCount(0)
}

/** A sidebar item's accessible name: Trash's gains its item count. */
function sidebarItemName(view: string): string | RegExp {
  return view === 'Trash' ? /^Trash\b/ : view
}

/**
 * Views opened from a Pages header button rather than the sidebar,
 * keyed by label. Matched exactly on the desktop buttons and as a substring in
 * the phone ⋮ menu.
 */
const PAGES_HEADER_VIEWS: Readonly<Record<string, string | RegExp>> = {
  'Advanced query': 'Advanced query',
  Templates: 'Templates',
}

/**
 * Create a page called `title` from the Pages view: its header's New
 * Page button opens the New page dialog, Enter creates the page, and the new
 * page opens in the editor. The page must already be on the Pages view.
 * Returns once the page has focused the first block it seeds: that focus lands
 * after the title shows, and dismisses a menu opened in between.
 */
export async function createPageFromPagesView(page: Page, title: string): Promise<void> {
  await page
    .locator('.page-browser-header')
    .getByRole('button', { name: 'New page', exact: true })
    .click()
  // A dialog on desktop, a bottom sheet on a phone: both carry this id.
  const input = page.getByTestId('new-page-dialog').getByRole('textbox', { name: 'New page title' })
  await expect(input).toBeFocused()
  await input.fill(title)
  await input.press('Enter')
  await expect(page.locator('[aria-label="Page title"]')).toHaveText(title)
  await expect(page.locator('[data-testid="block-editor"] [contenteditable="true"]')).toBeFocused()
}

/**
 * Navigate to a view by its label at whatever width the page currently is.
 *
 * Desktop clicks the pinned sidebar; mobile goes through the hamburger. Use
 * this in specs that change viewport size mid-test, or that run at a width
 * near the 768px breakpoint — a hardcoded `[data-slot="sidebar"]` click is
 * simply unreachable below it now that the icon rail is gone. Views outside
 * the sidebar go through their home: `PAGES_HEADER_VIEWS` through
 * Pages, Status through Settings › App health, History through Trash.
 */
export async function navigateToView(page: Page, view: string) {
  const headerButtonName = PAGES_HEADER_VIEWS[view]
  if (headerButtonName !== undefined) {
    await navigateToView(page, 'Pages')
    // A phone's Pages header keeps these in its ⋮ menu.
    const more = page.getByTestId('page-browser-more')
    const button = page
      .locator('.page-browser-header')
      .getByRole('button', { name: headerButtonName, exact: true })
    // Which of the two it is shows only once the header has mounted.
    await more.or(button).first().waitFor()
    if (await more.isVisible()) {
      await more.click()
      await page
        .getByTestId('saved-views-menu')
        .getByRole('button', { name: headerButtonName })
        .click()
      return
    }
    await button.click()
    return
  }
  if (view === 'Status') {
    await navigateToView(page, 'Settings')
    await openSettingsTab(page, 'App health')
    await expect(page.getByTestId('settings-panel-status')).toBeVisible()
    return
  }
  if (view === 'History') {
    await navigateToView(page, 'Trash')
    await page.getByRole('button', { name: 'Edit history', exact: true }).click()
    return
  }
  // Right after `setViewportSize` the layout may not have switched yet, so a
  // phone width alone routes through the hamburger, which waits for it.
  const phoneWidth = (page.viewportSize()?.width ?? Infinity) < 768
  if (phoneWidth || (await page.getByTestId('mobile-sidebar-trigger').isVisible())) {
    await navigateMobile(page, view)
    return
  }
  await page
    .locator('[data-slot="sidebar"]')
    .getByRole('button', { name: sidebarItemName(view), exact: true })
    .click()
  await afterFrame(page)
}

/** Have the mock answer every command `ms` late. */
export function setMockLatency(page: Page, ms: number): Promise<void> {
  return page.evaluate((delay) => {
    ;(window as unknown as { __setMockLatency: (ms: number) => void }).__setMockLatency(delay)
  }, ms)
}

/** Run no animation frame until the returned function is called: what a slow device does to a quick user. */
export async function holdFrames(page: Page): Promise<() => Promise<void>> {
  await page.evaluate(() => {
    const draw = window.requestAnimationFrame
    const held: FrameRequestCallback[] = []
    window.requestAnimationFrame = (callback) => held.push(callback)
    Object.assign(window, {
      __drawFrames: () => {
        window.requestAnimationFrame = draw
        for (const callback of held) draw(callback)
      },
    })
  })
  return () =>
    page.evaluate(() => (window as unknown as { __drawFrames: () => void }).__drawFrames())
}

/**
 * A view, menu or popover that opens takes the focus, or starts to hear presses, a frame later.
 * An observer first reports in the next frame, after the frame's callbacks, and `page.clock`,
 * which holds `requestAnimationFrame`, does not reach it.
 */
export async function afterFrame(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const observer = new IntersectionObserver(() => {
          observer.disconnect()
          resolve()
        })
        observer.observe(document.documentElement)
      }),
  )
}

/**
 * The level-1 heading each top-level view shows once it has switched, keyed by
 * its `navigateToView` label (Status is a Settings tab, so its heading is
 * Settings'; the Journal's is the weekday).
 */
export const VIEW_HEADING = {
  Journal: /^\w+day$/,
  Pages: 'Pages',
  Search: 'Search',
  Tags: 'Tags',
  Settings: 'Settings',
  Graph: 'Graph',
  Templates: 'Templates',
  'Advanced query': 'Advanced query',
  Status: 'Settings',
  History: 'History',
  Trash: 'Trash',
} as const satisfies Record<string, string | RegExp>

export type TopLevelView = keyof typeof VIEW_HEADING

/**
 * The view is the one asked for and has finished loading: its heading shows,
 * and no loading skeleton (`aria-busy`, the app's one loading contract) is left,
 * neither the lazy-chunk fallback nor a view's own data skeleton.
 */
export async function expectViewLoaded(page: Page, view: TopLevelView): Promise<void> {
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(VIEW_HEADING[view])
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0)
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

/** What a task checkbox is called in each state: its accessible name, after the block's text. */
export const TASK_STATE_NAME: Record<TodoState, string> = {
  TODO: 'To do',
  DOING: 'In progress',
  DONE: 'Done',
  CANCELLED: 'Cancelled',
}

/** Unfold the counters of Settings › App health. */
export async function openHealthDetails(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Expand Details for a bug report' }).click()
}

/**
 * Open a Settings tab on whatever device the page is: a tab of the rail, or on
 * a phone a row of the section list, going Back to the list from another
 * section first.
 */
export async function openSettingsTab(page: Page, name: string) {
  const tab = page.getByRole('tab', { name, exact: true })
  const sections = page.getByRole('navigation', { name: 'Settings', exact: true })
  const back = page.getByRole('button', { name: 'Back to all settings', exact: true })
  const sectionTitle = page
    .locator('[data-slot="header-bar"]')
    .getByRole('heading', { name, level: 2, exact: true })
  await expect(tab.or(sections).or(back)).toBeVisible()
  if (await tab.isVisible()) {
    await tab.click()
    return
  }
  if (await back.isVisible()) {
    if (await sectionTitle.isVisible()) return
    await back.click()
  }
  await sections.getByRole('button', { name, exact: true }).click()
  await expect(sectionTitle).toBeVisible()
}

/** Navigate to the page editor for a given page title. */
export async function openPage(page: Page, title: string) {
  await page
    .locator('[data-slot="sidebar"]')
    .getByRole('button', { name: 'Pages', exact: true })
    .click()
  // Not the row of recent pages above the list, which may name it too.
  await page.locator('#main-content').getByText(title, { exact: true }).click()
  await expect(page.locator('[aria-label="Page title"]')).toBeVisible()
  await afterFrame(page)
  await expect(page.locator('.block-tree-loading')).toHaveCount(0)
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

/** `Ctrl+T`: pick `title` in the page search it opens, which brings the page up in a new tab. */
export async function openPageInNewTab(page: Page, title: string) {
  await page.keyboard.press('Control+t')
  await page.getByTestId('command-palette-input').fill(title)
  await page
    .getByTestId('command-palette')
    .locator('[cmdk-item][data-value^="page:"]')
    .filter({ hasText: title })
    .first()
    .click()
  await expect(pageTitle(page)).toHaveText(title)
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
  expect(await hits44(el), `${name}: left, right, top, bottom of a 44 px box`).toEqual([
    true,
    true,
    true,
    true,
  ])
}

/** Open a touch phone's search sheet, on *All pages*, from the bottom bar, and let it slide in. */
export async function openSearchSheet(page: Page): Promise<Locator> {
  await tapPhoneNavCell(page, 'Search')
  const sheet = page.getByTestId('search-sheet')
  await expect(sheet).toBeVisible()
  await expect(page.getByTestId('search-sheet-segment-all-pages')).toHaveAttribute(
    'data-state',
    'on',
  )
  return sheet
}

/** Open the search sheet on *This page*, from the ⋮ menu of the page or journal day. */
export async function openFindInPageMobile(page: Page): Promise<Locator> {
  await page.getByRole('button', { name: 'Page actions', exact: true }).first().click()
  await page
    .getByRole('menu', { name: 'Page actions' })
    .getByRole('menuitem', { name: 'Find in page', exact: true })
    .click()
  const sheet = page.getByTestId('search-sheet')
  await expect(sheet.getByTestId('in-page-find-input')).toBeVisible()
  await sheet.evaluate((el) => Promise.all(el.getAnimations().map((slide) => slide.finished)))
  return sheet
}

/**
 * Navigate to the page editor for a given page title at a MOBILE / coarse-
 * pointer viewport (iPhone-class, ≤ md breakpoint).
 *
 * The desktop sidebar (`[data-slot="sidebar"]`) is `hidden` below the `md`
 * breakpoint, so `openPage`'s "click the Pages button, then the page title"
 * path is unreachable on a 390px touch context — its `getByText(title).click()`
 * fails with "element is not visible". The bottom bar's Search instead opens the
 * unified search sheet on its all-pages segment, the command palette, whose
 * page-header result row calls `navigateToPage` exactly like the desktop
 * sidebar click does.
 */
export async function openPageMobile(page: Page, title: string) {
  const sheet = await openSearchSheet(page)

  const paletteInput = page.getByTestId('command-palette-input')
  await expect(paletteInput).toBeVisible()
  await paletteInput.fill(title)

  // The page-header result row (`palette-page-header-<id>`) carries the page
  // title; click the one whose accessible text matches. Navigating closes the
  // sheet and mounts the page editor.
  const pageRow = page
    .locator('[data-testid^="palette-page-header-"]')
    .filter({ hasText: title })
    .first()
  await expect(pageRow).toBeVisible()
  await pageRow.click()

  await expect(sheet).toHaveCount(0)
  await expect(page.locator('[aria-label="Page title"]')).toBeVisible()
  await afterFrame(page)

  // The page-title header mounts a beat before the BlockTree finishes its
  // async fetch+render of the child rows. Under CI parallel load (many specs
  // sharing one Vite dev server) that gap widens, so a caller that immediately
  // queries a block — e.g. `sortable-block` `.nth(2)` — can race an empty list
  // and time out. Wait for the first content row to render so navigation has
  // truly settled before we return. (`first()` is enough; any seeded page that
  // this helper navigates to has at least one block, a row in block mode or a
  // paragraph in page mode, or is a canvas.)
  await expect(
    page
      .locator(
        '[data-testid="sortable-block"], [data-testid="page-mode-editor"] [data-page-block], [data-testid="canvas-viewport"]',
      )
      .first(),
  ).toBeVisible()
}

/**
 * Wait until the BlockTree has FULLY settled at `expectedRows` hydrated content
 * rows — the count must REACH `expectedRows` AND then hold STILL across
 * consecutive samples (with no loading skeleton present) before we return.
 *
 * Why this exists: `BlockTree` renders a loading skeleton with ZERO
 * `sortable-block` rows until the per-page store's first `load()` answers (a
 * reload of a loaded store keeps its rows). The mobile navigation path
 * can fire a SECOND `load()` shortly AFTER the first
 * content row paints (a re-mount of `PageEditor`/`BlockTree` as the search
 * sheet tears down and the tab settles, giving a fresh store whose initial
 * `loading: true` blanks the tree again). Under the GH runner's parallel/
 * headless contention on one shared Vite dev server that second blank window
 * widens, so a test that reads `sortable-block.nth(2)` right after
 * `openPageMobile` (which only awaits the FIRST row) can capture the tree
 * during the transient empty render and the drag lands on nothing — the #968
 * "rows render then vanish mid-test" flake.
 *
 * `expect.poll` auto-waits and retries, and the `block-tree-loading` skeleton
 * absence check ensures we are not sampling a count of 0 that merely hasn't
 * repainted yet. Requiring the count to repeat (`stableSamples` identical
 * reads) guards against catching a value mid-transition.
 *
 * On `expectedRows`: this is the number of HYDRATED `sortable-block` rows the
 * caller needs, NOT the page's seed-child count. `SortableBlockWrapper`
 * virtualizes the tree — off-screen blocks render as empty `block-placeholder`
 * <li>s and only promote to `sortable-block` rows once on-screen — so a 5-child
 * page on a phone viewport hydrates only the rows that fit (e.g. 3). The caller
 * passes that on-screen count.
 *
 * Why this changed: the helper previously asserted a bare
 * `>= expectedRows` MINIMUM on a 15000ms budget. Under CI parallelism the rows
 * hydrate incrementally and the resource-starved GH runner was observed at only
 * 2 of the expected 3 still climbing when the 15s budget expired — a partial
 * paint that the `>=` check on a too-short budget could neither satisfy nor
 * outlast. We now (a) keep polling until the count REACHES `expectedRows`
 * (`last < expectedRows` returns the partial count, which fails the assertion
 * and keeps the poll going), then require it to hold steady, so an incremental
 * 1→2→3 paint settles to 3 before returning; and (b) raise the timeout to
 * 30000ms — twice the old 15s budget, grounded in the CI observation of the
 * count still climbing at 15s — with longer polling intervals so we keep
 * retrying across the full budget instead of burning it in the first seconds.
 * Callers must allow a per-test timeout above 30s for this budget to be usable.
 */
export async function waitForStableBlockRows(page: Page, expectedRows = 1): Promise<void> {
  const rows = page.locator('[data-testid="sortable-block"]')
  const skeleton = page.locator('.block-tree-loading')
  const stableSamples = 3

  await expect
    .poll(
      async () => {
        // A visible loading skeleton means a store is on its first load → the
        // row list is empty; treat as not-yet-stable.
        if ((await skeleton.count()) > 0) return -1
        let last = await rows.count()
        // Not yet fully painted: keep polling until every expected row has
        // hydrated. Returning the partial count fails the assertion below and
        // lets `expect.poll` retry across the full budget.
        if (last < expectedRows) return last
        // Re-sample: the count must hold across consecutive reads, otherwise we
        // may be observing a value that is about to be blanked by a pending
        // `load()` or that is still climbing as more rows hydrate. A short
        // settle between reads lets a queued re-render commit.
        for (let i = 0; i < stableSamples; i++) {
          await page.waitForTimeout(60)
          if ((await skeleton.count()) > 0) return -1
          const next = await rows.count()
          if (next !== last) {
            last = next
            i = -1 // restart the stability window on any change
          }
        }
        return last
      },
      { timeout: 30000, intervals: [200, 400, 800, 1000] },
    )
    .toBeGreaterThanOrEqual(expectedRows)

  // Belt-and-braces: the last expected row must still be attached + visible at
  // the moment this helper returns.
  await expect(rows.nth(expectedRows - 1)).toBeVisible()
}

// ---------------------------------------------------------------------------
// Search-view helpers.
//
// `openSearchView` boots the app and navigates to the find-in-files search
// view (the `SearchPanel`), waiting for the header label so the panel has
// mounted before the caller interacts with it.
//
// `installIpcRecorder` / `getInvokeCalls` let a spec assert the *IPC payload*
// the UI sends. The Tauri mock installs `window.__TAURI_INTERNALS__.invoke`
// at boot (see `@tauri-apps/api/mocks` + `tauri-mock/index.ts`). We wrap that
// live function with a recorder that pushes `{ cmd, args }` onto a window
// array, then delegates to the original so the mock still answers. This is
// purely test-side — no production source is touched. Search specs assert the
// rendered rows instead (`seedSearchBlocks` + `searchResultIds`): the mock's
// `search_blocks` applies the filter struct and the toggles.
// ---------------------------------------------------------------------------

/** Boot the app and open the find-in-files Search view (SearchPanel). */
export async function openSearchView(page: Page): Promise<Locator> {
  await waitForBoot(page)
  await page
    .locator('[data-slot="sidebar"]')
    .getByRole('button', { name: 'Search', exact: true })
    .click()
  await expect(page.getByTestId('header-label')).toContainText('Search')
  const input = page.getByPlaceholder('Search blocks...')
  await expect(input).toBeVisible()
  return input
}

/** A block for {@link seedSearchBlocks}. A numeric date is that many days from the browser's today. */
export interface SearchSeed {
  content: string
  /** Defaults to the seeded Projects page. */
  parentId?: string
  todo?: string
  priority?: string
  due?: string | number
  scheduled?: string | number
  props?: Record<string, string>
  tagIds?: string[]
}

/**
 * Create each block through the mock IPC; returns their ids in order. Then settles the
 * backend, so the real one has indexed them before the first search.
 */
export async function seedSearchBlocks(page: Page, seeds: SearchSeed[]): Promise<string[]> {
  const created = await page.evaluate(
    async ({ list, spaceId }) => {
      const { invoke } = (
        window as unknown as {
          __TAURI_INTERNALS__: { invoke: (c: string, a?: unknown) => Promise<unknown> }
        }
      ).__TAURI_INTERNALS__
      const isoDate = (d: string | number): string => {
        if (typeof d === 'string') return d
        const t = new Date()
        t.setDate(t.getDate() + d)
        return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`
      }
      const ids: string[] = []
      for (const s of list) {
        const { id } = (await invoke('create_block', {
          blockType: 'content',
          content: s.content,
          parentId: s.parentId ?? '00000000000000000000PAGE04',
          index: null,
          scope: { kind: 'active', space_id: spaceId },
          blockId: null,
        })) as { id: string }
        if (s.todo) await invoke('set_todo_state', { blockId: id, state: s.todo })
        if (s.priority) await invoke('set_priority', { blockId: id, level: s.priority })
        if (s.due !== undefined) await invoke('set_due_date', { blockId: id, date: isoDate(s.due) })
        if (s.scheduled !== undefined) {
          await invoke('set_scheduled_date', { blockId: id, date: isoDate(s.scheduled) })
        }
        for (const [key, value] of Object.entries(s.props ?? {})) {
          await invoke('set_property', { blockId: id, key, value: { value_text: value } })
        }
        for (const tagId of s.tagIds ?? []) await invoke('add_tag', { blockId: id, tagId })
        ids.push(id)
      }
      return ids
    },
    { list: seeds, spaceId: SEED_IDS.SPACE_PERSONAL },
  )
  await settleBackend(page)
  return created
}

/** `count` blocks on Projects linking to `target`; the References' filter controls start at six. */
export async function seedLinksTo(page: Page, target: string, count: number): Promise<void> {
  await seedSearchBlocks(
    page,
    Array.from({ length: count }, (_, i) => ({ content: `Link ${i + 1} to [[${target}]]` })),
  )
}

/** Type `query` into the Search view and submit it. */
export async function submitSearch(page: Page, query: string): Promise<void> {
  // The placeholder changes in regex mode; the accessible name does not.
  const input = page.getByRole('combobox', { name: 'Search blocks' })
  await input.fill(query)
  await input.press('Enter')
}

/** Block ids of the rendered search result rows, sorted. */
export async function searchResultIds(page: Page): Promise<string[]> {
  const ids = await page
    .locator('[data-testid^="search-result-row-"]')
    .evaluateAll((rows) =>
      rows.map((r) => r.getAttribute('data-testid')?.replace('search-result-row-', '') ?? ''),
    )
  return ids.toSorted()
}

/**
 * Submit `query` until the listed result ids are exactly `ids`, in that order when `ordered`. Each
 * try submits again, which re-runs the search, so the retry waits out the backend's FTS write;
 * seeding through a helper that settles the backend first, as `seedSearchBlocks` does, makes the
 * first try the one that lands.
 */
export async function expectSearchListed(
  page: Page,
  query: string,
  ids: string[],
  ordered = false,
): Promise<void> {
  const want = ordered ? ids : ids.toSorted()
  await expect(async () => {
    await submitSearch(page, query)
    await expect
      .poll(
        async () => {
          if (!ordered) return searchResultIds(page)
          return page
            .locator('[data-testid^="search-result-row-"]')
            .evaluateAll((rows) =>
              rows.map(
                (r) => r.getAttribute('data-testid')?.replace('search-result-row-', '') ?? '',
              ),
            )
        },
        { timeout: 2_000 },
      )
      .toEqual(want)
  }).toPass()
}

declare global {
  interface Window {
    __ipcCalls__?: Array<{ cmd: string; args: unknown }>
  }
}

/**
 * Wrap the live Tauri-mock `invoke` with a recorder. Must be called AFTER the
 * app has booted (the mock installs `invoke` during `setupMock()` on load).
 * Idempotent: a second call resets the buffer without double-wrapping.
 */
export async function installIpcRecorder(page: Page): Promise<void> {
  await page.evaluate(() => {
    const internals = (window as unknown as { __TAURI_INTERNALS__?: Record<string, unknown> })
      .__TAURI_INTERNALS__
    if (!internals) return
    window.__ipcCalls__ = []
    const tagged = internals['invoke'] as { __recorderWrapped__?: boolean } | undefined
    if (tagged?.__recorderWrapped__) return
    const original = internals['invoke'] as (cmd: string, args: unknown, opts?: unknown) => unknown
    const wrapped = (cmd: string, args: unknown, opts?: unknown) => {
      window.__ipcCalls__?.push({ cmd, args })
      return original(cmd, args, opts)
    }
    ;(wrapped as { __recorderWrapped__?: boolean }).__recorderWrapped__ = true
    internals['invoke'] = wrapped
  })
}

/** Return the recorded `{ cmd, args }` calls for a given command name. */
export function getInvokeCalls(page: Page, cmd: string): Promise<Array<Record<string, unknown>>> {
  return page.evaluate(
    (name) =>
      (window.__ipcCalls__ ?? [])
        .filter((c) => c.cmd === name)
        .map((c) => c.args as Record<string, unknown>),
    cmd,
  )
}

/** Clear the IPC recorder buffer (e.g. between assertions). */
export async function clearInvokeCalls(page: Page): Promise<void> {
  await page.evaluate(() => {
    window.__ipcCalls__ = []
  })
}

/**
 * Read the harness clipboard via the SAME path the product uses
 * (`src/lib/clipboard.ts` → Tauri clipboard plugin). The plugin IPC is backed
 * by the mock's in-memory clipboard, so this observes exactly what a product
 * copy action wrote — proving the real system-clipboard pipeline fired (not a
 * store method). `navigator.clipboard` is a different surface the product
 * does NOT use here, so callers must not assert against it.
 */
export async function readClipboard(page: Page): Promise<string> {
  return page.evaluate(async () => {
    const invoke = (
      window as unknown as {
        __TAURI_INTERNALS__: { invoke: (c: string, a?: unknown) => Promise<unknown> }
      }
    ).__TAURI_INTERNALS__.invoke
    return ((await invoke('plugin:clipboard-manager|read_text')) as string | null) ?? ''
  })
}

/** The open page's properties dialog (a bottom sheet on a phone, #7155 R13). */
export function pagePropertiesDialog(page: Page): Locator {
  return page.getByRole('dialog', { name: 'Properties', exact: true })
}

/** Open the page's properties from the Properties chip that ends its tags row. */
export async function openPageProperties(page: Page): Promise<Locator> {
  await page.getByRole('button', { name: /^Properties \d+$/ }).click()
  await expect(pagePropertiesDialog(page)).toBeVisible()
  return pagePropertiesDialog(page)
}

/** Open the page's properties from its ⋮ menu, which offers them with or without any. */
export async function openPagePropertiesFromMenu(page: Page): Promise<Locator> {
  await page.getByRole('button', { name: 'Page actions', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Properties…', exact: true }).click()
  await expect(pagePropertiesDialog(page)).toBeVisible()
  return pagePropertiesDialog(page)
}

/** Close the page's properties, so the page behind takes clicks again. */
export async function closePageProperties(page: Page): Promise<void> {
  await pagePropertiesDialog(page).getByRole('button', { name: 'Close', exact: true }).click()
  await expect(pagePropertiesDialog(page)).toHaveCount(0)
}

/**
 * Navigate away and back to force `BlockTree` to re-fetch from the mock backend.
 *
 * Used in undo/redo flows. Block-level undo (`useUndoShortcuts`) calls
 * `undoOp` / `undoPageGroup` against the mock, which mutates the mock's in-memory state,
 * but the frontend's `BlockTree` doesn't auto-refresh on undo. Navigating to
 * Tags and back triggers a full re-render with the post-undo state.
 */
export async function reopenPage(page: Page, title: string) {
  await page
    .locator('[data-slot="sidebar"]')
    .getByRole('button', { name: 'Tags', exact: true })
    .click()
  await expect(page.getByTestId('header-label')).toContainText('Tags')
  await openPage(page, title)
}

/**
 * Click into a static block's right padding, level with its last line, to enter
 * edit mode. The box centre is a tag or page chip on a block like GS_4 once the
 * reading width narrows the box, and a chip click navigates instead.
 * The caret goes where the click lands, so this point leaves it at the
 * end of the text. The point is measured from the box's top, not its bottom: a
 * chips row that renders after the measure drops the box's bottom padding
 * (`index.css`, `:has(+ .block-metadata-row)`) and then covers the old bottom
 * edge, but the text stays put.
 */
async function clickIntoStaticBlock(block: Locator): Promise<void> {
  const box = await block.boundingBox()
  if (!box) throw new Error('clickIntoStaticBlock: the block has no layout box')
  const y = await block.evaluate((el) => {
    const range = document.createRange()
    range.selectNodeContents(el)
    const last = [...range.getClientRects()].at(-1)
    const top = el.getBoundingClientRect().top
    return last ? last.bottom - top - 2 : el.getBoundingClientRect().height / 2
  })
  await block.click({ position: { x: box.width - 6, y } })
}

/** Click a block to enter edit mode and wait for the TipTap editor. */
export async function focusBlock(page: Page, index = 0) {
  return editBlock(page, page.locator('[data-testid="block-static"]').nth(index))
}

/**
 * Click the block-static element with the given block id and wait for the
 * TipTap editor to mount. Use this instead of `focusBlock(page, n)` when:
 *
 *   - Another block may already be in editor mode (the bare `block-static`
 *     locator collapses to N-1 elements while one block is focused, so
 *     `nth(n)` no longer maps to the n-th sibling in document order).
 *   - The test needs to focus a specific block by its ULID rather than by
 *     visual position.
 */
export async function focusBlockById(page: Page, blockId: string) {
  return editBlock(page, page.locator(`[data-testid="block-static"][data-block-id="${blockId}"]`))
}

/**
 * Wait until a focused editor's caret is its user's. The mount focuses a frame later (TipTap's
 * delayed `focus`) and ProseMirror puts its selection back 20 ms after a focus; either undoes a
 * caret that keys sent meanwhile have moved, since Chrome holds `selectionchange` back while keys
 * stream in. A frame callback queued now runs after the mount's, and a 20 ms timer queued in it
 * runs after ProseMirror's.
 */
export function caretSettled(page: Page): Promise<void> {
  return page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => setTimeout(resolve, 20))
      }),
  )
}

/** Click `block` into edit mode and return its editor once the caret has settled. */
async function editBlock(page: Page, block: Locator) {
  await clickIntoStaticBlock(block)
  const editor = page.locator('[data-testid="block-editor"] [contenteditable="true"]')
  await expect(editor).toBeVisible()
  await editor.focus()
  await caretSettled(page)
  return editor
}

/**
 * Replace the focused block editor's text with `text`; `''` empties it. Not
 * `locator.fill`: ProseMirror reads its native select-all only on a later
 * `selectionchange`, so fill's Delete can act on the old caret, and the
 * editor's own selection sync shortly after a focus can undo the select-all
 * before fill's text goes in, appending instead. The select-all here goes
 * through ProseMirror's state, and not by Mod-a, which a mobile profile's
 * iPhone user agent maps to Meta.
 */
export async function replaceEditorText(page: Page, text: string): Promise<void> {
  const editor = page.locator('[data-testid="block-editor"] [contenteditable="true"]')
  // It takes the focus a frame after it shows, and a key sent before that goes nowhere.
  await expect(editor).toBeFocused()
  await editor.evaluate((el) =>
    (
      el as HTMLElement & { editor: { commands: { selectAll: () => boolean } } }
    ).editor.commands.selectAll(),
  )
  await page.keyboard.press('Delete')
  if (text !== '') await page.keyboard.insertText(text)
}

/**
 * Escape any `contentEditable` / input focus so the next Ctrl+Z is handled
 * by `useUndoShortcuts` (which skips `contentEditable` targets) instead of
 * ProseMirror's in-editor undo.
 *
 * Used to disambiguate the two-tier undo model in E2E flows:
 *   - In-editor: ProseMirror undoes within the focused block.
 *   - Page-level: `useUndoShortcuts` reverses the last block-level op.
 *
 * Presses Escape, then programmatically blurs the active element (so focus
 * lands on `document.body`), and finally polls until the active element is
 * `document.body` or any non-editable / non-input element.
 *
 * The Escape leaves the edited block selected, so a Ctrl+Click on that
 * block next deselects it.
 */
export async function blurEditors(page: Page) {
  await page.keyboard.press('Escape')
  // Programmatically blur the active element so focus is on document.body
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur()
    }
  })
  // Wait until no contenteditable or input is focused
  await page.waitForFunction(
    () => {
      const el = document.activeElement
      return (
        !el ||
        el === document.body ||
        (!(el as HTMLElement).isContentEditable &&
          el.tagName !== 'INPUT' &&
          el.tagName !== 'TEXTAREA')
      )
    },
    { timeout: 2000 },
  )
}

/**
 * Writes closer than the undo group window join one undo step: the page's own entries by the
 * browser's clock, and the positional undo that an agent's or a peer's write falls back to by
 * the backend's op stamps, which `page.clock` does not reach. Called once a write has landed,
 * this waits the window out in real time, so the next write is a step of its own on both.
 */
export async function outlastUndoGroup(): Promise<void> {
  const landed = Date.now()
  await expect
    .poll(() => Date.now() - landed, { intervals: [100] })
    .toBeGreaterThan(UNDO_GROUP_WINDOW_MS)
}

/**
 * Save the current block by pressing Enter and wait for the editor to commit.
 *
 * The product's Enter handler flushes the currently-edited block and moves
 * the roving editor to a newly-created sibling below (see `handleEnterSave`
 * in `useBlockKeyboardHandlers`). This means there is ALWAYS an editor
 * visible after a save — just on the new sibling, not on the block that
 * was being edited. The old `not.toBeVisible()` check for any
 * `[contenteditable]` is therefore wrong and the pre- helper was
 * effectively waiting for a timeout on every call.
 *
 * We identify the specific block that was being edited via its
 * `data-block-id`, press Enter, and then wait for that exact block to
 * show its `data-testid="block-static"` render — i.e. the editor has left
 * that block, regardless of whether it re-mounted somewhere else.
 *
 * Falls back to a short fixed wait (frame flush) if we can't locate an
 * editing block (e.g. caller already blurred the editor, or tests that
 * don't use a TipTap editor at all).
 */
export async function saveBlock(page: Page, via: 'Enter' | 'Escape' = 'Enter') {
  const editingBlock = page
    .locator('[data-testid="sortable-block"]:has([data-testid="block-editor"])')
    .first()
  const blockId = await editingBlock.getAttribute('data-block-id').catch(() => null)
  // A popover closing hands the focus back a frame later, and a key sent before that is lost.
  if (blockId) await expect(editingBlock.locator(':focus')).toBeAttached()
  // Enter inside a listItem now splits the item (a pasted multi-item
  // list must be able to gain items) instead of flushing the block. Specs
  // that end with the caret inside a list commit via Escape — the universal
  // exit gesture for container nodes (code blocks, tables, lists).
  await page.keyboard.press(via)
  if (blockId) {
    await expect(
      page.locator(
        `[data-testid="sortable-block"][data-block-id="${blockId}"] [data-testid="block-static"]`,
      ),
    ).toBeVisible()
  }
  // The block Enter opens takes the focus a frame later, from a menu opened before that too.
  await afterFrame(page)
}

// ---------------------------------------------------------------------------
// dnd-kit drag helpers — split by sensor.
//
// The product picks its @dnd-kit sensor by pointer coarseness
// (`src/components/block-tree/use-block-dnd.ts`):
//
//   - FINE pointer (mouse / desktop): a PointerSensor with `{ distance: 8 }` on
//     the gutter grip — the drag activates as soon as the pointer travels 8 px,
//     with no time delay, so the desktop helper burns no artificial hold.
//   - COARSE pointer (touch): a TouchSensor with `{ delay: 400, tolerance: 5 }`
//     on the WHOLE block row — hold still past 400 ms, then move. It listens to
//     touch events, not the pointer stream, so the touch helper dispatches real
//     touches through Chromium's own input pipeline (CDP `Input.dispatchTouchEvent`,
//     see `withTouch` below), never `page.mouse`.
// ---------------------------------------------------------------------------

interface PointerDragOptions {
  /** Final horizontal pixel delta from source X (indent/dedent projection). */
  offsetX?: number
}

/**
 * Shared pointer-drag primitive backing the desktop helpers.
 *
 * Sequence: move to source center → pointerdown → step vertically to the
 * target row → (optional) step horizontally for the indent/dedent offset →
 * a rendered frame → pointerup.
 */
async function performPointerDrag(
  page: Page,
  source: Locator,
  target: Locator,
  { offsetX = 0 }: PointerDragOptions = {},
): Promise<void> {
  const sourceBox = await source.boundingBox()
  const targetBox = await target.boundingBox()
  if (!sourceBox || !targetBox)
    throw new Error('Could not get bounding boxes for drag source/target')

  const sx = sourceBox.x + sourceBox.width / 2
  const sy = sourceBox.y + sourceBox.height / 2
  const ty = targetBox.y + targetBox.height / 2

  await page.mouse.move(sx, sy)
  await page.mouse.down()

  const steps = 20
  // Phase 1 — vertical travel to the target row (no horizontal drift so the
  // projected depth stays put until we deliberately push sideways).
  for (let i = 1; i <= steps; i++) {
    const y = sy + (ty - sy) * (i / steps)
    await page.mouse.move(sx, y)
  }

  // Phase 2 — horizontal offset for indent/dedent projection (skipped at 0).
  if (offsetX !== 0) {
    for (let i = 1; i <= steps; i++) {
      const x = sx + offsetX * (i / steps)
      await page.mouse.move(x, ty)
    }
  }

  await renderedFrame(page)
  await page.mouse.up()
}

/**
 * Resolve once the page has rendered two frames: a drag's last move has
 * committed and @dnd-kit's "over" state, set from an effect of that commit,
 * has committed too, so a release drops where the pointer is.
 */
export async function renderedFrame(page: Page): Promise<void> {
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  )
}

/**
 * Resolve once a dnd-kit gesture that just ended lets clicks through again. Its
 * sensors swallow every click until a 50 ms timer set at the release runs, to
 * eat the release's own; a click or tap sent at machine speed beats that timer
 * and is lost. A 50 ms timer set after the release runs after it.
 */
export async function dndClickGuardLifted(page: Page): Promise<void> {
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 50)))
}

/**
 * DESKTOP drag — distance-activated, no artificial hold.
 *
 * Drives the fine-pointer `{ distance: 8 }` sensor. Moves vertically only so
 * @dnd-kit doesn't read a horizontal delta as indent/dedent.
 */
export async function dragBlock(page: Page, source: Locator, target: Locator): Promise<void> {
  await performPointerDrag(page, source, target)
}

// ---------------------------------------------------------------------------
// Real touches.
//
// One hold on a block row serves both the TouchSensor drag and the long-press
// menu (`useBlockTouchLongPress`): hold 400 ms, then move to drag or lift to
// open the menu. Both listen to touch events, so these helpers drive Chromium's
// own touch pipeline through CDP — the sensor's target-bound listeners, React's
// `onTouch*`, the compat mouse events and the native long-press all run as on a
// device. Coordinates are viewport CSS pixels. Needs a `hasTouch` context.
// ---------------------------------------------------------------------------

// The 400 ms hold (`LONG_PRESS_DELAY`) + headroom: a menu press must out-wait
// it before lifting. Do not lower without checking it.
export const TOUCH_HOLD_MS = 550

interface TouchPoint {
  x: number
  y: number
}

/** `others` are the places of more fingers on the screen. */
interface TouchPipeline {
  start: (x: number, y: number, ...others: TouchPoint[]) => Promise<void>
  move: (x: number, y: number, ...others: TouchPoint[]) => Promise<void>
  end: () => Promise<void>
}

export async function withTouch(
  page: Page,
  run: (touch: TouchPipeline) => Promise<void>,
): Promise<void> {
  const cdp = await page.context().newCDPSession(page)
  const dispatch = async (
    type: 'touchStart' | 'touchMove' | 'touchEnd',
    fingers: TouchPoint[] = [],
  ): Promise<void> => {
    await cdp.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: fingers.map((at, id) => ({ ...at, id })),
    })
  }
  try {
    await run({
      start: (x, y, ...others) => dispatch('touchStart', [{ x, y }, ...others]),
      move: (x, y, ...others) => dispatch('touchMove', [{ x, y }, ...others]),
      end: () => dispatch('touchEnd'),
    })
  } finally {
    await cdp.detach()
  }
}

/** The centre of `locator`'s box as the page lays it out now. */
export async function centerOf(locator: Locator, what: string): Promise<{ x: number; y: number }> {
  const box = await locator.boundingBox()
  if (!box) throw new Error(`${what}: no bounding box`)
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

/**
 * Carry a held pointer (`move` is its mouse or touch move) from `from` onto the
 * centre of `target`, measuring `target` again before every step. A page that
 * scrolls mid-drag (dnd-kit's edge auto-scroll, a layout shift) moves the
 * target, so a centre taken before the press aims at where it was and the drop
 * misses.
 */
export async function carryOver(
  from: { x: number; y: number },
  target: Locator,
  move: (x: number, y: number) => Promise<void>,
  steps = 20,
): Promise<void> {
  for (let i = 1; i <= steps; i++) {
    const to = await centerOf(target, 'carryOver target')
    await move(from.x + ((to.x - from.x) * i) / steps, from.y + ((to.y - from.y) * i) / steps)
  }
}

/**
 * TOUCH drag — hold `source` until the row lifts, then move onto `target`.
 * `source` is any point on the block row (the row is the activator), e.g. its
 * `block-static` text. Vertical-only: no horizontal drift, so the projected
 * depth stays put.
 */
export async function dragBlockTouch(page: Page, source: Locator, target: Locator): Promise<void> {
  const from = await centerOf(source, 'dragBlockTouch source')
  const to = await centerOf(target, 'dragBlockTouch target')
  await withTouch(page, async (touch) => {
    await touch.start(from.x, from.y)
    // The row lifts once the sensor's hold has elapsed: the block tree shows
    // its drag overlay, other lists get dnd-kit's pressed handle.
    const lifted = page
      .getByTestId('sortable-block-overlay')
      .or(page.locator('[aria-roledescription][aria-pressed="true"]'))
    await expect(lifted.first()).toBeAttached()
    const steps = 20
    for (let i = 1; i <= steps; i++) {
      await touch.move(from.x, from.y + (to.y - from.y) * (i / steps))
    }
    await renderedFrame(page)
    await touch.end()
  })
}

/**
 * Tap `target` as a finger does, lifting once the screen has drawn what the
 * press changed: `tap` lifts at once, before a control that acts on the press
 * has put anything under the finger for the lift's click to land on.
 */
export async function fingerTap(page: Page, target: Locator): Promise<void> {
  const point = await centerOf(target, 'fingerTap target')
  await withTouch(page, async (touch) => {
    await touch.start(point.x, point.y)
    await renderedFrame(page)
    await touch.end()
  })
}

/**
 * Hold the center of `selector` past the 400 ms delay and lift WITHOUT moving,
 * so the row's hold opens the BlockContextMenu on release (a touch inside the
 * mounted editor opens nothing: the native selection owns it). The press point
 * doubles as the menu's anchor and is returned so callers can assert it.
 */
export async function touchLongPress(
  page: Page,
  selector: string,
  holdMs = TOUCH_HOLD_MS,
): Promise<{ x: number; y: number }> {
  const point = await centerOf(page.locator(selector).first(), `touchLongPress ${selector}`)
  await withTouch(page, async (touch) => {
    await touch.start(point.x, point.y)
    // The hold is the gesture: the row's timers need it to pass in real time.
    await page.waitForTimeout(holdMs)
    await touch.end()
  })
  // A hold on a block row lifts it for the TouchSensor, so this release ends a dnd-kit gesture.
  await dndClickGuardLifted(page)
  return point
}

// ---------------------------------------------------------------------------
// Raw TouchEvent dispatch for the swipe recognizer.
//
// `useBlockSwipeActions` binds to React `onTouchStart` / `onTouchMove` /
// `onTouchEnd`. We build real `Touch` + `TouchEvent` objects in the page and
// dispatch them on the target element; React's delegated listener at the
// document root picks them up like a genuine finger. The row's TouchSensor
// sees them too, and cancels its pending drag on the first move past 5 px.
//
// `selector` must resolve to a single element in the page (e.g. a
// `data-testid`/`data-block-id` query). Coordinates are viewport CSS pixels.
// ---------------------------------------------------------------------------

/** Dispatch a single native touch event of `type` at `(x, y)` on `selector`. */
async function dispatchTouch(
  page: Page,
  selector: string,
  type: 'touchstart' | 'touchmove' | 'touchend',
  x: number,
  y: number,
): Promise<void> {
  await page.evaluate(
    ({ selector: sel, type: evType, x: cx, y: cy }) => {
      const el = document.querySelector(sel)
      if (!el) throw new Error(`dispatchTouch: no element for selector ${sel}`)
      const touch = new Touch({
        identifier: 1,
        target: el,
        clientX: cx,
        clientY: cy,
        pageX: cx,
        pageY: cy,
      })
      // touchend carries no live `touches`, only `changedTouches`.
      const active = evType === 'touchend' ? [] : [touch]
      const ev = new TouchEvent(evType, {
        bubbles: true,
        cancelable: true,
        composed: true,
        touches: active,
        targetTouches: active,
        changedTouches: [touch],
      })
      el.dispatchEvent(ev)
    },
    { selector, type, x, y },
  )
}

/**
 * Horizontal swipe across `selector` for `useBlockSwipeActions`.
 *
 * `dx` is the total horizontal travel in CSS px (negative = left / delete,
 * positive = right / indent). Movement is stepped so the hook's running-delta
 * math (reveal vs auto-delete bands) sees a realistic gesture. Vertical drift
 * is kept at 0 so the `VERTICAL_CANCEL_THRESHOLD` guard never fires.
 */
export async function touchSwipe(page: Page, selector: string, dx: number): Promise<void> {
  const box = await page.locator(selector).first().boundingBox()
  if (!box) throw new Error(`touchSwipe: no bounding box for ${selector}`)
  // Start from the side opposite the swipe direction so the full `dx` stays on-row.
  const startX = dx < 0 ? box.x + box.width * 0.85 : box.x + box.width * 0.15
  const y = box.y + box.height / 2
  await dispatchTouch(page, selector, 'touchstart', startX, y)
  const steps = 12
  for (let i = 1; i <= steps; i++) {
    await dispatchTouch(page, selector, 'touchmove', startX + (dx * i) / steps, y)
  }
  await dispatchTouch(page, selector, 'touchend', startX + dx, y)
}

/**
 * Drag a block handle to a target row while ALSO applying a horizontal offset
 * at the end — exercises drag-to-indent / drag-to-dedent (dnd-kit interprets
 * the horizontal delta as a depth change via `getProjection`).
 *
 * `offsetX` is the final horizontal pixel delta from the source X. Use a
 * positive value to indent (nest deeper) and a negative value to dedent. To
 * indent a block under its previous sibling WITHOUT reordering, pass the
 * block's own row as `target` so the drag stays "over" itself and only the
 * horizontal offset changes the projected depth.
 */
export async function dragBlockWithOffset(
  page: Page,
  source: Locator,
  target: Locator,
  offsetX: number,
): Promise<void> {
  // Desktop indent/dedent: distance-activated sensor, no artificial hold.
  await performPointerDrag(page, source, target, { offsetX })
}

/**
 * Type a slash command filter inside the currently focused editor.
 * Moves to end of line, types ` /`, waits for the suggestion list to appear,
 * then types the query. Waiting between the two keeps the query from being
 * typed before the picker has opened. The command is never run: selection is
 * explicit (Enter or click), the slash extension has no auto-execute.
 */
export async function typeSlashCommand(page: Page, command: string) {
  await page.keyboard.press('End')
  await page.keyboard.type(' /', { delay: 30 })
  const list = page.locator('[data-testid="suggestion-list"]')
  await expect(list).toBeVisible()
  if (command) {
    await page.keyboard.type(command, { delay: 30 })
  }
  return list
}

/**
 * Select a character range inside the currently-focused TipTap editor
 * through ProseMirror's own state, mapping the offsets to positions via the
 * DOM.
 *
 * Prefer this over `Arrow` / `Shift+Arrow` keypress loops. The browser
 * moves a key-driven caret natively, and ProseMirror only takes it in on
 * the next `selectionchange`, which fires a moment later (and may be
 * coalesced), so an action dispatched straight after the last press still
 * sees the earlier selection.
 *
 * Not a bare DOM selection either: ProseMirror can decline to read one, and
 * its next transaction then draws its own selection back over it. Just after
 * a focus it takes a caret at the document's start for Chrome's focus reset.
 *
 * `from` / `to` are character offsets into the block's own text, counted from
 * the start: text inside a `contenteditable="false"` widget or chip (the list
 * marker, markdown-reveal's markers, a tag or ref chip's label) is not counted.
 * Walks the text nodes in document order and maps offsets to the correct
 * `(Text, offset)` pair so the helper works for blocks that contain multiple
 * inline spans (e.g. links, inline marks).
 */
export async function selectEditorRange(page: Page, from: number, to: number): Promise<void> {
  await page.evaluate(
    ({ from: fromOff, to: toOff }) => {
      const root = document.querySelector('[data-testid="block-editor"] [contenteditable="true"]')
      if (!root) throw new Error('selectEditorRange: focused editor not found')
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
        acceptNode: (text) =>
          text.parentElement?.closest('[contenteditable="false"]')
            ? NodeFilter.FILTER_REJECT
            : NodeFilter.FILTER_ACCEPT,
      })
      const textNodes: Text[] = []
      let node: Node | null = walker.nextNode()
      while (node !== null) {
        textNodes.push(node as Text)
        node = walker.nextNode()
      }
      if (textNodes.length === 0) throw new Error('selectEditorRange: no text nodes in editor')
      const locate = (offset: number): [Text, number] => {
        let acc = 0
        for (const t of textNodes) {
          if (acc + t.length >= offset) return [t, offset - acc]
          acc += t.length
        }
        const last = textNodes.at(-1) as Text
        return [last, last.length]
      }
      const [startNode, startOff] = locate(fromOff)
      const [endNode, endOff] = locate(toOff)
      const { editor } = root as Element & {
        editor: {
          view: { posAtDOM: (node: Node, offset: number, bias: number) => number }
          commands: { setTextSelection: (range: { from: number; to: number }) => boolean }
        }
      }
      // Bias 1, as ProseMirror reads a DOM selection.
      editor.commands.setTextSelection({
        from: editor.view.posAtDOM(startNode, startOff, 1),
        to: editor.view.posAtDOM(endNode, endOff, 1),
      })
    },
    { from, to },
  )
}

/** Pick `option` from the Select labelled `combobox` and wait for the trigger to show it. */
export async function chooseSelectOption(
  page: Page,
  combobox: string,
  option: string,
): Promise<void> {
  const trigger = page.getByRole('combobox', { name: combobox, exact: true })
  await trigger.click()
  // Enter, not a click. In a list long enough to scroll, Radix mounts and unmounts its scroll
  // buttons as the list moves, so the options shift between a click's press and its release and
  // nothing is picked. The open list focuses its current option first, which would take the key.
  await expect(page.locator('[role="option"]:focus')).toHaveCount(1)
  await page.getByRole('option', { name: option, exact: true }).press('Enter')
  await expect(trigger).toHaveText(option)
}

/** Open the date editor of `field`, a `DateField`, type `text` and press Enter. */
export async function typeDate(page: Page, field: Locator, text: string): Promise<void> {
  await field.click()
  await page.getByRole('textbox', { name: 'Type a date' }).fill(text)
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('date-editor')).toHaveCount(0)
}

/** Dispatch a native paste of `text` as `text/plain` onto `editor`. */
export async function pasteText(editor: Locator, text: string): Promise<void> {
  await editor.evaluate((el, value) => {
    const data = new DataTransfer()
    data.setData('text/plain', value)
    el.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
    )
  }, text)
}

/** Dispatch a native paste of one file, its bytes given as base64, onto `editor`. */
export async function pasteFile(
  editor: Locator,
  file: { name: string; type: string; base64: string },
): Promise<void> {
  await editor.evaluate((el, { name, type, base64 }) => {
    const data = new DataTransfer()
    data.items.add(
      new File([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], name, { type }),
    )
    el.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
    )
  }, file)
}

/** Call a mock backend command directly, the way the frontend's IPC does; resolves to its result. */
export function ipc<T>(page: Page, cmd: string, args: unknown): Promise<T> {
  return page.evaluate(
    ({ c, a }) =>
      (
        window as unknown as {
          __TAURI_INTERNALS__: { invoke: (c: string, a?: unknown) => Promise<unknown> }
        }
      ).__TAURI_INTERNALS__.invoke(c, a),
    { c: cmd, a: args },
  ) as Promise<T>
}

/** The live children of `parentId` as the backend holds them. */
export async function childIds(page: Page, parentId: string | null): Promise<string[]> {
  const { items } = await ipc<{ items: Array<{ id: string }> }>(page, 'list_blocks', {
    request: { parentId, limit: 100 },
    scope: { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL },
  })
  return items.map((b) => b.id)
}

/**
 * Attach a file to a block through `add_attachment_with_bytes`, on the mock and
 * the bridge alike; a string is its UTF-8 text. A view already showing the
 * block learns of it on its next read, so attach before opening the page.
 */
export function attachFile(
  page: Page,
  blockId: string,
  filename: string,
  mimeType: string,
  content: string | Uint8Array | number[],
): Promise<{ id: string; size_bytes: number }> {
  const bytes = Buffer.from(typeof content === 'string' ? content : Uint8Array.from(content))
  return ipc(page, 'add_attachment_with_bytes', {
    blockId,
    filename,
    mimeType,
    bytes: bytes.toString('base64'),
  })
}

/**
 * Create `count` pages "Bulk Page 001"… in Personal through the real commands,
 * each with one child block, so none is a stub or has a link. Pages are created
 * in title order and their children in reverse, so "Bulk Page 001" is the
 * oldest created and the most recently edited. Seed after boot, before opening
 * the view that lists them.
 */
export async function seedBulkPages(page: Page, count: number): Promise<void> {
  await page.evaluate(
    async ({ n, spaceId }) => {
      const { invoke } = (
        window as unknown as {
          __TAURI_INTERNALS__: { invoke: (c: string, a?: unknown) => Promise<unknown> }
        }
      ).__TAURI_INTERNALS__
      const pages: Array<{ id: string; title: string }> = []
      for (let i = 1; i <= n; i++) {
        const title = `Bulk Page ${String(i).padStart(3, '0')}`
        const id = (await invoke('create_page_in_space', {
          parentId: null,
          content: title,
          spaceId,
        })) as string
        pages.push({ id, title })
      }
      for (const { id, title } of pages.toReversed()) {
        await invoke('create_block', {
          blockType: 'content',
          content: `${title} body`,
          parentId: id,
          index: null,
          scope: { kind: 'active', space_id: spaceId },
          blockId: null,
        })
      }
    },
    { n: count, spaceId: SEED_IDS.SPACE_PERSONAL },
  )
  await settleBackend(page)
}

/**
 * Create "Facet Fixture" in Personal through the real commands: a page tagged
 * `work` at page level, with priority 1 and one child block, so the Tag and
 * Priority page facets each narrow to it alone.
 */
export async function seedFacetPage(page: Page): Promise<void> {
  const id = await ipc<string>(page, 'create_page_in_space', {
    parentId: null,
    content: 'Facet Fixture',
    spaceId: SEED_IDS.SPACE_PERSONAL,
  })
  await ipc(page, 'add_tag', { blockId: id, tagId: SEED_IDS.TAG_WORK })
  await ipc(page, 'set_priority', { blockId: id, level: '1' })
  await ipc(page, 'create_block', {
    blockType: 'content',
    content: 'Facet Fixture body',
    parentId: id,
    index: null,
    scope: { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL },
    blockId: null,
  })
  await settleBackend(page)
}

/**
 * Resolve once every write so far has had its `blocks:changed` sent, so a view
 * opened next is not refetched behind the test's back by a seed's late event.
 * A save the app holds back until an earlier one answers counts as a write, so a
 * test that holds an answer back itself must not wait here.
 * On the real backend that event waits for the writes' cache rebuilds,
 * debounced ones included.
 */
export function settleBackend(page: Page): Promise<void> {
  return page.evaluate(() =>
    (window as unknown as { __settleBackend: () => Promise<void> }).__settleBackend(),
  )
}

/** Fire a backend event at the app's `listen()` callbacks, as `emit()` from the Rust side would. */
export function emitMockEvent(page: Page, event: string, payload: unknown): Promise<void> {
  return page.evaluate(
    ({ event: evt, payload: data }) =>
      (
        window as unknown as { __emitMockEvent: (e: string, p: unknown) => Promise<void> }
      ).__emitMockEvent(evt, data),
    { event, payload },
  )
}

interface SyncChannelWindow {
  __TAURI_INTERNALS__: { invoke: (cmd: string, args?: unknown, opts?: unknown) => Promise<unknown> }
  __syncChannels?: { onmessage?: (update: unknown) => void }[]
}

/**
 * Keep every progress channel `start_sync` is handed. The backend streams a session's
 * progress, and its end, over that channel after the command returned; the mock streams
 * nothing, so a spec plays the backend's side with `streamSyncProgress`.
 */
export function keepSyncChannels(page: Page): Promise<void> {
  return page.evaluate(() => {
    const w = window as unknown as SyncChannelWindow
    const invoke = w.__TAURI_INTERNALS__.invoke
    w.__syncChannels = []
    w.__TAURI_INTERNALS__.invoke = (cmd, args, opts) => {
      if (cmd === 'start_sync') {
        w.__syncChannels?.push((args as { progress: { onmessage?: () => void } }).progress)
      }
      return invoke(cmd, args, opts)
    }
  })
}

/** How many progress channels `start_sync` has been handed since `keepSyncChannels`. */
export function syncChannelCount(page: Page): Promise<number> {
  return page.evaluate(() => (window as unknown as SyncChannelWindow).__syncChannels?.length ?? 0)
}

/** Send one update down the channel the latest `start_sync` registered, as the backend would. */
export function streamSyncProgress(page: Page, update: unknown): Promise<void> {
  return page.evaluate((u) => {
    const channels = (window as unknown as SyncChannelWindow).__syncChannels ?? []
    channels.at(-1)?.onmessage?.(u)
  }, update)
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
 * Switch the active space through the sidebar SpaceSwitcher. Returns once its list has closed:
 * while the list plays its exit animation it is still a layer, and takes the next Escape.
 */
export async function switchToSpace(page: Page, name: string): Promise<void> {
  const switcher = page.getByRole('combobox', { name: 'Switch space', exact: true })
  await switcher.click()
  await page.getByRole('option', { name, exact: true }).click()
  // The switcher's own list, not any listbox: the view switched to may hold one (query results).
  await expect(switcher).toHaveAttribute('aria-expanded', 'false')
}

/** Pair one device as the mock completes a pairing: it appears a moment after the confirm. */
export async function pairOnePeer(page: Page): Promise<void> {
  const peerCount = () => ipc<unknown[]>(page, 'list_peer_refs', undefined).then((r) => r.length)
  await ipc(page, 'confirm_pairing', {
    passphrase: 'alpha bravo charlie delta',
    scannedPeer: null,
  })
  await expect.poll(peerCount).toBe(1)
}

/** The sidebar Sync row. Its name changes with the network, so find it by the state it names. */
export function syncButton(page: Page): Locator {
  return page
    .locator('[data-sidebar="footer"]')
    .getByRole('button')
    .filter({ has: page.getByTestId('sync-state') })
}

/** The Sync row's tooltip lines (state, then last synced), opened from the keyboard. */
export async function syncTooltipLines(page: Page): Promise<Locator> {
  const button = syncButton(page)
  await button.blur()
  await button.focus()
  return page.getByRole('tooltip').locator(':scope > div > span')
}

/**
 * Pin a comment saying `words` on page `n` of the open PDF reader, its Comment
 * tool on. pdf.js places a new box among the page's other annotations one timer
 * after making it, by taking it out of the document, and gives it the focus
 * back one timer later; keys typed in between go to the dialog and are lost.
 */
export async function pinPdfComment(page: Page, n: number, words: string): Promise<void> {
  const reader = activeDialog(page)
  const pageBox = reader.locator(`.pdfViewer .page[data-page-number="${n}"]`)
  // The button shows pressed before pdf.js is in comment mode; the layer says when it is.
  await pageBox
    .locator('.annotationEditorLayer.freetextEditing')
    .click({ position: { x: 30, y: 30 } })
  const box = reader.getByRole('textbox')
  // Placing the box is also what ties it to the page's text for a screen reader.
  const id = await box.getAttribute('id')
  await expect(pageBox.locator(`.textLayer [aria-owns~="${id}"]`)).toBeAttached()
  await expect(box).toBeFocused()
  await page.keyboard.type(words)
  await expect(box).toHaveText(words)
}

/** Open Settings → Data and wait for its lazy-loaded import panel. */
export async function navigateToDataSettings(page: Page) {
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('tab', { name: 'Data' }).click()
  await expect(page.locator('[data-testid="import-panel-title"]')).toBeVisible()
}

/** Press `label` in each confirmation the import asks, in turn, each a dialog of its own. */
export async function confirmEach(page: Page, labels: readonly string[]) {
  const dialogTexts = () =>
    page
      .locator('[role="alertdialog"], [role="dialog"]')
      .evaluateAll((open) => open.map((dialog) => dialog.textContent ?? ''))
  for (const label of labels) {
    const button = page.getByRole('button', { name: label, exact: true })
    await expect(button).toHaveCount(1)
    const [asked] = (await dialogTexts()).slice(-1)
    await button.click()
    // The next confirmation can open in the same node, so wait for this one's text to go.
    await expect.poll(dialogTexts).not.toContain(asked)
  }
}

/** Pick the file `name` holding `contents` in the Data tab's input `testid`; wait for `summary`. */
export async function importFile(
  page: Page,
  testid: string,
  name: string,
  contents: string | Buffer,
  summary: string,
  confirm: readonly string[] = [],
) {
  await navigateToDataSettings(page)
  await page
    .getByTestId(testid)
    .setInputFiles({ name, mimeType: '', buffer: Buffer.from(contents) })
  await confirmEach(page, confirm)
  await expect(page.getByTestId('import-result')).toContainText(summary)
}

/**
 * Pick a folder `folder` holding `files` (path → contents) in the input `testid`.
 * The FileList is set in the page, each File carrying the `webkitRelativePath`
 * a folder picker gives it: Playwright's own directory upload cannot read a
 * file whose name is not ASCII (`Über.md`).
 */
export async function importFolder(
  page: Page,
  testid: string,
  folder: string,
  files: Record<string, string | Buffer>,
  summary: string,
  confirm: readonly string[] = [],
) {
  await navigateToDataSettings(page)
  const entries = Object.entries(files).map(([rel, contents]) => ({
    name: rel.slice(rel.lastIndexOf('/') + 1),
    rel: `${folder}/${rel}`,
    b64: Buffer.from(contents).toString('base64'),
  }))
  await page.getByTestId(testid).evaluate((input: HTMLInputElement, list) => {
    const picked = new DataTransfer()
    for (const { name, rel, b64 } of list) {
      const file = new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], name)
      Object.defineProperty(file, 'webkitRelativePath', { value: rel })
      picked.items.add(file)
    }
    input.files = picked.files
    input.dispatchEvent(new Event('change', { bubbles: true }))
  }, entries)
  await confirmEach(page, confirm)
  await expect(page.getByTestId('import-result')).toContainText(summary)
}

/**
 * Answer `pick_mirror_folder`, the system's folder dialog, with `folder`, passing every other
 * command through to the backend. Only the bridge can stub it: in the Tauri app
 * `__TAURI_INTERNALS__.invoke` is non-writable.
 */
export async function stubFolderPick(page: Page, folder: string): Promise<void> {
  await page.evaluate((picked) => {
    type Invoke = (cmd: string, args?: unknown, options?: unknown) => Promise<unknown>
    const internals = (window as unknown as { __TAURI_INTERNALS__: { invoke: Invoke } })
      .__TAURI_INTERNALS__
    const real = internals.invoke
    internals.invoke = (cmd, args, options) =>
      cmd === 'pick_mirror_folder' ? Promise.resolve(picked) : real(cmd, args, options)
  }, folder)
}

/** Open the page titled exactly `title` from Pages, after leaving the current view. */
export async function reopenTitled(page: Page, title: string) {
  await navigateToView(page, 'Tags')
  await navigateToView(page, 'Pages')
  await page.locator(`span[data-page-title="${title}"]`).click()
  await expect(page.locator('[aria-label="Page title"]')).toHaveText(title)
}

/** The open page's row of the block whose text holds `text`. */
export function rowOf(page: Page, text: string): Locator {
  return page
    .locator('li[data-block-id]')
    .filter({ has: page.locator('[data-testid="block-static"]', { hasText: text }) })
}

/** What `get_mirror_status` reports of the Markdown mirror's passes. */
export interface MirrorStatus {
  last_pass_ms: number | null
  diverged: Array<{ page_id: string; path: string }>
  failed: Array<{ page_id: string; path: string; message: string }>
}

/** Point the bridge vault's Markdown mirror at `folder` and wait for its first pass there. */
export async function startMirror(page: Page, folder: string, readBack = true): Promise<void> {
  await ipc(page, 'set_mirror_folder', { path: folder, readBack })
  await expect
    .poll(async () => (await ipc<MirrorStatus>(page, 'get_mirror_status', {})).last_pass_ms)
    .not.toBeNull()
}

/** The mirror's file for page `title` under `folder`, wherever its space put it. */
export function mirrorFile(folder: string, title: string): string | undefined {
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name === `${title}.md`)
    .map((entry) => join(entry.parentPath, entry.name))[0]
}

/** The text of the mirror's file for page `title`, or '' while it has none. */
export function mirrorText(folder: string, title: string): string {
  const file = mirrorFile(folder, title)
  return file === undefined ? '' : readFileSync(file, 'utf8')
}

/** The mirror's status once a pass that began after this call has ended. */
export async function mirrorPassAfter(page: Page): Promise<MirrorStatus> {
  const since = (await ipc<MirrorStatus>(page, 'get_mirror_status', {})).last_pass_ms
  let status: MirrorStatus | undefined
  await expect
    .poll(async () => {
      status = await ipc<MirrorStatus>(page, 'get_mirror_status', {})
      return status.last_pass_ms !== since
    })
    .toBe(true)
  return status as MirrorStatus
}

/** Runs a palette command by its label, from the Commands mode Ctrl+P opens. */
export async function runPaletteCommand(page: Page, label: string): Promise<void> {
  await page.keyboard.press('Control+p')
  const input = page.getByTestId('command-palette-input')
  await expect(input).toBeFocused()
  await input.fill(label)
  await page
    .getByTestId('command-palette')
    .getByRole('option', { name: label, exact: true })
    .click()
  await expect(input).toBeHidden()
}

export const pageTitle = (page: Page) => page.locator('[aria-label="Page title"]')

/** Make the next call to `cmd` fail, as a backend error would; later calls go through. */
export function failNext(page: Page, cmd: string, message: string): Promise<void> {
  return page.evaluate(
    ({ c, m }) => {
      const internals = (
        window as unknown as {
          __TAURI_INTERNALS__: { invoke: (c: string, a?: unknown, o?: unknown) => Promise<unknown> }
        }
      ).__TAURI_INTERNALS__
      const invoke = internals.invoke
      let failed = false
      internals.invoke = (called, args, opts) => {
        if (called !== c || failed) return invoke(called, args, opts)
        failed = true
        return Promise.reject({ kind: 'database', message: m })
      }
    },
    { c: cmd, m: message },
  )
}

/**
 * Answer the updater plugin's `check` as the release server would: `null` is
 * "no newer release", metadata is an available one. The mock rejects every
 * `plugin:updater|*` call by design (`PLUGIN_HANDLERS` in
 * src/lib/tauri-mock/handlers.ts), so a caller stands in for the server by
 * wrapping the live `invoke`, as `installIpcRecorder` does.
 */
export async function answerUpdateCheck(page: Page, answer: Record<string, unknown> | null) {
  await page.evaluate((next) => {
    const w = window as unknown as {
      __TAURI_INTERNALS__: Record<string, unknown>
      __updateCheckAnswer?: unknown
      __updateCheckWrapped?: boolean
    }
    w.__updateCheckAnswer = next
    if (w.__updateCheckWrapped) return
    w.__updateCheckWrapped = true
    const internals = w.__TAURI_INTERNALS__
    const original = internals['invoke'] as (c: string, a?: unknown, o?: unknown) => unknown
    internals['invoke'] = (cmd: string, args?: unknown, opts?: unknown) =>
      cmd === 'plugin:updater|check'
        ? Promise.resolve(w.__updateCheckAnswer)
        : original(cmd, args, opts)
  }, answer)
}

/** The bottom of the caret, and the top of the toolbar pinned on the keyboard. */
export function caretAndToolbar(page: Page): Promise<{ caret: number; toolbar: number }> {
  return page.evaluate(() => {
    const caret = window.getSelection()?.getRangeAt(0).getBoundingClientRect().bottom
    const bar = document.querySelector('[data-testid="formatting-toolbar"][data-pinned]')
    return { caret: caret ?? Infinity, toolbar: bar?.getBoundingClientRect().top ?? -Infinity }
  })
}

/** The Tags view's field, which finds a tag and offers to create the name none has. */
export function tagField(page: Page): Locator {
  return page.getByRole('textbox', { name: 'Find or create a tag' })
}

/** Creates `name` from the Tags view, which stays open. */
export async function createTagInView(page: Page, name: string): Promise<void> {
  await tagField(page).fill(name)
  await page.getByRole('button', { name: `Create "#${name}"`, exact: true }).click()
}

/** Picks an entry of the ⋮ on `name`'s row in the Tags view. */
export async function pickTagAction(
  page: Page,
  name: string,
  action: 'Set tag color' | 'Rename tag' | 'Delete tag',
): Promise<void> {
  await page.getByRole('button', { name: `Actions for ${name}`, exact: true }).click()
  await page.getByRole('menuitem', { name: action, exact: true }).click()
}

/** Make the first block of the open page the query `text`; returns its result widget. */
export async function writeQueryBlock(page: Page, text: string): Promise<Locator> {
  await focusBlock(page)
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.type(`{{query ${text}}}`, { delay: 10 })
  await saveBlock(page)
  return page.getByTestId('sortable-block').first().getByTestId('query-result')
}

interface HeldAnswerWindow {
  __TAURI_INTERNALS__: { invoke: (cmd: string, args?: unknown, opts?: unknown) => Promise<unknown> }
  __answerHeld?: () => void
}

/** `command` writes at once, and answers only on `answerHeld`; with `toText`, where its text starts so. */
export async function holdAnswer(page: Page, command: string, toText = ''): Promise<void> {
  await page.evaluate(
    ([held, start]) => {
      const w = window as unknown as HeldAnswerWindow
      const { invoke } = w.__TAURI_INTERNALS__
      const answered = new Promise<void>((resolve) => {
        w.__answerHeld = resolve
      })
      w.__TAURI_INTERNALS__.invoke = async (cmd, args, opts) => {
        const answer = await invoke(cmd, args, opts)
        const text = (args as { toText?: string } | undefined)?.toText ?? ''
        if (cmd === held && text.startsWith(start)) await answered
        return answer
      }
    },
    [command, toText] as const,
  )
}

export const answerHeld = (page: Page) =>
  page.evaluate(() => (window as unknown as HeldAnswerWindow).__answerHeld?.())

/** Lets `pressBack` send Android's Back down the channel the app hands the plugin at launch. */
export async function keepBackChannel(page: Page): Promise<void> {
  await page.addInitScript(() => {
    type Invoke = (cmd: string, args?: unknown, opts?: unknown) => Promise<unknown>
    const scope = window as unknown as { __pressBack?: () => void }
    let internals: object | undefined
    Object.defineProperty(window, '__TAURI_INTERNALS__', {
      get: () => internals,
      set: (value: object) => {
        if (value === internals) return
        internals = value
        let invoke: Invoke | undefined
        Object.defineProperty(value, 'invoke', {
          get: () => invoke,
          set: (real: Invoke) => {
            invoke = (cmd, args, opts) => {
              const { event, handler } = (args ?? {}) as {
                event?: string
                handler?: { onmessage: () => void }
              }
              if (cmd === 'plugin:app|register_listener' && event === 'back-button') {
                scope.__pressBack = () => handler?.onmessage()
              }
              return real(cmd, args, opts)
            }
          },
        })
      },
    })
  })
}

/** Android's Back; needs `keepBackChannel` before the boot. */
export const pressBack = (page: Page): Promise<void> =>
  page.evaluate(() => (window as unknown as { __pressBack: () => void }).__pressBack())
