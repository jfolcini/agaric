/**
 * E2E — Settings › GitHub & GitLab on the mock: connecting GitHub with a token,
 * adding and removing a GitLab server, on a desktop window and on a phone.
 *
 * The mock accepts any token but `bad-token` and names its account `mock-user`
 * (`src/lib/tauri-mock/handlers/integrations.ts`). The real backend checks a
 * token with GitHub or GitLab over the network, which no e2e lane reaches, so
 * the spec is not on the bridge.
 */

import { devices } from '@playwright/test'

import {
  expect,
  navigateMobile,
  navigateToView,
  openSettingsTab,
  test,
  waitForBoot,
} from './helpers'

const TAB = 'GitHub & GitLab'

test.describe('Settings › GitHub & GitLab @settings', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await navigateToView(page, 'Settings')
    await openSettingsTab(page, TAB)
  })

  test('a connected GitHub account stays across a visit away, and Disconnect forgets it', async ({
    page,
  }) => {
    const panel = page.getByTestId('settings-panel-integrations')
    const token = panel.getByLabel('Access token', { exact: true })
    const connect = panel.getByRole('button', { name: 'Connect', exact: true })

    await token.fill('bad-token')
    await connect.click()
    await expect(panel.getByRole('alert')).toHaveText('GitHub rejected this token')

    await token.fill('ghp_e2e')
    await connect.click()
    await expect(panel.getByText('Connected as @mock-user', { exact: true })).toBeVisible()
    await expect(token).toHaveCount(0)

    await navigateToView(page, 'Journal')
    await navigateToView(page, 'Settings')
    await openSettingsTab(page, TAB)
    await expect(panel.getByText('Connected as @mock-user', { exact: true })).toBeVisible()

    await panel.getByRole('button', { name: 'Disconnect', exact: true }).click()
    await page
      .getByRole('alertdialog', { name: 'Disconnect GitHub?' })
      .getByRole('button', { name: 'Disconnect', exact: true })
      .click()
    await expect(token).toBeVisible()
    // The Disconnect button went with the connection; focus lands on the card.
    await expect(panel.getByRole('heading', { name: 'GitHub', exact: true })).toBeFocused()
  })

  test('gitlab.com is added without a token, then removed', async ({ page }) => {
    const panel = page.getByTestId('settings-panel-integrations')

    await panel.getByRole('button', { name: 'Add server', exact: true }).click()
    const row = panel.getByRole('listitem').filter({ hasText: 'gitlab.com' })
    await expect(row).toContainText('Public projects only, no token')

    await row.getByRole('button', { name: 'Remove gitlab.com', exact: true }).click()
    await page
      .getByRole('alertdialog', { name: 'Remove gitlab.com?' })
      .getByRole('button', { name: 'Remove', exact: true })
      .click()
    await expect(panel.getByText('No GitLab servers yet', { exact: true })).toBeVisible()
    await expect(panel.getByRole('heading', { name: 'GitLab', exact: true })).toBeFocused()
  })
  test('Replace token: Cancel and a rejected token keep the connection, a good token saves and closes the form', async ({
    page,
  }) => {
    const panel = page.getByTestId('settings-panel-integrations')
    const token = panel.getByLabel('Access token', { exact: true })
    const connected = panel.getByText('Connected as @mock-user', { exact: true })
    const replace = panel.getByRole('button', { name: 'Replace token', exact: true })
    const saveToken = panel.getByRole('button', { name: 'Save token', exact: true })

    await token.fill('ghp_e2e')
    await panel.getByRole('button', { name: 'Connect', exact: true }).click()
    await expect(connected).toBeVisible()

    await replace.click()
    await expect(token).toBeFocused()
    await panel.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(token).toHaveCount(0)
    await expect(replace).toBeFocused()

    await replace.click()
    await token.fill('bad-token')
    await saveToken.click()
    await expect(panel.getByRole('alert')).toHaveText('GitHub rejected this token')
    await expect(connected).toBeVisible()

    await token.fill('ghp_replaced')
    await saveToken.click()
    await expect(token).toHaveCount(0)
    await expect(replace).toBeFocused()

    await navigateToView(page, 'Journal')
    await navigateToView(page, 'Settings')
    await openSettingsTab(page, TAB)
    await expect(connected).toBeVisible()
    await expect(token).toHaveCount(0)
  })

  test('a self-hosted GitLab server added with a token stays across a visit away', async ({
    page,
  }) => {
    const panel = page.getByTestId('settings-panel-integrations')

    await panel.getByLabel('Server address', { exact: true }).fill('gitlab.example.com')
    await panel.getByLabel('Access token (optional)', { exact: true }).fill('glpat-e2e')
    await panel.getByRole('button', { name: 'Add server', exact: true }).click()
    const row = panel.getByRole('listitem').filter({ hasText: 'gitlab.example.com' })
    await expect(row).toContainText('Connected as @mock-user')

    await navigateToView(page, 'Journal')
    await navigateToView(page, 'Settings')
    await openSettingsTab(page, TAB)
    await expect(panel.getByRole('listitem')).toHaveCount(1)
    await expect(row).toContainText('Connected as @mock-user')
  })
})

test.describe('Settings › GitHub & GitLab on a phone @settings @mobile', () => {
  const pixel = devices['Pixel 7']
  test.use({
    viewport: pixel.viewport,
    hasTouch: pixel.hasTouch,
    isMobile: pixel.isMobile,
    deviceScaleFactor: pixel.deviceScaleFactor,
    userAgent: pixel.userAgent,
  })

  test('a token added on the phone connects GitHub', async ({ page }) => {
    await waitForBoot(page)
    await navigateMobile(page, 'Settings')
    await openSettingsTab(page, TAB)
    const panel = page.getByTestId('settings-panel-integrations')

    await panel.getByLabel('Access token', { exact: true }).fill('ghp_phone')
    await panel.getByRole('button', { name: 'Connect', exact: true }).click()

    await expect(panel.getByText('Connected as @mock-user', { exact: true })).toBeVisible()
  })
})
