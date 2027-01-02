#!/usr/bin/env node
// Page mode against block mode on WebKitGTK, Linux's webview (#5691): the numbers behind
// page mode's block cap (`PAGE_MODE_BLOCK_CAP`, `src/editor/page-mode/page-mode-fit.ts`).
// `e2e/perf.spec.ts -g 'page mode'` is the same comparison on Chromium.
//
// Usage, from the repo root (needs `webkit2gtk-driver` and xvfb):
//   VITE_E2E=1 npx vite build
//   xvfb-run -a -s '-screen 0 1280x1024x24' node scripts/measure-page-mode-webkit.mjs
//
// Env: SIZES (default 250,500,1000,2000), REPEATS (3), CONFIGS (blocks,blocks-all,page,switch,first), PORT
// (5316), WD_PORT (4446), OUT (a JSON file for every sample), CSS (a stylesheet a `+css` config
// adds, e.g. CONFIGS=page,page+css CSS='.page-mode-editor [data-page-block] { … }').
//
// It serves `dist/` with `vite preview` against the in-page mock, drives MiniBrowser through
// WebKitWebDriver, and seeds a page per size and repeat through the mock's IPC (`seed`):
// paragraphs of mixed length, with tasks, headings and code blocks among them.
// The cap is lifted for the run (`window.__pageModeBlockCap`, honoured by VITE_E2E builds only).
// Each repeat rotates the order the configs open the page in, so drifting load on the box hits
// every config alike. Per config:
//  - open: the last click or key (Enter in the palette) to the frame after the page is drawn,
//    which is its first block in block mode and its last in page mode (ProseMirror renders all);
//  - key p50 / p95: 50 keys typed into the block nearest the middle, each from its event
//    timestamp to the task after the next frame; INP: the worst Event Timing interaction;
//  - scroll: 120 px a frame from top to bottom; long frames are rAF intervals over 50 ms.
// `switch` opens the page in block mode and measures the Blocks | Page switch alone, both ways,
// `SWITCHES` times after one unmeasured round: from the click to the frame after the mode it left
// is gone. `CONFIGS=switch SIZES=30,150,500` is the quick run.
// `first` is the first switch after a start, once per repeat and whatever SIZES says: it starts the
// app on the seed's "Getting Started" and presses Page as soon as the page is drawn; it starts again,
// waits `SETTLE_MS` and presses; then goes back and presses once more, for a later switch to compare.
// `CONFIGS=first REPEATS=9` is the quick run.
// `blocks` is block mode as it opens: `INITIAL_MOUNT_LIMIT` rows mounted and a "Show more" row
// (`use-block-mount-limit.ts`); `blocks-all` clicks it until every row is mounted.
// Prints median [min–max] over the repeats. Xvfb rasterizes in software, so read frame times
// against the other configs in the same run, never as absolute numbers; read a difference
// whose ranges overlap as none.
import { spawn } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { loadavg } from 'node:os'

import { remote } from 'webdriverio'

const SIZES = (process.env['SIZES'] ?? '250,500,1000,2000').split(',').map(Number)
const REPEATS = Number(process.env['REPEATS'] ?? 3)
const CONFIGS = (process.env['CONFIGS'] ?? 'blocks,blocks-all,page,switch,first').split(',')
const PORT = Number(process.env['PORT'] ?? 5316)
const WD_PORT = Number(process.env['WD_PORT'] ?? 4446)
const ORIGIN = `http://localhost:${PORT}`
/** The configs measured on a page of each size. */
const SIZED = CONFIGS.filter((config) => config !== 'first')
/** The measured rounds of a `switch` sample, there and back. */
const SWITCHES = 5
/** How long a `first` sample leaves a started app before the switch pressed late. */
const SETTLE_MS = 4000
/** Each mode once the one it replaces is gone. */
const SWITCHED = {
  page: '[data-testid="mode-swap"]:not(:has([data-slot="mode-swap-outgoing"])) [data-testid="page-mode-editor"]',
  blocks:
    '[data-testid="mode-swap"]:not(:has([data-testid="page-mode-editor"])) [data-testid="block-static"]',
}
const TYPED = ' the quick brown fox jumps over the lazy dog again'
const PAGE_EDITOR = '[data-testid="page-mode-editor"]'
const MINIBROWSER = '/usr/lib/x86_64-linux-gnu/webkit2gtk-4.1/MiniBrowser'

