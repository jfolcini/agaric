/**
 * A task's checkbox ticks and unticks with a click, and a right-click, a hold
 * or Shift+F10 on it opens the menu of all four states: in the Blocks view, the
 * Page view and a list row. Ctrl+Enter keeps the full cycle.
 */

import { devices, type Locator, type Page } from '@playwright/test'

import { blockRow, stateMenu } from './domain'
import {
  expect,
  focusBlockById,
  ipc,
  navigateToView,
  openPage,
  openPageMobile,
  runAxe,
  seedSearchBlocks,
  test,
  touchLongPress,
  waitForBoot,
} from './helpers'
import { modeSwitch, PAGE_EDITOR } from './page-mode'

const TASK = 'Repot the basil'
const iPhone13 = devices['iPhone 13']

const stateOf = async (page: Page, blockId: string) =>
  (await ipc<{ todo_state: string | null }>(page, 'get_block', { blockId })).todo_state

const seedTask = async (page: Page): Promise<string> =>
  (await seedSearchBlocks(page, [{ content: TASK, todo: 'TODO', due: 0 }]))[0] as string

/** The checkbox of block `id` in the view `mode` shows, with the caret in its text. */
async function openTask(page: Page, id: string, mode: 'Blocks' | 'Page'): Promise<Locator> {
  await openPage(page, 'Projects')
  if (mode === 'Blocks') {
    await focusBlockById(page, id)
    return blockRow(page, id).getByTestId('task-marker')
  }
  await modeSwitch(page, 'Page').click()
  const block = page.locator(`${PAGE_EDITOR} [data-page-block-id="${id}"]`)
  await block.getByText(TASK).click()
  return block.getByTestId('task-marker')
}

const blockMenu = (page: Page) => page.getByRole('menu', { name: 'Block actions' })

for (const mode of ['Blocks', 'Page'] as const) {
  test.describe(`${mode} view @editor`, () => {
    test.beforeEach(async ({ page }) => {
      await waitForBoot(page)
    })

    test('a click ticks and unticks, the menu sets any state, and Ctrl+Enter still cycles', async ({
      page,
    }) => {
      const id = await seedTask(page)
      const marker = await openTask(page, id, mode)
      const reads = async (state: string) => {
        await expect(marker).toHaveAttribute('aria-label', new RegExp(`^Task: ${state}\\.`))
        await expect.poll(() => stateOf(page, id)).toBe(state)
      }

      await marker.click()
      await reads('DONE')
      await marker.click()
      await reads('TODO')

      await marker.click({ button: 'right' })
      await expect(stateMenu(page).getByRole('button')).toHaveText([
        'TODO',
        'DOING',
        'DONE',
        'CANCELLED',
      ])
      await expect(blockMenu(page)).toHaveCount(0)
      await stateMenu(page).getByRole('button', { name: 'CANCELLED' }).click()
      await expect(stateMenu(page)).toHaveCount(0)
      await reads('CANCELLED')
      await marker.click()
      await reads('TODO')

      // The caret never left the block, so the key and the text go to it.
      for (const state of ['DOING', 'DONE', 'CANCELLED']) {
        await page.keyboard.press('Control+Enter')
        await reads(state)
      }
      await page.keyboard.press('Control+Enter')
      await expect(marker).toHaveCount(0)
      await expect.poll(() => stateOf(page, id)).toBe(null)
    })

    test('Shift+F10 on the focused checkbox opens its menu, and Escape goes back to it', async ({
      page,
    }) => {
      const marker = await openTask(page, await seedTask(page), mode)
      await marker.focus()
      await page.keyboard.press('Shift+F10')
      await expect(stateMenu(page)).toBeVisible()
      await expect(blockMenu(page)).toHaveCount(0)
      expect((await runAxe(page, '[role="dialog"]')).violations).toEqual([])

      await page.keyboard.press('Escape')
      await expect(stateMenu(page)).toHaveCount(0)
      await expect(marker).toBeFocused()
    })
  })
}

test('a right-click on a list row’s checkbox opens the state menu alone @journal', async ({
  page,
}) => {
  await waitForBoot(page)
  const id = await seedTask(page)
  await navigateToView(page, 'Pages')
  await navigateToView(page, 'Journal')
  const row = page.getByTestId('due-panel-item').filter({ hasText: TASK })
  await row.getByTestId('task-marker').click({ button: 'right' })
  await expect(page.getByRole('menuitem', { name: 'Open in new tab' })).toHaveCount(0)
  await stateMenu(page).getByRole('button', { name: 'DOING' }).click()

  await expect(row.getByTestId('task-checkbox-doing')).toBeVisible()
  expect(await stateOf(page, id)).toBe('DOING')
})

test.describe('by touch @editor @mobile', () => {
  test.use({
    viewport: iPhone13.viewport,
    userAgent: iPhone13.userAgent,
    deviceScaleFactor: iPhone13.deviceScaleFactor,
    isMobile: iPhone13.isMobile,
    hasTouch: iPhone13.hasTouch,
  })

  test('a hold on the checkbox opens the menu as a sheet, and its release ticks nothing', async ({
    page,
  }) => {
    await waitForBoot(page)
    const id = await seedTask(page)
    await openPageMobile(page, 'Projects')
    const marker = blockRow(page, id).getByTestId('task-marker')

    const held = `[data-block-id="${id}"] [data-testid="task-marker"]`
    await touchLongPress(page, held)
    await expect(stateMenu(page)).toHaveAttribute('data-slot', 'sheet-content')
    await expect(blockMenu(page)).toHaveCount(0)
    expect(await stateOf(page, id)).toBe('TODO')

    // The scrim closes it, and the tap is not the row's.
    await page.touchscreen.tap(100, 150)
    await expect(stateMenu(page)).toHaveCount(0)
    expect(await stateOf(page, id)).toBe('TODO')

    await touchLongPress(page, held)
    await stateMenu(page).getByRole('button', { name: 'DOING' }).tap()
    await expect(marker.getByTestId('task-checkbox-doing')).toBeVisible()

    await marker.tap()
    await expect(marker.getByTestId('task-checkbox-done')).toBeVisible()
    expect(await stateOf(page, id)).toBe('DONE')
  })
})
