/**
 * E2E — the keyboard shortcuts sheet (`?`): its filter narrows the catalog to
 * the shortcuts that match and says so when none does, and its footer button
 * opens Settings › Keyboard, where the shortcuts are rebound. Frontend-only,
 * so the mock lane shows every failure.
 */

import type { Page } from '@playwright/test'

import { activeSheet, expect, test, waitForBoot } from './helpers'

async function openShortcutsSheet(page: Page) {
  // Off the editor, where `?` is a character.
  await page.locator('header').first().click()
  await page.keyboard.type('?')
  const sheet = activeSheet(page)
  await expect(sheet.getByRole('heading', { name: 'Quick reference' })).toBeVisible()
  return sheet
}

test.describe('Keyboard shortcuts sheet @settings', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('typing as the sheet opens lands in its filter', async ({ page }) => {
    // The overlay chunks load once the app is idle.
    await page.evaluate(() => new Promise<void>((done) => requestIdleCallback(() => done())))
    await page.waitForLoadState('networkidle')
    await page.locator('header').first().click()

    await page.keyboard.type('?sidebar', { delay: 40 })
    await expect(activeSheet(page).getByRole('textbox', { name: 'Filter shortcuts' })).toHaveValue(
      'sidebar',
    )
  })

  test('the filter narrows the shortcuts and says when none matches', async ({ page }) => {
    const sheet = await openShortcutsSheet(page)
    const actions = sheet.getByTestId('shortcuts-list-table').locator('tr:has(kbd) td:last-child')
    const filter = sheet.getByRole('textbox', { name: 'Filter shortcuts' })

    await filter.fill('sidebar')
    await expect(actions).toHaveText(['Toggle sidebar'])
    await expect(sheet.getByTestId('shortcuts-filter-empty')).toHaveCount(0)

    await filter.fill('zzqx')
    await expect(sheet.getByTestId('shortcuts-filter-empty')).toHaveText(
      'No shortcuts match your filter',
    )
    await expect(actions).toHaveCount(0)
  })

  test('Customize in Settings opens Settings › Keyboard', async ({ page }) => {
    const sheet = await openShortcutsSheet(page)
    await sheet.getByRole('button', { name: 'Customize in Settings' }).click()

    await expect(sheet).toHaveCount(0)
    await expect(page.getByRole('tab', { name: 'Keyboard', exact: true })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    await expect(page.getByTestId('settings-panel-keyboard')).toBeVisible()
  })
})
