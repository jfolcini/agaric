import type { Locator, Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  activeMenu,
  expect,
  focusBlock,
  ipc,
  navigateToView,
  openPage,
  runAxe,
  test,
  typeSlashCommand,
  waitForBoot,
} from './helpers'

/**
 * The row of recent pages slides under the top bar as the reader scrolls down and comes back as
 * they scroll up, and the text stands still for both: the row gives its height to the scroller,
 * whose content moves by what was scrolled and by nothing else. Only the reader's own scrolling
 * counts, and the row stays away from a bar of the text's own that stands at the top.
 */

const row = (page: Page): Locator => page.getByTestId('quick-access-bar')
const chip = (page: Page): Locator => row(page).locator('[data-slot="recent-page-chip"]').first()
const main = (page: Page): Locator => page.locator('#main-content')
const bar = (page: Page): Locator => page.locator('[data-slot="sidebar-inset"] > header').first()

/** Gives `parentId` enough lines to scroll in every window used here. */
async function addLines(page: Page, parentId: string): Promise<void> {
  for (let i = 0; i < 60; i++) {
    await ipc(page, 'create_block', {
      blockType: 'content',
      content: `line ${i}`,
      parentId,
      index: null,
      scope: { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL },
    })
  }
}

/** Two pages visited, so the row has one to show, and the second is a long one. */
async function openLongPage(page: Page): Promise<void> {
  await waitForBoot(page)
  await addLines(page, SEED_IDS.PAGE_QUICK_NOTES)
  await openPage(page, 'Getting Started')
  await openPage(page, 'Quick Notes')
  await expect(page.getByText('line 5', { exact: true })).toBeVisible()
  await expect(row(page)).toBeVisible()
}

async function openLongAgenda(page: Page): Promise<void> {
  await waitForBoot(page)
  await openPage(page, 'Quick Notes')
  await page.evaluate(() => {
    const mock = window as unknown as { __addMockAgendaItems: (n: number) => string[] }
    mock.__addMockAgendaItems(60)
  })
  await navigateToView(page, 'Agenda')
}

/**
 * Turns the wheel beside the text, where no list of its own takes it: the reader's own scrolling.
 * Waits until all of it has arrived, or the next turn would start from halfway.
 */
async function wheel(page: Page, dy: number): Promise<void> {
  const box = await main(page).boundingBox()
  if (!box) throw new Error('no scroller')
  await page.mouse.move(box.x + 16, box.y + box.height - 40)
  const to = await main(page).evaluate(
    (el, by) => Math.max(0, Math.min(el.scrollHeight - el.clientHeight, el.scrollTop + by)),
    dy,
  )
  await page.mouse.wheel(0, dy)
  await expect.poll(() => scrollTop(page)).toBeCloseTo(to, 0)
}

const scrollTop = (page: Page): Promise<number> => main(page).evaluate((el) => el.scrollTop)

/** Where `text` would stand with nothing scrolled, and how far the view scrolls. */
function place(text: Locator): Promise<{ y: number; range: number }> {
  return text.evaluate((el) => {
    const scroller = document.getElementById('main-content')
    if (!scroller) throw new Error('no scroller')
    return {
      y: Math.round((el.getBoundingClientRect().top + scroller.scrollTop) * 10) / 10,
      range: scroller.scrollHeight - scroller.clientHeight,
    }
  })
}

/**
 * Over the next half second: the places `text` has, scrolling aside, the most room between
 * what stands over the scroller and where the scroller is cut off, and whether the row slid.
 */
