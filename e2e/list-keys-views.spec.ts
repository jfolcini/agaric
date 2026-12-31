import type { Locator, Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  expect,
  ipc,
  navigateToView,
  openPage,
  seedSearchBlocks,
  test,
  waitForBoot,
} from './helpers'

/**
 * The `useListKeyboardNavigation` / `useKeyboardNavigableList` wiring of the
 * lists no other spec presses keys in: ArrowDown / ArrowUp move the cursor
 * row (`list-cursor`), Home / End jump where the list enables them, and Enter
 * opens the cursor row's page. Trash, History, Pages, Search and the Due
 * panel's jumps are pressed in their own specs.
 */

const pageTitle = (page: Page) => page.locator('[aria-label="Page title"]')

/** Exactly `rows.nth(index)` carries the cursor. */
async function expectCursorAt(page: Page, rows: Locator, index: number): Promise<void> {
  await expect(rows.nth(index)).toHaveClass(/list-cursor/)
  await expect(rows.and(page.locator('.list-cursor'))).toHaveCount(1)
}

test.describe('list keyboard navigation in views @journal @pages @search', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('Agenda results: arrows, Home and End move the cursor, Enter opens the row’s page', async ({
    page,
  }) => {
    await page.getByRole('tab', { name: 'Agenda view' }).click()
    const rows = page.getByTestId('agenda-results-item')
    await expect(rows.first()).toBeVisible()
    const count = 6
    await expect(rows).toHaveCount(count)

    await rows.first().focus()
    await expectCursorAt(page, rows, 0)
    await page.keyboard.press('ArrowDown')
    await expectCursorAt(page, rows, 1)
    await page.keyboard.press('End')
    await expectCursorAt(page, rows, count - 1)
    await page.keyboard.press('Home')
    await expectCursorAt(page, rows, 0)
    await page.keyboard.press('End')
    await page.keyboard.press('ArrowUp')
    await expectCursorAt(page, rows, count - 2)
    await page.keyboard.press('ArrowDown')
    await expectCursorAt(page, rows, count - 1)
    await expect(rows.nth(count - 1)).toContainText('Projects')

    await page.keyboard.press('Enter')
    await expect(pageTitle(page)).toHaveText('Projects')
  })

  // Only a real browser scrolls. The cursor is on the first row throughout, as after a click.
  test('Agenda results: an arrow key on a control of the last row in view goes to the next row and scrolls to it', async ({
    page,
  }) => {
    await seedSearchBlocks(
      page,
      Array.from({ length: 40 }, (_, i) => ({
        content: `long task ${String(i).padStart(2, '0')}`,
        todo: 'TODO',
        due: 0,
      })),
    )
    const rows = page.getByTestId('agenda-results-item')
    const focused = page.locator('[data-testid="agenda-results-item"]:focus')
    for (const control of ['.task-marker', '[data-testid="reschedule-btn"]']) {
      await navigateToView(page, 'Pages')
      await navigateToView(page, 'Journal')
      await page.getByRole('tab', { name: 'Agenda view' }).click()
      await expect(rows.first()).toBeInViewport()
      // The agenda comes back at any offset, so the last row in view may be cut off a little.
      const last = await rows.evaluateAll((all) =>
        all.findLastIndex((row) => {
          const { bottom, height } = row.getBoundingClientRect()
          return bottom - height * 0.1 <= window.innerHeight
        }),
      )
      const next = rows.nth(last + 1)
      await expect(next).not.toBeInViewport({ ratio: 0.9 })
      const nextText = (await next.textContent()) ?? ''

      await rows.nth(last).locator(control).focus()
      await page.keyboard.press('ArrowDown')
      await expect(focused).toHaveText(nextText)
      await expect(focused).toHaveClass(/list-cursor/)
      await expect(focused).toBeInViewport({ ratio: 0.9 })
    }
  })

  test('Done panel: arrows, Home and End move the cursor, Enter opens the row’s page', async ({
    page,
  }) => {
    await seedSearchBlocks(page, [
      { content: 'Wrap up notes', todo: 'DONE', parentId: SEED_IDS.PAGE_GETTING_STARTED },
      { content: 'Close the sprint', todo: 'DONE' },
    ])
    // Leave and re-enter the journal so the Done panel refetches.
    await navigateToView(page, 'Pages')
    await navigateToView(page, 'Journal')

    const panel = page.locator('.done-panel')
    const rows = panel.locator('.done-panel-item')
    await expect(rows.filter({ hasText: 'Close the sprint' })).toHaveCount(1)
    const count = 3
    await expect(rows).toHaveCount(count)
    // Groups sort by page title, so Getting Started's one row comes first.
    await expect(rows.first()).toContainText('Wrap up notes')
    // The day hides its panels until its notes are read, and a hidden row takes no focus.
    await expect(rows.first()).toBeVisible()

    await rows.first().focus()
    await expectCursorAt(page, rows, 0)
    await page.keyboard.press('ArrowDown')
    await expectCursorAt(page, rows, 1)
    await page.keyboard.press('End')
    await expectCursorAt(page, rows, count - 1)
    await page.keyboard.press('Home')
    await expectCursorAt(page, rows, 0)

    await page.keyboard.press('Enter')
    await expect(pageTitle(page)).toHaveText('Getting Started')
  })

  test('Linked references: arrows move the cursor, Enter opens the row’s page', async ({
    page,
  }) => {
    const meetings = SEED_IDS.PAGE_MEETINGS
    await seedSearchBlocks(page, [
      { content: `first link to [[${meetings}]]` },
      { content: `second link to [[${meetings}]]`, parentId: SEED_IDS.PAGE_GETTING_STARTED },
      { content: `third link to [[${meetings}]]`, parentId: SEED_IDS.PAGE_QUICK_NOTES },
    ])

    await openPage(page, 'Meetings')
    const linkedList = page.getByRole('group', { name: 'Blocks linking to this page' })
    const linkedRows = linkedList.locator('[data-backlink-item]')
    await expect(linkedRows).toHaveCount(3)
    await linkedList.focus()
    // The first shows the cursor on the first row.
    await page.keyboard.press('ArrowDown')
    await expectCursorAt(page, linkedRows, 0)
    await page.keyboard.press('ArrowDown')
    await expectCursorAt(page, linkedRows, 1)
    // The row's ring says it: the list around it draws none.
    await expect(linkedRows.nth(1)).toHaveCSS('box-shadow', /inset/)
    await expect(linkedList).toHaveCSS('outline-style', 'none')
    await page.keyboard.press('ArrowUp')
    await expectCursorAt(page, linkedRows, 0)
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('ArrowDown')
    await expectCursorAt(page, linkedRows, 2)
    await expect(linkedRows.nth(2)).toContainText('third link to')
    await page.keyboard.press('Enter')
    await expect(pageTitle(page)).toHaveText('Quick Notes')
  })

  test('Unlinked references: arrows move the cursor, Enter opens the row’s page', async ({
    page,
  }) => {
    await seedSearchBlocks(page, [
      { content: 'plain mention of Meetings one', parentId: SEED_IDS.PAGE_GETTING_STARTED },
      { content: 'plain mention of Meetings two', parentId: SEED_IDS.PAGE_QUICK_NOTES },
    ])

    await openPage(page, 'Meetings')
    const unlinked = page.getByTestId('unlinked-references')
    await unlinked.locator('.unlinked-references-header').click()
    const unlinkedList = page.getByRole('group', { name: 'Blocks mentioning this page' })
    const unlinkedRows = unlinkedList.locator('.unlinked-reference-item')
    await expect(unlinkedRows).toHaveCount(2)
    await unlinkedList.focus()
    // The first shows the cursor on the first row, and it wraps at both ends.
    await page.keyboard.press('ArrowDown')
    await expectCursorAt(page, unlinkedRows, 0)
    await page.keyboard.press('ArrowDown')
    await expectCursorAt(page, unlinkedRows, 1)
    await page.keyboard.press('ArrowDown')
    await expectCursorAt(page, unlinkedRows, 0)
    await page.keyboard.press('ArrowUp')
    await expectCursorAt(page, unlinkedRows, 1)
    const target = ((await unlinkedRows.nth(1).textContent()) ?? '').includes('two')
      ? 'Quick Notes'
      : 'Getting Started'
    await page.keyboard.press('Enter')
    await expect(pageTitle(page)).toHaveText(target)
  })

  test('Tag page: arrows, Home and End move the cursor in Pages and Blocks, Enter opens the row', async ({
    page,
  }) => {
    const work = SEED_IDS.TAG_WORK
    await seedSearchBlocks(page, [
      { content: 'tagged in projects', tagIds: [work] },
      {
        content: 'tagged in getting started',
        parentId: SEED_IDS.PAGE_GETTING_STARTED,
        tagIds: [work],
      },
      { content: 'tagged in quick notes', parentId: SEED_IDS.PAGE_QUICK_NOTES, tagIds: [work] },
    ])
    for (const pageId of [SEED_IDS.PAGE_MEETINGS, SEED_IDS.PAGE_QUICK_NOTES]) {
      await ipc(page, 'add_tag', { blockId: pageId, tagId: work })
    }

    await navigateToView(page, 'Tags')
    await page.getByTestId('tag-item-work').click()
    await expect(pageTitle(page)).toHaveText('work')

    const pagesRows = page.getByRole('region', { name: 'Pages', exact: true }).getByRole('listitem')
    await expect(pagesRows).toHaveCount(2)
    await pagesRows.first().focus()
    await expectCursorAt(page, pagesRows, 0)
    await page.keyboard.press('ArrowDown')
    await expectCursorAt(page, pagesRows, 1)
    await page.keyboard.press('Home')
    await expectCursorAt(page, pagesRows, 0)
    await page.keyboard.press('End')
    await expectCursorAt(page, pagesRows, 1)

    const blocks = page.getByRole('region', { name: 'Blocks', exact: true })
    const blockRows = blocks.locator('[data-backlink-item]')
    await expect(blockRows.filter({ hasText: /^tagged in / })).toHaveCount(3)
    const count = await blockRows.count()
    await blocks.getByRole('group').focus()
    await page.keyboard.press('End')
    await expectCursorAt(page, blockRows, count - 1)
    await page.keyboard.press('Home')
    await expectCursorAt(page, blockRows, 0)
    await page.keyboard.press('ArrowDown')
    await expectCursorAt(page, blockRows, 1)
    await page.keyboard.press('ArrowUp')
    await expectCursorAt(page, blockRows, 0)
    // Walk down to the Quick Notes row, then open it.
    const target = (await blockRows.allInnerTexts()).findIndex((text) =>
      text.includes('tagged in quick notes'),
    )
    for (let i = 0; i < target; i++) await page.keyboard.press('ArrowDown')
    await expectCursorAt(page, blockRows, target)
    await page.keyboard.press('Enter')
    await expect(pageTitle(page)).toHaveText('Quick Notes')

    await navigateToView(page, 'Tags')
    await page.getByTestId('tag-item-work').click()
    await pagesRows.first().focus()
    await page.keyboard.press('ArrowDown')
    const pageName = ((await pagesRows.nth(1).textContent()) ?? '').trim()
    await page.keyboard.press('Enter')
    await expect(pageTitle(page)).toHaveText(pageName)
  })

  test('Query results: an arrow key on a control of a row cut off below leaves the page still when the next row is in view', async ({
    page,
  }) => {
    await seedSearchBlocks(page, [
      ...Array.from({ length: 40 }, (_, i) => ({
        content: `long query ${String(i).padStart(2, '0')}`,
        todo: 'TODO',
        tagIds: [SEED_IDS.TAG_WORK],
      })),
      { content: '{{query tag:work}}', parentId: SEED_IDS.PAGE_MEETINGS },
    ])
    await openPage(page, 'Meetings')
    const rows = page.getByRole('list', { name: 'Query results' }).getByRole('listitem')
    const cut = rows.filter({ hasText: /long query/ }).nth(25)
    await expect(cut).toBeVisible()
    const above = (await cut.evaluate((row) => row.previousElementSibling?.textContent)) ?? ''

    const scroller = page.locator('#main-content')
    const place = await cut.evaluate((row) => {
      const box = document.getElementById('main-content') as HTMLElement
      const { top, height } = row.getBoundingClientRect()
      box.scrollTop += Math.round(top + height / 2 - box.getBoundingClientRect().bottom)
      row.querySelector<HTMLElement>('.task-marker')?.focus({ preventScroll: true })
      return box.scrollTop
    })
    await expect(cut).not.toBeInViewport({ ratio: 0.9 })
    await page.keyboard.press('ArrowUp')

    const focused = page.locator('[data-row-index]:focus')
    await expect(focused).toHaveText(above)
    expect(await scroller.evaluate((el) => el.scrollTop)).toBe(place)
  })

  test('Query results: arrows, Home and End move the cursor, Enter opens the row’s page', async ({
    page,
  }) => {
    const work = SEED_IDS.TAG_WORK
    await seedSearchBlocks(page, [
      { content: 'queried in projects', tagIds: [work] },
      {
        content: 'queried in getting started',
        parentId: SEED_IDS.PAGE_GETTING_STARTED,
        tagIds: [work],
      },
      { content: '{{query tag:work}}', parentId: SEED_IDS.PAGE_MEETINGS },
    ])
    await openPage(page, 'Meetings')

    const list = page.getByRole('list', { name: 'Query results' })
    const rows = list.getByRole('listitem')
    await expect(rows.filter({ hasText: 'queried in' })).toHaveCount(2)
    const count = 6
    await expect(rows).toHaveCount(count)

    await rows.first().focus()
    await page.keyboard.press('End')
    await expectCursorAt(page, rows, count - 1)
    await page.keyboard.press('Home')
    await expectCursorAt(page, rows, 0)
    await page.keyboard.press('ArrowDown')
    await expectCursorAt(page, rows, 1)
    await page.keyboard.press('ArrowUp')
    await expectCursorAt(page, rows, 0)

    const target = (await rows.allInnerTexts()).findIndex((text) =>
      text.includes('queried in getting started'),
    )
    for (let i = 0; i < target; i++) await page.keyboard.press('ArrowDown')
    await expectCursorAt(page, rows, target)
    await page.keyboard.press('Enter')
    await expect(pageTitle(page)).toHaveText('Getting Started')
  })
})
