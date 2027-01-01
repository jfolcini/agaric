// @real-backend
import type { Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  expect,
  focusBlockById,
  ipc,
  navigateToView,
  openPage,
  openSearchView,
  seedSearchBlocks,
  submitSearch,
  test,
  waitForBoot,
} from './helpers'

/**
 * Search, Done, the agenda and History, open beside a page, follow a change of
 * a block's text: the row reads the new text, one that no longer belongs there
 * leaves, and a new one comes in.
 *
 * `edit_block` stands in for the other thing on screen. Each view reads what
 * the background work makes of the edit (the full-text index, the agenda and
 * page caches), which this spec's bridge starts a second late: a view that read
 * again before it would end with the old text.
 */
test.use({ slowMaterializerMs: 1000 })

const write = (page: Page, blockId: string, toText: string): Promise<unknown> =>
  ipc(page, 'edit_block', { blockId, toText })

test('Search results follow the text @search', async ({ page }) => {
  await openSearchView(page)
  const [kept, left, came] = (await seedSearchBlocks(page, [
    { content: 'quokka first', parentId: SEED_IDS.PAGE_QUICK_NOTES },
    { content: 'quokka second', parentId: SEED_IDS.PAGE_QUICK_NOTES },
    { content: 'wombat third', parentId: SEED_IDS.PAGE_QUICK_NOTES },
  ])) as [string, string, string]
  await submitSearch(page, 'quokka')
  const row = (id: string) => page.getByTestId(`search-result-row-${id}`)
  await expect(row(kept)).toBeVisible()
  await expect(row(left)).toBeVisible()
  await expect(row(came)).toHaveCount(0)

  await write(page, left, 'numbat second')
  await write(page, came, 'quokka third')
  await write(page, kept, 'quokka first, rewritten')

  await expect(row(kept)).toContainText('first, rewritten')
  await expect(row(left)).toHaveCount(0)
  await expect(row(came)).toBeVisible()
})

test('the Done panel of today follows the text of a finished task @journal', async ({ page }) => {
  await waitForBoot(page)
  await navigateToView(page, 'Journal')
  const panel = page.locator('.done-panel')
  await expect(panel.getByText('Update dependencies')).toBeVisible()
  await write(page, SEED_IDS.BLOCK_PROJ_3, 'Update every dependency')
  await expect(panel.getByText('Update every dependency')).toBeVisible()
  // A task without a text is not listed.
  await write(page, SEED_IDS.BLOCK_PROJ_3, '')
  await expect(panel).toHaveCount(0)
})

test('what was finished on a day of the week follows its text, undone and redone @journal', async ({
  page,
}) => {
  // Wide enough for the week's columns, which list it, beside no sidebar.
  await page.setViewportSize({ width: 1920, height: 1000 })
  await waitForBoot(page)
  await navigateToView(page, 'Journal')
  await page.getByRole('tab', { name: 'Weekly view' }).click()
  const done = page.locator('[data-week-columns]').getByRole('region', { name: 'Completed' })
  await done.getByRole('button', { name: /^Completed/ }).click()
  const task = done.getByTestId('day-task')
  await expect(task.filter({ hasText: 'Update dependencies' })).toBeVisible()

  const edit = await ipc<{ op_refs: unknown[] }>(page, 'edit_block', {
    blockId: SEED_IDS.BLOCK_PROJ_3,
    toText: 'Update every one',
  })
  await expect(task.filter({ hasText: 'Update every one' })).toBeVisible()
  // What Ctrl+Z and Ctrl+Y send.
  const [undone] = await ipc<{ new_op_ref: { device_id: string; seq: number } }[]>(
    page,
    'undo_ops',
    { ops: edit.op_refs },
  )
  await expect(task.filter({ hasText: 'Update dependencies' })).toBeVisible()
  await ipc(page, 'redo_page_op', {
    undoDeviceId: undone?.new_op_ref.device_id,
    undoSeq: undone?.new_op_ref.seq,
  })
  await expect(task.filter({ hasText: 'Update every one' })).toBeVisible()
})

