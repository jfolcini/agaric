/**
 * E2E — on a 390 × 844 phone, overlays rise from the bottom: the block
 * properties panel, History, Outline, Keyboard shortcuts, New page and the
 * block date picker are bottom sheets, and the block long-press menu and the
 * page ⋮ menu are bottom-sheet lists. Each must sit on the bottom edge and span
 * the width, and a tall one stops at the header. Toasts sit at the bottom too,
 * above the bottom bar and clear of the soft keyboard and the
 * field being typed in; while a bottom sheet is open they move to the top, off
 * its buttons. The search sheet keeps one close button, and
 * no sheet has a grab bar.
 *
 * A sheet's bottom is the viewport's: `SheetContent` anchors at `bottom-0` and
 * Chromium reports no safe-area inset.
 */

import { devices, type Locator, type Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import { expectToastCloseInside, runSlashCommand } from './domain'
import {
  afterFrame,
  activeMenu,
  activePopover,
  activeSheet,
  centerOf,
  clearConsoleErrors,
  emitMockEvent,
  expect,
  focusBlock,
  ipc,
  navigateMobile,
  navigateToView,
  openFiltersSheet,
  openFindInPageMobile,
  openMobileSidebar,
  openPage,
  openPageMobile,
  openSearchSheet,
  pickTagAction,
  saveBlock,
  scrollerOf,
  settleBackend,
  test,
  touchLongPress,
  waitForBoot,
} from './helpers'

const iPhone13 = devices['iPhone 13']
const PAGE = 'Getting Started'
const TOUCH_FLOOR = 44

interface Edges {
  left: number
  right: number
  bottom: number
}

/** The edges of the sheet holding `loc` (or of `loc` itself when it has none). */
function sheetEdges(loc: Locator): Promise<Edges> {
  return loc.evaluate((el) => {
    const r = (el.closest('[data-slot="sheet-content"]') ?? el).getBoundingClientRect()
    return { left: Math.round(r.left), right: Math.round(r.right), bottom: Math.round(r.bottom) }
  })
}

async function expectBottomSheet(page: Page, loc: Locator): Promise<void> {
  await expect(loc).toBeVisible()
  const { width, height } = page.viewportSize() ?? { width: 0, height: 0 }
  await expect.poll(() => sheetEdges(loc)).toEqual({ left: 0, right: width, bottom: height })
}

async function openBlockMenu(page: Page): Promise<Locator> {
  await openPageMobile(page, PAGE)
  const id = await page
    .locator('[data-testid="sortable-block"]')
    .first()
    .getAttribute('data-block-id')
  await touchLongPress(page, `[data-testid="block-static"][data-block-id="${id}"]`)
  return activeMenu(page)
}

/** The open sheet is square, edge to edge, with no grab bar (#7040). */
async function expectSquareNoHandle(page: Page): Promise<void> {
  const sheet = activeSheet(page)
  await expect(sheet).toBeVisible()
  const corners = await sheet.evaluate((el) => {
    const s = getComputedStyle(el)
    return [s.borderTopLeftRadius, s.borderTopRightRadius]
  })
  expect(corners).toEqual(['0px', '0px'])
  await expect(sheet.locator('[data-slot="sheet-drag-handle"]')).toHaveCount(0)
}

/** `row` takes the `accent` fill while pressed, and not at rest. */
async function expectPressedFill(page: Page, row: Locator, accent: string): Promise<void> {
  const fill = () => row.evaluate((el) => getComputedStyle(el).backgroundColor)
  expect(await fill()).not.toBe(accent)
  await afterFrame(page)
  const { x, y } = await centerOf(row, 'row')
  await page.mouse.move(x, y)
  await page.mouse.down()
  await expect.poll(fill).toBe(accent)
  await page.mouse.up()
}

/** `--accent`, resolved by the browser to the colour a pressed row should show. */
function accentColor(page: Page): Promise<string> {
  return page.evaluate(() => {
    const probe = document.createElement('div')
    probe.className = 'bg-accent'
    document.body.append(probe)
    const color = getComputedStyle(probe).backgroundColor
    probe.remove()
    return color
  })
}

/** Simulate the soft keyboard: on Android the webview ends at its top (#6790), so the viewport shrinks by `height`. */
async function showKeyboard(page: Page, height: number): Promise<void> {
  const { width, height: full } = page.viewportSize() ?? { width: 0, height: 0 }
  await page.setViewportSize({ width, height: full - height })
}

function overlaps(a: DOMRectLike, b: DOMRectLike): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
}

interface DOMRectLike {
  x: number
  y: number
  width: number
  height: number
}

async function box(loc: Locator): Promise<DOMRectLike> {
  const b = await loc.boundingBox()
  if (!b) throw new Error('element has no box')
  return b
}

/** On Search, capture a line through Quick Capture; returns the toast that answers it. */
async function toastOnSearch(page: Page): Promise<Locator> {
  await navigateMobile(page, 'Search')
  // The capture would give the search field its focus back, and the bar makes way for a field.
  await page.evaluate(() => (document.activeElement as HTMLElement).blur())
  await emitMockEvent(page, 'deeplink:capture', { kind: 'prefill', text: 'Toast placement' })
  const dialog = page.getByTestId('quick-capture-dialog')
  await dialog.getByRole('button', { name: 'Capture', exact: true }).tap()
  await expect(dialog).toBeHidden()
  const toast = page.locator('[data-sonner-toast]', { hasText: "Captured to today's journal" })
  await expect(toast).toBeVisible()
  return toast
}

