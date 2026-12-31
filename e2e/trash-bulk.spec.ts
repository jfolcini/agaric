// @real-backend
import { devices, type Locator, type Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  activeAlertDialog,
  clearInvokeCalls,
  deleteBlockViaContextMenu,
  expect,
  getInvokeCalls,
  installIpcRecorder,
  ipc,
  navigateToView,
  openPage,
  openPageMobile,
  settleBackend,
  test,
  waitForBoot,
} from './helpers'

/**
 * E2E tests for Trash bulk operations.
 *
 * features-coverage.spec.ts's 'Trash' describe covers only single-item
 * restore/purge; keyboard-collisions.spec.ts's 'Trash list-view keyboard
 * selection' describe covers row selection but never fires a batch action.
 * This file covers the remaining #2706 surface: multi-select batch
 * restore/purge, "Restore all" / "Empty Trash", and the debounced trash
 * search filter. On a phone, Restore all and Empty Trash sit in a ⋮ menu.
 *
 * Unlike the History-view gap, the mock backs ALL of these flows
 * with real state mutation — `restore_blocks_by_ids` /
 * `purge_blocks_by_ids` mutate the shared in-memory `blocks` map, and the
 * TrashView "Restore all" / "Empty Trash" header actions actually call
 * `restoreAllDeletedInSpace` / `purgeAllDeletedInSpace`
 * (`src/lib/ipc-helpers.ts`), which drain `listTrash` and hand the ids to
 * `restoreBlocksByIds` / `purgeBlocksByIds` — the SAME space-scoped IPCs
 * the batch-toolbar path uses, per #2544. So every test below asserts
 * genuine end-state (trash list count, restored/purged blocks reappearing
 * or staying gone on their origin page), not just dialog wiring.
 */

/** Getting Started's seeded blocks: a count read before they render would be 0. */
const GETTING_STARTED_BLOCKS = 5

