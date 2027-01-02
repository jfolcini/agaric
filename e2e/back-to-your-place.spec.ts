// @real-backend
/**
 * You come back to where you were: Back, a tab, a zoom, *Edit as Markdown* and the outline leave
 * the block you were at where it was on screen.
 */

import type { Page } from '@playwright/test'
import { addDays, format, startOfWeek, subDays } from 'date-fns'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  expect,
  ipc,
  navigateToView,
  openPage,
  openSearchView,
  pageTitle,
  seedSearchBlocks,
  selectedCheckboxes,
  settleBackend,
  submitSearch,
  test,
  waitForBoot,
} from './helpers'
import { modeSwitch } from './page-mode'

test.use({ viewport: { width: 1024, height: 700 } })

/** A page of its own with `lines` as its blocks. */
async function makePage(page: Page, title: string, lines: string[]): Promise<string> {
  const parentId = await ipc<string>(page, 'create_page_in_space', {
    parentId: null,
    content: title,
    spaceId: SEED_IDS.SPACE_PERSONAL,
  })
  if (lines.length > 0) await addBlocks(page, parentId, lines)
  return parentId
}

const addBlocks = (page: Page, parentId: string, lines: string[]) =>
  ipc<{ blocks: Array<{ id: string }> }>(page, 'create_blocks_batch', {
    specs: lines.map((content) => ({ blockType: 'content', content, parentId, position: null })),
  })

/** The rows of the notes; those of the references below them are lists of their own. */
const ROWS = '#main-content li[data-block-id]:not([data-slot="below-notes"] *)'

const ROWS_OF = { Blocks: ROWS, Page: '#main-content [data-page-block-id]' }

const numbered = (count: number, text: (n: number) => string): string[] =>
  Array.from({ length: count }, (_, i) => text(i + 1))

/** The block at the top of the view and how far below it starts, once nothing has moved for a second. */
async function placeAtRest(page: Page, rows = ROWS): Promise<{ text: string; top: number } | null> {
  return page.evaluate(async (selector) => {
    const pane = document.getElementById('main-content') as HTMLElement
    const read = () => {
      const top = pane.getBoundingClientRect().top
      for (const row of document.querySelectorAll(selector)) {
        const rect = row.getBoundingClientRect()
        if (rect.bottom > top)
          return { text: (row.textContent ?? '').trim(), top: Math.round(rect.top - top) }
      }
      return null
    }
    let last = JSON.stringify(read())
    for (let still = 0; still < 60; still++) {
      await new Promise(requestAnimationFrame)
      const now = JSON.stringify(read())
      if (now !== last) still = 0
      last = now
    }
    return read()
  }, rows)
}

async function scrollTo(page: Page, top: number): Promise<void> {
  const main = page.locator('#main-content')
  await main.hover()
  await expect(async () => {
    await main.evaluate((el, to) => el.scrollTo(0, to), top)
    expect(await main.evaluate((el) => Math.round(el.scrollTop))).toBe(top)
  }).toPass()
}

/** The app is hidden, as when another one takes its place, and later started anew. */
async function restart(page: Page): Promise<void> {
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await page.reload()
}

const goBack = (page: Page): Promise<void> =>
  page
    .locator('[data-slot="app-header"]')
    .getByRole('button', { name: 'Back', exact: true })
    .click()

test.describe('Back to your place @pages @editor', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  /** A page of 40 entries that a dozen lines elsewhere link to, open. */
  async function openLinkedDiary(page: Page): Promise<void> {
    const diary = await makePage(
      page,
      'Garden diary',
      numbered(40, (n) => `Entry ${n}: the beans came up in the second week.`),
    )
    await makePage(
      page,
      'Seed orders',
      numbered(12, (n) => `Order ${n} for [[${diary}]].`),
    )
    await openPage(page, 'Garden diary')
    await expect(page.locator(ROWS)).toHaveCount(40)
  }

  /** Leave the page at `top` and come back; the place it was left at. */
  async function leaveAt(page: Page, top: number) {
    await scrollTo(page, top)
    const left = await placeAtRest(page)
    expect(left?.text).toMatch(/^Entry \d+/)
    await navigateToView(page, 'Pages')
    await goBack(page)
    await expect(page.locator(ROWS)).toHaveCount(40)
    return left
  }

  test('Back opens a page that others link to where it was left', async ({ page }) => {
    await openLinkedDiary(page)
    const left = await leaveAt(page, 300)
    expect(await placeAtRest(page)).toEqual(left)
  })

  test('Back opens it where it was left last, not where it was the time before', async ({
    page,
  }) => {
    await openLinkedDiary(page)
    const before = await leaveAt(page, 300)
    const left = await leaveAt(page, 900)
    expect(left).not.toEqual(before)
    expect(await placeAtRest(page)).toEqual(left)
  })
})