test('Agenda mode follows the text of a task, and of a repeat to come @journal', async ({
  page,
}) => {
  await waitForBoot(page)
  const parentId = SEED_IDS.PAGE_PROJECTS
  const [task, daily] = (await seedSearchBlocks(page, [
    { content: 'call the plumber', todo: 'TODO', due: 0, parentId },
    { content: 'feed the hens', todo: 'TODO', due: 0, props: { repeat: 'daily' }, parentId },
  ])) as [string, string]
  await navigateToView(page, 'Agenda')
  const rows = page.getByTestId('agenda-results-item')
  await expect(rows.filter({ hasText: 'call the plumber' })).toBeVisible()
  await write(page, task, 'call the electrician')
  await expect(rows.filter({ hasText: 'call the electrician' })).toBeVisible()
  await expect(rows.filter({ hasText: 'call the plumber' })).toHaveCount(0)

  const toCome = page.getByTestId('agenda-view').getByTestId('projected-entry')
  await expect(toCome.filter({ hasText: 'feed the hens' }).first()).toBeVisible()
  await write(page, daily, 'feed the geese')
  await expect(toCome.filter({ hasText: 'feed the geese' }).first()).toBeVisible()
  await expect(toCome.filter({ hasText: 'feed the hens' })).toHaveCount(0)
})

test('a day gone by lists its tasks by their new text @journal', async ({ page }) => {
  await waitForBoot(page)
  const [task] = (await seedSearchBlocks(page, [
    { content: 'sow the radishes', todo: 'TODO', due: -1, parentId: SEED_IDS.PAGE_PROJECTS },
  ])) as [string]
  await navigateToView(page, 'Journal')
  await page.getByRole('button', { name: 'Previous day' }).click()
  const panel = page.locator('.due-panel')
  await expect(panel.getByText('sow the radishes')).toBeVisible()
  await write(page, task, 'sow the carrots')
  await expect(panel.getByText('sow the carrots')).toBeVisible()
  await expect(panel.getByText('sow the radishes')).toHaveCount(0)
})

test('History lists a new change on top, and keeps the selection and the open diff @pages', async ({
  page,
}) => {
  await waitForBoot(page)
  await write(page, SEED_IDS.BLOCK_QN_1, 'the first change')
  await navigateToView(page, 'History')
  const items = page.locator('[data-history-item]')
  const first = items.filter({ hasText: 'the first change' })
  await first.getByRole('button', { name: 'Diff' }).click()
  const diff = first.locator('section[aria-label="Diff content"]')
  await expect(diff).toBeVisible()
  await first.getByRole('checkbox').click()
  await expect(first.getByRole('checkbox')).toBeChecked()
  const top = (await first.boundingBox())?.y

  // The same block again within minutes, which joins the row of an edit nobody has opened.
  await write(page, SEED_IDS.BLOCK_QN_1, 'the second change')
  await expect(items.filter({ hasText: 'the second change' })).toHaveCount(1)
  await expect(diff).toBeVisible()
  await expect(first.getByRole('checkbox')).toBeChecked()
  expect((await first.boundingBox())?.y).toBe(top)
})

test('History keeps the keyboard on its control when an edit of that block comes in @pages', async ({
  page,
}) => {
  await waitForBoot(page)
  await write(page, SEED_IDS.BLOCK_QN_1, 'the first change')
  await navigateToView(page, 'History')
  const items = page.locator('[data-history-item]')
  const diff = items.filter({ hasText: 'the first change' }).getByRole('button', { name: 'Diff' })
  await diff.focus()
  await write(page, SEED_IDS.BLOCK_QN_1, 'the second change')
  await expect(items.filter({ hasText: 'the second change' })).toHaveCount(1)
  await expect(diff).toBeFocused()
})

test("a block's History sheet lists a change that comes in, under the open one @editor @pages", async ({
  page,
}) => {
  await waitForBoot(page)
  await openPage(page, 'Quick Notes')
  await write(page, SEED_IDS.BLOCK_QN_1, 'the first change')
  await focusBlockById(page, SEED_IDS.BLOCK_QN_1)
  await page.keyboard.press('Control+Shift+Y')
  const rows = page.locator('[data-block-history-item]')
  await expect(rows.filter({ hasText: 'the first change' })).toHaveCount(1)
  const before = await rows.count()
  await rows.first().getByRole('button').first().click()
  const open = rows.filter({ has: page.getByRole('button', { name: /^Restore/ }) })
  await expect(open).toHaveCount(1)
  await write(page, SEED_IDS.BLOCK_QN_1, 'the second change')
  await expect(rows).toHaveCount(before + 1)
  await expect(rows.first()).toContainText('the second change')
  await expect(open).toContainText('the first change')
})
