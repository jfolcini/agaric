// @real-backend
import type { Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  centerOf,
  expect,
  fingerTap,
  ipc,
  navigateToView,
  openPage,
  pickFilterRow,
  renderedFrame,
  test,
  waitForBoot,
  withTouch,
} from './helpers'

/**
 * Graph view happy paths: the filter pills, the local graph, and the
 * keyboard model. Every assertion reads the graph's own DOM (the `g.node`
 * options and their `aria-label`, the live region, the page that opens), so
 * the in-memory mock can show each one failing.
 */

const NODES = '[data-testid="graph-view"] svg g.node'

/** The seed's non-journal pages (`src/lib/tauri-mock/seed.ts`): the graph's default node set. */
const SEED_PAGES = [
  'Getting Started',
  'Meeting Notes Template',
  'Meetings',
  'Projects',
  'Quick Notes',
]

/** `SEED_IDS` in `src/lib/tauri-mock/seed.ts`. */
const PAGE_GETTING_STARTED = SEED_IDS.PAGE_GETTING_STARTED
const PAGE_QUICK_NOTES = SEED_IDS.PAGE_QUICK_NOTES
const PAGE_PROJECTS = SEED_IDS.PAGE_PROJECTS
const PAGE_MEETINGS = SEED_IDS.PAGE_MEETINGS
const TAG_IDEA = SEED_IDS.TAG_IDEA

function nodeLabels(page: Page): Promise<string[]> {
  return page
    .locator(NODES)
    .evaluateAll((groups) => groups.map((g) => g.getAttribute('aria-label') ?? '').toSorted())
}

function node(page: Page, label: string) {
  return page.getByRole('option', { name: label, exact: true })
}

function dot(page: Page, label: string) {
  return node(page, label).locator('circle:not(.hit-area)')
}

async function openGraph(page: Page): Promise<void> {
  await navigateToView(page, 'Graph')
  await expect(page.locator(NODES).first()).toBeVisible()
}

/** A page in the Personal space whose one block links to `linkTo`. */
async function seedLinkingPage(page: Page, title: string, linkTo: string): Promise<string> {
  const id = (await ipc(page, 'create_page_in_space', {
    parentId: null,
    content: title,
    spaceId: SEED_IDS.SPACE_PERSONAL,
  })) as string
  await ipc(page, 'create_blocks_batch', {
    specs: [{ blockType: 'content', content: `see [[${linkTo}]]`, parentId: id, position: null }],
  })
  return id
}

/** Add filter › `filter`, and the answer or the value its form asks for. */
async function addFilter(
  page: Page,
  filter: string,
  { value, checkbox }: { value?: string | undefined; checkbox?: string | undefined } = {},
): Promise<void> {
  const form = await pickFilterRow(page, filter)
  if (value !== undefined) await form.getByRole('button', { name: value, exact: true }).click()
  if (checkbox !== undefined) {
    await form.getByRole('checkbox', { name: checkbox, exact: true }).check()
    await form.getByRole('button', { name: 'Add', exact: true }).click()
  }
}

/** The canvas transform once the first settle's fit has landed and holds still. */
async function settledTransform(page: Page): Promise<string> {
  const g = page.locator('[data-testid="graph-svg"] > g').first()
  let last: string | null = null
  await expect
    .poll(
      async () => {
        const now = await g.getAttribute('transform')
        const still = now !== null && now === last
        last = now
        return still
      },
      { intervals: [100] },
    )
    .toBe(true)
  return last ?? ''
}

/** The nodes drawn to the right of `label` on screen: where ArrowRight may go from it. */
function labelsRightOf(page: Page, label: string): Promise<string[]> {
  return page.getByTestId('graph-svg').evaluate((svg, from) => {
    const centreX = (g: Element) => {
      const box = g.querySelector('circle:not(.hit-area)')?.getBoundingClientRect()
      return box ? box.x + box.width / 2 : Number.NaN
    }
    const groups = Array.from(svg.querySelectorAll('g.node'))
    const start = groups.find((g) => g.getAttribute('aria-label') === from)
    const x = start ? centreX(start) : Number.NaN
    return groups.filter((g) => centreX(g) > x).map((g) => g.getAttribute('aria-label') ?? '')
  }, label)
}

/** Where each node is in the graph, which a pan or a zoom of the view leaves alone. */
function nodePlaces(page: Page): Promise<(string | null)[]> {
  return page.locator(NODES).evaluateAll((groups) => groups.map((g) => g.getAttribute('transform')))
}

function scaleOf(transform: string | null): number {
  return Number(/scale\(([\d.e-]+)\)/.exec(transform ?? '')?.[1])
}