test('a page is where it was left once the app was closed in the background @pages', async ({
  page,
}) => {
  await waitForBoot(page)
  await makePage(
    page,
    'Long read',
    numbered(40, (n) => `Line ${n}: the train left the last village behind.`),
  )
  await openPage(page, 'Long read')
  await expect(page.locator(ROWS)).toHaveCount(40)
  await scrollTo(page, 700)
  const left = await placeAtRest(page)
  expect(left?.text).toMatch(/^Line \d+/)
  await restart(page)
  await expect(page.locator(ROWS)).toHaveCount(40)
  expect(await placeAtRest(page)).toEqual(left)
})

/** Twelve chapters, each a heading, a part under it and six rows. */
const CHAPTERS = Array.from({ length: 12 }, (_, i) => [
  `# Chapter ${i + 1}`,
  `## Part of ${i + 1}`,
  ...numbered(6, (n) => `Chapter ${i + 1} row ${n}: the seeds went in after the frost.`),
]).flat()

test.describe('The outline goes to the heading clicked @pages @editor', () => {
  for (const mode of ['Blocks', 'Page'] as const) {
    test(`in ${mode}, inside a folded chapter too`, async ({ page }) => {
      await waitForBoot(page)
      await makePage(page, 'Handbook', CHAPTERS)
      await openPage(page, 'Handbook')
      await expect(page.locator(ROWS)).toHaveCount(CHAPTERS.length)
      if (mode === 'Page') await modeSwitch(page, 'Page').click()
      const heading = (name: string) =>
        page
          .locator('#main-content')
          .locator('li[data-block-id], [data-page-block-id]')
          .filter({ hasText: new RegExp(`^${name}$`) })
      const fromTop = async (name: string): Promise<number> => {
        const row = await heading(name).boundingBox()
        const pane = await page.locator('#main-content').boundingBox()
        return Math.abs((row?.y ?? Number.NaN) - (pane?.y ?? Number.NaN))
      }
      await expect(heading('Chapter 1')).toBeVisible()
      await heading('Chapter 1').hover()
      await heading('Chapter 1').getByTestId('collapse-toggle').click()
      await expect(heading('Part of 1')).toBeHidden()

      await page.getByRole('button', { name: 'Page actions', exact: true }).click()
      await page.getByRole('menuitem', { name: 'Open outline', exact: true }).click()
      const outline = page.getByRole('navigation', { name: 'Page outline' })
      await outline.getByRole('button', { name: 'Chapter 9', exact: true }).click()
      await expect.poll(() => fromTop('Chapter 9')).toBeLessThan(80)

      await outline.getByRole('button', { name: 'Part of 1', exact: true }).click()
      await expect(heading('Part of 1')).toBeInViewport()
      await expect.poll(() => fromTop('Part of 1')).toBeLessThan(80)
    })
  }
})

test('a zoom that ends leaves its block where it was, with the block cursor on it @editor @pages', async ({
  page,
}) => {
  await waitForBoot(page)
  const diary = await makePage(page, 'Garden diary', [])
  const { blocks } = await addBlocks(
    page,
    diary,
    numbered(60, (n) => `Entry ${n}: the beans came up in the second week.`),
  )
  await addBlocks(page, blocks[31]?.id ?? '', ['a note', 'another'])
  await openPage(page, 'Garden diary')
  await expect(page.locator(ROWS)).toHaveCount(62)
  await scrollTo(page, 900)
  const row = page.locator(ROWS).filter({ hasText: 'Entry 32:' })
  const top = () => row.evaluate((el) => Math.round(el.getBoundingClientRect().top))
  await placeAtRest(page)
  const left = await top()
  const trail = page.getByRole('navigation', { name: /zoom breadcrumbs/i })
  const ways = {
    Back: () => goBack(page),
    Escape: async () => {
      await page.keyboard.press('Escape')
      await page.keyboard.press('Escape')
    },
    'the path': () => trail.getByRole('button', { name: 'Exit zoom' }).click(),
  }
  for (const [way, leave] of Object.entries(ways)) {
    await test.step(way, async () => {
      await row.click({ button: 'right' })
      await page.getByRole('menu').getByRole('menuitem', { name: 'Zoom in' }).click()
      await expect(trail).toBeVisible()
      await leave()
      await expect(trail).toHaveCount(0)
      await expect.poll(top).toBe(left)
      await expect(selectedCheckboxes(row)).toHaveCount(1)
    })
  }
})

