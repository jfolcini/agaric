/**
 * Settings › General › *View at startup*, end to end. The setting is read
 * only while the app boots, so this spec reloads: a reload is the startup
 * it changes. The mock re-seeds on reload; the preference lives in
 * localStorage and survives.
 */

import { expect, navigateToView, openSettingsTab, test, waitForBoot } from './helpers'

test.describe('View at startup @settings @journal @boot', () => {
  test('the app opens on the journal stream once it is chosen, and where it left off by default', async ({
    page,
  }) => {
    await waitForBoot(page)

    // Default: the app reopens the view it was closed on.
    await navigateToView(page, 'Pages')
    await page.reload()
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Pages')

    await navigateToView(page, 'Settings')
    await openSettingsTab(page, 'General')
    await page.getByRole('combobox', { name: 'View at startup' }).click()
    await page.getByRole('option', { name: 'Journal stream', exact: true }).click()
    await expect(page.getByRole('combobox', { name: 'View at startup' })).toHaveText(
      'Journal stream',
    )

    await navigateToView(page, 'Pages')
    await page.reload()
    await expect(page.getByRole('tab', { name: 'Continuous stream view' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
  })
})
