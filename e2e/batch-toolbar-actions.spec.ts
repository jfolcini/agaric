// @real-backend
import type { Page } from '@playwright/test'

import type { BlockRow } from '../src/lib/bindings'
import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  activeAlertDialog,
  activeMenu,
  blurEditors,
  chooseForSelection,
  expect,
  focusBlockById,
  ipc,
  navigateToView,
  openPage,
  reopenPage,
  settleBackend,
  test,
  waitForBoot,
} from './helpers'

/**
 * Multi-select batch actions other than TODO: the batch toolbar's
 * Delete and Priority, and Indent from the bulk context menu (the
 * toolbar has no indent button). `batch-operations.spec.ts` covers selection
 * and the State menu. Each test re-reads the page after navigating away, so
 * the effect is the stored state, not the optimistic render. The bulk Move
 * and Indent run once on the selection's roots, and a selection larger than
 * one batch command takes goes in chunks.
 */

const PAGE = 'Getting Started'
// SEED_IDS in src/lib/tauri-mock/seed.ts
const GS_1 = SEED_IDS.BLOCK_GS_1
const GS_2 = SEED_IDS.BLOCK_GS_2
const GS_3 = SEED_IDS.BLOCK_GS_3
const GS_4 = SEED_IDS.BLOCK_GS_4
const GS_5 = SEED_IDS.BLOCK_GS_5

const row = (page: Page, id: string) =>
  page.locator(`[data-testid="sortable-block"][data-block-id="${id}"]`)

/** Ctrl+Click each block's padding corner, which a chip or link never covers. */
async function selectBlocks(page: Page, ids: string[]): Promise<void> {
  for (const id of ids) {
    await row(page, id)
      .locator('[data-testid="block-static"]')
      .click({ modifiers: ['Control'], position: { x: 6, y: 6 } })
  }
  await expect(page.getByTestId('batch-toolbar')).toContainText(`${ids.length} selected`)
}

test.describe('Batch actions beyond TODO @editor @pages', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await openPage(page, PAGE)
    await expect(page.locator('[data-testid="sortable-block"]')).toHaveCount(5)
  })

  test('batch delete moves three blocks to Trash and undo brings them back', async ({ page }) => {
    const ids = [GS_1, GS_3, GS_5]
    const deleteBatch = async () => {
      await selectBlocks(page, ids)
      await page.getByTestId('batch-toolbar').getByRole('button', { name: 'Delete' }).click()
      const dialog = activeAlertDialog(page)
      await dialog.getByRole('button', { name: 'Move to Trash', exact: true }).click()
      await expect(page.locator('[data-testid="sortable-block"]')).toHaveCount(2)
      for (const id of ids) await expect(row(page, id)).toHaveCount(0)
    }

    await deleteBatch()
    await blurEditors(page)
    await page.keyboard.press('Control+z')
    await expect(
      page
        .getByLabel('Notifications alt+T')
        .getByText(`Undid ${ids.length} changes`, { exact: true }),
    ).toBeVisible()

    await reopenPage(page, PAGE)
    await expect(page.locator('[data-testid="sortable-block"]')).toHaveCount(5)
    for (const id of ids) await expect(row(page, id)).toBeVisible()

    await deleteBatch()
    await navigateToView(page, 'Trash')
    await expect(page.locator('[data-testid="trash-item"]')).toHaveCount(3)
    for (const id of ids) await expect(page.locator(`#trash-item-${id}`)).toBeVisible()
  })

  test('batch Priority sets P1 on every selected block', async ({ page }) => {
    await selectBlocks(page, [GS_1, GS_3])

    await chooseForSelection(page, 'Priority', 'Priority 1 (high)')
    await expect(row(page, GS_3).getByTestId('priority-badge')).toHaveText('P1')

    await reopenPage(page, PAGE)
    await expect(row(page, GS_1).getByTestId('priority-badge')).toHaveText('P1')
    await expect(row(page, GS_3).getByTestId('priority-badge')).toHaveText('P1')
    await expect(row(page, GS_2).getByTestId('priority-badge')).toHaveCount(0)
  })

  test('bulk Indent from the context menu nests every selected block', async ({ page }) => {
    await selectBlocks(page, [GS_2, GS_3])

    await row(page, GS_3).locator('[data-testid="block-static"]').click({ button: 'right' })
    const menu = activeMenu(page)
    await menu.getByRole('menuitem', { name: 'Move & arrange' }).click()
    await menu.getByRole('menuitem', { name: /^Indent/ }).click()
    await expect(menu).toHaveCount(0)

    await reopenPage(page, PAGE)
    await expect(page.locator(`li[data-block-id="${GS_2}"]`)).toHaveAttribute('aria-level', '2')
    await expect(page.locator(`li[data-block-id="${GS_3}"]`)).toHaveAttribute('aria-level', '2')
  })

  test('bulk Move down moves two adjacent blocks past the next one, in their order', async ({
    page,
  }) => {
    await selectBlocks(page, [GS_2, GS_3])

    await bulkMenuItem(page, GS_3, 'Move down')

    await reopenPage(page, PAGE)
    await expect(page.locator('[data-testid="sortable-block"]')).toHaveCount(5)
    await expect.poll(() => blockOrder(page)).toEqual([GS_1, GS_4, GS_2, GS_3, GS_5])
  })

  test('bulk Indent of a block and a child of it indents the child once, with its parent', async ({
    page,
  }) => {
    // GS_3 and GS_4 become GS_2's children.
    for (const id of [GS_3, GS_4]) {
      await focusBlockById(page, id)
      await page.keyboard.press('Tab')
      await expect(page.locator(`li[data-block-id="${id}"]`)).toHaveAttribute('aria-level', '2')
    }
    // Escape out of the editor leaves its block selected; a second clears that.
    await blurEditors(page)
    await page.keyboard.press('Escape')
    await expect(page.getByRole('checkbox', { name: 'Select block', checked: true })).toHaveCount(0)
    await selectBlocks(page, [GS_2, GS_4])

    await bulkMenuItem(page, GS_4, /^Indent/)

    await reopenPage(page, PAGE)
    await expect(page.locator(`li[data-block-id="${GS_2}"]`)).toHaveAttribute('aria-level', '2')
    await expect(page.locator(`li[data-block-id="${GS_3}"]`)).toHaveAttribute('aria-level', '3')
    await expect(page.locator(`li[data-block-id="${GS_4}"]`)).toHaveAttribute('aria-level', '3')
  })
})

