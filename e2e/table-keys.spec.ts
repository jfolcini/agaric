/**
 * A table's keys in block mode's roving editor: Alt+Shift+ArrowUp moves the caret's row
 * up (`moveTableRowUp`), and Tab / Shift+Tab move between cells instead of indenting the
 * block. Each result is read from the stored block after leaving the page and coming back.
 */

import type { Locator, Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import { blurEditors, expect, focusBlockById, ipc, test, waitForBoot } from './helpers'

const SCOPE = { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL }

const TABLE = ['| h1 | h2 |', '| --- | --- |', '| a | 1 |', '| b | 2 |', '| c | 3 |'].join('\n')

/** A page holding a paragraph and then the table, so the table block could indent. */
async function seedPage(page: Page, title: string): Promise<{ pageId: string; id: string }> {
  const pageId = await ipc<string>(page, 'create_page_in_space', {
    parentId: null,
    content: title,
    spaceId: SCOPE.space_id,
  })
  const create = (content: string) =>
    ipc<{ id: string }>(page, 'create_block', {
      blockType: 'content',
      content,
      parentId: pageId,
      index: null,
      scope: SCOPE,
    })
  await create('Before the table')
  const { id } = await create(TABLE)
  return { pageId, id }
}

const cell = (table: Locator, text: string): Locator =>
  table.locator('td, th').filter({ hasText: new RegExp(`^${text}$`) })

/** Clicks the cell holding `text` and waits for the row handle to sit on its row. */
async function caretTo(table: Locator, text: string): Promise<void> {
  const target = cell(table, text)
  await target.click()
  await expect
    .poll(() =>
      target.evaluate((el) => {
        const box = el.getBoundingClientRect()
        const row = document.querySelector('[data-testid="table-row-handle"]')
        if (row === null) return false
        const r = row.getBoundingClientRect()
        return Math.abs(r.top + r.height / 2 - (box.top + box.height / 2)) < 4
      }),
    )
    .toBe(true)
}

async function stored(page: Page, id: string): Promise<{ content: string; parent: string }> {
  const row = await ipc<{ content: string | null; parent_id: string | null }>(page, 'get_block', {
    blockId: id,
  })
  return { content: row.content ?? '', parent: row.parent_id ?? '' }
}

async function openViaPalette(page: Page, title: string): Promise<void> {
  await blurEditors(page)
  await page.keyboard.press('Control+k')
  await page.locator('[cmdk-input]').first().fill(title)
  await page.locator('[cmdk-item]').filter({ hasText: title }).first().waitFor()
  await page.keyboard.press('Enter')
  await expect(page.locator('[aria-label="Page title"]')).toHaveText(title)
}

/** Leaves the page, which saves it, and comes back: the table the tree fetched again. */
async function leaveAndReturn(page: Page, title: string): Promise<Locator> {
  await openViaPalette(page, 'Getting Started')
  await openViaPalette(page, title)
  return page.locator('[data-testid="sortable-block"] table')
}

test.describe('table keys in block mode @editor @markdown', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('Alt+Shift+ArrowUp moves the caret’s row up, and one undo takes it back', async ({
    page,
  }) => {
    const title = 'Table keys row up'
    const { id } = await seedPage(page, title)
    await openViaPalette(page, title)
    await focusBlockById(page, id)
    const table = page.locator('[data-testid="block-editor"] table')

    await caretTo(table, 'c')
    await page.keyboard.press('Alt+Shift+ArrowUp')
    await page.keyboard.press('Alt+Shift+ArrowUp')
    await expect(table.locator('tr').nth(1)).toContainText('c')
    await page.keyboard.press('Control+z')
    await expect(table.locator('tr').nth(2)).toContainText('c')

    const moved = ['| h1 | h2 |', '| --- | --- |', '| a | 1 |', '| c | 3 |', '| b | 2 |'].join('\n')
    const reopened = await leaveAndReturn(page, title)
    await expect.poll(async () => (await stored(page, id)).content).toBe(moved)
    await expect(reopened.locator('tr').nth(2)).toContainText('c')
  })

  test('Tab and Shift+Tab move between cells and leave the block where it is', async ({ page }) => {
    const title = 'Table keys tab'
    const { pageId, id } = await seedPage(page, title)
    await openViaPalette(page, title)
    await focusBlockById(page, id)
    const table = page.locator('[data-testid="block-editor"] table')

    await caretTo(table, 'b')
    await page.keyboard.press('Tab')
    await page.keyboard.type('two')
    await expect(cell(table, 'two')).toHaveCount(1)
    await page.keyboard.press('Shift+Tab')
    await page.keyboard.type('bee')
    await expect(cell(table, 'bee')).toHaveCount(1)

    const edited = ['| h1 | h2 |', '| --- | --- |', '| a | 1 |', '| bee | two |', '| c | 3 |'].join(
      '\n',
    )
    const reopened = await leaveAndReturn(page, title)
    await expect.poll(() => stored(page, id)).toEqual({ content: edited, parent: pageId })
    await expect(cell(reopened, 'bee')).toHaveCount(1)
  })
})
