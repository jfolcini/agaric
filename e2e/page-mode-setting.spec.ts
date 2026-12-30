/**
 * Page mode's setting and switch against the mock backend: Settings ›
 * Editor › *Edit pages as* opens pages in page mode; a page header's Blocks |
 * Page switch, and Ctrl+Shift+M, change only the page on screen; a page over
 * page mode's cap keeps block mode and the switch says why; a phone offers
 * both, the switch as a *Page actions* row. Axe on the settings row and the switch.
 */

import { devices, type Page } from '@playwright/test'

import {
  axeViolations,
  expect,
  navigateMobile,
  navigateToView,
  openPageMobile,
  openSettingsTab,
  test,
  waitForBoot,
} from './helpers'
import { seedPage } from './page-mode'

const EDITOR = '[data-testid="page-mode-editor"]'

async function openViaPalette(page: Page, title: string): Promise<void> {
  await page.keyboard.press('Escape')
  await page.keyboard.press('Control+k')
  await page.getByRole('dialog').locator('[cmdk-input]').fill(title)
  await page.locator('[cmdk-item]').filter({ hasText: title }).first().waitFor()
  await page.keyboard.press('Enter')
  await expect(page.locator('[aria-label="Page title"]')).toHaveText(title)
}

function modeSwitch(page: Page, name: 'Blocks' | 'Page') {
  return page.getByRole('radiogroup', { name: 'Editing mode' }).getByRole('radio', { name })
}

async function chooseInSettings(page: Page, mode: 'Blocks' | 'Page'): Promise<void> {
  await navigateToView(page, 'Settings')
  await openSettingsTab(page, 'Editor')
  await page.getByRole('combobox', { name: 'Edit pages as' }).click()
  await page.getByRole('option', { name: mode, exact: true }).click()
  await expect(page.getByRole('combobox', { name: 'Edit pages as' })).toHaveText(mode)
}

test.describe('page mode’s setting and switch (#5691) @editor @pages @settings @mobile', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('Edit pages as: Page opens pages in page mode, and the row passes axe', async ({ page }) => {
    await seedPage(page, 'By the setting', [
      [0, 'alpha'],
      [0, 'beta'],
    ])
    await chooseInSettings(page, 'Page')
    expect(await axeViolations(page, '[data-testid="edit-mode-select"]')).toEqual([])
    expect(await axeViolations(page, 'main')).toEqual([])

    await openViaPalette(page, 'By the setting')

    await expect(page.locator(`${EDITOR} [data-page-block]`)).toHaveCount(2)
    await expect(modeSwitch(page, 'Page')).toHaveAttribute('aria-checked', 'true')

    await chooseInSettings(page, 'Blocks')
    await openViaPalette(page, 'By the setting')
    await expect(page.locator('[data-testid="block-static"]').first()).toBeVisible()
    await expect(page.locator(EDITOR)).toHaveCount(0)
  })

  test('the switch and Ctrl+Shift+M change only the page on screen', async ({ page }) => {
    await seedPage(page, 'Switched here', [[0, 'alpha']])
    await seedPage(page, 'Not switched', [[0, 'beta']])
    await openViaPalette(page, 'Switched here')
    // How the selected item looks, read off Blocks while it is the selected one.
    const selectedLook = await modeSwitch(page, 'Blocks').evaluate(
      (el) => getComputedStyle(el).backgroundColor,
    )

    await page.keyboard.press('Control+Shift+M')
    await expect(page.locator(EDITOR)).toBeVisible()
    expect(await axeViolations(page, '[role="radiogroup"]')).toEqual([])
    await expect(modeSwitch(page, 'Page')).toHaveCSS('background-color', selectedLook)
    await expect(modeSwitch(page, 'Blocks')).not.toHaveCSS('background-color', selectedLook)

    await openViaPalette(page, 'Not switched')
    await expect(page.locator('[data-testid="block-static"]').first()).toBeVisible()
    await expect(modeSwitch(page, 'Blocks')).toHaveAttribute('aria-checked', 'true')

    await modeSwitch(page, 'Page').click()
    await expect(page.locator(EDITOR)).toBeVisible()
    await page.locator(EDITOR).click()
    await page.keyboard.press('Control+Shift+M')
    await expect(page.locator('[data-testid="block-editor"]')).toBeVisible()
  })

  test('a page over the block cap keeps block mode, the switch saying why, even with the setting on Page', async ({
    page,
  }) => {
    await page.addInitScript(() => Object.assign(window, { __pageModeBlockCap: 5 }))
    await waitForBoot(page)
    await seedPage(
      page,
      'Over the cap',
      Array.from({ length: 6 }, (_, i) => [0, `block ${i}`] as const),
    )
    await chooseInSettings(page, 'Page')

    await openViaPalette(page, 'Over the cap')

    const why = 'Page mode opens pages of up to 5 blocks; this one has 6.'
    await expect(page.locator('[data-testid="block-static"]').first()).toBeVisible()
    await expect(page.locator(EDITOR)).toHaveCount(0)
    const pageRadio = modeSwitch(page, 'Page')
    await expect(pageRadio).toHaveAttribute('aria-disabled', 'true')
    expect(await axeViolations(page, '[role="radiogroup"]')).toEqual([])
    const info = 'Why page mode is unavailable'
    await page.getByRole('button', { name: info, exact: true }).click()
    await expect(page.getByRole('dialog', { name: info })).toHaveText(why)
    await page.keyboard.press('Escape')

    await page.keyboard.press('Control+Shift+M')
    await expect(page.getByText(why).last()).toBeVisible()
    await expect(page.locator(EDITOR)).toHaveCount(0)
    await expect(page.locator('[data-testid="block-static"]').first()).toBeVisible()
  })
})

test.describe('on a phone (#5691) @editor @pages @settings @mobile', () => {
  const iPhone13 = devices['iPhone 13']
  test.use({
    viewport: iPhone13.viewport,
    hasTouch: iPhone13.hasTouch,
    isMobile: iPhone13.isMobile,
    deviceScaleFactor: iPhone13.deviceScaleFactor,
    userAgent: iPhone13.userAgent,
  })

  test('the setting and the switch are offered, and the setting opens pages in page mode', async ({
    page,
  }) => {
    await page.addInitScript(() => localStorage.setItem('agaric-edit-mode', 'page'))
    await waitForBoot(page)
    await seedPage(page, 'On a phone', [[0, 'alpha']])

    await openPageMobile(page, 'On a phone')

    await expect(page.locator(EDITOR)).toBeVisible()
    await expect(page.locator('[data-testid="block-static"]')).toHaveCount(0)
    await expect(page.getByRole('radiogroup', { name: 'Editing mode' })).toHaveCount(0)
    await page.getByRole('button', { name: 'Page actions', exact: true }).tap()
    await expect(page.getByRole('menuitem', { name: 'Edit as blocks', exact: true })).toBeVisible()
    await page.keyboard.press('Escape')

    await navigateMobile(page, 'Settings')
    await openSettingsTab(page, 'Editor')
    await expect(page.getByTestId('emoji-picker-toggle')).toBeVisible()
    await expect(page.getByRole('combobox', { name: 'Edit pages as' })).toBeVisible()
  })
})
