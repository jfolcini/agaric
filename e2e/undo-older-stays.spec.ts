// @real-backend
/**
 * A change Ctrl+Z cannot take back is still the newest one: pressed after it, Ctrl+Z takes nothing
 * older. A meeting and an attached file are steps of their page, newer than the words typed
 * before them (#8019).
 *
 * On `REAL_BACKEND_SPECS`: each step reads back what the backend holds.
 */

import type { Page } from '@playwright/test'

import type { AttachmentRow, BlockRow } from '../src/lib/bindings'
import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import { pageRow } from './domain'
import {
  activeAlertDialog,
  activeDialog,
  activePopover,
  activeSuggestionList,
  blurEditors,
  closePageProperties,
  emitMockEvent,
  expect,
  focusBlockById,
  ipc,
  navigateToView,
  openPageProperties,
  outlastUndoGroup,
  pasteFile,
  settleBackend,
  test,
  typeSlashCommand,
  waitForBoot,
} from './helpers'
import { backendTexts, openInPageMode, openPageByTitle, PAGE_EDITOR, seedPage } from './page-mode'

const SPACE = SEED_IDS.SPACE_PERSONAL
const TITLE = 'Harbour'
const NOTE = 'Call the dentist'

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

const trash = async (page: Page): Promise<(string | null)[]> => {
  const { items } = await ipc<{ items: BlockRow[] }>(page, 'list_trash', {
    cursor: null,
    limit: 100,
    scope: { kind: 'active', space_id: SPACE },
    includeEmpty: false,
  })
  return items.map((row) => row.content)
}

/** A quick capture over the view on screen: a step of undo no matter which view that is. */
async function capture(page: Page): Promise<void> {
  const dialog = page.getByTestId('quick-capture-dialog')
  await emitMockEvent(page, 'deeplink:capture', { kind: 'prefill', text: NOTE })
  await expect(dialog.getByRole('textbox')).toHaveValue(NOTE)
  await page.keyboard.press('Control+Enter')
  await expect(dialog).toHaveCount(0)
  await outlastUndoGroup(page)
}

/** Press Ctrl+Z where it takes nothing, and give what it could take the time to go. */
async function undoNothing(page: Page): Promise<void> {
  await page.locator('body').press('Control+z')
  await outlastUndoGroup(page)
  await settleBackend(page)
}

/** A page of two lines whose first was typed on: the step that must not go too soon. */
async function typed(page: Page, mode: 'block' | 'page') {
  const { pageId, ids } = await seedPage(page, TITLE, [
    [0, 'Hello'],
    [0, 'Tail'],
  ])
  const [first] = ids as [string]
  if (mode === 'page') {
    await openInPageMode(page, TITLE, 2)
    await page.locator(PAGE_EDITOR).getByText('Hello').click()
    await page.keyboard.press('End')
  } else {
    await openPageByTitle(page, TITLE)
    await focusBlockById(page, first)
    await page.keyboard.press('Control+End')
  }
  await page.keyboard.type(' there')
  const texts = () => backendTexts(page, pageId)
  await blurEditors(page)
  await expect.poll(texts).toEqual(['Hello there', 'Tail'])
  await outlastUndoGroup(page)
  return { pageId, first, texts }
}