test.describe('Trash bulk restore/purge @pages', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await installIpcRecorder(page)
  })

  test('multi-select two roots and batch-restore brings both back', async ({ page }) => {
    await openPage(page, 'Getting Started')
    const countBefore = GETTING_STARTED_BLOCKS
    await expect(page.locator('[data-testid="sortable-block"]')).toHaveCount(countBefore)

    // Delete two root blocks via the context menu (same path as
    // features-coverage.spec.ts / keyboard-collisions.spec.ts).
    for (let i = 0; i < 2; i++) {
      const row = page.locator('[data-testid="sortable-block"]').first()
      await deleteBlockViaContextMenu(page, row)
    }
    await expect(page.locator('[data-testid="sortable-block"]')).toHaveCount(countBefore - 2)

    await navigateToView(page, 'Trash')
    const rows = page.locator('[data-testid="trash-item"]')
    await expect(rows).toHaveCount(2)

    // Select both rows via their checkboxes.
    await rows.nth(0).locator('[data-testid="trash-item-checkbox"]').click()
    await rows.nth(1).locator('[data-testid="trash-item-checkbox"]').click()
    await expect(page.getByText('2 selected')).toBeVisible()

    // Below the 5-item confirmation threshold — restore fires immediately,
    // no confirmation dialog.
    await clearInvokeCalls(page)
    await page.getByTestId('trash-batch-restore-btn').click()

    const calls = await getInvokeCalls(page, 'restore_blocks_by_ids')
    expect(calls).toHaveLength(1)
    const restoredIds = calls[0]?.['blockIds'] as string[] | undefined
    expect(restoredIds?.length).toBe(2)

    await expect(rows).toHaveCount(0)
    await expect(page.getByText('2 items restored', { exact: true })).toBeVisible()

    await openPage(page, 'Getting Started')
    await expect(page.locator('[data-testid="sortable-block"]')).toHaveCount(countBefore)
  })

  test('batch purge shows the non-reversible warning; Cancel leaves items intact, confirming permanently removes them', async ({
    page,
  }) => {
    await openPage(page, 'Getting Started')
    const countBefore = GETTING_STARTED_BLOCKS
    await expect(page.locator('[data-testid="sortable-block"]')).toHaveCount(countBefore)

    for (let i = 0; i < 2; i++) {
      const row = page.locator('[data-testid="sortable-block"]').first()
      await deleteBlockViaContextMenu(page, row)
    }

    await navigateToView(page, 'Trash')
    const rows = page.locator('[data-testid="trash-item"]')
    await expect(rows).toHaveCount(2)

    await rows.nth(0).locator('[data-testid="trash-item-checkbox"]').click()
    await rows.nth(1).locator('[data-testid="trash-item-checkbox"]').click()

    await page.getByTestId('trash-batch-purge-btn').click()
    const dialog = activeAlertDialog(page)
    await expect(dialog).toBeVisible()
    await expect(dialog.getByText('Delete 2 items for good?')).toBeVisible()

    // Cancel dismisses without deleting.
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(dialog).not.toBeVisible()
    await expect(rows).toHaveCount(2)

    // Confirming purges the selection.
    await page.getByTestId('trash-batch-purge-btn').click()
    await expect(activeAlertDialog(page)).toBeVisible()
    await clearInvokeCalls(page)
    await activeAlertDialog(page)
      .getByRole('button', { name: 'Delete for good', exact: true })
      .click()

    const calls = await getInvokeCalls(page, 'purge_blocks_by_ids')
    expect(calls).toHaveLength(1)
    const purgedIds = calls[0]?.['blockIds'] as string[] | undefined
    expect(purgedIds?.length).toBe(2)
    await expect(rows).toHaveCount(0)

    // Permanently gone, not restored.
    await openPage(page, 'Getting Started')
    await expect(page.locator('[data-testid="sortable-block"]')).toHaveCount(countBefore - 2)
  })

  test('batch-restore confirmation dialog appears above the 5-item threshold', async ({ page }) => {
    // Delete all 5 "Getting Started" blocks + 1 "Quick Notes" block to
    // clear the BATCH_RESTORE_CONFIRM_THRESHOLD (5) — below it batch
    // restore fires immediately (covered by the test above).
    await openPage(page, 'Getting Started')
    for (let i = 0; i < 5; i++) {
      const row = page.locator('[data-testid="sortable-block"]').first()
      await deleteBlockViaContextMenu(page, row)
    }
    await openPage(page, 'Quick Notes')
    await deleteBlockViaContextMenu(page, page.locator('[data-testid="sortable-block"]').first())

    await navigateToView(page, 'Trash')
    const rows = page.locator('[data-testid="trash-item"]')
    await expect(rows).toHaveCount(6)

    // Select one row (reveals the toolbar), then "Select all" for the rest.
    await rows.nth(0).locator('[data-testid="trash-item-checkbox"]').click()
    await page.getByRole('button', { name: 'Select all', exact: true }).click()
    await expect(page.getByText('6 selected')).toBeVisible()

    await page.getByTestId('trash-batch-restore-btn').click()
    const dialog = page.getByTestId('trash-batch-restore-confirm')
    await expect(dialog).toBeVisible()
    await expect(dialog.getByText('Restore 6 items?')).toBeVisible()

    await page.getByTestId('trash-batch-restore-yes').click()
    await expect(dialog).not.toBeVisible()
    await expect(rows).toHaveCount(0)
  })
})