function watch(text: Locator): Promise<{ places: number[]; gap: number; slid: boolean }> {
  return text.evaluate(async (el) => {
    const scroller = document.getElementById('main-content')
    const pane = scroller?.parentElement
    const header = document.querySelector('[data-testid="view-header-outlet"]')
    const over = scroller?.contains(header) ? document.querySelector('[data-recents]') : header
    if (!scroller || !pane || !over) throw new Error('no scroller')
    const places = new Set<number>()
    let gap = 0
    let slid = false
    const end = performance.now() + 500
    while (performance.now() < end) {
      await new Promise(requestAnimationFrame)
      places.add(Math.round((el.getBoundingClientRect().top + scroller.scrollTop) * 10) / 10)
      const cut = pane.getBoundingClientRect().top - over.getBoundingClientRect().bottom
      gap = Math.max(gap, Math.round(Math.abs(cut)))
      slid ||= (pane.parentElement?.getAnimations().length ?? 0) > 0
    }
    return { places: [...places], gap, slid }
  })
}

/** The top of what the reader sees of the scroller. */
function textTop(page: Page): Promise<number> {
  return main(page).evaluate((el) => {
    if (!el.parentElement) throw new Error('no pane')
    return Math.round(el.parentElement.getBoundingClientRect().top)
  })
}

/**
 * What stands above the text: the room between the top bar and the view's header, and between
 * that and the text. A page's header is part of its text.
 */
async function above(page: Page): Promise<{ overHeader: number; overText: number }> {
  const header = await page.getByTestId('view-header-outlet').boundingBox()
  const over = await bar(page).boundingBox()
  if (!header || !over) throw new Error('no header')
  if ((await main(page).getByTestId('view-header-outlet').count()) > 0)
    return { overHeader: (await textTop(page)) - Math.round(over.y + over.height), overText: 0 }
  return {
    overHeader: Math.round(header.y - over.y - over.height),
    overText: (await textTop(page)) - Math.round(header.y + header.height),
  }
}

async function selectLines(page: Page, ...lines: string[]): Promise<void> {
  for (const line of lines)
    await page
      .getByText(line, { exact: true })
      .click({ modifiers: ['ControlOrMeta'], position: { x: 6, y: 6 } })
  await expect(page.getByTestId('batch-toolbar')).toBeVisible()
}

/** Once the row has come or gone. */
async function settled(page: Page): Promise<void> {
  await page
    .locator('[data-slot="sidebar-inset"]')
    .evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)))
}

const VIEWS: { name: string; open: (page: Page) => Promise<Locator> }[] = [
  {
    name: 'a page',
    open: async (page) => {
      await openLongPage(page)
      return page.getByText('line 5', { exact: true })
    },
  },
  {
    name: 'the journal',
    open: async (page) => {
      await waitForBoot(page)
      await addLines(page, SEED_IDS.PAGE_DAILY)
      await openPage(page, 'Quick Notes')
      await navigateToView(page, 'Journal')
      return page.getByText('line 5', { exact: true })
    },
  },
  {
    name: 'the Agenda',
    open: async (page) => {
      await openLongAgenda(page)
      return page.getByTestId('agenda-results-item').first()
    },
  },
]

for (const [width, height] of [
  [1024, 768],
  [1440, 900],
] as const) {
  for (const { name, open } of VIEWS) {
    test(`at ${width} × ${height} the row leaves and returns over ${name}, and the text stands still @pages @journal`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height })
      const text = await open(page)
      await expect(row(page)).toBeVisible()
      const before = await place(text)
      const rowHeight = Math.round((await row(page).boundingBox())?.height ?? 0)
      expect(await above(page)).toEqual({ overHeader: rowHeight, overText: 0 })
      // The view begins below the header, a gutter clear of it.
      const view = await page.getByTestId('view-transition-wrapper').boundingBox()
      expect((view?.y ?? 0) - (await textTop(page))).toBeGreaterThanOrEqual(24)

      const seen = watch(text)
      await wheel(page, 100)
      await expect(row(page)).toBeHidden()
      await expect.poll(() => above(page)).toEqual({ overHeader: 0, overText: 0 })
      // In every frame of the slide.
      expect(await seen).toEqual({ places: [before.y], gap: 0, slid: true })
      const away = await place(text)
      expect(away.y).toBe(before.y)

      await wheel(page, -20)
      await expect(row(page)).toBeVisible()
      await expect.poll(() => above(page)).toEqual({ overHeader: rowHeight, overText: 0 })
      expect(await scrollTop(page)).toBeGreaterThan(rowHeight)
      expect(await place(text)).toEqual(away)
    })
  }
}