async function expectToastAboveBar(page: Page, toast: Locator): Promise<void> {
  const bar = await box(page.getByTestId('phone-nav-bar'))
  await expect
    .poll(async () => {
      const t = await box(toast)
      return Math.round(bar.y - (t.y + t.height))
    })
    .toBe(8)
}

test.describe('Phone overlays are bottom sheets (#5931) @mobile @editor @pages @search @settings', () => {
  test.use({
    viewport: { width: 390, height: 844 },
    hasTouch: iPhone13.hasTouch,
    isMobile: iPhone13.isMobile,
    deviceScaleFactor: iPhone13.deviceScaleFactor,
    userAgent: iPhone13.userAgent,
  })

  test.beforeEach(async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await waitForBoot(page)
  })

  test('the block long-press menu is a bottom-sheet list', async ({ page }) => {
    const menu = await openBlockMenu(page)
    await expectBottomSheet(page, menu)
    // Its rows still act: Properties opens the next sheet.
    await menu.getByRole('menuitem', { name: /Properties/ }).tap()
    await expect(page.getByRole('dialog', { name: 'Block properties' })).toBeVisible()
  })

  test('block properties open as a bottom sheet', async ({ page }) => {
    const menu = await openBlockMenu(page)
    await menu.getByRole('menuitem', { name: /Properties/ }).tap()
    await expectBottomSheet(page, page.getByRole('dialog', { name: 'Block properties' }))
  })

  test('block history opens as a bottom sheet', async ({ page }) => {
    const menu = await openBlockMenu(page)
    await menu.getByRole('menuitem', { name: /History/ }).tap()
    await expectBottomSheet(page, page.getByRole('dialog', { name: 'Block history' }))
  })

  test('the page ⋮ menu is a bottom-sheet list, and Outline a bottom sheet', async ({ page }) => {
    await openPageMobile(page, PAGE)
    await page.getByRole('button', { name: 'Page actions' }).tap()
    const menu = page.getByRole('menu', { name: 'Page actions' })
    await expectBottomSheet(page, menu)
    await menu.getByRole('menuitem', { name: 'Open outline' }).tap()
    await expectBottomSheet(page, page.getByRole('dialog', { name: 'Outline' }))
  })

  test('keyboard shortcuts open as a bottom sheet', async ({ page }) => {
    await page.keyboard.type('?')
    await expect(page.getByTestId('shortcuts-table')).toBeVisible()
    await expectBottomSheet(page, activeSheet(page))
  })

  // Keyboard shortcuts overflow the screen, so the sheet runs up to its cap.
  test('a tall sheet docks under the header without covering its contents', async ({ page }) => {
    await page.keyboard.type('?')
    await expect(page.getByTestId('shortcuts-table')).toBeVisible()
    const edges = await activeSheet(page).evaluate((sheet) => {
      const header = document.querySelector('header')
      if (!header) throw new Error('no app header')
      const bottom = header.getBoundingClientRect().bottom
      return {
        sheetTop: sheet.getBoundingClientRect().top,
        headerContentBottom: bottom - Number.parseFloat(getComputedStyle(header).borderBottomWidth),
        headerBottom: bottom,
      }
    })
    expect(edges.sheetTop).toBeGreaterThanOrEqual(edges.headerContentBottom)
    expect(edges.sheetTop).toBeLessThanOrEqual(edges.headerBottom)
  })

  test('New page opens as a bottom sheet', async ({ page }) => {
    await navigateMobile(page, 'Pages')
    await page
      .locator('.page-browser-header')
      .getByRole('button', { name: 'New page', exact: true })
      .tap()
    await expectBottomSheet(page, page.getByTestId('new-page-dialog'))
  })

  test('the block date picker opens as a bottom sheet', async ({ page }) => {
    await openPageMobile(page, PAGE)
    await focusBlock(page)
    const toolbar = page.getByTestId('formatting-toolbar')
    await toolbar.getByRole('button', { name: 'More' }).tap()
    await page
      .getByTestId('toolbar-overflow-menu')
      .getByRole('button', { name: 'Set due date' })
      .tap()
    await expectBottomSheet(page, page.getByTestId('date-picker-popup'))
  })

  test('the emoji picker opens without the keyboard, on its emoji, and a tap in its field brings it', async ({
    page,
  }) => {
    // Chromium reports a keyboard layout even when emulating a phone; a bare phone has none.
    await page.addInitScript(() => Reflect.deleteProperty(Navigator.prototype, 'keyboard'))
    await waitForBoot(page)
    await openPageMobile(page, PAGE)
    await page.getByRole('button', { name: 'Page actions' }).tap()
    await page.getByRole('menuitem', { name: 'Set icon…' }).tap()
    const picker = page.getByRole('dialog', { name: 'Page icon' })
    await expect(picker).toBeFocused()
    const field = picker.getByRole('searchbox', { name: 'Search emoji' })
    await field.tap()
    await expect(field).toBeFocused()
  })

  test('the search sheet has one close button and no grab bar', async ({ page }) => {
    const sheet = await openFindInPageMobile(page)
    await expect(sheet.getByRole('button', { name: /^Close/ })).toHaveCount(1)
    await expectSquareNoHandle(page)
  })

  test('the scope toggle keeps one segment high and the results take the rest of the sheet', async ({
    page,
  }) => {
    // The Pages list offers nothing to find in: its *This page* is an empty state.
    await navigateMobile(page, 'Pages')
    await openSearchSheet(page)
    await expect(page.getByTestId('command-palette-input')).toBeVisible()

    const layout = () =>
      page.getByTestId('search-sheet').evaluate((sheet) => {
        const group = sheet.querySelector('[data-slot="toggle-group"]') as HTMLElement
        const item = group.querySelector('[data-slot="toggle-group-item"]') as HTMLElement
        const body = sheet.querySelector('[data-testid="search-sheet-all-pages"]')
        const cs = getComputedStyle(group)
        const frame = ['borderTopWidth', 'borderBottomWidth', 'paddingTop', 'paddingBottom']
          .map((k) => parseFloat(cs[k as keyof CSSStyleDeclaration] as string))
          .reduce((a, b) => a + b, 0)
        const g = group.getBoundingClientRect()
        const s = sheet.getBoundingClientRect()
        const b = body?.getBoundingClientRect()
        return {
          groupOverSegment: Math.round(g.height - item.getBoundingClientRect().height - frame),
          gapToBody: b && Math.round(b.top - g.bottom),
          bodyToSheetEnd:
            b &&
            Math.round(s.bottom - parseFloat(getComputedStyle(sheet).paddingBottom) - b.bottom),
        }
      })
    // All pages: a fixed-height sheet, which once stretched the toggle down to the palette.
    expect(await layout()).toEqual({ groupOverSegment: 0, gapToBody: 16, bodyToSheetEnd: 0 })

    await page.getByTestId('search-sheet-segment-in-page').click()
    await expect(page.getByTestId('search-sheet-in-page-empty')).toBeVisible()
    expect((await layout()).groupOverSegment).toBe(0)
  })

  // One of each kind: a MenuSheet, a plain Sheet, and a `useDialogOrSheet` dialog.
  test('each kind of bottom sheet is square, with no grab bar', async ({ page }) => {
    await openBlockMenu(page)
    await expectSquareNoHandle(page)
    await activeMenu(page)
      .getByRole('menuitem', { name: /Properties/ })
      .tap()
    await expect(page.getByRole('dialog', { name: 'Block properties' })).toBeVisible()
    await expectSquareNoHandle(page)
    await page.keyboard.press('Escape')
    await navigateMobile(page, 'Pages')
    await page
      .locator('.page-browser-header')
      .getByRole('button', { name: 'New page', exact: true })
      .tap()
    await expect(page.getByTestId('new-page-dialog')).toBeVisible()
    await expectSquareNoHandle(page)
  })

  test('menu rows and list rows fill while pressed', async ({ page }) => {
    const accent = await accentColor(page)
    // Every menu row is `menuRowVariants`: the journal mode menu (`PopoverMenuItem`).
    await page.getByRole('button', { name: /^Journal view mode/ }).tap()
    await expectPressedFill(page, page.getByRole('button', { name: 'Week', exact: true }), accent)
    // The block menu.
    const menu = await openBlockMenu(page)
    await expectPressedFill(page, menu.getByRole('menuitem', { name: 'Turn into' }), accent)
    await page.keyboard.press('Escape')
    await expect(menu).toHaveCount(0)
    // The page menu.
    await page.getByRole('button', { name: 'Page actions' }).tap()
    const pageMenu = page.getByRole('menu', { name: 'Page actions' })
    await expectPressedFill(page, pageMenu.getByRole('menuitem', { name: 'Open outline' }), accent)
    const outline = page.getByRole('dialog', { name: 'Outline' })
    await expect(outline).toBeVisible()
    // Escape reaches the sheet once it holds the focus, which the closing menu hands over later.
    await expect(outline.locator(':focus')).toHaveCount(1)
    await page.keyboard.press('Escape')
    await expect(activeSheet(page)).toHaveCount(0)
    // A Pages row (`ListItem`), not the one the list cursor rests on.
    await navigateMobile(page, 'Pages')
    await expectPressedFill(page, page.locator('[data-page-item]').nth(2), accent)
  })

  // Raised on Search, where a toast once covered the search field.
  test('a toast sits 8 px above the bottom bar, as wide as the screen allows, with a 44 px close', async ({
    page,
  }) => {
    const toast = await toastOnSearch(page)
    await expectToastAboveBar(page, toast)
    const GUTTER = 16
    expect(Math.round((await box(toast)).width)).toBe(390 - 2 * GUTTER)

    // The 24 px close button answers a tap anywhere in a 44 px square around it.
    const close = toast.locator('[data-close-button]')
    const c = await box(close)
    const cx = c.x + c.width / 2
    const cy = c.y + c.height / 2
    const half = TOUCH_FLOOR / 2 - 1
    for (const [x, y] of [
      [Math.max(1, cx - half), cy],
      [cx + half, cy],
      [cx, cy - half],
      [cx, cy + half],
    ] as const) {
      const hit = await page.evaluate(
        ({ px, py }) => document.elementFromPoint(px, py)?.closest('[data-close-button]') != null,
        { px: x, py: y },
      )
      expect(hit, `tap at ${Math.round(x)},${Math.round(y)} reaches the close button`).toBe(true)
    }
  })

  test("a toast's close button sits inside it, on its text's line", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await expectToastCloseInside(await toastOnSearch(page))
  })

  test('with the keyboard up, a toast sits above it and off the focused input', async ({
    page,
  }) => {
    const toast = await toastOnSearch(page)
    const input = page.getByPlaceholder('Search blocks...')
    // Focus without a tap: a toast lying over the field would take the tap.
    await input.focus()
    await expect(input).toBeFocused()
    const KEYBOARD = 320
    await showKeyboard(page, KEYBOARD)

    const keyboardTop = 844 - KEYBOARD
    await expect
      .poll(async () => {
        const t = await box(toast)
        return t.y + t.height <= keyboardTop
      })
      .toBe(true)
    expect(overlaps(await box(toast), await box(input))).toBe(false)
  })

  test('a toast raised while a sheet is open sits above it, then at the bottom once it closes', async ({
    page,
  }) => {
    await navigateMobile(page, 'Search')
    await page.evaluate(() =>
      (
        window as unknown as { __injectMockError: (cmd: string, msg: string) => void }
      ).__injectMockError('quick_capture_block', 'disk full'),
    )
    await emitMockEvent(page, 'deeplink:capture', { kind: 'prefill', text: 'Will fail' })
    const dialog = page.getByTestId('quick-capture-dialog')
    const capture = dialog.getByRole('button', { name: 'Capture', exact: true })
    const cancel = dialog.getByRole('button', { name: 'Cancel', exact: true })
    await capture.tap()
    const failure = page.locator('[data-sonner-toast]', { hasText: "Couldn't save quick capture" })
    await expect(failure).toBeVisible()
    // The sheet stays open for a retry; its buttons stay clear to tap.
    await expect(dialog).toBeVisible()
    const sheetTop = (await box(activeSheet(page))).y
    await expect.poll(async () => (await box(failure)).y).toBeLessThan(sheetTop)
    const t = await box(failure)
    expect(t.y + t.height).toBeLessThanOrEqual(sheetTop)
    expect(overlaps(t, await box(capture))).toBe(false)
    expect(overlaps(t, await box(cancel))).toBe(false)
    // Dismissing the toast leaves the sheet and its text for the retry.
    await failure.locator('[data-close-button]').tap()
    await expect(failure).toBeHidden()
    await expect(dialog.getByRole('textbox')).toHaveValue('Will fail')
    clearConsoleErrors(page)

    await cancel.tap()
    await expect(dialog).toBeHidden()
    await page.evaluate(() =>
      (window as unknown as { __clearMockErrors: () => void }).__clearMockErrors(),
    )
    await expectToastAboveBar(page, await toastOnSearch(page))
  })
})

