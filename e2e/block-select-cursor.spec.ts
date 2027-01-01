import { devices, type Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  activeMenu,
  chooseForSelection,
  expect,
  focusBlockById,
  openPage,
  openPageMobile,
  reopenPage,
  test,
  waitForBoot,
} from './helpers'

/**
 * The block-select cursor: keyboard focus kept apart from the selection,
 * as in a WAI-ARIA multi-select listbox. Ctrl+Space in a block selects it with
 * the cursor on it, Ctrl+ArrowDown moves the cursor without selecting, and
 * Ctrl+Space adds or removes the cursor block. In `e2e/` because the chords are
 * real key presses on the real frontend and the cursor is DOM focus and a focus
 * ring, neither of which jsdom shows; the batch action's effect is read back
 * from the mock after a reopen.
 */

const PAGE = 'Getting Started'
// SEED_IDS.BLOCK_GS_1..3 in src/lib/tauri-mock/seed.ts
const GS1 = SEED_IDS.BLOCK_GS_1
const GS2 = SEED_IDS.BLOCK_GS_2
const GS3 = SEED_IDS.BLOCK_GS_3
const GS4 = SEED_IDS.BLOCK_GS_4
const GS5 = SEED_IDS.BLOCK_GS_5

const row = (page: Page, id: string) => page.locator(`li[data-block-id="${id}"]`)
// The live region `announce()` writes to (src/lib/announcer.ts).
const announcer = (page: Page) => page.locator('#sr-announcer')
const selectBox = (page: Page, id: string) =>
  row(page, id).getByRole('checkbox', { name: 'Select block' })

/**
 * The cursor row holds focus and rings its frame in 3px; the row it left draws
 * nothing, and shows its checked checkbox when it is selected.
 */
async function expectCursorOn(
  page: Page,
  id: string,
  previous: string,
  previousSelected = false,
): Promise<void> {
  await expect(row(page, id)).toBeFocused()
  const content = (blockId: string) => row(page, blockId).getByTestId('block-frame')
  await expect(content(id)).toHaveCSS('box-shadow', /0px 0px 0px 3px/)
  await expect(content(previous)).toHaveCSS('box-shadow', 'none')
  if (previousSelected) await expect(selectBox(page, previous)).toBeChecked()
}

test.describe('Block-select cursor (#5734) @editor', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await openPage(page, PAGE)
  })

  test('Ctrl+Space and Ctrl+ArrowDown build a non-contiguous selection that a batch TODO acts on', async ({
    page,
  }) => {
    const toolbar = page.getByTestId('batch-toolbar')

    await focusBlockById(page, GS1)
    await page.keyboard.press('Control+Space')
    // One selected block brings no batch bar.
    await expect(toolbar).toHaveCount(0)
    // A screen reader hears the selection through the app announcer, and only there.
    await expect(announcer(page)).toHaveText('1 block selected')
    await expect(selectBox(page, GS1)).toBeChecked()
    await expectCursorOn(page, GS1, GS2)

    await page.keyboard.press('Control+ArrowDown')
    await expectCursorOn(page, GS2, GS1, true)
    await expect(toolbar).toHaveCount(0)
    await expect(selectBox(page, GS2)).not.toBeChecked()

    await page.keyboard.press('Control+Space')
    await expect(toolbar).toContainText('2 selected')
    await expect(toolbar.getByRole('status')).toHaveCount(0)
    await expect(selectBox(page, GS2)).toBeChecked()

    await page.keyboard.press('Control+Space')
    await expect(toolbar).toHaveCount(0)
    await expect(selectBox(page, GS2)).not.toBeChecked()
    await expect(row(page, GS2)).toBeFocused()

    await page.keyboard.press('Control+ArrowDown')
    await expectCursorOn(page, GS3, GS2)
    await page.keyboard.press('Control+Space')
    await expect(toolbar).toContainText('2 selected')

    await chooseForSelection(page, 'State', 'TODO')
    await expect(row(page, GS3).getByTestId('task-checkbox-todo')).toBeVisible()

    await reopenPage(page, PAGE)
    await expect(row(page, GS1).getByTestId('task-checkbox-todo')).toBeVisible()
    await expect(row(page, GS3).getByTestId('task-checkbox-todo')).toBeVisible()
    await expect(row(page, GS2).getByTestId('task-checkbox-todo')).toHaveCount(0)
  })

  test('Ctrl+A selects every block and leaves the cursor where it was', async ({ page }) => {
    await focusBlockById(page, GS2)
    await page.keyboard.press('Escape')
    await expectCursorOn(page, GS2, GS5)

    await page.keyboard.press('Control+a')

    await expect(page.getByTestId('batch-toolbar')).toContainText('5 selected')
    await expectCursorOn(page, GS2, GS5, true)
  })

  test('the cursor chords act only while focus is in the list', async ({ page }) => {
    const toolbar = page.getByTestId('batch-toolbar')
    await focusBlockById(page, GS1)
    await page.keyboard.press('Control+Space')
    await expect(selectBox(page, GS1)).toBeChecked()

    // With focus on a control outside the list the chords do nothing.
    // Focused, not clicked: a click elsewhere ends the selection.
    await page.getByRole('textbox', { name: 'Page title' }).focus()
    await page.keyboard.press('Control+Space')
    await page.keyboard.press('Control+ArrowDown')
    await expect(toolbar).toHaveCount(0)
    await expect(selectBox(page, GS1)).toBeChecked()

    // A click back on the row re-enables them. Ctrl+Space removes GS1, so the cursor
    // is still on it: Ctrl+ArrowDown above moved nothing.
    await row(page, GS1).click({ position: { x: 2, y: 2 } })
    await expect(row(page, GS1)).toBeFocused()
    await page.keyboard.press('Control+Space')
    await expect(selectBox(page, GS1)).toHaveCount(0)
    await expect(announcer(page)).toHaveText('Selection cleared')
  })
})