test.describe('Edit as Markdown keeps the place @editor @pages', () => {
  const openMarkdown = async (page: Page) => {
    await page.getByRole('button', { name: 'Page actions' }).click()
    await page.getByRole('menuitem', { name: 'Edit as Markdown', exact: true }).click()
    const buffer = page.getByRole('textbox', { name: 'Markdown source', exact: true })
    await expect(buffer).toBeFocused()
    return buffer
  }

  for (const mode of ['Blocks', 'Page'] as const) {
    /** The buffer of a long page opened from its middle, and the paragraph that was on top. */
    const openFromTheMiddle = async (page: Page) => {
      await waitForBoot(page)
      await makePage(
        page,
        'Garden diary',
        numbered(60, (n) => `Entry ${n}: the beans came up in the second week.`),
      )
      await openPage(page, 'Garden diary')
      if (mode === 'Page') await page.getByRole('radio', { name: 'Page', exact: true }).click()
      await expect(page.locator(ROWS_OF[mode])).toHaveCount(60)
      await scrollTo(page, 900)
      const left = await placeAtRest(page, ROWS_OF[mode])
      const entry = /Entry \d+:/.exec(left?.text ?? '')?.[0] ?? 'none'

      const buffer = await openMarkdown(page)
      const line = buffer.locator('[data-source-line]', { hasText: entry })
      await expect(line).toBeInViewport({ ratio: 1 })
      return { left, entry, buffer, line }
    }

    test(`${mode}: it opens at the paragraph on top, and Cancel returns to it`, async ({
      page,
    }) => {
      const { left, buffer } = await openFromTheMiddle(page)
      const cancel = page.getByRole('button', { name: 'Cancel', exact: true })
      await expect(cancel).toBeInViewport({ ratio: 1 })
      await cancel.click()
      await expect(buffer).toHaveCount(0)
      expect(await placeAtRest(page, ROWS_OF[mode])).toEqual(left)
    })

    test(`${mode}: a paragraph typed in where it opened is on top after Save`, async ({ page }) => {
      const { left, entry, buffer, line } = await openFromTheMiddle(page)
      await page.keyboard.type('Today, ')
      await expect(line).toContainText(`Today, ${entry}`)
      await page.getByRole('button', { name: /^Save/ }).click()
      await expect(buffer).toHaveCount(0)
      const back = await placeAtRest(page, ROWS_OF[mode])
      expect(back?.text).toContain(`Today, ${entry}`)
      expect(back?.top).toBe(left?.top)
    })
  }

  test('the line being written stays above Save and Cancel', async ({ page }) => {
    await waitForBoot(page)
    await makePage(
      page,
      'Garden diary',
      numbered(60, (n) => `Entry ${n}.`),
    )
    await openPage(page, 'Garden diary')
    const buffer = await openMarkdown(page)
    for (let line = 0; line < 40; line++) await page.keyboard.press('ArrowDown')
    await page.keyboard.type('Here: ')
    const line = await buffer.locator('[data-source-line]', { hasText: 'Here: ' }).boundingBox()
    const save = await page.getByRole('button', { name: /^Save/ }).boundingBox()
    expect((line?.y ?? 0) + (line?.height ?? 0)).toBeLessThanOrEqual(save?.y ?? 0)
  })

  test('from the references under a page it opens at the start, and Cancel returns to them', async ({
    page,
  }) => {
    await waitForBoot(page)
    const diary = await makePage(
      page,
      'Garden diary',
      numbered(40, (n) => `Entry ${n}.`),
    )
    await makePage(
      page,
      'Seed orders',
      numbered(30, (n) => `Order ${n} for [[${diary}]].`),
    )
    await openPage(page, 'Garden diary')
    const orders = page.locator('[data-slot="below-notes"]').getByText(/^Order \d+ for/)
    await expect(orders.first()).toBeAttached()
    const main = page.locator('#main-content')
    await main.evaluate((el) => el.scrollTo(0, el.scrollHeight))
    await expect(page.locator(ROWS).last()).not.toBeInViewport()
    // Not `scrollTop`: it goes on growing while the rows above the view are measured.
    const references = '[data-slot="below-notes"] li'
    const left = await placeAtRest(page, references)
    expect(left?.text).toMatch(/^Order \d+ for/)

    const buffer = await openMarkdown(page)
    await expect(buffer.locator('[data-source-line]').first()).toBeInViewport()
    await page.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(buffer).toHaveCount(0)
    expect(await placeAtRest(page, references)).toEqual(left)
  })
})