test.describe('A toast leaves the header once its sheet closes (#7393) @mobile @pages @search', () => {
  // Motion on: a sheet that closes plays its exit, and the header is live under it.
  test.use({
    viewport: { width: 390, height: 844 },
    hasTouch: iPhone13.hasTouch,
    isMobile: iPhone13.isMobile,
    userAgent: iPhone13.userAgent,
  })

  /** Slow the way out alone: a tap waits until what it is on stands still. */
  async function slowExit(page: Page): Promise<void> {
    await page.addStyleTag({
      content:
        '[data-slot="sheet-content"][data-state="closed"] { animation-duration: 5s !important }',
    })
  }

  test('the drawer opens while a confirm sheet slides away', async ({ page }) => {
    await waitForBoot(page)
    for (const blockId of [SEED_IDS.BLOCK_GS_1, SEED_IDS.BLOCK_GS_3]) {
      await ipc(page, 'delete_block', { blockId })
    }
    await settleBackend(page)
    await navigateToView(page, 'Trash')
    await page.getByRole('button', { name: 'More Trash options', exact: true }).tap()
    await page.getByTestId('trash-more-menu').getByRole('button', { name: 'Restore all' }).tap()
    const dialog = page.getByRole('dialog', { name: 'Restore everything in the Trash?' })
    await expect(dialog).toBeVisible()
    // Slowed down, the sheet's exit outlasts the toast's entrance.
    await slowExit(page)
    await dialog.getByRole('button', { name: 'Restore all', exact: true }).tap()
    const toast = page.locator('[data-sonner-toast]', { hasText: '2 items restored' })
    await expect(toast).toBeVisible()
    await toast.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)))
    await expect(page.locator('.trash-restore-all-confirm[data-state="closed"]')).toHaveCount(1)

    // A bare tap: Playwright's own would wait until nothing lay on the button.
    const { x, y } = await centerOf(page.getByTestId('mobile-sidebar-trigger'), 'menu button')
    await page.touchscreen.tap(x, y)
    await expect(page.getByRole('button', { name: 'New page', exact: true })).toBeVisible()
  })

  test('a confirm sheet slides away with its question still on it', async ({ page }) => {
    await waitForBoot(page)
    await ipc(page, 'delete_block', { blockId: SEED_IDS.BLOCK_GS_1 })
    await settleBackend(page)
    await navigateToView(page, 'Trash')
    await page.getByTestId('trash-purge-btn').tap()
    const question = page.getByText(/^Delete “Welcome to Agaric!.+” for good\?$/)
    await expect(question).toBeVisible()
    await slowExit(page)
    await page.getByRole('dialog').getByRole('button', { name: 'Cancel', exact: true }).tap()
    await expect(page.locator('[data-state="closed"]', { has: question })).toHaveCount(1)
  })
})

