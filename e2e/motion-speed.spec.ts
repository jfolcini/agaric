/**
 * Settings › Appearance › Animations times every overlay's entry and every plain transition, not
 * only the token-driven ones: a Select's list, a dialog, a page link's right-click menu and a bare
 * `transition-*` on a button run at half their duration on Fast and at their own on Full. A duration
 * class on a container times the container alone, not the transitions inside it.
 */

import type { Locator, Page } from '@playwright/test'

import { expect, navigateToView, openSettingsTab, test, waitForBoot } from './helpers'

const durationOf = (target: Locator, property: 'animationDuration' | 'transitionDuration') =>
  target.evaluate((el, key) => getComputedStyle(el)[key], property)

async function openAppearance(page: Page): Promise<void> {
  await navigateToView(page, 'Settings')
  await openSettingsTab(page, 'Appearance')
  await expect(page.getByTestId('settings-panel-appearance')).toBeVisible()
}

const SPEEDS = [
  { motion: 'full', scale: 1 },
  { motion: 'fast', scale: 0.5 },
] as const

test.describe('animation speed reaches every overlay @settings', () => {
  for (const { motion, scale } of SPEEDS) {
    test(`${motion}: overlays and plain transitions run at ${scale}x`, async ({ page }) => {
      await page.addInitScript((m) => localStorage.setItem('agaric-motion', m), motion)
      await waitForBoot(page)
      const s = (ms: number) => `${(ms * scale) / 1000}s`

      // A button's plain transition, and a Select's list.
      const search = page.getByTestId('header-search-button')
      expect(await durationOf(search, 'transitionDuration')).toBe(s(150))
      // Inside the sidebar, whose own width transition is `duration-moderate`.
      const journal = page
        .locator('[data-slot="sidebar"]')
        .getByRole('button', { name: 'Journal', exact: true })
      expect(await durationOf(journal, 'transitionDuration')).toBe(s(150))
      await openAppearance(page)
      await page.getByRole('combobox', { name: 'Note text size' }).click()
      expect(await durationOf(page.getByRole('listbox'), 'animationDuration')).toBe(s(150))
      await page.keyboard.press('Escape')

      // A dialog, timed `duration-moderate`.
      await page.getByTestId('header-search-button').click()
      expect(await durationOf(page.getByRole('dialog'), 'animationDuration')).toBe(s(200))
      await page.keyboard.press('Escape')

      // A page's right-click menu: it enters as the other menus do.
      await navigateToView(page, 'Pages')
      await page.locator('[id^="page-row-"]').first().click({ button: 'right' })
      const menu = page.getByRole('menu').filter({ hasText: 'Open in new tab' })
      await expect(menu).toBeVisible()
      expect(await menu.evaluate((el) => getComputedStyle(el).animationName)).not.toBe('none')
      expect(await durationOf(menu, 'animationDuration')).toBe(s(150))

      // A message, whose own sheet would give it 400 ms at any speed.
      await menu.getByRole('menuitem', { name: 'Copy link' }).click()
      const toast = page.locator('[data-sonner-toast]').first()
      await expect(toast).toBeVisible()
      expect(await durationOf(toast, 'transitionDuration')).toBe(s(200))
    })
  }
})

test.describe('the Animations setting against the OS reduced-motion flag @settings', () => {
  test('Full overrides the OS flag: transitions and overlay entries run', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.addInitScript(() => localStorage.setItem('agaric-motion', 'full'))
    await waitForBoot(page)

    expect(await durationOf(page.getByTestId('header-search-button'), 'transitionDuration')).toBe(
      '0.15s',
    )
    await page.getByTestId('header-search-button').click()
    const dialog = page.getByRole('dialog')
    expect(await dialog.evaluate((el) => getComputedStyle(el).animationName)).not.toBe('none')
    expect(await durationOf(dialog, 'animationDuration')).toBe('0.2s')
  })

  for (const { name, setup } of [
    { name: 'the OS flag', setup: (page: Page) => page.emulateMedia({ reducedMotion: 'reduce' }) },
    {
      name: 'Animations Off',
      setup: (page: Page) => page.addInitScript(() => localStorage.setItem('agaric-motion', 'off')),
    },
  ]) {
    test(`under ${name}, a view switch shows the new view at once, with no blank beat`, async ({
      page,
    }) => {
      await setup(page)
      await waitForBoot(page)
      await expect(page.getByTestId('view-transition-wrapper')).toHaveCSS('opacity', '1')

      // Click and read on the next frame, inside the page.
      const opacity = await page.evaluate(
        () =>
          new Promise<string>((resolve) => {
            const pages = [
              ...document.querySelectorAll<HTMLElement>('[data-slot="sidebar"] button'),
            ].find((b) => b.textContent?.trim() === 'Pages')
            if (!pages) throw new Error('no Pages button in the sidebar')
            pages.click()
            requestAnimationFrame(() => {
              const pane = document.querySelector('[data-testid="view-transition-wrapper"]')
              resolve(pane ? getComputedStyle(pane).opacity : 'missing')
            })
          }),
      )
      expect(opacity).toBe('1')
    })
  }
})

// WebKit stands an overlay still over tw-animate-css's `<angle>` registration of these two, and
// Chromium does not: what shows here is which registration the build kept.
test.describe('the angles an overlay’s entry and exit read @settings', () => {
  test('keep the registration that takes a bare 0', async ({ page }) => {
    await waitForBoot(page)
    const angles = await page.evaluate(() =>
      ['--tw-enter-rotate', '--tw-exit-rotate'].map((name) =>
        getComputedStyle(document.body).getPropertyValue(name),
      ),
    )
    expect(angles).toEqual(['0', '0'])
  })
})