test('Back from a page the switcher opened gives the caret back @editor @pages @search', async ({
  page,
}) => {
  await waitForBoot(page)
  const text = 'Water the tomatoes in the morning'
  await makePage(page, 'Garden diary', ['Entry', text])
  await openPage(page, 'Garden diary')
  await page.locator(ROWS).filter({ hasText: text }).getByText(text).click()
  const editor = page.getByRole('textbox', { name: 'Block editor' })
  await expect(editor).toBeFocused()
  await page.keyboard.press('Home')
  for (const _ of 'Water') await page.keyboard.press('ArrowRight')

  await page.keyboard.press('Control+o')
  const field = page.getByRole('combobox', { name: 'Search pages and blocks' })
  await expect(field).toBeFocused()
  await field.fill('Getting Started')
  await expect(page.getByRole('option', { name: 'Getting Started' }).first()).toHaveAttribute(
    'aria-selected',
    'true',
  )
  await page.keyboard.press('Enter')
  await expect(pageTitle(page)).toHaveText('Getting Started')

  await goBack(page)
  await expect(pageTitle(page)).toHaveText('Garden diary')
  await expect(editor).toBeFocused()
  await page.keyboard.type('!')
  await expect(editor).toHaveText(text.replace('Water', 'Water!'))

  await page.keyboard.press('Control+o')
  await expect(field).toBeFocused()
  await field.fill('tomorrow')
  await page
    .getByRole('option', { name: format(addDays(new Date(), 1), 'EEE, MMM d, yyyy') })
    .click()
  await expect(page.getByRole('button', { name: 'Add your first block' })).toBeVisible()
  await goBack(page)
  await expect(editor).toBeFocused()
  await page.keyboard.type('?')
  await expect(editor).toHaveText(text.replace('Water', 'Water!?'))

  // A tab closed through the open palette comes back with its caret too.
  await page.keyboard.press('Control+o')
  await expect(field).toBeFocused()
  await page.keyboard.press('Control+w')
  await expect(editor).toHaveCount(0)
  await page.keyboard.press('Control+Shift+t')
  await expect(editor).toBeFocused()
  await page.keyboard.type('.')
  await expect(editor).toHaveText(text.replace('Water', 'Water!?.'))
})

test('a folder of a page’s path shows in Pages without touching the filters set there @pages', async ({
  page,
}) => {
  await waitForBoot(page)
  await makePage(page, 'Finance/Taxes', ['a line'])
  await makePage(page, 'Garden diary', ['a line'])
  const rows = page.locator('[data-page-item]')
  const chip = (name: string) => page.getByRole('button', { name: `Remove filter ${name}` })
  await navigateToView(page, 'Pages')
  await chip('Exclude journal pages').click()
  await expect(chip('Exclude journal pages')).toHaveCount(0)

  const lookIn = async () => {
    await rows.getByText('Taxes', { exact: true }).click()
    const path = page.getByRole('navigation', { name: 'Page breadcrumb' })
    await path.getByRole('button', { name: 'Finance', exact: true }).click()
    await expect(rows).toHaveText([/Taxes/])
  }
  await lookIn()
  await navigateToView(page, 'Journal')
  await navigateToView(page, 'Pages')
  await expect(rows.filter({ hasText: 'Garden diary' })).toHaveCount(1)
  await expect(chip('Exclude journal pages')).toHaveCount(0)

  await lookIn()
  await page.getByRole('button', { name: /^Remove filter .*Finance/ }).click()
  await expect(rows.filter({ hasText: 'Garden diary' })).toHaveCount(1)
})

