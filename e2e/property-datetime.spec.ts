// @real-backend
import type { Locator, Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  activeMenu,
  activePopover,
  activeSheet,
  answerHeld,
  chooseSelectOption,
  expect,
  holdAnswer,
  ipc,
  navigateToView,
  openPage,
  openSettingsTab,
  reopenPage,
  settleBackend,
  test,
  waitForBoot,
} from './helpers'

/**
 * #6758, mock lane: a `datetime` property declared in Settings › Properties,
 * set on a block through the Property Drawer as a local date and time, shown
 * on its chip in local time and stored as its canonical UTC value. The browser
 * runs in Berlin (UTC+1 in November) so 09:30 there is 08:30Z.
 */

const GS_1 = SEED_IDS.BLOCK_GS_1

test.use({ timezoneId: 'Europe/Berlin' })

function blockRow(page: Page, blockId: string): Locator {
  return page.locator(`[data-testid="sortable-block"][data-block-id="${blockId}"]`)
}

async function openBlockDrawer(page: Page, blockId: string): Promise<Locator> {
  await blockRow(page, blockId).click({ button: 'right' })
  await activeMenu(page)
    .getByRole('menuitem', { name: /^Properties/ })
    .click()
  const sheet = activeSheet(page)
  await expect(sheet.getByText('Block Properties')).toBeVisible()
  return sheet
}

test.beforeEach(async ({ page }) => {
  await waitForBoot(page)
})

test.describe('Datetime property @editor @pages', () => {
  test('a local date and time set in the drawer shows on the chip and persists as UTC', async ({
    page,
  }) => {
    await navigateToView(page, 'Settings')
    await openSettingsTab(page, 'Properties')
    const settings = page.getByTestId('settings-panel-properties')
    await settings.getByRole('textbox', { name: 'Property key' }).fill('standup')
    await chooseSelectOption(page, 'Type', 'date and time')
    await settings.getByRole('button', { name: 'Create', exact: true }).click()
    await expect(settings.getByRole('listitem').filter({ hasText: 'Standup' })).toContainText(
      'date and time',
    )

    await openPage(page, 'Getting Started')
    const sheet = await openBlockDrawer(page, GS_1)
    await sheet.getByRole('button', { name: 'Add property', exact: true }).click()
    await activePopover(page)
      .getByRole('button', { name: 'Standup date and time', exact: true })
      .click()
    await sheet.getByRole('button', { name: 'Standup value, date', exact: true }).click()
    await activePopover(page).getByRole('textbox', { name: 'Type a date' }).fill('2026-11-14')
    // The day is saved at once, with the time it is; that answer comes after the time is typed.
    await holdAnswer(page, 'set_property')
    await page.keyboard.press('Enter')
    const time = sheet.getByLabel('Standup value, time', { exact: true })
    // WebKit's own time field made 1:00 of these figures.
    await time.fill('930')
    await answerHeld(page)
    await settleBackend(page)
    await expect(time).toHaveValue('930')
    await time.press('Enter')
    await expect
      .poll(
        async () =>
          (
            await ipc<{ value_date: string | null } | null>(page, 'get_property', {
              blockId: GS_1,
              key: 'standup',
            })
          )?.value_date,
      )
      .toBe('2026-11-14T08:30Z')
    await sheet.getByRole('button', { name: 'Close', exact: true }).click()
    // The chip's text leaves the year out for part of the test's life, its name never does.
    const chip = blockRow(page, GS_1).getByRole('group', {
      name: /^Standup: .*November 14, 2026 09:30$/,
    })
    await expect(chip).toBeVisible()

    await reopenPage(page, 'Getting Started')
    await expect(chip).toBeVisible()
    const reopened = await openBlockDrawer(page, GS_1)
    await expect(reopened.getByLabel('Standup value, time', { exact: true })).toHaveValue('09:30')
  })
})
