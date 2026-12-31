import { devices, type Locator, type Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import { blockRow } from './domain'
import {
  activeSheet,
  expect,
  focusBlockById,
  ipc,
  navigateMobile,
  openPageMobile,
  pageTitle,
  test,
  waitForBoot,
} from './helpers'

/**
 * A touch phone's top bar (#7609): that the journal's controls fit it at every width and in every
 * language, and what an open page puts in it. Real layout boxes, which the vitest DOM has not.
 */

const phone = devices['Pixel 7']
const touchPhone = {
  hasTouch: phone.hasTouch,
  isMobile: phone.isMobile,
  deviceScaleFactor: phone.deviceScaleFactor,
  userAgent: phone.userAgent,
}

const topBar = (page: Page) => page.locator('[data-slot="app-header"]')
const menuButton = (page: Page) => page.getByTestId('mobile-sidebar-trigger')
const back = (page: Page) => topBar(page).getByRole('button', { name: 'Back', exact: true })
const pageName = (page: Page) => page.getByTestId('page-bar-name')
const blockEditor = (page: Page) => page.locator('#main-content .ProseMirror')
const scrollTo = (page: Page, top: number) =>
  page.locator('#main-content').evaluate((el, y) => el.scrollTo(0, y), top)

/** The bar's journal controls, in their order. */
const [MODE, NEXT, TODAY] = [1, 4, 5]
const control = (page: Page, index: number) =>
  topBar(page).locator('button').filter({ visible: true }).nth(index)

/**
 * How the bar's controls break its rules, as readable lines; none when they fit. `narrowSteps`:
 * the two arrows beside the date may be 36 px wide.
 */
function misfits(bar: Locator, narrowSteps: boolean): Promise<string[]> {
  return bar.evaluate((el, narrow) => {
    const out: string[] = []
    const shown = [...el.querySelectorAll('button')]
      .map((b) => ({ name: b.getAttribute('aria-label') ?? '', r: b.getBoundingClientRect() }))
      .filter(({ r }) => r.width > 0)
      .toSorted((a, b) => a.r.left - b.r.left)
    shown.forEach(({ name, r }, i) => {
      const width = narrow && (i === 2 || i === 4) ? 36 : 44
      if (r.width < width - 0.5 || r.height < 43.5) out.push(`${name}: ${r.width} × ${r.height}`)
      const from = shown[i - 1]?.r.right ?? 4
      if (r.left < from - 0.5) out.push(`${name}: starts at ${r.left}, before ${from}`)
      if (r.right > innerWidth - 3.5) out.push(`${name}: ends at ${r.right}`)
    })
    const date = el.querySelector('[data-testid="date-display"]')
    if (date === null) out.push('no date')
    else if (date.scrollWidth > date.clientWidth) out.push(`date cut: ${date.textContent}`)
    return out
  }, narrowSteps)
}

/** The day of 23 September: the longest short months, and a week that ends in the next month after it. */
const LONG_DATES = {
  en: {
    day: 'Wed 23',
    other: 'Oct 23',
    otherLong: 'Fri, Oct 23',
    week: 'Sep 21–27',
    days: '21–27',
    across: '9/28–10/4',
    acrossLong: 'Sep 28–Oct 4',
    month: 'Sep 2026',
  },
  de: {
    day: 'Mi 23',
    other: '23. Okt.',
    otherLong: 'Fr., 23. Okt.',
    week: '21.–27. Sept.',
    days: '21–27',
    across: '28.9.–4.10.',
    acrossLong: '28. Sept.–4. Okt.',
    month: 'Sept. 2026',
  },
  es: {
    day: 'mié 23',
    other: '23 oct',
    otherLong: 'vie, 23 oct',
    week: '21–27 sept',
    days: '21–27',
    across: '28/9–4/10',
    acrossLong: '28 sept–4 oct',
    month: 'sept 2026',
  },
  fr: {
    day: 'mer. 23',
    other: '23 oct.',
    otherLong: 'ven. 23 oct.',
    week: '21–27 sept.',
    days: '21–27',
    across: '28/09–04/10',
    acrossLong: '28 sept.–4 oct.',
    month: 'sept. 2026',
  },
  pt: {
    day: 'qua. 23',
    other: '23 de out.',
    otherLong: '23 de out.',
    week: '21–27 de set.',
    days: '21–27',
    across: '28/09–04/10',
    acrossLong: '28 de set.–4 de out.',
    month: 'set. de 2026',
  },
}

for (const width of [320, 360, 412]) {
  test.describe(`the phone's journal bar at ${width} px @mobile @journal`, () => {
    test.use({ ...touchPhone, viewport: { width, height: 800 } })

    for (const [language, dates] of Object.entries(LONG_DATES)) {
      test(`fits its controls and the whole date in ${language}`, async ({ page }) => {
        await page.clock.setFixedTime(new Date('2026-09-23T10:00:00'))
        await page.addInitScript((l) => localStorage.setItem('agaric-language', l), language)
        await waitForBoot(page)
        const bar = topBar(page)
        const date = page.getByTestId('date-display')
        const pickMode = async (index: number) => {
          await control(page, MODE).tap()
          await page.locator('[data-slot="popover-content"] li button').nth(index).tap()
        }
        const fits = async (text: string) => {
          await expect(date).toHaveText(text, { useInnerText: true })
          // Polled: a button just tapped is still growing back from its press.
          await expect.poll(() => misfits(bar, width < 360), text).toEqual([])
        }

        await fits(dates.day)
        await pickMode(1)
        await fits(width < 360 ? dates.days : dates.week)
        await control(page, NEXT).tap()
        await fits(width < 412 ? dates.across : dates.acrossLong)
        await control(page, TODAY).tap()
        await fits(width < 360 ? dates.days : dates.week)
        await pickMode(2)
        await fits(dates.month)
        await control(page, NEXT).tap()
        await pickMode(0)
        await fits(width === 360 ? dates.otherLong : dates.other)
      })
    }

    test('has the bookmark, or the menu has it as its first row', async ({ page }) => {
      await waitForBoot(page)
      const inBar = topBar(page).getByRole('button', { name: /bookmark/i })
      const more = page.getByRole('button', { name: 'Page actions', exact: true })
      await expect(more).toHaveCount(1)
      await expect(more).toBeVisible()
      // Before the menu opens: its sheet hides the whole bar from a query by role.
      await expect(inBar).toHaveCount(width >= 400 ? 1 : 0)
      await more.tap()
      const row = activeSheet(page).getByRole('menuitem', { name: /bookmark/i })
      if (width >= 400) {
        await expect(row).toBeHidden()
        return
      }
      await expect(row).toHaveText('Bookmark this page')
      await expect(activeSheet(page).getByRole('menuitem').first()).toHaveText('Bookmark this page')
      await row.tap()
      // Read back after the day was left.
      await navigateMobile(page, 'Pages')
      await navigateMobile(page, 'Journal')
      await more.tap()
      await expect(row).toHaveText('Remove this page from bookmarks')
    })
  })
}

test('a window too narrow for the title says the weekday in its bar @journal', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-09-23T10:00:00'))
  await page.setViewportSize({ width: 640, height: 800 })
  await waitForBoot(page)
  const date = page.getByTestId('date-display')
  const shows = async (text: string) => {
    await expect(date).toHaveText(text, { useInnerText: true })
    expect(await date.evaluate((el) => el.scrollWidth <= el.clientWidth), text).toBe(true)
  }
  await shows('Wed, Sep 23')
  await page.setViewportSize({ width: 767, height: 800 })
  await shows('Wed, Sep 23')
  // From here on the title says it.
  await page.setViewportSize({ width: 768, height: 800 })
  await shows('Sep 23')
})

