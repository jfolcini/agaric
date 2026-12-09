import type { Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import { pageRow } from './domain'
import {
  activeAlertDialog,
  expect,
  ipc,
  navigateToView,
  settleBackend,
  switchToSpace,
  test,
  waitForBoot,
} from './helpers'

/**
 * A purge in History (#7343). `purge_block` deletes the block's row, which is where History read
 * an op's space from, so History › Purge listed nothing and the purged block's earlier ops left
 * the list. The purge op now records the space, and History reads it there.
 */

const BADGES = '[data-history-item] [data-testid="history-type-badge"]'

async function filterHistoryTo(page: Page, opType: string): Promise<void> {
  await page.getByRole('combobox', { name: 'Filter by operation type' }).click()
  await page.getByRole('option', { name: opType, exact: true }).click()
}

test.describe('History: a purge is listed in its space (#7343) @pages', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('a page purged from Trash shows under History › Purge in its space, and in no other', async ({
    page,
  }) => {
    const title = 'Purge history page'
    await ipc<string>(page, 'create_page_in_space', {
      parentId: null,
      content: title,
      spaceId: SEED_IDS.SPACE_PERSONAL,
    })
    await settleBackend(page)

    await navigateToView(page, 'Pages')
    await pageRow(page, title).getByRole('button', { name: 'Delete page' }).click()
    await activeAlertDialog(page).getByRole('button', { name: 'Delete', exact: true }).click()
    await expect(pageRow(page, title)).toHaveCount(0)
    await navigateToView(page, 'Trash')
    const trashed = page.getByTestId('trash-item').filter({ hasText: title })
    await trashed.getByTestId('trash-purge-btn').click()
    await activeAlertDialog(page).getByRole('button', { name: 'Yes, delete', exact: true }).click()
    await expect(trashed).toHaveCount(0)

    await navigateToView(page, 'History')
    // The purged page's earlier ops are still listed: its create names it.
    await expect(page.locator('[data-history-item]', { hasText: title }).first()).toBeVisible()
    await filterHistoryTo(page, 'Purge')
    await expect(page.locator(`${BADGES}[data-op-type="purge_block"]`)).toHaveCount(1)
    await expect(page.locator(`${BADGES}:not([data-op-type="purge_block"])`)).toHaveCount(0)

    // Another space's History does not list it.
    await switchToSpace(page, 'Work')
    await navigateToView(page, 'History')
    await filterHistoryTo(page, 'Purge')
    await expect(page.getByText('No changes in this space yet.')).toBeVisible()
    await expect(page.locator('[data-history-item]')).toHaveCount(0)

    // Back in its own space, a fresh read lists it again.
    await switchToSpace(page, 'Personal')
    await navigateToView(page, 'History')
    await filterHistoryTo(page, 'Purge')
    await expect(page.locator(`${BADGES}[data-op-type="purge_block"]`)).toHaveCount(1)
  })
})
