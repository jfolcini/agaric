import { type CDPSession, devices, type Locator, type Page } from '@playwright/test'

import {
  caretAndToolbar,
  expect,
  focusBlock,
  focusBlockById,
  ipc,
  openPageMobile,
  openSearchSheet,
  test,
  waitForBoot,
} from './helpers'
import { caret, PAGE_EDITOR, seedPage, shownBlocks } from './page-mode'

/**
 * On Android the on-screen keyboard shrinks the layout viewport: the
 * webview ends at the keyboard's top (`MainActivity.kt`). So a long page has
 * one scroll level with the keyboard up, the content's, and reaching its top
 * shows the header and the first line; the visual viewport never pans. The
 * browser has no on-screen keyboard: shrinking the viewport by the Pixel 8's
 * 320 px keyboard is what the webview now sees when it opens.
 */

const { defaultBrowserType: _, ...pixel7 } = devices['Pixel 7']

const LINES = 23
const KEYBOARD = 320
const lines = Array.from({ length: LINES }, (_line, i): [number, string] => [0, `line ${i + 1}`])
/** Text that wraps the last line onto three more. */
const WRAPPING = ' and on,'.repeat(16)

async function swipeDown(page: Page, cdp: CDPSession): Promise<void> {
  // The right-hand side of the content, clear of the blocks' own gestures.
  const x = (await page.evaluate(() => window.innerWidth)) - 20
  const steps = 12
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: 150 }] })
  for (let i = 1; i <= steps; i++) {
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x, y: 150 + (340 * i) / steps }],
    })
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
}

/** The visual viewport's pan and the content's scroll, once neither has moved for ten frames. */
function settled(page: Page): Promise<{ offsetTop: number; scrollTop: number }> {
  return page.evaluate(
    () =>
      new Promise<{ offsetTop: number; scrollTop: number }>((resolve) => {
        const read = () => ({
          offsetTop: Math.round(window.visualViewport?.offsetTop ?? 0),
          scrollTop: Math.round(document.getElementById('main-content')?.scrollTop ?? -1),
        })
        let last = read()
        let still = 0
        const tick = () => {
          const now = read()
          still =
            now.offsetTop === last.offsetTop && now.scrollTop === last.scrollTop ? still + 1 : 0
          last = now
          if (still >= 10) resolve(now)
          else requestAnimationFrame(tick)
        }
        requestAnimationFrame(tick)
      }),
  )
}

test.describe('a long page with the keyboard up (#6790) @mobile @editor', () => {
  test.use(pixel7)

  const { width, height } = pixel7.viewport

  /** The page with its last line just typed and the keyboard up; that line's editor. */
  async function typeLastLine(page: Page): Promise<Locator> {
    await waitForBoot(page)
    const { ids } = await seedPage(page, 'Long page', lines.slice(0, -1))
    await openPageMobile(page, 'Long page')
    const last = ids.at(-1) as string
    await page.locator(`[data-block-id="${last}"]`).first().scrollIntoViewIfNeeded()
    const editor = await focusBlockById(page, last)
    await page.keyboard.press('End')
    await page.keyboard.press('Enter')
    await page.keyboard.type(`line ${LINES}`)
    await expect(editor).toHaveText(`line ${LINES}`)
    await page.setViewportSize({ width, height: height - KEYBOARD })
    await settled(page)
    return editor
  }

  test('the caret stays above the keyboard', async ({ page }) => {
    const editor = await typeLastLine(page)
    // The keyboard opening leaves the caret on screen, above the toolbar pinned
    // on the keyboard, and so does typing on past the end of the line.
    const opened = await caretAndToolbar(page)
    expect(opened.caret, 'caret bottom vs the toolbar top').toBeLessThanOrEqual(opened.toolbar)
    await page.keyboard.type(WRAPPING)
    await expect(editor).toHaveText(`line ${LINES}${WRAPPING}`)
    const typed = await caretAndToolbar(page)
    expect(typed.caret, 'caret bottom vs the toolbar top').toBeLessThanOrEqual(typed.toolbar)
  })

  test('one scroll reaches the header', async ({ page }) => {
    const editor = await typeLastLine(page)
    const cdp = await page.context().newCDPSession(page)
    // Up to the top, which takes a swipe or two more on a busy machine, then once on past it.
    let at = await settled(page)
    expect(at.scrollTop, 'the page opens scrolled down').toBeGreaterThan(0)
    for (let i = 0; i < 6 && at.scrollTop > 0; i++) {
      await swipeDown(page, cdp)
      at = await settled(page)
      expect(at.offsetTop, 'the screen never pans').toBe(0)
    }
    expect(at.scrollTop, 'the swipes reach the top').toBe(0)
    await swipeDown(page, cdp)
    expect(await settled(page)).toEqual({ offsetTop: 0, scrollTop: 0 })

    const header = await page.locator('header').first().boundingBox()
    const firstLine = page.locator('[data-testid="block-static"]', { hasText: /^line 1$/ })
    const top = await firstLine.evaluate((el) => el.getBoundingClientRect().top)
    expect(header?.y, 'header top').toBe(0)
    expect(top).toBeGreaterThanOrEqual((header?.y ?? 0) + (header?.height ?? 0))
    await expect(editor).toHaveText(`line ${LINES}`)
  })
})

/** How far the chips of the block being edited reach under the toolbar pinned on the keyboard. */
function chipsUnderToolbar(page: Page): Promise<number> {
  return page.evaluate(() => {
    const at = window.getSelection()?.focusNode?.parentElement
    const block = at?.closest('li[data-block-id], [data-page-block-id]')
    const chips = block?.querySelector('.block-metadata-row')?.getBoundingClientRect().bottom
    const bar = document.querySelector('[data-testid="formatting-toolbar"][data-pinned]')
    if (chips === undefined || bar === null) throw new Error('no chips or no pinned toolbar')
    return Math.max(0, chips - bar.getBoundingClientRect().top)
  })
}

