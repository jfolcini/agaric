/**
 * E2E — Back from a result returns to the list with its search still typed.
 * Opening a result unmounts the view, which used to reset its search input.
 */

import type { Locator, Page } from '@playwright/test'

import {
  expect,
  focusBlock,
  navigateToView,
  openPage,
  openSearchView,
  searchResultIds,
  seedSearchBlocks,
  submitSearch,
  test,
  waitForBoot,
} from './helpers'

function backButton(page: Page): Locator {
  return page.locator('header').first().getByRole('button', { name: 'Back', exact: true })
}

test.describe('Back to a list keeps its search @pages @search', () => {
  test('the Pages view keeps its search text', async ({ page }) => {
    await waitForBoot(page)
    await navigateToView(page, 'Pages')
    const filter = page.getByPlaceholder('Search pages...')
    await filter.fill('Getting')
    const grid = page.getByRole('grid')
    await expect(grid.locator('[data-page-item]')).toHaveCount(1)
    await grid.locator('[data-page-title="Getting Started"]').click()
    await expect(page.locator('[aria-label="Page title"]')).toHaveText('Getting Started')

    await backButton(page).click()

    await expect(filter).toHaveValue('Getting')
    await expect(grid.locator('[data-page-item]')).toHaveCount(1)
  })

  test('the Search view keeps its query and results', async ({ page }) => {
    await openSearchView(page)
    const [id = ''] = await seedSearchBlocks(page, [{ content: 'wombat back nav' }])
    await submitSearch(page, 'wombat')
    await page.getByRole('option', { name: 'wombat back nav' }).click()
    await expect(page.locator('[aria-label="Page title"]')).toBeVisible()

    await backButton(page).click()

    await expect(page.getByRole('combobox', { name: 'Search blocks' })).toHaveValue('wombat')
    await expect.poll(() => searchResultIds(page)).toEqual([id])
    // Back goes on with the search: typing adds to the words.
    await page.keyboard.type(' nav')
    await expect(page.getByRole('combobox', { name: 'Search blocks' })).toHaveValue('wombat nav')
  })
})

test.describe('A return to Search is ready for the next words @search @pages', () => {
  test.beforeEach(async ({ page }) => {
    await openSearchView(page)
    await submitSearch(page, 'Welcome')
    await openPage(page, 'Getting Started')
  })

  test('the shortcut selects the old words', async ({ page }) => {
    await page.keyboard.press('Control+Shift+f')
    const field = page.getByRole('combobox', { name: 'Search blocks' })
    await expect(field).toHaveValue('Welcome')
    await expect(field).toBeFocused()
    await page.keyboard.type('bread')
    await expect(field).toHaveValue('bread')
  })

  test('the sidebar selects the old words', async ({ page }) => {
    await navigateToView(page, 'Search')
    const field = page.getByRole('combobox', { name: 'Search blocks' })
    await expect(field).toBeFocused()
    await page.keyboard.type('bread')
    await expect(field).toHaveValue('bread')
  })

  test('the shortcut searches for the text selected in a page', async ({ page }) => {
    await focusBlock(page, 0)
    await page.keyboard.press('Control+a')
    const picked = await page.evaluate(() => String(getSelection()).trim())
    expect(picked).toContain('Agaric')

    await page.keyboard.press('Control+Shift+f')

    await expect(page.getByRole('combobox', { name: 'Search blocks' })).toHaveValue(picked)
    await expect(page.getByTestId('search-result-count-summary')).toBeVisible()
  })

  test('text selected over two blocks is searched for on one line', async ({ page }) => {
    await page.evaluate(() => {
      const [a, b] = document.querySelectorAll('[data-testid="block-static"]')
      if (a && b) getSelection()?.setBaseAndExtent(a, 0, b, b.childNodes.length)
    })
    const picked = await page.evaluate(() => String(getSelection()).trim())
    expect(picked).toContain('\n')

    await page.keyboard.press('Control+Shift+f')

    await expect(page.getByRole('combobox', { name: 'Search blocks' })).toHaveValue(
      picked.replace(/\s+/g, ' '),
    )
  })

  test('the shortcut goes back to the field from the results', async ({ page }) => {
    await page.keyboard.press('Control+Shift+f')
    await expect(page.locator('[data-testid^="search-result-row-"]').first()).toBeVisible()
    await page.keyboard.press('ArrowDown')
    const field = page.getByRole('combobox', { name: 'Search blocks' })
    await expect(field).not.toBeFocused()

    await page.keyboard.press('Control+Shift+f')
    await expect(field).toBeFocused()
    await page.keyboard.type('bread')
    await expect(field).toHaveValue('bread')
  })
})
