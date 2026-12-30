// @real-backend
/**
 * Undo and redo never cost words: one Ctrl+Z too many and a redo ends at what was typed, an undone
 * paste leaves the caret in the line it was made in, and one press takes back one thing (#8019).
 *
 * On `REAL_BACKEND_SPECS`: each step reads back what the backend holds.
 */

import type { Page } from '@playwright/test'

import {
  activeSuggestionPopup,
  blurEditors,
  closePageProperties,
  expect,
  focusBlockById,
  ipc,
  openPageProperties,
  outlastUndoGroup,
  pasteText,
  saveBlock,
  test,
  waitForBoot,
} from './helpers'
import { backendTexts, openInPageMode, openPageByTitle, PAGE_EDITOR, seedPage } from './page-mode'

const TITLE = 'Undo and words'

const blockEditor = (page: Page) => page.getByTestId('block-editor').locator('[contenteditable]')
const pageEditor = (page: Page) => page.locator(PAGE_EDITOR)

/** Sooner than a message goes by itself, which would hide one that is not taken away. */
const SOON = { timeout: 3_000 }

const NO_VALUE = {
  value_text: null,
  value_num: null,
  value_date: null,
  value_ref: null,
  value_bool: null,
}

test.beforeEach(async ({ page }) => {
  await waitForBoot(page)
})

/** Two lines, of which the first holds a saved edit older than what a test does. */
async function open(
  page: Page,
  mode: 'block' | 'page',
  seed?: (pageId: string, first: string) => Promise<void>,
) {
  const { pageId, ids } = await seedPage(page, TITLE, [
    [0, 'Hello'],
    [0, 'Tail'],
  ])
  const [first] = ids as [string]
  await seed?.(pageId, first)
  const texts = () => backendTexts(page, pageId)
  if (mode === 'page') {
    await openInPageMode(page, TITLE, 2)
    await pageEditor(page).getByText('Hello').click()
    await page.keyboard.press('End')
    return { texts, pageId, first, editor: pageEditor(page) }
  }
  await openPageByTitle(page, TITLE)
  await focusBlockById(page, first)
  await page.keyboard.press('Control+End')
  return { texts, pageId, first, editor: blockEditor(page) }
}

for (const mode of ['block', 'page'] as const) {
  test(`redo brings typed words back after too many undos, in ${mode} mode @editor @pages`, async ({
    page,
  }) => {
    const { texts, editor } = await open(page, mode)
    await page.keyboard.type(' there')
    await expect.poll(texts).toEqual(['Hello there', 'Tail'])
    for (let i = 0; i < 3; i++) await page.keyboard.press('Control+z')
    await expect.poll(texts).toEqual(['Hello', 'Tail'])
    await expect(editor).toBeFocused()
    // The second has nothing left to bring back, and takes nothing away.
    for (let i = 0; i < 2; i++) {
      await page.keyboard.press('Control+Shift+z')
      await expect(editor).toContainText('Hello there')
      await expect(editor).toBeFocused()
    }
    await page.keyboard.press('End')
    await page.keyboard.type(' you')
    await expect.poll(texts).toEqual(['Hello there you', 'Tail'])
  })
}

test('one Ctrl+Z brings back a line emptied and left, and what was typed before it stays @editor', async ({
  page,
}) => {
  const { texts } = await open(page, 'block')
  await page.keyboard.type(' there')
  await saveBlock(page, 'Escape')
  await expect.poll(texts).toEqual(['Hello there', 'Tail'])
  await outlastUndoGroup(page)
  const tail = page.getByTestId('sortable-block').filter({ hasText: 'Tail' })
  await tail.locator('.block-static').click()
  await page.keyboard.press('Control+a')
  await page.keyboard.press('Backspace')
  await page.keyboard.press('Escape')
  await expect.poll(texts).toEqual(['Hello there'])
  await page.keyboard.press('Control+z')
  await expect.poll(texts).toEqual(['Hello there', 'Tail'])
  await expect(tail).toBeVisible()
  await page.keyboard.press('Control+z')
  await expect.poll(texts).toEqual(['Hello', 'Tail'])
  await page.keyboard.press('Control+y')
  await expect.poll(texts).toEqual(['Hello there', 'Tail'])
  await page.keyboard.press('Control+y')
  await expect.poll(texts).toEqual(['Hello there'])
})

