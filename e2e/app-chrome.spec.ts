/**
 * E2E — the app chrome's geometry: a 48px header, a 2px space
 * stripe, a one-row sidebar footer, and a page header that fits one row on a
 * phone. Measured on the rendered layout, which unit tests cannot see.
 */

import { devices, type Locator, type Page } from '@playwright/test'

import { expect, navigateToView, openPage, openPageMobile, test, waitForBoot } from './helpers'

function appHeader(page: Page): Locator {
  return page.locator('main[data-slot="sidebar-inset"] > header')
}

async function box(locator: Locator): Promise<{ x: number; y: number; w: number; h: number }> {
  const b = await locator.boundingBox()
  if (b == null) throw new Error('element has no box')
  return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height) }
}

test.describe('desktop chrome @mobile', () => {
  test('the app header is 48px tall on every sidebar view and on a page', async ({ page }) => {
    await waitForBoot(page)
    for (const view of ['Journal', 'Pages', 'Search', 'Tags', 'Settings']) {
      await navigateToView(page, view)
      expect((await box(appHeader(page))).h, `${view} header`).toBe(48)
    }
    await openPage(page, 'Projects')
    expect((await box(appHeader(page))).h, 'page header').toBe(48)
  })

  test('the space stripe is 2px', async ({ page }) => {
    await waitForBoot(page)
    expect((await box(page.getByTestId('space-top-stripe'))).h).toBe(2)
  })

  test('the sidebar footer holds Sync and Settings as rows, under the nav rows (#7040 P11)', async ({
    page,
  }) => {
    await waitForBoot(page)
    const footer = page.locator('[data-sidebar="footer"]')
    const nav = await box(
      page.locator('[data-slot="sidebar"]').getByRole('button', { name: 'Pages', exact: true }),
    )
    const sync = await box(footer.getByRole('button', { name: 'Sync', exact: true }))
    const settings = await box(footer.getByRole('button', { name: 'Settings', exact: true }))
    expect(settings.x).toBe(sync.x)
    expect(settings.y).toBeGreaterThan(sync.y)
    expect([sync.h, settings.h, sync.x]).toEqual([nav.h, nav.h, nav.x])
  })

  test('Settings names itself once, as its in-content h1', async ({ page }) => {
    await waitForBoot(page)
    await navigateToView(page, 'Settings')
    await expect(page.getByTestId('settings-tab-rail')).toBeVisible()
    const h1 = page.getByRole('heading', { level: 1 })
    await expect(h1).toHaveCount(1)
    await expect(h1).toHaveText('Settings')
    await expect(
      page.locator('main').getByText('Settings', { exact: true }).filter({ visible: true }),
    ).toHaveCount(1)
  })
})

const iPhone13 = devices['iPhone 13']

test.describe('phone chrome @mobile', () => {
  test.use({
    viewport: { width: 390, height: 844 },
    hasTouch: iPhone13.hasTouch,
    isMobile: iPhone13.isMobile,
    deviceScaleFactor: iPhone13.deviceScaleFactor,
    userAgent: iPhone13.userAgent,
  })

  // 44px controls with 6px clear above and below, plus the 1px border.
  test('the app header is one 57px row on Journal, a page and Search', async ({ page }) => {
    await waitForBoot(page)
    expect((await box(appHeader(page))).h, 'Journal header').toBe(57)
    await openPageMobile(page, 'Projects')
    expect((await box(appHeader(page))).h, 'page header').toBe(57)
    await navigateToView(page, 'Search')
    expect((await box(appHeader(page))).h, 'Search header').toBe(57)
  })

  test('the page header fits one row: title, star and Page actions', async ({ page }) => {
    await waitForBoot(page)
    await openPageMobile(page, 'Projects')

    const title = await box(page.locator('[aria-label="Page title"]'))
    const star = await box(page.getByRole('button', { name: 'Bookmark this page', exact: true }))
    const actions = await box(page.getByRole('button', { name: 'Page actions', exact: true }))
    for (const [name, b] of [
      ['star', star],
      ['Page actions', actions],
    ] as const) {
      expect(b.y, `${name} top`).toBeLessThan(title.y + title.h)
      expect(b.y + b.h, `${name} bottom`).toBeGreaterThan(title.y)
      expect(b.x, `${name} sits right of the title`).toBeGreaterThanOrEqual(title.x + title.w)
      expect(Math.min(b.w, b.h), `${name} touch target`).toBeGreaterThanOrEqual(44)
    }
  })
})

// Every header button, the mobile sidebar trigger included, centres on one
// line: a narrow mouse window once pinned the trigger to the header's top.
const HEADER_LAYOUTS = [
  { name: 'narrow mouse window', use: { viewport: { width: 600, height: 800 } }, trigger: true },
  {
    name: 'phone',
    use: {
      viewport: { width: 360, height: 780 },
      hasTouch: iPhone13.hasTouch,
      isMobile: iPhone13.isMobile,
      deviceScaleFactor: iPhone13.deviceScaleFactor,
      userAgent: iPhone13.userAgent,
    },
    trigger: true,
  },
  { name: 'desktop', use: { viewport: { width: 1280, height: 800 } }, trigger: false },
]

for (const layout of HEADER_LAYOUTS) {
  test.describe(`header buttons on a ${layout.name} @mobile @journal @pages`, () => {
    test.use(layout.use)

    test('share one vertical centre on Journal and Pages', async ({ page }) => {
      await waitForBoot(page)
      const trigger = appHeader(page).getByTestId('mobile-sidebar-trigger')
      await expect(trigger).toHaveCount(layout.trigger ? 1 : 0)
      for (const view of ['Journal', 'Pages']) {
        await navigateToView(page, view)
        const centres: number[] = []
        for (const button of await appHeader(page).getByRole('button').all()) {
          if (!(await button.isVisible())) continue
          const b = await box(button)
          centres.push(b.y + b.h / 2)
        }
        // A phone's Pages header has the drawer's button alone.
        const least = layout.name === 'phone' && view === 'Pages' ? 1 : 2
        expect(centres.length, `${view} header buttons`).toBeGreaterThanOrEqual(least)
        expect(Math.max(...centres) - Math.min(...centres), `${view} spread`).toBeLessThanOrEqual(1)
        await page.screenshot({
          path: test.info().outputPath(`header-${view}.png`),
          clip: { x: 0, y: 0, width: layout.use.viewport.width, height: 80 },
        })
      }
    })
  })
}
