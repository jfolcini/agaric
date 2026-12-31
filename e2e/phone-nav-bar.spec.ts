import { devices, type Locator, type Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import { blockRow } from './domain'
import {
  activeSheet,
  caretAndToolbar,
  expect,
  expectViewLoaded,
  focusBlockById,
  ipc,
  navigateToView,
  openMobileSidebar,
  openPageMobile,
  openSearchSheet,
  pageTitle,
  phoneNavBar,
  seedBulkPages,
  settleBackend,
  test,
  waitForBoot,
} from './helpers'

/**
 * A touch phone's bar at the bottom (#7609): where its cells go, that it covers
 * nothing and moves nothing, and that it slides on a phone held sideways. Real
 * layout boxes and real focus, which the vitest DOM has not.
 */

const phone = devices['Pixel 7']
const touchPhone = {
  hasTouch: phone.hasTouch,
  isMobile: phone.isMobile,
  deviceScaleFactor: phone.deviceScaleFactor,
  userAgent: phone.userAgent,
}

async function box(locator: Locator) {
  const b = await locator.boundingBox()
  if (b === null) throw new Error('element has no layout box')
  return b
}

const bottomOf = async (locator: Locator) => {
  const b = await box(locator)
  return b.y + b.height
}

const mainContent = (page: Page) => page.locator('#main-content')
const scrollTop = (page: Page) => mainContent(page).evaluate((el) => el.scrollTop)
/** The view's scroller, and the list that scrolls inside it (Pages), to their ends. */
const scrollToEnd = (page: Page) =>
  page.evaluate(() => {
    for (const el of document.querySelectorAll(
      '#main-content, #main-content [data-slot="scroll-area-viewport"]',
    ))
      el.scrollTo(0, 1e6)
  })

/** A page of `count` one-line blocks; returns their ids. */
async function seedLongPage(page: Page, title: string, count: number): Promise<string[]> {
  const parentId = await ipc<string>(page, 'create_page_in_space', {
    parentId: null,
    content: title,
    spaceId: SEED_IDS.SPACE_PERSONAL,
  })
  const ids: string[] = []
  for (let i = 0; i < count; i++) {
    const row = await ipc<{ id: string }>(page, 'create_block', {
      blockType: 'content',
      content: `line ${i}`,
      parentId,
      index: null,
      scope: { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL },
      blockId: null,
    })
    ids.push(row.id)
  }
  await settleBackend(page)
  return ids
}

test.describe('The bottom bar on a phone held upright (#7609) @mobile @journal @pages', () => {
  test.use({ ...touchPhone, viewport: { width: 412, height: 915 } })

  test.beforeEach(async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await waitForBoot(page)
  })

  test('five equal cells, the lit one on a plate, the capture button round and red', async ({
    page,
  }) => {
    const bar = await phoneNavBar(page)
    expect((await box(bar)).height).toBe(64)
    await expect(bar).toHaveCSS('box-shadow', 'none')
    await expect(bar).toHaveCSS('border-top-width', '1px')
    // It gives way at once; only on its side does it slide.
    await expect(bar).toHaveCSS('transition-property', 'none')

    const cells = await bar.getByRole('button').all()
    const boxes = await Promise.all(cells.map((c) => box(c)))
    expect(boxes.map((b) => Math.round(b.width))).toEqual([82, 82, 82, 82, 82])
    // The whole cell is the target, up to the hairline.
    expect(boxes.map((b) => b.height)).toEqual([63, 63, 63, 63, 63])

    const paint = (cell: string) =>
      bar.getByTestId(`phone-nav-${cell}`).evaluate((el) => {
        const [plate, label] = [...el.children] as [HTMLElement, HTMLElement | undefined]
        const r = plate.getBoundingClientRect()
        return {
          plate: `${r.width}x${r.height}`,
          fill: getComputedStyle(plate).backgroundColor,
          radius: parseFloat(getComputedStyle(plate).borderTopLeftRadius),
          icon: plate.querySelector('svg')?.getBoundingClientRect().width,
          label: label && getComputedStyle(label).fontSize,
          weight: getComputedStyle(el).fontWeight,
          colour: getComputedStyle(el).color,
        }
      })
    const colour = (token: string) =>
      page.evaluate((name) => {
        const probe = document.createElement('div')
        document.body.append(probe)
        probe.style.color = `var(--${name})`
        const { color } = getComputedStyle(probe)
        probe.remove()
        return color
      }, token)
    expect(await paint('journal')).toMatchObject({
      plate: '56x28',
      fill: await colour('accent'),
      icon: 24,
      label: '12px',
      weight: '500',
      colour: await colour('foreground'),
    })
    expect(await paint('pages')).toMatchObject({
      plate: '56x28',
      fill: 'rgba(0, 0, 0, 0)',
      icon: 24,
      label: '12px',
      weight: '400',
      colour: await colour('muted-foreground'),
    })
    const capture = await paint('capture')
    expect(capture).toMatchObject({ plate: '48x48', fill: await colour('brand'), label: undefined })
    expect(capture.radius).toBeGreaterThanOrEqual(24)
  })

  test('each cell goes where it says and lights up there', async ({ page }) => {
    const bar = await phoneNavBar(page)
    const lit = bar.locator('[aria-current="page"]')
    await expect(lit).toHaveText('Journal')

    await bar.getByRole('button', { name: 'Agenda', exact: true }).tap()
    await expect(page.getByTestId('agenda-results-item').first()).toBeVisible()
    await expect(lit).toHaveText('Agenda')

    await bar.getByRole('button', { name: 'Pages', exact: true }).tap()
    await expectViewLoaded(page, 'Pages')
    await expect(lit).toHaveText('Pages')

    const sheet = await openSearchSheet(page)
    await page.keyboard.press('Escape')
    await expect(sheet).toHaveCount(0)

    await bar.getByRole('button', { name: 'Quick capture', exact: true }).tap()
    await expect(page.getByTestId('quick-capture-dialog').getByRole('textbox')).toBeFocused()
    await page.getByTestId('quick-capture-dialog').getByRole('button', { name: 'Cancel' }).tap()

    await openPageMobile(page, 'Getting Started')
    await expect(lit).toHaveText('Pages')

    await navigateToView(page, 'Settings')
    await expect(bar).toBeVisible()
    await expect(lit).toHaveCount(0)

    await bar.getByRole('button', { name: 'Journal', exact: true }).tap()
    await expectViewLoaded(page, 'Journal')
    await expect(lit).toHaveText('Journal')
  })

  test('the lit cell scrolls its view to the top; Pages goes on from there to the list', async ({
    page,
  }) => {
    await seedLongPage(page, 'Long page', 40)
    await openPageMobile(page, 'Long page')
    await scrollToEnd(page)
    expect(await scrollTop(page)).toBeGreaterThan(0)
    const pages = (await phoneNavBar(page)).getByRole('button', { name: 'Pages', exact: true })
    await pages.tap()
    await expect.poll(() => scrollTop(page)).toBe(0)
    await expect(pageTitle(page)).toHaveText('Long page')
    await pages.tap()
    await expectViewLoaded(page, 'Pages')
  })

  test('all of a long page and the last Pages row end above the bar', async ({ page }) => {
    const lines = await seedLongPage(page, 'Long page', 40)
    await seedBulkPages(page, 30)
    const bar = await phoneNavBar(page)
    const barTop = (await box(bar)).y

    await openPageMobile(page, 'Long page')
    await scrollToEnd(page)
    await expect.poll(() => bottomOf(blockRow(page, lines[39] ?? ''))).toBeLessThanOrEqual(barTop)
    // What stands under the last block, too.
    const lowest = await page.evaluate(() =>
      Math.max(
        ...[...document.querySelectorAll('#main-content button')].map(
          (el) => el.getBoundingClientRect().bottom,
        ),
      ),
    )
    expect(lowest).toBeLessThanOrEqual(barTop)

    await navigateToView(page, 'Pages')
    const last = page.locator('[data-page-item]').last()
    await expect(last).toBeVisible()
    // A long list loads as it scrolls, so the end is sought again on each look.
    await expect
      .poll(async () => {
        await scrollToEnd(page)
        const gap = barTop - (await bottomOf(last))
        return gap >= 0 && gap < 64
      })
      .toBe(true)
  })

  test('typing in a block hides the bar and the block does not move, either way', async ({
    page,
  }) => {
    const last = (await seedLongPage(page, 'Long page', 40))[39] ?? ''
    await openPageMobile(page, 'Long page')
    await scrollToEnd(page)
    const bar = await phoneNavBar(page)
    const row = blockRow(page, last)
    const before = (await box(row)).y

    await focusBlockById(page, last)
    await expect(bar).toBeHidden()
    expect(Math.abs((await box(row)).y - before)).toBeLessThanOrEqual(1)

    await page.evaluate(() => (document.activeElement as HTMLElement).blur())
    await expect(bar).toBeVisible()
    expect(Math.abs((await box(row)).y - before)).toBeLessThanOrEqual(1)
  })

  test('Search opens on its field, so without the bar', async ({ page }) => {
    await openSearchSheet(page)
    await page.getByTestId('palette-escalation-footer').tap()
    await expect(page.getByPlaceholder('Search blocks...')).toBeFocused()
    await expect(page.getByTestId('phone-nav-bar')).toBeHidden()
  })

  // The tap blurs the field on its press: a bar back before the release would
  // stand between the finger and the row, and the row would miss its click.
  test('a tap on a row where the bar was, made while typing, opens the row', async ({ page }) => {
    await navigateToView(page, 'Settings')
    const bar = await phoneNavBar(page)
    // As high as it takes for the row to lie under the bar: how many stand above it depends on
    // whether the machine has a keyboard.
    const row = await box(page.locator('#main-content').getByRole('button', { name: 'Data' }))
    const height = Math.round(row.y + row.height / 2 + (await box(bar)).height / 2)
    await page.setViewportSize({ width: 412, height })
    const cell = await box(bar.getByRole('button', { name: 'Journal', exact: true }))
    const [x, y] = [cell.x + cell.width / 2, cell.y + cell.height / 2]
    await page.locator('#main-content input').tap()
    await expect(bar).toBeHidden()
    const underTheBar = await page.evaluate(
      ([px, py]) => document.elementFromPoint(px, py)?.closest('button')?.textContent,
      [x, y] as const,
    )
    expect(underTheBar).toBe('Data')
    await page.touchscreen.tap(x, y)
    await expect(page.getByTestId('settings-panel-data')).toBeVisible()
    await expect(bar).toBeVisible()
  })

  test('the drawer, a sheet and its dimmed area lie over the bar', async ({ page }) => {
    const bar = await phoneNavBar(page)
    const cell = await box(bar.getByRole('button', { name: 'Search', exact: true }))
    // An open modal takes the pointer from the whole body, which would hide a bar
    // painted over it from the hit test: this one keeps its own.
    await bar.evaluate((el) => {
      el.style.pointerEvents = 'auto'
    })
    const barOnTop = () =>
      page.evaluate(
        ([x, y]) =>
          document.elementFromPoint(x, y)?.closest('[data-testid="phone-nav-bar"]') != null,
        [cell.x + cell.width / 2, cell.y + cell.height / 2] as const,
      )
    expect(await barOnTop()).toBe(true)
    const drawer = await openMobileSidebar(page)
    expect(await barOnTop()).toBe(false)
    // The bar has these four now.
    for (const name of ['Journal', 'Agenda', 'Pages', 'Search'])
      await expect(drawer.getByRole('button', { name, exact: true })).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(drawer).toBeHidden()

    await page.getByRole('button', { name: 'Page actions', exact: true }).first().tap()
    await expect(activeSheet(page)).toBeVisible()
    expect(await barOnTop()).toBe(false)
  })

  test('Today scrolls to a day whose name the bar covers', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-11-29T10:00:00'))
    await page.reload()
    await waitForBoot(page)
    await page.getByRole('button', { name: /^Journal view mode/ }).tap()
    await page
      .locator('[data-slot="popover-content"]')
      .getByRole('button', { name: 'Week', exact: true })
      .tap()
    const today = page.locator('section[id="journal-2026-11-29"]').getByRole('heading')
    await expect.poll(() => scrollTop(page)).toBeGreaterThan(50)
    await mainContent(page).evaluate((el) => el.scrollTo(0, 0))
    const name = await box(today)
    await page.setViewportSize({ width: 412, height: Math.ceil(name.y + name.height) + 8 })
    await mainContent(page).evaluate((el) => el.scrollTo(0, 0))
    await expect(today).toBeInViewport()

    const bar = await phoneNavBar(page)
    await bar.getByRole('button', { name: 'Journal', exact: true }).tap()
    await expect.poll(() => scrollTop(page)).toBeGreaterThan(50)
    await expect(today).toBeInViewport()
  })
})

