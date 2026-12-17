/**
 * Pages view facets the "Add filter" menu offers beyond the ones
 * `pages-filter.spec.ts` drives. The advanced facets (State, Block type, dates,
 * links, has-parent) are not on this surface: `PageBrowser` passes no
 * `showAdvancedFacets`, so they are covered on the Advanced query view in
 * `advanced-query-facets.spec.ts`.
 */
import type { Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  activePopover,
  expect,
  ipc,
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

test('Has property "is" compares a number property as a number @pages', async ({ page }) => {
  await waitForBoot(page)
  await ipc(page, 'create_property_def', {
    spaceId: SEED_IDS.SPACE_PERSONAL,
    key: 'estimate',
    valueType: 'number',
    options: null,
    multiple: false,
  })
  await ipc(page, 'set_property', {
    blockId: SEED_IDS.PAGE_GETTING_STARTED,
    key: 'estimate',
    value: { value_text: null, value_num: 3, value_date: null, value_ref: null, value_bool: null },
  })
  await openPagesView(page)

  await page
    .getByTestId('page-browser-filter-row')
    .getByRole('button', { name: 'Add filter', exact: true })
    .click()
  const pop = activePopover(page)
  await pop.getByRole('button', { name: /^Has property/ }).click()
  await pop.getByPlaceholder('Property key').fill('estimate')
  const value = pop.getByLabel('Value', { exact: true })
  await expect(value).toHaveAttribute('type', 'number')
  await value.fill('3')
  await pop.getByRole('button', { name: 'Apply' }).click()

  await navigateToView(page, 'Journal')
  await openPagesView(page)
  await expect(page.getByRole('group', { name: 'Filter: estimate = 3' })).toBeVisible()
  await expect(
    page.getByRole('grid').locator('[data-page-item] .page-browser-item-title'),
  ).toHaveText(['Getting Started'])
})

test('Page path refuses an unclosed bracket in the editor @pages', async ({ page }) => {
  await waitForBoot(page)
  await openPagesView(page)
  await page
    .getByTestId('page-browser-filter-row')
    .getByRole('button', { name: 'Add filter', exact: true })
    .click()
  const pop = activePopover(page)
  await pop.getByRole('button', { name: /^Page path/ }).click()
  await pop.getByPlaceholder('e.g. Projects/*').fill('Projects/[ab')
  await expect(pop.getByRole('alert')).toHaveText(/unbalanced bracket/)
  await expect(pop.getByRole('button', { name: 'Apply' })).toBeDisabled()
})