/** Shows the view of row `index` of the mode menu. */
async function pickView(page: Page, index: number): Promise<void> {
  await topBar(page)
    .getByRole('button', { name: /^Journal view/ })
    .click()
  await page.locator('[data-slot="popover-content"] li button').nth(index).click()
}
const isWhole = (date: Locator) => date.evaluate((el) => el.scrollWidth <= el.clientWidth)

for (const { width, week, across } of [
  { width: 320, week: LONG_DATES.en.days, across: LONG_DATES.en.across },
  { width: 360, week: LONG_DATES.en.week, across: LONG_DATES.en.across },
  { width: 390, week: LONG_DATES.en.week, across: LONG_DATES.en.across },
]) {
  test(`a ${width} px window with a mouse says the whole date @journal`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 })
    await page.clock.setFixedTime(new Date('2026-09-23T10:00:00'))
    await waitForBoot(page)
    const date = page.getByTestId('date-display')
    const shows = async (text: string) => {
      await expect(date).toHaveText(text, { useInnerText: true })
      expect(await isWhole(date), text).toBe(true)
      await expect(date).toHaveCSS('font-size', width < 360 ? '12px' : '14px')
    }
    await shows(LONG_DATES.en.day)
    await pickView(page, 1)
    await shows(week)
    await page.getByRole('button', { name: 'Next week', exact: true }).click()
    await shows(across)
    await pickView(page, 2)
    await shows(LONG_DATES.en.month)
    // Back stays; Forward has the mouse's button and its key.
    await expect(topBar(page).getByRole('button', { name: 'Back', exact: true })).toBeVisible()
    await expect(topBar(page).getByRole('button', { name: 'Forward', exact: true })).toHaveCount(
      width < 390 ? 0 : 1,
    )
  })
}