test('an option added and one renamed on a page leave the words typed before them alone @editor @pages', async ({
  page,
}) => {
  await ipc(page, 'create_property_def', {
    spaceId: SPACE,
    key: 'stage',
    valueType: 'select',
    options: JSON.stringify(['alpha', 'beta']),
    multiple: null,
    description: null,
  })
  const { pageId, texts } = await typed(page, 'block')
  await ipc(page, 'set_property', {
    blockId: pageId,
    key: 'stage',
    value: { ...NO_VALUE, value_text: 'alpha' },
  })
  const options = async () =>
    (await ipc<{ options: string }>(page, 'get_property_def', { spaceId: SPACE, key: 'stage' }))
      .options

  for (const change of ['add', 'rename'] as const) {
    const properties = await openPageProperties(page)
    await properties.getByRole('button', { name: 'Edit options for stage', exact: true }).click()
    const editor = activePopover(page)
    if (change === 'add') {
      await editor.getByRole('textbox', { name: 'New option value', exact: true }).fill('gamma')
      await editor.getByRole('button', { name: 'Add option', exact: true }).click()
      await editor.getByRole('button', { name: 'Save options', exact: true }).click()
      await expect.poll(options).toContain('gamma')
    } else {
      await editor
        .getByRole('button', { name: /^Rename/ })
        .first()
        .click()
      await editor.getByRole('textbox').first().fill('omega')
      await page.keyboard.press('Enter')
      await expect.poll(options).toContain('omega')
      await page.keyboard.press('Escape')
    }
    await expect(editor).toHaveCount(0)
    await closePageProperties(page)
    await page.keyboard.press('Control+z')
    await expect(
      page
        .locator('[data-sonner-toast]', { hasText: 'Nothing to undo or redo in this view.' })
        .first(),
    ).toBeVisible()
    await settleBackend(page)
    expect(await texts()).toEqual(['Hello there', 'Tail'])
  }
})

/** The next Ctrl+Z after a change of its own finds nothing to undo, and the capture before it stays. */
async function captureStays(page: Page): Promise<void> {
  await outlastUndoGroup(page)
  await undoNothing(page)
  expect(await trash(page)).not.toContain(NOTE)
}

test('a tag deleted leaves a quick capture before it alone @pages', async ({ page }) => {
  await navigateToView(page, 'Tags')
  await expect(page.getByTestId('tag-item-idea')).toBeVisible()
  await capture(page)
  await page.getByRole('button', { name: 'Actions for idea', exact: true }).click()
  await page.getByRole('menuitem', { name: /Delete|Trash/ }).click()
  await activeAlertDialog(page)
    .getByRole('button', { name: /Delete|Trash/ })
    .click()
  await expect(page.getByTestId('tag-item-idea')).toHaveCount(0)
  await captureStays(page)
})

test('a template unmarked leaves a quick capture before it alone @pages', async ({ page }) => {
  await navigateToView(page, 'Templates')
  const template = page.getByRole('main').getByText('Meeting Notes Template')
  await expect(template).toBeVisible()
  await capture(page)
  await page
    .getByRole('button', { name: 'Stop using Meeting Notes Template as a template' })
    .click()
  await activeAlertDialog(page).getByRole('button').last().click()
  await expect(template).toHaveCount(0)
  await captureStays(page)
})

test('a page restored leaves a quick capture before it alone @pages', async ({ page }) => {
  const { pageId } = await seedPage(page, 'Old pier', [[0, 'Rotten']])
  await ipc(page, 'delete_block', { blockId: pageId })
  await settleBackend(page)
  await navigateToView(page, 'Trash')
  await expect(page.getByText('Old pier').first()).toBeVisible()
  await capture(page)
  await page
    .getByRole('main')
    .getByRole('button', { name: /Restore/ })
    .last()
    .click()
  await expect.poll(() => trash(page)).not.toContain('Old pier')
  await captureStays(page)
})

test('a view saved on the Pages list leaves a page deleted before it in the Trash @pages', async ({
  page,
}) => {
  await seedPage(page, 'Old pier', [[0, 'Rotten']])
  await navigateToView(page, 'Pages')
  await pageRow(page, 'Old pier').getByRole('checkbox', { name: 'Select page' }).click()
  await page.getByTestId('page-batch-trash-btn').click()
  await activeAlertDialog(page).getByRole('button', { name: 'Move to Trash' }).click()
  await expect.poll(() => trash(page)).toEqual(['Old pier'])
  await outlastUndoGroup(page)

  await page.getByRole('button', { name: /views/i }).first().click()
  await activePopover(page).getByRole('button', { name: 'Save current view…' }).click()
  const dialog = page.getByTestId('save-view-dialog')
  await dialog.getByRole('textbox').fill('My view')
  await dialog.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  await undoNothing(page)
  expect(await trash(page)).toEqual(['Old pier'])
})