// What stands still in the scroller stands clear of the row, and does not follow it.
for (const [name, height, mode, id] of [
  ["the day's tasks", 900, 'Daily view', 'day-tasks'],
  ["the week's overdue tasks", 400, 'Weekly view', 'week-side'],
] as const) {
  test(`${name} keep their place beside the text @journal`, async ({ page }) => {
    await page.setViewportSize({ width: 1680, height })
    await waitForBoot(page)
    await addLines(page, SEED_IDS.PAGE_DAILY)
    await openPage(page, 'Quick Notes')
    await navigateToView(page, 'Journal')
    await page.getByRole('tab', { name: mode }).click()
    const column = page.getByTestId(id)
    await expect(column).toBeVisible()
    const top = async () => (await column.boundingBox())?.y ?? Number.NaN
    await wheel(page, 100)
    await expect(row(page)).toBeHidden()
    const away = await top()
    await wheel(page, -20)
    await expect(row(page)).toBeVisible()
    await expect.poll(top).toBe(away)
    expect(away).toBeGreaterThanOrEqual(await textTop(page))
  })
}

test('the row stays until its own height has scrolled by, and is back at the top @pages', async ({
  page,
}) => {
  await openLongPage(page)
  await wheel(page, 30)
  await expect.poll(() => scrollTop(page)).toBe(30)
  await expect(row(page)).toHaveAttribute('data-recents', 'top')
  await wheel(page, 300)
  await expect(row(page)).toBeHidden()
  // Not the reader's own scroll, and the top all the same.
  await main(page).evaluate((el) => el.scrollTo(0, 0))
  await expect(row(page)).toBeVisible()
})

test('hidden, it is not a stop for Tab; with the keyboard on it, it stays @pages', async ({
  page,
}) => {
  await openLongPage(page)
  const before = await bar(page).getByRole('button').last().elementHandle()
  if (!before) throw new Error('no button in the bar')
  await before.focus()
  await page.keyboard.press('Tab')
  await expect(chip(page)).toBeFocused()

  await wheel(page, 300)
  await expect(row(page)).toHaveAttribute('data-recents', 'down')
  await settled(page)
  await expect(row(page)).toBeVisible()
  await expect(chip(page)).toBeFocused()

  await page.keyboard.press('Shift+Tab')
  await expect(row(page)).toBeHidden()
  await runAxe(page)
  // Past the row, to the page's title, which comes back on the screen for it.
  await page.keyboard.press('Tab')
  await expect(chip(page)).not.toBeFocused()
  await expect(page.locator('#main-content :focus')).toBeInViewport()
})

test('it keeps away from the formatting bar until the top is reached @pages @editor', async ({
  page,
}) => {
  await openLongPage(page)
  await wheel(page, 600)
  await expect(row(page)).toBeHidden()
  await wheel(page, -100)
  await expect(row(page)).toBeVisible()
  // A press on a line that moves is tried again after a scroll, which here reaches the top.
  await settled(page)

  await page.getByText('line 15', { exact: true }).click()
  await expect(page.getByTestId('formatting-toolbar')).toBeVisible()
  await expect(row(page)).toBeHidden()
  // The bar stands right under what is left above the text.
  await expect
    .poll(async () => (await page.getByTestId('formatting-toolbar').boundingBox())?.y)
    .toBeCloseTo(await textTop(page), -1)
  await wheel(page, -100)
  await expect.poll(() => scrollTop(page)).toBe(400)
  await expect(row(page)).toBeHidden()
  await wheel(page, -600)
  await expect(row(page)).toBeVisible()
})