for (const [width, across] of [
  [361, LONG_DATES.pt.across],
  [380, LONG_DATES.pt.across],
  [390, LONG_DATES.pt.across],
  [479, LONG_DATES.pt.across],
  [480, LONG_DATES.pt.acrossLong],
] as const) {
  test(`a week over two months is whole in Portuguese in a ${width} px window with a mouse @journal`, async ({
    page,
  }) => {
    await page.addInitScript(() => localStorage.setItem('agaric-language', 'pt'))
    await page.setViewportSize({ width, height: 800 })
    await page.clock.setFixedTime(new Date('2026-09-30T10:00:00'))
    await waitForBoot(page)
    await topBar(page)
      .getByRole('button', { name: /^Modo de visualização do diário/ })
      .click()
    await page.locator('[data-slot="popover-content"] li button').nth(1).click()
    const date = page.getByTestId('date-display')
    await expect(date).toHaveText(across, { useInnerText: true })
    expect(await isWhole(date)).toBe(true)
  })
}

test.describe(() => {
  test.use({ ...touchPhone, viewport: { width: 768, height: 1024 } })

  test('a 768 px tablet says the whole date @mobile @journal', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-09-23T10:00:00'))
    await waitForBoot(page)
    const date = page.getByTestId('date-display')
    const shows = async (text: string) => {
      await expect(date).toHaveText(text, { useInnerText: true })
      expect(await isWhole(date), text).toBe(true)
    }
    await pickView(page, 1)
    await shows('Sep 21–27')
    await page.getByRole('button', { name: 'Next week', exact: true }).tap()
    await shows(LONG_DATES.en.across)
    await pickView(page, 2)
    await shows(LONG_DATES.en.month)
  })

  for (const [width, across] of [
    [820, LONG_DATES.fr.across],
    [840, LONG_DATES.fr.acrossLong],
  ] as const) {
    test(`a week over two months is whole in French on a ${width} px tablet @mobile @journal`, async ({
      page,
    }) => {
      await page.addInitScript(() => localStorage.setItem('agaric-language', 'fr'))
      await page.setViewportSize({ width, height: 1180 })
      await page.clock.setFixedTime(new Date('2026-09-30T10:00:00'))
      await waitForBoot(page)
      await topBar(page)
        .getByRole('button', { name: /^Mode d/ })
        .tap()
      await page.locator('[data-slot="popover-content"] li button').nth(1).tap()
      const date = page.getByTestId('date-display')
      await expect(date).toHaveText(across, { useInnerText: true })
      expect(await isWhole(date)).toBe(true)
    })
  }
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
      content: `alpha beta gamma ${i}`,
      parentId,
      index: null,
      scope: { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL },
      blockId: null,
    })
    ids.push(row.id)
  }
  return ids
}

