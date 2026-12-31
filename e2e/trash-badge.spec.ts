// @real-backend
import type { Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  activeAlertDialog,
  attachFile,
  deleteBlockViaContextMenu,
  expect,
  ipc,
  navigateToView,
  openPage,
  seedSearchBlocks,
  test,
  waitForBoot,
} from './helpers'

/**
 * The sidebar's Trash item carries a count badge (`useTrashCount` →
 * `count_trash`), and each trash row names the page its block came from
 * (`useTrashBreadcrumbs` → `batch_resolve`). Both are reads the mock answers
 * from its live block map, so a wrong count or a missing breadcrumb shows here.
 */

const GS_1 = SEED_IDS.BLOCK_GS_1
const QN_1 = SEED_IDS.BLOCK_QN_1

test.beforeEach(async ({ page }) => {
  await waitForBoot(page)
})

test('Trash badge counts deleted blocks, rows name their page, restoring one lowers it @pages', async ({
  page,
}) => {
  await openPage(page, 'Getting Started')
  await deleteBlockViaContextMenu(page, page.locator(`[data-block-id="${GS_1}"]`).first())
  await expect(page.locator(`[data-block-id="${GS_1}"]`)).toHaveCount(0)
  await openPage(page, 'Quick Notes')
  await deleteBlockViaContextMenu(page, page.locator(`[data-block-id="${QN_1}"]`).first())
  await expect(page.locator(`[data-block-id="${QN_1}"]`)).toHaveCount(0)

  await navigateToView(page, 'Pages')
  const sidebar = page.locator('[data-slot="sidebar"]')
  const trashButton = sidebar.getByRole('button', { name: /^Trash/ })
  const badge = sidebar.locator('[data-sidebar="menu-badge"]')
  await expect(trashButton).toHaveAccessibleName('Trash, 2 items')
  await expect(badge).toHaveText('2')

  await trashButton.click()
  const rows = page.getByTestId('trash-item')
  await expect(rows).toHaveCount(2)
  const welcomeRow = rows.filter({ hasText: 'Welcome to Agaric' })
  const notesRow = rows.filter({ hasText: 'These notes complement' })
  await expect(welcomeRow.getByTestId('trash-item-breadcrumb')).toHaveText('from: Getting Started')
  await expect(notesRow.getByTestId('trash-item-breadcrumb')).toHaveText('from: Quick Notes')

  await notesRow.getByTestId('trash-restore-btn').click()
  await expect(rows).toHaveCount(1)

  await navigateToView(page, 'Pages')
  await expect(trashButton).toHaveAccessibleName('Trash, 1 item')
  await expect(badge).toHaveText('1')
})

const sidebarTrash = (page: Page) =>
  page.locator('[data-slot="sidebar"]').getByRole('button', { name: /^Trash/ })

/** Trash two seeded blocks, one with a block in it, and open Trash, its badge at 2: one per row. */
async function openTrashOfTwo(page: Page) {
  const ids = await seedSearchBlocks(page, [{ content: 'Trashed one' }, { content: 'Trashed two' }])
  await ipc(page, 'create_block', {
    blockType: 'content',
    content: 'Inside one',
    parentId: ids[0],
    index: null,
    scope: { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL },
    blockId: null,
  })
  for (const blockId of ids) await ipc(page, 'delete_block', { blockId })
  await navigateToView(page, 'Trash')
  await expect(page.getByTestId('trash-item')).toHaveCount(2)
  await expect(sidebarTrash(page)).toHaveAccessibleName('Trash, 2 items')
}

/** The badge recounts on the restore or purge itself, so it empties with the list. */
async function expectNoBadge(page: Page) {
  await expect(sidebarTrash(page)).toHaveAccessibleName('Trash')
  await expect(page.locator('[data-slot="sidebar"] [data-sidebar="menu-badge"]')).toHaveCount(0)
}

test('restoring every item in Trash clears the sidebar badge at once @pages', async ({ page }) => {
  await openTrashOfTwo(page)
  const rows = page.getByTestId('trash-item')
  for (const left of [1, 0]) {
    await rows.first().getByTestId('trash-restore-btn').click()
    await expect(rows).toHaveCount(left)
  }
  await expectNoBadge(page)
})

test('emptying Trash clears the sidebar badge at once @pages', async ({ page }) => {
  await openTrashOfTwo(page)
  await page.getByTestId('trash-empty-trash-btn').click()
  await activeAlertDialog(page).getByRole('button', { name: 'Empty Trash', exact: true }).click()
  await expect(page.getByText('Nothing in trash. Deleted items will appear here.')).toBeVisible()
  await expectNoBadge(page)
})

test('a deleted empty block is in neither the Trash nor its count, one with a file is, and emptying takes both @pages @attachments', async ({
  page,
}) => {
  const [empty = '', withFile = ''] = await seedSearchBlocks(page, [
    { content: '' },
    { content: '' },
  ])
  await attachFile(page, withFile, 'receipt.txt', 'text/plain', 'milk')
  for (const blockId of [empty, withFile]) await ipc(page, 'delete_block', { blockId })

  await navigateToView(page, 'Trash')
  await expect(sidebarTrash(page)).toHaveAccessibleName('Trash, 1 item')
  await expect(page.getByTestId('trash-item')).toHaveAttribute('id', `trash-item-${withFile}`)

  await page.getByTestId('trash-empty-trash-btn').click()
  await activeAlertDialog(page).getByRole('button', { name: 'Empty Trash', exact: true }).click()
  await expectNoBadge(page)
  for (const blockId of [empty, withFile])
    await expect(ipc(page, 'get_block', { blockId })).rejects.toThrow()
})

test('a very long page title is cut on the one line a Trash row has for it @pages', async ({
  page,
}) => {
  await ipc(page, 'edit_block', {
    blockId: SEED_IDS.PAGE_GETTING_STARTED,
    toText: 'A very long page title '.repeat(12).trim(),
  })
  await ipc(page, 'delete_block', { blockId: GS_1 })
  await navigateToView(page, 'Trash')

  const row = page.getByTestId('trash-item')
  const name = row.getByTestId('trash-item-breadcrumb')
  await expect(name).toContainText('from: A very long page title')
  for (const width of [390, 700, 1280]) {
    await page.setViewportSize({ width, height: 800 })
    const cut = () =>
      name.evaluate((el) => {
        const inner = el.closest('[role="row"]')?.getBoundingClientRect()
        const { right, height } = el.getBoundingClientRect()
        return {
          ellipsis: el.scrollWidth > el.clientWidth,
          inRow: right <= (inner?.right ?? 0),
          oneLine: height < 24,
        }
      })
    await expect.poll(cut).toEqual({ ellipsis: true, inRow: true, oneLine: true })
  }
  await name.hover()
  await expect(name).toHaveAttribute('title', /^from: (A very long page title ?){12}$/)
})
