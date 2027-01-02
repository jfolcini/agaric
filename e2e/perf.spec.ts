// @real-backend
/**
 * Opt-in performance run: `AGARIC_PERF=1 npx playwright test e2e/perf.spec.ts`.
 *
 * Seeds a vault through the mock's own IPC (default 500 pages × 20 blocks, each
 * page with one dated TODO and one tagged block, plus one 500-block page),
 * drives the core journeys, and prints one row per journey. On a view journey
 * (Pages, Search, Agenda, Tags) `wallMs` is the click to the first data row.
 *
 *  - `inp`: worst Event Timing interaction (the web-vitals INP definition).
 *  - `appLongFrames` / `worstFrame`: Long Animation Frames, minus mock time.
 *  - `peakBlocks` / `peakNodes`: most fully rendered blocks / DOM nodes seen in
 *    any frame, which exposes render-everything-then-discard patterns.
 *  - `commits`: React commits (counted through the devtools hook).
 *  - `cpu`: main-thread self time by bundle chunk (`react-vendor`, `editor`,
 *    `ui-radix`, `index` = app code, `tauri-mock` = not in production).
 *
 * Every mock handler runs in its own task and is timed apart (`mockMs`). Real
 * IPC is async and out-of-process; without the deferral the in-page mock's cost
 * lands inside the interaction that called it and inflates INP.
 *
 * Knobs: `AGARIC_PERF_CPU=4` throttles the CPU (a mid-range laptop or phone),
 * `AGARIC_PERF_PAGES` / `AGARIC_PERF_BLOCKS` set the vault size,
 * `AGARIC_PERF_REVEAL=1` turns on "Show Markdown syntax around the cursor", and
 * `AGARIC_PERF_TRACE=1` saves a Chrome trace per journey (open it in the
 * DevTools Performance panel or ui.perfetto.dev; tracing adds overhead, so
 * compare numbers only between runs with the same knobs). `perf-report.json`
 * and the traces land in `test-results/perf-*`.
 *
 * Caveats: this is Chromium against the JS mock. It measures frontend cost
 * only, says nothing about backend query time (use `AGARIC_OTEL=1` on the real
 * app, or the `interactive_slo` bench), and nothing about WebKitGTK or the
 * Android WebView. Headless Chromium rasterizes in software, so a long frame
 * with no script in it is mostly paint and is not evidence of a real problem.
 * The run fails only when a journey cannot complete; it has no budgets.
 *
 * `perf: caret moves in a block of 1,000 bold runs` is opt-in too: it times caret moves
 * with "Show Markdown syntax around the cursor" on and off, and typing one character as the
 * reference for what laying the block out again costs.
 *
 * `perf: a canvas of 1,000 cards` is opt-in too: it times opening a canvas page to its first
 * card, and the frames of a pan at 100 %, a zoom out to 10 % and back, and a pan with every card
 * drawn, as median [min–max] over `AGARIC_PERF_REPEATS` boots.
 *
 * `perf: boot JS executed share` is opt-in too: it loads the app cold and prints how
 * many JS files and bytes load by the first block and by first block + 2 s, and what share of
 * them V8 ran. So is `perf: boot main-thread profile`: script, style and layout time
 * per source over several cold boots.
 *
 * The other tests are NOT opt-in: rendered-row and IPC counts are
 * deterministic, unlike the timings, so they pin the big page's initial render
 * window, what opening each list view or a page costs,
 * that creating a page or picking a date lists no pages, and that a second page
 * picker lists none either, in every Playwright run.
 */

import { writeFileSync } from 'node:fs'

import type { Browser, CDPSession, Locator, Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  attachFile,
  expect,
  focusBlock,
  ipc,
  navigateToView,
  openPage,
  pickFilterRow,
  settleBackend,
  test,
  typeSlashCommand,
  waitForBoot,
} from './helpers'

const CPU = Number(process.env['AGARIC_PERF_CPU'] ?? 1)
const PAGES = Number(process.env['AGARIC_PERF_PAGES'] ?? 500)
const BIG_BLOCKS = Number(process.env['AGARIC_PERF_BLOCKS'] ?? 500)
const TRACE = process.env['AGARIC_PERF_TRACE'] === '1'
/** A 1×1 PNG, enough for the browser to decode as an image. */
const PNG_1X1 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const REVEAL = process.env['AGARIC_PERF_REVEAL'] === '1'
const TAGS = 50
const BIG_TITLE = 'Perf big page'

interface PerfProbe {
  loaf: Array<{ start: number; duration: number; scripts: number }>
  events: Array<{ id: number; duration: number }>
  mock: Array<{ start: number; dur: number }>
  /** Every IPC command name, in call order. */
  ipc: string[]
  /** How many of them wait for their answer. */
  pending: number
  commits: number
  peakBlocks: number
  peakNodes: number
  /** What `peakRows` counts; the #5366 tests set it. */
  rowSelector: string | null
  peakRows: number
}

declare global {
  interface Window {
    __perf__?: PerfProbe
  }
}

/** Runs before any app script. Installs observers and the mock IPC deferral. */
function installProbes(): void {
  const probe: PerfProbe = {
    loaf: [],
    events: [],
    mock: [],
    ipc: [],
    pending: 0,
    commits: 0,
    peakBlocks: 0,
    peakNodes: 0,
    rowSelector: null,
    peakRows: 0,
  }
  window.__perf__ = probe
  new PerformanceObserver((list) => {
    for (const e of list.getEntries() as Array<PerformanceEntry & { scripts?: unknown[] }>) {
      probe.loaf.push({ start: e.startTime, duration: e.duration, scripts: e.scripts?.length ?? 0 })
    }
  }).observe({ type: 'long-animation-frame', buffered: true })
  new PerformanceObserver((list) => {
    for (const e of list.getEntries() as Array<PerformanceEntry & { interactionId?: number }>) {
      if (e.interactionId) probe.events.push({ id: e.interactionId, duration: e.duration })
    }
  }).observe({ type: 'event', buffered: true, durationThreshold: 16 } as PerformanceObserverInit)

  const sample = (): void => {
    probe.peakBlocks = Math.max(
      probe.peakBlocks,
      document.querySelectorAll('[data-testid="block-static"]').length,
    )
    probe.peakNodes = Math.max(probe.peakNodes, document.getElementsByTagName('*').length)
    if (probe.rowSelector) {
      probe.peakRows = Math.max(probe.peakRows, document.querySelectorAll(probe.rowSelector).length)
    }
  }
  new MutationObserver(sample).observe(document, { childList: true, subtree: true })

  // Production React reports every commit to a devtools hook when one exists.
  Object.assign(window, {
    __REACT_DEVTOOLS_GLOBAL_HOOK__: {
      supportsFiber: true,
      isDisabled: false,
      renderers: new Map(),
      inject: () => 1,
      checkDCE: () => {},
      onScheduleFiberRoot: () => {},
      onCommitFiberRoot: () => {
        probe.commits += 1
      },
      onCommitFiberUnmount: () => {},
      onPostCommitFiberRoot: () => {},
    },
  })

  type Invoke = (cmd: string, args?: unknown, opts?: unknown) => Promise<unknown>
  const defer =
    (inner: Invoke): Invoke =>
    (cmd, args, opts) =>
      new Promise((resolve, reject) => {
        probe.ipc.push(cmd)
        probe.pending += 1
        setTimeout(() => {
          const t0 = performance.now()
          void (async () => inner(cmd, args, opts))()
            .finally(() => {
              probe.pending -= 1
            })
            .then(resolve, reject)
          probe.mock.push({ start: t0, dur: performance.now() - t0 })
        }, 0)
      })
  // The mock assigns `window.__TAURI_INTERNALS__.invoke` at boot; wrap it as it
  // lands. The getter stays `undefined` until then, so the mock still activates.
  let internals: Record<string, unknown> | undefined
  Object.defineProperty(window, '__TAURI_INTERNALS__', {
    configurable: true,
    get: () => internals,
    set(value: Record<string, unknown>) {
      internals = value
      let wrapped: Invoke | undefined
      Object.defineProperty(value, 'invoke', {
        configurable: true,
        get: () => wrapped,
        // The bridge assigns it again, with a function that calls the first:
        // wrapping that too would record every call twice.
        set: (fn: Invoke) => {
          wrapped = wrapped === undefined ? defer(fn) : fn
        },
      })
    },
  })
}

interface Row {
  journey: string
  wallMs: number
  inp: number | null
  appLongFrames: number
  appLongFrameMs: number
  worstFrame: number
  peakBlocks: number
  peakNodes: number
  commits: number
  ipc: number
  mockMs: number
  scriptMs: number
  styleLayoutMs: number
  heapMb: number
  cpu: string
}

/** Write a file into the test's output dir (kept after the run) and attach it. */
async function saveOutput(name: string, body: string | Buffer): Promise<void> {
  const path = test.info().outputPath(name.replaceAll(/[^\w.-]+/g, '-'))
  writeFileSync(path, body)
  await test.info().attach(name, { path, contentType: 'application/json' })
}

/** Main-thread self time per bundle chunk, from a CDP CPU profile. */
function cpuByChunk(profile: {
  nodes: Array<{ id: number; callFrame: { url: string; functionName: string } }>
  samples?: number[]
  timeDeltas?: number[]
}): string {
  const nodes = new Map(profile.nodes.map((n) => [n.id, n.callFrame]))
  const totals = new Map<string, number>()
  const deltas = profile.timeDeltas ?? []
  ;(profile.samples ?? []).forEach((id, i) => {
    const frame = nodes.get(id)
    if (!frame || frame.functionName === '(idle)' || frame.functionName === '(program)') return
    const file = frame.url ? (frame.url.split('/').pop() ?? '') : frame.functionName
    const chunk = file.replace(/-[\w-]{8}\.js$/, '') || '(native)'
    totals.set(chunk, (totals.get(chunk) ?? 0) + (deltas[i + 1] ?? 0) / 1000)
  })
  return [...totals]
    .toSorted((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([chunk, ms]) => `${chunk} ${Math.round(ms)}`)
    .join(', ')
}

function makeMeasure(page: Page, cdp: CDPSession, rows: Row[]) {
  const metrics = async () =>
    Object.fromEntries(
      (await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]),
    )
  const browser = page.context().browser()
  const snapshot = () =>
    page.evaluate(() => {
      const p = window.__perf__
      if (!p) return null
      const mark = {
        t: performance.now(),
        loaf: p.loaf.length,
        events: p.events.length,
        mock: p.mock.length,
        ipc: p.ipc.length,
        commits: p.commits,
      }
      p.peakBlocks = 0
      p.peakNodes = 0
      return mark
    })

  return async (journey: string, action: () => Promise<void>): Promise<void> => {
    const mark = (await snapshot().catch(() => null)) ?? {
      t: 0,
      loaf: 0,
      events: 0,
      mock: 0,
      ipc: 0,
      commits: 0,
    }
    const before = await metrics()
    if (TRACE && browser) await browser.startTracing(page, { screenshots: false })
    await cdp.send('Profiler.start')
    const t0 = Date.now()
    await test.step(journey, action)
    const wallMs = Date.now() - t0
    // Let trailing frames reach the observers.
    await page.evaluate(
      () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
    )
    const { profile } = await cdp.send('Profiler.stop')
    if (TRACE && browser) await saveOutput(`trace-${journey}.json`, await browser.stopTracing())
    const after = await metrics()
    const probe = await page.evaluate((m) => {
      const p = window.__perf__ as PerfProbe
      const mock = p.mock.slice(m.mock)
      const frames = p.loaf.slice(m.loaf).map((f) => {
        const inside = mock.filter((t) => t.start >= f.start && t.start < f.start + f.duration)
        return f.duration - inside.reduce((a, t) => a + t.dur, 0)
      })
      const perInteraction = new Map<number, number>()
      for (const e of p.events.slice(m.events)) {
        perInteraction.set(e.id, Math.max(perInteraction.get(e.id) ?? 0, e.duration))
      }
      return {
        appFrames: frames.filter((ms) => ms >= 50),
        inp: perInteraction.size > 0 ? Math.max(...perInteraction.values()) : null,
        mockMs: mock.reduce((a, t) => a + t.dur, 0),
        ipc: p.ipc.length - m.ipc,
        commits: p.commits - m.commits,
        peakBlocks: p.peakBlocks,
        peakNodes: p.peakNodes,
      }
    }, mark)
    const delta = (k: string) => ((after[k] ?? 0) - (before[k] ?? 0)) * 1000
    rows.push({
      journey,
      wallMs,
      inp: probe.inp,
      appLongFrames: probe.appFrames.length,
      appLongFrameMs: Math.round(probe.appFrames.reduce((a, b) => a + b, 0)),
      worstFrame: Math.round(Math.max(0, ...probe.appFrames)),
      peakBlocks: probe.peakBlocks,
      peakNodes: probe.peakNodes,
      commits: probe.commits,
      ipc: probe.ipc,
      mockMs: Math.round(probe.mockMs),
      scriptMs: Math.round(delta('ScriptDuration')),
      styleLayoutMs: Math.round(delta('RecalcStyleDuration') + delta('LayoutDuration')),
      heapMb: Math.round((after['JSHeapUsedSize'] ?? 0) / 1048576),
      cpu: cpuByChunk(profile),
    })
  }
}

