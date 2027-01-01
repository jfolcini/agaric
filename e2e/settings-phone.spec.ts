/**
 * E2E — Settings navigation on a phone.
 *
 * A phone opens Settings on the list of its sections and drills into one, with
 * Back to the list in the top bar; a section asked for (stored or linked)
 * opens straight away.
 */

import { devices, type Page } from '@playwright/test'

import {
  expect,
  getInvokeCalls,
  installIpcRecorder,
  navigateMobile,
  navigateToView,
  openSettingsTab,
  test,
  waitForBoot,
} from './helpers'

const iPhone13 = devices['iPhone 13']

// Per-context fields only: `defaultBrowserType` would force a new worker.
const phone = {
  hasTouch: iPhone13.hasTouch,
  isMobile: iPhone13.isMobile,
  deviceScaleFactor: iPhone13.deviceScaleFactor,
  userAgent: iPhone13.userAgent,
}

const sectionList = (page: Page) => page.getByRole('navigation', { name: 'Settings' })
const backToSections = (page: Page) =>
  page.getByRole('button', { name: 'Back to all settings', exact: true })

/** The touch button is wider than the mouse one, so the arrow's inset differs between them. */
async function expectBackArrowOnTextEdge(page: Page) {
  await waitForBoot(page)
  await navigateMobile(page, 'Settings')
  await sectionList(page).getByRole('button', { name: 'Appearance', exact: true }).click()

  const arrow = await backToSections(page).locator('svg').boundingBox()
  const label = await page
    .getByTestId('settings-panel-appearance')
    .getByText('Theme', { exact: true })
    .boundingBox()
  expect(arrow?.x).toBeCloseTo(label?.x ?? Number.NaN, 0)
}

test.describe('Settings on a phone @mobile @settings', () => {
  test.use({ ...phone, viewport: { width: 412, height: 915 } })

  test('the typeface cards lay two to a row', async ({ page }) => {
    await waitForBoot(page)
    await navigateMobile(page, 'Settings')
    await sectionList(page).getByRole('button', { name: 'Appearance', exact: true }).click()
    const tops = await page
      .getByRole('radiogroup', { name: 'Note typeface' })
      .getByRole('radio')
      .evaluateAll((cards) => cards.map((card) => Math.round(card.getBoundingClientRect().top)))
    expect(tops).toHaveLength(4)
    expect(tops[1]).toBe(tops[0])
    expect(tops[2]).toBeGreaterThan(tops[0] ?? Number.NaN)
    expect(tops[3]).toBe(tops[2])
  })

  test('opens on its sections; one drills in, and Back returns to the list', async ({ page }) => {
    await waitForBoot(page)
    await navigateMobile(page, 'Settings')

    const list = sectionList(page)
    await expect(list.getByRole('button', { name: 'General', exact: true })).toBeVisible()
    await expect(list.getByRole('button', { name: 'Sync & devices', exact: true })).toBeVisible()
    await expect(page.getByTestId(/^settings-panel-/)).toHaveCount(0)

    await list.getByRole('button', { name: 'Editor', exact: true }).click()
    await expect(page.getByTestId('settings-panel-editor')).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Editor', level: 2 })).toBeVisible()
    await expect(sectionList(page)).toHaveCount(0)

    await backToSections(page).click()
    await expect(
      sectionList(page).getByRole('button', { name: 'Editor', exact: true }),
    ).toBeVisible()
    await expect(page.getByTestId('settings-panel-editor')).toHaveCount(0)
  })

  test("a section's Back arrow and name take the top bar, over the section's text edge", async ({
    page,
  }) => {
    await expectBackArrowOnTextEdge(page)

    const bar = page.locator('[data-slot="header-bar"]')
    await expect(bar.getByRole('button', { name: 'Back to all settings' })).toBeVisible()
    await expect(bar.getByRole('heading', { name: 'Appearance', level: 2 })).toBeVisible()
    await expect(page.getByTestId('header-label')).toBeHidden()
    await expect(page.getByTestId('mobile-sidebar-trigger')).toBeHidden()
    await expect(page.getByTestId('view-header-outlet')).toBeHidden()

    await backToSections(page).click()
    await expect(page.getByTestId('header-label')).toHaveText('Settings')
    await expect(page.getByTestId('mobile-sidebar-trigger')).toBeVisible()
  })

  test('the search finds the text size and the typefaces by "font", and lands on each row', async ({
    page,
  }) => {
    await waitForBoot(page)
    await navigateMobile(page, 'Settings')

    for (const name of ['Note text size', 'Note typeface', 'Code typeface']) {
      await page.getByRole('combobox', { name: 'Find a setting' }).fill('font')
      await expect(sectionList(page)).toHaveCount(0)
      await expect(page.getByRole('option')).toHaveText([
        'Note text sizeAppearance',
        'Note typefaceAppearance',
        'Code typefaceAppearance',
      ])
      const result = page.getByRole('option', { name })
      expect((await result.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44)
      await result.click()

      const row = page
        .getByTestId('settings-panel-appearance')
        .locator('[data-slot="setting-row"]', { hasText: name })
      await expect(row).toBeFocused()
      await expect(row).toBeInViewport({ ratio: 1 })
      await backToSections(page).click()
    }
  })

  test('a stored section opens straight away, with Back to the list', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('agaric-settings-active-tab', 'sync'))
    await waitForBoot(page)
    await navigateMobile(page, 'Settings')

    await expect(page.getByTestId('settings-panel-sync')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Pair new device' })).toBeInViewport({
      ratio: 1,
    })
    await backToSections(page).click()
    await expect(sectionList(page).getByRole('button', { name: 'Sync & devices' })).toBeVisible()
  })

  test('every section row is a 44px touch target', async ({ page }) => {
    // A phone with no hardware keyboard, like an Android WebView: no Keyboard row,
    // and no Agent access row on a phone.
    await page.addInitScript(() => {
      Reflect.deleteProperty(Navigator.prototype, 'keyboard')
    })
    await waitForBoot(page)
    await navigateMobile(page, 'Settings')

    const rows = sectionList(page).getByRole('button')
    await expect(rows).toHaveCount(11)
    for (const row of await rows.all()) {
      expect((await row.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44)
    }
  })

  // A phone has no updater, so About sends it to the releases page instead.
  test('About opens the releases page', async ({ page }) => {
    await waitForBoot(page)
    await navigateMobile(page, 'Settings')
    await openSettingsTab(page, 'About')
    await installIpcRecorder(page)
    await page.getByRole('button', { name: 'Open releases page', exact: true }).click()
    await expect
      .poll(async () =>
        (await getInvokeCalls(page, 'plugin:opener|open_url')).map((call) => call['url']),
      )
      .toEqual(['https://github.com/jfolcini/agaric/releases/latest'])
  })
})

