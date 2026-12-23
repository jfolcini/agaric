/**
 * A task's checkbox outside its page: in the Tasks panel, the Agenda, Completed,
 * a tag's page, a query's list and table, and on a board card. A click ticks it, the menu
 * sets any state, and the toast that names the task takes the change back.
 *
 * On `REAL_BACKEND_SPECS`: completing a repeating task writes its next occurrence
 * too, and the panels list what the materializer has indexed.
 */

import type { Locator, Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import { stateMenu } from './domain'
import {
  chooseSelectOption,
  expect,
  focusBlock,
  ipc,
  navigateToView,
  openPage,
  reopenPage,
  saveBlock,
  seedSearchBlocks,
  settleBackend,
  test,
  waitForBoot,
} from './helpers'

const TASK = 'Water the ferns'

const stateOf = async (page: Page, blockId: string) =>
  (await ipc<{ todo_state: string | null }>(page, 'get_block', { blockId })).todo_state

const toast = (page: Page, text: string): Locator =>
  page.locator('[data-sonner-toast]').filter({ hasText: text })
const undo = (page: Page, text: string) =>
  toast(page, text).getByRole('button', { name: 'Undo', exact: true }).click()

/** The journal's day, read afresh. */
async function openToday(page: Page): Promise<void> {
  await settleBackend(page)
  await navigateToView(page, 'Pages')
  await navigateToView(page, 'Journal')
}

const dueRows = (page: Page) => page.getByTestId('due-panel-item').filter({ hasText: TASK })
const doneRows = (page: Page) => page.locator('.done-panel-item').filter({ hasText: TASK })

test.beforeEach(async ({ page }) => {
  await waitForBoot(page)
})

test('ticking a repeating task in the Tasks panel makes its next occurrence, and Undo takes back both @journal @pages', async ({
  page,
}) => {
  const [id] = (await seedSearchBlocks(page, [
    { content: TASK, todo: 'TODO', due: 0, props: { repeat: '+1w' } },
  ])) as [string]
  const onPage = page.getByTestId('sortable-block').filter({ hasText: TASK })

  await openToday(page)
  await dueRows(page).getByTestId('task-marker').click()
  await expect(doneRows(page).getByTestId('task-checkbox-done')).toHaveCount(1)
  await undo(page, `Done: “${TASK}”`)
  await expect(doneRows(page)).toHaveCount(0)
  await expect(dueRows(page).getByTestId('task-checkbox-todo')).toHaveCount(1)
  await openPage(page, 'Projects')
  await expect(onPage).toHaveCount(1)
  expect(await stateOf(page, id)).toBe('TODO')

  await openToday(page)
  await dueRows(page).getByTestId('task-marker').click()
  await expect(toast(page, `Done: “${TASK}”`)).toBeVisible()
  await openPage(page, 'Projects')
  await expect(onPage.getByTestId('task-marker')).toHaveCount(2)
  await expect(onPage.getByTestId('task-checkbox-done')).toHaveCount(1)
  await settleBackend(page)
  await navigateToView(page, 'Agenda')
  const agenda = page.getByTestId('agenda-results-item').filter({ hasText: TASK })
  await expect(agenda.getByTestId('task-checkbox-todo')).toHaveCount(1)

  // Completed ticks it off again: the task opens, and its next occurrence stays.
  await openToday(page)
  await doneRows(page).getByTestId('task-marker').click()
  await expect(toast(page, `Open again: “${TASK}”`)).toBeVisible()
  await expect(doneRows(page)).toHaveCount(0)
  await openPage(page, 'Projects')
  await expect(onPage.getByTestId('task-checkbox-todo')).toHaveCount(2)
})

test('a row that leaves its list hands the focus to the next: Agenda, Completed, a query @journal @search', async ({
  page,
}) => {
  await seedSearchBlocks(
    page,
    ['Water the ferns', 'Turn the ferns', 'Mist the ferns'].map((content) => ({
      content,
      todo: 'TODO',
      due: 0,
      props: { context: 'fern-care' },
    })),
  )
  /** By keyboard, from the first row on: two tasks leave, and the focus stays in the list. */
  const tickTwo = async (rows: Locator) => {
    await expect(rows).toHaveCount(3)
    await rows.first().focus()
    for (const left of [2, 1]) {
      await page.keyboard.press('Tab')
      await page.keyboard.press('Space')
      await expect(rows).toHaveCount(left)
      await expect(rows.first()).toBeFocused()
    }
    await rows.first().getByTestId('task-marker').click()
    await expect(rows).toHaveCount(0)
  }

  await openToday(page)
  await navigateToView(page, 'Agenda')
  await tickTwo(page.getByTestId('agenda-results-item').filter({ hasText: 'the ferns' }))
  await openToday(page)
  await tickTwo(page.locator('.done-panel-item').filter({ hasText: 'the ferns' }))

  await openPage(page, 'Getting Started')
  await focusBlock(page)
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.type('{{query state:TODO prop:context=fern-care}}', { delay: 20 })
  await saveBlock(page)
  await tickTwo(page.getByTestId('query-result-item'))
})

test('a double-click ticks a task once, and Undo takes it back @journal', async ({ page }) => {
  const [id] = (await seedSearchBlocks(page, [{ content: TASK, todo: 'TODO', due: 0 }])) as [string]
  await settleBackend(page)
  await navigateToView(page, 'Agenda')
  const row = page.getByTestId('agenda-results-item').filter({ hasText: TASK })

  await row.getByTestId('task-marker').dblclick()
  await expect.poll(() => stateOf(page, id)).toBe('DONE')
  await expect(toast(page, `Done: “${TASK}”`)).toHaveCount(1)
  await undo(page, `Done: “${TASK}”`)
  await expect(row.getByTestId('task-checkbox-todo')).toHaveCount(1)
  expect(await stateOf(page, id)).toBe('TODO')
})

test('a task on its tag’s page ticks there, and Undo takes it back @pages', async ({ page }) => {
  const [id] = (await seedSearchBlocks(page, [
    { content: TASK, todo: 'TODO', tagIds: [SEED_IDS.TAG_IDEA] },
  ])) as [string]
  await navigateToView(page, 'Tags')
  await page.getByTestId('tag-item-idea').click()
  const row = page.getByTestId('tagged-content').getByRole('listitem').filter({ hasText: TASK })

  await row.getByTestId('task-marker').click()
  await expect(row.getByTestId('task-checkbox-done')).toHaveCount(1)
  expect(await stateOf(page, id)).toBe('DONE')
  await undo(page, `Done: “${TASK}”`)
  await expect(row.getByTestId('task-checkbox-todo')).toHaveCount(1)
  expect(await stateOf(page, id)).toBe('TODO')
})

test('a task of the day ticked in Week’s columns is ticked in the side pane, and Undo takes it back @journal @sidepane', async ({
  page,
}) => {
  await page.setViewportSize({ width: 2600, height: 1000 })
  const [id, link] = (await seedSearchBlocks(page, [
    { content: TASK, todo: 'TODO', due: 0, parentId: SEED_IDS.PAGE_DAILY },
    { content: `See [[${SEED_IDS.PAGE_DAILY}]]` },
  ])) as [string, string]
  await openPage(page, 'Projects')
  await page
    .locator(`[data-testid="sortable-block"][data-block-id="${link}"] [data-type="block-link"]`)
    .click({ modifiers: ['Shift'] })
  const inPane = page
    .getByRole('complementary', { name: /^Side pane: / })
    .locator(`[data-embed-block-id="${id}"]`)
  await navigateToView(page, 'Journal')
  await page.getByRole('tab', { name: 'Weekly view' }).click()
  const row = page.locator('[data-week-columns]').getByTestId('day-task').filter({ hasText: TASK })

  await row.getByTestId('task-marker').click()
  await expect(inPane.getByTestId('task-checkbox-done')).toHaveCount(1)
  await undo(page, `Done: “${TASK}”`)
  await expect(inPane.getByTestId('task-checkbox-todo')).toHaveCount(1)
  await expect(row).toHaveCount(1)
  expect(await stateOf(page, id)).toBe('TODO')
})

test('a query row of a task on the same page is one step of that page’s undo @search @editor', async ({
  page,
}) => {
  const [id] = (await seedSearchBlocks(page, [
    { content: TASK, todo: 'DOING', props: { context: 'fern-care' } },
    { content: '{{query type:property key:context value:fern-care}}' },
  ])) as [string]
  await openPage(page, 'Projects')
  const block = page.locator(`[data-testid="sortable-block"][data-block-id="${id}"]`)
  const row = page.getByTestId('query-result-item').filter({ hasText: TASK })

  await row.getByTestId('task-marker').click()
  await expect(block.getByTestId('task-checkbox-done')).toHaveCount(1)
  await page.keyboard.press('Control+z')
  await expect(block.getByTestId('task-checkbox-doing')).toHaveCount(1)
  await expect(row.getByTestId('task-checkbox-doing')).toHaveCount(1)
  await expect.poll(() => stateOf(page, id)).toBe('DOING')
})

test('a query list row ticks by keyboard, its table by mouse, and the menu names the state @search @editor', async ({
  page,
}) => {
  const [id] = (await seedSearchBlocks(page, [
    { content: TASK, todo: 'TODO', props: { project: 'alpha' } },
  ])) as [string]
  const query = async (text: string) => {
    await openPage(page, 'Getting Started')
    await focusBlock(page)
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.type(text, { delay: 20 })
    await saveBlock(page)
  }
  const reads = async (row: Locator, state: string) => {
    await expect(row.getByTestId(`task-checkbox-${state.toLowerCase()}`)).toBeVisible()
    await expect.poll(() => stateOf(page, id)).toBe(state)
  }

  await query('{{query type:property key:project}}')
  const rows = page.getByTestId('query-result-item')
  const row = rows.filter({ hasText: TASK })
  await rows.first().focus()
  while (!(await row.evaluate((el) => el === document.activeElement))) {
    await page.keyboard.press('ArrowDown')
  }
  await page.keyboard.press('Tab')
  await expect(row.getByTestId('task-marker')).toBeFocused()
  await page.keyboard.press('Space')
  await reads(row, 'DONE')
  await undo(page, `Done: “${TASK}”`)
  await reads(row, 'TODO')

  await query('{{query type:property key:project table:true}}')
  const tableRow = page.getByTestId('query-result').getByRole('row').filter({ hasText: TASK })
  await tableRow.getByTestId('task-marker').click({ button: 'right' })
  await stateMenu(page).getByRole('button', { name: 'DOING' }).click()
  await expect(toast(page, `${TASK}: DOING`)).toBeVisible()
  await reads(tableRow, 'DOING')

  await reopenPage(page, 'Getting Started')
  await reads(tableRow, 'DOING')
})

test('a board card’s checkbox moves it to the column of its state, and Undo brings it back @search', async ({
  page,
}) => {
  const [id] = (await seedSearchBlocks(page, [{ content: TASK, todo: 'TODO' }])) as [string]
  await navigateToView(page, 'Advanced query')
  await chooseSelectOption(page, 'Group by', 'State')
  await page.getByRole('radio', { name: 'Board' }).click()
  const card = (column: string) =>
    page
      .getByRole('region', { name: column, exact: true })
      .getByRole('listitem')
      .filter({ hasText: TASK })

  await card('TODO').getByTestId('task-marker').click()
  await expect(card('DONE')).toHaveCount(1)
  await expect(card('TODO')).toHaveCount(0)
  expect(await stateOf(page, id)).toBe('DONE')
  // The card's buttons are gone from under the focus; its old column has it.
  await expect(page.getByRole('region', { name: 'TODO', exact: true })).toBeFocused()

  await undo(page, `Done: “${TASK}”`)
  await expect(card('TODO')).toHaveCount(1)
  await expect(card('DONE')).toHaveCount(0)
  expect(await stateOf(page, id)).toBe('TODO')
})

test('a query row in Page view ticks a task of the same page, and Undo takes it back @search @editor', async ({
  page,
}) => {
  const [id] = (await seedSearchBlocks(page, [
    { content: TASK, todo: 'TODO', props: { context: 'fern-care' } },
    { content: '{{query type:property key:context value:fern-care}}' },
  ])) as [string]
  await openPage(page, 'Projects')
  await page.getByRole('radio', { name: 'Page', exact: true }).click()
  const editor = page.locator('.page-editor')
  const block = editor.locator(`[data-page-block-id="${id}"]`)
  const row = editor.getByTestId('query-result-item').filter({ hasText: TASK })

  await row.getByTestId('task-marker').click()
  await expect(row.getByTestId('task-checkbox-done')).toBeVisible()
  await expect(block.getByTestId('task-checkbox-done')).toBeVisible()
  expect(await stateOf(page, id)).toBe('DONE')

  await undo(page, `Done: “${TASK}”`)
  await expect(row.getByTestId('task-checkbox-todo')).toBeVisible()
  await expect(block.getByTestId('task-checkbox-todo')).toBeVisible()
  expect(await stateOf(page, id)).toBe('TODO')
})