/**
 * Seed the vault through the mock's IPC. Page `i`'s blocks link to page `i - 1`;
 * its first block is a TODO due within a month either side of today, and its
 * second carries one of `tags` tags.
 */
async function seedVault(page: Page): Promise<void> {
  const pageIds = await page.evaluate(
    async ({ pages, tags, spaceId }) => {
      const internals = (window as unknown as Record<string, unknown>)['__TAURI_INTERNALS__'] as {
        invoke: (cmd: string, args: unknown) => Promise<unknown>
      }
      const invoke = (cmd: string, args: Record<string, unknown>) => internals.invoke(cmd, args)
      const words = 'lorem ipsum dolor sit amet project meeting idea review draft notes'.split(' ')
      const sentence = (n: number) =>
        Array.from({ length: 8 + (n % 10) }, (_, k) => words[(n + k * 7) % words.length]).join(' ')
      const isoDate = (offset: number) => {
        const d = new Date()
        d.setDate(d.getDate() + offset)
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
      }
      const tagIds: string[] = []
      for (let t = 0; t < tags; t++) {
        const tag = (await invoke('create_block', {
          blockType: 'tag',
          content: `perf-tag-${String(t).padStart(2, '0')}`,
          parentId: null,
          index: null,
          scope: { kind: 'active', space_id: spaceId },
          blockId: null,
        })) as { id: string }
        tagIds.push(tag.id)
      }
      const ids: string[] = []
      for (let p = 0; p < pages; p++) {
        const title = `Perf page ${String(p).padStart(4, '0')}`
        const id = (await invoke('create_page_in_space', {
          parentId: null,
          content: title,
          spaceId,
        })) as string
        const link = ids.length > 0 ? ` [[${ids.at(-1)}]]` : ''
        ids.push(id)
        const { blocks } = (await invoke('create_blocks_batch', {
          specs: Array.from({ length: 20 }, (_, i) => ({
            blockType: 'content',
            content: `${sentence(p + i)}${i % 5 === 0 ? link : ''}`,
            parentId: id,
            position: null,
          })),
        })) as { blocks: Array<{ id: string }> }
        const [task, tagged] = blocks
        if (task) {
          await invoke('set_todo_state', { blockId: task.id, state: 'TODO' })
          await invoke('set_due_date', { blockId: task.id, date: isoDate((p % 61) - 30) })
        }
        const tagId = tagIds[p % tags]
        if (tagged && tagId) await invoke('add_tag', { blockId: tagged.id, tagId })
      }
      return ids
    },
    { pages: PAGES, tags: TAGS, spaceId: SEED_IDS.SPACE_PERSONAL },
  )
  await seedBigPage(page, pageIds)
}

/** Seed a `count`-block page; its blocks link round-robin to `linkTargets`. */
async function seedBigPage(
  page: Page,
  linkTargets: string[],
  count = BIG_BLOCKS,
  title = BIG_TITLE,
  /**
   * Every block a task, TODO and DONE in turn, with a priority (1, 2, 3 in
   * turn), a due date, a property, a list style (runs of seven numbered
   * blocks, then three bullets) and a text attachment, every third a
   * scheduled date too, and every tenth an image attachment. One block in
   * 25 is a `{{query …}}` of the mock's `work` tag and another an embed of a
   * block on another page.
   */
  tasks = false,
): Promise<void> {
  await page.evaluate(
    async ({
      bigBlocks,
      bigTitle,
      linkTargets: targets,
      tasks: allTasks,
      png,
      embedded,
      spaceId,
    }) => {
      const internals = (window as unknown as Record<string, unknown>)['__TAURI_INTERNALS__'] as {
        invoke: (cmd: string, args: unknown) => Promise<unknown>
      }
      const invoke = (cmd: string, args: Record<string, unknown>) => internals.invoke(cmd, args)
      const words = 'lorem ipsum dolor sit amet project meeting idea review draft notes'.split(' ')
      const sentence = (n: number) =>
        Array.from({ length: 8 + (n % 10) }, (_, k) => words[(n + k * 7) % words.length]).join(' ')
      const big = await invoke('create_page_in_space', {
        parentId: null,
        content: bigTitle,
        spaceId,
      })
      const created = (await invoke('create_blocks_batch', {
        specs: Array.from({ length: bigBlocks }, (_, i) => {
          const target = targets[i % Math.max(1, targets.length)]
          const link = target ? ` [[${target}]]` : ''
          return {
            blockType: 'content',
            content: `${i % 9 === 0 ? 'TODO ' : ''}${sentence(i)} **bold** \`code\`${link}`,
            parentId: big,
            position: null,
          }
        }),
      })) as { blocks: Array<{ id: string }> }
      if (!allTasks) return
      for (const [i, { id }] of created.blocks.entries()) {
        if (i % 25 === 12) await invoke('edit_block', { blockId: id, toText: '{{query tag:work}}' })
        if (i % 25 === 24) {
          await invoke('edit_block', { blockId: id, toText: `{{embed ((${embedded}))}}` })
        }
      }
      for (const [state, parity] of [
        ['TODO', 0],
        ['DONE', 1],
      ] as const) {
        const ids = created.blocks.filter((_, i) => i % 2 === parity).map((b) => b.id)
        await invoke('set_todo_state_batch', { blockIds: ids, state })
      }
      for (const level of ['1', '2', '3']) {
        const ids = created.blocks.filter((_, i) => i % 3 === Number(level) - 1).map((b) => b.id)
        await invoke('set_property_batch', { blockIds: ids, key: 'priority', value: level })
      }
      const all = created.blocks.map((b) => b.id)
      await invoke('set_property_batch', { blockIds: all, key: 'due_date', value: '2026-10-20' })
      await invoke('set_property_batch', {
        blockIds: all.filter((_, i) => i % 3 === 0),
        key: 'scheduled_date',
        value: '2026-11-01',
      })
      // The batch takes only the task fields: the user's properties one by one.
      const text = (value: string) => ({
        value_text: value,
        value_num: null,
        value_date: null,
        value_ref: null,
        value_bool: null,
      })
      for (const [i, blockId] of all.entries()) {
        await invoke('set_property', { blockId, key: 'assignee', value: text('Ana') })
        await invoke('set_property', {
          blockId,
          key: 'listStyle',
          value: text(i % 10 < 7 ? 'ordered' : 'bullet'),
        })
        await invoke('add_attachment_with_bytes', {
          blockId,
          filename: `notes-${i}.txt`,
          mimeType: 'text/plain',
          bytes: btoa('hi'),
        })
        if (i % 10 === 0) {
          await invoke('add_attachment_with_bytes', {
            blockId,
            filename: `photo-${i}.png`,
            mimeType: 'image/png',
            bytes: png,
          })
        }
      }
    },
    {
      bigBlocks: count,
      bigTitle: title,
      linkTargets,
      tasks,
      png: PNG_1X1,
      // The mock's first block of Getting Started (`src/lib/tauri-mock/seed.ts`).
      embedded: SEED_IDS.BLOCK_GS_1,
      spaceId: SEED_IDS.SPACE_PERSONAL,
    },
  )
}

async function openViaPalette(page: Page, title: string): Promise<void> {
  await page.keyboard.press('Escape')
  await page.keyboard.press('Control+k')
  const input = page.getByRole('dialog').locator('[cmdk-input]')
  await input.fill(title)
  await page.locator('[cmdk-item]').filter({ hasText: title }).first().waitFor()
  await page.keyboard.press('Enter')
  await page.locator('[aria-label="Page title"]').waitFor()
}

test('perf: core journeys on a seeded vault @editor @pages @journal @search', async ({ page }) => {
  test.skip(!process.env['AGARIC_PERF'], 'opt-in: AGARIC_PERF=1')
  test.setTimeout(15 * 60_000)

  const sidebar = (label: string) =>
    page.locator('[data-slot="sidebar"]').getByRole('button', { name: label, exact: true })
  const blocks = page.locator('[data-testid="block-static"]')
  const rows: Row[] = []
  await page.addInitScript(installProbes)
  // The reveal is on by default in the app; the journeys run with it off unless asked.
  await page.addInitScript(
    (on) => localStorage.setItem('agaric-reveal-markdown-syntax', String(on)),
    REVEAL,
  )
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Performance.enable')
  await cdp.send('Profiler.enable')
  if (CPU > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU })
  const measure = makeMeasure(page, cdp, rows)

  await measure('boot', async () => {
    await page.goto('/')
    await blocks.first().waitFor()
  })
  await seedVault(page)
  await measure('pages view', async () => {
    await sidebar('Pages').click()
    await page.getByText('Perf page 0000', { exact: true }).waitFor()
  })
  await measure('open big page', async () => {
    await openViaPalette(page, BIG_TITLE)
    await blocks.nth(10).waitFor()
  })
  await measure('click block → editor', async () => {
    await blocks.nth(3).click()
    await page.locator('[data-testid="block-editor"] [contenteditable="true"]').waitFor()
  })
  await measure('type 40 chars', async () => {
    await page.keyboard.press('End')
    await page.keyboard.type(' the quick brown fox jumps over the lazy', { delay: 80 })
  })
  await measure('Enter → new block ×5', async () => {
    for (let i = 0; i < 5; i++) {
      await page.keyboard.press('Enter')
      await page.keyboard.type(`new ${i}`, { delay: 30 })
    }
  })
  await measure('scroll big page', async () => {
    await page.keyboard.press('Escape')
    await blocks.nth(10).hover()
    for (let i = 0; i < 20; i++) {
      await page.mouse.wheel(0, 1200)
      await page.waitForTimeout(50)
    }
  })
  await measure('search', async () => {
    await sidebar('Search').click()
    const input = page.getByPlaceholder('Search blocks...')
    await input.pressSequentially('lorem', { delay: 60 })
    await input.press('Enter')
    await page.locator('[data-testid^="search-result-row-"]').first().waitFor()
  })
  await measure('journal', async () => {
    await sidebar('Journal').click()
    await blocks.first().waitFor()
  })
  await measure('agenda view', async () => {
    await page.getByRole('tab', { name: 'Agenda view' }).click()
    await page.getByTestId('agenda-results-item').first().waitFor()
  })
  await measure('tags view', async () => {
    await sidebar('Tags').click()
    await page.locator('[data-testid^="tag-item-"]').first().waitFor()
  })
  await measure('open linked page', async () => {
    await openViaPalette(page, 'Perf page 0001')
    await blocks.first().waitFor()
  })
  await measure('re-open big page', async () => {
    await openViaPalette(page, BIG_TITLE)
    await blocks.nth(10).waitFor()
  })

  await saveOutput(
    'perf-report.json',
    JSON.stringify({ cpuThrottle: CPU, pages: PAGES, bigBlocks: BIG_BLOCKS, rows }, null, 2),
  )
  console.log(
    `\nperf (CPU ×${CPU}, ${PAGES} pages, ${BIG_BLOCKS}-block page, Markdown reveal ${REVEAL ? 'on' : 'off'})`,
  )
  console.table(rows)
})