test('at the top the bars of the text stand clear of the row, however little is scrolled @pages @editor', async ({
  page,
}) => {
  await openLongPage(page)
  const clear = async (testId: string) => {
    for (const dy of [12, 12, 10]) {
      await wheel(page, dy)
      await expect(row(page)).toBeVisible()
      const y = (await page.getByTestId(testId).boundingBox())?.y ?? 0
      expect(y, `${testId} at ${await scrollTop(page)}`).toBeGreaterThanOrEqual(
        (await textTop(page)) - 1,
      )
    }
    await wheel(page, -100)
    await expect.poll(() => scrollTop(page)).toBe(0)
  }
  await page.getByText('line 2', { exact: true }).click()
  await expect(page.getByTestId('formatting-toolbar')).toBeVisible()
  await clear('formatting-toolbar')
  await page.keyboard.press('Escape')
  await selectLines(page, 'line 0', 'line 1')
  await clear('batch-toolbar')

  await page.getByRole('button', { name: 'Page actions', exact: true }).click()
  await activeMenu(page).getByRole('menuitem', { name: 'Edit as Markdown', exact: true }).click()
  await expect(page.getByTestId('page-source-toolbar')).toBeVisible()
  await clear('page-source-toolbar')
})

test('it keeps away from the bar of selected blocks as well @pages @editor', async ({ page }) => {
  await openLongPage(page)
  await wheel(page, 300)
  await wheel(page, -20)
  await expect(row(page)).toBeVisible()
  await selectLines(page, 'line 15', 'line 16')
  await expect(row(page)).toBeHidden()
})

test('the row comes and goes with a view without sliding the text @pages', async ({ page }) => {
  await waitForBoot(page)
  // The first page of all: the row has nothing to show until it is left.
  await openPage(page, 'Quick Notes')
  await expect(row(page)).toHaveCount(0)
  const tops = main(page).evaluate(async (el) => {
    const seen = new Set<number>()
    const end = performance.now() + 1500
    while (performance.now() < end) {
      await new Promise(requestAnimationFrame)
      if (document.querySelector('[data-recents]')) seen.add(el.getBoundingClientRect().top)
    }
    return [...seen]
  })
  await navigateToView(page, 'Pages')
  await expect(row(page)).toBeVisible()
  expect(await tops).toHaveLength(1)
})

test('what the app scrolls to the top stands clear of the row @pages', async ({ page }) => {
  await openLongPage(page)
  const line = page.getByText('line 12', { exact: true })
  await line.evaluate((el) => el.scrollIntoView({ block: 'start' }))
  await expect.poll(() => scrollTop(page)).toBeGreaterThan(200)
  await expect(row(page)).toBeVisible()
  expect(Math.abs(((await line.boundingBox())?.y ?? 0) - (await textTop(page)))).toBeLessThan(1)
})

test('a block held near the top scrolls the page up, the row shown or not @pages @editor', async ({
  page,
}) => {
  await openLongPage(page)
  await wheel(page, 700)
  await wheel(page, -20)
  await expect(row(page)).toBeVisible()
  const line = page.getByTestId('sortable-block').filter({ hasText: 'line 22' })
  await line.hover()
  const handle = await line.getByTestId('drag-handle').boundingBox()
  if (!handle) throw new Error('no handle')
  const x = handle.x + handle.width / 2
  await page.mouse.move(x, handle.y + handle.height / 2)
  await page.mouse.down()
  const from = await scrollTop(page)
  await page.mouse.move(x, (await textTop(page)) + 30, { steps: 12 })
  await expect.poll(() => scrollTop(page)).toBeLessThan(from - 100)
  await page.mouse.up()
})

