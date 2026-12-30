import { basename, relative } from 'node:path'

import { expect as baseExpect, test as baseTest, type Page } from '@playwright/test'

import { BRIDGE_BINARY, type Bridge, startBridge } from '../bridge'
import { COVERAGE_DIR, recordCoverage } from '../coverage'

/**
 * Playwright's `expect`, whose `poll` looks every 100 ms. Its own looks grow to one a second, so a
 * save that lands just after a look is seen a second late, in a test that polls after every step.
 */
export const expect: typeof baseExpect = new Proxy(baseExpect, {
  get(target, key, receiver) {
    if (key !== 'poll') return Reflect.get(target, key, receiver) as unknown
    const poll: typeof baseExpect.poll = (look, options) =>
      target.poll(look, {
        intervals: [100],
        ...(typeof options === 'string' ? { message: options } : options),
      })
    return poll
  },
})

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
  // Kept from before a test's `page.clock` replaces it: an answer waiting on a stopped clock never comes.
  const wait = window.setTimeout.bind(window)
  const late = new Set<Promise<void>>()
  const slowed =
    (invoke: Invoke): Invoke =>
    async (cmd, ...rest) => {
      try {
        return await invoke(cmd, ...rest)
      } finally {
        if (!cmd.startsWith('plugin:')) {
          const held = new Promise<void>((done) => wait(done, Math.random() * answers))
          late.add(held)
          await held
          late.delete(held)
        }
      }
    }
  // `settleBackend` waits for them too, as it does for an answer that is not held.
  let settle: (() => Promise<void>) | undefined
  Object.defineProperty(window, '__settleBackend', {
    configurable: true,
    get: () => settle,
    set: (next: () => Promise<void>) => {
      settle = async () => {
        await next()
        await Promise.all(late)
      }
    },
  })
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

/** A PNG of `width` × `height` that the page draws: a square of its own colour in each corner. */
export async function drawnPng(page: Page, width: number, height: number): Promise<Buffer> {
  const base64 = await page.evaluate(
    ([w, h]) => {
      const canvas = document.createElement('canvas')
      canvas.width = w
      canvas.height = h
      const pen = canvas.getContext('2d')
      if (!pen) throw new Error('no 2d context')
      pen.fillStyle = '#dbe7d3'
      pen.fillRect(0, 0, w, h)
      const side = Math.min(w, h) / 5
      for (const [colour, x, y] of [
        ['#a4262c', 0, 0],
        ['#1f5fa8', w - side, 0],
        ['#c98a00', 0, h - side],
        ['#5b2e91', w - side, h - side],
      ] as const) {
        pen.fillStyle = colour
        pen.fillRect(x, y, side, side)
      }
      return canvas.toDataURL('image/png').split(',')[1] ?? ''
    },
    [width, height] as const,
  )
  return Buffer.from(base64, 'base64')
}
