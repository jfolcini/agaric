// @real-backend
import type { Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  activeAlertDialog,
  deleteBlockViaContextMenu,
  expect,
  focusBlockById,
  ipc,
  navigateToView,
  openPage,
  pasteFile,
  reopenPage,
  test,
  waitForBoot,
} from './helpers'

/**
 * A picture outlives the block it was pasted into.
 *
 * The file belongs to the block it was pasted into, and its text, `![name](attachment:<id>)`, can
 * end up in another block: joined into the line above, or copied there. Emptying the Trash then
 * purges the first block, and the purge gives the file to the live block whose text still names
 * it. Each test reads the picture's bytes back through `read_attachment` after the Trash is
 * emptied, and sees the picture drawn on the reopened page.
 *
 * `REAL_BACKEND_SPECS`: the purge and what it does with the block's files are the backend's.
 */

const SCOPE = { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL }
// A 1x1 transparent PNG.
const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
const EDITOR = '[data-testid="block-editor"] [contenteditable="true"]'

/** Create page `title` with the lines `above` and an empty one, and open it. Returns their ids. */
async function twoLines(page: Page, title: string): Promise<{ above: string; pasted: string }> {
  const pageId = await ipc<string>(page, 'create_page_in_space', {
    parentId: null,
    content: title,
    spaceId: SEED_IDS.SPACE_PERSONAL,
  })
  const line = (content: string) =>
    ipc<{ id: string }>(page, 'create_block', {
      blockType: 'content',
      content,
      parentId: pageId,
      index: null,
      scope: SCOPE,
      blockId: null,
    })
  const above = await line('above')
  const pasted = await line('')
  await openPage(page, title)
  return { above: above.id, pasted: pasted.id }
}

/** Paste the PNG into block `id`, left in edit mode. Returns the attachment's id. */
async function pastePicture(page: Page, id: string): Promise<string> {
  await focusBlockById(page, id)
  await pasteFile(page.locator('[data-testid="block-editor"]'), {
    name: 'paste.png',
    type: 'image/png',
    base64: PNG_BASE64,
  })
  await expect(page.getByText('Attached "paste.png"')).toBeVisible()
  const rows = await ipc<Array<{ id: string }>>(page, 'list_attachments', { blockId: id })
  expect(rows).toHaveLength(1)
  return rows[0]?.id ?? ''
}

const textOf = async (page: Page, blockId: string): Promise<string> =>
  (await ipc<{ content: string }>(page, 'get_block', { blockId })).content

async function emptyTrash(page: Page): Promise<void> {
  await navigateToView(page, 'Trash')
  await expect(page.locator('[data-testid="trash-item"]')).toHaveCount(1)
  await page.getByTestId('trash-empty-trash-btn').click()
  await activeAlertDialog(page).getByRole('button', { name: 'Empty Trash', exact: true }).click()
  await expect(page.locator('[data-testid="trash-item"]')).toHaveCount(0)
}

/** `read_attachment` still serves the PNG, and block `id` of the reopened page draws it. */
async function expectPictureKept(
  page: Page,
  title: string,
  id: string,
  attachmentId: string,
): Promise<void> {
  const base64 = await page.evaluate(async (attachment) => {
    const internals = (
      window as unknown as {
        __TAURI_INTERNALS__: {
          invoke: (cmd: string, args: unknown) => Promise<ArrayBuffer | number[]>
        }
      }
    ).__TAURI_INTERNALS__
    const held = await internals.invoke('read_attachment', { attachmentId: attachment })
    return btoa(String.fromCharCode(...new Uint8Array(held)))
  }, attachmentId)
  expect(base64).toBe(PNG_BASE64)

  await openPage(page, title)
  const picture = page
    .locator(`[data-testid="sortable-block"][data-block-id="${id}"]`)
    .getByRole('img', { name: 'paste.png' })
  await expect(picture).toHaveJSProperty('naturalWidth', 1)
}

test.describe('A picture outlives the block it was pasted into @editor @attachments @pages', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('joined into the line above, it is still there after the Trash is emptied', async ({
    page,
  }) => {
    const title = 'Joined picture page'
    const { above, pasted } = await twoLines(page, title)
    const attachmentId = await pastePicture(page, pasted)

    await page.keyboard.press('Control+Home')
    await page.keyboard.press('Backspace')
    await page.keyboard.press('Escape')
    await expect.poll(() => textOf(page, above)).toContain(`attachment:${attachmentId}`)
    await expect(page.locator('[data-testid="sortable-block"]')).toHaveCount(1)

    await emptyTrash(page)

    await expectPictureKept(page, title, above, attachmentId)
  })

  test('copied into another block, it is still there after its first block is purged', async ({
    page,
    context,
  }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    const title = 'Copied picture page'
    const { above, pasted } = await twoLines(page, title)
    const attachmentId = await pastePicture(page, pasted)

    // The line's whole text, picture included, copied and pasted at the end of the line above.
    await page.keyboard.press('Control+a')
    await page.keyboard.press('Control+c')
    await page.keyboard.press('Escape')
    await focusBlockById(page, above)
    await expect(page.locator(EDITOR)).toBeFocused()
    await page.keyboard.press('Control+End')
    await page.keyboard.press('Control+v')
    await page.keyboard.press('Escape')
    await expect.poll(() => textOf(page, above)).toContain(`attachment:${attachmentId}`)
    await expect.poll(() => textOf(page, pasted)).toContain(`attachment:${attachmentId}`)

    await reopenPage(page, title)
    await deleteBlockViaContextMenu(
      page,
      page.locator(`[data-testid="sortable-block"][data-block-id="${pasted}"]`),
    )
    await expect(page.locator('[data-testid="sortable-block"]')).toHaveCount(1)
    await emptyTrash(page)

    await expectPictureKept(page, title, above, attachmentId)
  })
})