// A phone on its side is wider than 768 px and still a phone: one rule
// (`usePhoneLayout`) picks every surface below, as it picks the drawer.
test.describe('A phone in landscape keeps the phone surfaces (#7040) @mobile @editor @pages @journal', () => {
  const LANDSCAPE = { width: 915, height: 412 }
  // `screen` too: the rule reads the screen's height, and the project's desktop
  // descriptor leaves a 1080 px one.
  test.use({
    viewport: LANDSCAPE,
    screen: LANDSCAPE,
    hasTouch: iPhone13.hasTouch,
    isMobile: iPhone13.isMobile,
    deviceScaleFactor: iPhone13.deviceScaleFactor,
    userAgent: iPhone13.userAgent,
  })

  test.beforeEach(async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await waitForBoot(page)
  })

  test('a dialog (New page) opens as a bottom sheet', async ({ page }) => {
    await navigateMobile(page, 'Pages')
    await page
      .locator('.page-browser-header')
      .getByRole('button', { name: 'New page', exact: true })
      .tap()
    await expectBottomSheet(page, page.getByTestId('new-page-dialog'))
  })

  test('the block menu is a bottom-sheet list, and Properties and History bottom sheets', async ({
    page,
  }) => {
    const menu = await openBlockMenu(page)
    await expectBottomSheet(page, menu)
    await menu.getByRole('menuitem', { name: /Properties/ }).tap()
    await expectBottomSheet(page, page.getByRole('dialog', { name: 'Block properties' }))
    await page.keyboard.press('Escape')
    await expect(activeSheet(page)).toHaveCount(0)
    await (await openBlockMenu(page)).getByRole('menuitem', { name: /History/ }).tap()
    await expectBottomSheet(page, page.getByRole('dialog', { name: 'Block history' }))
  })

  test('the page ⋮ menu is a bottom-sheet list holding the editing mode, and Outline a bottom sheet', async ({
    page,
  }) => {
    await openPageMobile(page, PAGE)
    // The Blocks | Page switch is a row of the menu, as on a phone held upright.
    await expect(page.getByRole('radiogroup', { name: 'Editing mode' })).toHaveCount(0)
    await page.getByRole('button', { name: 'Page actions' }).tap()
    const menu = page.getByRole('menu', { name: 'Page actions' })
    await expectBottomSheet(page, menu)
    await expect(menu.getByRole('menuitem', { name: 'Edit as page' })).toBeVisible()
    await menu.getByRole('menuitem', { name: 'Open outline' }).tap()
    await expectBottomSheet(page, page.getByRole('dialog', { name: 'Outline' }))
  })

  test('keyboard shortcuts open as a bottom sheet', async ({ page }) => {
    await page.keyboard.type('?')
    await expect(page.getByTestId('shortcuts-table')).toBeVisible()
    await expectBottomSheet(page, activeSheet(page))
  })

  test('the header is the phone header, and the journal day has its ⋮ menu', async ({ page }) => {
    const header = page.locator('header').first()
    await expect(page.getByTestId('mobile-sidebar-trigger')).toBeVisible()
    await expect(header.getByRole('button', { name: 'Back', exact: true })).toBeHidden()
    // Room for the 44 px targets (`--phone-header-h`).
    expect((await box(header)).height).toBeGreaterThanOrEqual(56)
    await page.getByRole('button', { name: 'Page actions' }).tap()
    await expectBottomSheet(page, page.getByRole('menu', { name: 'Page actions' }))
  })

  test('no recent-pages strip under the header', async ({ page }) => {
    for (const title of [PAGE, 'Quick Notes']) {
      await openPageMobile(page, title)
      await expect(page.locator('[aria-label="Page title"]')).toHaveText(title)
    }
    await expect(page.getByTestId('quick-access-bar')).toHaveCount(0)
  })

  test('a view header scrolls with its view, edge to edge', async ({ page }) => {
    await navigateMobile(page, 'Pages')
    const outlet = page.locator('[data-slot="main-content"] [data-testid="view-header-outlet"]')
    await expect(outlet.getByPlaceholder('Search pages...')).toBeVisible()
    const edges = await outlet.evaluate((el) => {
      const r = el.getBoundingClientRect()
      const scroller = el.closest('[data-slot="main-content"]')?.getBoundingClientRect()
      return { left: r.left, right: r.right, top: r.top - (scroller?.top ?? 0) }
    })
    expect(edges).toEqual({ left: 0, right: LANDSCAPE.width, top: 0 })
  })

  test('the calendar and the emoji picker are bottom sheets, and a page offers no new tab', async ({
    page,
  }) => {
    await page
      .locator('header')
      .first()
      .getByRole('button', { name: /Open calendar picker$/ })
      .tap()
    await expectBottomSheet(page, page.getByTestId('calendar-legend'))
    await page.keyboard.press('Escape')
    await expect(activeSheet(page)).toHaveCount(0)
    await openPageMobile(page, PAGE)
    await page.getByRole('button', { name: 'Page actions' }).tap()
    const menu = page.getByRole('menu', { name: 'Page actions' })
    // No tab bar on a phone, so nowhere for a new tab to show.
    await expect(menu.getByRole('menuitem', { name: 'Add alias' })).toBeVisible()
    await expect(menu.getByRole('menuitem', { name: 'Open in new tab' })).toHaveCount(0)
    await menu.getByRole('menuitem', { name: 'Set icon…' }).tap()
    await expectBottomSheet(page, page.getByRole('dialog', { name: 'Page icon' }))
  })

  test('Pages rows show no checkbox, the header no Today, and Agenda no scroll box of its own', async ({
    page,
  }) => {
    await navigateMobile(page, 'Pages')
    await expect(page.locator('[data-page-item]').first()).toBeVisible()
    await expect(page.locator('[data-testid^="page-select-"]').first()).toBeHidden()
    await expect(
      page.locator('header').first().getByRole('button', { name: 'Go to today' }),
    ).toHaveCount(0)
    await navigateMobile(page, 'Agenda')
    await expect(page.getByTestId('agenda-results-item').first()).toBeVisible()
    expect(await scrollerOf(page.locator('.agenda-results-list'))).toBe('main-content')
  })

  test('a toast sits above the bottom bar', async ({ page }) => {
    await expectToastAboveBar(page, await toastOnSearch(page))
  })
})

