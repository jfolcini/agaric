import { readFile } from 'node:fs/promises'

import type { Locator, Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  activeDialog,
  expect,
  focusBlockById,
  openPage,
  outlastUndoGroup,
  readClipboard,
  reopenPage,
  replaceEditorText,
  saveBlock,
  test,
  waitForBoot,
} from './helpers'

/**
 * #5737: the page header's Page actions menu (`PageHeaderMenu`). Undo and Redo
 * there drive the page-level undo store, which Ctrl+Z specs reach only through
 * the keyboard; Insert emoji opens the picker that writes into the page title
 * (`handleTitleEmojiSelect` in `PageHeader`). Both run against the mock and are
 * read back after reopening the page. Copy app link (#6555) is read back from the
 * mock's clipboard, and Save as Markdown file (#6546) from the downloaded file.
 */

// SEED_IDS.BLOCK_GS_1 / BLOCK_GS_3 and their seed text (src/lib/tauri-mock/seed.ts).
const GS_1 = SEED_IDS.BLOCK_GS_1
const GS_3 = SEED_IDS.BLOCK_GS_3
const GS_1_TEXT = 'Welcome to Agaric! This is your personal knowledge base.'
const GS_3_TEXT = 'Create new blocks by pressing Enter at the end of any block.'
// SEED_IDS.PAGE_QUICK_NOTES.
const QUICK_NOTES = SEED_IDS.PAGE_QUICK_NOTES

function staticBlock(page: Page, blockId: string): Locator {
  return page.locator(`[data-testid="block-static"][data-block-id="${blockId}"]`)
}

async function pageAction(page: Page, name: string | RegExp, submenu?: string): Promise<void> {
  await page.getByRole('button', { name: 'Page actions', exact: true }).click()
  if (submenu !== undefined)
    await page.getByRole('menuitem', { name: submenu, exact: true }).click()
  await page.getByRole('menuitem', { name, exact: true }).click()
}

async function editBlock(page: Page, blockId: string, text: string): Promise<void> {
  await focusBlockById(page, blockId)
  await replaceEditorText(page, text)
  await saveBlock(page, 'Escape')
  await expect(staticBlock(page, blockId)).toHaveText(text)
}

test.describe('Page actions menu @pages @editor', () => {
  test('Undo twice then Redo walks two block edits back and forward', async ({ page }) => {
    // Edits less than `UNDO_GROUP_WINDOW_MS` apart join one undo entry, by the
    // backend's clock: waiting the window out keeps the two edits two entries.
    await waitForBoot(page)
    await openPage(page, 'Getting Started')

    await editBlock(page, GS_1, 'First edit')
    await outlastUndoGroup()
    await editBlock(page, GS_3, 'Second edit')

    await pageAction(page, /^Undo last page action/)
    await expect(staticBlock(page, GS_3)).toHaveText(GS_3_TEXT)
    await expect(staticBlock(page, GS_1)).toHaveText('First edit')

    await pageAction(page, /^Undo last page action/)
    await expect(staticBlock(page, GS_1)).toHaveText(GS_1_TEXT)
    await expect(staticBlock(page, GS_3)).toHaveText(GS_3_TEXT)

    await pageAction(page, /^Redo last page action/)
    await expect(staticBlock(page, GS_1)).toHaveText('First edit')
    await expect(staticBlock(page, GS_3)).toHaveText(GS_3_TEXT)

    await reopenPage(page, 'Getting Started')
    await expect(staticBlock(page, GS_1)).toHaveText('First edit')
    await expect(staticBlock(page, GS_3)).toHaveText(GS_3_TEXT)
  })

  test('Insert emoji appends the picked glyph to the page title', async ({ page }) => {
    await waitForBoot(page)
    await openPage(page, 'Quick Notes')
    const title = page.getByLabel('Page title', { exact: true })

    await pageAction(page, 'Insert emoji')
    const picker = activeDialog(page)
    await picker.getByRole('searchbox', { name: 'Search emoji', exact: true }).fill('rocket')
    await picker.getByRole('gridcell', { name: 'rocket', exact: true }).click()
    await expect(picker).toHaveCount(0)
    await expect(title).toHaveText('Quick Notes🚀')

    await reopenPage(page, 'Quick Notes🚀')
    await expect(title).toHaveText('Quick Notes🚀')
  })

  test('Copy app link puts the page’s agaric:// link on the clipboard', async ({ page }) => {
    await waitForBoot(page)
    await openPage(page, 'Quick Notes')

    await pageAction(page, 'Copy app link', 'Export')

    await expect(page.getByText('App link copied to clipboard', { exact: true })).toBeVisible()
    expect(await readClipboard(page)).toBe(`agaric://page/${QUICK_NOTES}`)
  })

  test('Save as Markdown file downloads what Copy as Markdown copies, named after the page', async ({
    page,
  }) => {
    await waitForBoot(page)
    await openPage(page, 'Quick Notes')
    await pageAction(page, /^Copy as Markdown/, 'Export')
    await expect(page.getByText('Markdown copied to clipboard', { exact: true })).toBeVisible()
    const copied = await readClipboard(page)

    const [download] = await Promise.all([
      page.waitForEvent('download'),
      pageAction(page, 'Save as Markdown file', 'Export'),
    ])

    expect(download.suggestedFilename()).toBe('Quick Notes.md')
    const saved = await readFile(await download.path(), 'utf8')
    expect(saved).toContain('# Quick Notes')
    expect(saved).toBe(copied)
    await expect(page.getByText('Saved Quick Notes.md to Downloads', { exact: true })).toBeVisible()
  })
})