/**
 * What the probe callbacks read and write on the page's `window`; they run in the webview, so they
 * cannot share anything with this file but their arguments.
 *
 * @typedef {Window & typeof globalThis & {
 *   __TAURI_INTERNALS__: { invoke: (cmd: string, args: object) => Promise<unknown> },
 *   __ready__: number | null,
 *   __typing__: {
 *     keys: number[],
 *     events: number[],
 *     observer: PerformanceObserver,
 *     listener: (event: KeyboardEvent) => void,
 *   },
 *   __pageModeBlockCap: number,
 * }} ProbeWindow
 */

if (CONFIGS.some((c) => c.endsWith('+css')) && !process.env['CSS']) {
  throw new Error('a +css config needs CSS')
}

const preview = spawn(
  'node_modules/.bin/vite',
  ['preview', '--port', String(PORT), '--strictPort'],
  {
    stdio: ['ignore', 'pipe', 'inherit'],
  },
)
const children = [preview, spawn('WebKitWebDriver', [`--port=${WD_PORT}`], { stdio: 'ignore' })]
process.on('exit', () => {
  for (const child of children) child.kill()
})
// Its own banner, not a fetch: a server already on PORT answers a fetch while `--strictPort`
// makes this one exit, and the run would measure that server.
/** @type {Promise<void>} */
const previewReady = new Promise((resolve, reject) => {
  preview.stdout.on('data', (chunk) => {
    if (String(chunk).includes('Local:')) resolve()
  })
  preview.on('exit', (code) => reject(new Error(`vite preview on ${ORIGIN} exited (${code})`)))
})
await previewReady

// A variable, not a literal: `webkitgtk:browserOptions` is the WebKitGTK driver's own capability,
// which wdio's types do not list.
const capabilities = {
  'wdio:enforceWebDriverClassic': true,
  'webkitgtk:browserOptions': { binary: MINIBROWSER, args: ['--automation'] },
}

const browser = await remote({
  hostname: 'localhost',
  port: WD_PORT,
  path: '/',
  logLevel: 'error',
  strictSelectors: false,
  connectionRetryTimeout: 600_000,
  capabilities,
})
const $ = (s) => browser.$(s)
const pause = (ms) => browser.pause(ms)
const sidebar = (label) => $('[data-slot="sidebar"]').$(`button=${label}`)

/**
 * @param {number} size
 * @param {string} title
 */
function seed(size, title) {
  return browser.execute(
    (/** @type {number} */ n, /** @type {string} */ pageTitle) => {
      /**
       * @param {string} cmd
       * @param {object} args
       */
      const invoke = (cmd, args) =>
        /** @type {ProbeWindow} */ (window).__TAURI_INTERNALS__.invoke(cmd, args)
      const words =
        'lorem ipsum dolor sit amet project meeting idea review draft notes plan ship'.split(' ')
      const sentence = (i, len) =>
        Array.from({ length: len }, (_, k) => words[(i + k * 7) % words.length]).join(' ')
      const content = (i) => {
        if (i % 40 === 17) {
          return `\`\`\`ts\nconst total = items.reduce((a, b) => a + b, 0)\nfunction f(x: number) {\n  return x * ${i}\n}\n\`\`\``
        }
        if (i % 25 === 5) return `## Section ${i}`
        const extra = i % 6 === 0 ? ' with **bold** and `code`' : ''
        return `${sentence(i, 6 + ((i * 13) % 40))}${extra}.`
      }
      return (async () => {
        const parentId = await invoke('create_page_in_space', {
          parentId: null,
          content: pageTitle,
          // `SEED_IDS.SPACE_PERSONAL` (`src/lib/tauri-mock/seed.ts`), which this script cannot import.
          spaceId: '00000000000000000AGAR1CPER',
        })
        const created = /** @type {{ blocks: { id: string }[] }} */ (
          await invoke('create_blocks_batch', {
            specs: Array.from({ length: n }, (_, i) => ({
              blockType: 'content',
              content: content(i),
              parentId,
              position: null,
            })),
          })
        )
        const ids = created.blocks.map((b) => b.id)
        await invoke('set_todo_state_batch', {
          blockIds: ids.filter((_, i) => i % 8 === 3 && i % 16 !== 11),
          state: 'TODO',
        })
        await invoke('set_todo_state_batch', {
          blockIds: ids.filter((_, i) => i % 16 === 11),
          state: 'DONE',
        })
        return ids.length
      })()
    },
    size,
    title,
  )
}