/**
 * A caret move in one block of 1,000 bold runs with "Show Markdown
 * syntax around the cursor" on and off, timed inside the page. A move into
 * another run draws markers there, so the browser lays the block's lines out
 * again, as typing a character does; a move inside a run changes nothing drawn.
 * Each value is one round's median of 50; the table gives the median round
 * and the spread across rounds, the noise band.
 */
test('perf: caret moves in a block of 1,000 bold runs (#5689) @editor @pages @journal @search', async ({
  page,
}) => {
  test.skip(!process.env['AGARIC_PERF'], 'opt-in: AGARIC_PERF=1')
  test.setTimeout(5 * 60_000)
  const rounds = Number(process.env['AGARIC_PERF_ROUNDS'] ?? 7)
  await waitForBoot(page)
  await openPage(page, 'Getting Started')
  const editor = await focusBlock(page, 2)
  const cdp = await page.context().newCDPSession(page)
  if (CPU > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU })

  const samples = new Map<string, number[]>()
  for (let round = 0; round < rounds; round++) {
    for (const reveal of [true, false]) {
      const medians = await editor.evaluate((el, on) => {
        localStorage.setItem('agaric-reveal-markdown-syntax', String(on))
        const ed = (
          el as HTMLElement & {
            editor: {
              commands: {
                setContent: (doc: unknown) => boolean
                setTextSelection: (pos: number) => boolean
                insertContent: (text: string) => boolean
              }
            }
          }
        ).editor
        const content: unknown[] = []
        let pos = 1
        let insideRun = 0
        for (let i = 0; i < 2000; i++) {
          const text = `word${i} `
          if (i === 1001) insideRun = pos + 2
          content.push({ type: 'text', text, marks: i % 2 ? [{ type: 'bold' }] : [] })
          pos += text.length
        }
        ed.commands.setContent({ type: 'doc', content: [{ type: 'paragraph', content }] })
        const time = (act: () => void): number => {
          const t0 = performance.now()
          act()
          return performance.now() - t0
        }
        const median = (xs: number[]): number => xs.toSorted((a, b) => a - b)[xs.length >> 1] ?? NaN
        const intoAnotherRun = Array.from({ length: 50 }, (_, i) =>
          time(() => ed.commands.setTextSelection(10 + i * 200)),
        )
        ed.commands.setTextSelection(insideRun)
        const insideOneRun = Array.from({ length: 50 }, (_, i) =>
          time(() => ed.commands.setTextSelection(insideRun + (i % 2))),
        )
        const typeOneCharacter = Array.from({ length: 50 }, () =>
          time(() => ed.commands.insertContent('x')),
        )
        return {
          'caret into another run': median(intoAnotherRun),
          'caret inside one run': median(insideOneRun),
          'type one character': median(typeOneCharacter),
        }
      }, reveal)
      for (const [metric, ms] of Object.entries(medians)) {
        const key = `${metric}, reveal ${reveal ? 'on' : 'off'}`
        samples.set(key, [...(samples.get(key) ?? []), ms])
      }
    }
  }

  const ms = (x: number | undefined): number => Math.round((x ?? NaN) * 100) / 100
  const table = [...samples].map(([metric, values]) => {
    const sorted = values.toSorted((a, b) => a - b)
    return {
      metric,
      medianMs: ms(sorted[sorted.length >> 1]),
      minMs: ms(sorted[0]),
      maxMs: ms(sorted.at(-1)),
    }
  })
  console.log(`\ncaret moves in a block of 1,000 bold runs (CPU ×${CPU}, ${rounds} rounds)`)
  console.table(table)
})

/** Milliseconds from the last click or key press in `act` until `selector` is in the DOM. */
async function timeToReady(
  page: Page,
  selector: string,
  act: () => Promise<void>,
  painted = false,
): Promise<number> {
  await page.evaluate(
    ({ sel, frame }) => {
      let t0 = 0
      const mark = (): void => {
        t0 = performance.now()
      }
      addEventListener('click', mark, true)
      addEventListener('keydown', mark, true)
      Object.assign(window, {
        __ready__: new Promise<number>((resolve) => {
          new MutationObserver((_, observer) => {
            if (t0 === 0 || !document.querySelector(sel)) return
            observer.disconnect()
            removeEventListener('click', mark, true)
            removeEventListener('keydown', mark, true)
            const done = (): void => resolve(performance.now() - t0)
            if (frame) requestAnimationFrame(() => setTimeout(done))
            else done()
          }).observe(document, { childList: true, subtree: true })
        }),
      })
    },
    { sel: selector, frame: painted },
  )
  await act()
  return Math.round(
    await page.evaluate(() => (window as unknown as { __ready__: Promise<number> }).__ready__),
  )
}

/**
 * The first visit to a view against later ones. A view whose first
 * render suspends shows `ViewFallback`, and React holds the view back until
 * 300 ms after it; the idle preload lets the first visit render without
 * suspending. Times are in-page: Playwright's `waitFor` polls on a backoff
 * that rounds a 300 ms wait up to about 800 ms of wall time.
 */
test('perf: first and second visit to each view @editor @pages @journal @search', async ({
  page,
}) => {
  test.skip(!process.env['AGARIC_PERF'], 'opt-in: AGARIC_PERF=1')
  const blocks = page.locator('[data-testid="block-static"]')
  const visits: Array<[view: string, ready: string, open: () => Promise<void>]> = [
    ['Pages', '[id^="page-row-"]', () => navigateToView(page, 'Pages')],
    ['Search', 'input[placeholder="Search blocks..."]', () => navigateToView(page, 'Search')],
    ['Tags', '[data-testid^="tag-item-"]', () => navigateToView(page, 'Tags')],
    ['Settings', '[data-testid="settings-tab-rail"]', () => navigateToView(page, 'Settings')],
    ['Graph', '[data-testid="graph-view"]', () => navigateToView(page, 'Graph')],
    ['page', '[aria-label="Page title"]', () => openViaPalette(page, 'Getting Started')],
  ]
  await page.goto('/')
  await blocks.first().waitFor()
  // The preload runs at idle after boot, before a user's first click.
  await page.waitForLoadState('networkidle')
  const rows: Array<{ visit: string; view: string; ms: number }> = []
  for (const visit of ['first', 'second']) {
    for (const [view, ready, open] of visits) {
      await navigateToView(page, 'Journal')
      await blocks.first().waitFor()
      rows.push({ visit, view, ms: await timeToReady(page, ready, open) })
    }
  }
  console.table(rows)
})

interface CoverageRange {
  startOffset: number
  endOffset: number
  count: number
}

/**
 * UTF-8 bytes of `source` that V8 reports as executed. The ranges nest (a
 * function's range holds its block ranges), so they are painted outermost
 * first and the innermost range wins: an unexecuted `else` inside an executed
 * function stays unexecuted. Offsets are UTF-16 code units; each is weighted
 * by its UTF-8 size so the result is in bytes like `total`.
 */
function coveredBytes(
  source: string,
  functions: Array<{ ranges: CoverageRange[] }>,
): { executed: number; total: number } {
  // `toSorted` is stable, so equal spans keep V8's order (a later range is the more specific).
  const ranges = functions
    .flatMap((f) => f.ranges)
    .toSorted((a, b) => a.startOffset - b.startOffset || b.endOffset - a.endOffset)
  const executed = new Uint8Array(source.length)
  for (const r of ranges) executed.fill(r.count > 0 ? 1 : 0, r.startOffset, r.endOffset)
  let covered = 0
  let total = 0
  for (let i = 0; i < source.length; i++) {
    const code = source.charCodeAt(i)
    // A surrogate pair is 4 bytes in all, 2 per half.
    const bytes = code < 0x80 ? 1 : code < 0x800 ? 2 : code >= 0xd800 && code < 0xe000 ? 2 : 3
    total += bytes
    if (executed[i]) covered += bytes
  }
  return { executed: covered, total }
}

test('coveredBytes: the innermost range wins and bytes are UTF-8 @editor @pages @journal @search', () => {
  test.skip(!process.env['AGARIC_PERF'], 'opt-in: checks the coverage harness, AGARIC_PERF=1')
  //            0         1         2
  //            0123456789012345678901234
  const source = 'f();if(a){b()}else{é()}//'
  const executed = coveredBytes(source, [
    // Outer range ran; the nested `else` block did not; a later nested range re-ran inside it.
    {
      ranges: [
        { startOffset: 0, endOffset: 25, count: 1 },
        { startOffset: 14, endOffset: 23, count: 0 },
        { startOffset: 19, endOffset: 21, count: 2 },
      ],
    },
  ])
  // 25 chars, `é` is 2 bytes. Unexecuted: offsets 14-18 and 21-22 (7 chars, 7 bytes).
  expect(executed).toEqual({ executed: 26 - 7, total: 26 })
})

/**
 * How much of the JS the page loads at boot actually runs. The window
 * is the issue's: from navigation until the first block renders plus 2 s.
 * Scripts are the module files the page fetched (entry, static imports,
 * dynamic imports); `coverage` is V8 precise coverage over the whole window
 * (`resetOnNavigation: false`), and a script's executed share is the bytes in
 * ranges with a count above 0 (see `coveredBytes`). "Raw" is the decoded file
 * size, so it does not depend on compression.
 *
 * Two windows are reported because main idle-preloads every view chunk
 * after mount: `to first block` is what boot needs, `first block + 2 s` adds
 * what that preload fetches. Executed bytes for both are read at +2 s, so a
 * file loaded before the first block counts what it ran by then. Scripts a
 * `modulepreload` fetched but V8 never compiled have no coverage entry and
 * count as fully unexecuted.
 */
test('perf: boot JS executed share (#5441) @editor @pages @journal @search', async ({ page }) => {
  test.skip(!process.env['AGARIC_PERF'], 'opt-in: AGARIC_PERF=1')
  const WINDOW_MS = 2000
  await page.addInitScript((): void => {
    performance.setResourceTimingBufferSize(2000)
    const w = window as unknown as { __firstBlock__?: number }
    new MutationObserver((_, observer) => {
      if (!document.querySelector('[data-testid="block-static"]')) return
      w.__firstBlock__ = performance.now()
      observer.disconnect()
    }).observe(document, { childList: true, subtree: true })
  })
  await page.coverage.startJSCoverage({ resetOnNavigation: false })
  await page.goto('/')
  await page.locator('[data-testid="block-static"]').first().waitFor()
  const loaded = await page.evaluate(async (windowMs) => {
    const w = window as unknown as { __firstBlock__?: number }
    const first = w.__firstBlock__ ?? performance.now()
    await new Promise((resolve) =>
      setTimeout(resolve, Math.max(0, first + windowMs - performance.now())),
    )
    return {
      first,
      files: performance
        .getEntriesByType('resource')
        .filter((e) => /\.m?js$/.test(new URL(e.name).pathname))
        .map((e) => {
          const r = e as PerformanceResourceTiming
          return { url: r.name, end: r.responseEnd, raw: r.decodedBodySize }
        }),
    }
  }, WINDOW_MS)
  const coverage = await page.coverage.stopJSCoverage()

  const byUrl = new Map(coverage.map((c) => [c.url, c]))
  const files = loaded.files.map((f) => {
    const entry = byUrl.get(f.url)
    const sized = entry?.source ? coveredBytes(entry.source, entry.functions) : null
    return {
      file: new URL(f.url).pathname.split('/').pop() ?? f.url,
      loadedMs: Math.round(f.end),
      rawBytes: sized?.total ?? f.raw,
      executedBytes: sized?.executed ?? 0,
    }
  })
  const measure = (label: string, keep: (loadedMs: number) => boolean) => {
    const inWindow = files.filter((f) => keep(f.loadedMs))
    const raw = inWindow.reduce((a, f) => a + f.rawBytes, 0)
    const executed = inWindow.reduce((a, f) => a + f.executedBytes, 0)
    return {
      window: label,
      files: inWindow.length,
      rawKB: Math.round(raw / 1024),
      executedKB: Math.round(executed / 1024),
      executedPct: Math.round((executed / raw) * 1000) / 10,
    }
  }
  const rows = [
    measure('to first block', (ms) => ms <= loaded.first),
    measure('first block + 2 s', (ms) => ms <= loaded.first + WINDOW_MS),
  ]
  const late = files.filter((f) => f.loadedMs > loaded.first)
  console.log(`\nboot JS (first block at ${Math.round(loaded.first)} ms)`)
  console.table(rows)
  console.log(
    `loaded after the first block: ${late.map((f) => `${f.file}@${f.loadedMs}`).join(' ')}`,
  )
  await saveOutput(
    'boot-js-coverage.json',
    JSON.stringify({ firstBlockMs: loaded.first, rows, files }, null, 2),
  )

  // A harness that reports zero files, or a share outside (0, 100), measured nothing.
  expect(rows[0]?.files ?? 0).toBeGreaterThan(0)
  for (const row of rows) {
    expect(row.executedPct).toBeGreaterThan(0)
    expect(row.executedPct).toBeLessThan(100)
  }
})

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

