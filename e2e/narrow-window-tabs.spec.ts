/**
 * E2E — a desktop window below the phone breakpoint, with a mouse and no
 * touch. Only a touch phone drops the tab bar, the tab shortcuts and the
 * header's date controls; a half-tiled window keeps them.
 */

import type { Page } from '@playwright/test'

import { expect, navigateToView, openPageInNewTab, test, waitForBoot } from './helpers'

async function chord(page: Page, key: string): Promise<void> {
  await page.keyboard.down('Control')
  await page.keyboard.press(key)
  await page.keyboard.up('Control')
}

test.describe('A narrow mouse window @pages @journal', () => {
  test.use({ viewport: { width: 700, height: 900 } })

  test('keeps the tab bar and its shortcuts', async ({ page }) => {
    await waitForBoot(page)
    await navigateToView(page, 'Pages')
    await page.getByText('Getting Started', { exact: true }).click()
    await expect(page.locator('[aria-label="Page title"]')).toHaveText('Getting Started')
    const tabs = page.getByRole('tab')

    await openPageInNewTab(page, 'Quick Notes')
    await expect(tabs).toHaveCount(2)
    await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true')

    await chord(page, 'Tab')
    await expect(tabs.nth(0)).toHaveAttribute('aria-selected', 'true')

    await chord(page, 'w')
    await expect(page.getByRole('tablist')).toHaveCount(0)
  })

  test('keeps the open tab on the strip as the window narrows', async ({ page }) => {
    await waitForBoot(page)
    for (const title of ['Getting Started', 'Quick Notes', 'Projects', 'Meetings']) {
      await openPageInNewTab(page, title)
    }
    const open = page.getByRole('tab', { name: 'Meetings' })
    await expect(open).toBeInViewport({ ratio: 1 })
    await page.setViewportSize({ width: 420, height: 900 })
    await expect(open).toBeInViewport({ ratio: 1 })
  })

  // Outside the journal the header's date control is Today alone.
  test('keeps the header’s Today', async ({ page }) => {
    await waitForBoot(page)
    await navigateToView(page, 'Pages')
    const header = page.locator('header').first()
    await header.getByRole('button', { name: 'Go to today', exact: true }).click()
    await expect(page.getByTestId('journal-header')).toBeVisible()
  })
})
