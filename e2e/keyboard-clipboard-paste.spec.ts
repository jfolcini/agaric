// @real-backend
import { devices, type Locator, type Page } from '@playwright/test'

import {
  caretSettled,
  expect,
  focusBlockById,
  ipc,
  navigateMobile,
  openPage,
  openPageMobile,
  pageTitle,
  selectEditorRange,
  settleBackend,
  test,
  waitForBoot,
} from './helpers'
import { backendTexts, caret, PAGE_EDITOR, seedPage } from './page-mode'

/**
 * Several lines tapped in an on-screen keyboard's own clipboard are a paste (#8277): blocks at once,
 * the caret after their last word, one undo for all of them. Android's keyboard commits them as
 * typed text, which CDP's `Input.insertText` does too; what the system's clipboard holds comes from
 * the app's bridge, stubbed here as `MainActivity` has it.
 */

const ITEMS = ['Apples', 'Green ones', 'Pears', 'Plums']
/** As the keyboard sends the list, and as the browser it was copied in put it on the clipboard. */
const LINES = ITEMS.join('\n')
const LIST_HTML = `<ul>${ITEMS.map((item) => `<li>${item}</li>`).join('')}</ul>`
const LAST = `${ITEMS.at(-1)}X`
const TITLE = 'Shopping'

const { hasTouch, isMobile, userAgent, viewport } = devices['Pixel 7']
const phone = { hasTouch, isMobile, userAgent, viewport }

/** Bind the bridge with `text`, and `html` beside it, on the system's clipboard. */
async function systemClipboard(page: Page, text: string, html?: string): Promise<void> {
  await page.addInitScript(
    (held) => {
      Object.assign(window, {
        AgaricShareBridge: {
          takePendingText: () => null,
          takePendingAction: () => null,
          setShortcutLabels: () => {},
          showKeyboard: () => {},
          readClipboard: () => held.text,
          readClipboardHtml: () => held.html,
        },
      })
    },
    { text, html },
  )
}

/** What a keyboard sends for a word, or for its clipboard's text. */
async function commit(page: Page, text: string): Promise<void> {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Input.insertText', { text })
}

const blockEditor = (page: Page): Locator =>
  page.locator('[data-testid="block-editor"] [contenteditable="true"]')

/** Open a page of `line` and a line after it, `line`'s editor open. */
async function openLine(page: Page, line: string): Promise<string> {
  const { pageId, ids } = await seedPage(page, TITLE, [
    [0, line],
    [0, 'next'],
  ])
  await openPageMobile(page, TITLE)
  await focusBlockById(page, ids[0] as string)
  return pageId
}

async function openInPageMode(page: Page, line: string): Promise<string> {
  const { pageId } = await seedPage(page, TITLE, [
    [0, line],
    [0, 'next'],
  ])
  await openPageMobile(page, TITLE)
  await page.getByRole('button', { name: 'Page actions', exact: true }).tap()
  await page.getByRole('menuitem', { name: 'Edit as page', exact: true }).tap()
  await expect(page.locator(`${PAGE_EDITOR} [data-page-block]`)).toHaveCount(2)
  return pageId
}

/** Put the caret after the first `offset` characters of a cell. */
const selectIn = (cell: Locator, offset: number): Promise<void> =>
  cell.evaluate((el, at) => {
    const text = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode() as Text
    getSelection()?.collapse(text, at)
    // ProseMirror reads it on `selectionchange`, a task later.
    return new Promise((resolve) => setTimeout(resolve, 50))
  }, offset)

/** Where the list lands: an empty line, the end of one, its middle and over its words. */
const PLACES = [
  { where: 'on an empty line', line: '', from: 0, to: 0, left: [] },
  {
    where: 'at the end of a line',
    line: 'Above the list',
    from: 14,
    to: 14,
    left: ['Above the list'],
  },
  { where: 'inside a line', line: 'Above the list', from: 6, to: 6, left: ['Above the list'] },
  { where: 'over words of a line', line: 'Above the list', from: 6, to: 9, left: ['Above  list'] },
]

