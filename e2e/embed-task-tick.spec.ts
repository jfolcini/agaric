// @real-backend
import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import { stateMenu } from './domain'
import { settleBackend, expect, ipc, navigateToView, openPage, test, waitForBoot } from './helpers'

/**
 * An embedded task is ticked where it is embedded: its row draws the
 * checkbox and the read-only chips the block has, and the tick lands on the
 * page that owns the block.
 *
 * In `e2e/` because the mock models every read and write involved
 * (`load_page_subtree`, `get_batch_properties`, `set_todo_state`). Seed
 * (src/lib/tauri-mock/seed.ts, `SEED_IDS`): Getting Started holds GS_3;
 * Quick Notes holds QN_2, the host row.
 */

const BLOCK_GS_3 = SEED_IDS.BLOCK_GS_3
const BLOCK_QN_2 = SEED_IDS.BLOCK_QN_2

test.describe('embedded task rows @editor', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('the checkbox of an embedded task sets the state on its own page', async ({ page }) => {
    await ipc(page, 'set_todo_state', { blockId: BLOCK_GS_3, state: 'DOING' })
    await ipc(page, 'set_priority', { blockId: BLOCK_GS_3, level: '1' })
    await ipc(page, 'edit_block', { blockId: BLOCK_QN_2, toText: `{{embed ((${BLOCK_GS_3}))}}` })

    await openPage(page, 'Quick Notes')
    const row = page.getByTestId('embed-container').locator(`[data-embed-block-id="${BLOCK_GS_3}"]`)
    await expect(row.getByTestId('task-checkbox-doing')).toBeVisible()
    await expect(row.getByTestId('priority-badge')).toHaveText('P1')

    await row.getByTestId('task-marker').click()
    await expect(row.getByTestId('task-checkbox-done')).toBeVisible()
    await row.getByTestId('task-marker').click()
    await expect(row.getByTestId('task-checkbox-todo')).toBeVisible()
    await row.getByTestId('task-marker').click({ button: 'right' })
    await stateMenu(page).getByRole('button', { name: 'CANCELLED' }).click()
    await expect(row.getByTestId('task-checkbox-cancelled')).toBeVisible()
    await settleBackend(page)

    await navigateToView(page, 'Pages')
    await page.locator('[data-page-item]').getByText('Getting Started', { exact: true }).click()
    await expect(page.locator('[aria-label="Page title"]')).toHaveText('Getting Started')
    const source = page.locator('[data-testid="sortable-block"]').filter({
      has: page.locator(`[data-block-id="${BLOCK_GS_3}"]`),
    })
    await expect(source.getByTestId('task-checkbox-cancelled')).toBeVisible()
  })

  test('a tag of an embedded block opens from its chip', async ({ page }) => {
    await ipc(page, 'add_tag', { blockId: BLOCK_GS_3, tagId: SEED_IDS.TAG_WORK })
    await ipc(page, 'edit_block', { blockId: BLOCK_QN_2, toText: `{{embed ((${BLOCK_GS_3}))}}` })

    await openPage(page, 'Quick Notes')
    await page.getByTestId('embed-container').getByRole('button', { name: 'work' }).click()
    await expect(page.locator('[aria-label="Page title"]')).toHaveText('work')
  })
})
