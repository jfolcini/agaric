/**
 * Typing on at the end of a link's label with an Android keyboard (#8333). It takes up the word the
 * caret is at and sends it whole with each letter, which Chromium would put behind the link.
 */

import { devices, type Page } from '@playwright/test'

import { expect, focusBlockById, openPageMobile, test, waitForBoot } from './helpers'
import { backendTexts, seedPage } from './page-mode'

const { hasTouch, isMobile, userAgent, viewport } = devices['Pixel 7']
test.use({ hasTouch, isMobile, userAgent, viewport })

const EDITOR = '[data-testid="block-editor"] [contenteditable="true"]'

interface EditorDom extends HTMLElement {
  editor: { commands: { setTextSelection: (at: number) => boolean }; view: { focus: () => void } }
}

/** What the keyboard sends for `text`, the first time in place of the characters `over` covers. */
async function compose(page: Page, text: string, over?: [number, number]): Promise<void> {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Input.imeSetComposition', {
    text,
    selectionStart: text.length,
    selectionEnd: text.length,
    ...(over && { replacementStart: over[0], replacementEnd: over[1] }),
  })
}

test.describe('typing on at the end of a link label on a phone @editor @mobile', () => {
  for (const after of ['', ' more'])
    test(`puts the letters in the label, in front of '${after}'`, async ({ page }) => {
      await waitForBoot(page)
      const href = 'https://example.org'
      const line = `See [word](${href})${after}`
      const { pageId, ids } = await seedPage(page, 'Shopping', [[0, line]])
      await openPageMobile(page, 'Shopping')
      await focusBlockById(page, ids[0] as string)
      const editor = page.locator(EDITOR)
      await editor.evaluate((dom, at) => {
        const { commands, view } = (dom as EditorDom).editor
        commands.setTextSelection(at)
        view.focus()
      }, 1 + 'See word'.length)

      await compose(page, 'words', ['See ['.length, 'See [word'.length])
      await expect(editor).toContainText('words')
      await compose(page, 'wordsh')
      await expect(editor).toContainText('wordsh')
      await expect(editor.locator('a')).toHaveAttribute('href', href)
      await page.keyboard.insertText('wordsh')
      await editor.blur()
      await expect.poll(() => backendTexts(page, pageId)).toEqual([`See [wordsh](${href})${after}`])
    })
})
