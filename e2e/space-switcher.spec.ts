import { devices } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  expect,
  navigateMobile,
  openMobileSidebar,
  openSettingsTab,
  test,
  waitForBoot,
} from './helpers'

/**
 * Each space switcher option carries its space's colour dot, as the trigger and
 * Settings › Spaces do. The seed colours Personal emerald and Work
 * blue (`src/lib/tauri-mock/seed.ts`).
 */
const ACCENTS = [
  ['Personal', /accent-emerald/],
  ['Work', /accent-blue/],
] as const

test.describe('Space switcher options show their space colour (#7040) @spaces', () => {
  test.use({ viewport: { width: 1440, height: 900 } })

  test('each desktop option has its dot, and the trigger keeps one', async ({ page }) => {
    await waitForBoot(page)
    const trigger = page.getByRole('combobox', { name: 'Switch space', exact: true })
    // The option's dot sits outside the text Radix copies into the trigger.
    await expect(trigger.locator('[data-testid$="-dot"]')).toHaveCount(1)
    await trigger.click()
    for (const [name, accent] of ACCENTS) {
      await expect(
        page.getByRole('option', { name, exact: true }).getByTestId('space-option-dot'),
      ).toHaveAttribute('style', accent)
    }
  })
})

test.describe('Space switcher on a phone shows each space colour (#7040) @spaces @mobile', () => {
  const iPhone13 = devices['iPhone 13']
  test.use({
    viewport: { width: 412, height: 915 },
    hasTouch: iPhone13.hasTouch,
    isMobile: iPhone13.isMobile,
    userAgent: iPhone13.userAgent,
  })

  test('each row of the menu sheet has its dot', async ({ page }) => {
    await waitForBoot(page)
    const drawer = await openMobileSidebar(page)
    await drawer.getByLabel('Switch space', { exact: true }).tap()
    const sheet = page.getByRole('dialog', { name: 'Switch space' })
    for (const [name, accent] of ACCENTS) {
      await expect(
        sheet.getByRole('button', { name, exact: true }).getByTestId('space-option-dot'),
      ).toHaveAttribute('style', accent)
    }
  })

  test('tapping a row of the menu sheet switches to that space and closes the drawer', async ({
    page,
  }) => {
    await waitForBoot(page)
    const drawer = await openMobileSidebar(page)
    const trigger = drawer.getByLabel('Switch space', { exact: true })
    await trigger.tap()
    const sheet = page.getByRole('dialog', { name: 'Switch space' })
    await sheet.getByRole('button', { name: 'Work', exact: true }).tap()

    await expect(sheet).toHaveCount(0)
    await expect(page.getByTestId('space-top-stripe')).toHaveAttribute(
      'data-space-id',
      SEED_IDS.SPACE_WORK,
    )
    await expect(drawer).toHaveCount(0)
    await openMobileSidebar(page)
    await expect(trigger).toHaveText('Work')
    await trigger.tap()
    await expect(sheet.getByRole('button', { name: 'Work', exact: true })).toHaveAttribute(
      'aria-current',
      'true',
    )
  })

  test('with one space left, the sheet offers Create another space, which opens Settings › Spaces', async ({
    page,
  }) => {
    await waitForBoot(page)
    await navigateMobile(page, 'Settings')
    await openSettingsTab(page, 'Spaces')
    const panel = page.getByTestId('settings-panel-spaces')
    // Rows sort by name: Personal, then the seeded empty Work.
    const workRow = panel.locator('[data-slot="space-manage-row"]').nth(1)
    await expect(workRow.getByRole('textbox', { name: 'Rename space' })).toHaveValue('Work')
    await workRow.getByRole('button', { name: 'Delete space Work', exact: true }).tap()
    await page
      .getByRole('dialog', { name: 'Delete the space “Work”?' })
      .getByRole('button', { name: 'Delete space', exact: true })
      .tap()
    await expect(panel.locator('[data-slot="space-manage-row"]')).toHaveCount(1)

    await navigateMobile(page, 'Journal')
    await expect(panel).toHaveCount(0)
    const drawer = await openMobileSidebar(page)
    await drawer.getByLabel('Switch space', { exact: true }).tap()
    await page
      .getByRole('dialog', { name: 'Switch space' })
      .getByRole('button', { name: 'Create another space…', exact: true })
      .tap()

    await expect(panel.getByRole('button', { name: 'Create new space', exact: true })).toBeVisible()
  })
})
