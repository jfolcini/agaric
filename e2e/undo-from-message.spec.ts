// @real-backend
/**
 * A write made outside the editor is undone like any other: by Ctrl+Z before anything older, and by
 * the *Undo* in its own message, which goes once the change is taken back (#8019).
 *
 * On `REAL_BACKEND_SPECS`: each step reads back what the backend holds.
 */

import type { Locator, Page } from '@playwright/test'

import type { BlockRow } from '../src/lib/bindings'
import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import { pageRow, pickInPageMenu } from './domain'
import {
  activeAlertDialog,
  activeDialog,
  answerHeld,
  attachFile,
  deleteBlockViaContextMenu,
  emitMockEvent,
  expect,
  focusBlockById,
  holdAnswer,
  ipc,
  navigateToView,
  openPage,
  openSearchView,
  outlastUndoGroup,
  replaceEditorText,
  saveBlock,
  settleBackend,
  submitSearch,
  test,
  waitForBoot,
} from './helpers'
import { backendTexts, openPageByTitle, seedPage } from './page-mode'

const TITLE = 'Harbour survey'
const TYPED = 'The quay, as I rewrote it'

const toast = (page: Page, text: string | RegExp): Locator =>
  page.locator('[data-sonner-toast]').filter({ hasText: text })
const undoIn = (message: Locator) => message.getByRole('button', { name: 'Undo' })
const trashed = async (page: Page) => {
  const { items } = await ipc<{ items: BlockRow[] }>(page, 'list_trash', {
    cursor: null,
    limit: 100,
    scope: { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL },
    includeEmpty: false,
  })
  return items.map((item) => item.content)
}

/** Sooner than a message goes by itself, which would hide one that is not taken away. */
const SOON = { timeout: 3_000 }

test.beforeEach(async ({ page }) => {
  await waitForBoot(page)
})

/** A page with an edit in it older than what a test does. */
async function openEdited(page: Page, second = 'Tail') {
  const { pageId, ids } = await seedPage(page, TITLE, [
    [0, 'The quay'],
    [0, second],
  ])
  const [first, last] = ids as [string, string]
  await openPageByTitle(page, TITLE)
  await focusBlockById(page, first)
  await replaceEditorText(page, TYPED)
  await saveBlock(page, 'Escape')
  const texts = () => backendTexts(page, pageId)
  await expect.poll(texts).toEqual([TYPED, second])
  await outlastUndoGroup(page)
  return { pageId, first, last, texts }
}

test('a quick capture is the first thing back, by the key and by its message @journal @editor', async ({
  page,
}) => {
  const { texts } = await openEdited(page)
  const dialog = page.getByTestId('quick-capture-dialog')
  const capture = async (text: string) => {
    await emitMockEvent(page, 'deeplink:capture', { kind: 'prefill', text })
    await expect(dialog.getByRole('textbox')).toHaveValue(text)
    await page.keyboard.press('Control+Enter')
    await expect(dialog).toHaveCount(0)
  }
  const message = toast(page, "Captured to today's journal")

  await capture('Second thoughts')
  await expect(message).toBeVisible()
  await page.keyboard.press('Control+z')
  await expect.poll(() => trashed(page)).toEqual(['Second thoughts'])
  await expect(message).toHaveCount(0, SOON)
  await page.keyboard.press('Control+y')
  await expect.poll(() => trashed(page)).toEqual([])
  await capture('Third thoughts')
  await undoIn(message).click()
  await expect.poll(() => trashed(page)).toEqual(['Third thoughts'])
  await expect(message).toHaveCount(0, SOON)
  expect(await texts()).toEqual([TYPED, 'Tail'])
})