/** Each generated line's mapping segments as `[column, source index]` (source map v3). */
function decodeMappings(mappings: string): Array<Array<[number, number]>> {
  let source = 0
  return mappings.split(';').map((line) => {
    let column = 0
    return line
      .split(',')
      .filter(Boolean)
      .map((segment): [number, number] => {
        const fields: number[] = []
        let value = 0
        let shift = 0
        for (const ch of segment) {
          const digit = BASE64.indexOf(ch)
          value += (digit & 31) << shift
          shift += 5
          if (digit & 32) continue
          fields.push(value & 1 ? -(value >>> 1) : value >>> 1)
          value = 0
          shift = 0
        }
        column += fields[0] ?? 0
        source += fields[1] ?? 0
        return [column, source]
      })
  })
}

/**
 * Names the source a script position maps to: the npm package, or the path under `src/`.
 * Without a `.map` next to the script it falls back to the chunk's file name.
 */
async function loadSourceNamer(
  page: Page,
  urls: Iterable<string>,
): Promise<(url: string, line: number, column: number) => string> {
  const maps = new Map<string, { sources: string[]; lines: Array<Array<[number, number]>> }>()
  for (const url of new Set(urls)) {
    if (!url.endsWith('.js')) continue
    const res = await page.request.get(`${url}.map`)
    if (!res.ok() || !res.headers()['content-type']?.includes('json')) continue
    const map = (await res.json()) as { sources: string[]; mappings: string }
    maps.set(url, { sources: map.sources, lines: decodeMappings(map.mappings) })
  }
  return (url, line, column) => {
    const chunk = url.split('/').pop() || '(native)'
    const segments = maps.get(url)?.lines[line] ?? []
    let at = -1
    for (let lo = 0, hi = segments.length - 1; lo <= hi;) {
      const mid = (lo + hi) >> 1
      if ((segments[mid]?.[0] ?? 0) <= column) {
        at = mid
        lo = mid + 1
      } else hi = mid - 1
    }
    const source = maps.get(url)?.sources[segments[at]?.[1] ?? -1]
    if (!source) return chunk
    const pkg = /node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(source)?.[1]
    return pkg ?? source.replace(/^.*?\/src\//, 'src/')
  }
}

interface CpuProfile {
  startTime: number
  nodes: Array<{
    id: number
    children?: number[]
    callFrame: { url: string; functionName: string; lineNumber: number; columnNumber: number }
  }>
  samples?: number[]
  timeDeltas?: number[]
}

interface TraceEvent {
  name: string
  ts: number
  dur?: number
  pid: number
  tid: number
  args?: {
    name?: string
    beginData?: { stackTrace?: Array<{ url: string; lineNumber: number; columnNumber: number }> }
  }
}

/** Median and range over the boots, one row per metric seen in any boot. */
interface MetricSummary {
  metric: string
  median: number
  min: number
  max: number
}

function summarize(boots: Array<Map<string, number>>): MetricSummary[] {
  const keys = [...new Set(boots.flatMap((b) => [...b.keys()]))]
  return keys.map((metric) => {
    const values = boots.map((b) => b.get(metric) ?? 0).toSorted((a, b) => a - b)
    const round = (ms: number) => Math.round(ms * 10) / 10
    return {
      metric,
      median: round(values[Math.floor(values.length / 2)] ?? 0),
      min: round(values[0] ?? 0),
      max: round(values.at(-1) ?? 0),
    }
  })
}

interface BootCapture {
  profile: CpuProfile
  traceEvents: TraceEvent[]
  /** Navigation start, in the profile's and the trace's microsecond clock. */
  navUs: number
  fcp: number
  firstBlock: number
  sourceOf: (url: string, line: number, column: number) => string
}

/** One cold boot in a fresh context, profiled and traced from navigation to the first block. */
async function captureBoot(browser: Browser): Promise<BootCapture> {
  const { baseURL = '', storageState = { cookies: [], origins: [] } } = test.info().project.use
  const context = await browser.newContext({ baseURL, storageState })
  const page = await context.newPage()
  await page.addInitScript((): void => {
    new MutationObserver((_, observer) => {
      if (!document.querySelector('[data-testid="block-static"]')) return
      Object.assign(window, { __firstBlock__: performance.now() })
      observer.disconnect()
    }).observe(document, { childList: true, subtree: true })
  })
  // Same origin first, so the boot navigation keeps the renderer the profiler is attached to.
  await page.goto('/favicon.svg')
  const cdp = await context.newCDPSession(page)
  await cdp.send('Performance.enable')
  await cdp.send('Profiler.enable')
  await cdp.send('Profiler.setSamplingInterval', { interval: 100 })
  if (CPU > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU })
  await browser.startTracing(page, {
    categories: ['devtools.timeline', 'disabled-by-default-devtools.timeline.stack'],
  })
  await cdp.send('Profiler.start')
  await page.goto('/')
  await page.locator('[data-testid="block-static"]').first().waitFor()
  await page.evaluate(
    () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
  )
  const { profile } = (await cdp.send('Profiler.stop')) as unknown as { profile: CpuProfile }
  const { traceEvents } = JSON.parse((await browser.stopTracing()).toString()) as {
    traceEvents: TraceEvent[]
  }
  const { metrics } = await cdp.send('Performance.getMetrics')
  const { fcp, firstBlock } = await page.evaluate(() => ({
    fcp: performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? 0,
    firstBlock: (window as unknown as { __firstBlock__: number }).__firstBlock__,
  }))
  const sourceOf = await loadSourceNamer(page, [
    ...profile.nodes.map((n) => n.callFrame.url),
    ...traceEvents.flatMap((e) => e.args?.beginData?.stackTrace?.map((f) => f.url) ?? []),
  ])
  await context.close()
  const navUs = (metrics.find((m) => m.name === 'NavigationStart')?.value ?? 0) * 1e6
  return { profile, traceEvents, navUs, fcp, firstBlock, sourceOf }
}

/** Script time up to the first block: in all, per source, and `cn()`'s first call. */
function cpuMetrics(boot: BootCapture, add: (metric: string, ms: number) => void): void {
  const { profile, navUs, firstBlock, sourceOf } = boot
  const source = new Map<number, string>()
  const parent = new Map<number, number>()
  for (const n of profile.nodes) {
    const { url, functionName, lineNumber, columnNumber } = n.callFrame
    source.set(n.id, url ? sourceOf(url, lineNumber, columnNumber) : functionName)
    for (const child of n.children ?? []) parent.set(child, n.id)
  }
  const under = (id: number | undefined, src: string): boolean =>
    id !== undefined && (source.get(id) === src || under(parent.get(id), src))
  // A sample's time is its delta from the previous one.
  const deltas = profile.timeDeltas ?? []
  let at = profile.startTime
  let firstTwCall: 'pending' | 'running' | 'done' = 'pending'
  ;(profile.samples ?? []).forEach((id, i) => {
    at += deltas[i] ?? 0
    const ms = (deltas[i + 1] ?? 0) / 1000
    const sinceNav = (at - navUs) / 1000
    const name = source.get(id) ?? ''
    if (sinceNav > firstBlock || name === '(idle)' || name === '(program)') return
    add('script', ms)
    add(`self ${name}`, ms)
    // The first `cn()` that reaches tailwind-merge, for as long as `cn()` stays on the stack.
    const inCn = under(id, 'src/lib/utils.ts')
    if (firstTwCall === 'pending' && inCn && under(id, 'tailwind-merge')) {
      add('tailwind-merge first call at', sinceNav)
      firstTwCall = 'running'
    } else if (firstTwCall === 'running' && !inCn && name !== '(garbage collector)') {
      firstTwCall = 'done'
    }
    if (firstTwCall === 'running') add('tailwind-merge first call (config build)', ms)
  })
}

/** Style and layout on the page's main thread up to the first block; a stack means a script read forced it. */
function layoutMetrics(boot: BootCapture, add: (metric: string, ms: number) => void): void {
  const { traceEvents, navUs, firstBlock, sourceOf } = boot
  const mainThreads = new Set(
    traceEvents
      .filter((e) => e.name === 'thread_name' && e.args?.name === 'CrRendererMain')
      .map((e) => `${e.pid}:${e.tid}`),
  )
  for (const e of traceEvents) {
    if (e.name !== 'Layout' && e.name !== 'UpdateLayoutTree') continue
    if (!mainThreads.has(`${e.pid}:${e.tid}`) || e.ts > navUs + firstBlock * 1000) continue
    const ms = (e.dur ?? 0) / 1000
    add('style+layout', ms)
    const reader = e.args?.beginData?.stackTrace?.[0]
    if (!reader) continue
    add('style+layout forced', ms)
    // Trace stack positions are 1-based; profile and source map positions are 0-based.
    add(`forced ${sourceOf(reader.url, reader.lineNumber - 1, reader.columnNumber - 1)}`, ms)
  }
}

/**
 * Where boot spends the main thread, from navigation to the first rendered block. Boots
 * `AGARIC_PERF_BOOTS` (default 7) times, each in a fresh context, and prints each metric's median
 * and range in ms: first contentful paint (the BootGate spinner) and first block; script and
 * style+layout time; the style+layout a script forced by reading layout (`forced <source>`, the
 * reading frame's source); script self time per source (`self <source>`); and when and how long
 * tailwind-merge's first call runs, which builds its config. Per-source rows name the source only
 * on a build with source maps, served by `preview:e2e`:
 *
 *   VITE_E2E=1 npx vite build --sourcemap && npm run preview:e2e
 */
test('perf: boot main-thread profile (#5440) @editor @pages @journal @search', async ({
  browser,
}) => {
  test.skip(!process.env['AGARIC_PERF'], 'opt-in: AGARIC_PERF=1')
  test.setTimeout(10 * 60_000)
  const boots: Array<Map<string, number>> = []
  for (let i = 0; i < Number(process.env['AGARIC_PERF_BOOTS'] ?? 7); i++) {
    const boot = await captureBoot(browser)
    const row = new Map<string, number>([
      ['first contentful paint', boot.fcp],
      ['first block', boot.firstBlock],
    ])
    const add = (metric: string, ms: number) => row.set(metric, (row.get(metric) ?? 0) + ms)
    cpuMetrics(boot, add)
    layoutMetrics(boot, add)
    boots.push(row)
  }

  const rows = summarize(boots)
  const fixed = rows.filter((r) => !r.metric.startsWith('self '))
  const selfRows = rows
    .filter((r) => r.metric.startsWith('self '))
    .toSorted((a, b) => b.median - a.median)
    .slice(0, 15)
  await saveOutput('boot-profile.json', JSON.stringify({ cpuThrottle: CPU, rows }, null, 2))
  console.log(`\nboot profile (CPU ×${CPU}, ${boots.length} boots, ms: median [min, max])`)
  console.table([...fixed, ...selfRows])
  // A run that saw no paint, script or style work measured nothing.
  expect(rows.find((r) => r.metric === 'first contentful paint')?.median ?? 0).toBeGreaterThan(0)
  expect(rows.find((r) => r.metric === 'script')?.median ?? 0).toBeGreaterThan(0)
  expect(rows.find((r) => r.metric === 'style+layout')?.median ?? 0).toBeGreaterThan(0)
})

