// @real-backend
/**
 * You come back to where you were: Back, a tab, a zoom, *Edit as Markdown* and the outline leave
 * the block you were at where it was on screen.
 */

import type { Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  expect,
  ipc,
  navigateToView,
  openPage,
  openSearchView,
  pageTitle,
  seedSearchBlocks,
  settleBackend,
  submitSearch,
  test,
  waitForBoot,
} from './helpers'

test.use({ viewport: { width: 1024, height: 700 } })

/** A page of its own with `lines` as its blocks. */
async function makePage(page: Page, title: string, lines: string[]): Promise<string> {
  const parentId = await ipc<string>(page, 'create_page_in_space', {
    parentId: null,
    content: title,
    spaceId: SEED_IDS.SPACE_PERSONAL,
  })
  await ipc(page, 'create_blocks_batch', {
    specs: lines.map((content) => ({ blockType: 'content', content, parentId, position: null })),
  })
  return parentId
}

/** The rows of the notes; those of the references below them are lists of their own. */
const ROWS = '#main-content li[data-block-id]:not([data-slot="below-notes"] *)'

const numbered = (count: number, text: (n: number) => string): string[] =>
  Array.from({ length: count }, (_, i) => text(i + 1))

/** The block at the top of the view and how far below it starts, once nothing has moved for a second. */
async function placeAtRest(page: Page): Promise<{ text: string; top: number } | null> {
  return page.evaluate(async (rows) => {
    const pane = document.getElementById('main-content') as HTMLElement
    const read = () => {
      const top = pane.getBoundingClientRect().top
      for (const row of document.querySelectorAll(rows)) {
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
  }, ROWS)
}

async function scrollTo(page: Page, top: number): Promise<void> {
  const main = page.locator('#main-content')
  await main.hover()
  await expect(async () => {
    await main.evaluate((el, to) => el.scrollTo(0, to), top)
    expect(await main.evaluate((el) => Math.round(el.scrollTop))).toBe(top)
  }).toPass()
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

  test('Back opens a page that others link to where it was left', async ({ page }) => {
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
    for (const top of [300, 900]) {
      await scrollTo(page, top)
      const left = await placeAtRest(page)
      expect(left?.text).toMatch(/^Entry \d+/)
      await navigateToView(page, 'Pages')
      await goBack(page)
      await expect(page.locator(ROWS)).toHaveCount(40)
      expect(await placeAtRest(page)).toEqual(left)
    }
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