test('a meeting comes back before the words typed ahead of its link @editor @attachments', async ({
  page,
}) => {
  const { first, texts } = await typed(page, 'block')
  await focusBlockById(page, first)
  await typeSlashCommand(page, 'meeting')
  await activeSuggestionList(page)
    .locator('[data-testid="suggestion-item"]', { hasText: 'MEETING' })
    .click()
  const dialog = activeDialog(page)
  await dialog
    .getByRole('button', { name: /Create|Save/ })
    .last()
    .click()
  await expect(dialog).toHaveCount(0)
  await blurEditors(page)
  await expect.poll(texts).toEqual([expect.stringMatching(/^Hello there \[\[/), 'Tail'])

  await page.keyboard.press('Control+z')
  // The space is the one the command was typed after.
  await expect.poll(texts).toEqual(['Hello there ', 'Tail'])
  // With its `#meeting` tag.
  await expect.poll(() => trash(page)).toContainEqual(expect.stringMatching(/^Meeting/))
  await page.keyboard.press('Control+z')
  await expect.poll(texts).toEqual(['Hello', 'Tail'])
  for (let i = 0; i < 2; i++) await page.keyboard.press('Control+y')
  await expect.poll(texts).toEqual([expect.stringMatching(/^Hello there \[\[/), 'Tail'])
  await expect.poll(() => trash(page)).toEqual([])
})

const attached = async (page: Page, blockId: string): Promise<string[]> => {
  const files = await ipc<Record<string, AttachmentRow[]>>(page, 'list_attachments_batch', {
    blockIds: [blockId],
  })
  return files[blockId]?.map((file) => file.filename) ?? []
}

for (const mode of ['block', 'page'] as const) {
  test(`an attached file goes before the words typed ahead of it, in ${mode} mode @editor @attachments`, async ({
    page,
  }) => {
    const { first, texts } = await typed(page, mode)
    const files = () => attached(page, first)
    if (mode === 'block') await focusBlockById(page, first)
    else await page.locator(PAGE_EDITOR).getByText('Hello there').click()
    await page.keyboard.press('End')
    await typeSlashCommand(page, 'attach')
    const chooser = page.waitForEvent('filechooser')
    await activeSuggestionList(page).locator('[data-testid="suggestion-item"]').first().click()
    await (
      await chooser
    ).setFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('a note') })
    await expect.poll(files).toEqual(['notes.txt'])
    await blurEditors(page)
    // The space is the one the command was typed after.
    await expect.poll(texts).toEqual(['Hello there ', 'Tail'])

    await page.keyboard.press('Control+z')
    await expect.poll(files).toEqual([])
    expect((await texts()).map((text) => text.trimEnd())).toEqual(['Hello there', 'Tail'])
    await page.keyboard.press('Control+z')
    await expect.poll(texts).toEqual(['Hello', 'Tail'])
    for (let i = 0; i < 2; i++) await page.keyboard.press('Control+y')
    await expect.poll(texts).toEqual(['Hello there ', 'Tail'])
    await expect.poll(files).toEqual(['notes.txt'])
  })

  test(`a file pasted right behind typed words goes before them, in ${mode} mode @editor @attachments`, async ({
    page,
  }) => {
    const { first, texts } = await typed(page, mode)
    if (mode === 'block') await focusBlockById(page, first)
    else await page.locator(PAGE_EDITOR).getByText('Hello there').click()
    await page.keyboard.press('End')
    await page.keyboard.type(', see the report')
    const editor =
      mode === 'page'
        ? page.locator(PAGE_EDITOR)
        : page.getByTestId('block-editor').locator('[contenteditable]')
    await pasteFile(editor, { name: 'report.txt', type: 'text/plain', base64: 'YSByZXBvcnQ=' })
    await expect.poll(() => attached(page, first)).toEqual(['report.txt'])
    await blurEditors(page)
    await expect.poll(texts).toEqual(['Hello there, see the report', 'Tail'])
    await outlastUndoGroup(page)

    await page.keyboard.press('Control+z')
    await expect.poll(() => attached(page, first)).toEqual([])
    expect(await texts()).toEqual(['Hello there, see the report', 'Tail'])
    await page.keyboard.press('Control+y')
    await expect.poll(() => attached(page, first)).toEqual(['report.txt'])
    expect(await texts()).toEqual(['Hello there, see the report', 'Tail'])
  })
}