test.describe('Batch actions on more blocks than one batch command takes @editor', () => {
  // The undo writes one op per block on an unoptimised build, over a minute on a slow runner.
  const BULK_WRITE_MS = 180_000

  test('Select All on 5,001 blocks sets TODO and deletes every one, and Undo brings them back', async ({
    page,
  }) => {
    // Seeding and each bulk step write every block, one op at a time on the bridge.
    test.setTimeout(480_000)
    await waitForBoot(page)
    const title = 'Over one batch'
    const pageId = await seedBlocks(page, title, 5001)
    await openPage(page, title)
    const toolbar = page.getByTestId('batch-toolbar')

    await selectAll(page)
    await chooseForSelection(page, 'State', 'TODO')
    // *Delete* is off while the batch is written.
    await expect(toolbar.getByRole('button', { name: 'Delete' })).toBeEnabled({
      timeout: BULK_WRITE_MS,
    })
    await reopenPage(page, title)
    await expect(page.locator('[data-testid="sortable-block"]').first()).toBeVisible()
    await expect.poll(() => childStates(page, pageId)).toEqual({ count: 5001, todo: 5001 })

    await selectAll(page)
    await toolbar.getByRole('button', { name: 'Delete' }).click()
    await activeAlertDialog(page)
      .getByRole('button', { name: 'Move to Trash', exact: true })
      .click()
    const deleted = page.getByLabel('Notifications alt+T').getByText(/Deleted 5,?001 blocks/)
    await expect(deleted).toBeVisible({ timeout: BULK_WRITE_MS })
    // The emptied page offers one blank block to type in.
    await expect(page.getByText('block 0', { exact: true })).toHaveCount(0)
    await expect.poll(() => childStates(page, pageId)).toEqual({ count: 0, todo: 0 })

    await page
      .locator('[data-sonner-toast]', { hasText: /Deleted 5,?001 blocks/ })
      .getByRole('button', { name: 'Undo' })
      .click()
    await expect(
      page.getByLabel('Notifications alt+T').getByText('Undid delete', { exact: true }),
    ).toBeVisible({ timeout: BULK_WRITE_MS })
    await reopenPage(page, title)
    await expect(page.locator('[data-testid="sortable-block"]').first()).toBeVisible()
    await expect.poll(() => childStates(page, pageId)).toEqual({ count: 5001, todo: 5001 })
  })
})

/** A Personal page `title` holding `count` blocks, written in batches the backend takes. */
async function seedBlocks(page: Page, title: string, count: number): Promise<string> {
  const pageId = await ipc<string>(page, 'create_page_in_space', {
    parentId: null,
    content: title,
    spaceId: SEED_IDS.SPACE_PERSONAL,
  })
  for (let from = 0; from < count; from += 1000) {
    const specs = Array.from({ length: Math.min(1000, count - from) }, (_, i) => ({
      blockType: 'content',
      content: `block ${from + i}`,
      parentId: pageId,
      position: null,
    }))
    await ipc(page, 'create_blocks_batch', { specs })
    // Each batch queues rebuilds of the whole page; one settle after all of them outlasts the
    // bridge's settle limit.
    await settleBackend(page)
  }
  return pageId
}

/** Ctrl+A with no block in edit mode, once the tree has taken a click. */
async function selectAll(page: Page): Promise<void> {
  await page
    .locator('[data-testid="block-static"]')
    .first()
    .click({ position: { x: 6, y: 6 } })
  await blurEditors(page)
  await page.keyboard.press('Control+a')
  await expect(page.getByTestId('batch-toolbar')).toContainText(/5,?001 selected/)
}

/** How many of `seedBlocks`' blocks page `pageId` holds live, and how many of them are TODO. */
async function childStates(page: Page, pageId: string): Promise<{ count: number; todo: number }> {
  const { blocks } = await ipc<{ blocks: BlockRow[] }>(page, 'load_page_subtree', {
    rootBlockId: pageId,
    scope: { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL },
  })
  const children = blocks.filter(
    (b) => b.parent_id === pageId && /^block \d+$/.test(b.content ?? ''),
  )
  return { count: children.length, todo: children.filter((b) => b.todo_state === 'TODO').length }
}

/** Run `name` from the bulk context menu opened on selected block `id`. */
async function bulkMenuItem(page: Page, id: string, name: string | RegExp): Promise<void> {
  await row(page, id).locator('[data-testid="block-static"]').click({ button: 'right' })
  const menu = activeMenu(page)
  await menu.getByRole('menuitem', { name: 'Move & arrange' }).click()
  await menu.getByRole('menuitem', { name }).click()
  await expect(menu).toHaveCount(0)
}

/** The page's top-level block ids, in document order. */
async function blockOrder(page: Page): Promise<(string | null)[]> {
  return page
    .locator('[data-testid="sortable-block"]')
    .evaluateAll((rows) => rows.map((r) => r.getAttribute('data-block-id')))
}
