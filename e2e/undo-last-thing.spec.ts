// @real-backend
/**
 * Outside text, Ctrl+Z takes back the newest thing done since this screen came up, whichever page
 * it was written on, and Ctrl+Y the newest one taken back (#8019).
 *
 * On `REAL_BACKEND_SPECS`: each step reads back what the backend holds, and the
 * lists show what the materializer has indexed.
 */

import type { Locator, Page } from '@playwright/test'

import type { BlockRow } from '../src/lib/bindings'
import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  carryOver,
  centerOf,
  dndClickGuardLifted,
  expect,
  focusBlockById,
  ipc,
  navigateToView,
  renderedFrame,
  replaceEditorText,
  saveBlock,
  seedSearchBlocks,
  settleBackend,
  test,
  waitForBoot,
} from './helpers'

const TASK = 'Water the ferns'
const OTHER = 'Turn the ferns'

const blockOf = (page: Page, blockId: string) => ipc<BlockRow>(page, 'get_block', { blockId })
const stateOf = async (page: Page, blockId: string) => (await blockOf(page, blockId)).todo_state
const textOf = async (page: Page, blockId: string) => (await blockOf(page, blockId)).content
const toast = (page: Page, text: string | RegExp): Locator =>
  page.locator('[data-sonner-toast]').filter({ hasText: text })

test.beforeEach(async ({ page }) => {
  await waitForBoot(page)
})

const states = (page: Page, ids: string[]) => async () =>
  await Promise.all(ids.map((id) => stateOf(page, id)))

/** Two tasks due today, on two pages, neither of them a day's. */
async function seedTwo(page: Page): Promise<[string, string]> {
  const ids = await seedSearchBlocks(page, [
    { content: TASK, todo: 'TODO', due: 0 },
    { content: OTHER, todo: 'TODO', due: 0, parentId: SEED_IDS.PAGE_QUICK_NOTES },
  ])
  await settleBackend(page)
  return ids as [string, string]
}

const agendaRow = (page: Page) => (text: string) =>
  page.getByTestId('agenda-results-item').filter({ hasText: text })

test('two ticks in the Agenda come back newest first, and are redone in their order @journal', async ({
  page,
}) => {
  const read = states(page, await seedTwo(page))
  await navigateToView(page, 'Agenda')
  const row = agendaRow(page)
  for (const text of [TASK, OTHER]) {
    await row(text).getByTestId('task-marker').click()
    await expect(row(text).getByTestId('task-checkbox-done')).toBeVisible()
  }
  // Ticked rows stay a while after the last press: one wait for both.
  for (const text of [TASK, OTHER]) await expect(row(text)).toHaveCount(0)

  await page.keyboard.press('Control+z')
  await expect.poll(read).toEqual(['DONE', 'TODO'])
  await expect(row(OTHER)).toBeVisible()
  await expect(toast(page, `“${OTHER}”`).getByRole('button', { name: 'Redo' })).toBeVisible()
  await page.keyboard.press('Control+z')
  await expect.poll(read).toEqual(['TODO', 'TODO'])
  await expect(row(TASK)).toBeVisible()

  await page.keyboard.press('Control+y')
  await expect.poll(read).toEqual(['DONE', 'TODO'])
  await page.keyboard.press('Control+y')
  await expect.poll(read).toEqual(['DONE', 'DONE'])
  // Pressed at once: the second waits for the first to know what is newest.
  await page.keyboard.press('Control+z')
  await page.keyboard.press('Control+z')
  await expect.poll(read).toEqual(['TODO', 'TODO'])
})

test('what an earlier view did stays: the next one has nothing to undo @journal', async ({
  page,
}) => {
  const read = states(page, await seedTwo(page))
  await navigateToView(page, 'Agenda')
  const row = agendaRow(page)
  await row(TASK).getByTestId('task-marker').click()
  await expect(row(TASK)).toHaveCount(0)
  await page.keyboard.press('Control+z')
  await expect.poll(read).toEqual(['TODO', 'TODO'])
  await page.keyboard.press('Control+y')
  await expect.poll(read).toEqual(['DONE', 'TODO'])
  // A step belongs to the view its answer finds.
  await settleBackend(page)
  await page.getByRole('tab', { name: 'Daily view' }).click()
  await page.getByRole('tab', { name: 'Agenda view' }).click()
  await expect(row(OTHER)).toBeVisible()
  await page.keyboard.press('Control+z')
  await expect(toast(page, 'Nothing to undo or redo in this view.')).toBeVisible()
  expect(await read()).toEqual(['DONE', 'TODO'])
})

test('a task ticked on today comes back before the words typed there @journal @editor', async ({
  page,
}) => {
  const [id] = await seedTwo(page)
  await navigateToView(page, 'Pages')
  await navigateToView(page, 'Journal')
  const day = SEED_IDS.BLOCK_DAILY_1
  await focusBlockById(page, day)
  await replaceEditorText(page, 'Typed before')
  await saveBlock(page, 'Escape')
  await expect.poll(() => textOf(page, day)).toBe('Typed before')
  const due = page.getByTestId('due-panel-item').filter({ hasText: TASK })
  await due.getByTestId('task-marker').click()
  await expect(due).toHaveCount(0)
  await focusBlockById(page, day)
  await page.keyboard.press('End')
  await page.keyboard.type(' and after')
  await saveBlock(page, 'Escape')
  await expect.poll(() => textOf(page, day)).toBe('Typed before and after')

  const read = async () => [await textOf(page, day), await stateOf(page, id)]
  const steps = [
    ['Typed before', 'DONE'],
    ['Typed before', 'TODO'],
    ['Morning standup notes go here', 'TODO'],
  ]
  for (const step of steps) {
    await page.keyboard.press('Control+z')
    await expect.poll(read).toEqual(step)
  }
  for (const step of [steps[1], steps[0], ['Typed before and after', 'DONE']]) {
    await page.keyboard.press('Control+y')
    await expect.poll(read).toEqual(step)
  }
})