// On Android the soft keyboard shrinks the webview, so a tablet on its
// side is left with a viewport under 500 px tall: its screen is no shorter, and
// the dialog being typed in must not be swapped for a sheet, which would drop
// the text and the focus.
test.describe('A tablet stays a tablet with its keyboard up (#7040) @mobile @pages', () => {
  const tablet = devices['Galaxy Tab S9 landscape']
  const KEYBOARD = 300
  test.use({
    viewport: tablet.viewport,
    hasTouch: tablet.hasTouch,
    isMobile: tablet.isMobile,
    deviceScaleFactor: tablet.deviceScaleFactor,
    userAgent: tablet.userAgent,
  })

  test('typing in a dialog keeps the dialog and the text', async ({ page }) => {
    await waitForBoot(page)
    await page.getByRole('button', { name: 'Pages', exact: true }).tap()
    await page
      .locator('.page-browser-header')
      .getByRole('button', { name: 'New page', exact: true })
      .tap()
    const dialog = page.getByTestId('new-page-dialog')
    const title = dialog.getByRole('textbox').first()
    await title.fill('Typed before the keyboard')
    await expect(dialog).toHaveAttribute('data-slot', 'dialog-content')

    // `page.setViewportSize` would shrink the emulated screen with the viewport.
    const cdp = await page.context().newCDPSession(page)
    const { width, height } = tablet.viewport
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width,
      height: height - KEYBOARD,
      screenWidth: width,
      screenHeight: height,
      deviceScaleFactor: tablet.deviceScaleFactor,
      mobile: true,
    })
    await expect.poll(() => page.evaluate(() => window.innerHeight)).toBe(height - KEYBOARD)

    await expect(dialog).toHaveAttribute('data-slot', 'dialog-content')
    await expect(title).toHaveValue('Typed before the keyboard')
    await expect(page.locator('[data-slot="sidebar"]:not([data-mobile])')).toBeInViewport()
  })
})