/**
 * Choose the editing mode as the switch does, and add or drop the experiment's stylesheet.
 *
 * @param {string} config
 */
async function prepare(config) {
  await browser.execute(
    (/** @type {string} */ mode, /** @type {string | undefined} */ css) => {
      const oldValue = localStorage.getItem('agaric-edit-mode')
      localStorage.setItem('agaric-edit-mode', mode)
      dispatchEvent(
        new StorageEvent('storage', { key: 'agaric-edit-mode', oldValue, newValue: mode }),
      )
      document.querySelector('style[data-probe-css]')?.remove()
      if (css) {
        const style = document.createElement('style')
        style.setAttribute('data-probe-css', '')
        style.textContent = css
        document.head.append(style)
      }
    },
    config.startsWith('page') ? 'page' : 'blocks',
    config.endsWith('+css') ? process.env['CSS'] : '',
  )
}

/**
 * Run `act`; resolves with the time from its last click or key to the frame after `ready` appears.
 *
 * @param {string} ready
 * @param {() => Promise<void>} act
 */
async function timeToFrame(ready, act) {
  await browser.execute((/** @type {string} */ sel) => {
    let t0 = 0
    const mark = () => {
      t0 = performance.now()
    }
    addEventListener('click', mark, true)
    addEventListener('keydown', mark, true)
    const probeWindow = /** @type {ProbeWindow} */ (window)
    probeWindow.__ready__ = null
    new MutationObserver((_, observer) => {
      if (t0 === 0 || !document.querySelector(sel)) return
      observer.disconnect()
      removeEventListener('click', mark, true)
      removeEventListener('keydown', mark, true)
      requestAnimationFrame(() =>
        setTimeout(() => {
          probeWindow.__ready__ = performance.now() - t0
        }),
      )
    }).observe(document, { childList: true, subtree: true })
  }, ready)
  await act()
  /** @type {number | null} */
  let ms = null
  await browser.waitUntil(
    async () => {
      ms = await browser.execute(() => /** @type {ProbeWindow} */ (window).__ready__)
      return ms !== null
    },
    { timeout: 300_000, interval: 100 },
  )
  return ms
}

/**
 * Open `title` from the palette, timed.
 *
 * @param {string} title
 * @param {string} ready
 */
function open(title, ready) {
  return timeToFrame(ready, async () => {
    await browser.keys(['Escape'])
    await browser.keys(['Control', 'k'])
    const input = $('[cmdk-input]')
    await input.waitForDisplayed({ timeout: 10_000 })
    await input.setValue(title)
    await $(`[cmdk-item]*=${title}`).waitForDisplayed({ timeout: 20_000 })
    await pause(300)
    await browser.keys(['Enter'])
  })
}

/** The switch there and back, `SWITCHES` times after one that loads page mode: each way's median. */
async function switchMeasured() {
  const toPage = []
  const toBlocks = []
  for (let round = 0; round <= SWITCHES; round += 1) {
    const there = await timeToFrame(SWITCHED.page, () => $('button=Page').click())
    await pause(500)
    const back = await timeToFrame(SWITCHED.blocks, () => $('button=Blocks').click())
    await pause(500)
    if (round === 0) continue
    toPage.push(there)
    toBlocks.push(back)
  }
  return { toPageMs: quantile(toPage, 0.5), toBlocksMs: quantile(toBlocks, 0.5) }
}