/**
 * The initial render window. Before it, opening the big page rendered
 * every one of its blocks in full once (`peakBlocks` 500, a 1.2 s frame) and
 * then swapped all but the visible ~22 for placeholders. Now the first commit
 * renders `INITIAL_WINDOW_ROWS` (30) rows and the observer hydrates only what
 * the 720 px viewport plus the 200 px margin reaches — about as many again at
 * the placeholder estimate — a frame-budgeted few at a time. Twice the
 * window is the bound; a regression to render-everything reads 500.
 */
const PEAK_RENDERED_BLOCKS_BOUND = 60

test('opening a 500-block page renders only the initial window in full (#5329) @editor @pages @journal @search', async ({
  page,
}) => {
  const blocks = page.locator('[data-testid="block-static"]')
  await page.addInitScript(installProbes)
  await page.goto('/')
  await blocks.first().waitFor()
  await seedBigPage(page, [])
  await page.evaluate(() => {
    const probe = window.__perf__
    if (probe) probe.peakBlocks = 0
  })

  await openViaPalette(page, BIG_TITLE)
  await blocks.nth(10).waitFor()
  // Let hydration settle: the peak is read once no frame has changed the
  // rendered-block count for a while.
  await expect
    .poll(async () => {
      const before = await blocks.count()
      await page.evaluate(
        () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
      )
      return (await blocks.count()) === before
    })
    .toBe(true)

  const peak = await page.evaluate(() => window.__perf__?.peakBlocks ?? -1)
  // The lower bound proves the probe saw the page at all.
  expect(peak).toBeGreaterThanOrEqual(10)
  expect(peak).toBeLessThanOrEqual(PEAK_RENDERED_BLOCKS_BOUND)
})

/**
 * Opening each list view on its `count` of rows. The rendered rows stay
 * under the bound: a view that renders every row reads about that many. The
 * view's IPC from the click until it settles is pinned to the measured count,
 * so a call per row, even per rendered row, fails it. A deliberate change to a
 * view's open path re-measures and updates its `ipcOnOpen`.
 */
const SEEDED_ROWS = 500
/** Where seeding `SEEDED_ROWS` takes seconds; still over three times the bound. */
const SEEDED_FEWER = 200
/**
 * Outlasts every timer on an open path: the search debounce (300 ms), the prefetch dwell (120 ms).
 * Counted by the page's own timers, so a busy machine holds it up as it holds up those.
 */
const QUIET_MS = 500
const LOOK_MS = 50

interface ListView {
  name: string
  count: number
  /** One rendered data row. */
  rows: string
  ipcOnOpen: number
  seed: (page: Page) => Promise<unknown>
  open: (page: Page) => Promise<void>
  /** `@mock-only` when `seed` drives a mock hook. */
  tag?: string
}

const indices = Array.from({ length: SEEDED_FEWER }, (_, i) => String(i).padStart(4, '0'))

/** Send one `cmd` call per `calls` entry through the mock's IPC, in order. */
async function invokeEach(
  page: Page,
  cmd: string,
  calls: Array<Record<string, unknown>>,
): Promise<void> {
  await page.evaluate(
    async ({ cmd: name, calls: argsList }) => {
      const internals = (window as unknown as Record<string, unknown>)['__TAURI_INTERNALS__'] as {
        invoke: (cmd: string, args: unknown) => Promise<unknown>
      }
      for (const args of argsList) await internals.invoke(name, args)
    },
    { cmd, calls },
  )
}

const LIST_VIEWS: ListView[] = [
  {
    name: 'Agenda',
    count: SEEDED_ROWS,
    rows: '[data-testid="agenda-results-item"]',
    // list_projected_agenda, filtered_blocks_query for each 200 of the open tasks,
    // get_batch_properties; beside the second, list_template_page_ids_in_space
    // and query_by_property for the journal template, whose tasks the list
    // leaves out. Page titles come from the resolve store's boot preload
    ipcOnOpen: 7,
    // Seeded through the mock's `__addMockAgendaItems`, which the bridge lacks.
    tag: '@mock-only',
    seed: (page) =>
      page.evaluate((n) => {
        ;(
          window as unknown as { __addMockAgendaItems: (count: number) => string[] }
        ).__addMockAgendaItems(n)
      }, SEEDED_ROWS),
    open: (page) => page.getByRole('tab', { name: 'Agenda view' }).click(),
  },
  {
    name: 'Pages',
    count: SEEDED_FEWER,
    rows: '[id^="page-row-"]',
    // set_title, list_pages_with_metadata, and query_by_property for the
    // space's saved views; its page icons are read by then, for the journal's
    // own page names. Visible rows prefetch their subtree only on touch,
    // and this viewport is a mouse one.
    ipcOnOpen: 3,
    seed: (page) =>
      invokeEach(
        page,
        'create_page_in_space',
        indices.map((i) => ({
          parentId: null,
          content: `Perf page ${i}`,
          spaceId: SEED_IDS.SPACE_PERSONAL,
        })),
      ),
    open: (page) => navigateToView(page, 'Pages'),
  },
  {
    name: 'Tags',
    count: SEEDED_FEWER,
    rows: '[data-testid^="tag-item-"]',
    // set_title, list_all_tags_in_space
    ipcOnOpen: 2,
    seed: (page) =>
      invokeEach(
        page,
        'create_block',
        indices.map((i) => ({
          blockType: 'tag',
          content: `perf-tag-${i}`,
          parentId: null,
          index: null,
          scope: { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL },
          blockId: null,
        })),
      ),
    open: (page) => navigateToView(page, 'Tags'),
  },
  {
    name: 'Search',
    count: SEEDED_FEWER,
    rows: '[data-testid^="search-result-row-"]',
    // set_title, search_blocks, resolve_page_by_alias, batch_resolve
    ipcOnOpen: 4,
    // Every block of the big page holds `**bold**`.
    seed: (page) => seedBigPage(page, [], SEEDED_FEWER),
    open: async (page) => {
      await navigateToView(page, 'Search')
      await page.getByPlaceholder('Search blocks...').fill('bold')
    },
  },
]

/** Resolves once no call waits, and neither the `rows` count nor the IPC log has moved, for `QUIET_MS`. */
async function settle(page: Page, rows: string): Promise<void> {
  await page.evaluate(
    ({ selector, every, looks }) =>
      new Promise<void>((resolve, reject) => {
        const probe = window.__perf__ as PerfProbe
        const from = performance.now()
        let last = ''
        let still = 0
        const look = (): void => {
          const now = `${document.querySelectorAll(selector).length}:${probe.ipc.length}`
          still = now === last && probe.pending === 0 ? still + 1 : 0
          last = now
          if (still === looks) resolve()
          else if (performance.now() - from > 30_000)
            reject(new Error(`never quiet: ${probe.pending} calls pending, rows and calls ${now}`))
          else setTimeout(look, every)
        }
        look()
      }),
    { selector: rows, every: LOOK_MS, looks: QUIET_MS / LOOK_MS },
  )
}

for (const view of LIST_VIEWS) {
  test(
    `opening ${view.name} on ${view.count} rows renders a window and pins its IPC (#5366) @editor @pages @journal @search`,
    {
      tag: view.tag ?? [],
    },
    async ({ page }) => {
      await page.addInitScript(installProbes)
      await page.goto('/')
      await page.locator('[data-testid="block-static"]').first().waitFor()
      await view.seed(page)
      // On the bridge a seed's `blocks:changed` arrives once its cache rebuilds
      // have run, and a view open by then refetches inside the measured window.
      await settleBackend(page)
      // The boot sync (`useSyncTrigger`) fires 2 s after mount; wait it out so a
      // quick seed cannot leave it to land inside the measured window.
      await expect
        .poll(() => page.evaluate(() => window.__perf__?.ipc.includes('list_peer_refs')))
        .toBe(true)
      await settle(page, view.rows)

      const mark = await page.evaluate((selector) => {
        const probe = window.__perf__ as PerfProbe
        probe.rowSelector = selector
        probe.peakRows = 0
        return probe.ipc.length
      }, view.rows)
      await view.open(page)
      await page.locator(view.rows).first().waitFor()
      await settle(page, view.rows)
      const { peakRows, calls } = await page.evaluate((from) => {
        const probe = window.__perf__ as PerfProbe
        return { peakRows: probe.peakRows, calls: probe.ipc.slice(from) }
      }, mark)

      // The lower bound proves the probe saw the view at all.
      expect(peakRows).toBeGreaterThanOrEqual(10)
      expect(peakRows).toBeLessThanOrEqual(PEAK_RENDERED_BLOCKS_BOUND)
      expect(calls.length, calls.join(', ')).toBe(view.ipcOnOpen)
    },
  )
}

/**
 * Opening a page from the Pages list, then following a link chip to
 * another page. Each pins the IPC sent from the click until the page settles,
 * as a sorted list of command names, so a duplicate fetch or one for a closed
 * panel fails it. A deliberate change re-measures from the failure message.
 */
const PAGE_OPEN_IPC = [
  'batch_resolve',
  'count_backlinks_in_page',
  'count_unlinked_references',
  'get_batch_properties',
  'get_block',
  'get_page_aliases',
  'get_properties',
  'list_all_tags_in_space',
  'list_attachments_batch',
  'list_backlinks_grouped',
  'list_block_tags_in_page',
  'list_inherited_tags_for_block',
  'list_outgoing_links',
  'list_pages_with_metadata',
  'list_property_defs',
  'list_referencing_keys',
  'list_tags_for_block',
  'load_page_subtree',
  'plugin:window|set_title',
  'record_page_open',
]
/**
 * The open set plus the chip's target lookup, minus the tag list and the
 * property definitions: the header stays mounted and loads the tags once per
 * space, and the definitions are the space's shared query, already cached.
 */
const LINK_CLICK_IPC = [
  'batch_resolve',
  'batch_resolve',
  'count_backlinks_in_page',
  'count_unlinked_references',
  'get_batch_properties',
  'get_block',
  'get_block',
  'get_page_aliases',
  'get_properties',
  'list_attachments_batch',
  'list_backlinks_grouped',
  'list_block_tags_in_page',
  'list_inherited_tags_for_block',
  'list_outgoing_links',
  'list_pages_with_metadata',
  'list_referencing_keys',
  'list_tags_for_block',
  'load_page_subtree',
  'plugin:window|set_title',
  'record_page_open',
]

test('opening a page and following a link chip pin their IPC (#5445) @editor @pages @journal @search', async ({
  page,
}) => {
  const blocks = '[data-testid="block-static"]'
  await page.addInitScript(installProbes)
  await page.goto('/')
  await page.locator(blocks).first().waitFor()
  await expect
    .poll(() => page.evaluate(() => window.__perf__?.ipc.includes('list_peer_refs')))
    .toBe(true)
  await navigateToView(page, 'Pages')
  await page.locator('[id^="page-row-"]').first().waitFor()
  await settle(page, '[id^="page-row-"]')

  const measure = async (act: () => Promise<void>, title: string): Promise<string[]> => {
    const mark = await page.evaluate(() => window.__perf__?.ipc.length ?? 0)
    await act()
    await page.locator('[aria-label="Page title"]', { hasText: title }).waitFor()
    await page.locator(blocks).first().waitFor()
    await settle(page, blocks)
    return page.evaluate((from) => (window.__perf__?.ipc.slice(from) ?? []).toSorted(), mark)
  }

  const open = await measure(
    () => page.getByText('Getting Started', { exact: true }).click(),
    'Getting Started',
  )
  const link = await measure(
    () => page.locator('[data-testid="block-link-chip"]', { hasText: 'Quick Notes' }).click(),
    'Quick Notes',
  )
  expect.soft(open, open.join(', ')).toEqual(PAGE_OPEN_IPC)
  expect(link, link.join(', ')).toEqual(LINK_CLICK_IPC)
})

