// @real-backend
import type { Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  activeAlertDialog,
  clearConsoleErrors,
  createPageFromPagesView,
  deleteBlockViaContextMenu,
  expect,
  focusBlockById,
  getConsoleErrors,
  ipc,
  navigateToView,
  openPage,
  seedSearchBlocks,
  test,
  waitForBoot,
  waitForStableBlockRows,
} from './helpers'

// HistoryView tests mutate and assert against the shared
// mock op-log within a describe — same risk profile as undo-redo-blocks,
// run serially to avoid op-log interleaving under fullyParallel.
test.describe.configure({ mode: 'serial' })

/**
 * E2E tests for HistoryView batch revert.
 *
 * Tests the full flow: perform mutations -> navigate to History ->
 * select entries -> confirm revert -> verify state changed.
 */

async function storedText(page: Page, blockId: string): Promise<string> {
  return (await ipc<{ content: string }>(page, 'get_block', { blockId })).content
}

/** The block's content, or `deleted` once it is soft-deleted or gone. */
async function blockState(page: Page, blockId: string): Promise<string> {
  try {
    const row = await ipc<{ content: string; deleted_at: unknown }>(page, 'get_block', { blockId })
    return row.deleted_at == null ? row.content : 'deleted'
  } catch {
    return 'deleted'
  }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test.describe('HistoryView batch revert @pages', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('history view shows operation entries after mutations', async ({ page }) => {
    // Perform some mutations first
    await openPage(page, 'Getting Started')
    await page.getByRole('button', { name: 'Add block' }).click()
    await expect(page.locator('[data-testid="sortable-block"]').last()).toBeVisible()

    // Navigate to History view
    await navigateToView(page, 'History')

    // Verify history entries appear (op log should have create_block op at minimum)
    const historyItems = page.locator('[data-history-item]')
    await expect(historyItems.first()).toBeVisible({ timeout: 5000 })
    const count = await historyItems.count()
    expect(count).toBeGreaterThan(0)
  })

  test('selecting and reverting operations shows confirmation dialog', async ({ page }) => {
    // Create a block to generate an op
    await openPage(page, 'Getting Started')
    await page.getByRole('button', { name: 'Add block' }).click()
    await expect(page.locator('[data-testid="sortable-block"]').last()).toBeVisible()

    // Navigate to History
    await navigateToView(page, 'History')
    await expect(page.locator('[data-history-item]').first()).toBeVisible({ timeout: 5000 })

    // Click the first history item checkbox to select it
    const firstItem = page.locator('[data-history-item]').first()
    const checkbox = firstItem.getByRole('checkbox')
    await checkbox.click()

    // Selection toolbar should appear with "Revert selected"
    await expect(page.getByText('1 selected')).toBeVisible()
    await expect(page.getByRole('button', { name: /Revert selected/i })).toBeVisible()

    // Click "Revert selected" to trigger confirmation dialog
    await page.getByRole('button', { name: /Revert selected/i }).click()

    // Confirmation dialog should appear
    await expect(page.getByText(/Revert 1 change/i)).toBeVisible()
    await expect(page.getByRole('button', { name: 'Revert', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Cancel', exact: true })).toBeVisible()
  })

  test('batch revert reverses a create_block operation', async ({ page }) => {
    const text = 'the block to revert'
    const created = await ipc<{ id: string }>(page, 'create_block', {
      blockType: 'content',
      content: text,
      parentId: SEED_IDS.PAGE_GETTING_STARTED,
      index: null,
      scope: { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL },
      blockId: null,
    })

    await navigateToView(page, 'History')
    await page
      .locator('[data-history-item]')
      .filter({
        has: page.locator('[data-testid="history-type-badge"][data-op-type="create_block"]'),
      })
      .filter({ hasText: text })
      .getByRole('checkbox')
      .click()
    const revertSelected = page.getByRole('button', { name: /Revert selected/i })
    await revertSelected.click()
    await page.getByRole('button', { name: 'Revert', exact: true }).click()
    // The selection leaves only once the revert succeeded.
    await expect(revertSelected).toHaveCount(0)

    await openPage(page, 'Getting Started')
    await waitForStableBlockRows(page)
    await expect(page.locator('[data-testid="sortable-block"]', { hasText: text })).toHaveCount(0)
    expect(await blockState(page, created.id)).toBe('deleted')
  })

  test('batch revert restores a deleted block', async ({ page }) => {
    await openPage(page, 'Getting Started')
    await waitForStableBlockRows(page)

    const countBefore = await page.locator('[data-testid="sortable-block"]').count()
    expect(countBefore).toBeGreaterThan(0)

    // Delete the first block via the context menu
    const firstBlock = page.locator('[data-testid="sortable-block"]').first()
    const deletedId = (await firstBlock.getAttribute('data-block-id')) ?? ''
    await deleteBlockViaContextMenu(page, firstBlock)
    await expect(page.locator('[data-testid="sortable-block"]')).toHaveCount(countBefore - 1)
    // The row leaves before the delete is stored, and History reads once on
    // opening: wait for the stored delete.
    await expect.poll(() => blockState(page, deletedId)).toBe('deleted')

    // Navigate to History
    await navigateToView(page, 'History')
    await expect(page.locator('[data-history-item]').first()).toBeVisible({ timeout: 5000 })

    // Find and select the delete_block entry
    const deleteEntry = page
      .locator('[data-history-item]')
      .filter({
        has: page.locator('[data-testid="history-type-badge"][data-op-type="delete_block"]'),
      })
      .first()
    await expect(deleteEntry).toBeVisible()
    await deleteEntry.getByRole('checkbox').click()

    // Revert
    await page.getByRole('button', { name: /Revert selected/i }).click()
    await expect(page.getByRole('button', { name: 'Revert', exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Revert', exact: true }).click()
    await expect(page.getByText(/^\d+ selected$/)).not.toBeVisible()

    // Navigate back and verify block is restored
    await openPage(page, 'Getting Started')
    await expect(page.locator('[data-testid="sortable-block"]')).toHaveCount(countBefore)
  })

  test('cancel in confirmation dialog does not revert', async ({ page }) => {
    await openPage(page, 'Getting Started')
    await waitForStableBlockRows(page)
    const blocksBefore = await page.locator('[data-testid="sortable-block"]').count()
    await page.getByRole('button', { name: 'Add block' }).click()
    await expect(page.locator('[data-testid="sortable-block"]')).toHaveCount(blocksBefore + 1)

    // Navigate to History and select
    await navigateToView(page, 'History')
    await expect(page.locator('[data-history-item]').first()).toBeVisible({ timeout: 5000 })
    await page.locator('[data-history-item]').first().getByRole('checkbox').click()

    // Click revert
    await page.getByRole('button', { name: /Revert selected/i }).click()
    await expect(page.getByRole('button', { name: 'Cancel', exact: true })).toBeVisible()

    // Cancel
    await page.getByRole('button', { name: 'Cancel', exact: true }).click()

    // Selection should still be active
    await expect(page.getByText('1 selected')).toBeVisible()
  })

  // Reverting the op chosen, not the newest: a later edit of another block stays.
  test('reverting one edit rolls its block back and keeps a later edit, durably', async ({
    page,
  }) => {
    const [reverted, kept] = [SEED_IDS.BLOCK_GS_1, SEED_IDS.BLOCK_GS_3]
    const before = await storedText(page, reverted)
    await ipc(page, 'edit_block', { blockId: reverted, toText: 'the edit to revert' })
    await ipc(page, 'edit_block', { blockId: kept, toText: 'the edit to keep' })

    await navigateToView(page, 'History')
    await page
      .locator('[data-history-item]')
      .filter({
        has: page.locator('[data-testid="history-type-badge"][data-op-type="edit_block"]'),
      })
      .filter({ hasText: 'the edit to revert' })
      .getByRole('checkbox')
      .click()
    const revertSelected = page.getByRole('button', { name: /Revert selected/i })
    await revertSelected.click()
    await page.getByRole('button', { name: 'Revert', exact: true }).click()
    // The selection leaves only once the revert succeeded.
    await expect(revertSelected).toHaveCount(0)

    await openPage(page, 'Getting Started')
    const row = (id: string) =>
      page.locator(`[data-testid="sortable-block"][data-block-id="${id}"]`)
    await expect(row(reverted)).toHaveText(before)
    await expect(row(kept)).toHaveText('the edit to keep')
    expect(await storedText(page, reverted)).toBe(before)
    expect(await storedText(page, kept)).toBe('the edit to keep')
  })

  test('a revert of several edits is a row of its own, and reverting that brings them back', async ({
    page,
  }) => {
    const target = SEED_IDS.BLOCK_GS_1
    const before = await storedText(page, target)
    await ipc(page, 'edit_block', { blockId: target, toText: 'the first edit' })
    await ipc(page, 'edit_block', { blockId: target, toText: 'the second edit' })
    await navigateToView(page, 'History')
    const groups = page.getByRole('button', { name: '2 edits', exact: true })
    const revertNewest = async () => {
      await page.locator('[data-history-item]').first().getByRole('checkbox').click()
      await page.getByRole('button', { name: /Revert selected/i }).click()
      await page.getByRole('button', { name: 'Revert', exact: true }).click()
    }

    await expect(groups).toHaveCount(1)
    await revertNewest()
    await expect.poll(() => storedText(page, target)).toBe(before)

    await expect(groups).toHaveCount(2)
    await revertNewest()
    await expect.poll(() => storedText(page, target)).toBe('the second edit')
  })

  test('a revert far down the list leaves it where it was, and its message takes it back', async ({
    page,
  }) => {
    const target = SEED_IDS.BLOCK_GS_1
    await ipc(page, 'edit_block', { blockId: target, toText: 'the edit to revert' })
    // Of the 50 rows that come at first, ten stand below it: End mounts it, and the list can move on.
    const others = Array.from({ length: 40 }, (_, i) => ({ content: `Later line ${i}` }))
    await seedSearchBlocks(page, others)

    await navigateToView(page, 'History')
    const row = page
      .locator('[data-history-item]')
      .filter({ has: page.locator('[data-op-type="edit_block"]') })
      .filter({ hasText: 'the edit to revert' })
    await expect(page.locator('[data-history-item]').first()).toBeVisible()
    await page.getByRole('grid', { name: 'History entries' }).press('End')
    await expect(row).toBeVisible()
    await row.scrollIntoViewIfNeeded()
    await row.getByRole('checkbox').click()
    const top = async () => Math.round((await row.boundingBox())?.y ?? Number.NaN)
    const before = await top()
    await page.getByRole('button', { name: /Revert selected/i }).click()
    await page.getByRole('button', { name: 'Revert', exact: true }).click()

    const message = page.locator('[data-sonner-toast]').filter({ hasText: '1 change reverted' })
    await expect(message).toBeVisible()
    expect(await storedText(page, target)).not.toBe('the edit to revert')
    await expect.poll(top).toBe(before)

    await message.getByRole('button', { name: 'Undo', exact: true }).click()
    await expect.poll(() => storedText(page, target)).toBe('the edit to revert')
    await expect.poll(top).toBe(before)
  })

  test('writing after a revert takes its message away, which would undo the writing too', async ({
    page,
  }) => {
    const target = SEED_IDS.BLOCK_GS_1
    await ipc(page, 'edit_block', { blockId: target, toText: 'the edit to revert' })
    await navigateToView(page, 'History')
    await page
      .locator('[data-history-item]')
      .filter({ has: page.locator('[data-op-type="edit_block"]') })
      .filter({ hasText: 'the edit to revert' })
      .getByRole('checkbox')
      .click()
    await page.getByRole('button', { name: /Revert selected/i }).click()
    await page.getByRole('button', { name: 'Revert', exact: true }).click()
    const message = page.locator('[data-sonner-toast]').filter({ hasText: '1 change reverted' })
    await expect(message).toBeVisible()

    await openPage(page, 'Getting Started')
    await focusBlockById(page, target)
    await page.keyboard.press('End')
    await page.keyboard.type(' and a new sentence')
    await expect.poll(() => storedText(page, target)).toMatch(/ and a new sentence$/)
    // Well before it would go by itself.
    await expect(message).toHaveCount(0, { timeout: 1500 })
    expect(await storedText(page, target)).toMatch(/ and a new sentence$/)
  })

  // Reverting a page's delete is refused once a live page of the space
  // holds its title: the toast names the title, and nothing is restored.
  test('reverting a delete onto a taken title says so and restores nothing', async ({ page }) => {
    const title = 'Taken title'
    await navigateToView(page, 'Pages')
    await createPageFromPagesView(page, title)
    await page.getByRole('button', { name: 'Page actions', exact: true }).click()
    await page.getByRole('menuitem', { name: 'Move to Trash', exact: true }).click()
    await activeAlertDialog(page)
      .getByRole('button', { name: 'Move to Trash', exact: true })
      .click()
    await expect(page.getByTestId('header-label')).toHaveText('Pages')
    await createPageFromPagesView(page, title)

    await navigateToView(page, 'History')
    const deleteEntry = page
      .locator('[data-history-item]')
      .filter({
        has: page.locator('[data-testid="history-type-badge"][data-op-type="delete_block"]'),
      })
      .first()
    await deleteEntry.getByRole('checkbox').click()
    await page.getByRole('button', { name: /Revert selected/i }).click()
    await page.getByRole('button', { name: 'Revert', exact: true }).click()
    await expect(
      page.getByText(`a page titled '${title}' already exists in this space`, { exact: true }),
    ).toBeVisible()

    await navigateToView(page, 'Pages')
    await expect(page.getByRole('grid').getByText(title, { exact: true })).toHaveCount(1)
    await navigateToView(page, 'Trash')
    await expect(page.locator('[data-testid="trash-item"]', { hasText: title })).toHaveCount(1)
  })
  // A purged block's row never comes back, so reverting one of its ops
  // is refused, where it used to report success and append an op that changed nothing.
  test('reverting an op of a block purged from Trash is refused and appends nothing', async ({
    page,
  }) => {
    const text = 'the block to purge'
    const created = await ipc<{ id: string }>(page, 'create_block', {
      blockType: 'content',
      content: text,
      parentId: SEED_IDS.PAGE_GETTING_STARTED,
      index: null,
      scope: { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL },
      blockId: null,
    })
    await ipc(page, 'delete_block', { blockId: created.id })
    await navigateToView(page, 'Trash')
    const trashed = page.getByTestId('trash-item').filter({ hasText: text })
    await trashed.getByTestId('trash-purge-btn').click()
    await activeAlertDialog(page)
      .getByRole('button', { name: 'Delete for good', exact: true })
      .click()
    await expect(trashed).toHaveCount(0)

    await navigateToView(page, 'History')
    const items = page.locator('[data-history-item]')
    const createEntry = items
      .filter({
        has: page.locator('[data-testid="history-type-badge"][data-op-type="create_block"]'),
      })
      .filter({ hasText: text })
    await expect(createEntry).toHaveCount(1)
    const listed = await items.count()
    await createEntry.getByRole('checkbox').click()
    await page.getByRole('button', { name: /Revert selected/i }).click()
    await page.getByRole('button', { name: 'Revert', exact: true }).click()
    await expect(page.getByText('Failed to revert the changes', { exact: true })).toBeVisible()
    // The refusal is logged as `history.revertFailed`; the console gate should not fail the test on it.
    expect(getConsoleErrors(page).every((e) => e.includes('history.revertFailed'))).toBe(true)
    clearConsoleErrors(page)

    await navigateToView(page, 'Pages')
    await navigateToView(page, 'History')
    await expect(createEntry).toHaveCount(1)
    await expect(items).toHaveCount(listed)
    expect(await blockState(page, created.id)).toBe('deleted')
  })
})