test('after a paste of lines is undone the next letters go where it was made @editor', async ({
  page,
}) => {
  const { texts, editor } = await open(page, 'block')
  await page.keyboard.type(' there')
  for (const undo of ['key', 'button'] as const) {
    await pasteText(editor, '- a\n- b\n- c')
    await expect.poll(texts).toContain('c')
    const message = page.locator('[data-sonner-toast]').filter({ hasText: 'Pasted' })
    await expect(message).toBeVisible()
    if (undo === 'key') await page.keyboard.press('Control+z')
    else await message.getByRole('button', { name: 'Undo' }).click()
    await expect.poll(async () => (await texts()).length).toBe(2)
    await expect(editor).toBeFocused()
    await expect(message).toHaveCount(0, SOON)
    await page.keyboard.type(undo === 'key' ? ' you' : ' too')
    await expect
      .poll(texts)
      .toEqual([undo === 'key' ? 'Hello there you' : 'Hello there you too', 'Tail'])
  }
})

for (const mode of ['block', 'page'] as const) {
  test(`a pick and a paste come back alone, not with the words before, in ${mode} mode @editor @pages`, async ({
    page,
  }) => {
    const { texts, editor } = await open(page, mode)
    // Pressed as fast as it goes: the editor joins what falls within half a second.
    await page.keyboard.type(' there')
    await pasteText(editor, ' pasted')
    await expect(editor).toContainText('Hello there pasted')
    await page.keyboard.press('Control+z')
    await expect(editor).toContainText('Hello there')
    await expect(editor).not.toContainText('pasted')
    await page.keyboard.press('Control+y')
    await expect(editor).toContainText('Hello there pasted')

    await page.keyboard.type(' and [[Quick')
    const popup = activeSuggestionPopup(page)
    await popup.getByRole('option').first().click()
    await expect(popup).toHaveCount(0)
    await expect(editor.getByTestId('block-link-chip')).toBeVisible()
    await page.keyboard.press('Control+z')
    await expect(editor).toContainText('Hello there pasted and [[Quick')
    await blurEditors(page)
    await expect.poll(async () => (await texts())[0]).toContain('Hello there pasted and')
  })
}

for (const mode of ['block', 'page'] as const) {
  test(`a chip and a page property come back before the words typed ahead of them, in ${mode} mode @editor @pages`, async ({
    page,
  }) => {
    const { texts, first, pageId } = await open(page, mode, async (seededPage, block) => {
      for (const [blockId, key, value_text] of [
        [block, 'context', '@office'],
        [seededPage, 'reviewer', 'Ana'],
      ] as const) {
        await ipc(page, 'set_property', { blockId, key, value: { ...NO_VALUE, value_text } })
      }
    })
    const read = async (blockId: string, key: string) =>
      (await ipc<{ value_text: string | null } | null>(page, 'get_property', { blockId, key }))
        ?.value_text
    await page.keyboard.type(' there')
    await expect.poll(texts).toEqual(['Hello there', 'Tail'])
    await blurEditors(page)

    const chip = (text: string) => page.getByRole('button', { name: `Context: ${text}` })
    const field = page.getByRole('textbox', { name: 'Edit property', exact: true })
    await chip('@office').click()
    await field.fill('@home')
    await field.press('Enter')
    await expect(chip('@home')).toBeVisible()

    const dialog = await openPageProperties(page)
    const reviewer = dialog.getByRole('textbox', { name: 'reviewer value', exact: true })
    await reviewer.fill('Bo')
    await reviewer.press('Enter')
    await closePageProperties(page)

    const state = async () => [
      await read(pageId, 'reviewer'),
      await read(first, 'context'),
      ...(await texts()),
    ]
    await expect.poll(state).toEqual(['Bo', '@home', 'Hello there', 'Tail'])
    await page.keyboard.press('Control+z')
    await expect.poll(state).toEqual(['Ana', '@home', 'Hello there', 'Tail'])
    await page.keyboard.press('Control+z')
    await expect.poll(state).toEqual(['Ana', '@office', 'Hello there', 'Tail'])
    await expect(chip('@office')).toBeVisible()
    await page.keyboard.press('Control+z')
    await expect.poll(state).toEqual(['Ana', '@office', 'Hello', 'Tail'])
    for (let i = 0; i < 3; i++) await page.keyboard.press('Control+y')
    await expect.poll(state).toEqual(['Bo', '@home', 'Hello there', 'Tail'])
    await expect(chip('@home')).toBeVisible()
  })
}
