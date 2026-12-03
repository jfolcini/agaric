import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  deleteBlockViaContextMenu,
  expect,
  ipc,
  navigateToView,
  openPage,
  test,
  waitForBoot,
} from './helpers'

/**
 * The sidebar's Trash badge and the open Trash list refetch on the change
 * feed's `blocks:changed` for a delete, not on a timer or a change of view.
 */

test.beforeEach(async ({ page }) => {
  await waitForBoot(page)
})

test('the Trash badge counts a delete without leaving the page @pages', async ({ page }) => {
  await openPage(page, 'Getting Started')
  const trash = page.locator('[data-slot="sidebar"]').getByRole('button', { name: /^Trash/ })
  await expect(trash).toHaveAccessibleName('Trash')

  const block = page.locator(`[data-block-id="${SEED_IDS.BLOCK_GS_1}"]`)
  await deleteBlockViaContextMenu(page, block.first())
  await expect(block).toHaveCount(0)

  await expect(trash).toHaveAccessibleName('Trash, 1 item')
})

test('the open Trash list shows a block deleted elsewhere @pages', async ({ page }) => {
  await navigateToView(page, 'Trash')
  await expect(page.getByText('Nothing in trash. Deleted items will appear here.')).toBeVisible()

  await ipc(page, 'delete_block', { blockId: SEED_IDS.BLOCK_QN_1 })

  const rows = page.getByTestId('trash-item')
  await expect(rows).toHaveCount(1)
  await expect(rows).toContainText('These notes complement')
})