test('the template picker covers the window: a click beside it closes it and nothing else @pages @editor', async ({
  page,
}) => {
  await openLongPage(page)
  // Measured first: the open picker takes the page behind it out of the accessibility tree.
  const search = await page
    .locator('[data-slot="sidebar"]')
    .getByRole('button', { name: 'Search', exact: true })
    .boundingBox()
  if (!search) throw new Error('no Search')
  await focusBlock(page, 1)
  await typeSlashCommand(page, 'template')
  await page.keyboard.press('Enter')
  const picker = page.getByRole('dialog', { name: 'Select template' })
  await expect(picker).toBeVisible()
  // Radix listens for the outside click one timer after it opens.
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve)))
  await page.mouse.click(search.x + 20, search.y + search.height / 2)
  await expect(picker).toBeHidden()
  await expect(page.getByText('line 5', { exact: true })).toBeVisible()
})

test.describe('a touch tablet @editor @sidepane', () => {
  test.use({ viewport: { width: 1180, height: 820 }, hasTouch: true, isMobile: true })

  test('the pinned toolbar is whole beside the side pane', async ({ page }) => {
    await waitForBoot(page)
    await openPage(page, 'Quick Notes')
    await openPage(page, 'Getting Started')
    await expect(row(page)).toBeVisible()
    await main(page)
      .locator('[data-type="block-link"]')
      .first()
      .click({ modifiers: ['Shift'] })
    await expect(page.getByRole('complementary', { name: /^Side pane: / })).toBeVisible()
    await focusBlock(page, 0)
    const last = page.getByTestId('formatting-toolbar').getByRole('button').last()
    await expect(last).toBeVisible()
    const hit = () =>
      last.evaluate((el) => {
        const { left, top, width, height } = el.getBoundingClientRect()
        return el.contains(document.elementFromPoint(left + width / 2, top + height / 2))
      })
    await expect.poll(hit).toBe(true)
  })
})

test('paper has no row, and nothing in its place @pages', async ({ page }) => {
  await openLongPage(page)
  await wheel(page, 300)
  await expect(row(page)).toBeHidden()
  await page.emulateMedia({ media: 'print' })
  await expect(row(page)).toHaveCSS('display', 'none')
  const pane = page.locator('[data-slot="main-content"]')
  await expect(pane).toHaveCSS('clip-path', 'none')
  await expect(pane).toHaveCSS('margin-top', '0px')
  await expect(page.getByTestId('view-header-outlet')).toHaveCSS('translate', /^(none|0px)$/)
})

test('going back to a scrolled page does not hide it @pages', async ({ page }) => {
  await openLongPage(page)
  await wheel(page, 500)
  await expect(row(page)).toBeHidden()
  await expect.poll(() => scrollTop(page)).toBe(500)

  await navigateToView(page, 'Tags')
  await expect(row(page)).toBeVisible()
  await page.getByRole('button', { name: 'Back', exact: true }).click()
  await expect.poll(() => scrollTop(page)).toBe(500)
  await expect(row(page)).toHaveAttribute('data-recents', 'up')
  await expect(row(page)).toBeVisible()
})

test('Find in page leaves the row where it is, and no word under it @pages', async ({ page }) => {
  await openLongPage(page)
  await page.keyboard.press('ControlOrMeta+f')
  const field = page.getByTestId('in-page-find-input')
  await field.fill('line')
  const inSight = async () => {
    const top = await textTop(page)
    const y = await page.evaluate(() => {
      const [range] = [...(CSS.highlights.get('find-match-current')?.values() ?? [])]
      return (range as Range | undefined)?.getBoundingClientRect().top ?? -1
    })
    return y >= top
  }
  // Backwards from the first match is the last one, at the foot of the page, and on is the first.
  await field.press('Shift+Enter')
  await expect.poll(() => scrollTop(page)).toBeGreaterThan(300)
  await expect(row(page)).toBeVisible()
  for (let i = 0; i < 30; i++) {
    await field.press('Shift+Enter')
    await expect.poll(inSight).toBe(true)
  }
  await expect(row(page)).toBeVisible()
})