/**
 * Creating a page and picking a date each ask about one title, which
 * the backend answers by itself; the listing of every page in the space they
 * used to send costs a page-heavy vault megabytes of JSON per gesture. The
 * create is measured from Enter: opening the New page dialog still lists every
 * page once, to fill its similar-pages matcher (a picker cache, out of scope).
 * The date is one the seed has no page for, so the pick also creates the page.
 */
/** The title field of the New page dialog, filled in. */
async function newPageTitled(page: Page): Promise<Locator> {
  await page.addInitScript(installProbes)
  await page.goto('/')
  await page.locator('[data-testid="block-static"]').first().waitFor()
  await navigateToView(page, 'Pages')
  await page.locator('[id^="page-row-"]').first().waitFor()
  await page
    .locator('.page-browser-header')
    .getByRole('button', { name: 'New page', exact: true })
    .click()
  const title = page.getByTestId('new-page-dialog').getByRole('textbox', { name: 'New page title' })
  await title.fill('Perf new page')
  return title
}

/** The app's boot calls are behind it, its boot sync 2 s after the start among them. */
async function booted(page: Page, rows: string): Promise<void> {
  await expect
    .poll(() => page.evaluate(() => window.__perf__?.ipc.includes('list_peer_refs')))
    .toBe(true)
  await settle(page, rows)
}

async function createPage(page: Page, title: Locator): Promise<void> {
  await title.press('Enter')
  await expect(page.locator('[aria-label="Page title"]')).toHaveText('Perf new page')
  await expect(page.locator('[data-testid="block-editor"] [contenteditable="true"]')).toBeFocused()
}

/** `act` creates a page, and no call of it or after it lists the pages. */
async function expectNoListing(page: Page, act: () => Promise<void>): Promise<void> {
  const mark = await page.evaluate(() => window.__perf__?.ipc.length ?? 0)
  await act()
  await settle(page, '[data-testid="block-link-chip"]')
  const calls = await page.evaluate((from) => window.__perf__?.ipc.slice(from) ?? [], mark)
  // Proves the gesture reached the backend at all.
  expect(calls).toContain('create_page_in_space')
  expect(calls, calls.join(', ')).not.toContain('list_all_pages_in_space')
}

test('creating a page lists no pages (#6527) @editor @pages @journal', async ({ page }) => {
  const title = await newPageTitled(page)
  await booted(page, '[data-testid="new-page-dialog"] *')
  await expectNoListing(page, () => createPage(page, title))
})

test('picking a date lists no pages (#6527) @editor @pages @journal', async ({ page }) => {
  // The seed's only journal page is today's, by the real clock (the backend
  // seeds by its own). Two days away, inside the month the picker opens on.
  const day = new Date()
  day.setDate(day.getDate() + 2)
  if (day.getMonth() !== new Date().getMonth()) day.setDate(day.getDate() - 4)
  const pad = (n: number) => String(n).padStart(2, '0')
  const pickDay = `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`
  await createPage(page, await newPageTitled(page))
  await booted(page, '[data-testid="block-link-chip"]')

  await expectNoListing(page, async () => {
    await typeSlashCommand(page, 'date')
    await page.keyboard.press('Enter')
    const popup = page.getByTestId('date-picker-popup')
    await popup.locator(`[role="gridcell"][data-day="${pickDay}"] button`).click()
    await expect(page.locator('[data-testid="block-link-chip"]')).toHaveCount(1)
    // The link is saved once the editor has been idle for longer than `QUIET_MS`.
    await expect
      .poll(() =>
        page.evaluate(() => {
          const calls = window.__perf__?.ipc ?? []
          return calls.lastIndexOf('edit_block') > calls.lastIndexOf('create_page_in_space')
        }),
      )
      .toBe(true)
  })
})

/**
 * The pickers that filter a space's whole page list read one shared
 * page index, so the first to open lists the pages and the next one does not.
 */
test('a second page picker lists no pages (#6527) @search @pages', async ({ page }) => {
  await page.addInitScript(installProbes)
  await page.goto('/')
  await page.locator('[data-testid="block-static"]').first().waitFor()
  await expect
    .poll(() => page.evaluate(() => window.__perf__?.ipc.includes('list_peer_refs')))
    .toBe(true)
  await navigateToView(page, 'Advanced query')
  const root = page.getByRole('group', { name: 'Filter', exact: true })
  await settle(page, '[role="option"]')

  /** Open `facet`'s page picker and pick `title` from it. */
  const pickPage = async (facet: string, title: string): Promise<string[]> => {
    const mark = await page.evaluate(() => window.__perf__?.ipc.length ?? 0)
    const picker = await pickFilterRow(page, facet, root)
    await picker.getByRole('button', { name: title, exact: true }).click()
    await settle(page, '[data-testid="filter-group-leaf"]')
    const calls = await page.evaluate((from) => window.__perf__?.ipc.slice(from) ?? [], mark)
    return calls.filter((c) => c === 'list_all_pages_in_space')
  }

  expect(await pickPage('Links to', 'Getting Started')).toEqual(['list_all_pages_in_space'])
  expect(await pickPage('Linked from', 'Quick Notes')).toEqual([])
  await expect(root.getByTestId('filter-group-leaf')).toHaveCount(2)
})

// ===========================================================================
// Page mode next to block mode
// ===========================================================================

// Under `PAGE_MODE_BLOCK_CAP`: typing adds a block, and the second mode reopens the page.
const MODE_SIZES = [500, 2000, 4900] as const
const MODE_REPEATS = Number(process.env['AGARIC_PERF_REPEATS'] ?? 3)
const PAGE_MODE_EDITOR = '[data-testid="page-mode-editor"]'
const BLOCK_WRITES = new Set([
  'create_block',
  'move_block',
  'edit_block',
  'delete_block',
  'restore_block',
])

/** Keystroke to the frame after it is painted: from the event's own timestamp, past the next paint. */
function installKeyLatencyProbe(): void {
  const latencies: number[] = []
  Object.assign(window, { __keyLatency__: latencies })
  addEventListener(
    'keydown',
    (event) => {
      requestAnimationFrame(() =>
        setTimeout(() => latencies.push(performance.now() - event.timeStamp)),
      )
    },
    true,
  )
}

