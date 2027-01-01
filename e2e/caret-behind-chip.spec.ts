/**
 * On Android the editor puts characters of no width before a chip for a moment, so that the
 * keyboard stays open with the caret right behind it (#8315, `caret-behind-chip.ts`). What comes in
 * that moment goes behind the chip, and the characters are never stored. That the keyboard stays
 * open shows only on a phone: `scripts/android-e2e-pick-while-composing.mjs`.
 */

import { devices, type Page } from '@playwright/test'

import { expect, focusBlockById, openPageMobile, test, waitForBoot } from './helpers'
import { backendTexts, caret, PAGE_EDITOR, seedPage } from './page-mode'

const { hasTouch, isMobile, userAgent, viewport } = devices['Pixel 7']
test.use({ hasTouch, isMobile, userAgent, viewport })

const BLOCK_EDITOR = '[data-testid="block-editor"] [contenteditable="true"]'

interface EditorDom extends HTMLElement {
  editor: {
    commands: { setTextSelection: (at: number) => boolean }
    view: { dom: HTMLElement; focus: () => void }
  }
}

/** Opens a page of `line` and its editor, the caret `offset` places into the line. */
async function open(page: Page, inPageMode: boolean, line: string, offset: number) {
  const { pageId, ids } = await seedPage(page, 'Shopping', [[0, line]])
  await openPageMobile(page, 'Shopping')
  if (inPageMode) {
    await page.getByRole('button', { name: 'Page actions', exact: true }).tap()
    await page.getByRole('menuitem', { name: 'Edit as page', exact: true }).tap()
    await expect(page.locator(`${PAGE_EDITOR} [data-page-block]`)).toHaveCount(1)
    await caret(page, 0, offset)
  } else {
    await focusBlockById(page, ids[0] as string)
    await page.locator(BLOCK_EDITOR).evaluate((dom, at) => {
      const { commands, view } = (dom as EditorDom).editor
      commands.setTextSelection(at)
      view.focus()
    }, offset + 1)
  }
  return pageId
}

for (const inPageMode of [false, true]) {
  const where = inPageMode ? 'page mode' : 'a block'
  test.describe(`right behind a chip, in ${where} @editor @links @mobile`, () => {
    test.beforeEach(({ page }) => waitForBoot(page))

    test('typing goes on behind an entry tapped while its word is composed', async ({ page }) => {
      const pageId = await open(page, inPageMode, 'go', 2)
      await page.keyboard.type(' at [[')
      const cdp = await page.context().newCDPSession(page)
      await cdp.send('Input.imeSetComposition', { text: 'Qui', selectionStart: 3, selectionEnd: 3 })
      await page.getByRole('option', { name: 'Quick Notes' }).first().tap()
      await expect(page.getByRole('listbox')).toHaveCount(0)

      await page.keyboard.type('ok')
      await expect
        .poll(() => backendTexts(page, pageId))
        .toEqual([expect.stringMatching(/^go at \[\[[0-9A-Z]{26}\]\]ok$/)])
    })

    test('Enter parts the line there as the keyboard lets go of a word', async ({ page }) => {
      const { pageId: errands } = await seedPage(page, 'Errands', [[0, 'Post office']])
      const pageId = await open(page, inPageMode, `go [[${errands}]]word`, 'go '.length + 1)
      await page.locator(inPageMode ? PAGE_EDITOR : BLOCK_EDITOR).evaluate((element) => {
        const { dom } = (element as EditorDom).editor.view
        // In one go, as a key pressed from here comes too late at times.
        dom.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
        dom.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
        )
      })
      await expect.poll(() => backendTexts(page, pageId)).toEqual([`go [[${errands}]]`, 'word'])
    })
  })
}
