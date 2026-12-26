import type { Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import { blockRow } from './domain'
import { expect, focusBlockById, ipc, openPage, saveBlock, test, waitForBoot } from './helpers'

/**
 * The editor's remaining chords: Ctrl+Shift+D's date picker, and Enter / F2 on the
 * block cursor; and a truncated embed's *show all in source*. Each is read back from the stored
 * block, or from the page it opens.
 */

const SCOPE = { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL }
const GS_1 = SEED_IDS.BLOCK_GS_1

async function stored(page: Page, blockId: string): Promise<string> {
  return (await ipc<{ content: string | null }>(page, 'get_block', { blockId })).content ?? ''
}

test.describe('editor chords @editor', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await openPage(page, 'Getting Started')
  })

  test('Ctrl+Shift+D opens the date picker, whose date is linked at the caret', async ({
    page,
  }) => {
    await focusBlockById(page, GS_1)
    await page.keyboard.press('End')
    await page.keyboard.press('Control+Shift+D')
    const picker = page.getByTestId('date-picker-popup')
    await expect(picker).toBeVisible()
    await picker.getByRole('textbox').fill('2026-03-14')
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('block-editor').getByTestId('block-link-chip').last()).toHaveText(
      '2026-03-14',
    )
    await saveBlock(page, 'Escape')

    // The date goes in as a link to that day's page.
    await expect
      .poll(async () => {
        const id = /\[\[([0-9A-Z]{26})\]\]$/.exec(await stored(page, GS_1))?.[1]
        return id === undefined ? null : await stored(page, id)
      })
      .toBe('2026-03-14')
  })

  for (const key of ['F2', 'Enter']) {
    test(`${key} on the block cursor edits that block, the caret at its end`, async ({ page }) => {
      const before = await stored(page, GS_1)
      // With nothing edited, Ctrl+ArrowDown puts the cursor on the first block, whose row takes
      // the focus.
      await page.keyboard.press('Control+ArrowDown')
      await expect(page.locator(`li[data-block-id="${GS_1}"]`)).toBeFocused()
      await page.keyboard.press(key)
      await expect(
        blockRow(page, GS_1).locator('[data-testid="block-editor"] [contenteditable="true"]'),
      ).toBeFocused()
      await page.keyboard.type(' typed')
      await saveBlock(page, 'Escape')
      await expect.poll(() => stored(page, GS_1)).toBe(`${before} typed`)
    })
  }
})

test.describe('a truncated embed @editor @pages', () => {
  test('its show all in source opens the source page with every block', async ({ page }) => {
    await waitForBoot(page)
    const pageId = await ipc<string>(page, 'create_page_in_space', {
      parentId: null,
      content: 'Long source',
      spaceId: SCOPE.space_id,
    })
    const count = 35
    for (let i = 1; i <= count; i++) {
      await ipc(page, 'create_block', {
        blockType: 'content',
        content: `line ${i}`,
        parentId: pageId,
        index: null,
        scope: SCOPE,
      })
    }
    await ipc(page, 'edit_block', {
      blockId: SEED_IDS.BLOCK_QN_1,
      toText: `{{embed ((${pageId}))}}`,
    })
    await openPage(page, 'Quick Notes')

    await blockRow(page, SEED_IDS.BLOCK_QN_1)
      .getByRole('button', { name: /more blocks — show all in source$/ })
      .click()
    await expect(page.locator('[aria-label="Page title"]')).toHaveText('Long source')
    await expect(page.getByText('line 1', { exact: true })).toBeVisible()
  })
})
