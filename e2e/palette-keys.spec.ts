/**
 * The command palette's own keys (`handleListKeyDown` in `CommandPalette.tsx`):
 * a digit with an empty commands query runs that row, and Backspace on an empty
 * commands query returns to search. Ctrl+Enter and Tab are left to the chrome area.
 */

import type { Page } from '@playwright/test'

import { expect, expectViewLoaded, navigateToView, test, waitForBoot } from './helpers'

const COMMANDS_PLACEHOLDER = 'Run a command…'

/** Open the palette in commands mode from the Pages view, off its filter box. */
async function openCommands(page: Page) {
  await navigateToView(page, 'Pages')
  await expectViewLoaded(page, 'Pages')
  await page.getByRole('heading', { level: 1 }).click()
  await page.keyboard.press('Control+p')
  const input = page.getByTestId('command-palette-input')
  await expect(input).toBeFocused()
  await expect(input).toHaveAttribute('placeholder', COMMANDS_PLACEHOLDER)
  return input
}

test.describe('Command palette keys @search', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('a digit with an empty query runs that row; after a query it is typed', async ({ page }) => {
    const input = await openCommands(page)
    const rows = page.getByTestId('command-palette').locator('[cmdk-item]')
    await expect(rows.first()).toBeVisible()
    const names = await rows.allTextContents()
    const n = names.findIndex((name) => name.includes('Open Tags view')) + 1
    expect(n).toBeGreaterThanOrEqual(1)
    expect(n).toBeLessThanOrEqual(9)

    await input.fill('tr')
    await page.keyboard.press(String(n))
    await expect(input).toHaveValue(`tr${n}`)

    await input.fill('')
    await expect(rows.nth(n - 1)).toContainText('Open Tags view')
    await page.keyboard.press(String(n))
    await expect(input).toBeHidden()
    await expectViewLoaded(page, 'Tags')
  })

  test('a page name that starts with a digit is typed, whole, where a page is searched', async ({
    page,
  }) => {
    await page.keyboard.press('Control+k')
    const input = page.getByTestId('command-palette-input')
    await expect(input).toBeFocused()
    // A row the digit could run.
    await expect(page.getByTestId('command-palette').locator('[cmdk-item]').nth(1)).toBeVisible()
    await page.keyboard.type('2026')
    await expect(input).toHaveValue('2026')
  })

  test('Backspace on an empty commands query returns to search', async ({ page }) => {
    const input = await openCommands(page)
    await page.keyboard.press('Backspace')
    await expect(input).toHaveAttribute('placeholder', 'Type to search a page or a block…')
    await expect(input).toBeFocused()
  })
})