test.describe('Back from a day to the place in the journal @journal', () => {
  const day = (back: number): string => format(subDays(new Date(), back), 'yyyy-MM-dd')
  const section = (page: Page, iso: string) => page.locator(`section[id="journal-${iso}"]`)
  const topOf = (page: Page, iso: string) =>
    section(page, iso).evaluate((el) => Math.round(el.getBoundingClientRect().top))

  async function openDayAndBack(page: Page, iso: string): Promise<void> {
    await section(page, iso).getByRole('heading').first().getByRole('button').click()
    await expect(page.getByRole('tab', { name: 'Daily view' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    await goBack(page)
  }

  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('Stream, past the days it opens with', async ({ page }) => {
    await page.getByRole('tab', { name: 'Continuous stream view' }).click()
    await expect(section(page, day(13))).toBeAttached()
    await section(page, day(13)).scrollIntoViewIfNeeded()
    await expect(section(page, day(20))).toBeAttached()
    await section(page, day(20)).evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await placeAtRest(page)
    const left = await topOf(page, day(20))

    await openDayAndBack(page, day(20))

    await expect(section(page, day(20))).toBeInViewport()
    await expect.poll(() => topOf(page, day(20))).toBe(left)
  })

  test('Week, and the week before opens at its top', async ({ page }) => {
    const monday = startOfWeek(new Date(), { weekStartsOn: 1 })
    const saturday = format(addDays(monday, 5), 'yyyy-MM-dd')
    await seedSearchBlocks(
      page,
      [0, 1, 2, 3, 4, 5].flatMap((n) =>
        numbered(6, (i) => `errand ${i}`).map((content) => ({
          content,
          todo: 'TODO',
          due: format(addDays(monday, n), 'yyyy-MM-dd'),
        })),
      ),
    )
    await page.getByRole('tab', { name: 'Weekly view' }).click()
    // The seed's own tasks for yesterday and tomorrow stand here too, on a Sunday or a Friday.
    const errands = section(page, saturday).getByTestId('day-task').filter({ hasText: 'errand' })
    await expect(errands).toHaveCount(6)
    // Its heading, which is clicked next: a day that is today holds the seed's notes too, so centring
    // the day leaves its heading under the week's sticky title, and the click scrolls the view.
    await section(page, saturday)
      .getByRole('heading')
      .first()
      .evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await placeAtRest(page)
    const left = await topOf(page, saturday)

    await openDayAndBack(page, saturday)
    await expect(errands).toHaveCount(6)
    await expect.poll(() => topOf(page, saturday)).toBe(left)

    await page.getByRole('button', { name: 'Previous week' }).click()
    await expect(section(page, saturday)).toHaveCount(0)
    await expect.poll(() => page.locator('#main-content').evaluate((el) => el.scrollTop)).toBe(0)
  })
})

test.describe('Back to a list is back on the row opened with the keyboard @pages @journal @search', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('in the Agenda', async ({ page }) => {
    await seedSearchBlocks(
      page,
      numbered(30, (n) => `errand ${n}`).map((content) => ({ content, todo: 'TODO', due: 0 })),
    )
    await settleBackend(page)
    await navigateToView(page, 'Agenda')
    const rows = page.getByTestId('agenda-results-item')
    await rows.first().focus()
    for (let i = 0; i < 17; i++) await page.keyboard.press('ArrowDown')
    const opened = (await page.locator('[data-block-list-item]:focus').textContent()) ?? ''
    const next = Number(await page.locator(':focus').getAttribute('data-row-index')) + 1
    await page.keyboard.press('Enter')
    await expect(pageTitle(page)).toBeVisible()

    await goBack(page)

    await expect(page.locator('[data-block-list-item]:focus')).toHaveText(opened)
    await page.keyboard.press('ArrowDown')
    await expect(page.locator(':focus')).toHaveAttribute('data-row-index', String(next))
  })

  test('in Pages', async ({ page }) => {
    for (const title of numbered(30, (n) => `Bed ${String(n).padStart(2, '0')}`)) {
      await makePage(page, title, ['a row'])
    }
    await navigateToView(page, 'Pages')
    const list = page.getByRole('grid')
    await expect(list.locator('[data-page-title="Bed 01"]')).toBeAttached()
    await list.focus()
    for (let i = 0; i < 20; i++) await page.keyboard.press('ArrowDown')
    const opened = (await list.getAttribute('aria-activedescendant')) ?? ''
    expect(opened).not.toBe('')
    await page.keyboard.press('Enter')
    await expect(pageTitle(page)).toBeVisible()

    await goBack(page)

    await expect(list).toBeFocused()
    await expect(list).toHaveAttribute('aria-activedescendant', opened)
    await expect(page.locator(`[id="${opened}"]`)).toBeInViewport()
  })

  test('in Search', async ({ page }) => {
    await openSearchView(page)
    await seedSearchBlocks(
      page,
      numbered(5, (n) => `wombat ${n}`).map((content) => ({ content })),
    )
    await submitSearch(page, 'wombat')
    await expect(page.getByRole('option')).toHaveCount(5)
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('ArrowDown')
    const cursor = page.getByRole('option', { selected: true })
    const opened = (await cursor.textContent()) ?? ''
    await page.keyboard.press('Enter')
    await expect(pageTitle(page)).toBeVisible()

    await goBack(page)

    await expect(page.locator('.search-result-listbox:focus')).toHaveCount(1)
    await expect(cursor).toHaveText(opened)
  })
})