test('words typed on today go first when Ctrl+Z follows Escape at once @journal @editor', async ({
  page,
}) => {
  const [id] = await seedTwo(page)
  await navigateToView(page, 'Pages')
  await navigateToView(page, 'Journal')
  const due = page.getByTestId('due-panel-item').filter({ hasText: TASK })
  await due.getByTestId('task-marker').click()
  await expect(due).toHaveCount(0)
  const day = SEED_IDS.BLOCK_DAILY_1
  await page.locator(`li[data-block-id="${day}"]`).scrollIntoViewIfNeeded()
  await focusBlockById(page, day)
  await replaceEditorText(page, 'Typed after the tick')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Control+z')
  await expect(toast(page, 'Undid edit')).toBeVisible()
  expect([await textOf(page, day), await stateOf(page, id)]).toEqual([
    'Morning standup notes go here',
    'DONE',
  ])
})

test.describe('with room for columns @journal', () => {
  test.use({ viewport: { width: 1680, height: 1200 } })

  test('a tick in Week and a date given in Month come back', async ({ page }) => {
    // A day of this month away from today, whose cell the seed's tasks fill.
    const today = new Date().getDate()
    const free = Math.abs(15 - today) > 5 ? 15 : 6
    await seedTwo(page)
    const [visa] = (await seedSearchBlocks(page, [
      { content: 'Renew the visa', todo: 'TODO', due: free - today },
    ])) as [string]
    await settleBackend(page)
    await navigateToView(page, 'Journal')
    await page.getByRole('tab', { name: 'Weekly view' }).click()
    const row = page.getByTestId('day-task').filter({ hasText: TASK })
    await row.getByTestId('task-marker').click()
    await expect(row).toHaveCount(0)
    await page.keyboard.press('Control+z')
    await expect(row).toBeVisible()

    await page.getByRole('tab', { name: 'Monthly view' }).click()
    const due = async () => (await blockOf(page, visa)).due_date
    const before = (await due()) as string
    const cell = (date: string) => page.locator(`[role="gridcell"][data-date="${date}"]`)
    const after = before.replace(/..$/, String(free + 2).padStart(2, '0'))
    const from = await centerOf(cell(before).getByText('Renew the visa'), 'the task')
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    await carryOver(from, cell(after), (x, y) => page.mouse.move(x, y))
    await renderedFrame(page)
    await page.mouse.up()
    await dndClickGuardLifted(page)
    await expect(cell(after)).toContainText('Renew the visa')
    await page.keyboard.press('Control+z')
    await expect(cell(before)).toContainText('Renew the visa')
    expect(await due()).toBe(before)
  })
})

test('a value set in a tag’s table comes back, not the sort made before it @pages', async ({
  page,
}) => {
  const scope = { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL }
  const { id: tagId } = await ipc<BlockRow>(page, 'create_block', {
    blockType: 'tag',
    content: 'shelf',
    parentId: null,
    index: null,
    scope,
    blockId: null,
  })
  const spaceId = SEED_IDS.SPACE_PERSONAL
  await ipc(page, 'create_property_def', {
    spaceId,
    key: 'stars',
    valueType: 'number',
    options: null,
    multiple: false,
  })
  const none = {
    value_text: null,
    value_num: null,
    value_date: null,
    value_ref: null,
    value_bool: null,
  }
  const set = (blockId: string, key: string, value: object) =>
    ipc(page, 'set_property', { blockId, key, value: { ...none, ...value } })
  await set(tagId, 'tag_properties', { value_list: ['stars'] })
  const dune = await ipc<string>(page, 'create_page_in_space', {
    parentId: null,
    content: 'Dune',
    spaceId,
  })
  await ipc(page, 'add_tag', { blockId: dune, tagId })
  await set(dune, 'stars', { value_num: 5 })
  const stars = async () =>
    (
      await ipc<{ key: string; value_num: number | null }[]>(page, 'get_properties', {
        blockId: dune,
      })
    ).find((row) => row.key === 'stars')?.value_num
  await navigateToView(page, 'Tags')
  await page.getByTestId('tag-item-shelf').click()
  const table = page.getByTestId('tagged-table')

  await table.getByRole('button', { name: /Sort by Stars/ }).click()
  await expect(table.locator('th[aria-sort="ascending"]')).toHaveCount(1)
  // The steps stand in the order of their answers.
  await settleBackend(page)
  await table.getByRole('button', { name: /^Edit Stars/ }).click()
  await page.keyboard.press('Control+a')
  await page.keyboard.type('3')
  await page.keyboard.press('Enter')
  await expect.poll(stars).toBe(3)
  await expect(table.getByRole('button', { name: /^Edit Stars/ })).toBeFocused()

  await page.keyboard.press('Control+z')
  await expect.poll(stars).toBe(5)
  await expect(table.getByRole('button', { name: /^Edit Stars/ })).toContainText('5')
  await expect(table.locator('th[aria-sort="ascending"]')).toHaveCount(1)
  await page.keyboard.press('Control+z')
  await expect(table.locator('th[aria-sort="ascending"]')).toHaveCount(0)
  await page.keyboard.press('Control+y')
  await page.keyboard.press('Control+y')
  await expect.poll(stars).toBe(3)
})
