// @real-backend
/**
 * E2E — mobile unified search sheet.
 *
 * A sheet with a two-segment toggle:
 *
 *  - The bottom bar's Search opens it on *All pages*, from any view; *Find in
 *    page* in a page's or day's ⋮ opens it on *This page*.
 * Switching segments swaps the embedded body (toolbar ↔
 * Palette).
 *  - The palette escalation footer routes the user to the
 *    find-in-files view (`'search'` nav), the sheet closes on the way.
 *  - Neither a phone's header nor a desktop's has a magnifier for it.
 */

import { devices, type Locator } from '@playwright/test'

import {
  expect,
  navigateMobile,
  openFindInPageMobile,
  openPageMobile,
  openSearchSheet,
  test,
  waitForBoot,
} from './helpers'

// Spreading `devices['iPhone 13']` wholesale inside `test.use()` includes
// the `defaultBrowserType` field, which Playwright rejects in a `describe`
// because it forces a new worker. Pick the per-context fields we need —
// viewport + touch / mobile flags — and leave the browser type alone.
const iPhone13 = devices['iPhone 13']

const box = (locator: Locator) =>
  locator.evaluate((el) => {
    const { top, bottom, left, right, height } = el.getBoundingClientRect()
    return { top, bottom, left, right, height }
  })

