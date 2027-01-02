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
  editor: {
    commands: {
      selectAll: () => boolean
      setTextSelection: (at: number) => boolean
      toggleItalic: () => boolean
    }
    view: { focus: () => void }
  }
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

const HREF = 'https://example.org'

/** A page of one `line`, being edited with the caret at `at` in its text. */
async function edit(page: Page, line: string, at: number) {
  await waitForBoot(page)
  const { pageId, ids } = await seedPage(page, 'Shopping', [[0, line]])
  await openPageMobile(page, 'Shopping')
  await focusBlockById(page, ids[0] as string)
  const editor = page.locator(EDITOR)
  await editor.evaluate((dom, position) => {
    const { commands, view } = (dom as EditorDom).editor
    commands.setTextSelection(position)
    view.focus()
  }, 1 + at)
  return { editor, saved: () => backendTexts(page, pageId) }
}

test.describe('typing on at the end of a link label on a phone @editor @mobile', () => {
  for (const after of ['', ' more'])
    test(`puts the letters in the label, in front of '${after}'`, async ({ page }) => {
      const line = `See [word](${HREF})${after}`
      const { editor, saved } = await edit(page, line, 'See word'.length)

      await compose(page, 'words', ['See ['.length, 'See [word'.length])
      await expect(editor).toContainText('words')
      await compose(page, 'wordsh')
      await expect(editor).toContainText('wordsh')
      await expect(editor.locator('a')).toHaveAttribute('href', HREF)
      await page.keyboard.insertText('wordsh')
      await editor.blur()
      await expect.poll(saved).toEqual([`See [wordsh](${HREF})${after}`])
    })

  // ProseMirror drew the first half of the word anew, which Chromium then no longer replaced (#8346).
  for (const { line, longer, drawn } of [
    { line: `[**wo**rd](${HREF})`, longer: `[**wo**rdsh](${HREF})`, drawn: '[' },
    { line: `[**wo**rd](${HREF}) more`, longer: `[**wo**rdsh](${HREF}) more`, drawn: '[' },
    { line: '**a *wo*rd**', longer: '**a *wo*rdsh**', drawn: '**a ' },
  ])
    test(`puts the letters once behind a word in two formats: ${line}`, async ({ page }) => {
      const at = drawn.replace(/[[*]/g, '').length + 'word'.length
      const { editor, saved } = await edit(page, line, at)

      await compose(page, 'words', [drawn.length, drawn.length + 'word'.length])
      await expect(editor).toContainText('words')
      await compose(page, 'wordsh')
      await expect(editor).toContainText('wordsh')
      await page.keyboard.insertText('wordsh')
      await editor.blur()
      await expect.poll(saved).toEqual([longer])
    })

  test('Backspace and a letter in a word that is half bold leave the text behind it', async ({
    page,
  }) => {
    const { editor, saved } = await edit(page, 'wo**rd** more', 'word'.length)

    await compose(page, 'wor', [0, 'wo**rd'.length])
    await expect(editor).not.toContainText('rd')
    await compose(page, 'work')
    await expect(editor).toContainText('rk')
    await page.keyboard.insertText('work')
    await editor.blur()
    await expect.poll(saved).toEqual(['wo**rk** more'])
  })

  // The line is drawn anew then, and Chromium loses the word: the keyboard has to take it up again.
  test('Backspace in a half-bold word of a link, typed on, restarts the keyboard', async ({
    page,
  }) => {
    const { editor, saved } = await edit(page, `[**wo**rd](${HREF}) more`, 'word'.length)

    await compose(page, 'words', ['['.length, '[word'.length])
    await expect(editor).toContainText('words')
    // `restartKeyboard` turns it on or off.
    const mode = await editor.getAttribute('inputmode')
    await compose(page, 'word')
    await expect.poll(() => editor.getAttribute('inputmode')).not.toBe(mode)
    await compose(page, 'wordy', ['['.length, '[word'.length])
    await expect(editor).toContainText('wordy')
    await page.keyboard.insertText('wordy')
    await editor.blur()
    await expect.poll(saved).toEqual([`[**wo**rdy](${HREF}) more`])
  })

  test('formatting a half-bold word once it is typed leaves the keyboard alone', async ({
    page,
  }) => {
    const { editor } = await edit(page, `[**wo**rd](${HREF})`, 'word'.length)

    await compose(page, 'words', ['['.length, '[word'.length])
    await page.keyboard.insertText('words')
    await expect(editor).toContainText('words')
    const mode = await editor.getAttribute('inputmode')
    await editor.evaluate((dom) => {
      const { commands } = (dom as EditorDom).editor
      commands.selectAll()
      commands.toggleItalic()
    })
    await expect(editor.locator('em')).not.toHaveCount(0)
    expect(await editor.getAttribute('inputmode')).toBe(mode)
  })

  test('Backspace in a word that is half bold keeps the link', async ({ page }) => {
    const { editor, saved } = await edit(page, `[**wo**rd](${HREF}) more`, 'word'.length)

    await compose(page, 'wor', ['['.length, '[word'.length])
    await expect(editor).not.toContainText('word')
    await editor.blur()
    await expect.poll(saved).toEqual([`[**wo**r](${HREF}) more`])
  })
})
