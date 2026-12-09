/**
 * Settings › Appearance: theme, animations and tooltip delay take effect on
 * the live app and survive leaving Settings (#5741). Also the command
 * palette's "Toggle theme" entry.
 *
 * Every one of these is a localStorage preference applied in the browser
 * (classes and attributes on `<html>`, the app-level `TooltipProvider`), so
 * the mock-backed build shows the whole effect.
 */

import type { Page } from '@playwright/test'

import {
  chooseSelectOption,
  expect,
  navigateToView,
  openPage,
  openSettingsTab,
  test,
  waitForBoot,
} from './helpers'

// The whole class token: the palette themes add `theme-*-dark` alongside it.
const DARK_CLASS = /(^|\s)dark(\s|$)/

async function openAppearance(page: Page): Promise<void> {
  await navigateToView(page, 'Settings')
  await openSettingsTab(page, 'Appearance')
  await expect(page.getByTestId('settings-panel-appearance')).toBeVisible()
}

function bodyBackground(page: Page): Promise<string> {
  return page.evaluate(() => getComputedStyle(document.body).backgroundColor)
}

/** The theme classes on `<html>`, sorted: `useTheme` owns exactly these. */
function themeClasses(page: Page): Promise<string> {
  return page.evaluate(() =>
    [...document.documentElement.classList]
      .filter((c) => c === 'dark' || c.startsWith('theme-'))
      .toSorted()
      .join(' '),
  )
}

function inlineMotionScale(page: Page): Promise<string> {
  return page.evaluate(() => document.documentElement.style.getPropertyValue('--motion-scale'))
}

function transitionDuration(page: Page): Promise<string> {
  return page
    .getByTestId('header-search-button')
    .evaluate((el) => getComputedStyle(el).transitionDuration)
}

/** Park the pointer off any trigger and outlast Radix's skip-delay window under a paused clock. */
async function parkPointer(page: Page): Promise<void> {
  await page.getByRole('heading', { level: 1 }).hover()
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1000)
}

const THEMES = [
  { option: 'Solarized Light', classes: 'theme-solarized-light' },
  { option: 'Solarized Dark', classes: 'dark theme-solarized-dark' },
  { option: 'Dracula', classes: 'dark theme-dracula' },
  { option: 'One Dark Pro', classes: 'dark theme-one-dark-pro' },
  { option: 'Light', classes: '' },
] as const