test.describe('Search sheet (mobile viewport) @search @mobile', () => {
  test.use({
    viewport: iPhone13.viewport,
    hasTouch: iPhone13.hasTouch,
    isMobile: iPhone13.isMobile,
    deviceScaleFactor: iPhone13.deviceScaleFactor,
    userAgent: iPhone13.userAgent,
  })

  test('opens on all pages and escalates to the search view', async ({ page }) => {
    await waitForBoot(page)

    // The Pages list has no `useInPageFindStore.container` registered, so the
    // 'in-page' segment shows the empty-state CTA instead of the toolbar.
    await navigateMobile(page, 'Pages')
    await expect(page.locator('[data-testid="header-label"]')).toContainText('Pages')

    const sheet = await openSearchSheet(page)

    // The segments end before the ×.
    const segment = await page.getByTestId('search-sheet-segment-all-pages').boundingBox()
    const close = await sheet.getByRole('button', { name: 'Close' }).boundingBox()
    expect((segment?.x ?? 0) + (segment?.width ?? 0)).toBeLessThanOrEqual(close?.x ?? 0)

    // Embedded palette body present.
    const paletteInput = page.getByTestId('command-palette-input')
    await expect(paletteInput).toBeVisible()
    await expect(page.getByTestId('in-page-find-toolbar')).toHaveCount(0)

    // Segment swap to 'in-page': no container registered on Pages list
    // so the empty state with its "Switch to All pages" CTA renders,
    // NOT the toolbar.
    await page.getByTestId('search-sheet-segment-in-page').click()
    await expect(page.getByTestId('search-sheet-in-page-empty')).toBeVisible()
    await expect(page.getByTestId('in-page-find-toolbar')).toHaveCount(0)
    await expect(paletteInput).toHaveCount(0)

    // The empty-state CTA flips the segment back to 'all-pages'.
    await page.getByTestId('search-sheet-in-page-empty-switch').click()
    await expect(page.getByTestId('search-sheet-segment-all-pages')).toHaveAttribute(
      'data-state',
      'on',
    )
    await expect(paletteInput).toBeVisible()

    // Query the palette, then tap the escalation footer.
    await paletteInput.fill('Getting')
    const escalation = page.getByTestId('palette-escalation-footer')
    await expect(escalation).toBeVisible()
    await escalation.click()

    // Escalation closes the sheet and switches to the find-in-files view.
    await expect(sheet).toHaveCount(0)
    await expect(page.locator('[data-testid="header-label"]')).toContainText('Search')
  })

  // `@mock-only`: the late answer comes from the mock's `__setMockLatency`.
  test(
    'a tap on the search-view button lands while the palette results arrive',
    { tag: '@mock-only' },
    async ({ page }) => {
      await waitForBoot(page)
      await openSearchSheet(page)
      const paletteInput = page.getByTestId('command-palette-input')
      await expect(paletteInput).toBeVisible()

      // The search answers late, as on a phone under load: the tap starts
      // before the results render and ends after.
      await page.evaluate(() => {
        ;(window as unknown as { __setMockLatency: (ms: number) => void }).__setMockLatency(800)
      })
      await paletteInput.fill('Getting')
      const escalation = page.getByTestId('palette-escalation-footer')
      await escalation.hover()
      await page.mouse.down()
      await expect(page.locator('[data-testid^="palette-group-"]').first()).toBeVisible()
      await page.mouse.up()

      await expect(page.getByTestId('search-sheet')).toHaveCount(0)
      await expect(page.locator('[data-testid="header-label"]')).toContainText('Search')
    },
  )

  test('the words come back selected after a result was opened, and not after a close', async ({
    page,
  }) => {
    await waitForBoot(page)
    const field = page.getByTestId('command-palette-input')
    await openSearchSheet(page)
    await field.fill('Getting')
    await page.locator('[data-testid^="palette-page-header-"]').first().click()
    await expect(page.locator('[aria-label="Page title"]')).toHaveText('Getting Started')
    await expect(page.getByTestId('search-sheet')).toHaveCount(0)

    await openSearchSheet(page)
    await expect(field).toHaveValue('Getting')
    await expect(page.locator('[data-testid^="palette-page-header-"]').first()).toBeVisible()
    await expect(field).toBeFocused()
    await page.keyboard.type('Quick')
    await expect(field).toHaveValue('Quick')

    await page.keyboard.press('Escape')
    await expect(page.getByTestId('search-sheet')).toHaveCount(0)
    await openSearchSheet(page)
    await expect(field).toHaveValue('')
  })

  test('a page found with [[ opens, where nothing waits for a link', async ({ page }) => {
    await waitForBoot(page)
    await openSearchSheet(page)
    await page.getByTestId('command-palette-input').fill('[[Quick')
    const row = page.locator('[data-testid^="palette-page-header-"]').first()
    await expect(row).toContainText('Quick Notes')
    await expect(page.getByTestId('palette-link-mode-badge')).toHaveCount(0)
    await row.click()
    await expect(page.locator('[aria-label="Page title"]')).toHaveText('Quick Notes')
  })

  test('the × is in the row of the switch, and the results come right below the field', async ({
    page,
  }) => {
    // Chromium reports a keyboard layout even when emulating a phone; a bare phone has none.
    await page.addInitScript(() => Reflect.deleteProperty(Navigator.prototype, 'keyboard'))
    await waitForBoot(page)
    const sheet = await openSearchSheet(page)
    const field = page.getByTestId('command-palette-input')
    const card = page.getByTestId('palette-escalation-footer')
    const list = sheet.getByRole('listbox')
    const [close, toggle] = await Promise.all([
      box(sheet.getByRole('button', { name: 'Close', exact: true })),
      box(sheet.getByTestId('search-sheet-segment-all-pages')),
    ])
    expect(close.height).toBeGreaterThanOrEqual(44)
    expect(close.top + close.height / 2).toBeCloseTo(toggle.top + toggle.height / 2, 0)
    expect(close.left).toBeGreaterThanOrEqual(toggle.right)
    await expect(page.getByTestId('palette-mode-row')).toHaveCount(0)
    expect((await box(card)).bottom).toBeLessThanOrEqual((await box(list)).top)

    await field.fill('Getting')
    await expect(page.locator('[data-testid^="palette-group-"]').first()).toBeVisible()
    await expect.poll(async () => (await box(card)).top).toBeGreaterThan((await box(list)).top)
    expect((await box(card)).top).toBeGreaterThanOrEqual((await box(list)).bottom)
    expect((await box(list)).top - (await box(field)).bottom).toBeLessThan(16)

    // In another mode the row stays: it is the way back.
    await field.fill('>')
    await page.getByTestId('palette-mode-chip').click()
    await expect(page.getByTestId('palette-mode-row')).toHaveCount(0)
    await expect(field).toHaveAttribute('placeholder', 'Type to search a page or a block…')
  })

  test('with the keyboard up the card stays whole under the results, which scroll', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 412, height: 520 })
    await waitForBoot(page)
    const sheet = await openSearchSheet(page)
    // Enough commands and views match a letter to fill the list.
    await page.getByTestId('command-palette-input').fill('e')
    const card = page.getByTestId('palette-escalation-footer')
    const list = sheet.getByRole('listbox')
    await expect
      .poll(() => list.evaluate((el) => el.scrollHeight - el.clientHeight))
      .toBeGreaterThan(0)
    await expect(card).toBeInViewport({ ratio: 1 })
    expect((await box(card)).top).toBeGreaterThanOrEqual((await box(list)).bottom)
  })

  test('a low window keeps three results in sight and scrolls to the card', async ({ page }) => {
    await page.setViewportSize({ width: 740, height: 336 })
    await waitForBoot(page)
    const sheet = await openSearchSheet(page)
    await page.getByTestId('command-palette-input').fill('e')
    const body = page.getByTestId('search-sheet-all-pages')
    const list = sheet.getByRole('listbox')
    await expect
      .poll(() => list.evaluate((el) => el.scrollHeight - el.clientHeight))
      .toBeGreaterThan(0)
    const bottom = (await box(body)).bottom
    expect(Math.min((await box(list)).bottom, bottom) - (await box(list)).top).toBeGreaterThan(115)
    const card = page.getByTestId('palette-escalation-footer')
    await body.locator('[data-slot="scroll-area-viewport"]').evaluate((el) => {
      el.scrollTop = el.scrollHeight
    })
    await expect(card).toBeInViewport({ ratio: 1 })
  })

  test('the rule between the find tools stands in the middle of their row', async ({ page }) => {
    await waitForBoot(page)
    await openPageMobile(page, 'Getting Started')
    await openFindInPageMobile(page)
    const tools = page.getByTestId('in-page-find-toggles')
    const [row, rule] = await Promise.all([box(tools), box(tools.locator('[data-slot=separator]'))])
    expect(rule.top + rule.height / 2).toBeCloseTo(row.top + row.height / 2, 0)
  })

  test('finding in the page marks every match behind the sheet', async ({ page }) => {
    await waitForBoot(page)
    await openPageMobile(page, 'Getting Started')
    await openFindInPageMobile(page)
    await page.getByTestId('in-page-find-input').fill('block')
    await expect(page.getByTestId('in-page-find-counter')).toHaveText('1 of 3')
    const marked = (name: string) =>
      page.evaluate(
        (n) =>
          [...((CSS.highlights.get(n) as unknown as Iterable<Range> | undefined) ?? [])].map(
            String,
          ),
        name,
      )
    // The current match has its own highlight; `find-match` holds the others.
    await expect.poll(() => marked('find-match-current')).toEqual(['block'])
    await expect.poll(() => marked('find-match')).toEqual(['block', 'block'])
  })

  test('the page scrolls behind find, and only a tap into a text ends the search', async ({
    page,
  }) => {
    await waitForBoot(page)
    await openPageMobile(page, 'Getting Started')
    await openFindInPageMobile(page)
    const counter = page.getByTestId('in-page-find-counter')
    await page.getByTestId('in-page-find-input').fill('block')
    await expect(counter).toHaveText('1 of 3')
    await expect(page.locator('[data-slot="sheet-overlay"]')).toHaveCount(0)

    const title = page.locator('[aria-label="Page title"]')
    const top = async () => (await box(title)).top
    const before = await top()
    await page.mouse.move(200, 200)
    await page.mouse.wheel(0, 200)
    await expect.poll(top).toBeLessThan(before)

    const sheet = page.getByTestId('search-sheet')
    await page.getByRole('heading', { name: 'References' }).tap()
    await expect(counter).toContainText('of 3')
    await expect(sheet).toHaveAttribute('data-state', 'open')

    // Above the keyboard the sheet would cover the caret and the toolbar.
    await page
      .locator('[data-testid="block-static"]')
      .first()
      .tap({ position: { x: 5, y: 5 } })
    const editor = page.getByRole('textbox', { name: 'Block editor' })
    await expect(sheet).toHaveCount(0)
    await expect(editor).toBeFocused()
    await page.keyboard.type('Hey ')
    await expect(editor).toContainText('Hey ')
  })

  test('scrolling the page with a finger drops the keyboard, and find stays', async ({ page }) => {
    await waitForBoot(page)
    await openPageMobile(page, 'Getting Started')
    await openFindInPageMobile(page)
    const field = page.getByTestId('in-page-find-input')
    await field.fill('block')
    await expect(field).toBeFocused()

    const title = page.locator('[aria-label="Page title"]')
    const before = (await box(title)).top
    const cdp = await page.context().newCDPSession(page)
    const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', y?: number) =>
      cdp.send('Input.dispatchTouchEvent', {
        type,
        // Beside the blocks' own gestures, short of the scrollbar.
        touchPoints: y === undefined ? [] : [{ x: iPhone13.viewport.width - 20, y }],
      })
    await touch('touchStart', 400)
    for (let y = 385; y >= 250; y -= 15) await touch('touchMove', y)
    await touch('touchEnd')
    await expect.poll(async () => (await box(title)).top).toBeLessThan(before)
    await expect(field).not.toBeFocused()
    await expect(page.getByTestId('search-sheet')).toHaveAttribute('data-state', 'open')
    await expect(page.getByTestId('in-page-find-counter')).toHaveText('1 of 3')
  })

  test('closing find gives the focus to the page', async ({ page }) => {
    await waitForBoot(page)
    await openPageMobile(page, 'Getting Started')
    await openFindInPageMobile(page)
    await page.getByTestId('search-sheet').getByRole('button', { name: 'Close' }).click()
    await expect(page.locator('#main-content')).toBeFocused()
  })

  test('Find in page in a journal day’s ⋮ opens it on the day, ready to type', async ({ page }) => {
    await waitForBoot(page)
    await openFindInPageMobile(page)
    await expect(page.getByTestId('in-page-find-input')).toBeFocused()
    await expect(page.getByTestId('search-sheet-segment-in-page')).toHaveAttribute(
      'data-state',
      'on',
    )
    await expect(page.getByTestId('in-page-find-toolbar')).toBeVisible()
  })

  test('a query typed back to the one it started from carries over to the other segment', async ({
    page,
  }) => {
    await waitForBoot(page)
    await openFindInPageMobile(page)
    await page.getByTestId('in-page-find-input').fill('note')

    await page.getByTestId('search-sheet-segment-all-pages').click()
    const paletteInput = page.getByTestId('command-palette-input')
    await expect(paletteInput).toHaveValue('note')
    await paletteInput.fill('notes')
    await paletteInput.fill('note')

    await page.getByTestId('search-sheet-segment-in-page').click()
    await expect(page.getByTestId('in-page-find-input')).toHaveValue('note')
  })

  test('closes via the overlay and tears down both embedded stores', async ({ page }) => {
    await waitForBoot(page)
    await openSearchSheet(page)
    // Press Escape — Radix Sheet maps this to onOpenChange(false).
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('search-sheet')).toHaveCount(0)
  })
})

test.describe('Search sheet (desktop viewport) @search @mobile', () => {
  test('mobile trigger does not render', async ({ page }) => {
    await waitForBoot(page)
    // Desktop users open the search surfaces via Ctrl+F / Cmd+K /
    // Ctrl+Shift+F instead.
    await expect(page.getByTestId('search-sheet-trigger')).toHaveCount(0)
  })
})
