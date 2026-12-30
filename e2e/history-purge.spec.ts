// @real-backend
import type { Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import { pageRow, pickInPageMenu } from './domain'
import {
  activeAlertDialog,
  chooseSelectOption,
  expect,
  ipc,
  navigateToView,
  openPage,
  settleBackend,
  switchToSpace,
  test,
  waitForBoot,
} from './helpers'

/**
 * A purge in History. `purge_block` deletes its subtree's rows, which is where History
 * read an op's space from, so History › Deleted for good listed nothing and the purged blocks' earlier ops
 * left the list. The purge op now records the space and the blocks purged with its root, and
 * History reads them there. It records the root's page too, which the page's own History
 * reads: its listing starts from the page's rows, and the purged block has none.
 */

const BADGES = '[data-history-item] [data-testid="history-type-badge"]'

const filterHistoryTo = (page: Page, opType: string) =>
  chooseSelectOption(page, 'Filter by operation type', opType)

test.describe('History: a purge is listed in its space (#7343) @pages', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('a page purged from Trash shows under History › Deleted for good in its space, and in no other', async ({
    page,
  }) => {
    const title = 'Purge history page'
    const child = 'purge history child'
    const pageId = await ipc<string>(page, 'create_page_in_space', {
      parentId: null,
      content: title,
      spaceId: SEED_IDS.SPACE_PERSONAL,
    })
    await ipc(page, 'create_block', {
      blockType: 'content',
      content: child,
      parentId: pageId,
      index: null,
      scope: { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL },
      blockId: null,
    })
    await settleBackend(page)

    await navigateToView(page, 'Pages')
    await pickInPageMenu(page, title, 'Delete')
    await activeAlertDialog(page)
      .getByRole('button', { name: 'Move to Trash', exact: true })
      .click()
    await expect(pageRow(page, title)).toHaveCount(0)
    await navigateToView(page, 'Trash')
    const trashed = page.getByTestId('trash-item').filter({ hasText: title })
    await trashed.getByTestId('trash-purge-btn').click()
    await activeAlertDialog(page)
      .getByRole('button', { name: 'Delete for good', exact: true })
      .click()
    await expect(trashed).toHaveCount(0)

    await navigateToView(page, 'History')
    // The purged blocks' earlier ops are still listed: each create names its block.
    const row = (text: string) => page.locator('[data-history-item]', { hasText: text })
    await expect(row(title).first()).toBeVisible()
    await expect(row(child)).toHaveCount(1)
    await filterHistoryTo(page, 'Deleted for good')
    await expect(page.locator(`${BADGES}[data-op-type="purge_block"]`)).toHaveCount(1)
    await expect(page.locator(`${BADGES}:not([data-op-type="purge_block"])`)).toHaveCount(0)

    // Another space's History lists neither the purge nor an op of a block purged with it.
    await switchToSpace(page, 'Work')
    await navigateToView(page, 'History')
    const empty = page.getByText('No changes in this space yet.')
    await expect(page.locator('[data-history-item]').first().or(empty)).toBeVisible()
    await expect(row(child)).toHaveCount(0)
    await filterHistoryTo(page, 'Deleted for good')
    await expect(page.getByText('No changes of this kind.')).toBeVisible()
    await expect(page.locator('[data-history-item]')).toHaveCount(0)

    // Back in its own space, a fresh read lists it again.
    await switchToSpace(page, 'Personal')
    await navigateToView(page, 'History')
    await filterHistoryTo(page, 'Deleted for good')
    await expect(page.locator(`${BADGES}[data-op-type="purge_block"]`)).toHaveCount(1)
  })

  test("a block purged from Trash stays in its page's own History (#7394)", async ({ page }) => {
    const title = 'Purge page history'
    const kept = 'kept block 7394'
    const purged = 'purged block 7394'
    const scope = { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL }
    const pageId = await ipc<string>(page, 'create_page_in_space', {
      parentId: null,
      content: title,
      spaceId: SEED_IDS.SPACE_PERSONAL,
    })
    const create = (content: string) =>
      ipc<{ id: string }>(page, 'create_block', {
        blockType: 'content',
        content,
        parentId: pageId,
        index: null,
        scope,
        blockId: null,
      })
    await create(kept)
    const doomed = await create(purged)
    await ipc(page, 'delete_block', { blockId: doomed.id })
    await settleBackend(page)

    await navigateToView(page, 'Trash')
    const trashed = page.getByTestId('trash-item').filter({ hasText: purged })
    await trashed.getByTestId('trash-purge-btn').click()
    await activeAlertDialog(page)
      .getByRole('button', { name: 'Delete for good', exact: true })
      .click()
    await expect(trashed).toHaveCount(0)

    await openPage(page, title)
    await page.getByRole('button', { name: 'Page actions' }).click()
    await page.getByRole('menuitem', { name: 'Page history' }).click()
    await expect(page.getByText(`Changes to ${title}`)).toBeVisible()

    const rows = page.locator('[data-history-item]')
    await expect(rows.filter({ hasText: kept })).toHaveCount(1)
    // The purged block's create is still listed, and so is its purge.
    await expect(rows.filter({ hasText: purged })).toHaveCount(1)
    await filterHistoryTo(page, 'Deleted for good')
    await expect(page.locator(`${BADGES}[data-op-type="purge_block"]`)).toHaveCount(1)
    await expect(page.locator(`${BADGES}:not([data-op-type="purge_block"])`)).toHaveCount(0)
  })
})