test("Settings in a narrow window with a mouse: a section's Back arrow lines up with the section's text @mobile @settings", async ({
  page,
}) => {
  await page.setViewportSize({ width: 412, height: 915 })
  await expectBackArrowOnTextEdge(page)
})

test.describe('Settings on a touch tablet @mobile @settings', () => {
  test.use({ hasTouch: true, viewport: { width: 820, height: 1180 } })

  test('the rail tabs are 44px touch targets', async ({ page }) => {
    await waitForBoot(page)
    await navigateToView(page, 'Settings')
    const tab = page.getByRole('tab', { name: 'General', exact: true })
    await expect(tab).toBeVisible()
    expect((await tab.boundingBox())?.height).toBeGreaterThanOrEqual(44)
  })
})

test('Settings at a desktop width shows the tab rail, not the phone section list @mobile @settings', async ({
  page,
}) => {
  await waitForBoot(page)
  await navigateToView(page, 'Settings')

  await expect(page.getByRole('tablist', { name: 'Settings' })).toBeVisible()
  await expect(page.getByTestId('settings-panel-general')).toBeVisible()
  await expect(sectionList(page)).toHaveCount(0)
  await expect(backToSections(page)).toHaveCount(0)
})

/**
 * A phone shows no keyboard-only UI until a hardware keyboard shows
 * itself with a key press: no Keyboard tab in Settings, no "Press ? for help"
 * under Search. The emulated phone runs on desktop Chromium, whose Keyboard Map
 * API reports the host's keyboard; a real phone's browser has no such API, so
 * it is taken away here.
 */
test.describe('Keyboard-only UI on a phone with no keyboard (#7040) @mobile @settings @search', () => {
  test.use({
    viewport: { width: 412, height: 915 },
    ...phone,
  })

  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      Reflect.deleteProperty(Navigator.prototype, 'keyboard')
    })
    await waitForBoot(page)
  })

  test('Settings offers no Keyboard section until a hardware key is pressed', async ({ page }) => {
    await navigateMobile(page, 'Settings')
    const list = sectionList(page)
    await expect(list.getByRole('button', { name: 'Editor', exact: true })).toBeVisible()
    await expect(list.getByRole('button', { name: 'Keyboard', exact: true })).toHaveCount(0)

    // A Bluetooth keyboard: its first key brings the section back.
    await page.keyboard.press('Escape')
    await expect(list.getByRole('button', { name: 'Keyboard', exact: true })).toBeVisible()
  })

  test('a checkbox stands on the edge of the fields over it, and takes a finger beside it', async ({
    page,
  }) => {
    await navigateMobile(page, 'Settings')
    await sectionList(page).getByRole('button', { name: 'Properties', exact: true }).tap()
    const box = page.getByRole('checkbox', { name: 'Holds several values' })
    await box.scrollIntoViewIfNeeded()
    const at = await box.boundingBox()
    const field = await page.getByRole('textbox', { name: 'Property key' }).boundingBox()
    if (!at || !field) throw new Error('no box')
    expect(at.x).toBe(field.x)

    await page.touchscreen.tap(at.x - 10, at.y - 10)
    await expect(box).toBeChecked()
  })

  test('Search names its filter syntax with no key to press', async ({ page }) => {
    await navigateMobile(page, 'Search')
    const hint = page.locator('#search-filter-hint')
    await expect(hint).toHaveText('Filter with tag:#name or path:2026-01-*, or use Add filter.')
  })
})