function quantile(values: readonly number[], q: number): number {
  const sorted = values.toSorted((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? Number.NaN
}

/** Median, and the band every repeat fell in. */
function band(values: ReadonlyArray<number | null>): string {
  const real = values.filter((v): v is number => v !== null && Number.isFinite(v))
  if (real.length === 0) return '–'
  const round = (v: number) => (v >= 10 ? Math.round(v) : Math.round(v * 10) / 10)
  return `${round(quantile(real, 0.5))} [${round(Math.min(...real))}–${round(Math.max(...real))}]`
}

/** Choose the editing mode as the switch does: the stored value, then the same-tab broadcast. */
async function chooseEditMode(page: Page, mode: 'blocks' | 'page'): Promise<void> {
  await page.evaluate((value) => {
    const oldValue = localStorage.getItem('agaric-edit-mode')
    localStorage.setItem('agaric-edit-mode', value)
    dispatchEvent(
      new StorageEvent('storage', { key: 'agaric-edit-mode', oldValue, newValue: value }),
    )
  }, mode)
}

/** The next page-mode save after `since` (performance time): its duration, waited for. */
async function nextSave(page: Page, since: number): Promise<number> {
  return page.evaluate(
    (after) =>
      new Promise<number>((resolve) => {
        const poll = (): void => {
          const save = performance.getEntriesByName('page-mode-save').at(-1)
          if (save !== undefined && save.startTime > after) resolve(save.duration)
          else setTimeout(poll, 20)
        }
        poll()
      }),
    since,
  )
}

interface ModeSample {
  mode: 'blocks' | 'page'
  size: number
  openMs: number
  keyP50: number
  keyP95: number
  inp: number | null
  typeLongFrames: number
  typeWorstFrame: number
  openWorstFrame: number
  /** Block writes the typing's save made. */
  typeWrites: number
  /** Page mode's saves: after typing, on a blur with nothing to save, after Enter, after Tab. */
  saves: Array<{ save: string; ms: number; writes: number }>
}

/**
 * Page mode against block mode on the same page, at 500, 2,000 and
 * 4,900 blocks (under `PAGE_MODE_BLOCK_CAP`, with room for the blocks typing adds), every block
 * a task with a priority, a due date, a property, a list style and an
 * attachment, a third with a scheduled date too and a tenth an image, so each
 * carries its checkbox, list marker, badge, chips and previews in both modes,
 * and one in 25 a query and another an embed. Each size
 * runs `AGARIC_PERF_REPEATS` times (default 3), each on a page of its own
 * seeded after a reload (the bridge's vault outlives the reload and keeps the
 * earlier repeats' pages beside it), alternating which mode opens it first;
 * each cell is the median with the band the repeats fell in. Per mode: the
 * open (block mode to its first block, page mode to its whole document, since
 * ProseMirror renders every block),
 * keystroke-to-paint latency over 30 keys (p50, p95), INP and long frames
 * while typing; and each page-mode save's time and block writes. A save's time
 * includes the mock IPC, which `installProbes` defers a task per call.
 *
 *   AGARIC_PERF=1 npx playwright test e2e/perf.spec.ts -g 'page mode'
 *   AGARIC_PERF=1 AGARIC_PERF_CPU=4 npx playwright test e2e/perf.spec.ts -g 'page mode'
 */
test('perf: page mode next to block mode (#5691) @editor @pages @journal @search', async ({
  page,
}) => {
  test.skip(!process.env['AGARIC_PERF'], 'opt-in: AGARIC_PERF=1')
  test.setTimeout(60 * 60_000)

  const rows: Row[] = []
  await page.addInitScript(installProbes)
  await page.addInitScript(installKeyLatencyProbe)
  // Each size starts in block mode: in page mode the journal's day has no static blocks to wait for.
  await page.addInitScript(() => localStorage.setItem('agaric-edit-mode', 'blocks'))
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Performance.enable')
  await cdp.send('Profiler.enable')
  if (CPU > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU })
  const measure = makeMeasure(page, cdp, rows)
  const lastRow = (): Row => rows.at(-1) as Row
  const samples: ModeSample[] = []
  const sidebar = (label: string) =>
    page.locator('[data-slot="sidebar"]').getByRole('button', { name: label, exact: true })
  const ipcCount = () => page.evaluate(() => window.__perf__?.ipc.length ?? 0)
  const writesSince = (from: number) =>
    page.evaluate(
      ({ from: f, writes }) =>
        (window.__perf__?.ipc ?? []).slice(f).filter((c) => writes.includes(c)).length,
      { from, writes: [...BLOCK_WRITES] },
    )

  for (const size of MODE_SIZES) {
    for (let repeat = 0; repeat < MODE_REPEATS; repeat += 1) {
      await page.goto('/')
      // A reload reopens the last view.
      await sidebar('Journal').click()
      await page.locator('[data-testid="block-static"]').first().waitFor()
      // A title of its own: on the bridge the same title answers with the page an earlier repeat
      // seeded and typed into. No title contains another, so the palette's text match picks it.
      const title = `Perf modes ${size} run ${repeat + 1} of ${MODE_REPEATS}`
      await seedBigPage(page, [], size, title, true)
      const order = repeat % 2 === 0 ? (['blocks', 'page'] as const) : (['page', 'blocks'] as const)
      for (const mode of order) {
        // From a view with no blocks, so the open's first block is this page's.
        await sidebar('Tags').click()
        await page.locator('[data-testid^="tag-item-"]').first().waitFor()
        await chooseEditMode(page, mode)
        const ready =
          mode === 'page'
            ? `${PAGE_MODE_EDITOR} > [data-page-block]:nth-child(${size})`
            : '[data-testid="block-static"]'
        let openMs = 0
        await measure(`${mode} ${size}: open`, async () => {
          openMs = await timeToReady(page, ready, () => openViaPalette(page, title))
        })
        const openWorstFrame = lastRow().worstFrame

        if (mode === 'page') {
          await page.locator(`${PAGE_MODE_EDITOR} > [data-page-block]`).nth(3).click()
        } else {
          await page.locator('[data-testid="block-static"]').nth(3).click()
          await page.locator('[data-testid="block-editor"] [contenteditable="true"]').waitFor()
        }
        await page.keyboard.press('End')
        // The click and End above settle before the keys measured.
        await page.waitForTimeout(300)
        await page.evaluate(() => {
          ;(window as unknown as { __keyLatency__: number[] }).__keyLatency__.length = 0
        })
        const beforeTyping = await ipcCount()
        const typingStart = await page.evaluate(() => performance.now())
        await measure(`${mode} ${size}: type 30`, async () => {
          await page.keyboard.type(' the quick brown fox jumps over', { delay: 100 })
        })
        const typed = lastRow()
        const keys = await page.evaluate(
          () => (window as unknown as { __keyLatency__: number[] }).__keyLatency__,
        )
        const sample: ModeSample = {
          mode,
          size,
          openMs,
          keyP50: quantile(keys, 0.5),
          keyP95: quantile(keys, 0.95),
          inp: typed.inp,
          typeLongFrames: typed.appLongFrames,
          typeWorstFrame: typed.worstFrame,
          openWorstFrame,
          typeWrites: 0,
          saves: [],
        }

        if (mode === 'page') {
          const timeNow = () => page.evaluate(() => performance.now())
          const save = async (label: string, act: () => Promise<void>) => {
            const since = await timeNow()
            const from = await ipcCount()
            await act()
            const ms = await nextSave(page, since)
            sample.saves.push({ save: label, ms, writes: await writesSince(from) })
          }
          sample.saves.push({
            save: 'typing',
            ms: await nextSave(page, typingStart),
            writes: await writesSince(beforeTyping),
          })
          sample.typeWrites = sample.saves[0]?.writes ?? 0
          await save('blur, nothing to save', async () => {
            await page.locator('[aria-label="Page title"]').click()
          })
          await page.locator(`${PAGE_MODE_EDITOR} > [data-page-block]`).nth(3).click()
          await page.keyboard.press('End')
          await save('Enter, then a key', async () => {
            await page.keyboard.press('Enter')
            await page.keyboard.type('x')
          })
          await save('Tab', async () => {
            await page.keyboard.press('Tab')
          })
        } else {
          await page.waitForTimeout(1500)
          sample.typeWrites = await writesSince(beforeTyping)
        }
        samples.push(sample)
      }
    }
  }

  const cells = (pick: (s: ModeSample) => number | null) =>
    Object.fromEntries(
      MODE_SIZES.flatMap((size) =>
        (['blocks', 'page'] as const).map((mode) => [
          `${mode} ${size}`,
          band(samples.filter((s) => s.size === size && s.mode === mode).map(pick)),
        ]),
      ),
    )
  const table = {
    'open, ms': cells((s) => s.openMs),
    'worst frame while opening, ms': cells((s) => s.openWorstFrame),
    'key to paint p50, ms': cells((s) => s.keyP50),
    'key to paint p95, ms': cells((s) => s.keyP95),
    'INP while typing, ms': cells((s) => s.inp),
    'long frames while typing': cells((s) => s.typeLongFrames),
    'worst frame while typing, ms': cells((s) => s.typeWorstFrame),
    'block writes for the typing': cells((s) => s.typeWrites),
  }
  const saveLabels = ['typing', 'blur, nothing to save', 'Enter, then a key', 'Tab']
  const saves = Object.fromEntries(
    saveLabels.map((label) => [
      label,
      Object.fromEntries(
        MODE_SIZES.map((size) => {
          const runs = samples
            .filter((s) => s.size === size && s.mode === 'page')
            .map((s) => s.saves.find((x) => x.save === label))
          return [
            `page ${size}`,
            `${band(runs.map((r) => r?.ms ?? null))} ms, ${band(runs.map((r) => r?.writes ?? null))} writes`,
          ]
        }),
      ),
    ]),
  )
  await saveOutput(
    'perf-page-mode.json',
    JSON.stringify({ cpuThrottle: CPU, repeats: MODE_REPEATS, samples, rows }, null, 2),
  )
  console.log(`\npage mode vs block mode (CPU ×${CPU}, ${MODE_REPEATS} repeats: median [min–max])`)
  console.table(table)
  console.log('page-mode saves: median [min–max]')
  console.table(saves)
  expect(samples).toHaveLength(MODE_SIZES.length * MODE_REPEATS * 2)
})

/** Each mode once the one it replaces is gone (`ModeSwap`). */
const SWITCHED = {
  page: `[data-testid="mode-swap"]:not(:has([data-slot="mode-swap-outgoing"])) ${PAGE_MODE_EDITOR}`,
  blocks: `[data-testid="mode-swap"]:not(:has(${PAGE_MODE_EDITOR})) [data-testid="block-static"]`,
}

/**
 * The Blocks | Page switch on pages of 30, 150 and 500 blocks: from the click to the frame after
 * the mode it leaves is gone, each way, over `SWITCH_ROUNDS` rounds after an unmeasured one that
 * loads page mode. `scripts/measure-page-mode-webkit.mjs` with `CONFIGS=switch` is the same on WebKitGTK.
 *
 *   AGARIC_PERF=1 AGARIC_PERF_CPU=4 npx playwright test e2e/perf.spec.ts -g 'switch to page mode'
 */
const SWITCH_ROUNDS = 9
test(
  'perf: the switch to page mode and back (#5691) @editor @pages',
  { tag: '@mock-only' },
  async ({ page }) => {
    test.skip(!process.env['AGARIC_PERF'], 'opt-in: AGARIC_PERF=1')
    test.setTimeout(10 * 60_000)

    const cdp = await page.context().newCDPSession(page)
    const table: Record<string, { toPage: string; toBlocks: string }> = {}
    for (const size of [30, 150, 500]) {
      await page.goto('/')
      await page.locator('[data-testid="block-static"]').first().waitFor()
      const title = `Perf switch ${size}`
      await seedBigPage(page, [], size, title)
      await openViaPalette(page, title)
      await expect(page.locator('[aria-label="Page title"]')).toHaveText(title)
      if (CPU > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU })
      const press = (name: string) => page.getByRole('radio', { name, exact: true }).click()
      const toPage: number[] = []
      const toBlocks: number[] = []
      for (let round = 0; round <= SWITCH_ROUNDS; round += 1) {
        const there = await timeToReady(page, SWITCHED.page, () => press('Page'), true)
        await page.waitForTimeout(500)
        const back = await timeToReady(page, SWITCHED.blocks, () => press('Blocks'), true)
        await page.waitForTimeout(500)
        if (round === 0) continue
        toPage.push(there)
        toBlocks.push(back)
      }
      table[`${size} blocks`] = { toPage: band(toPage), toBlocks: band(toBlocks) }
      if (CPU > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 })
    }
    console.log(`\nthe switch, ms (CPU ×${CPU}, ${SWITCH_ROUNDS} rounds: median [min–max])`)
    console.table(table)
    expect(Object.keys(table)).toHaveLength(3)
  },
)

/**
 * The first switch to page mode after a start, on the seed's "Getting Started": pressed as soon as
 * the page is drawn, and once the app has settled, over `SWITCH_ROUNDS` starts each.
 * `scripts/measure-page-mode-webkit.mjs` with `CONFIGS=first` is the same on WebKitGTK.
 *
 *   AGARIC_PERF=1 AGARIC_PERF_CPU=4 npx playwright test e2e/perf.spec.ts -g 'first switch'
 */
test(
  'perf: the first switch to page mode after a start (#5691) @editor @pages',
  { tag: '@mock-only' },
  async ({ page }) => {
    test.skip(!process.env['AGARIC_PERF'], 'opt-in: AGARIC_PERF=1')
    test.setTimeout(10 * 60_000)

    await waitForBoot(page)
    await openPage(page, 'Getting Started')
    const cdp = await page.context().newCDPSession(page)
    if (CPU > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU })
    const table: Record<string, { toPage: string }> = {}
    for (const [name, wait] of [
      ['pressed at once', 0],
      ['pressed 4 s later', 4000],
    ] as const) {
      const toPage: number[] = []
      for (let round = 0; round < SWITCH_ROUNDS; round += 1) {
        await page.reload({ waitUntil: 'commit' })
        await page.locator('[data-testid="block-static"]').first().waitFor()
        await page.waitForTimeout(wait)
        const press = () => page.getByRole('radio', { name: 'Page', exact: true }).click()
        toPage.push(await timeToReady(page, SWITCHED.page, press, true))
      }
      table[name] = { toPage: band(toPage) }
    }
    console.log(`\nthe first switch, ms (CPU ×${CPU}, ${SWITCH_ROUNDS} starts: median [min–max])`)
    console.table(table)
    expect(Object.keys(table)).toHaveLength(2)
  },
)

/** BLOCK_GS_1, the first child of "Getting Started" in the mock seed. */
const TRANSCRIPT_BLOCK = SEED_IDS.BLOCK_GS_1
const TRANSCRIPT_SEGMENTS = Number(process.env['AGARIC_PERF_SEGMENTS'] ?? 1500)

/** A two-hour meeting's transcript: `segments` timed paragraphs, three speakers. */
function twoHourTranscript(segments: number): string {
  const words = 'we should ship the release on monday once the build is green and docs land'.split(
    ' ',
  )
  const speakers = ['Alice', 'Bob', 'Carol']
  const stamp = (seconds: number): string => {
    const pad = (n: number) => String(n).padStart(2, '0')
    return `${Math.floor(seconds / 3600)}:${pad(Math.floor(seconds / 60) % 60)}:${pad(seconds % 60)}`
  }
  return Array.from({ length: segments }, (_, i) => {
    const text = Array.from({ length: 14 }, (_word, w) => words[(i + w) % words.length]).join(' ')
    const at = Math.floor((i * 2 * 3600) / segments)
    return `[${stamp(at)}] **${speakers[i % speakers.length]}:** ${text}.`
  }).join('\n\n')
}

/**
 * Opening a recording's transcript. A transcript under a recording is
 * never capped (`MARKDOWN_PREVIEW_CHAR_CAP` is `MarkdownAttachment`'s): a
 * two-hour meeting's is about 1,500 rows of rich text with a seek button each,
 * around 140 KB, of which only the rows near the view mount. Each repeat boots
 * a vault with an audio file and that transcript on one block, opens the
 * page, and times the click on *Transcript* to its first row in the DOM, with
 * the commits, worst frame and peak DOM nodes of that click. Run it at CPU 1
 * and 4; each cell is the median with the band the repeats fell in.
 *
 *   AGARIC_PERF=1 npx playwright test e2e/perf.spec.ts -g 'transcript'
 *   AGARIC_PERF=1 AGARIC_PERF_CPU=4 npx playwright test e2e/perf.spec.ts -g 'transcript'
 */