/** The 3px ring the cursor row draws round its frame, or `none`. */
const ring = (page: Page, id: string) => row(page, id).getByTestId('block-frame')

test.describe('The cursor ring marks keyboard use only (#7165) @editor', () => {
  test('no ring after Ctrl+Click; a key rings the cursor', async ({ page }) => {
    await waitForBoot(page)
    await openPage(page, PAGE)
    await row(page, GS2)
      .getByTestId('block-static')
      .click({ modifiers: ['Control'], position: { x: 6, y: 6 } })
    await expect(row(page, GS2)).toBeFocused()
    await expect(ring(page, GS2)).toHaveCSS('box-shadow', 'none')

    await page.keyboard.press('ArrowDown')
    await expect(ring(page, GS3)).toHaveCSS('box-shadow', /0px 0px 0px 3px/)

    await page.keyboard.press('Control+ArrowDown')
    await expectCursorOn(page, GS4, GS3)
    await page.keyboard.press('Shift+ArrowUp')
    await expect(page.locator('li[data-block-id]:focus').getByTestId('block-frame')).toHaveCSS(
      'box-shadow',
      /0px 0px 0px 3px/,
    )
  })
})

// The menu is the phone's sheet there, which gives the focus to the line on a touch phone.
test('in a narrow window Tab moves the ticked blocks after their menu @editor', async ({
  page,
}) => {
  await waitForBoot(page)
  await openPage(page, PAGE)
  await page.setViewportSize({ width: 700, height: 800 })
  const line = (id: string) => row(page, id).getByTestId('block-static')
  const position = { x: 6, y: 6 }
  for (const id of [GS2, GS3]) await line(id).click({ modifiers: ['Control'], position })
  await line(GS2).click({ button: 'right', position })
  await expect(activeMenu(page)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(activeMenu(page)).toHaveCount(0)
  // The row gets the focus back a moment after the sheet has left.
  await expect(row(page, GS3)).toBeFocused()
  await page.keyboard.press('Tab')
  for (const id of [GS2, GS3]) await expect(row(page, id)).toHaveAttribute('aria-level', '2')
})

const pixel = devices['Pixel 7']

test.describe('The cursor ring on a phone (#7165) @editor @mobile', () => {
  test.use({
    viewport: pixel.viewport,
    hasTouch: pixel.hasTouch,
    isMobile: pixel.isMobile,
    deviceScaleFactor: pixel.deviceScaleFactor,
    userAgent: pixel.userAgent,
  })

  test('a phone without a keyboard draws no ring', async ({ page }) => {
    // Chromium reports a keyboard layout even when emulating a phone; a bare phone has none.
    await page.addInitScript(() =>
      Object.defineProperty(Navigator.prototype, 'keyboard', { get: () => undefined }),
    )
    await waitForBoot(page)
    await openPageMobile(page, PAGE)
    await row(page, GS2)
      .getByTestId('block-static')
      .click({ modifiers: ['Control'], position: { x: 6, y: 6 } })
    await expect(row(page, GS2)).toBeFocused()
    await expect(page.locator('html')).not.toHaveAttribute('data-keyboard')
    // As if the last input were a key, which a phone without a keyboard never sends.
    await page.evaluate(() => document.documentElement.removeAttribute('data-pointer'))
    await expect(ring(page, GS2)).toHaveCSS('box-shadow', 'none')
  })
})