const MEETINGS = SEED_IDS.PAGE_MEETINGS

/** Open the Pages view on a phone or a desktop. */
async function openPages(page: Page, phone: boolean): Promise<void> {
  if (phone) await navigateMobile(page, 'Pages')
  else await page.getByRole('button', { name: 'Pages', exact: true }).first().click()
  await expect(page.locator('[data-page-item]').first()).toBeVisible()
}

/** Meetings with a select property, whose row in its Properties offers Edit options. */
async function openMeetingsProperties(page: Page, phone: boolean): Promise<void> {
  await ipc(page, 'set_property', {
    blockId: MEETINGS,
    key: 'project',
    value: { value_text: 'alpha' },
  })
  if (phone) await openPageMobile(page, 'Meetings')
  else await openPage(page, 'Meetings')
  await page.getByRole('button', { name: /^Properties/ }).click()
  await page.getByRole('button', { name: 'Edit options for Project', exact: true }).click()
}

/** The page ⋮ menu's Add tag, which opens the page's tag picker. */
async function openTagPicker(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Page actions', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Add tag', exact: true }).click()
}

/** The Tags view's colour picker for `work`, opened from its row. */
async function openTagColorPicker(page: Page): Promise<Locator> {
  await navigateToView(page, 'Tags')
  await pickTagAction(page, 'work', 'Set tag color')
  return page.getByRole('dialog', { name: 'Set tag color' })
}

/** A page `title` holding one JavaScript code block. */
async function seedCodePage(page: Page, title: string): Promise<void> {
  const pageId = await ipc<string>(page, 'create_page_in_space', {
    parentId: null,
    content: title,
    spaceId: SEED_IDS.SPACE_PERSONAL,
  })
  await ipc(page, 'create_block', {
    blockType: 'content',
    content: '```javascript\nconst x = 1\n```',
    parentId: pageId,
    index: null,
    scope: { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL },
  })
}

/** Open the toolbar's Turn into, inline or under More; on a code block it shows the language filter. */
async function openTurnInto(page: Page): Promise<void> {
  const toolbar = page.getByTestId('formatting-toolbar')
  const inline = toolbar.getByRole('button', { name: 'Turn into', exact: true })
  if (await inline.isVisible()) {
    await inline.click()
    return
  }
  await toolbar.getByRole('button', { name: 'More' }).click()
  await page
    .getByTestId('toolbar-overflow-menu')
    .getByRole('button', { name: 'Turn into', exact: true })
    .click()
}

const codeFilter = (page: Page) => page.getByRole('textbox', { name: 'Code block language' })

