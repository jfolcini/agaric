// @real-backend
/**
 * A repeating task with neither a due nor a scheduled date, ticked to DONE, is
 * done, makes no next occurrence, and a toast says the repeat needs a date.
 */

import { blockRow } from './domain'
import {
  expect,
  focusBlockById,
  ipc,
  openPage,
  reopenPage,
  seedSearchBlocks,
  settleBackend,
  test,
  waitForBoot,
} from './helpers'

const UNDATED = 'Water the ferns'

test.beforeEach(async ({ page }) => {
  await waitForBoot(page)
})

test('ticking an undated repeating task done makes no next occurrence and says why @editor @journal', async ({
  page,
}) => {
  const [task] = (await seedSearchBlocks(page, [
    { content: UNDATED, todo: 'DOING', props: { repeat: '+1d' } },
  ])) as [string]
  await settleBackend(page)
  await openPage(page, 'Projects')

  await blockRow(page, task).getByTestId('task-marker').click()

  await expect(
    page
      .locator('[data-sonner-toast]')
      .filter({ hasText: 'No next occurrence: the repeat needs a due or scheduled date.' }),
  ).toBeVisible()
  await expect(blockRow(page, task).getByTestId('task-checkbox-done')).toHaveCount(1)

  await reopenPage(page, 'Projects')
  const rows = page.locator('[data-testid="sortable-block"]').filter({ hasText: UNDATED })
  await expect(rows).toHaveCount(1)
  await expect(blockRow(page, task).getByTestId('task-checkbox-done')).toHaveCount(1)
  const { todo_state } = await ipc<{ todo_state: string | null }>(page, 'get_block', {
    blockId: task,
  })
  expect(todo_state).toBe('DONE')
})

test('typing `todo_state:: DONE` on an undated repeating task says why too @editor', async ({
  page,
}) => {
  const [task] = (await seedSearchBlocks(page, [
    { content: UNDATED, todo: 'DOING', props: { repeat: '+1d' } },
  ])) as [string]
  await settleBackend(page)
  await openPage(page, 'Projects')

  await focusBlockById(page, task)
  await page.keyboard.press('End')
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.type('todo_state:: DONE', { delay: 30 })
  await page.keyboard.press('Escape')

  await expect(
    page
      .locator('[data-sonner-toast]')
      .filter({ hasText: 'No next occurrence: the repeat needs a due or scheduled date.' }),
  ).toBeVisible()
  await reopenPage(page, 'Projects')
  const rows = page.locator('[data-testid="sortable-block"]').filter({ hasText: UNDATED })
  await expect(rows).toHaveCount(1)
  const { todo_state } = await ipc<{ todo_state: string | null }>(page, 'get_block', {
    blockId: task,
  })
  expect(todo_state).toBe('DONE')
})
