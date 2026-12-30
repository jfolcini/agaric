// @real-backend
import { devices, type Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  expect,
  ipc,
  navigateToView,
  openPage,
  orderedIds,
  pickFilterRow,
  quickGraphLayout,
  renderedFrame,
  settleBackend,
  test,
  waitForBoot,
} from './helpers'

/**
 * E2E tests for the GraphView component.
 *
 * The tauri-mock seeds several pages with [[link]] references between them,
 * so the graph should render nodes (pages) and edges (links).
 *
 * Key selectors:
 * SVG container: `[data-testid="graph-svg"]` (role="img" was deliberately removed from the SVG; aria-label provides the accessible name without forcing AT to treat the interactive node graph as one opaque graphic)
 * - Nodes: `svg g.node` groups, each containing two `<circle>` elements
 *   (a transparent hit-area and a visible node circle)
 * - Edges: `svg line` elements
 * - Page title after navigation: `[aria-label="Page title"]`
 */

/** Local YYYY-MM-DD, matching the seed's `todayDate()` journal page title. */
function localDateStr(d: Date): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

test.describe('Graph view @graph @pages', () => {
  // GraphView initial render legitimately goes through a d3 worker
  // Startup path that can exceed the 3s global `expect` timeout on
  // cold tests. Use `test.slow()` at the suite level instead of sprinkling
  // `{ timeout: 10_000 }` overrides on every SVG-visibility assertion.
  test.slow()

  test.beforeEach(async ({ page }) => {
    await quickGraphLayout(page)
    await page.goto('/')
    await expect(page.getByRole('button', { name: 'Journal', exact: true })).toBeVisible()
  })

  test('graph view renders SVG with nodes', async ({ page }) => {
    await navigateToView(page, 'Graph')

    // Wait for the SVG to appear (loading skeleton resolves)
    await expect(page.locator('[data-testid="graph-svg"]')).toBeVisible()

    // Each node group contains circles — verify at least one node exists
    const nodes = page.locator('[data-testid="graph-view"] svg circle')
    await expect(nodes.first()).toBeVisible()
    const count = await nodes.count()
    expect(count).toBeGreaterThan(0)
  })

  test('graph view renders edges between linked pages', async ({ page }) => {
    await navigateToView(page, 'Graph')
    await expect(page.locator('[data-testid="graph-svg"]')).toBeVisible()

    // Seed data has [[link]] references between pages (e.g. Getting Started ↔ Quick Notes),
    // so there should be <line> elements for edges.
    const edges = page.locator('[data-testid="graph-view"] svg line')
    await expect(edges.first()).toBeVisible()
    const edgeCount = await edges.count()
    expect(edgeCount).toBeGreaterThan(0)
  })

  /**
   * The "Getting Started" node and its visible dot. Not a date-titled page:
   * `navigateToPage` routes YYYY-MM-DD titles into the Journal view, which has
   * no `aria-label="Page title"` element. The dot is clicked rather than the
   * `<g class="node">`, whose bounding-box centre falls on the label text
   * (`pointer-events: none`), so a click there would pass through to the
   * `<svg>`; nor the hit-area under the dot, which Playwright would see the dot
   * intercept.
   */
  async function gettingStartedNode(page: Page) {
    await navigateToView(page, 'Graph')
    await expect(page.locator('[data-testid="graph-svg"]')).toBeVisible()
    const nodeGroup = page.getByRole('option', { name: 'Getting Started', exact: true })
    await expect(nodeGroup).toBeVisible()
    return { nodeGroup, dot: nodeGroup.locator('circle:not(.hit-area)') }
  }

  // A click selects, so the graph can be read before leaving it.
  test('clicking a node selects it, and a second click opens its page', async ({ page }) => {
    const { nodeGroup, dot } = await gettingStartedNode(page)

    await dot.click()
    await expect(nodeGroup).toHaveAttribute('aria-selected', 'true')
    await expect(page.locator('[data-testid="graph-svg"]')).toBeVisible()
    await expect(page.locator('[aria-label="Page title"]')).toHaveCount(0)

    await dot.click()
    await expect(page.locator('[aria-label="Page title"]')).toBeVisible()
  })

  test('Escape clears a selection made with a click', async ({ page }) => {
    const { nodeGroup, dot } = await gettingStartedNode(page)

    await dot.click()
    await expect(nodeGroup).toHaveAttribute('aria-selected', 'true')
    await page.keyboard.press('Escape')

    await expect(nodeGroup).toHaveAttribute('aria-selected', 'false')
  })

  test('a click on empty canvas clears the selection, and a pan keeps it (#8028)', async ({
    page,
  }) => {
    const { nodeGroup, dot } = await gettingStartedNode(page)
    await fittedTransform(page)
    await dot.click()
    await expect(nodeGroup).toHaveAttribute('aria-selected', 'true')
    const g = page.locator('[data-testid="graph-svg"] > g').first()
    const before = await g.getAttribute('transform')
    const svg = await page.getByTestId('graph-svg').boundingBox()
    if (!svg) throw new Error('graph svg has no bounding box')
    const empty = { x: svg.x + 20, y: svg.y + svg.height - 20 }

    await page.mouse.move(empty.x, empty.y)
    await page.mouse.down()
    await page.mouse.move(empty.x + 60, empty.y - 40, { steps: 5 })
    await page.mouse.up()
    await expect.poll(() => g.getAttribute('transform')).not.toBe(before)
    await expect(nodeGroup).toHaveAttribute('aria-selected', 'true')

    // d3 swallows the click that ends a drag until the next task: no hand is that quick.
    await renderedFrame(page)
    await page.mouse.click(empty.x, empty.y)
    await expect(nodeGroup).toHaveAttribute('aria-selected', 'false')
  })

  test('a Ctrl/Cmd-click on a node opens its page in a background tab', async ({ page }) => {
    const { dot } = await gettingStartedNode(page)

    await dot.click({ modifiers: ['ControlOrMeta'] })

    const tab = page.getByRole('tab', { name: 'Getting Started', exact: true })
    await expect(tab).toBeVisible()
    await expect(tab).toHaveAttribute('aria-selected', 'false')
    await expect(page.getByTestId('graph-svg')).toBeVisible()
    await expect(page.locator('[aria-label="Page title"]')).toHaveCount(0)
  })

  // One action from a page lands on its local graph. The seed links
  // Getting Started <-> Quick Notes and nothing else, so its neighbourhood is
  // exactly those two of the graph's pages.
  test('Show in graph on a page opens the graph on that page', async ({ page }) => {
    await openPage(page, 'Getting Started')
    await page.getByRole('button', { name: 'Page actions', exact: true }).click()
    await page.getByRole('menuitem', { name: /^Show in graph/ }).click()

    await expect(page.locator('[data-testid="graph-svg"]')).toBeVisible()
    await expect(page.getByTestId('local-graph-toggle')).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByTestId('local-graph-seed-label')).toHaveText(
      'Showing neighbors of "Getting Started"',
    )
    const nodeGroups = page.locator('[data-testid="graph-view"] svg g.node')
    await expect(nodeGroups.filter({ hasText: 'Getting Started' })).toHaveCount(1)
    await expect(nodeGroups.filter({ hasText: 'Quick Notes' })).toHaveCount(1)
    await expect(nodeGroups).toHaveCount(2)
  })

  test('graph view shows the graph container with data-testid', async ({ page }) => {
    await navigateToView(page, 'Graph')

    // The graph-view wrapper should appear once loading completes
    await expect(page.locator('[data-testid="graph-view"]')).toBeVisible()

    // SVG inside the container should have the accessible role
    const svg = page.locator('[data-testid="graph-svg"]')
    await expect(svg).toBeVisible()
  })

  test('graph view eventually renders after loading', async ({ page }) => {
    await navigateToView(page, 'Graph')

    // The graph should eventually render — SVG becomes visible
    await expect(page.locator('[data-testid="graph-svg"]')).toBeVisible()

    // And it should contain node groups (seed data has pages)
    const nodeGroups = page.locator('[data-testid="graph-view"] svg g.node')
    await expect(nodeGroups.first()).toBeVisible()
    const count = await nodeGroups.count()
    expect(count).toBeGreaterThanOrEqual(2) // At least 2 seed pages visible as nodes
  })

  // ---------------------------------------------------------------------
  // Filter bar — `GraphFilterBar` narrows the rendered node set.
  //
  // No "content match" filter test: there is no content/full-text dimension
  // in `GraphFilter` (`src/lib/graph-filters.ts` — only `tag` /
  // `status` / `priority` / `hasDueDate` / `hasScheduledDate` /
  // `hasBacklinks` / `excludeTemplates` / `excludeJournal`) or in
  // `GraphFilterBar.tsx` to drive.
  // docs/features/graph.md previously advertised a "by content match" filter
  // that never existed; that drift was corrected to describe the
  // real filter surface, so there is nothing left for this spec to cover.
  //
  // Seed data (`src/lib/tauri-mock/seed.ts`) has exactly one templated page,
  // "Meeting Notes Template" (`PAGE_TMPL_MEETING`, flagged via the
  // `template` block property), among the 6 canonical seed pages. It's the
  // only dimension in `src/lib/graph-filters.ts` that's satisfiable against
  // the DEFAULT seed with no `seedFacetPage` / `tagIds` plumbing: the
  // `tag` dimension only matches PAGE-level tags (`blockTags.get(pageId)`),
  // and the canonical seed's `work`/`personal` tags live on child blocks,
  // not the page blocks themselves — so `excludeTemplates` is the
  // deterministic, zero-extra-seed choice for exercising "the filter
  // narrows the node set" end to end.
  // ---------------------------------------------------------------------
  test('the "Exclude templates" filter removes the template page node', async ({ page }) => {
    await navigateToView(page, 'Graph')
    await expect(page.locator('[data-testid="graph-svg"]')).toBeVisible()

    const nodeGroups = page.locator('[data-testid="graph-view"] svg g.node')
    await expect(nodeGroups.first()).toBeVisible()
    // Drop the default journal filter so the counts are about templates alone.
    await page.getByRole('button', { name: 'Clear all' }).click()
    await expect(nodeGroups.filter({ hasText: localDateStr(new Date()) })).toHaveCount(1)
    const before = await nodeGroups.count()

    const templateNode = nodeGroups.filter({ hasText: 'Meeting Notes Template' })
    await expect(templateNode).toHaveCount(1)

    await pickFilterRow(page, 'Exclude templates')

    // The template page's node disappears and the total node count drops by
    // exactly one — a broken filter would either change nothing (matcher
    // bug) or over-remove (wrong predicate wiring).
    await expect(templateNode).toHaveCount(0)
    await expect.poll(() => nodeGroups.count()).toBe(before - 1)
    await expect(page.getByTestId('graph-filter-count')).toHaveText(
      `Showing ${before - 1} of ${before} pages`,
    )

    // Clearing the filter restores the template node.
    await page.getByRole('button', { name: 'Clear all' }).click()
    await expect(templateNode).toHaveCount(1)
    await expect.poll(() => nodeGroups.count()).toBe(before)
  })

  test('journal pages are filtered out by default; removing the pill persists (#5370)', async ({
    page,
  }) => {
    await navigateToView(page, 'Graph')
    await expect(page.locator('[data-testid="graph-svg"]')).toBeVisible()

    const nodeGroups = page.locator('[data-testid="graph-view"] svg g.node')
    const journalNode = nodeGroups.filter({ hasText: localDateStr(new Date()) })
    const pill = page.getByRole('group', { name: 'Exclude journal pages' })
    await expect(nodeGroups.filter({ hasText: 'Getting Started' })).toHaveCount(1)
    await expect(pill).toBeVisible()
    await expect(journalNode).toHaveCount(0)

    await page.getByRole('button', { name: 'Remove Exclude journal pages filter' }).click()
    await expect(pill).toHaveCount(0)
    await expect(journalNode).toHaveCount(1)

    await page.reload()
    await expect(page.getByRole('button', { name: 'Journal', exact: true })).toBeVisible()
    await navigateToView(page, 'Graph')
    await expect(nodeGroups.filter({ hasText: 'Getting Started' })).toHaveCount(1)
    await expect(journalNode).toHaveCount(1)
    await expect(pill).toHaveCount(0)
  })

  // ---------------------------------------------------------------------
  // Zoom / pan — `useGraphZoom` (`src/lib/graph-sim-helpers.ts`)
  // wires a d3-zoom behavior to the `<svg>`; the transform it computes is
  // applied to the FIRST `<g>` child (`g.attr('transform', event.transform)`
  // in `setupZoomBehavior`). That `<g transform="...">` attribute is the
  // observable surface for both the on-screen zoom buttons and native
  // wheel/drag input.
  // ---------------------------------------------------------------------
  function parseScale(transform: string | null): number | null {
    const m = transform ? /scale\(([\d.e-]+)\)/.exec(transform) : null
    return m?.[1] ? Number(m[1]) : null
  }

  function parseTranslate(transform: string | null): [number, number] {
    const m = /translate\(([-\d.e]+),([-\d.e]+)\)/.exec(transform ?? '')
    return [Number(m?.[1]), Number(m?.[2])]
  }

  /**
   * A test about zooming, not layout: under reduced motion the layout is shown
   * already at rest, so the test does not sit through its animated settle.
   */
  function settleAtOnce(page: Page): Promise<void> {
    return page.emulateMedia({ reducedMotion: 'reduce' })
  }

  /**
   * The layout is fitted at its first frame, and again when it settles. Waits
   * for the nodes to hold still as well as the view, so a test zooms from the
   * second fit.
   */
  async function fittedTransform(page: Page): Promise<string> {
    const g = page.locator('[data-testid="graph-svg"] > g').first()
    let last: (string | null)[] = []
    await expect
      .poll(
        async () => {
          const now = await g.evaluate((el) =>
            [el, ...el.querySelectorAll('g.node')].map((e) => e.getAttribute('transform')),
          )
          const still = now[0] !== null && now.join() === last.join()
          last = now
          return still
        },
        { intervals: [100], timeout: 30_000 },
      )
      .toBe(true)
    return last[0] ?? ''
  }

  /** The labels of the nodes whose disc is not wholly inside the canvas. */
  function nodesOutsideView(page: Page): Promise<string[]> {
    return page.getByTestId('graph-svg').evaluate((svg) => {
      const canvas = svg.getBoundingClientRect()
      return Array.from(svg.querySelectorAll('g.node'))
        .filter((g) => {
          const disc = g.querySelector('circle:not(.hit-area)')?.getBoundingClientRect()
          return (
            !disc ||
            disc.left < canvas.left ||
            disc.top < canvas.top ||
            disc.right > canvas.right ||
            disc.bottom > canvas.bottom
          )
        })
        .map((g) => g.getAttribute('aria-label') ?? '')
    })
  }

  /**
   * Three hubs with twenty linked pages each, a chain and some unlinked pages:
   * on a small window, a graph that does not fit the canvas at zoom 1.
   */
  async function seedLinkedPages(page: Page): Promise<void> {
    const range = (n: number): number[] => Array.from({ length: n }, (_, i) => i)
    // In one write: a page at a time, the seed is most of what these tests take.
    const specs: object[] = []
    /** A page titled `title`, on it a link to page `to`; returns its id. */
    const add = (title: string, to?: string): string => {
      const [id, blockId] = orderedIds(2) as [string, string]
      specs.push({
        blockId: id,
        blockType: 'page',
        content: title,
        parentId: null,
        position: null,
        typedProperties: { space: { value_ref: SEED_IDS.SPACE_PERSONAL } },
      })
      if (to !== undefined) {
        const content = `see [[${to}]]`
        specs.push({ blockId, blockType: 'content', content, parentId: id, position: null })
      }
      return id
    }
    for (const hub of ['North', 'South', 'East']) {
      const hubId = add(`${hub} hub`)
      for (const i of range(20)) add(`${hub} ${i}`, hubId)
    }
    let previous: string | undefined
    for (const i of range(10)) previous = add(`Chain ${i}`, previous)
    for (const i of range(15)) add(`Loose ${i}`)
    await ipc(page, 'create_blocks_batch', { specs })
    // The seed's late `blocks:changed` refetches the graph, which lays its nodes out again
    // after the first settle's fit; under reduced motion nothing fits them again.
    await settleBackend(page)
  }

  for (const reducedMotion of ['no-preference', 'reduce'] as const) {
    test(`after the first settle every node is in view, and Fit to view returns there (reduced motion: ${reducedMotion}) (#5432)`, async ({
      page,
    }) => {
      await page.emulateMedia({ reducedMotion })
      await page.setViewportSize({ width: 900, height: 450 })
      await seedLinkedPages(page)
      await navigateToView(page, 'Graph')
      await expect(page.locator('[data-testid="graph-view"] svg g.node').first()).toBeVisible()
      const g = page.locator('[data-testid="graph-svg"] > g').first()

      const fitted = await fittedTransform(page)
      expect(await nodesOutsideView(page)).toEqual([])

      // Wander off by zooming in around the centre: two steps, since the fit's padding absorbs
      // one on a canvas this small. Not a canvas drag: at this tablet width the zoom controls
      // can sit in the bottom-left corner.
      const fittedScale = parseScale(fitted) ?? Number.NaN
      for (const step of [1.3, 1.69]) {
        await page.getByRole('button', { name: /^Zoom in/ }).click()
        await expect
          .poll(async () => parseScale(await g.getAttribute('transform')))
          .toBeCloseTo(fittedScale * step, 3)
      }
      await expect.poll(async () => (await nodesOutsideView(page)).length).toBeGreaterThan(0)

      await page.getByRole('button', { name: /^Fit to view/ }).click()
      await expect(g).toHaveAttribute('transform', fitted)
      // The discs' screen boxes follow the attribute on the next frame.
      await expect.poll(() => nodesOutsideView(page)).toEqual([])
    })
  }

  for (const reducedMotion of ['no-preference', 'reduce'] as const) {
    for (const [change, from, to] of [
      ['narrower', 1600, 800],
      ['wider', 800, 1600],
    ] as const) {
      test(`a fitted graph is fitted again when the window gets ${change}, and back (reduced motion: ${reducedMotion}) (#8028)`, async ({
        page,
      }) => {
        await page.emulateMedia({ reducedMotion })
        await page.setViewportSize({ width: from, height: 700 })
        await seedLinkedPages(page)
        await navigateToView(page, 'Graph')
        await expect(page.locator('[data-testid="graph-view"] svg g.node')).toHaveCount(93)
        const before = parseScale(await fittedTransform(page)) ?? Number.NaN

        // The layout settles for the new size before the fit, so the view holds still until then.
        const g = page.locator('[data-testid="graph-svg"] > g').first()
        const grows = async (since: number) =>
          Math.sign((parseScale(await g.getAttribute('transform')) ?? since) - since)
        await page.setViewportSize({ width: to, height: 700 })
        await expect.poll(() => grows(before)).toBe(Math.sign(to - from))
        const after = parseScale(await fittedTransform(page)) ?? Number.NaN
        expect(await nodesOutsideView(page)).toEqual([])

        // And once more on the way back: a fit is owed for every change.
        await page.setViewportSize({ width: from, height: 700 })
        await expect.poll(() => grows(after)).toBe(Math.sign(from - to))
        await fittedTransform(page)
        expect(await nodesOutsideView(page)).toEqual([])
      })
    }
  }

  test('a zoomed graph keeps its zoom, and what was in the middle, when the window changes size (#8028)', async ({
    page,
  }) => {
    await settleAtOnce(page)
    await page.setViewportSize({ width: 1600, height: 900 })
    await navigateToView(page, 'Graph')
    await expect(page.locator('[data-testid="graph-view"] svg g.node').first()).toBeVisible()
    await fittedTransform(page)
    const g = page.locator('[data-testid="graph-svg"] > g').first()
    for (let i = 0; i < 3; i++) {
      const was = await g.getAttribute('transform')
      await page.getByRole('button', { name: /^Zoom in/ }).click()
      await expect.poll(() => g.getAttribute('transform')).not.toBe(was)
    }
    // The zoom steps kept the middle of the layout, the nodes' mean, at the middle of the canvas.
    const offCentre = () =>
      page.getByTestId('graph-svg').evaluate((svg) => {
        const view = svg.getBoundingClientRect()
        const at = [...svg.querySelectorAll('g.node > circle.hit-area')].map((c) =>
          c.getBoundingClientRect(),
        )
        const mean = (of: (r: DOMRect) => number) => at.reduce((a, r) => a + of(r), 0) / at.length
        return [
          mean((r) => r.x + r.width / 2) - (view.x + view.width / 2),
          mean((r) => r.y + r.height / 2) - (view.y + view.height / 2),
        ]
      })
    const zoomed = parseScale(await fittedTransform(page))
    const [beforeX, beforeY] = await offCentre()

    await page.setViewportSize({ width: 1000, height: 700 })

    expect(parseScale(await fittedTransform(page))).toBe(zoomed)
    const [afterX, afterY] = await offCentre()
    expect(Math.abs((afterX ?? Number.NaN) - (beforeX ?? 0))).toBeLessThan(2)
    expect(Math.abs((afterY ?? Number.NaN) - (beforeY ?? 0))).toBeLessThan(2)
  })

  test('the zoom in/out/fit buttons change the graph transform scale', async ({ page }) => {
    await settleAtOnce(page)
    await navigateToView(page, 'Graph')
    await expect(page.locator('[data-testid="graph-svg"]')).toBeVisible()
    await expect(page.locator('[data-testid="graph-view"] svg g.node').first()).toBeVisible()

    const g = page.locator('[data-testid="graph-svg"] > g').first()
    const fitted = await fittedTransform(page)
    const fittedScale = parseScale(fitted) ?? Number.NaN

    await page.getByRole('button', { name: /^Zoom in/ }).click()
    // ZOOM_STEP is 1.3 (`src/lib/graph-sim-helpers.ts`); poll until the
    // transform lands.
    await expect
      .poll(async () => parseScale(await g.getAttribute('transform')))
      .toBeCloseTo(fittedScale * 1.3, 3)

    await page.getByRole('button', { name: /^Zoom out/ }).click()
    await expect
      .poll(async () => parseScale(await g.getAttribute('transform')))
      .toBeCloseTo(fittedScale, 3)

    await page.getByRole('button', { name: /^Zoom out/ }).click()
    await expect
      .poll(async () => parseScale(await g.getAttribute('transform')))
      .toBeCloseTo(fittedScale / 1.3, 3)

    await page.getByRole('button', { name: /^Fit to view/ }).click()
    await expect(g).toHaveAttribute('transform', fitted)
  })

  // The reduced-motion reset gives every element a transition duration; on the
  // canvas that eased the zoom and the label size for a frame.
  test('under reduced motion a zoom step draws the canvas and its labels at the new zoom at once', async ({
    page,
  }) => {
    await settleAtOnce(page)
    await navigateToView(page, 'Graph')
    await expect(page.locator('[data-testid="graph-view"] svg g.node').first()).toBeVisible()
    await fittedTransform(page)

    // What the browser draws the moment the zoom writes the new transform.
    const drawn = await page.getByTestId('graph-svg').evaluate(
      (svg) =>
        new Promise<number[]>((resolve) => {
          const g = svg.querySelector(':scope > g') as SVGGElement
          const layer = g.querySelector('g.nodes-layer') as SVGGElement
          const label = layer.querySelector('text') as SVGTextElement
          new MutationObserver((_, observer) => {
            observer.disconnect()
            const scale = g.transform.baseVal.consolidate()?.matrix.a ?? Number.NaN
            resolve([
              new DOMMatrixReadOnly(getComputedStyle(g).transform).a / scale,
              Number.parseFloat(getComputedStyle(label).fontSize) /
                Number(layer.getAttribute('font-size')),
            ])
          }).observe(g, { attributes: true, attributeFilter: ['transform'] })
          const zoomIn = svg
            .closest('[data-testid="graph-view"]')
            ?.querySelector<HTMLButtonElement>('button[aria-label^="Zoom in"]')
          zoomIn?.click()
        }),
    )

    expect(drawn[0]).toBeCloseTo(1, 3)
    expect(drawn[1]).toBeCloseTo(1, 3)
  })

  test('wheel-zoom over the canvas changes the graph transform scale', async ({ page }) => {
    await settleAtOnce(page)
    await navigateToView(page, 'Graph')
    const svg = page.locator('[data-testid="graph-svg"]')
    await expect(svg).toBeVisible()
    await expect(page.locator('[data-testid="graph-view"] svg g.node').first()).toBeVisible()

    const g = page.locator('[data-testid="graph-svg"] > g').first()
    const before = await fittedTransform(page)

    await svg.hover()
    // Negative deltaY == scroll up == zoom in (d3-zoom's default wheel
    // handler; `setupZoomBehavior` applies no custom filter/wheelDelta).
    await page.mouse.wheel(0, -100)

    await expect.poll(() => g.getAttribute('transform')).not.toBe(before)
    const after = parseScale(await g.getAttribute('transform'))
    expect(after).not.toBeNull()
    expect(after as number).toBeGreaterThan(parseScale(before) ?? Number.NaN)
  })

  // A trackpad pinch arrives as Ctrl + wheel in small steps; one notch of a mouse wheel is a
  // single step of 100, which took the zoom from 100 % to its end.
  test('a wheel notch with Ctrl zooms one step, and a pinch keeps its own (#8028)', async ({
    page,
  }) => {
    await settleAtOnce(page)
    await navigateToView(page, 'Graph')
    await expect(page.locator('[data-testid="graph-view"] svg g.node').first()).toBeVisible()
    const g = page.locator('[data-testid="graph-svg"] > g').first()
    const from = parseScale(await fittedTransform(page)) ?? Number.NaN
    const zoomed = async () => (parseScale(await g.getAttribute('transform')) ?? Number.NaN) / from

    await page.getByTestId('graph-svg').hover()
    await page.keyboard.down('Control')
    await page.mouse.wheel(0, 5)
    await expect.poll(zoomed).toBeCloseTo(2 ** -0.1, 3)
    await page.mouse.wheel(0, 100)
    await page.keyboard.up('Control')
    await expect.poll(zoomed).toBeCloseTo(2 ** -0.35, 3)
  })

  test('dragging empty canvas pans the graph transform', async ({ page }) => {
    await settleAtOnce(page)
    await navigateToView(page, 'Graph')
    const svg = page.locator('[data-testid="graph-svg"]')
    await expect(svg).toBeVisible()
    await expect(page.locator('[data-testid="graph-view"] svg g.node').first()).toBeVisible()

    const g = page.locator('[data-testid="graph-svg"] > g').first()
    const before = await fittedTransform(page)

    const svgBox = await svg.boundingBox()
    if (!svgBox) throw new Error('graph svg has no bounding box')
    // Bottom-left corner: clear of the bottom-right zoom cluster (`absolute
    // bottom-3 right-3`) and — for this small seed graph — the force-simulated
    // nodes, which settle away from the edges.
    const startX = svgBox.x + 20
    const startY = svgBox.y + svgBox.height - 20

    await page.mouse.move(startX, startY)
    await page.mouse.down()
    for (let i = 1; i <= 10; i++) {
      await page.mouse.move(startX + 6 * i, startY - 4 * i)
    }
    await page.mouse.up()

    await expect.poll(() => g.getAttribute('transform')).not.toBe(before)
    const [beforeX, beforeY] = parseTranslate(before)
    const [afterX, afterY] = parseTranslate(await g.getAttribute('transform'))
    // Dragged right+up -> the translate moves right and up.
    expect(afterX).toBeGreaterThan(beforeX)
    expect(afterY).toBeLessThan(beforeY)
  })

  // ---------------------------------------------------------------------
  // Visual encoding: edges are faint hairlines at every zoom,
  // a node's size follows its link count, and the page open in the active
  // tab carries the one accent.
  // ---------------------------------------------------------------------
  test('edges stay a 1 px hairline on screen as the view zooms in (#5428)', async ({ page }) => {
    await settleAtOnce(page)
    await navigateToView(page, 'Graph')
    const edges = page.locator('[data-testid="graph-view"] svg line')
    await expect(edges.first()).toBeVisible()
    const g = page.locator('[data-testid="graph-svg"] > g').first()

    // A non-scaling stroke keeps its width on screen; any other stroke is
    // scaled by the zoom transform on its way there.
    const onScreen = () =>
      edges.evaluateAll((lines) =>
        lines.map((line) => {
          const style = getComputedStyle(line)
          const ctm = (line as SVGGraphicsElement).getScreenCTM()
          const scale = ctm ? Math.hypot(ctm.a, ctm.b) : Number.NaN
          const width = Number.parseFloat(style.strokeWidth)
          const nonScaling = style.getPropertyValue('vector-effect') === 'non-scaling-stroke'
          return { scale, width: nonScaling ? width : width * scale }
        }),
      )

    const fittedScale = parseScale(await fittedTransform(page)) ?? Number.NaN
    const before = await onScreen()
    for (const step of [1.3, 1.69]) {
      await page.getByRole('button', { name: /^Zoom in/ }).click()
      await expect
        .poll(async () => parseScale(await g.getAttribute('transform')))
        .toBeCloseTo(fittedScale * step, 3)
    }
    const after = await onScreen()

    expect(before.length).toBeGreaterThan(0)
    expect(after).toHaveLength(before.length)
    expect((after[0]?.scale ?? 0) / (before[0]?.scale ?? 1)).toBeCloseTo(1.69, 2)
    expect([...before, ...after].map((edge) => edge.width)).toEqual(
      [...before, ...after].map(() => 1),
    )
  })

  test('a linked page draws a larger node than an unlinked one (#5429)', async ({ page }) => {
    await navigateToView(page, 'Graph')
    const nodeGroups = page.locator('[data-testid="graph-view"] svg g.node')
    const radius = async (title: string) =>
      Number(
        await nodeGroups
          .filter({ hasText: title })
          .locator('circle:not(.hit-area)')
          .getAttribute('r'),
      )

    // Getting Started and Quick Notes link to each other; Projects links nowhere.
    await expect(nodeGroups.filter({ hasText: 'Getting Started' })).toHaveCount(1)
    await expect(nodeGroups.filter({ hasText: 'Projects' })).toHaveCount(1)
    expect(await radius('Getting Started')).toBeGreaterThan(await radius('Projects'))
  })

  test('the page open in the active tab carries the accent (#5429)', async ({ page }) => {
    const current = page.locator('[data-testid="graph-view"] svg g.node[aria-current="page"]')

    /** Each node's painted fill, and the two graph tokens as the browser resolves them. */
    const fills = () =>
      page.getByTestId('graph-svg').evaluate((svg) => {
        const resolve = (token: string) => {
          const probe = document.createElementNS('http://www.w3.org/2000/svg', 'circle')
          probe.setAttribute('fill', `var(${token})`)
          svg.append(probe)
          const fill = getComputedStyle(probe).fill
          probe.remove()
          return fill
        }
        const nodes = Array.from(svg.querySelectorAll('g.node')).map((g) => {
          const dot = g.querySelector('circle:not(.hit-area)')
          return [g.getAttribute('aria-label'), dot ? getComputedStyle(dot).fill : 'missing']
        })
        return {
          accent: resolve('--graph-accent'),
          neutral: resolve('--graph-node'),
          nodes: Object.fromEntries(nodes) as Record<string, string>,
        }
      })

    for (const [open, other] of [
      ['Quick Notes', 'Getting Started'],
      ['Getting Started', 'Quick Notes'],
    ] as const) {
      await openPage(page, open)
      await navigateToView(page, 'Graph')
      await expect(current).toHaveCount(1)
      await expect(current).toHaveAttribute('aria-label', open)

      const { accent, neutral, nodes } = await fills()
      expect(accent).not.toBe(neutral)
      expect(nodes[open]).toBe(accent)
      expect(nodes[other]).toBe(neutral)
      expect(Object.values(nodes).filter((fill) => fill === accent)).toHaveLength(1)
    }
  })

  test('a journal page draws in its own tone, apart from the other pages (#7040)', async ({
    page,
  }) => {
    await navigateToView(page, 'Graph')
    const nodeGroups = page.locator('[data-testid="graph-view"] svg g.node')
    await expect(nodeGroups.filter({ hasText: 'Getting Started' })).toHaveCount(1)
    await page.getByRole('button', { name: 'Remove Exclude journal pages filter' }).click()
    const journal = page.getByRole('option', { name: localDateStr(new Date()), exact: true })
    await expect(journal).toHaveCount(1)
    await expect(journal).not.toHaveAttribute('aria-current', 'page')

    const fill = (name: string) =>
      page
        .getByRole('option', { name, exact: true })
        .locator('circle:not(.hit-area)')
        .evaluate((dot) => getComputedStyle(dot).fill)
    expect(await fill(localDateStr(new Date()))).not.toBe(await fill('Getting Started'))
  })

  // ---------------------------------------------------------------------
  // Labels: one size on screen at every zoom, never overlapping, and
  // the hovered node's neighbourhood always labelled.
  // ---------------------------------------------------------------------
  interface LabelBox {
    label: string
    left: number
    right: number
    top: number
    bottom: number
  }

  /** The screen box of every label on show. */
  function visibleLabelBoxes(page: Page): Promise<LabelBox[]> {
    return page.getByTestId('graph-svg').evaluate((svg) =>
      Array.from(svg.querySelectorAll('g.node > text'))
        .filter((text) => getComputedStyle(text).display !== 'none')
        .map((text) => {
          const { left, right, top, bottom } = text.getBoundingClientRect()
          return { label: text.textContent ?? '', left, right, top, bottom }
        }),
    )
  }

  function overlappingPairs(boxes: LabelBox[]): string[] {
    return boxes.flatMap((a, i) =>
      boxes
        .slice(i + 1)
        .filter((b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom)
        .map((b) => `${a.label} / ${b.label}`),
    )
  }

  test('after the first settle no two visible labels overlap (#5430)', async ({ page }) => {
    await navigateToView(page, 'Graph')
    await expect(page.locator('[data-testid="graph-view"] svg g.node').first()).toBeVisible()
    await fittedTransform(page)

    const boxes = await visibleLabelBoxes(page)
    expect(boxes.length).toBeGreaterThan(1)
    expect(overlappingPairs(boxes)).toEqual([])
  })

  test('a label is the same height on screen at three zoom levels (#5430)', async ({ page }) => {
    await settleAtOnce(page)
    // The selected node is always labelled, so its label shows at every zoom.
    const { nodeGroup, dot } = await gettingStartedNode(page)
    const g = page.locator('[data-testid="graph-svg"] > g').first()
    const fittedScale = parseScale(await fittedTransform(page)) ?? Number.NaN
    await dot.click()
    await expect(nodeGroup).toHaveAttribute('aria-selected', 'true')
    const label = nodeGroup.locator('text')
    const height = async () => (await label.boundingBox())?.height ?? Number.NaN
    const zoom = async (button: 'in' | 'out', step: number) => {
      await page.getByRole('button', { name: new RegExp(`^Zoom ${button}`) }).click()
      await expect
        .poll(async () => parseScale(await g.getAttribute('transform')))
        .toBeCloseTo(fittedScale * step, 3)
    }

    const heights = [await height()]
    await zoom('in', 1.3)
    await zoom('in', 1.69)
    heights.push(await height())
    for (const step of [1.3, 1, 1 / 1.3, 1 / 1.69]) await zoom('out', step)
    heights.push(await height())

    expect(heights[0]).toBeGreaterThan(10)
    expect(Math.max(...heights) - Math.min(...heights)).toBeLessThan(1)
  })

  test('hovering a node labels it and every neighbour (#5430)', async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 450 })
    await seedLinkedPages(page)
    await navigateToView(page, 'Graph')
    await expect(page.locator('[data-testid="graph-view"] svg g.node').first()).toBeVisible()
    await fittedTransform(page)

    const north = Array.from({ length: 20 }, (_, i) => `North ${i}`)
    const labelOf = (name: string) =>
      page.getByRole('option', { name, exact: true }).locator('text')
    const hidden = async () => {
      const shown = await Promise.all(north.map((name) => labelOf(name).isVisible()))
      return north.filter((_, i) => !shown[i])
    }
    expect((await hidden()).length).toBeGreaterThan(0)

    await page
      .getByRole('option', { name: 'North hub', exact: true })
      .locator('circle:not(.hit-area)')
      .hover()

    await expect(labelOf('North hub')).toBeVisible()
    await expect.poll(hidden).toEqual([])
  })
})

