/**
 * E2E — Back from a result returns to the list with its search still typed.
 * Opening a result unmounts the view, which used to reset its search input.
 */

import type { Locator, Page } from '@playwright/test'

import {
  expect,
  navigateToView,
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
  })
})
