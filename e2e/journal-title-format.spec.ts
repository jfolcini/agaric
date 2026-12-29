// @real-backend
/**
 * A journal page's title follows Settings › General › Journal date format
 * outside the journal too: in the `[[` picker and in a list's source
 * link. Only the display changes: the picker still finds the day by its stored
 * `YYYY-MM-DD` title, and the link it inserts names that page.
 *
 * The preference is localStorage-backed and the seed's journal page is
 * titled with today's date, read from the real clock: the backend dates the
 * seed by its own, which `page.clock` does not move.
 */

import type { Page } from '@playwright/test'

import {
  activeSuggestionList,
  chooseSelectOption,
  expect,
  focusBlock,
  navigateToView,
  openPage,
  openSettingsTab,
  saveBlock,
  test,
  waitForBoot,
} from './helpers'

const pad = (n: number) => String(n).padStart(2, '0')
const today = new Date()
const ISO = `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`
const SHOWN = `${pad(today.getDate())}/${pad(today.getMonth() + 1)}/${today.getFullYear()}`

async function chooseSlashFormat(page: Page): Promise<void> {
  await navigateToView(page, 'Settings')
  await openSettingsTab(page, 'General')
  await chooseSelectOption(page, 'Journal date format', 'DD/MM/YYYY (e.g. 17/06/2026)')
}

test.describe('journal titles in the journal date format outside the journal @settings @journal @editor', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await chooseSlashFormat(page)
  })

  test('the [[ picker shows the day in the format and finds it by its stored date', async ({
    page,
  }) => {
    await openPage(page, 'Getting Started')
    await focusBlock(page)
    await page.keyboard.press('End')
    await page.keyboard.type(` [[${ISO.slice(0, 7)}`, { delay: 30 })

    const items = activeSuggestionList(page).getByTestId('suggestion-item')
    await expect(items.filter({ hasText: SHOWN })).toHaveCount(1)
    await expect(items.filter({ hasText: ISO })).toHaveCount(0)

    await items.filter({ hasText: SHOWN }).click()
    await saveBlock(page)
    // The chip in block text keeps the stored title, as the page's own text does.
    await expect(
      page.locator('[data-testid="block-static"] [data-testid="block-link-chip"]', {
        hasText: ISO,
      }),
    ).toHaveCount(1)
  })

  test('the Agenda source link shows the day in the format', async ({ page }) => {
    await navigateToView(page, 'Journal')
    await page.getByRole('tab', { name: 'Agenda view' }).click()

    const row = page.getByTestId('agenda-results-item').filter({ hasText: 'Buy groceries' })
    await expect(row.getByRole('link', { name: SHOWN })).toBeVisible()
  })
})
