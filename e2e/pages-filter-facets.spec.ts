/**
 * Pages view facets the "Add filter" menu offers beyond the ones
 * `pages-filter.spec.ts` drives. The advanced facets (State, Block type, dates,
 * links, has-parent) are not on this surface: `PageBrowser` passes no
 * `showAdvancedFacets`, so they are covered on the Advanced query view in
 * `advanced-query-facets.spec.ts`.
 */
import type { Page } from '@playwright/test'

import {
  activePopover,
  expect,
  navigateToView,
  showJournalPages,
  test,
  waitForBoot,
} from './helpers'

/** Local YYYY-MM-DD, the title of the seed's daily page. */
function today(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

async function openPagesView(page: Page): Promise<void> {
  await navigateToView(page, 'Pages')
  await expect(page.getByRole('grid')).toBeVisible()
}

test('Exclude journal pages, added back from the menu, hides the daily page and stays after leaving the view @pages', async ({
  page,
}) => {
  await waitForBoot(page)
  await openPagesView(page)
  const filterRow = page.getByTestId('page-browser-filter-row')
  const chip = page.getByRole('group', { name: 'Filter: Exclude journal pages' })
  const count = page.getByTestId('page-browser-count')
  const daily = page
    .getByRole('grid')
    .locator('[data-page-item] .page-browser-item-title')
    .filter({ hasText: today() })

  await showJournalPages(page)
  await expect(count).toHaveText('6 pages')
  await expect(daily).toHaveCount(1)

  await filterRow.getByRole('button', { name: 'Add filter', exact: true }).click()
  await activePopover(page)
    .getByRole('button', { name: /^Exclude journal pages/ })
    .click()
  await expect(chip).toBeVisible()
  await expect(count).toHaveText('5 matching pages')
  await expect(daily).toHaveCount(0)

  await navigateToView(page, 'Journal')
  await openPagesView(page)
  await expect(chip).toBeVisible()
  await expect(count).toHaveText('5 matching pages')
  await expect(daily).toHaveCount(0)

  await chip.getByRole('button', { name: 'Remove filter Exclude journal pages' }).click()
  await expect(count).toHaveText('6 pages')
  await expect(daily).toHaveCount(1)
})