// One rule, `usePhoneLayout`, makes a popover holding a field, the four
// dialogs that were still centred, and every menu a bottom sheet on a
// phone; a desktop keeps them anchored or centred.
test.describe('Phone popovers with a field, dialogs and menus are bottom sheets (#7040) @mobile @editor @pages @spaces @attachments', () => {
  test.use({
    viewport: { width: 412, height: 915 },
    hasTouch: iPhone13.hasTouch,
    isMobile: iPhone13.isMobile,
    deviceScaleFactor: iPhone13.deviceScaleFactor,
    userAgent: iPhone13.userAgent,
  })

  test.beforeEach(async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await waitForBoot(page)
  })

  test('the page tag picker is a bottom sheet', async ({ page }) => {
    await openPageMobile(page, PAGE)
    await openTagPicker(page)
    const sheet = page.getByRole('dialog', { name: 'Add tag' })
    await expectBottomSheet(page, sheet)
    await expect(sheet.getByPlaceholder('Search or create tag...')).toBeVisible()
    // The first Escape closes it, as it closes the desktop popover.
    await page.keyboard.press('Escape')
    await expect(sheet).toHaveCount(0)
  })

  test("a select property's options editor is a bottom sheet", async ({ page }) => {
    await openMeetingsProperties(page, true)
    await expectBottomSheet(page, page.getByRole('dialog', { name: 'Edit options for Project' }))
  })

  test('the Pages ⋮ menu is a bottom-sheet list', async ({ page }) => {
    await openPages(page, true)
    await page.getByTestId('page-browser-more').tap()
    await expectBottomSheet(page, page.getByTestId('saved-views-menu'))
  })

  test('the Pages filters are a bottom sheet, and Add filter one over it', async ({ page }) => {
    await openPages(page, true)
    await expectBottomSheet(page, await openFiltersSheet(page))
    await page.getByRole('button', { name: 'Add filter', exact: true }).tap()
    await expectBottomSheet(page, page.getByRole('dialog', { name: 'Add filter' }))
  })

  test("the toolbar's More is a bottom-sheet list", async ({ page }) => {
    await openPageMobile(page, PAGE)
    await focusBlock(page)
    await page.getByTestId('formatting-toolbar').getByRole('button', { name: 'More' }).tap()
    await expectBottomSheet(page, page.getByTestId('toolbar-overflow-menu'))
  })

  test('the space switcher is a bottom-sheet list', async ({ page }) => {
    const drawer = await openMobileSidebar(page)
    await drawer.getByLabel('Switch space', { exact: true }).tap()
    const sheet = page.getByRole('dialog', { name: 'Switch space' })
    await expectBottomSheet(page, sheet)
    // Its rows still act: Manage spaces opens Settings › Spaces.
    await sheet.getByRole('button', { name: 'Manage spaces…' }).tap()
    await expect(page.getByRole('region', { name: 'Spaces' })).toBeVisible()
  })

  test('choosing a space closes the drawer over it', async ({ page }) => {
    const drawer = await openMobileSidebar(page)
    await drawer.getByLabel('Switch space', { exact: true }).tap()
    await page
      .getByRole('dialog', { name: 'Switch space' })
      .getByRole('button', { name: 'Work' })
      .tap()
    await expect(drawer).toHaveCount(0)
  })

  test('the voice note recorder is a bottom sheet', async ({ page }) => {
    await openPageMobile(page, PAGE)
    await focusBlock(page)
    await runSlashCommand(page, 'voice', 'VOICE — Record a voice note')
    await expectBottomSheet(page, page.getByTestId('voice-note-dialog'))
  })

  // A tap in the sheet, or on its scrim, is the sheet's: it must not reach the
  // query block through React's portal and put the query's text in an editor.
  test("a query table cell's page picker is a bottom sheet a tap leaves the table up", async ({
    page,
  }) => {
    await ipc(page, 'create_property_def', {
      spaceId: SEED_IDS.SPACE_PERSONAL,
      key: 'owner',
      valueType: 'ref',
      options: null,
    })
    await ipc(page, 'set_property', {
      blockId: SEED_IDS.BLOCK_MTG_1,
      key: 'owner',
      value: { value_ref: SEED_IDS.PAGE_QUICK_NOTES },
    })
    await openPageMobile(page, PAGE)
    await focusBlock(page)
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.type('{{query type:property key:owner table:true}}', { delay: 20 })
    await saveBlock(page)
    const block = page.locator('[data-testid="sortable-block"]').first()
    const cell = block.getByRole('button', { name: /^Edit Owner/ })
    await cell.tap()
    const sheet = page.getByRole('dialog', { name: 'Select a page' })
    await expectBottomSheet(page, sheet)

    await sheet.getByRole('heading', { name: 'Select a page' }).tap()
    await expect(sheet).toBeVisible()
    await page.touchscreen.tap(200, (await box(sheet)).y / 2)
    await expect(sheet).toHaveCount(0)
    await expect(cell).toBeVisible()
    await expect(block.locator('[contenteditable="true"]')).toHaveCount(0)
  })

  test("a query table cell's list of values is a bottom sheet named by its column", async ({
    page,
  }) => {
    await ipc(page, 'create_property_def', {
      spaceId: SEED_IDS.SPACE_PERSONAL,
      key: 'authors',
      valueType: 'text',
      options: null,
      multiple: true,
    })
    await ipc(page, 'set_property', {
      blockId: SEED_IDS.BLOCK_MTG_1,
      key: 'authors',
      value: { value_list: ['Ann', 'Bob'] },
    })
    await openPageMobile(page, PAGE)
    await focusBlock(page)
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.type('{{query type:property key:authors table:true}}', { delay: 20 })
    await saveBlock(page)
    const block = page.locator('[data-testid="sortable-block"]').first()
    await block.getByRole('button', { name: 'Edit Authors: Ann, Bob' }).tap()
    const sheet = page.getByRole('dialog', { name: 'Authors' })
    await expectBottomSheet(page, sheet)
    await sheet.getByRole('button', { name: 'Remove Ann', exact: true }).tap()
    await expect(sheet.getByRole('button', { name: 'Remove Ann', exact: true })).toHaveCount(0)
    await sheet.getByRole('button', { name: 'Close' }).tap()
    await expect(sheet).toHaveCount(0)
    await expect(block.getByRole('button', { name: 'Edit Authors: Bob' })).toBeVisible()
    await expect(block.locator('[contenteditable="true"]')).toHaveCount(0)
  })

  // Anchored, the custom colour ran off the foot of the screen.
  test('the tag colour picker is a bottom sheet with its hex field on screen', async ({ page }) => {
    const sheet = await openTagColorPicker(page)
    await expectBottomSheet(page, sheet)
    await sheet.getByRole('button', { name: 'Custom color', exact: true }).tap()
    await expect(sheet.getByRole('textbox', { name: 'Hex color', exact: true })).toBeInViewport({
      ratio: 1,
    })
  })

  // The pick lands on the block being edited, which is still being edited after it.
  test("Turn into's code language picker is a bottom sheet the editor keeps its block through", async ({
    page,
  }) => {
    await seedCodePage(page, 'Phone code')
    await openPageMobile(page, 'Phone code')
    await focusBlock(page)
    await openTurnInto(page)
    await expectBottomSheet(page, codeFilter(page))
    await codeFilter(page).fill('python')
    await codeFilter(page).press('Enter')
    await expect(codeFilter(page)).toHaveCount(0)
    const editor = page.locator('[data-testid="block-editor"] [contenteditable="true"]')
    await expect(editor).toBeFocused()
    await expect(editor.locator('pre > code')).toHaveClass('language-python')
  })

  test("page mode's code language picker is a bottom sheet", async ({ page }) => {
    await seedCodePage(page, 'Phone page code')
    await openPageMobile(page, 'Phone page code')
    await page.getByRole('button', { name: 'Page actions', exact: true }).tap()
    await page.getByRole('menuitem', { name: 'Edit as page', exact: true }).tap()
    const editor = page.locator('[data-testid="page-mode-editor"]')
    await editor.locator('pre').tap()
    const language = page.getByTestId('page-code-bubble').getByRole('button', {
      name: 'Code block language',
    })
    await language.tap()
    await expectBottomSheet(page, codeFilter(page))
    await codeFilter(page).fill('python')
    await codeFilter(page).press('Enter')
    await expect(codeFilter(page)).toHaveCount(0)
    await expect(editor).toBeFocused()
    await expect(language).toHaveText('python')
  })
})