test.describe('the chips of the task being edited, with the keyboard up @mobile @editor', () => {
  test.use(pixel7)

  const { width, height } = pixel7.viewport
  const keyboardUp = () => ({ width, height: height - KEYBOARD })
  const DUE = '2026-12-25'

  test('stay above the toolbar in block mode', async ({ page }) => {
    await waitForBoot(page)
    const { ids } = await seedPage(page, 'Long list', lines)
    const last = ids.at(-1) as string
    await ipc(page, 'set_due_date', { blockId: last, date: DUE })
    await openPageMobile(page, 'Long list')
    await page.locator(`[data-block-id="${last}"]`).first().scrollIntoViewIfNeeded()
    await focusBlockById(page, last)

    await page.setViewportSize(keyboardUp())
    await settled(page)
    expect(await chipsUnderToolbar(page), 'the keyboard has opened').toBe(0)
    await page.keyboard.press('End')
    await page.keyboard.type(WRAPPING)
    await settled(page)
    expect(await chipsUnderToolbar(page), 'a longer line').toBe(0)
  })
})

test.describe('the keyboard put away with Back @mobile @editor', () => {
  test.use(pixel7)

  // Android's Back closes the keyboard and leaves the field focused; growing the viewport is
  // what the webview sees of it.
  test('brings the bottom bar back and saves what was written', async ({ page }) => {
    await waitForBoot(page)
    await openPageMobile(page, 'Quick Notes')
    await focusBlock(page, 0)
    const { width, height } = pixel7.viewport
    await page.setViewportSize({ width, height: height - KEYBOARD })
    await expect(page.getByTestId('phone-nav-bar')).toBeHidden()
    await page.keyboard.type('Written. ')

    await page.setViewportSize({ width, height })
    await expect(page.getByTestId('phone-nav-bar')).toBeVisible()
    await expect(page.getByTestId('formatting-toolbar')).toHaveCount(0)
    await expect(page.getByTestId('block-static').first()).toContainText('Written.')
  })
})

/** The app comes back from another one, the keyboard put away by the leaving (Android 16, WebView 133):
 * the page has its new height as it becomes visible, and hears of it only after. */
async function leaveAndComeBack(page: Page): Promise<void> {
  const { width, height } = pixel7.viewport
  await page.evaluate(() => {
    const show = (visibilityState: DocumentVisibilityState) => {
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        value: visibilityState,
      })
      document.dispatchEvent(new Event('visibilitychange'))
    }
    show('hidden')
    Object.assign(window, { __beforeResize: () => show('visible') })
  })
  await page.setViewportSize({ width, height })
  await settled(page)
  expect(await page.evaluate(() => document.visibilityState)).toBe('visible')
}

test.describe('coming back from another app with the keyboard up (#8275) @mobile @editor @search', () => {
  test.use(pixel7)

  const { width, height } = pixel7.viewport
  const keyboardUp = { width, height: height - KEYBOARD }

  test.beforeEach(async ({ page }) => {
    // Before the app's own listeners, which a resize reaches in the order they were added.
    await page.addInitScript(() => {
      window.addEventListener('resize', () => {
        const held = window as unknown as { __beforeResize?: () => void }
        held.__beforeResize?.()
        delete held.__beforeResize
      })
    })
    await waitForBoot(page)
  })

  test('the line stays open at its cursor, until Back puts the keyboard away', async ({ page }) => {
    const { ids } = await seedPage(page, 'Half written', [[0, 'first and last']])
    await openPageMobile(page, 'Half written')
    const editor = await focusBlockById(page, ids[0] as string)
    await page.keyboard.press('Home')
    for (let i = 0; i < 'first'.length; i++) await page.keyboard.press('ArrowRight')
    await page.setViewportSize(keyboardUp)
    await settled(page)

    await leaveAndComeBack(page)
    await page.keyboard.type(', second')
    await expect(editor).toHaveText('first, second and last')

    await page.setViewportSize(keyboardUp)
    await settled(page)
    await page.setViewportSize({ width, height })
    await expect(page.getByTestId('phone-nav-bar')).toBeVisible()
    await expect(page.getByTestId('block-static')).toHaveText('first, second and last')
  })

  test('the page stays open at its cursor in Page mode', async ({ page }) => {
    await seedPage(page, 'Half written', [[0, 'first']])
    await openPageMobile(page, 'Half written')
    await page.getByRole('button', { name: 'Page actions', exact: true }).tap()
    await page.getByRole('menuitem', { name: 'Edit as page', exact: true }).tap()
    await expect(page.locator(`${PAGE_EDITOR} [data-page-block]`)).toHaveCount(1)
    await caret(page, 0, 'end')
    await page.setViewportSize(keyboardUp)
    await settled(page)

    await leaveAndComeBack(page)
    await page.keyboard.type(', second')
    expect((await shownBlocks(page)).map((b) => b.text)).toEqual(['first, second'])
  })

  test('the field of a dialog keeps the focus', async ({ page }) => {
    await openSearchSheet(page)
    const field = page.getByTestId('command-palette-input')
    await page.keyboard.type('mush')
    await page.setViewportSize(keyboardUp)
    await settled(page)

    await leaveAndComeBack(page)
    await page.keyboard.type('room')
    await expect(field).toHaveValue('mushroom')
  })
})
