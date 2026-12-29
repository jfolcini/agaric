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

interface TraceEvent {
  name: string
  args?: { elementCount?: number }
}

/** How many elements the browser restyles, on average, when a line is added to the text or taken away. */
async function restyledPerLine(page: Page): Promise<number> {
  const client = await page.context().newCDPSession(page)
  let restyled = 0
  let passes = 0
  client.on('Tracing.dataCollected', ({ value }) => {
    for (const event of value as unknown as TraceEvent[]) {
      if (event.name !== 'UpdateLayoutTree' || event.args?.elementCount === undefined) continue
      restyled += event.args.elementCount
      passes++
    }
  })
  await client.send('Tracing.start', {
    transferMode: 'ReportEvents',
    traceConfig: { includedCategories: ['devtools.timeline'] },
  })
  await page.evaluate(() => {
    const list = document.querySelector('.block-tree')
    if (!list) throw new Error('no text')
    for (let i = 0; i < 5; i++) {
      const line = document.createElement('li')
      line.innerHTML = '<div><p>line</p></div>'
      list.insertBefore(line, list.children[2] ?? null)
      document.body.getBoundingClientRect()
      line.remove()
      document.body.getBoundingClientRect()
    }
  })
  const done = new Promise((resolve) => client.once('Tracing.tracingComplete', resolve))
  await client.send('Tracing.end')
  await done
  await client.detach()
  expect(passes).toBeGreaterThanOrEqual(10)
  return restyled / 10
}

test.describe('desktop chrome @mobile', () => {
  // A `:has()` on the pane or the top bar restyles everything in it on every change in the text.
  test('a new line restyles what is near it, not the whole window', async ({ page }) => {
    await waitForBoot(page)
    await openPage(page, 'Projects')
    await openPage(page, 'Getting Started')
    await expect(page.getByTestId('quick-access-bar')).toBeVisible()
    await expect(page.getByTestId('block-static').nth(2)).toBeVisible()
    expect(await restyledPerLine(page)).toBeLessThan(100)
  })

  test('the app header is 48px tall on every sidebar view and on a page', async ({ page }) => {
    await waitForBoot(page)
    for (const view of ['Journal', 'Pages', 'Search', 'Tags', 'Settings']) {
      await navigateToView(page, view)
      expect((await box(appHeader(page))).h, `${view} header`).toBe(48)
    }
    await openPage(page, 'Projects')
    expect((await box(appHeader(page))).h, 'page header').toBe(48)
  })

  test('a right click opens the browser’s menu, with its Reload, only on what it can copy or paste', async ({
    page,
  }) => {
    await waitForBoot(page)
    await openPage(page, 'Getting Started')
    const opensBrowserMenu = async (on: Locator): Promise<boolean> => {
      const prevented = page.evaluate(
        () =>
          new Promise<boolean>((resolve) => {
            const heard = (e: Event) => setTimeout(() => resolve(e.defaultPrevented))
            window.addEventListener('contextmenu', heard, { capture: true, once: true })
          }),
      )
      await on.click({ button: 'right', position: { x: 12, y: 12 } })
      return !(await prevented)
    }
    expect(await opensBrowserMenu(appHeader(page))).toBe(false)
    expect(await opensBrowserMenu(page.locator('[data-slot="sidebar-footer"]'))).toBe(false)

    await page.keyboard.press('Control+k')
    const field = page.getByRole('dialog').getByRole('combobox')
    await expect(field).toBeFocused()
    expect(await opensBrowserMenu(field)).toBe(true)
    await page.keyboard.press('Escape')

    await navigateToView(page, 'Settings')
    const heading = page.getByRole('heading', { level: 1 })
    expect(await opensBrowserMenu(heading)).toBe(false)
    await heading.selectText()
    expect(await opensBrowserMenu(heading)).toBe(true)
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

  test('a page has its star and Page actions in the app header', async ({ page }) => {
    await waitForBoot(page)
    await openPageMobile(page, 'Projects')

    const header = await box(appHeader(page))
    const star = await box(page.getByRole('button', { name: 'Bookmark this page', exact: true }))
    const actions = await box(page.getByRole('button', { name: 'Page actions', exact: true }))
    for (const [name, b] of [
      ['star', star],
      ['Page actions', actions],
    ] as const) {
      expect(b.y, `${name} top`).toBeGreaterThanOrEqual(header.y)
      expect(b.y + b.h, `${name} bottom`).toBeLessThanOrEqual(header.y + header.h)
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