test.describe('Settings › Appearance @settings @search', () => {
  test.beforeEach(async ({ page }) => {
    // `auto` resolves to light, so picking Dark is a visible change.
    await page.emulateMedia({ colorScheme: 'light' })
    await waitForBoot(page)
  })

  test('Dark applies to the app and is kept after leaving Settings', async ({ page }) => {
    const html = page.locator('html')
    await expect(html).not.toHaveClass(DARK_CLASS)
    const lightBackground = await bodyBackground(page)

    await openAppearance(page)
    await chooseSelectOption(page, 'Theme', 'Dark')
    await expect(html).toHaveClass(DARK_CLASS)
    await expect.poll(() => bodyBackground(page)).not.toBe(lightBackground)

    await navigateToView(page, 'Journal')
    await openAppearance(page)
    await expect(page.getByRole('combobox', { name: 'Theme' })).toHaveText('Dark')
    await expect(html).toHaveClass(DARK_CLASS)
  })

  test('the palette Toggle theme entry flips Dark to Light', async ({ page }) => {
    const html = page.locator('html')
    const lightBackground = await bodyBackground(page)
    await openAppearance(page)
    await chooseSelectOption(page, 'Theme', 'Dark')
    await expect(html).toHaveClass(DARK_CLASS)

    await page.getByTestId('header-search-button').click()
    await page.getByTestId('command-palette-input').fill('>Toggle theme')
    await page.getByRole('option', { name: 'Toggle theme' }).click()

    await expect(html).not.toHaveClass(DARK_CLASS)
    await expect.poll(() => bodyBackground(page)).toBe(lightBackground)
    await navigateToView(page, 'Journal')
    await openAppearance(page)
    await expect(page.getByRole('combobox', { name: 'Theme' })).toHaveText('Light')
  })

  test('Animations Off marks the root and stops transitions, and is kept', async ({ page }) => {
    const html = page.locator('html')
    const searchButton = page.getByTestId('header-search-button')
    await expect(html).not.toHaveAttribute('data-motion', 'off')
    await expect(searchButton).not.toHaveCSS('transition-property', 'none')

    await openAppearance(page)
    await chooseSelectOption(page, 'Animations', 'Off')
    await expect(html).toHaveAttribute('data-motion', 'off')

    await navigateToView(page, 'Journal')
    await expect(html).toHaveAttribute('data-motion', 'off')
    await expect(searchButton).toHaveCSS('transition-property', 'none')

    // The Settings control applies the choice itself, so only a launch that
    // reopens on the journal shows the app shell applying the stored choice.
    const relaunched = await page.context().newPage()
    await waitForBoot(relaunched)
    await expect(relaunched.locator('html')).toHaveAttribute('data-motion', 'off')

    await openAppearance(page)
    await expect(page.getByRole('combobox', { name: 'Animations' })).toHaveText('Off')
  })

  test('Tooltip delay Fast opens a tooltip after 150 ms, not before', async ({ page }) => {
    await page.clock.install()
    await openAppearance(page)
    await chooseSelectOption(page, 'Tooltip delay', 'Fast')
    await navigateToView(page, 'Journal')

    // Park the pointer off any tooltip trigger, then freeze time past Radix's
    // skip-delay window, so the next hover waits for the full delay.
    await page.getByRole('heading', { level: 1 }).hover()
    await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1000)

    await page.getByTestId('header-search-button').hover()
    const tooltip = page.getByRole('tooltip')
    await page.clock.runFor(100)
    await expect(tooltip).toHaveCount(0)
    // Past 150 ms, still short of the 300 ms default.
    await page.clock.runFor(100)
    await expect(tooltip).toContainText('Find in page')
  })

  test('every theme option applies its classes, System follows the OS, and the pick is kept', async ({
    page,
  }) => {
    await openAppearance(page)
    await chooseSelectOption(page, 'Theme', 'Dark')
    await expect.poll(() => themeClasses(page)).toBe('dark')
    let previous = await bodyBackground(page)

    for (const { option, classes } of THEMES) {
      await chooseSelectOption(page, 'Theme', option)
      await expect.poll(() => themeClasses(page)).toBe(classes)
      await expect.poll(() => bodyBackground(page)).not.toBe(previous)
      previous = await bodyBackground(page)
    }

    await page.emulateMedia({ colorScheme: 'dark' })
    await chooseSelectOption(page, 'Theme', 'System')
    await expect.poll(() => themeClasses(page)).toBe('dark')
    await page.emulateMedia({ colorScheme: 'light' })
    await expect.poll(() => themeClasses(page)).toBe('')

    await navigateToView(page, 'Journal')
    await page.emulateMedia({ colorScheme: 'dark' })
    await expect.poll(() => themeClasses(page)).toBe('dark')
    await openAppearance(page)
    await expect(page.getByRole('combobox', { name: 'Theme' })).toHaveText('System')
  })

  test('Note text size resizes block text and is kept after leaving Settings', async ({ page }) => {
    const blockText = page
      .locator('[data-testid="sortable-block"]', { hasText: 'Fix login bug' })
      .getByTestId('block-static')
    const textSize = () => blockText.evaluate((el) => getComputedStyle(el).fontSize)

    for (const { option, px } of [
      { option: 'Large', px: '18px' },
      { option: 'Small', px: '14px' },
      { option: 'Medium', px: '16px' },
    ]) {
      await openAppearance(page)
      await chooseSelectOption(page, 'Note text size', option)
      await openPage(page, 'Projects')
      await expect.poll(textSize).toBe(px)
    }

    await openAppearance(page)
    await chooseSelectOption(page, 'Note text size', 'Small')
    await navigateToView(page, 'Journal')
    await openAppearance(page)
    await expect(page.getByRole('combobox', { name: 'Note text size' })).toHaveText('Small')
  })

  test('Animations Fast and Full retime transitions; System follows reduced motion', async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const html = page.locator('html')
    await openAppearance(page)

    await chooseSelectOption(page, 'Animations', 'Full')
    await expect(html).toHaveAttribute('data-motion', 'full')
    await expect.poll(() => transitionDuration(page)).toBe('0.15s')

    await chooseSelectOption(page, 'Animations', 'Fast')
    await expect(html).not.toHaveAttribute('data-motion')
    await expect.poll(() => inlineMotionScale(page)).toBe('0.5')

    await chooseSelectOption(page, 'Animations', 'System')
    await expect.poll(() => inlineMotionScale(page)).toBe('')
    await expect(html).not.toHaveAttribute('data-motion')

    await navigateToView(page, 'Journal')
    await expect.poll(() => transitionDuration(page)).toBe('0s')
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await expect.poll(() => transitionDuration(page)).toBe('0.15s')
    await openAppearance(page)
    await expect(page.getByRole('combobox', { name: 'Animations' })).toHaveText('System')

    await chooseSelectOption(page, 'Animations', 'Fast')
    await navigateToView(page, 'Journal')
    await expect.poll(() => transitionDuration(page)).toBe('0.075s')
  })

  test('Tooltip delay Instant opens a tooltip at once; Default waits 300 ms', async ({ page }) => {
    await page.clock.install()
    const tooltip = page.getByRole('tooltip')
    const search = page.getByTestId('header-search-button')

    await openAppearance(page)
    await chooseSelectOption(page, 'Tooltip delay', 'Instant')
    await navigateToView(page, 'Journal')
    await parkPointer(page)
    await search.hover()
    // A zero-delay timer still needs one tick of the paused clock to fire.
    await page.clock.runFor(1)
    await expect(tooltip).toContainText('Find in page')

    await openAppearance(page)
    await chooseSelectOption(page, 'Tooltip delay', 'Default')
    await navigateToView(page, 'Journal')
    await parkPointer(page)
    await search.hover()
    await page.clock.runFor(250)
    await expect(tooltip).toHaveCount(0)
    await page.clock.runFor(100)
    await expect(tooltip).toContainText('Find in page')
  })
})