test.describe('Trash — Restore all / Empty Trash @pages', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await installIpcRecorder(page)
  })

  test('Empty Trash: Cancel leaves items intact, confirming purges everything and zeroes the list', async ({
    page,
  }) => {
    await openPage(page, 'Getting Started')
    const gsCountBefore = GETTING_STARTED_BLOCKS
    await expect(page.locator('[data-testid="sortable-block"]')).toHaveCount(gsCountBefore)

    for (let i = 0; i < 3; i++) {
      const row = page.locator('[data-testid="sortable-block"]').first()
      await deleteBlockViaContextMenu(page, row)
    }

    await navigateToView(page, 'Trash')
    await expect(page.locator('[data-testid="trash-item"]')).toHaveCount(3)

    await page.getByTestId('trash-empty-trash-btn').click()
    const dialog = activeAlertDialog(page)
    await expect(dialog).toBeVisible()
    await expect(dialog.getByText('Empty the Trash?')).toBeVisible()
    await expect(dialog.getByText('3 items are deleted for good.')).toBeVisible()

    // Cancel leaves the trash intact.
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(dialog).not.toBeVisible()
    await expect(page.locator('[data-testid="trash-item"]')).toHaveCount(3)

    // Confirming empties it.
    await page.getByTestId('trash-empty-trash-btn').click()
    await expect(activeAlertDialog(page)).toBeVisible()
    await clearInvokeCalls(page)
    await activeAlertDialog(page).getByRole('button', { name: 'Empty Trash', exact: true }).click()

    await expect(page.getByText('Nothing in trash. Deleted items will appear here.')).toBeVisible()
    await expect(page.getByText('Trash emptied', { exact: true })).toBeVisible()

    const calls = await getInvokeCalls(page, 'purge_blocks_by_ids')
    expect(calls.length).toBeGreaterThanOrEqual(1)
    expect(calls.flatMap((c) => c['blockIds'] as string[])).toHaveLength(3)

    // Permanently gone, not restored.
    await openPage(page, 'Getting Started')
    await expect(page.locator('[data-testid="sortable-block"]')).toHaveCount(gsCountBefore - 3)
  })

  test('Escape does not close the Empty Trash dialog while it empties', async ({ page }) => {
    await openPage(page, 'Getting Started')
    await deleteBlockViaContextMenu(page, page.locator('[data-testid="sortable-block"]').first())
    await navigateToView(page, 'Trash')
    await expect(page.locator('[data-testid="trash-item"]')).toHaveCount(1)
    await page.evaluate(() => {
      const scope = window as unknown as {
        __TAURI_INTERNALS__: { invoke: (cmd: string, ...rest: unknown[]) => Promise<unknown> }
        __letPurge: () => void
      }
      const internals = scope.__TAURI_INTERNALS__
      const invoke = internals.invoke
      const gate = new Promise<void>((resolve) => {
        scope.__letPurge = resolve
      })
      internals.invoke = async (cmd, ...rest) => {
        if (cmd === 'purge_blocks_by_ids') await gate
        return invoke(cmd, ...rest)
      }
    })

    await page.getByTestId('trash-empty-trash-btn').click()
    const dialog = activeAlertDialog(page)
    const confirm = dialog.getByRole('button', { name: 'Empty Trash', exact: true })
    await confirm.click()
    await expect(confirm).toBeDisabled()
    await page.keyboard.press('Escape')
    // Not `toBeVisible`: a closing dialog is visible until its exit animation ends.
    await expect(dialog).toHaveAttribute('data-state', 'open')

    await page.evaluate(() => (window as unknown as { __letPurge: () => void }).__letPurge())
    await expect(dialog).toHaveCount(0)
    await expect(page.locator('[data-testid="trash-item"]')).toHaveCount(0)
  })

  test('Restore all: Cancel leaves items intact, confirming restores everything', async ({
    page,
  }) => {
    await ipc(page, 'create_block', {
      blockType: 'content',
      content: 'Below the first',
      parentId: SEED_IDS.BLOCK_GS_1,
      index: null,
      scope: { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL },
      blockId: null,
    })
    await openPage(page, 'Getting Started')
    const gsCountBefore = GETTING_STARTED_BLOCKS + 1
    await expect(page.locator('[data-testid="sortable-block"]')).toHaveCount(gsCountBefore)

    for (let i = 0; i < 2; i++) {
      const row = page.locator('[data-testid="sortable-block"]').first()
      await deleteBlockViaContextMenu(page, row)
    }

    await navigateToView(page, 'Trash')
    await expect(page.locator('[data-testid="trash-item"]')).toHaveCount(2)

    await page.getByTestId('trash-restore-all-btn').click()
    const dialog = activeAlertDialog(page)
    await expect(dialog).toBeVisible()
    await expect(dialog.getByText('Restore everything in the Trash?')).toBeVisible()

    // Cancel leaves the trash intact.
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(dialog).not.toBeVisible()
    await expect(page.locator('[data-testid="trash-item"]')).toHaveCount(2)

    // Confirming restores everything.
    await page.getByTestId('trash-restore-all-btn').click()
    await expect(activeAlertDialog(page)).toBeVisible()
    await clearInvokeCalls(page)
    await activeAlertDialog(page).getByRole('button', { name: 'Restore all', exact: true }).click()

    await expect(page.getByText('Nothing in trash. Deleted items will appear here.')).toBeVisible()
    // The rows of the list, not the blocks in them.
    await expect(page.getByText('2 items restored', { exact: true })).toBeVisible()

    const calls = await getInvokeCalls(page, 'restore_blocks_by_ids')
    expect(calls.length).toBeGreaterThanOrEqual(1)
    expect(calls.flatMap((c) => c['blockIds'] as string[])).toHaveLength(2)

    await openPage(page, 'Getting Started')
    await expect(page.locator('[data-testid="sortable-block"]')).toHaveCount(gsCountBefore)
  })
})

