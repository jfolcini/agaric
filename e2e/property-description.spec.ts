// @real-backend
import type { Page } from '@playwright/test'

import {
  expect,
  navigateToView,
  openPropertySheet,
  openSettingsTab,
  test,
  waitForBoot,
} from './helpers'

/**
 * Settings › Properties says what each property is for: a built-in's row
 * carries the app's own line, and a user property's row the description its
 * sheet saves. The seeded Personal space declares `context` (text). The
 * description is read back after leaving Settings and coming back.
 */

test.beforeEach(async ({ page }) => {
  await waitForBoot(page)
})

async function openProperties(page: Page): Promise<void> {
  await navigateToView(page, 'Settings')
  await openSettingsTab(page, 'Properties')
}

function panel(page: Page) {
  return page.locator('[data-testid="settings-panel-properties"]')
}

test.describe('Property descriptions @settings @editor', () => {
  test('a built-in says what it is for, and a user property keeps the description its sheet saves', async ({
    page,
  }) => {
    await openProperties(page)
    await panel(page).getByRole('button', { name: 'Built-in properties' }).click()
    await expect(panel(page).getByTestId('property-description-due_date')).toHaveText(
      'The day a task must be done by. The Agenda shows it, and its flag turns red once the day has passed.',
    )
    await expect(panel(page).getByTestId('property-description-context')).toHaveCount(0)

    const sheet = await openPropertySheet(page, 'context')
    await sheet.getByRole('textbox', { name: 'Description' }).fill('Where the task happens')
    await sheet.getByRole('button', { name: 'Save' }).click()
    await expect(panel(page).getByTestId('property-description-context')).toHaveText(
      'Where the task happens',
    )

    await navigateToView(page, 'Journal')
    await openProperties(page)
    await expect(panel(page).getByTestId('property-description-context')).toHaveText(
      'Where the task happens',
    )
    await expect(
      panel(page).getByRole('button', { name: 'Edit property context', exact: true }),
    ).toHaveAccessibleDescription('Where the task happens')
  })
})