/**
 * Start the app on the page it was left on, and press Page `wait` ms after its first block is drawn.
 *
 * @param {number} wait
 */
async function firstSwitch(wait) {
  await browser.url(ORIGIN)
  return timeToFrame(SWITCHED.page, () =>
    browser.execute((/** @type {number} */ ms) => {
      const press = () => {
        const modes = [
          .../** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('[role="radio"]')),
        ]
        const page = modes.find((mode) => mode.textContent === 'Page')
        if (!page || !document.querySelector('[data-testid="block-static"]')) return false
        setTimeout(() => page.click(), ms)
        return true
      }
      if (press()) return
      new MutationObserver((_, observer) => {
        if (press()) observer.disconnect()
      }).observe(document, { childList: true, subtree: true })
    }, wait),
  )
}

/** The first switch after a start, pressed at once and late, and a later one. */
async function firstMeasured() {
  const atOnceMs = await firstSwitch(0)
  const settledMs = await firstSwitch(SETTLE_MS)
  await pause(500)
  await $('button=Blocks').click()
  await $(SWITCHED.blocks).waitForExist({ timeout: 10_000 })
  await pause(500)
  const laterMs = await timeToFrame(SWITCHED.page, () => $('button=Page').click())
  return { config: 'first', load1: loadavg()[0], atOnceMs, settledMs, laterMs }
}

/**
 * Tag the page's scroll container, so the scripts after this find it.
 *
 * @param {string} mode
 */
function tagScroller(mode) {
  return browser.execute((/** @type {string} */ m) => {
    let el = document.querySelector(
      m === 'page' ? '[data-page-block]' : '[data-testid="block-static"]',
    )
    while (el) {
      const oy = getComputedStyle(el).overflowY
      if ((oy === 'auto' || oy === 'scroll') && el.scrollHeight > el.clientHeight + 10) break
      el = el.parentElement
    }
    el?.setAttribute('data-probe-scroller', '')
    return el !== null
  }, mode)
}

function scrollThrough() {
  return browser.execute(
    () =>
      new Promise((done) => {
        // `tagScroller` tagged it before this runs.
        const el = /** @type {Element} */ (document.querySelector('[data-probe-scroller]'))
        el.scrollTop = 0
        /** @type {number[]} */
        const deltas = []
        let last = 0
        let stall = 0
        const step = (/** @type {number} */ now) => {
          if (last) deltas.push(now - last)
          last = now
          const atEnd = el.scrollTop + el.clientHeight >= el.scrollHeight - 2
          stall = atEnd ? stall + 1 : 0
          // A second at the end, for rows that mount as the end nears.
          if (stall > 60 || deltas.length > 6000) {
            done({
              frames: deltas.length,
              long: deltas.filter((d) => d > 50).length,
              worst: Math.max(0, ...deltas),
              median: deltas.toSorted((a, b) => a - b)[Math.floor(deltas.length / 2)] ?? 0,
            })
            return
          }
          el.scrollTop += 120
          requestAnimationFrame(step)
        }
        requestAnimationFrame(step)
      }),
  )
}

/**
 * Scroll to the middle and tag the text block nearest the viewport's centre.
 *
 * @param {string} mode
 */
async function tagMiddleBlock(mode) {
  await browser.execute(() => {
    const el = /** @type {Element} */ (document.querySelector('[data-probe-scroller]'))
    el.scrollTop = (el.scrollHeight - el.clientHeight) / 2
  })
  await pause(800)
  return browser.execute((/** @type {string} */ m) => {
    const box = /** @type {Element} */ (
      document.querySelector('[data-probe-scroller]')
    ).getBoundingClientRect()
    const mid = box.top + box.height / 2
    const rows = document.querySelectorAll(
      m === 'page' ? '[data-page-block]:not([data-rendered])' : '[data-testid="block-static"]',
    )
    /** @type {Element | null} */
    let best = null
    let bestDistance = Infinity
    for (const row of rows) {
      if (row.querySelector('pre')) continue
      const r = row.getBoundingClientRect()
      const distance = Math.abs(r.top + r.height / 2 - mid)
      if (r.height > 0 && distance < bestDistance) {
        bestDistance = distance
        best = row
      }
    }
    best?.setAttribute('data-probe-target', '')
    return best !== null
  }, mode)
}

/** Type TYPED a key at a time; each key's latency, and the worst interaction. */
async function typeMeasured() {
  await browser.execute(() => {
    /** @type {number[]} */
    const keys = []
    /** @type {number[]} */
    const events = []
    const observer = new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        if (/** @type {PerformanceEventTiming} */ (e).interactionId) events.push(e.duration)
      }
    })
    // `durationThreshold` is missing from the DOM lib's `PerformanceObserverInit`.
    observer.observe(
      /** @type {PerformanceObserverInit & { durationThreshold: number }} */ ({
        type: 'event',
        durationThreshold: 16,
      }),
    )
    const listener = (/** @type {KeyboardEvent} */ event) => {
      requestAnimationFrame(() => setTimeout(() => keys.push(performance.now() - event.timeStamp)))
    }
    addEventListener('keydown', listener, true)
    const probeWindow = /** @type {ProbeWindow} */ (window)
    probeWindow.__typing__ = { keys, events, observer, listener }
  })
  for (const ch of TYPED) {
    await browser.keys([ch])
    await pause(100)
  }
  await pause(1000)
  return browser.execute((/** @type {string} */ typed) => {
    const probe = /** @type {ProbeWindow} */ (window).__typing__
    removeEventListener('keydown', probe.listener, true)
    probe.observer.disconnect()
    const focused = document.activeElement?.closest('[contenteditable="true"]')
    return {
      keys: probe.keys,
      inp: Math.max(0, ...probe.events),
      landed: (focused?.textContent ?? '').includes(typed.trim()),
    }
  }, TYPED)
}

/**
 * @param {number[]} values
 * @param {number} q
 */
function quantile(values, q) {
  const sorted = values.toSorted((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? Number.NaN
}

/**
 * @param {string} config
 * @param {number} size
 * @param {string} title
 */
async function measure(config, size, title) {
  const mode = config.startsWith('page') ? 'page' : 'blocks'
  await sidebar('Tags').click()
  await $('[data-testid^="tag-item-"]').waitForExist({ timeout: 30_000 })
  await prepare(config)
  const ready =
    mode === 'page'
      ? `${PAGE_EDITOR} > [data-page-block]:nth-child(${size})`
      : '[data-testid="block-static"]'
  const openMs = await open(title, ready)
  await pause(1500)
  if (config.startsWith('switch')) {
    return { config, size, load1: loadavg()[0], openMs, ...(await switchMeasured()) }
  }
  const showMore = '[data-testid="block-tree-mount-boundary"] button'
  while (config === 'blocks-all' && (await $(showMore).isExisting())) {
    await $(showMore).click()
    await pause(1500)
  }
  if (!(await tagScroller(mode))) throw new Error(`${config} ${size}: no scroll container`)
  const scroll = await scrollThrough()
  if (!(await tagMiddleBlock(mode))) throw new Error(`${config} ${size}: no block mid-page`)
  await $('[data-probe-target]').click()
  await browser.keys(['End'])
  await pause(500)
  const typing = await typeMeasured()
  if (!typing.landed || typing.keys.length !== TYPED.length) {
    throw new Error(`${config} ${size}: typing did not land (${typing.keys.length} keys)`)
  }
  await browser.keys(['Escape'])
  await pause(1500)
  return {
    config,
    size,
    load1: loadavg()[0],
    openMs,
    keyP50: quantile(typing.keys, 0.5),
    keyP95: quantile(typing.keys, 0.95),
    inp: typing.inp,
    scrollLong: scroll.long,
    scrollWorst: scroll.worst,
    scrollMedianFrame: scroll.median,
    scrollFrames: scroll.frames,
  }
}

const samples = []
try {
  await browser.setWindowSize(1280, 900)
  await browser.setTimeout({ script: 600_000 })
  await browser.url(ORIGIN)
  await browser.execute(() => {
    localStorage.setItem('agaric-onboarding-done', 'true')
    localStorage.setItem('agaric-gesture-coachmark-seen', 'true')
  })
  if (CONFIGS.includes('first')) {
    await browser.url(ORIGIN)
    await $('[data-testid="block-static"]').waitForExist({ timeout: 30_000 })
    await open('Getting Started', '[aria-label="Page title"]')
    await pause(1000)
    for (let repeat = 0; repeat < REPEATS; repeat += 1) {
      const sample = await firstMeasured()
      samples.push(sample)
      console.log(JSON.stringify(sample))
    }
  }
  for (const size of SIZED.length > 0 ? SIZES : []) {
    for (let repeat = 0; repeat < REPEATS; repeat += 1) {
      // A config may have left page mode on, in which the journal's day would open.
      await browser.execute(() => localStorage.setItem('agaric-edit-mode', 'blocks'))
      await browser.url(ORIGIN)
      await sidebar('Journal').waitForClickable({ timeout: 30_000 })
      await sidebar('Journal').click()
      await $('[data-testid="block-static"]').waitForExist({ timeout: 30_000 })
      await browser.execute(() => {
        ;/** @type {ProbeWindow} */ (window).__pageModeBlockCap = 100_000
      })
      const title = `Cap probe ${size} r${repeat}`
      const seeded = await seed(size, title)
      if (seeded !== size) throw new Error(`seeded ${seeded} of ${size} blocks`)
      const k = repeat % SIZED.length
      for (const config of [...SIZED.slice(k), ...SIZED.slice(0, k)]) {
        const sample = await measure(config, size, title)
        samples.push(sample)
        console.log(JSON.stringify(sample))
      }
    }
  }
} finally {
  await browser.deleteSession()
  if (process.env['OUT']) writeFileSync(process.env['OUT'], JSON.stringify(samples, null, 2))
}

const band = (values) => {
  const sorted = values.toSorted((a, b) => a - b)
  if (sorted.includes(undefined)) return ''
  const r = (v) => (v >= 10 ? Math.round(v) : Math.round(v * 10) / 10)
  return `${r(quantile(sorted, 0.5))} [${r(sorted[0])}–${r(sorted.at(-1))}]`
}
const metrics = {
  'open, ms': (s) => s.openMs,
  'key p50, ms': (s) => s.keyP50,
  'key p95, ms': (s) => s.keyP95,
  'INP typing, ms': (s) => s.inp,
  'switch to page, ms': (s) => s.toPageMs,
  'switch to blocks, ms': (s) => s.toBlocksMs,
  'scroll long frames': (s) => s.scrollLong,
  'scroll worst frame, ms': (s) => s.scrollWorst,
  'scroll median frame, ms': (s) => s.scrollMedianFrame,
  'load average': (s) => s.load1,
}
console.log(`\nWebKitGTK, ${REPEATS} repeats: median [min–max]`)
/**
 * @param {Record<string, (sample: any) => number | undefined>} picks
 * @param {(sample: any) => boolean} of
 */
const row = (picks, of) => {
  const runs = samples.filter(of)
  return Object.fromEntries(
    Object.entries(picks).map(([name, pick]) => [name, band(runs.map(pick))]),
  )
}
if (CONFIGS.includes('first')) {
  const picks = {
    'pressed at once, ms': (s) => s.atOnceMs,
    [`pressed ${SETTLE_MS} ms later, ms`]: (s) => s.settledMs,
    'a later switch, ms': (s) => s.laterMs,
    'load average': (s) => s.load1,
  }
  console.table({ 'first switch after a start': row(picks, (s) => s.config === 'first') })
}
if (SIZED.length > 0) {
  console.table(
    Object.fromEntries(
      SIZES.flatMap((size) =>
        SIZED.map((config) => [
          `${config} ${size}`,
          row(metrics, (s) => s.size === size && s.config === config),
        ]),
      ),
    ),
  )
}
process.exit(0)