test('Ctrl+Z on the list brings a deleted page back, and Ctrl+Y deletes it again @pages', async ({
  page,
}) => {
  const { texts } = await openEdited(page)
  // Opened from the list, which is then what comes up.
  await openPage(page, TITLE)
  await page.getByRole('button', { name: 'Page actions' }).click()
  await page.getByRole('menuitem', { name: 'Move to Trash' }).click()
  await activeAlertDialog(page).getByRole('button', { name: 'Move to Trash' }).click()
  const row = page.getByRole('row').filter({ hasText: TITLE })
  await expect(page.getByRole('grid')).toBeVisible()
  await expect(row).toHaveCount(0)
  const message = toast(page, `Moved “${TITLE}” to Trash`)
  await expect(undoIn(message)).toBeVisible()

  await page.keyboard.press('Control+z')
  await expect(row).toBeVisible()
  await expect(message).toHaveCount(0, SOON)
  expect(await trashed(page)).toEqual([])
  expect(await texts()).toEqual([TYPED, 'Tail'])
  await page.keyboard.press('Control+y')
  await expect(row).toHaveCount(0)
  await expect.poll(() => trashed(page)).toEqual([TITLE])

  // The delete closed the page, so the message's button opens it.
  await page.keyboard.press('Control+z')
  await toast(page, 'Undid delete').getByRole('button', { name: 'Open', exact: true }).click()
  await expect(page.locator('[aria-label="Page title"]')).toHaveText(TITLE)
})

test('“Link it” comes back alone, by the key and by its message @pages @editor', async ({
  page,
}) => {
  await seedPage(page, 'Fault lab', [[0, `${TITLE} as plain words`]])
  await settleBackend(page)
  const { texts } = await openEdited(page)
  const unlinked = page.getByTestId('unlinked-references')
  const mention = unlinked.getByRole('button', { name: /Link it/ })
  const message = toast(page, /^Linked/)
  await unlinked.locator('.unlinked-references-header').click()
  for (const how of ['key', 'button'] as const) {
    await mention.click()
    await expect(message).toBeVisible()
    await expect(mention).toHaveCount(0)
    if (how === 'key') await page.keyboard.press('Control+z')
    else await undoIn(message).click()
    await expect(mention).toBeVisible()
    await expect(message).toHaveCount(0, SOON)
    expect(await texts()).toEqual([TYPED, 'Tail'])
  }
})

test('a picture’s caption and a file’s name come back before the words typed ahead of them @attachments @editor', async ({
  page,
}) => {
  const { last, texts } = await openEdited(page)
  const pixel =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
  await attachFile(page, last, 'a.png', 'image/png', Buffer.from(pixel, 'base64'))
  await attachFile(page, last, 'notes.txt', 'text/plain', 'a note')
  await openPage(page, 'Quick Notes')
  await openPageByTitle(page, TITLE)
  await focusBlockById(page, last)
  await page.keyboard.press('End')
  await page.keyboard.type(' end')
  await saveBlock(page, 'Escape')
  await page.getByRole('button', { name: /^\d attachments?$/ }).click()
  await page.getByRole('list', { name: 'Attachments' }).getByText('notes.txt').hover()
  await page.getByRole('button', { name: 'Rename attachment notes.txt', exact: true }).click()
  await page.getByRole('textbox', { name: 'Rename attachment notes.txt' }).fill('plan.txt')
  await page.keyboard.press('Enter')
  const caption = page.getByTestId('image-caption-input')
  const read = async () => {
    const files = await ipc<Record<string, { filename: string }[]>>(
      page,
      'list_attachments_batch',
      {
        blockIds: [last],
      },
    )
    const props = await ipc<{ key: string; value_text: string }[]>(page, 'get_properties', {
      blockId: last,
    })
    return {
      line: (await texts())[1],
      file: files[last]?.map((row) => row.filename).find((name) => name.endsWith('.txt')),
      caption: props.find((row) => row.key === 'image_caption')?.value_text,
    }
  }
  await expect.poll(read).toEqual({ line: 'Tail end', file: 'plan.txt' })
  await caption.fill('The lake')
  await caption.press('Enter')

  const steps = [
    { line: 'Tail', file: 'notes.txt' },
    { line: 'Tail end', file: 'notes.txt' },
    { line: 'Tail end', file: 'plan.txt' },
    { line: 'Tail end', file: 'plan.txt', caption: 'The lake' },
  ]
  await expect.poll(read).toEqual(steps[3])
  for (const step of [steps[2], steps[1], steps[0]]) {
    await page.keyboard.press('Control+z')
    await expect.poll(read).toEqual(step)
  }
  for (const step of [steps[1], steps[2], steps[3]]) {
    await page.keyboard.press('Control+y')
    await expect.poll(read).toEqual(step)
  }
})

