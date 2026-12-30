/**
 * E2E — how the Search view lays out: the input takes the width its row has
 * left and keeps it as the query grows, so the controls beside it stay put, the
 * syntax hint shows only while it is empty, and a Recent page is
 * a list row the shape of a result row, not a card. Layout only the browser
 * computes, and none of it reads what the backend stores, so the mock serves.
 */

import { devices, type Locator, type Page } from '@playwright/test'

import {
  expect,
  navigateMobile,
  openPage,
  openPageMobile,
  openSearchView,
  seedSearchBlocks,
  submitSearch,
  test,
  waitForBoot,
} from './helpers'

const height = async (locator: Locator): Promise<number> =>
  (await locator.boundingBox())?.height ?? Number.NaN

/** A Recent row's height, then a one-line result row's: Recent shows only while the query is empty. */
async function recentAndResultHeights(page: Page): Promise<[number, number]> {
  const recent = page
    .getByRole('list', { name: 'Recent' })
    .getByRole('button', { name: 'Getting Started', exact: true })
  await expect(recent).toBeVisible()
  const recentHeight = await height(recent)
  const [id] = await seedSearchBlocks(page, [{ content: 'zebraquartz' }])
  await submitSearch(page, 'zebraquartz')
  const result = page.getByTestId(`search-result-row-${id}`)
  await expect(result).toBeVisible()
  return [recentHeight, await height(result)]
}

test.describe('Search view layout @search', () => {
  test('the field takes the width its row has left, the same while you type', async ({ page }) => {
    const input = await openSearchView(page)
    const form = page.getByRole('search')
    const last = form.getByTestId('search-help-button')
    const button = form.getByRole('button', { name: 'Search', exact: true })
    const right = async (locator: Locator): Promise<number> => {
      const box = await locator.boundingBox()
      return (box?.x ?? Number.NaN) + (box?.width ?? Number.NaN)
    }
    expect(await right(last)).toBeCloseTo(await right(form), 0)

    const before = await button.boundingBox()
    const field = await input.boundingBox()
    await input.fill('a query long enough to have grown the field')
    await expect(page.getByTestId('search-typing-indicator')).toBeVisible()
    expect(await button.boundingBox()).toEqual(before)
    expect(await input.boundingBox()).toEqual(field)
  })

  test('the syntax hint shows only while the field is empty, and holds its place', async ({
    page,
  }) => {
    const input = await openSearchView(page)
    // Off the screen it is a screen reader's: 1 px high.
    const hint = page.locator('#search-filter-hint')
    const header = page.locator('.search-panel-header').locator('..')
    expect(await height(hint)).toBe(16)
    const before = await height(header)
    await input.fill('needle')
    await expect.poll(() => height(hint)).toBe(1)
    expect(await height(header)).toBe(before)
  })

  test('Add filter ends the line of the hint, and stays there with a filter in the query', async ({
    page,
  }) => {
    const input = await openSearchView(page)
    const hint = await page.locator('#search-filter-hint').boundingBox()
    const addFilter = page.getByRole('button', { name: 'Add filter', exact: true })
    const button = await addFilter.boundingBox()
    const form = await page.getByRole('search').boundingBox()
    if (!hint || !button || !form) throw new Error('no box')
    expect(button.y + button.height / 2).toBeCloseTo(hint.y + hint.height / 2, 0)
    expect(button.x + button.width).toBeCloseTo(form.x + form.width, 0)

    await input.fill('tag:#work')
    const bar = page.getByTestId('filter-chip-bar')
    const clearAll = await bar.getByRole('button', { name: 'Clear all' }).boundingBox()
    const chip = await bar.locator('[data-slot="filter-pill"]').boundingBox()
    if (!clearAll || !chip) throw new Error('no box')
    expect(clearAll.y + clearAll.height / 2).toBeCloseTo(chip.y + chip.height / 2, 0)
    expect(await addFilter.boundingBox()).toEqual(button)
  })

  test('in a narrow window beside the sidebar the field gives way before the controls wrap', async ({
    page,
  }) => {
    await openSearchView(page)
    await page.setViewportSize({ width: 768, height: 700 })
    const form = page.getByRole('search')
    expect(await height(form)).toBe(await height(form.getByRole('combobox')))
  })

  test('a drawn rule sets the search modes apart from Replace', async ({ page }) => {
    await openSearchView(page)
    const rule = page.getByRole('search').locator('[data-slot="separator"]')
    expect(await height(rule)).toBe(24)
  })

  test('a Recent page is a row the height of a result row', async ({ page }) => {
    await waitForBoot(page)
    await openPage(page, 'Getting Started')
    await openSearchView(page)
    const [recent, result] = await recentAndResultHeights(page)
    expect(recent).toBe(result)
  })
})

const iPhone13 = devices['iPhone 13']

test.describe('Search view layout on a phone @search @mobile', () => {
  test.use({
    viewport: iPhone13.viewport,
    hasTouch: iPhone13.hasTouch,
    isMobile: iPhone13.isMobile,
    deviceScaleFactor: iPhone13.deviceScaleFactor,
    userAgent: iPhone13.userAgent,
  })

  test('a Recent page is a row the height of a result row', async ({ page }) => {
    await waitForBoot(page)
    await openPageMobile(page, 'Getting Started')
    await navigateMobile(page, 'Search')
    // The words that found the page came along.
    await page.getByRole('combobox', { name: 'Search blocks' }).fill('')
    const [recent, result] = await recentAndResultHeights(page)
    expect(recent).toBe(result)
  })
})