// On a phone the controls are a plain row above the canvas, not a box
// inside it, and the canvas ends above the bottom bar.
test.describe('Graph view on a phone @graph @mobile', () => {
  const phone = devices['Pixel 7']
  test.use({
    viewport: { width: 412, height: 915 },
    hasTouch: phone.hasTouch,
    isMobile: phone.isMobile,
    userAgent: phone.userAgent,
  })

  test('the row of controls sits above the canvas, unboxed, and the canvas ends above the bottom bar', async ({
    page,
  }) => {
    test.slow()
    await waitForBoot(page)
    await navigateToView(page, 'Graph')
    await expect(page.locator('[data-testid="graph-view"] svg g.node').first()).toBeVisible()
    await expect(page.getByTestId('phone-nav-bar')).toBeVisible()

    const box = async (testId: string) => {
      const b = await page.getByTestId(testId).boundingBox()
      if (!b) throw new Error(`${testId} has no box`)
      return b
    }
    const canvas = await box('graph-view')
    const controls = await box('graph-tag-filter')
    expect(controls.y + controls.height).toBeLessThanOrEqual(canvas.y)
    for (const testId of ['graph-tag-filter', 'local-graph-control']) {
      await expect(page.getByTestId(testId)).toHaveCSS('border-top-width', '0px')
    }

    expect(canvas.y + canvas.height).toBeLessThanOrEqual((await box('phone-nav-bar')).y)
  })
})