test('perf: opening a two-hour transcript (#5364) @attachments', async ({ page }) => {
  test.skip(!process.env['AGARIC_PERF'], 'opt-in: AGARIC_PERF=1')
  test.setTimeout(30 * 60_000)

  const rows: Row[] = []
  await page.addInitScript(installProbes)
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Performance.enable')
  await cdp.send('Profiler.enable')
  if (CPU > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU })
  const measure = makeMeasure(page, cdp, rows)
  const transcript = twoHourTranscript(TRANSCRIPT_SEGMENTS)
  // A row, not the list: the windowed list commits empty before it finds its
  // scroller. A transcript that did not parse shows as plain Markdown, so the
  // count below reds, not hangs.
  const segment = '[data-testid="transcript-segment"]'
  const shown = `${segment}, [data-testid="transcript-attachment-body"] > div`
  const samples: Array<{ openMs: number; commits: number; worstFrame: number; peakNodes: number }> =
    []

  for (let repeat = 0; repeat < MODE_REPEATS; repeat += 1) {
    await waitForBoot(page)
    // The bridge's vault outlives a boot, and its block holds the pair the first repeat attached.
    const held = await ipc<Array<{ filename: string }>>(page, 'list_attachments', {
      blockId: TRANSCRIPT_BLOCK,
    })
    if (!held.some((att) => att.filename === 'standup.transcript.md')) {
      await attachFile(page, TRANSCRIPT_BLOCK, 'standup.ogg', 'audio/ogg', [79, 103, 103, 83])
      await attachFile(page, TRANSCRIPT_BLOCK, 'standup.transcript.md', 'text/markdown', transcript)
    }
    await openPage(page, 'Getting Started')
    const toggle = page
      .getByTestId('transcript-attachment')
      .getByRole('button', { name: 'Transcript', exact: true })
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')

    let openMs = 0
    await measure(`transcript ${repeat + 1}: open`, async () => {
      openMs = await timeToReady(page, shown, () => toggle.click())
    })
    const mounted = await page.locator(segment).count()
    expect(mounted).toBeGreaterThan(0)
    expect(mounted).toBeLessThan(TRANSCRIPT_SEGMENTS)
    const row = rows.at(-1) as Row
    samples.push({
      openMs,
      commits: row.commits,
      worstFrame: row.worstFrame,
      peakNodes: row.peakNodes,
    })
  }

  const table = {
    [`${TRANSCRIPT_SEGMENTS} segments, ${Math.round(transcript.length / 1024)} KiB`]: {
      'open, ms': band(samples.map((s) => s.openMs)),
      'worst frame, ms': band(samples.map((s) => s.worstFrame)),
      commits: band(samples.map((s) => s.commits)),
      'peak DOM nodes': band(samples.map((s) => s.peakNodes)),
    },
  }
  await saveOutput(
    'perf-transcript.json',
    JSON.stringify({ cpuThrottle: CPU, repeats: MODE_REPEATS, samples, rows }, null, 2),
  )
  console.log(
    `\nopening a two-hour transcript (CPU ×${CPU}, ${MODE_REPEATS} repeats: median [min–max])`,
  )
  console.table(table)
  expect(samples).toHaveLength(MODE_REPEATS)
})

// ===========================================================================
// A canvas of 1,000 cards
// ===========================================================================

const CANVAS_CARDS = 1000
const CANVAS_TITLE = 'Perf canvas'
const CANVAS_CARD = '[data-testid="canvas-card"]'

/**
 * A canvas page of `CANVAS_CARDS` cards on a grid, 40 to a row, 280 × 160 px apart: a sentence
 * with a bold run, a code span and a link to Getting Started, and every fifth card a second line.
 */
async function seedCanvasPage(page: Page): Promise<void> {
  await page.evaluate(
    async ({ count, title, target, spaceId }) => {
      const internals = (window as unknown as Record<string, unknown>)['__TAURI_INTERNALS__'] as {
        invoke: (cmd: string, args: unknown) => Promise<unknown>
      }
      const invoke = (cmd: string, args: Record<string, unknown>) => internals.invoke(cmd, args)
      const words = 'lorem ipsum dolor sit amet project meeting idea review draft notes'.split(' ')
      const sentence = (n: number) =>
        Array.from({ length: 6 + (n % 8) }, (_, k) => words[(n + k * 7) % words.length]).join(' ')
      const text = (value: string) => ({
        value_text: value,
        value_num: null,
        value_date: null,
        value_ref: null,
        value_bool: null,
      })
      const pageId = (await invoke('create_page_in_space', {
        parentId: null,
        content: title,
        spaceId,
      })) as string
      // The bridge's vault outlives a boot, and its page of this title is the one seeded before.
      const held = (await invoke('get_batch_properties', { blockIds: [pageId] })) as Record<
        string,
        Array<{ key: string }>
      >
      if (held[pageId]?.some((row) => row.key === 'canvas')) return
      await invoke('set_property', { blockId: pageId, key: 'canvas', value: text('true') })
      const { blocks } = (await invoke('create_blocks_batch', {
        specs: Array.from({ length: count }, (_, i) => ({
          blockType: 'content',
          content: `${sentence(i)} **bold** \`code\` [[${target}]]${i % 5 === 0 ? `\n${sentence(i + 3)}` : ''}`,
          parentId: pageId,
          position: null,
        })),
      })) as { blocks: Array<{ id: string }> }
      await Promise.all(
        blocks.map(({ id }, i) =>
          invoke('set_property', {
            blockId: id,
            key: 'canvas_rect',
            value: text(`[${(i % 40) * 280},${Math.floor(i / 40) * 160},240,120]`),
          }),
        ),
      )
      // A connector from each card to the next, so a pan and a drag draw connectors too.
      await Promise.all(
        blocks.slice(1).map(({ id }, i) =>
          invoke('set_property', {
            blockId: blocks[i]?.id,
            key: `canvas_edge_${id}`,
            value: text('{}'),
          }),
        ),
      )
    },
    {
      count: CANVAS_CARDS,
      title: CANVAS_TITLE,
      target: SEED_IDS.PAGE_GETTING_STARTED,
      spaceId: SEED_IDS.SPACE_PERSONAL,
    },
  )
}

interface FrameStats {
  frames: number
  fps: number
  p50: number
  p95: number
  max: number
  /** React commits during the run. */
  commits: number
}

/**
 * Drive the canvas camera for `ms`, one wheel event per animation frame, and time the frames.
 * Each follows a path in time, whatever the frame rate: `pan` scrolls 3,000 × 1,200 screen px;
 * `sway` scrolls a sixth of the viewport's width left and right and back; `zoom` goes
 * 100 % → 10 % → 100 % on a log scale.
 */
async function cameraFrames(
  page: Page,
  mode: 'pan' | 'sway' | 'zoom',
  ms = 3000,
): Promise<FrameStats> {
  return page.evaluate(
    ({ mode: kind, ms: duration }) =>
      new Promise<FrameStats>((resolve) => {
        const viewport = document.querySelector('[data-testid="canvas-viewport"]') as HTMLElement
        const world = document.querySelector('[data-testid="canvas-world"]') as HTMLElement
        const r = viewport.getBoundingClientRect()
        const at = { clientX: r.x + r.width / 2, clientY: r.y + r.height / 2 }
        const zoomNow = () => Number(/scale\(([^)]+)\)/.exec(world.style.transform)?.[1] ?? 1)
        const commits0 = window.__perf__?.commits ?? 0
        const scrolled = { x: 0, y: 0 }
        const deltas: number[] = []
        let start = -1
        let last = 0
        const tick = (now: number): void => {
          if (start < 0) start = now
          else deltas.push(now - last)
          last = now
          const p = (now - start) / duration
          if (p >= 1) {
            const sorted = deltas.toSorted((a, b) => a - b)
            const q = (x: number) =>
              sorted[Math.min(sorted.length - 1, Math.floor(x * sorted.length))] ?? 0
            const total = deltas.reduce((a, b) => a + b, 0)
            const round = (v: number) => Math.round(v * 10) / 10
            resolve({
              frames: deltas.length,
              fps: round((deltas.length / total) * 1000),
              p50: round(q(0.5)),
              p95: round(q(0.95)),
              max: round(sorted.at(-1) ?? 0),
              commits: (window.__perf__?.commits ?? 0) - commits0,
            })
            return
          }
          let init: WheelEventInit
          if (kind === 'zoom') {
            const tri = p < 0.5 ? p * 2 : 2 - p * 2
            const target = Math.exp(Math.log(0.1) * tri)
            // d3-zoom scales by 2^(-deltaY × 0.002 × 10) for a Ctrl + wheel event in pixels.
            init = { deltaY: -Math.log2(target / zoomNow()) / 0.02, ctrlKey: true }
          } else {
            const to =
              kind === 'pan'
                ? { x: 3000 * p, y: 1200 * p }
                : { x: (Math.sin(p * Math.PI * 2) * r.width) / 6, y: 0 }
            init = { deltaX: to.x - scrolled.x, deltaY: to.y - scrolled.y }
            Object.assign(scrolled, to)
          }
          viewport.dispatchEvent(
            new WheelEvent('wheel', { bubbles: true, cancelable: true, ...at, ...init }),
          )
          requestAnimationFrame(tick)
        }
        requestAnimationFrame(tick)
      }),
    { mode, ms },
  )
}

test('perf: a canvas of 1,000 cards (#7214) @canvas @pages', async ({ page }) => {
  test.skip(!process.env['AGARIC_PERF'], 'opt-in: AGARIC_PERF=1')
  test.setTimeout(15 * 60_000)

  await page.addInitScript(installProbes)
  // Camera moves jump, so the frames timed are the gesture's, not an easing's.
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const cdp = await page.context().newCDPSession(page)
  if (CPU > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU })
  const viewport = page.getByTestId('canvas-viewport')
  const drawn = page.locator(CANVAS_CARD)
  const samples: Array<{
    openMs: number
    drawnAtFit: number
    drawnAt100: number
    pan: FrameStats
    zoom: FrameStats
    overviewPan: FrameStats
  }> = []

  for (let repeat = 0; repeat < MODE_REPEATS; repeat += 1) {
    await waitForBoot(page)
    // From the journal: on the bridge the reload reopens the canvas the last repeat left.
    await page
      .locator('[data-slot="sidebar"]')
      .getByRole('button', { name: 'Journal', exact: true })
      .click()
    await expect(drawn).toHaveCount(0)
    await seedCanvasPage(page)
    // The palette's Enter to the first card in the DOM, which the camera's cull has already
    // trimmed: the cards arrive in the commit that is first painted.
    const openMs = await timeToReady(page, CANVAS_CARD, () => openViaPalette(page, CANVAS_TITLE))
    await expect(drawn.first()).toBeVisible()
    const drawnAtFit = await drawn.count()
    await expect(page.getByTestId('canvas-edge')).toHaveCount(CANVAS_CARDS - 1)

    await viewport.focus()
    await page.keyboard.press('0')
    await expect.poll(() => drawn.count()).toBeLessThan(drawnAtFit)
    const drawnAt100 = await drawn.count()
    const pan = await cameraFrames(page, 'pan')
    await page.keyboard.press('0')
    const zoom = await cameraFrames(page, 'zoom')
    // Every card on screen, titles only.
    await page.keyboard.press('1')
    await expect.poll(() => drawn.count()).toBe(CANVAS_CARDS)
    const overviewPan = await cameraFrames(page, 'sway')
    samples.push({ openMs, drawnAtFit, drawnAt100, pan, zoom, overviewPan })
  }

  const table = {
    [`${CANVAS_CARDS} cards`]: {
      'open → first card, ms': band(samples.map((s) => s.openMs)),
      'cards drawn at 100 %': band(samples.map((s) => s.drawnAt100)),
    },
    ...Object.fromEntries(
      (
        [
          ['pan at 100 %', 'pan'],
          ['zoom 100 → 10 → 100 %', 'zoom'],
          ['pan at fit (all drawn)', 'overviewPan'],
        ] as const
      ).map(([label, key]) => [
        label,
        {
          fps: band(samples.map((s) => s[key].fps)),
          'p50 frame, ms': band(samples.map((s) => s[key].p50)),
          'p95 frame, ms': band(samples.map((s) => s[key].p95)),
          'worst frame, ms': band(samples.map((s) => s[key].max)),
          commits: band(samples.map((s) => s[key].commits)),
        },
      ]),
    ),
  }
  await saveOutput(
    'perf-canvas.json',
    JSON.stringify(
      { cpuThrottle: CPU, cards: CANVAS_CARDS, repeats: MODE_REPEATS, samples },
      null,
      2,
    ),
  )
  console.log(
    `\na canvas of ${CANVAS_CARDS} cards (CPU ×${CPU}, ${MODE_REPEATS} repeats: median [min–max])`,
  )
  console.table(table)
  expect(samples).toHaveLength(MODE_REPEATS)
})
