/**
 * Custom CSS: Settings › Appearance takes a user stylesheet, applied
 * after the app's own, with a switch that turns it off. A snippet that sets a
 * documented token changes what it colours; the switch restores it; both stay
 * across navigating away and back. A sheet that hides the whole app is turned
 * off through the `agaric://settings/safe-mode` deep link.
 */

import type { Page } from '@playwright/test'

import {
  emitMockEvent,
  expect,
  navigateToView,
  openPage,
  openSettingsTab,
  test,
  tokenColor,
  waitForBoot,
} from './helpers'

const CUSTOM = 'rgb(10, 120, 200)'

function background(page: Page): Promise<string> {
  return page.locator('body').evaluate((el) => getComputedStyle(el).backgroundColor)
}

async function openAppearance(page: Page): Promise<void> {
  await navigateToView(page, 'Settings')
  await openSettingsTab(page, 'Appearance')
}

const stylesheet = (page: Page) => page.getByRole('textbox', { name: 'Custom CSS stylesheet' })
const offSwitch = (page: Page) => page.getByRole('switch', { name: 'Custom CSS' })

test.describe('custom CSS @settings', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('a snippet sets --background, the switch turns it off, and both stay', async ({ page }) => {
    const original = await background(page)
    expect(original).not.toBe(CUSTOM)
    await openAppearance(page)

    await stylesheet(page).fill(`:root { --background: ${CUSTOM}; }`)
    await expect.poll(() => background(page)).toBe(CUSTOM)

    await navigateToView(page, 'Journal')
    await expect.poll(() => background(page)).toBe(CUSTOM)
    await openAppearance(page)
    await expect(stylesheet(page)).toHaveValue(`:root { --background: ${CUSTOM}; }`)

    await offSwitch(page).click()
    await expect(offSwitch(page)).not.toBeChecked()
    await expect.poll(() => background(page)).toBe(original)

    await navigateToView(page, 'Journal')
    await expect.poll(() => background(page)).toBe(original)
    await openAppearance(page)
    await expect(offSwitch(page)).not.toBeChecked()

    await offSwitch(page).press('Space')
    await expect.poll(() => background(page)).toBe(CUSTOM)
  })

  test('a stylesheet’s fonts win over the note typeface picked in Settings', async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('agaric:note-font', 'literata')
      localStorage.setItem('agaric-custom-css', ':root { --font-sans: Sheet Sans; }')
    })
    await page.reload()
    const button = page.getByTestId('header-search-button')
    await expect(button).toHaveCSS('font-family', '"Sheet Sans"')

    await openPage(page, 'Projects')
    const note = page.getByTestId('block-static').first()
    // The picked face for the notes, falling back to the sheet's.
    await expect(note).toHaveCSS('font-family', '"Literata Variable", "Sheet Sans"')

    await openAppearance(page)
    await stylesheet(page).fill(':root { --font-note: Sheet Serif; }')
    await openPage(page, 'Projects')
    await expect(note).toHaveCSS('font-family', '"Sheet Serif"')

    // Inter is the interface font, so `--font-sans` sets the notes too.
    await openAppearance(page)
    await stylesheet(page).fill(':root { --font-sans: Sheet Sans; }')
    await page
      .getByRole('radiogroup', { name: 'Note typeface' })
      .getByRole('radio', { name: 'Inter', exact: true })
      .click()
    await openPage(page, 'Projects')
    await expect(note).toHaveCSS('font-family', '"Sheet Sans"')
  })

  test('a stylesheet’s code font wins over the code typeface picked in Settings', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      localStorage.setItem('agaric:code-font', '{"face":"jetbrains-mono","name":""}')
      localStorage.setItem('agaric-custom-css', ':root { --font-mono: Sheet Mono; }')
    })
    await page.reload()
    await openAppearance(page)
    await expect(stylesheet(page)).toHaveCSS('font-family', '"Sheet Mono"')
    await offSwitch(page).click()
    await expect(stylesheet(page)).toHaveCSS('font-family', /^"JetBrains Mono Variable"/)
  })

  for (const scheme of ['light', 'dark'] as const) {
    test(`the sheet wins over a look, ${scheme}`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme })
      await page.addInitScript(() => localStorage.setItem('agaric:look', 'spore'))
      await page.reload()
      await expect(page.locator('html')).toHaveAttribute('data-look', 'spore')
      await openAppearance(page)
      await stylesheet(page).fill(
        `:root { --background: ${CUSTOM}; --radius: 1rem; --font-note: Sheet Serif; }`,
      )
      await expect.poll(() => background(page)).toBe(CUSTOM)
      expect(
        await page.evaluate(() =>
          getComputedStyle(document.documentElement).getPropertyValue('--radius'),
        ),
      ).toBe('1rem')
      await openPage(page, 'Projects')
      await expect(page.getByTestId('block-static').first()).toHaveCSS(
        'font-family',
        '"Sheet Serif"',
      )
    })
  }

  test('a stylesheet’s colours win over the accent picked in Settings', async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('agaric:accent', 'accent-rose')
      localStorage.setItem('agaric-custom-css', ':root { --primary: rgb(10, 120, 200); }')
    })
    await page.reload()
    await openPage(page, 'Projects')
    expect(await tokenColor(page, '--primary')).toBe(CUSTOM)
    // What the sheet leaves alone still takes the accent.
    expect(await tokenColor(page, '--icon')).toBe(await tokenColor(page, '--accent-ink'))
    expect(await tokenColor(page, '--icon')).not.toBe(CUSTOM)
  })

  test('a stored stylesheet applies from boot, and not while switched off', async ({ page }) => {
    await page.addInitScript((value) => {
      localStorage.setItem('agaric-custom-css', `:root { --background: ${value}; }`)
    }, CUSTOM)
    await page.reload()
    await expect(page.getByRole('button', { name: 'Journal', exact: true })).toBeVisible()
    await expect.poll(() => background(page)).toBe(CUSTOM)

    await page.addInitScript(() => localStorage.setItem('agaric-custom-css-enabled', 'false'))
    await page.reload()
    await expect(page.getByRole('button', { name: 'Journal', exact: true })).toBeVisible()
    expect(await background(page)).not.toBe(CUSTOM)
  })

  test('a sheet that hides everything is turned off by the safe-mode link', async ({ page }) => {
    await openAppearance(page)
    await stylesheet(page).fill('* { display: none !important; }')
    await expect(page.getByRole('button', { name: 'Journal', exact: true })).toBeHidden()

    await emitMockEvent(page, 'deeplink:open-settings', { tab: 'safe-mode' })
    await expect(offSwitch(page)).not.toBeChecked()
    await expect(page.getByRole('tab', { name: 'Appearance' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    await expect(page.getByRole('button', { name: 'Journal', exact: true })).toBeVisible()
    await expect(stylesheet(page)).toHaveValue('* { display: none !important; }')
  })
})