test.describe('Trash search @pages', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('debounced filter narrows the list; clear filter and no-match state work', async ({
    page,
  }) => {
    await openPage(page, 'Getting Started')
    // GS_1 ("Welcome to Agaric! ...") and GS_3 ("Create new blocks ...")
    // are both plain-text seed blocks with distinguishable content.
    const gs1 = page.locator('[data-testid="sortable-block"]', { hasText: 'Welcome to Agaric' })
    const gs3 = page.locator('[data-testid="sortable-block"]', {
      hasText: 'Create new blocks by pressing Enter',
    })
    await deleteBlockViaContextMenu(page, gs1)
    await deleteBlockViaContextMenu(page, gs3)

    await navigateToView(page, 'Trash')
    const rows = page.locator('[data-testid="trash-item"]')
    await expect(rows).toHaveCount(2)

    const filterInput = page.getByTestId('trash-filter-input')
    await filterInput.fill('Welcome')

    // No `waitForTimeout` — Playwright's auto-retrying `expect` absorbs the
    // 300ms debounce (useTrashFilter, src/hooks/useTrashFilter.ts).
    await expect(rows).toHaveCount(1)
    await expect(page.getByTestId('trash-filter-count')).toHaveText('1 item found')
    await expect(rows.first()).toContainText('Welcome to Agaric')

    // No-match state + its Clear-filter action.
    await filterInput.fill('zzz-no-such-content-zzz')
    await expect(page.getByText('No matching deleted items')).toBeVisible()
    await page.getByTestId('trash-clear-filter-btn').click()
    await expect(filterInput).toHaveValue('')
    await expect(rows).toHaveCount(2)
  })
})