test('a deleted file comes back before the words typed just ahead of it @attachments @editor', async ({
  page,
}) => {
  const { last, texts } = await openEdited(page)
  await attachFile(page, last, 'notes.txt', 'text/plain', 'a note')
  await openPage(page, 'Quick Notes')
  await openPageByTitle(page, TITLE)
  await outlastUndoGroup(page)
  await page.getByRole('button', { name: /^\d attachments?$/ }).click()
  // Its name changes with the first press, which asks.
  const remove = page.getByRole('button', { name: /delet.* notes\.txt/i })
  await focusBlockById(page, last)
  await page.keyboard.press('Control+End')
  await page.keyboard.type(' end')
  await saveBlock(page, 'Escape')
  await page.getByRole('list', { name: 'Attachments' }).getByText('notes.txt').hover()
  await remove.click()
  await remove.click()
  const read = async () => {
    const files = await ipc<Record<string, unknown[]>>(page, 'list_attachments_batch', {
      blockIds: [last],
    })
    return { line: (await texts())[1], files: files[last]?.length ?? 0 }
  }
  await expect.poll(read).toEqual({ line: 'Tail end', files: 0 })

  await page.keyboard.press('Control+z')
  await expect.poll(read).toEqual({ line: 'Tail end', files: 1 })
  await page.keyboard.press('Control+z')
  await expect.poll(read).toEqual({ line: 'Tail', files: 1 })
  for (let i = 0; i < 2; i++) await page.keyboard.press('Control+y')
  await expect.poll(read).toEqual({ line: 'Tail end', files: 0 })
})

test('a deleted file comes back before the words whose save answers after it @attachments @editor', async ({
  page,
}) => {
  const { last, texts } = await openEdited(page)
  await attachFile(page, last, 'notes.txt', 'text/plain', 'a note')
  await openPage(page, 'Quick Notes')
  await openPageByTitle(page, TITLE)
  await outlastUndoGroup(page)
  await page.getByRole('button', { name: /^\d attachments?$/ }).click()
  await focusBlockById(page, last)
  await page.keyboard.press('Control+End')
  await holdAnswer(page, 'edit_block', 'Tail')
  await page.keyboard.type(' end')
  await saveBlock(page, 'Escape')
  await page.getByRole('list', { name: 'Attachments' }).getByText('notes.txt').hover()
  // Its name changes with the first press, which asks.
  const remove = page.getByRole('button', { name: /delet.* notes\.txt/i })
  await remove.click()
  await remove.click()
  await expect(toast(page, /^Deleted.*notes\.txt/)).toBeVisible()
  await answerHeld(page)
  await settleBackend(page)

  await page.keyboard.press('Control+z')
  await expect(page.getByRole('list', { name: 'Attachments' })).toContainText('notes.txt')
  await settleBackend(page)
  expect((await texts())[1]).toBe('Tail end')
  await page.keyboard.press('Control+z')
  await expect.poll(async () => (await texts())[1]).toBe('Tail')
})

test('a deleted block’s message names it in short, and goes once Ctrl+Z brought it back @editor', async ({
  page,
}) => {
  const long = 'Ask the harbour master about the berth we were promised'
  const { texts } = await openEdited(page, long)
  const row = page.getByTestId('sortable-block').filter({ hasText: long })
  await deleteBlockViaContextMenu(page, row)
  const message = toast(page, /^Deleted “Ask the harbour master about the berth .*…”/)
  await expect(undoIn(message)).toBeVisible()
  await page.keyboard.press('Control+z')
  await expect(row).toBeVisible()
  await expect(message).toHaveCount(0, SOON)
  await expect(toast(page, 'Undo failed')).toHaveCount(0)
  expect(await texts()).toEqual([TYPED, long])
})

