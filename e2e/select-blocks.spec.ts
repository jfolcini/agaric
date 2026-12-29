// @real-backend
import type { Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  activePopover,
  expect,
  focusBlockById,
  ipc,
  navigateToView,
  openPage,
  selectedCheckboxes,
  settleBackend,
  test,
  waitForBoot,
} from './helpers'
import { PAGE_EDITOR, modeSwitch } from './page-mode'

/**
 * Several blocks changed at once from the bar of a selection: the selection
 * outlives a change, so a second one needs no second selection. A date is in
 * `agenda_cache`, which the real backend rebuilds in the background, so one that
 * saved but never reached its day shows only on the bridge.
 */

const PAGE = 'Getting Started'
const { BLOCK_GS_1: GS_1, BLOCK_GS_2: GS_2, BLOCK_GS_3: GS_3, TAG_WORK, TAG_PERSONAL } = SEED_IDS

const row = (page: Page, id: string) =>
  page.locator(`[data-testid="sortable-block"][data-block-id="${id}"]`)

const tagsOf = (page: Page, ids: string[]) =>
  Promise.all(ids.map((blockId) => ipc<string[]>(page, 'list_tags_for_block', { blockId })))

test.describe('Selected blocks @editor @journal @pages', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await openPage(page, PAGE)
    for (const id of [GS_1, GS_3])
      await row(page, id)
        .getByTestId('block-static')
        .click({ modifiers: ['Control'], position: { x: 6, y: 6 } })
    await expect(page.getByTestId('batch-toolbar')).toContainText('2 selected')
  })

  test('a date on two of them lists both under that day', async ({ page }) => {
    const bar = page.getByTestId('batch-toolbar')
    await bar.getByRole('button', { name: 'Date', exact: true }).click()
    const picker = page.getByTestId('date-picker-popup')
    await picker.getByRole('textbox').fill('tomorrow')
    await page.keyboard.press('Enter')
    await expect(picker).toBeHidden()
    for (const id of [GS_1, GS_3])
      await expect(row(page, id).locator('.due-date-chip')).toBeVisible()
    await expect(bar).toContainText('2 selected')
    await settleBackend(page)

    await navigateToView(page, 'Journal')
    await page.getByRole('button', { name: 'Next day' }).click()
    const due = page.getByTestId('due-panel')
    for (const id of [GS_1, GS_3])
      await expect(due.locator(`[id="block-item-${id}"]`)).toBeVisible()
    await expect(due.locator(`[id="block-item-${GS_2}"]`)).toHaveCount(0)
  })

  test('a tag goes on both, and its Undo takes it off both', async ({ page }) => {
    await page
      .getByTestId('batch-toolbar')
      .getByRole('button', { name: 'Tag', exact: true })
      .click()
    await activePopover(page).getByRole('combobox').fill('work')
    await activePopover(page).getByRole('option', { name: /^work/ }).click()
    const toast = page.locator('[data-sonner-toast]', { hasText: '2 blocks are tagged #work' })
    await expect(toast).toBeVisible()
    expect(await tagsOf(page, [GS_1, GS_3])).toEqual([[TAG_WORK], [TAG_WORK]])

    await toast.getByRole('button', { name: 'Undo' }).click()
    await expect.poll(() => tagsOf(page, [GS_1, GS_3])).toEqual([[], []])
  })

  test('a tag shows on their rows, and one taken off there stays off', async ({ page }) => {
    await page
      .getByTestId('batch-toolbar')
      .getByRole('button', { name: 'Tag', exact: true })
      .click()
    await activePopover(page).getByRole('combobox').fill('work')
    await activePopover(page).getByRole('option', { name: /^work/ }).click()
    const chip = (id: string) => row(page, id).getByRole('button', { name: 'work', exact: true })
    for (const id of [GS_1, GS_3]) await expect(chip(id)).toBeVisible()
    await expect(chip(GS_2)).toHaveCount(0)

    await row(page, GS_1).getByRole('button', { name: 'Remove tag work' }).click()
    await expect(chip(GS_1)).toHaveCount(0)
    await settleBackend(page)

    await navigateToView(page, 'Journal')
    await openPage(page, PAGE)
    await expect(chip(GS_3)).toBeVisible()
    await expect(chip(GS_1)).toHaveCount(0)
    expect(await tagsOf(page, [GS_1, GS_3])).toEqual([[], [TAG_WORK]])

    await modeSwitch(page, 'Page').click()
    const inPageMode = page.locator(PAGE_EDITOR).getByRole('button', { name: 'Remove tag work' })
    await expect(inPageMode).toHaveCount(1)
    await inPageMode.click()
    await expect(inPageMode).toHaveCount(0)
    await expect.poll(() => tagsOf(page, [GS_1, GS_3])).toEqual([[], []])
  })

  test('a tag taken off with the keyboard passes the focus on, to the row at the last', async ({
    page,
  }) => {
    for (const tagId of [TAG_WORK, TAG_PERSONAL])
      await ipc(page, 'add_tag', { blockId: GS_1, tagId })
    const removes = row(page, GS_1).getByRole('button', { name: /^Remove tag / })
    await expect(removes).toHaveCount(2)
    await removes.first().focus()
    await page.keyboard.press('Enter')
    await expect(removes).toHaveCount(1)
    await expect(removes).toBeFocused()
    await page.keyboard.press('Delete')
    await expect(removes).toHaveCount(0)
    await expect(row(page, GS_1).locator('xpath=ancestor-or-self::li[1]')).toBeFocused()
    expect(await tagsOf(page, [GS_1])).toEqual([[]])
  })

  test('a tag taken off a block while writing in it leaves the caret there', async ({ page }) => {
    await ipc(page, 'add_tag', { blockId: GS_1, tagId: TAG_WORK })
    const editor = await focusBlockById(page, GS_1)
    await page.keyboard.press('End')
    await page.keyboard.type(' before')
    const remove = row(page, GS_1).getByRole('button', { name: 'Remove tag work' })
    await remove.click()
    await expect(remove).toHaveCount(0)
    await page.keyboard.type(' after')
    await expect(editor).toHaveText(/ before after$/)
    await page.keyboard.press('Escape')
    await expect
      .poll(
        async () => (await ipc<{ content: string }>(page, 'get_block', { blockId: GS_1 })).content,
      )
      .toMatch(/ before after$/)
    expect(await tagsOf(page, [GS_1])).toEqual([[]])
  })

  test('a click on a menu keeps the selection, and one beside the blocks ends it', async ({
    page,
  }) => {
    const bar = page.getByTestId('batch-toolbar')
    await bar.getByRole('button', { name: 'State', exact: true }).click()
    await expect(activePopover(page)).toBeVisible()
    // Outside the menu: it closes, and that is all.
    await page.mouse.click(700, 700)
    await expect(activePopover(page)).toHaveCount(0)
    await expect(bar).toContainText('2 selected')

    const box = await row(page, GS_2).boundingBox()
    if (box === null) throw new Error('the block has no layout box')
    // In the margin beside the blocks.
    await page.mouse.click(box.x - 100, box.y + box.height / 2)
    await expect(bar).toHaveCount(0)
    await expect(selectedCheckboxes(page)).toHaveCount(0)
  })
})