test('a search finds a deleted page by a line in it, and Restore brings both back @pages', async ({
  page,
}) => {
  await waitForBoot(page)
  const scope = { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL }
  const pageId = await ipc<string>(page, 'create_page_in_space', {
    parentId: null,
    content: 'House repairs',
    spaceId: SEED_IDS.SPACE_PERSONAL,
  })
  await ipc(page, 'create_block', {
    blockType: 'content',
    content: 'Call the **Plumber** on Monday',
    parentId: pageId,
    index: null,
    scope,
    blockId: null,
  })
  for (const blockId of [SEED_IDS.BLOCK_GS_1, pageId]) await ipc(page, 'delete_block', { blockId })
  await settleBackend(page)
  await navigateToView(page, 'Trash')
  const rows = page.getByTestId('trash-item')
  await expect(rows).toHaveCount(2)

  await page.getByTestId('trash-filter-input').fill('monday plumber')
  await expect(rows).toHaveCount(1)
  await expect(rows).toContainText('House repairs')
  await expect(rows.getByTestId('trash-item-inside')).toHaveText(
    'Inside: Call the Plumber on Monday',
  )
  // It would empty the whole Trash, not what was found.
  await expect(page.getByTestId('trash-empty-trash-btn')).toHaveCount(0)

  await rows.getByTestId('trash-restore-btn').click()
  await expect(page.getByText('No matching deleted items')).toBeVisible()
  await page.getByTestId('trash-clear-filter-btn').click()
  await expect(rows).toHaveCount(1)
  await openPage(page, 'House repairs')
  await expect(page.getByText('Call the Plumber on Monday')).toBeVisible()
})

test.describe('Trash ⋮ menu on a phone @pages @mobile', () => {
  test.use({
    viewport: { width: 412, height: 915 },
    userAgent: devices['Pixel 7'].userAgent,
    isMobile: true,
    hasTouch: true,
  })

  /** Trash two of Getting Started's blocks, then open the Trash and its ⋮ menu's `item`. */
  async function trashTwoAndPick(page: Page, item: string): Promise<void> {
    await waitForBoot(page)
    for (const blockId of [SEED_IDS.BLOCK_GS_1, SEED_IDS.BLOCK_GS_3]) {
      await ipc(page, 'delete_block', { blockId })
    }
    await settleBackend(page)
    await navigateToView(page, 'Trash')
    await expect(page.getByTestId('trash-item')).toHaveCount(2)
    await page.getByRole('button', { name: 'More Trash options', exact: true }).tap()
    await page.getByTestId('trash-more-menu').getByRole('button', { name: item }).tap()
  }

  /** The question has the focus, and no tooltip of the ⋮ button behind it shows. */
  async function expectQuestionAlone(page: Page, question: Locator) {
    // The menu's sheet is gone, and with it the moment it gives the focus back.
    await expect(page.getByTestId('trash-more-menu')).toHaveCount(0)
    await expect(question.locator(':focus')).toHaveCount(1)
    await expect(page.locator('[data-slot="tooltip-content"]')).toHaveCount(0)
  }

  const emptyTrash = (page: Page) =>
    page.getByText('Nothing in trash. Deleted items will appear here.')
  const blocks = (page: Page) => page.locator('[data-testid="sortable-block"]')

  test('Restore all brings every trashed block back to its page', async ({ page }) => {
    await trashTwoAndPick(page, 'Restore all')
    const dialog = page.getByRole('dialog', { name: 'Restore everything in the Trash?' })
    await expect(dialog).toBeVisible()
    await expectQuestionAlone(page, dialog)
    await dialog.getByRole('button', { name: 'Restore all', exact: true }).tap()
    await expect(emptyTrash(page)).toBeVisible()

    await openPageMobile(page, 'Getting Started')
    await expect(blocks(page)).toHaveCount(GETTING_STARTED_BLOCKS)
  })

  test('Empty Trash deletes every trashed block for good', async ({ page }) => {
    await trashTwoAndPick(page, 'Empty Trash')
    const dialog = page.getByRole('dialog', { name: 'Empty the Trash?' })
    await expect(dialog).toBeVisible()
    await expectQuestionAlone(page, dialog)
    await dialog.getByRole('button', { name: 'Empty Trash', exact: true }).tap()
    await expect(emptyTrash(page)).toBeVisible()

    await openPageMobile(page, 'Getting Started')
    await expect(blocks(page)).toHaveCount(GETTING_STARTED_BLOCKS - 2)
    await navigateToView(page, 'Trash')
    await expect(emptyTrash(page)).toBeVisible()
  })
})
