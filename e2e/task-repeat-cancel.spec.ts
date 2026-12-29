// @real-backend
/**
 * Cancelling a repeating task asks whether to end its series or skip the one
 * occurrence, with the mouse and by touch; keeping the task changes nothing,
 * and one undo takes the whole answer back.
 *
 * On `REAL_BACKEND_SPECS`: the next occurrence, the one that goes to the Trash
 * and the undo of both are the backend's to write.
 */

import { devices, type Page } from '@playwright/test'

import { blockRow, runSlashCommand, stateMenu } from './domain'
import {
  blurEditors,
  expect,
  focusBlockById,
  ipc,
  openPage,
  openPageMobile,
  reopenPage,
  seedSearchBlocks,
  test,
  touchLongPress,
  waitForBoot,
} from './helpers'

const iPhone13 = devices['iPhone 13']
const TITLE = 'Water the orchids'

const question = (page: Page) => page.getByTestId('repeat-cancel-dialog')
const rows = (page: Page) =>
  page.locator('[data-testid="sortable-block"]').filter({ hasText: TITLE })

async function seedRepeating(page: Page, todo: string): Promise<string> {
  const [task] = (await seedSearchBlocks(page, [
    { content: TITLE, todo, due: 0, props: { repeat: '+1d' } },
  ])) as [string]
  return task
}

const stateOf = async (page: Page, blockId: string) =>
  (await ipc<{ todo_state: string | null }>(page, 'get_block', { blockId })).todo_state

test.describe('with a mouse @editor @journal', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('skipping an occurrence makes the next one, and one undo takes both back', async ({
    page,
  }) => {
    const task = await seedRepeating(page, 'TODO')
    await openPage(page, 'Projects')

    await focusBlockById(page, task)
    await runSlashCommand(page, 'cancelled', 'CANCELLED — Mark as cancelled')
    await question(page).getByRole('button', { name: 'Skip this occurrence' }).click()

    await expect(rows(page)).toHaveCount(2)
    await expect.poll(() => stateOf(page, task)).toBe('CANCELLED')

    // The closed question gives the focus back to the block it was asked from.
    await expect(
      page.locator('[data-testid="block-editor"] [contenteditable="true"]'),
    ).toBeFocused()
    await blurEditors(page)
    await page.keyboard.press('Control+z')
    await expect(rows(page)).toHaveCount(1)
    await expect.poll(() => stateOf(page, task)).toBe('TODO')
    await reopenPage(page, 'Projects')
    await expect(rows(page)).toHaveCount(1)
  })

  test('ending the series of a completed task takes its next occurrence away', async ({ page }) => {
    const task = await seedRepeating(page, 'DOING')
    await openPage(page, 'Projects')
    const marker = blockRow(page, task).getByTestId('task-marker')
    await marker.click()
    await expect(rows(page)).toHaveCount(2)

    await marker.click({ button: 'right' })
    await stateMenu(page).getByRole('button', { name: 'CANCELLED' }).click()
    await question(page).getByRole('button', { name: 'End the series' }).click()

    await expect(rows(page)).toHaveCount(1)
    await reopenPage(page, 'Projects')
    await expect(rows(page)).toHaveCount(1)
    expect(await stateOf(page, task)).toBe('CANCELLED')
  })
})

test.describe('by touch @editor @mobile', () => {
  test.use({
    viewport: iPhone13.viewport,
    userAgent: iPhone13.userAgent,
    deviceScaleFactor: iPhone13.deviceScaleFactor,
    isMobile: iPhone13.isMobile,
    hasTouch: iPhone13.hasTouch,
  })

  test('keeping the task changes nothing, and it can still be cancelled', async ({ page }) => {
    await waitForBoot(page)
    const task = await seedRepeating(page, 'DOING')
    await openPageMobile(page, 'Projects')
    const marker = blockRow(page, task).getByTestId('task-marker')
    await marker.tap()
    await expect(rows(page)).toHaveCount(2)

    const cancel = async () => {
      await touchLongPress(page, `[data-block-id="${task}"] [data-testid="task-marker"]`)
      await stateMenu(page).getByRole('button', { name: 'CANCELLED' }).tap()
    }
    await cancel()
    await question(page).getByRole('button', { name: 'Keep the task' }).tap()
    await expect(question(page)).toBeHidden()
    await expect(blockRow(page, task).getByTestId('task-checkbox-done')).toHaveCount(1)
    expect(await stateOf(page, task)).toBe('DONE')

    await cancel()
    await question(page).getByRole('button', { name: 'End the series' }).tap()
    await expect(rows(page)).toHaveCount(1)
    expect(await stateOf(page, task)).toBe('CANCELLED')
  })
})
