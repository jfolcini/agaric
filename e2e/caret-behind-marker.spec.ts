/**
 * On Android the editor puts characters of no width before a chip for a moment, so that the
 * keyboard stays open with the caret right behind it (#8315, `caret-behind-marker.ts`). What comes in
 * that moment goes behind the chip, and the characters are never stored. That the keyboard stays
 * open shows only on a phone: `scripts/android-e2e-pick-while-composing.mjs`.
 */

import { devices, type Page } from '@playwright/test'

import {
  answerHeld,
  expect,
  focusBlockById,
  holdAnswer,
  openPageMobile,
  test,
  waitForBoot,
} from './helpers'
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

/** Types `words` as an on-screen keyboard does: for each letter a key, and the word so far. */
async function compose(page: Page, words: string): Promise<void> {
  const cdp = await page.context().newCDPSession(page)
  const key = { key: 'Unidentified', windowsVirtualKeyCode: 229 }
  const press = (letter: () => Promise<unknown>) =>
    Promise.all([
      cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...key }),
      letter(),
      cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...key }),
    ])
  for (const [i, word] of words.split(' ').entries()) {
    if (i > 0) await press(() => cdp.send('Input.insertText', { text: ' ' }))
    for (let end = 1; end <= word.length; end++) {
      const text = word.slice(0, end)
      await press(() =>
        cdp.send('Input.imeSetComposition', { text, selectionStart: end, selectionEnd: end }),
      )
      // The next key comes once the page has settled.
      await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 50)))
    }
    await cdp.send('Input.insertText', { text: word })
  }
}

test.describe('a word composed on an on-screen keyboard @editor @mobile', () => {
  test.beforeEach(({ page }) => waitForBoot(page))

  for (const { where, typed, stored } of [
    { where: 'an empty numbered line', typed: '1. ', stored: 'oak' },
    { where: 'an empty bulleted line', typed: '- ', stored: 'oak' },
    { where: 'an empty heading', typed: '# ', stored: '# oak' },
    { where: 'an empty quote', typed: '> ', stored: '> oak' },
    { where: 'the end of a bold word', typed: 'go **word**', stored: 'go **word**oak' },
  ])
    test(`goes into ${where} once`, async ({ page }) => {
      const pageId = await open(page, false, '', 0)
      await page.keyboard.type(typed)
      await compose(page, 'oak')
      await page.keyboard.press('Escape')
      await expect.poll(() => backendTexts(page, pageId)).toEqual([stored])
    })

  test('goes behind an equation once', async ({ page }) => {
    const pageId = await open(page, false, 'go $x^2$', 'go '.length + 1)
    await compose(page, 'oak')
    await expect.poll(() => backendTexts(page, pageId)).toEqual(['go $x^2$oak'])
  })

  for (const inPageMode of [false, true])
    test(`goes behind a chip once, in ${inPageMode ? 'page mode' : 'a block'}`, async ({
      page,
    }) => {
      const { pageId: errands } = await seedPage(page, 'Errands', [[0, 'Post office']])
      const pageId = await open(page, inPageMode, `go [[${errands}]]`, 'go '.length + 1)
      await compose(page, 'oak')
      await expect.poll(() => backendTexts(page, pageId)).toEqual([`go [[${errands}]]oak`])
    })

  for (const marker of ['- ', '1. '])
    test(`goes behind a list still being pasted into an empty '${marker}' line`, async ({
      page,
    }) => {
      const pageId = await open(page, false, '', 0)
      await page.keyboard.type(marker)
      await holdAnswer(page, 'paste_blocks')
      await page.locator(BLOCK_EDITOR).evaluate((dom) => {
        const clipboardData = new DataTransfer()
        clipboardData.setData('text/plain', '- Apples\n- Plums')
        dom.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true }))
      })
      await compose(page, 'oak elm')
      await answerHeld(page)
      await expect(page.locator(BLOCK_EDITOR)).toContainText('Plumsoak elm')
      await page.keyboard.press('Escape')
      await expect.poll(() => backendTexts(page, pageId)).toEqual(['Apples', 'Plumsoak elm'])
    })
})

for (const inPageMode of [false, true]) {
  const where = inPageMode ? 'page mode' : 'a block'
  test.describe(`right behind a chip, in ${where} @editor @mobile`, () => {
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