test.describe('The bottom bar on a phone on its side (#7609) @mobile @journal @pages', () => {
  const LANDSCAPE = { width: 915, height: 412 }
  test.use({ ...touchPhone, viewport: LANDSCAPE, screen: LANDSCAPE })

  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('it is 48 px of icons, slides away on a scroll down and back on a scroll up', async ({
    page,
  }) => {
    await seedLongPage(page, 'Long page', 40)
    await openPageMobile(page, 'Long page')
    const bar = await phoneNavBar(page)
    expect((await box(bar)).height).toBe(48)
    const label = bar.getByRole('button', { name: 'Pages', exact: true }).getByText('Pages')
    expect((await box(label)).width).toBeLessThanOrEqual(1)
    const capture = bar.getByRole('button', { name: 'Quick capture' }).locator('span')
    expect((await box(capture)).height).toBe(40)
    await expect(bar).toHaveCSS('transition-property', /translate/)

    await page.mouse.move(450, 200)
    await page.mouse.wheel(0, 300)
    await expect(bar).toBeHidden()
    await expect.poll(async () => (await box(bar)).y).toBe(LANDSCAPE.height)
    await page.mouse.wheel(0, -100)
    await expect(bar).toBeVisible()
    await expect.poll(async () => (await box(bar)).y).toBe(LANDSCAPE.height - 48)

    // A new screen brings it back.
    await page.mouse.wheel(0, 300)
    await expect(bar).toBeHidden()
    await page.locator('[data-bar-back]').tap()
    await expectViewLoaded(page, 'Journal')
    await expect(bar).toBeVisible()
  })

  test('a tap on Journal goes down to today in Week and leaves the bar there', async ({ page }) => {
    // Sunday: six days stand above it.
    await page.clock.setFixedTime(new Date('2026-11-29T10:00:00'))
    await page.reload()
    await waitForBoot(page)
    await page.getByRole('button', { name: /^Journal view mode/ }).tap()
    await page
      .locator('[data-slot="popover-content"]')
      .getByRole('button', { name: 'Week', exact: true })
      .tap()
    const today = page.locator('section[id="journal-2026-11-29"]').getByRole('heading')
    // The week opens on it.
    await expect.poll(() => scrollTop(page)).toBeGreaterThan(50)
    await page.mouse.move(450, 200)
    // A wheel turned while the week still slides to today only stops the slide.
    await expect(async () => {
      await page.mouse.wheel(0, -2000)
      await expect.poll(() => scrollTop(page), { timeout: 500 }).toBe(0)
    }).toPass()
    await expect(today).not.toBeInViewport()
    const bar = await phoneNavBar(page)
    await bar.getByRole('button', { name: 'Journal', exact: true }).tap()
    await expect(today).toBeInViewport()
    await expect.poll(() => scrollTop(page)).toBeGreaterThan(50)
    // The slide starts a frame after the scroll and lasts 150 ms.
    await expect
      .poll(async () => (await box(page.getByTestId('phone-nav-bar'))).y, { intervals: [400] })
      .toBe(LANDSCAPE.height - 48)
    await expect(bar).toBeVisible()
  })

  test('the block being typed in is visible above the keyboard', async ({ page }) => {
    const last = (await seedLongPage(page, 'Long page', 12))[11] ?? ''
    await openPageMobile(page, 'Long page')
    await scrollToEnd(page)
    await focusBlockById(page, last)
    await expect(page.getByTestId('phone-nav-bar')).toBeHidden()

    // Android shrinks the webview by the keyboard; the screen stays.
    const HEIGHT = 200
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: LANDSCAPE.width,
      height: HEIGHT,
      screenWidth: LANDSCAPE.width,
      screenHeight: LANDSCAPE.height,
      deviceScaleFactor: phone.deviceScaleFactor,
      mobile: true,
    })
    await page.keyboard.type(' typed')
    const block = page.getByTestId('block-editor')
    await expect(block).toContainText('typed')
    await expect
      .poll(async () => {
        const { caret, toolbar } = await caretAndToolbar(page)
        return toolbar <= HEIGHT && caret <= toolbar
      })
      .toBe(true)
    // Not scrolled off the top either, where the top bar has made room.
    await expect(page.locator('[data-slot="app-header"]')).toBeHidden()
    expect((await box(block)).y).toBeGreaterThanOrEqual(0)
  })
})

for (const [name, viewport] of [
  ['upright', { width: 820, height: 1180 }],
  ['on its side', { width: 1180, height: 820 }],
] as const) {
  test.describe(`Quick capture on a touch tablet ${name} (#7609) @mobile @journal`, () => {
    test.use({ hasTouch: true, isMobile: true, viewport, screen: viewport })

    test('the sidebar opens it, and the line is in today’s journal', async ({ page }) => {
      await waitForBoot(page)
      await expect(page.getByTestId('phone-nav-bar')).toHaveCount(0)
      await page
        .locator('[data-slot="sidebar"]')
        .getByRole('button', { name: 'Quick capture', exact: true })
        .tap()
      const dialog = page.getByTestId('quick-capture-dialog')
      await dialog.getByRole('textbox').fill('Caught on a tablet')
      await dialog.getByRole('button', { name: 'Capture', exact: true }).tap()
      await expect(dialog).toBeHidden()

      await navigateToView(page, 'Pages')
      await expectViewLoaded(page, 'Pages')
      await navigateToView(page, 'Journal')
      await expect(page.getByText('Caught on a tablet', { exact: true })).toBeVisible()
    })
  })
}