test('a bookmark and a property set in the Pages list come before a page deleted there @pages', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await seedPage(page, 'Old pier', [[0, 'Rotten planks']])
  const { pageId, texts } = await openEdited(page)
  await navigateToView(page, 'Pages')
  const row = (title: string) => pageRow(page, title)
  const read = async () => {
    const props = await ipc<{ key: string }[]>(page, 'get_properties', { blockId: pageId })
    const { priority } = await ipc<BlockRow>(page, 'get_block', { blockId: pageId })
    const bookmarked = props.some((prop) => prop.key === 'bookmark')
    return { bookmarked, priority, trash: await trashed(page) }
  }
  const select = () => row(TITLE).getByRole('checkbox', { name: 'Select page' }).click()

  await row('Old pier').getByRole('checkbox', { name: 'Select page' }).click()
  await page.getByTestId('page-batch-trash-btn').click()
  await activeAlertDialog(page).getByRole('button', { name: 'Move to Trash' }).click()
  await row(TITLE).getByRole('button', { name: 'Bookmark page' }).click()
  await expect.poll(read).toMatchObject({ bookmarked: true })
  await select()
  await page.getByTestId('page-batch-set-property-btn').click()
  await page.getByTestId('page-batch-property-select').click()
  await page.getByRole('option', { name: 'Priority', exact: true }).click()
  await page.getByTestId('page-batch-property-value-select').click()
  await page.getByRole('option', { name: /high/i }).click()
  await page.getByTestId('page-batch-property-confirm').click()

  const steps = [
    { bookmarked: false, priority: null, trash: [] },
    { bookmarked: false, priority: null, trash: ['Old pier'] },
    { bookmarked: true, priority: null, trash: ['Old pier'] },
    { bookmarked: true, priority: '1', trash: ['Old pier'] },
  ]
  await expect.poll(read).toEqual(steps[3])
  await expect(undoIn(toast(page, 'Updated 1 page'))).toBeVisible()
  for (const step of [steps[2], steps[1], steps[0]]) {
    await page.keyboard.press('Control+z')
    await expect.poll(read).toEqual(step)
  }
  for (const step of [steps[1], steps[2], steps[3]]) {
    await page.keyboard.press('Control+y')
    await expect.poll(read).toEqual(step)
  }
  expect(await texts()).toEqual([TYPED, 'Tail'])
})

test('after a page moved to another space Ctrl+Z takes nothing older in its place @pages', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const { pageId } = await seedPage(page, TITLE, [[0, 'The quay']])
  await navigateToView(page, 'Pages')
  const bookmarked = async () => {
    const props = await ipc<{ key: string }[]>(page, 'get_properties', { blockId: pageId })
    return props.some((prop) => prop.key === 'bookmark')
  }
  await pageRow(page, TITLE).getByRole('button', { name: 'Bookmark page' }).click()
  await expect.poll(bookmarked).toBe(true)

  await pickInPageMenu(page, TITLE, 'Move to space…')
  await activeDialog(page).getByRole('button', { name: 'Work', exact: true }).click()
  await expect(pageRow(page, TITLE)).toHaveCount(0)
  await page.keyboard.press('Control+z')
  await outlastUndoGroup(page)
  expect(await bookmarked()).toBe(true)
})

test('a replace across pages comes back by Ctrl+Z, on both pages at once @search @pages', async ({
  page,
}) => {
  const other = await seedPage(page, 'Old pier', [[0, 'The quay, seen from the pier']])
  await settleBackend(page)
  const { texts } = await openEdited(page, 'The quay wall')
  await openSearchView(page)
  await submitSearch(page, 'quay')
  await page.getByRole('button', { name: 'Replace across pages' }).click()
  await page.getByRole('textbox', { name: 'Replace with' }).fill('wharf')
  await page.getByRole('button', { name: 'Replace in 3 blocks across 2 pages' }).click()
  await activeAlertDialog(page).getByRole('button', { name: 'Replace', exact: true }).click()
  const read = async () => [...(await texts()), ...(await backendTexts(page, other.pageId))]
  const words = [TYPED, 'The quay wall', 'The quay, seen from the pier']
  const replaced = words.map((text) => text.replace('quay', 'wharf'))
  await expect.poll(read).toEqual(replaced)
  const message = toast(page, 'Replaced in 3 blocks')
  await expect(message).toBeVisible()
  await page.locator('body').press('Control+z')
  await expect.poll(read).toEqual(words)
  await expect(message).toHaveCount(0, SOON)
  await page.locator('body').press('Control+y')
  await expect.poll(read).toEqual(replaced)
})