function focusedLabel(page: Page): Promise<string | null> {
  return page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? null)
}

test.describe('Graph view happy paths @graph', () => {
  // The first render goes through the d3 worker (see graph-view.spec.ts).
  test.slow()

  test('the Tag filter narrows the graph to the pages carrying the tag', async ({ page }) => {
    await waitForBoot(page)
    // The seed tags only child blocks; the graph's tag filter matches page tags.
    await ipc(page, 'add_tag', { blockId: PAGE_PROJECTS, tagId: TAG_IDEA })
    await openGraph(page)
    await expect.poll(() => nodeLabels(page)).toEqual(SEED_PAGES)

    const tags = await pickFilterRow(page, 'Tag')
    await tags.getByRole('option', { name: 'idea', exact: true }).click()
    await tags.getByRole('button', { name: 'Add', exact: true }).click()

    await expect.poll(() => nodeLabels(page)).toEqual(['Projects'])
    await page.getByRole('button', { name: 'Remove Tag: 1 filter' }).click()
    await expect.poll(() => nodeLabels(page)).toEqual(SEED_PAGES)
  })

  test('the Has incoming links filter narrows the graph to the linked pages', async ({ page }) => {
    await waitForBoot(page)
    await openGraph(page)
    await expect.poll(() => nodeLabels(page)).toEqual(SEED_PAGES)

    // The seed links Getting Started <-> Quick Notes and nothing else.
    await addFilter(page, 'Has incoming links', { value: 'Yes' })

    await expect.poll(() => nodeLabels(page)).toEqual(['Getting Started', 'Quick Notes'])
    await page.getByRole('button', { name: 'Remove Has incoming links: Yes filter' }).click()
    await expect.poll(() => nodeLabels(page)).toEqual(SEED_PAGES)
  })

  test('the State, Priority, Has due date and Has scheduled date filters each keep their page', async ({
    page,
  }) => {
    await waitForBoot(page)
    // One task field per page, so each filter keeps exactly one page.
    await ipc(page, 'set_todo_state', { blockId: PAGE_PROJECTS, state: 'TODO' })
    await ipc(page, 'set_priority', { blockId: PAGE_MEETINGS, level: '1' })
    await ipc(page, 'set_due_date', { blockId: PAGE_QUICK_NOTES, date: '2026-07-01' })
    await ipc(page, 'set_scheduled_date', { blockId: PAGE_GETTING_STARTED, date: '2026-06-30' })
    await openGraph(page)
    await expect.poll(() => nodeLabels(page)).toEqual(SEED_PAGES)

    for (const { dimension, value, checkbox, pill, kept } of [
      { dimension: 'State', checkbox: 'TODO', pill: 'State: TODO', kept: 'Projects' },
      { dimension: 'Priority', checkbox: 'High (1)', pill: 'Priority: 1', kept: 'Meetings' },
      { dimension: 'Has due date', value: 'Yes', pill: 'Has due date: Yes', kept: 'Quick Notes' },
      {
        dimension: 'Has scheduled date',
        value: 'Yes',
        pill: 'Has scheduled date: Yes',
        kept: 'Getting Started',
      },
    ]) {
      await addFilter(page, dimension, { value, checkbox })

      await expect.poll(() => nodeLabels(page), { message: pill }).toEqual([kept])
      await page.getByRole('button', { name: `Remove ${pill} filter` }).click()
      await expect.poll(() => nodeLabels(page), { message: `${pill} removed` }).toEqual(SEED_PAGES)
    }
  })

  test('a Yes/No filter keeps the pages each answer names', async ({ page }) => {
    await waitForBoot(page)
    await ipc(page, 'set_due_date', { blockId: PAGE_QUICK_NOTES, date: '2026-07-01' })
    await openGraph(page)
    await expect.poll(() => nodeLabels(page)).toEqual(SEED_PAGES)

    await addFilter(page, 'Has due date', { value: 'No' })
    await expect
      .poll(() => nodeLabels(page))
      .toEqual(SEED_PAGES.filter((title) => title !== 'Quick Notes'))
    await page.getByRole('button', { name: 'Remove Has due date: No filter' }).click()
    await expect.poll(() => nodeLabels(page)).toEqual(SEED_PAGES)

    await addFilter(page, 'Has due date', { value: 'Yes' })
    await expect.poll(() => nodeLabels(page)).toEqual(['Quick Notes'])
    await expect(page.getByRole('group', { name: 'Has due date: Yes' })).toBeVisible()
  })

  test('Exclude journal pages, removed and added back through Add filter, hides the journal again after leaving', async ({
    page,
  }) => {
    await waitForBoot(page)
    const today = await page.evaluate(() => {
      const d = new Date()
      const pad = (n: number) => String(n).padStart(2, '0')
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
    })
    await openGraph(page)
    await expect.poll(() => nodeLabels(page)).toEqual(SEED_PAGES)
    await page.getByRole('button', { name: 'Remove Exclude journal pages filter' }).click()
    await expect.poll(() => nodeLabels(page)).toEqual([...SEED_PAGES, today].toSorted())

    await addFilter(page, 'Exclude journal pages')
    await expect.poll(() => nodeLabels(page)).toEqual(SEED_PAGES)

    await navigateToView(page, 'Journal')
    await openGraph(page)
    await expect(page.getByRole('group', { name: 'Exclude journal pages' })).toBeVisible()
    await expect.poll(() => nodeLabels(page)).toEqual(SEED_PAGES)
  })

  test('the local graph widens with its depth, re-centres on a neighbour and goes back', async ({
    page,
  }) => {
    // At rest at once, so the neighbour's dot holds still for the click.
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await waitForBoot(page)
    // A chain off the seed's Getting Started <-> Quick Notes link, one ring per hop.
    const secondRing = await seedLinkingPage(page, 'Second Ring', PAGE_QUICK_NOTES)
    await seedLinkingPage(page, 'Third Ring', secondRing)
    await openPage(page, 'Getting Started')
    await openGraph(page)

    const seedLabel = page.getByTestId('local-graph-seed-label')
    const oneHop = page.getByRole('radio', { name: '1 hop', exact: true })
    await page.getByRole('button', { name: 'Focus on this page' }).click()
    await expect(seedLabel).toHaveText('Showing neighbors of "Getting Started"')

    await oneHop.click()
    await expect.poll(() => nodeLabels(page)).toEqual(['Getting Started', 'Quick Notes'])
    await page.getByRole('radio', { name: '2 hops', exact: true }).click()
    await expect
      .poll(() => nodeLabels(page))
      .toEqual(['Getting Started', 'Quick Notes', 'Second Ring'])

    await node(page, 'Quick Notes').locator('circle:not(.hit-area)').click()
    await expect(seedLabel).toHaveText('Showing neighbors of "Quick Notes"')
    await expect
      .poll(() => nodeLabels(page))
      .toEqual(['Getting Started', 'Quick Notes', 'Second Ring', 'Third Ring'])

    const back = page.getByRole('button', { name: 'Back to "Getting Started"' })
    await back.click()
    await expect(seedLabel).toHaveText('Showing neighbors of "Getting Started"')
    await expect
      .poll(() => nodeLabels(page))
      .toEqual(['Getting Started', 'Quick Notes', 'Second Ring'])
    await expect(back).toHaveCount(0)

    // The mode and depth are kept: leaving the graph and coming back finds both.
    await oneHop.click()
    await expect.poll(() => nodeLabels(page)).toEqual(['Getting Started', 'Quick Notes'])
    await navigateToView(page, 'Pages')
    await openGraph(page)
    await expect(page.getByRole('button', { name: 'Exit focus' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await expect(oneHop).toHaveAttribute('aria-checked', 'true')
    await expect.poll(() => nodeLabels(page)).toEqual(['Getting Started', 'Quick Notes'])
  })

  test('the local graph says when the filters hide its page', async ({ page }) => {
    await waitForBoot(page)
    await openPage(page, 'Getting Started')
    await openGraph(page)
    await page.getByRole('button', { name: 'Focus on this page' }).click()
    await expect.poll(() => nodeLabels(page)).toEqual(['Getting Started', 'Quick Notes'])

    await addFilter(page, 'Has incoming links', { value: 'No' })

    await expect(page.getByTestId('graph-no-matches')).toHaveText(
      '"Getting Started" is hidden by the active filters',
    )
    await expect(page.locator(NODES)).toHaveCount(0)
  })

  test('the keyboard moves through the nodes, selects one, fits the view and opens it', async ({
    page,
  }) => {
    // At rest at once, so the fit and the arrow's geometry do not move under the keys.
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await waitForBoot(page)
    await openGraph(page)
    const g = page.locator('[data-testid="graph-svg"] > g').first()
    const fitted = await settledTransform(page)

    // The graph is one tab stop, its first node, ringed round its dot and not round its name.
    await page.getByRole('button', { name: 'Why focus is unavailable' }).focus()
    await page.keyboard.press('Tab')
    await expect(node(page, 'Getting Started')).toBeFocused()
    await expect(node(page, 'Getting Started')).toHaveCSS('outline-style', 'none')
    await expect(dot(page, 'Getting Started')).toHaveCSS('stroke-width', '3px')
    await expect(dot(page, 'Quick Notes')).toHaveCSS('stroke', 'none')

    const rightOfStart = await labelsRightOf(page, 'Getting Started')
    expect(rightOfStart.length).toBeGreaterThan(0)
    await page.keyboard.press('ArrowRight')
    await expect.poll(() => focusedLabel(page)).not.toBe('Getting Started')
    expect(rightOfStart).toContain(await focusedLabel(page))

    // Type-ahead: the one node starting with the letter.
    await page.keyboard.press('q')
    await expect(node(page, 'Quick Notes')).toBeFocused()

    await page.keyboard.press(' ')
    await expect(node(page, 'Quick Notes')).toHaveAttribute('aria-selected', 'true')
    await expect(page.locator('#sr-announcer')).toHaveText('Selected "Quick Notes"')

    await page.keyboard.press('=')
    await expect.poll(() => g.getAttribute('transform')).not.toBe(fitted)
    await page.keyboard.press('0')
    await expect(g).toHaveAttribute('transform', fitted)

    await page.keyboard.press('Enter')
    await expect(page.locator('[aria-label="Page title"]')).toHaveText('Quick Notes')
  })
})

test.describe('Graph view under a finger @graph @mobile', () => {
  test.use({ hasTouch: true })

  const view = (page: Page) => page.locator('[data-testid="graph-svg"] > g').first()

  test.beforeEach(async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await waitForBoot(page)
    await openGraph(page)
  })

  // Nodes cover most of a phone's canvas: a finger that dragged them could not move the view.
  test('a finger that lands on a node pans the view and leaves the node in its place', async ({
    page,
  }) => {
    const fitted = await settledTransform(page)
    const places = await nodePlaces(page)
    const from = await centerOf(dot(page, 'Quick Notes'), 'Quick Notes')

    await withTouch(page, async (touch) => {
      await touch.start(from.x, from.y)
      for (let i = 1; i <= 8; i++) await touch.move(from.x + 10 * i, from.y + 5 * i)
      await renderedFrame(page)
      await touch.end()
    })

    await expect.poll(() => view(page).getAttribute('transform')).not.toBe(fitted)
    const to = await centerOf(dot(page, 'Quick Notes'), 'Quick Notes')
    expect([Math.round(to.x - from.x), Math.round(to.y - from.y)]).toEqual([80, 40])
    expect(await nodePlaces(page)).toEqual(places)
  })

  test('two fingers that land on nodes zoom the view', async ({ page }) => {
    const fitted = await settledTransform(page)
    const places = await nodePlaces(page)
    const a = await centerOf(dot(page, 'Quick Notes'), 'Quick Notes')
    const b = await centerOf(dot(page, 'Projects'), 'Projects')
    const apart = (i: number) => ({
      x: b.x + (b.x - a.x) * 0.05 * i,
      y: b.y + (b.y - a.y) * 0.05 * i,
    })

    await withTouch(page, async (touch) => {
      await touch.start(a.x, a.y, b)
      for (let i = 1; i <= 8; i++) await touch.move(a.x, a.y, apart(i))
      await renderedFrame(page)
      await touch.end()
    })

    await expect
      .poll(async () => scaleOf(await view(page).getAttribute('transform')))
      .toBeCloseTo(scaleOf(fitted) * 1.4, 1)
    expect(await nodePlaces(page)).toEqual(places)
  })

  test('a tap selects a node, a tap on empty canvas clears it, and two quick taps open it at the same zoom', async ({
    page,
  }) => {
    const fitted = await settledTransform(page)
    await fingerTap(page, dot(page, 'Quick Notes'))
    await expect(node(page, 'Quick Notes')).toHaveAttribute('aria-selected', 'true')
    const box = await page.getByTestId('graph-svg').boundingBox()
    if (!box) throw new Error('graph svg has no bounding box')
    await page.touchscreen.tap(box.x + 8, box.y + box.height - 8)
    await expect(node(page, 'Quick Notes')).toHaveAttribute('aria-selected', 'false')

    // Within the half second in which the zoom behind the node takes two taps for one gesture.
    const at = await centerOf(dot(page, 'Quick Notes'), 'Quick Notes')
    await page.touchscreen.tap(at.x, at.y)
    await page.touchscreen.tap(at.x, at.y)
    await expect(page.locator('[aria-label="Page title"]')).toHaveText('Quick Notes')
    await page.locator('header').first().getByRole('button', { name: 'Back', exact: true }).click()
    await expect(page.locator(NODES).first()).toBeVisible()
    expect(scaleOf(await settledTransform(page))).toBeCloseTo(scaleOf(fitted), 1)
  })
})