test.describe('A desktop keeps the anchored popovers, dropdowns and dialogs (#7040) @editor @pages @spaces', () => {
  test.use({ viewport: { width: 1440, height: 900 } })

  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('the page tag picker is an anchored popover', async ({ page }) => {
    await openPage(page, PAGE)
    await openTagPicker(page)
    const search = activePopover(page).getByPlaceholder('Search or create tag...')
    await expect(search).toBeVisible()
    await expect(activeSheet(page)).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(search).toHaveCount(0)
  })

  test("a select property's options editor is an anchored popover", async ({ page }) => {
    await openMeetingsProperties(page, false)
    await expect(activePopover(page).getByTestId('options-editor-header-project')).toBeVisible()
    await expect(activeSheet(page)).toHaveCount(0)
  })

  test('saved views and the Pages filter are anchored popovers', async ({ page }) => {
    await openPages(page, false)
    await page.getByTestId('saved-views-trigger').click()
    await expect(page.getByTestId('saved-views-menu')).toHaveAttribute(
      'data-slot',
      'popover-content',
    )
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: 'Add filter', exact: true }).click()
    await expect(activePopover(page).getByRole('button', { name: /^Tag/ }).first()).toBeVisible()
    await expect(activeSheet(page)).toHaveCount(0)
  })

  test('the space switcher is a dropdown', async ({ page }) => {
    await page.getByRole('combobox', { name: 'Switch space', exact: true }).click()
    await expect(page.getByRole('listbox')).toBeVisible()
    await expect(activeSheet(page)).toHaveCount(0)
  })

  test('the voice note recorder is a centred dialog', async ({ page }) => {
    await openPage(page, PAGE)
    await focusBlock(page)
    await runSlashCommand(page, 'voice', 'VOICE — Record a voice note')
    await expect(page.getByTestId('voice-note-dialog')).toHaveAttribute(
      'data-slot',
      'dialog-content',
    )
  })

  test('the tag colour picker and the code language picker are anchored popovers', async ({
    page,
  }) => {
    await openTagColorPicker(page)
    await expect(
      activePopover(page).getByRole('radiogroup', { name: 'Color palette' }),
    ).toBeVisible()
    await expect(activeSheet(page)).toHaveCount(0)
    await page.keyboard.press('Escape')
    await seedCodePage(page, 'Desktop code')
    await openPage(page, 'Desktop code')
    await focusBlock(page)
    await openTurnInto(page)
    await expect(
      activePopover(page).getByRole('textbox', { name: 'Code block language' }),
    ).toBeVisible()
    await expect(activeSheet(page)).toHaveCount(0)
  })
})