test.describe("a page in the phone's top bar @mobile @pages", () => {
  test.use({ ...touchPhone, viewport: { width: 320, height: 700 } })

  test('has its name there while its title is off the screen, and a tap goes to the top', async ({
    page,
  }) => {
    await waitForBoot(page)
    const title = 'A page with a name longer than the bar of a small phone has room for'
    await seedLongPage(page, title, 40)
    await openPageMobile(page, title)
    await expect(pageTitle(page)).toBeInViewport()
    await expect(pageName(page)).toBeHidden()

    await scrollTo(page, 600)
    await expect(pageName(page)).toBeVisible()
    await expect(pageName(page)).toHaveText(title)
    const name = await pageName(page).evaluate((el) => ({
      cut: el.scrollWidth > el.clientWidth,
      right: el.getBoundingClientRect().right,
    }))
    const bookmark = await topBar(page)
      .getByRole('button', { name: 'Bookmark this page' })
      .boundingBox()
    expect(name.cut).toBe(true)
    expect(name.right).toBeLessThanOrEqual(bookmark?.x ?? 0)
    const more = await page.getByRole('button', { name: 'Page actions', exact: true }).boundingBox()
    expect((more?.x ?? 0) + (more?.width ?? 0)).toBe(320 - 4)
    for (const action of ['Bookmark this page', 'Page actions'])
      await expect(page.getByRole('button', { name: action, exact: true })).toHaveCount(1)

    await pageName(page).tap()
    await expect(pageTitle(page)).toBeInViewport()
    await expect(pageName(page)).toBeHidden()
  })

  test('Back stands in for the menu button and leads where the page was opened from', async ({
    page,
  }) => {
    await waitForBoot(page)
    await expect(menuButton(page)).toBeVisible()
    await navigateMobile(page, 'Pages')
    await expect(back(page)).toHaveCount(0)
    await openPageMobile(page, 'Projects')
    await expect(back(page)).toBeVisible()
    await expect(menuButton(page)).toBeHidden()

    await back(page).tap()
    await expect(topBar(page).getByTestId('header-label')).toHaveText('Pages')
    await expect(menuButton(page)).toBeVisible()
  })
})

test.describe('a phone on its side has no top bar while a block is typed in @mobile @editor', () => {
  test.use({
    ...touchPhone,
    viewport: { width: 915, height: 412 },
    screen: { width: 915, height: 412 },
  })

  test("the day's heading stands clear of its first note", async ({ page }) => {
    await waitForBoot(page)
    const heading = await page.locator('.journal-page-header').boundingBox()
    const note = await page
      .locator('.journal-day-page [data-testid="sortable-block"]')
      .first()
      .boundingBox()
    expect((note?.y ?? 0) - ((heading?.y ?? 0) + (heading?.height ?? 0))).toBeGreaterThanOrEqual(16)
  })

  test('the bar goes with the tap, the cursor lands where the tap was, and the bar comes back', async ({
    page,
  }) => {
    await waitForBoot(page)
    const [first, second] = await seedLongPage(page, 'Sideways', 20)
    await openPageMobile(page, 'Sideways')
    await expect(topBar(page)).toBeVisible()

    // Between "alpha" and "beta" of the second block.
    const at = await blockRow(page, second ?? '').evaluate((el) => {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
      let node = walker.nextNode()
      while (node && !node.textContent?.startsWith('alpha')) node = walker.nextNode()
      if (!node) throw new Error('no text')
      const range = document.createRange()
      range.setStart(node, 5)
      range.setEnd(node, 5)
      const r = range.getBoundingClientRect()
      return { x: r.left, y: r.top + r.height / 2 }
    })
    await page.touchscreen.tap(at.x, at.y)
    await expect(blockEditor(page)).toBeFocused()
    await expect(topBar(page)).toBeHidden()
    await page.keyboard.type('X')
    await expect(blockEditor(page)).toHaveText('alphaX beta gamma 1')

    // The title is a text field too, but no block.
    await scrollTo(page, 0)
    await pageTitle(page).tap()
    await expect(pageTitle(page)).toBeFocused()
    await expect(topBar(page)).toBeVisible()
    await focusBlockById(page, first ?? '')
    await expect(topBar(page)).toBeHidden()
  })
})
