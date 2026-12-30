import type { Page } from '@playwright/test'

import {
  activeAlertDialog,
  expect,
  navigateToView,
  seedSearchBlocks,
  test,
  waitForBoot,
} from './helpers'

const grid = (page: Page) => page.getByRole('grid', { name: 'History entries' })
const historyRow = (page: Page, index: number) => grid(page).getByTestId(`history-item-${index}`)
const selectedRows = (page: Page) => page.locator('[data-history-item][aria-selected="true"]')

/** The History list's selection chords: Ctrl+A (`listSelectAll`) and Shift+Click (`histRangeSelect`). */
test.describe('History list selection chords @pages', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await seedSearchBlocks(
      page,
      Array.from({ length: 4 }, (_, i) => ({ content: `History row ${i}` })),
    )
    await navigateToView(page, 'History')
    await expect(historyRow(page, 0)).toBeVisible()
  })

  test('Ctrl+A selects every row, and Escape clears them', async ({ page }) => {
    // The seed's six ops and the four `create_block`s above, all revertible.
    await expect(page.locator('[data-history-item]')).toHaveCount(10)
    await grid(page).focus()
    await page.keyboard.press('ControlOrMeta+a')
    await expect(selectedRows(page)).toHaveCount(10)

    await page.keyboard.press('Escape')
    await expect(selectedRows(page)).toHaveCount(0)
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.press('Enter')
    await expect(activeAlertDialog(page).getByText('Revert 10 changes?')).toBeVisible()
  })

  test('Shift+Click selects the rows between the last click and this one', async ({ page }) => {
    await historyRow(page, 0).click()
    await historyRow(page, 2).click({ modifiers: ['Shift'] })
    await expect(selectedRows(page)).toHaveCount(3)
    for (const index of [0, 1, 2]) {
      await expect(historyRow(page, index)).toHaveAttribute('aria-selected', 'true')
    }
    await expect(historyRow(page, 3)).toHaveAttribute('aria-selected', 'false')

    await page.keyboard.press('Enter')
    await expect(activeAlertDialog(page).getByText('Revert 3 changes?')).toBeVisible()
  })
  test('Shift+Click on the checkboxes selects the rows between, and Escape clears them', async ({
    page,
  }) => {
    await historyRow(page, 0).getByRole('checkbox').click()
    await historyRow(page, 2)
      .getByRole('checkbox')
      .click({ modifiers: ['Shift'] })
    await expect(selectedRows(page)).toHaveCount(3)

    await page.keyboard.press('Escape')
    await expect(selectedRows(page)).toHaveCount(0)
  })
})
