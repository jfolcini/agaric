// @real-backend
import type { Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  expect,
  focusBlockById,
  ipc,
  openPage,
  reopenPage,
  replaceEditorText,
  saveBlock,
  settleBackend,
  test,
  waitForBoot,
} from './helpers'

/**
 * The per-block History sheet (Ctrl+Shift+Y) lists only the focused block's
 * ops (`get_block_history`). The mock keeps a real op log and filters it by
 * block id, so a sheet showing another block's edits, or none, shows here.
 * `keyboard-tabs-drawers.spec.ts` asserts only that the sheet opens.
 */

const GS_1 = SEED_IDS.BLOCK_GS_1
const GS_3 = SEED_IDS.BLOCK_GS_3

async function editBlock(page: Page, id: string, text: string) {
  await focusBlockById(page, id)
  await replaceEditorText(page, text)
  await saveBlock(page, 'Escape')
  await expect(page.locator(`[data-block-id="${id}"] [data-testid="block-static"]`)).toHaveText(
    text,
  )
}

test.beforeEach(async ({ page }) => {
  await waitForBoot(page)
})

test("Ctrl+Shift+Y lists the focused block's edits and none of another block's @editor @pages", async ({
  page,
}) => {
  await openPage(page, 'Getting Started')
  await editBlock(page, GS_1, 'Alpha first edit')
  await editBlock(page, GS_1, 'Alpha second edit')
  await editBlock(page, GS_3, 'Bravo only edit')

  await focusBlockById(page, GS_1)
  await page.keyboard.press('Control+Shift+Y')

  const sheet = page.getByRole('dialog', { name: 'Block history' })
  // Edits only: on the real backend the seed was written by `create_block`, so
  // the block's history also ends with that create; the mock seeds no op.
  const rows = sheet.locator('[data-testid^="block-history-item-"]').filter({ hasText: /^Edit/ })
  await expect(rows).toHaveCount(2)
  await expect(rows.nth(0)).toContainText('Alpha second edit')
  await expect(rows.nth(1)).toContainText('Alpha first edit')
  await expect(sheet).not.toContainText('Bravo')
})

// #6495 review note — in this sheet the row's meta line and its device label
// share one grid row, so at phone width the longest per-block op type pushed
// the label past the row's edge, cut mid-character. It must end inside the row.
test.describe('the device label at phone width @editor', () => {
  test('stays inside its row beside the longest op type @editor', async ({ page }) => {
    await page.evaluate(() => {
      const internals = (
        window as unknown as {
          __TAURI_INTERNALS__: { invoke: (c: string, a?: unknown) => Promise<unknown> }
        }
      ).__TAURI_INTERNALS__
      const invoke = internals.invoke.bind(internals)
      internals.invoke = (c, a) =>
        c === 'get_block_history'
          ? Promise.resolve({
              items: [
                {
                  device_id: 'a1b2c3d4e5f60718',
                  seq: 1,
                  op_type: 'remove_page_alias',
                  payload: '{}',
                  created_at: Date.now(),
                  is_replicated: false,
                },
              ],
              next_cursor: null,
              has_more: false,
            })
          : invoke(c, a)
    })
    await openPage(page, 'Getting Started')
    await focusBlockById(page, GS_1)
    await page.setViewportSize({ width: 320, height: 640 })
    await page.keyboard.press('Control+Shift+Y')

    const row = page
      .getByRole('dialog', { name: 'Block history' })
      .locator('[data-testid^="block-history-item-"]')
    await expect(row).toHaveCount(1)
    const overflow = await row.evaluate((el) => el.scrollWidth - el.clientWidth)
    expect(overflow).toBe(0)
  })
})

test('restoring an older version, then Undo on its toast, keeps the newer text @editor @pages', async ({
  page,
}) => {
  await openPage(page, 'Getting Started')
  await editBlock(page, GS_1, 'Alpha first edit')
  await editBlock(page, GS_1, 'Alpha second edit')

  await focusBlockById(page, GS_1)
  await page.keyboard.press('Control+Shift+Y')
  const sheet = page.getByRole('dialog', { name: 'Block history' })
  const first = sheet
    .locator('[data-testid^="block-history-item-"]')
    .filter({ hasText: /^Edit/ })
    .filter({ hasText: 'Alpha first edit' })
  await first.getByRole('button', { expanded: false }).click()
  await first.getByRole('button', { name: /^Restore this version/ }).click()
  const restored = page.locator('[data-sonner-toast]').filter({ hasText: 'Reverted successfully' })
  const block = page.locator(`[data-block-id="${GS_1}"] [data-testid="block-static"]`)
  await expect(block).toHaveText('Alpha first edit')

  // The sheet is modal, and the toast over it still takes clicks.
  await restored.getByRole('button', { name: 'Undo', exact: true }).click()
  await expect(
    page.locator('[data-sonner-toast]').filter({ hasText: 'Restore undone' }),
  ).toBeVisible()
  await expect(block).toHaveText('Alpha second edit')
  await expect(sheet).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(sheet).toHaveCount(0)

  await reopenPage(page, 'Getting Started')
  await expect(block).toHaveText('Alpha second edit')
})

// The two diff modes and the restore read the real op log: the mock refuses History's diffs.
test('an older version compared both ways and restored is the text on reopening @editor @pages', async ({
  page,
}) => {
  const spaceId = SEED_IDS.SPACE_PERSONAL
  const pageId = await ipc<string>(page, 'create_page_in_space', {
    parentId: null,
    content: 'Sheet Restore',
    spaceId,
  })
  const { id } = await ipc<{ id: string }>(page, 'create_block', {
    blockType: 'content',
    content: 'alpha',
    parentId: pageId,
    index: null,
    scope: { kind: 'active', space_id: spaceId },
    blockId: null,
  })
  await ipc(page, 'edit_block', { blockId: id, toText: 'bravo' })
  await ipc(page, 'edit_block', { blockId: id, toText: 'charlie' })
  await settleBackend(page)

  await openPage(page, 'Sheet Restore')
  await focusBlockById(page, id)
  await page.keyboard.press('Control+Shift+Y')
  const sheet = page.getByRole('dialog', { name: 'Block history' })
  const bravo = sheet.locator('[data-block-history-item]').filter({ hasText: 'bravo' })
  await bravo.locator('[role="button"][aria-expanded="false"]').click()

  const panel = bravo.locator('[data-history-panel-content]')
  const diff = panel.locator('.diff-container')
  const expectDiff = async (inserted: string, deleted: string) => {
    await expect(diff.locator('ins')).toHaveText(inserted)
    await expect(diff.locator('del')).toHaveText(deleted)
  }
  // Compared to current is the default: restoring would put bravo back over charlie.
  await expectDiff('bravo', 'charlie')
  await panel.getByRole('radio', { name: 'Just this change' }).click()
  await expectDiff('bravo', 'alpha')
  await panel.getByRole('radio', { name: 'Compared to current' }).click()
  await expectDiff('bravo', 'charlie')

  await panel.getByRole('button', { name: /^Restore this version/ }).click()
  await expect(page.getByText('Reverted successfully')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(sheet).toBeHidden()

  await reopenPage(page, 'Sheet Restore')
  await expect(page.locator(`[data-block-id="${id}"] [data-testid="block-static"]`)).toHaveText(
    'bravo',
  )
})