test.describe('lines from a keyboard’s clipboard are pasted (#8277) @editor @pages @mobile', () => {
  test.use(phone)

  for (const { where, line, from, to, left } of PLACES) {
    test(`${where}, the caret after the last word`, async ({ page }) => {
      await systemClipboard(page, LINES, LIST_HTML)
      await waitForBoot(page)
      const pageId = await openLine(page, line)
      if (line !== '') await selectEditorRange(page, from, to)

      await commit(page, LINES)
      const pasted = [...left, ...ITEMS, 'next']
      await expect.poll(() => backendTexts(page, pageId)).toEqual(pasted)
      await expect(blockEditor(page)).toContainText('Plums')
      await commit(page, 'X')
      await expect(blockEditor(page)).toContainText(LAST)

      await page.keyboard.press('Escape')
      await navigateMobile(page, 'Tags')
      await openPageMobile(page, TITLE)
      await expect.poll(() => backendTexts(page, pageId)).toEqual(pasted.with(-2, LAST))
    })

    test(`${where} in page mode, the caret after the last word`, async ({ page }) => {
      await systemClipboard(page, LINES, LIST_HTML)
      await waitForBoot(page)
      const pageId = await openInPageMode(page, line)
      await caret(page, 0, from, { index: 0, offset: to })

      await commit(page, LINES)
      const pasted = [...left, ...ITEMS, 'next']
      await expect.poll(() => backendTexts(page, pageId)).toEqual(pasted)
      await commit(page, 'X')
      await expect.poll(() => backendTexts(page, pageId)).toEqual(pasted.with(-2, LAST))
    })
  }

  test('one undo takes them back, and not the words typed before', async ({ page }) => {
    await systemClipboard(page, LINES, LIST_HTML)
    await waitForBoot(page)
    const pageId = await openLine(page, 'Above')
    await commit(page, ' the list')
    await commit(page, LINES)
    await expect.poll(() => backendTexts(page, pageId)).toHaveLength(6)
    await page.locator('[data-sonner-toast]').getByRole('button', { name: 'Undo' }).tap()
    await expect.poll(() => backendTexts(page, pageId)).toEqual(['Above the list', 'next'])
  })

  test('one undo takes them back in page mode, and not the words typed before', async ({
    page,
  }) => {
    await systemClipboard(page, LINES, LIST_HTML)
    await waitForBoot(page)
    const pageId = await openInPageMode(page, 'Above')
    await caret(page, 0, 'end')
    await commit(page, ' the list')
    await commit(page, LINES)
    await expect.poll(() => backendTexts(page, pageId)).toHaveLength(6)
    await page.keyboard.press('Control+z')
    await expect.poll(() => backendTexts(page, pageId)).toEqual(['Above the list', 'next'])
  })

  for (const mode of ['block', 'page'] as const) {
    test(`in a table’s cell in ${mode} mode they are one cell’s text`, async ({ page }) => {
      await systemClipboard(page, LINES, LIST_HTML)
      await waitForBoot(page)
      const open = mode === 'page' ? openInPageMode : openLine
      const pageId = await open(page, '| a | b |\n| --- | --- |\n| Buy | 2 |')
      const editor = mode === 'page' ? page.locator(PAGE_EDITOR) : blockEditor(page)
      const cell = editor.locator('td').first()
      await cell.click()
      await selectIn(cell, 'Buy'.length)

      await commit(page, LINES)
      await expect(cell).toContainText('Plums')
      await commit(page, 'X')
      await page.keyboard.press('Escape')
      await expect
        .poll(() => backendTexts(page, pageId))
        .toEqual(['| a | b |\n| --- | --- |\n| BuyApples Green ones Pears PlumsX | 2 |', 'next'])
    })
  }

  test('a word composed just before is kept', async ({ page }) => {
    await systemClipboard(page, LINES, LIST_HTML)
    await waitForBoot(page)
    const pageId = await openLine(page, 'Above')
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Input.imeSetComposition', { text: ' it', selectionStart: 3, selectionEnd: 3 })
    await commit(page, ' it')
    await commit(page, LINES)
    await expect.poll(() => backendTexts(page, pageId)).toEqual(['Above it', ...ITEMS, 'next'])
  })

  test('a text the system’s clipboard no longer holds is pasted as its lines', async ({ page }) => {
    await systemClipboard(page, 'copied since', '<b>copied since</b>')
    await waitForBoot(page)
    const pageId = await openLine(page, 'Above')
    await commit(page, '- Apples\n- Plums\n')
    await expect
      .poll(() => backendTexts(page, pageId))
      .toEqual(['Above', 'Apples', 'Plums', 'next'])
    await commit(page, 'X')
    await expect(blockEditor(page)).toContainText(LAST)
  })

  for (const mode of ['block', 'page'] as const) {
    test(`what is typed before they are in goes behind them in ${mode} mode`, async ({ page }) => {
      await systemClipboard(page, LINES)
      await waitForBoot(page)
      const open = mode === 'page' ? openInPageMode : openLine
      const pageId = await open(page, '')
      // Lines that name a page, which page mode leaves to the backend too.
      const named = (item: string) => `- [[${TITLE}]] ${item}`
      const cdp = await page.context().newCDPSession(page)
      const compose = (text: string) =>
        cdp.send('Input.imeSetComposition', {
          text,
          selectionStart: text.length,
          selectionEnd: text.length,
        })

      if (mode === 'page') await caret(page, 0, 0)
      await commit(page, ITEMS.map(named).join('\n'))
      // A space, then a word as the keyboard composes it: whole with each letter.
      await commit(page, ' ')
      await compose('o')
      await compose('ok')
      // Enter as such a keyboard sends it, which names it only in `beforeinput`.
      await cdp.send('Input.dispatchKeyEvent', {
        type: 'keyDown',
        key: 'Unidentified',
        windowsVirtualKeyCode: 229,
        text: '\r',
      })
      await compose('m')
      await expect(page.locator('main')).toContainText('Plums ok')
      await page.keyboard.press('Escape')
      await expect
        .poll(async () =>
          (await backendTexts(page, pageId)).map((text) => text.replace(/.*\]\]/, '')),
        )
        .toEqual([...ITEMS.with(-1, `${ITEMS.at(-1)} ok`).map((item) => ` ${item}`), 'm', 'next'])
    })
  }

  test('Enter pressed before a long list is in goes on with the list', async ({ page }) => {
    const list = Array.from({ length: 200 }, (_, i) => `- Item ${i + 1}`).join('\n')
    await systemClipboard(page, list)
    await waitForBoot(page)
    await openLine(page, '')
    await commit(page, list)
    await page.keyboard.press('Enter')
    await page.keyboard.type('more')
    await expect(blockEditor(page)).toHaveText('•more')
  })

  test('one line goes in as it is typed, the caret after it', async ({ page }) => {
    await systemClipboard(page, 'the list', '<h1>the list</h1>')
    await waitForBoot(page)
    const pageId = await openLine(page, 'Above ')
    await commit(page, 'the list')
    await commit(page, 'X')
    await page.keyboard.press('Escape')
    await expect.poll(() => backendTexts(page, pageId)).toEqual(['Above the listX', 'next'])
  })

  test('in the page’s title they are one line of it', async ({ page }) => {
    await systemClipboard(page, LINES, LIST_HTML)
    await waitForBoot(page)
    await openLine(page, 'Above')
    await pageTitle(page).tap()
    await page.keyboard.press('End')
    await commit(page, ` ${LINES}`)
    await commit(page, 'X')
    await expect(pageTitle(page)).toHaveText(`${TITLE} Apples Green ones Pears ${LAST}`)
  })
})

test.describe('lines from a keyboard’s clipboard in a canvas card (#8277) @canvas @editor', () => {
  // A phone shows a canvas, and a tablet edits it.
  test.use({ hasTouch: true, viewport: { width: 1024, height: 768 } })

  test('stay in the card, the caret after the last word', async ({ page }) => {
    await systemClipboard(page, LINES, LIST_HTML)
    await waitForBoot(page)
    const { pageId, ids } = await seedPage(page, TITLE, [[0, 'Buy ']])
    const set = (blockId: string, key: string, text: string) =>
      ipc(page, 'set_property', { blockId, key, value: { value_text: text } })
    await set(pageId, 'canvas', 'true')
    await set(ids[0] as string, 'canvas_rect', '[0,0,240,120]')
    await settleBackend(page)
    await openPage(page, TITLE)
    const card = page.getByTestId('canvas-card')
    await card.dblclick()
    await expect(card.locator('.ProseMirror')).toBeFocused()
    await caretSettled(page)

    await commit(page, LINES)
    await expect(card).toContainText('Plums')
    await commit(page, 'X')
    await page.keyboard.press('Escape')
    await expect.poll(() => backendTexts(page, pageId)).toEqual([`Buy ${LINES}X`])
  })
})
