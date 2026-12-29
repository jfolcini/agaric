// @real-backend
/**
 * A picture taken out of a line's text takes its file along once the line is left, and one undo
 * brings both back (#8034). It stays while another line shows it, or is about to.
 *
 * What the delete must spare beyond that (the Trash, a caption, an add no undo could repeat) is
 * `removed_picture_tests.rs`.
 */
import type { Page } from '@playwright/test'

import {
  attachFile,
  expect,
  focusBlockById,
  ipc,
  pasteFile,
  saveBlock,
  test,
  waitForBoot,
} from './helpers'
import { modeSwitch, openPageByTitle, PAGE_EDITOR, seedPage } from './page-mode'

// A 1x1 transparent PNG.
const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='

const shown = (id: string) => `the sea ![a cat](attachment:${id})`

/** Page `title` with a line showing a picture and the line `other`, open. */
async function openWithPicture(page: Page, title: string, other = 'below') {
  const { ids } = await seedPage(page, title, [
    [0, 'x'],
    [0, other],
  ])
  const [line, below] = ids as [string, string]
  const bytes = Buffer.from(PNG_BASE64, 'base64')
  const { id: picture } = await attachFile(page, line, 'cat.png', 'image/png', bytes)
  await ipc(page, 'edit_block', { blockId: line, toText: shown(picture) })
  await openPageByTitle(page, title)
  await expect(pictures(page)).toHaveCount(1)
  return { line, below, picture }
}

const pictures = (page: Page) => page.locator('main img:not(.ProseMirror-separator)')
const editor = (page: Page) => page.locator('[data-testid="block-editor"] [contenteditable="true"]')

async function files(page: Page, blockId: string): Promise<string[]> {
  const rows = await ipc<{ id: string }[]>(page, 'list_attachments', { blockId })
  return rows.map(({ id }) => id)
}

async function text(page: Page, blockId: string): Promise<string> {
  return (await ipc<{ content: string }>(page, 'get_block', { blockId })).content
}

/** Backspace at the end of the focused text, which its picture ends, until the picture is gone. */
async function backspacePicture(page: Page, within: string): Promise<void> {
  await page.keyboard.press('End')
  await expect(async () => {
    await page.keyboard.press('Backspace')
    await expect(page.locator(`${within} img[alt="a cat"]`)).toHaveCount(0, { timeout: 200 })
  }).toPass()
}

test.describe('A picture taken out of the text @attachments @editor @pages', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('goes with its file, and one undo brings both back', async ({ page }) => {
    const { line, picture } = await openWithPicture(page, 'Beach')
    await focusBlockById(page, line)
    await backspacePicture(page, '[data-testid="block-editor"]')
    // Until the line is left, the editor's own undo may want the file.
    expect(await files(page, line)).toEqual([picture])
    await saveBlock(page, 'Escape')

    await expect.poll(() => files(page, line)).toEqual([])
    await expect(pictures(page)).toHaveCount(0)
    await expect(page.getByTestId('attachment-badge')).toHaveCount(0)

    await page.keyboard.press('Control+z')
    await expect.poll(() => text(page, line)).toBe(shown(picture))
    await expect(pictures(page)).toHaveCount(1)
    await expect(pictures(page)).toHaveAttribute('src', /^blob:/)
    expect(await files(page, line)).toEqual([picture])

    await page.keyboard.press('Control+y')
    await expect.poll(() => files(page, line)).toEqual([])
    await expect(pictures(page)).toHaveCount(0)
    expect(await text(page, line)).not.toContain('attachment:')
  })

  test('goes when its paste is undone, in the line and after it was left', async ({ page }) => {
    const { ids } = await seedPage(page, 'Pasted', [
      [0, 'one'],
      [0, 'two'],
    ])
    const [one, two] = ids as [string, string]
    await openPageByTitle(page, 'Pasted')
    const paste = async (line: string) => {
      await focusBlockById(page, line)
      await page.keyboard.press('End')
      await pasteFile(editor(page), { name: 'a cat', type: 'image/png', base64: PNG_BASE64 })
      await expect(editor(page).locator('img[alt="a cat"]')).toHaveCount(1)
    }

    await paste(one)
    await page.keyboard.press('Control+z')
    await expect(editor(page).locator('img[alt="a cat"]')).toHaveCount(0)
    await saveBlock(page, 'Escape')
    await expect.poll(() => files(page, one)).toEqual([])

    await paste(two)
    await saveBlock(page, 'Escape')
    await expect(pictures(page)).toHaveCount(1)
    await page.keyboard.press('Control+z')
    await expect.poll(() => text(page, two)).toBe('two')
    await expect.poll(() => files(page, two)).toEqual([])
    await expect(pictures(page)).toHaveCount(0)
  })

  test('stays while another page shows it', async ({ page }) => {
    const { line, picture } = await openWithPicture(page, 'Mine')
    await seedPage(page, 'Copy', [[0, shown(picture)]])
    await focusBlockById(page, line)
    await backspacePicture(page, '[data-testid="block-editor"]')
    await saveBlock(page, 'Escape')
    await expect.poll(() => text(page, line)).not.toContain('attachment:')

    await openPageByTitle(page, 'Copy')
    await expect(pictures(page)).toHaveCount(1)
    await expect(pictures(page)).toHaveAttribute('src', /^blob:/)
    expect(await files(page, line)).toEqual([picture])
  })

  test('stays when it is cut and pasted into another line', async ({ page }) => {
    const { line, below, picture } = await openWithPicture(page, 'Cut')
    await focusBlockById(page, line)
    await page.keyboard.press('End')
    await page.keyboard.press('Shift+ArrowLeft')
    await page.keyboard.press('Control+x')
    await expect(editor(page).locator('img[alt="a cat"]')).toHaveCount(0)
    await focusBlockById(page, below)
    await expect.poll(() => text(page, line)).not.toContain('attachment:')
    await page.keyboard.press('End')
    await page.keyboard.press('Control+v')
    await saveBlock(page, 'Escape')

    await expect.poll(() => text(page, below)).toContain(`attachment:${picture}`)
    await expect(
      page.locator(`[data-testid="block-static"][data-block-id="${below}"] img[alt="a cat"]`),
    ).toHaveAttribute('src', /^blob:/)
    expect(await files(page, line)).toEqual([picture])
  })

  test('goes as page mode closes, whose own undo can still bring it back', async ({ page }) => {
    const { line, picture } = await openWithPicture(page, 'Paged')
    await modeSwitch(page, 'Page').click()
    const block = page.locator(`${PAGE_EDITOR} [data-page-block]`).first()
    await expect(block.locator('img[alt="a cat"]')).toHaveCount(1)
    await block.getByText('the sea').click()
    await backspacePicture(page, PAGE_EDITOR)
    await expect.poll(() => text(page, line)).not.toContain('attachment:')
    // Nor is it drawn below the text meanwhile.
    await expect(pictures(page)).toHaveCount(0)
    expect(await files(page, line)).toEqual([picture])

    await page.keyboard.press('Control+z')
    await expect(pictures(page)).toHaveCount(1)
    await expect(pictures(page)).toHaveAttribute('src', /^blob:/)

    await backspacePicture(page, PAGE_EDITOR)
    await modeSwitch(page, 'Blocks').click()
    await expect.poll(() => files(page, line)).toEqual([])
    await expect(pictures(page)).toHaveCount(0)

    await page.keyboard.press('Control+z')
    await expect.poll(() => files(page, line)).toEqual([picture])
    await expect.poll(() => text(page, line)).toContain(`attachment:${picture}`)
    await expect(pictures(page)).toHaveCount(1)
  })
})
