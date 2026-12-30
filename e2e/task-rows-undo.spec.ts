// @real-backend
/**
 * What a task row changes outside its page, and its Undo. The checkbox: in the Tasks panel, the Agenda, Completed,
 * a tag's page, a query's list and table, and on a board card. A click ticks it, the menu
 * sets any state, and the toast that names the task takes the change back. The
 * row's menu and its chips change its date and its priority the same way.
 *
 * On `REAL_BACKEND_SPECS`: completing a repeating task writes its next occurrence
 * too, and the panels list what the materializer has indexed.
 */

import type { Locator, Page } from '@playwright/test'

import type { BlockRow } from '../src/lib/bindings'
import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import { stateMenu } from './domain'
import {
  activePopover,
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

const toast = (page: Page, text: string | RegExp): Locator =>
  page.locator('[data-sonner-toast]').filter({ hasText: text })
const undo = async (page: Page, text: string | RegExp): Promise<void> => {
  // The toasts lie in a stack, the newest over the others, until the pointer is on it.
  await page.locator('[data-sonner-toast][data-front="true"]').hover()
  await toast(page, text).getByRole('button', { name: 'Undo', exact: true }).click()
}

/** The journal's day, read afresh. */
async function openToday(page: Page): Promise<void> {
  await settleBackend(page)
  await navigateToView(page, 'Pages')
  await navigateToView(page, 'Journal')
}

const dueRows = (page: Page) => page.getByTestId('due-panel-item').filter({ hasText: TASK })
const doneRows = (page: Page) => page.locator('.done-panel-item').filter({ hasText: TASK })

test.beforeEach(async ({ page }) => {
  await page.clock.install()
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
  await undo(page, new RegExp(`Done: “${TASK}”. Next: `))
  await expect(doneRows(page)).toHaveCount(0)
  await expect(dueRows(page).getByTestId('task-checkbox-todo')).toHaveCount(1)
  await openPage(page, 'Projects')
  await expect(onPage).toHaveCount(1)
  expect(await stateOf(page, id)).toBe('TODO')
})

test('a repeating task ticked and opened again in the day’s panels keeps its next occurrence @journal @pages', async ({
  page,
}) => {
  await seedSearchBlocks(page, [{ content: TASK, todo: 'TODO', due: 0, props: { repeat: '+1w' } }])
  const onPage = page.getByTestId('sortable-block').filter({ hasText: TASK })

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

const ferns = (todo: string) =>
  ['Water the ferns', 'Turn the ferns', 'Mist the ferns'].map((content) => ({
    content,
    todo,
    due: 0,
    props: { context: 'fern-care' },
  }))

/** By keyboard, on the focused checkbox: the task leaves the list once its row has stood still. */
async function tickAway(page: Page, rows: Locator, left: number): Promise<void> {
  await page.keyboard.press('Space')
  await settleBackend(page)
  await page.clock.runFor(2000)
  await expect(rows).toHaveCount(left)
}

/** From the first row on: two tasks leave, and the focus stays in the list. */
async function tickTwo(page: Page, rows: Locator): Promise<void> {
  await expect(rows).toHaveCount(3)
  // A day keeps its lists hidden until its notes are drawn.
  await expect(rows.first()).toBeVisible()
  await rows.first().focus()
  for (const left of [2, 1]) {
    await page.keyboard.press('Tab')
    await tickAway(page, rows, left)
    await expect(rows.first()).toBeFocused()
  }
}

test('a row that leaves the Agenda hands the focus to the next @journal', async ({ page }) => {
  await seedSearchBlocks(page, ferns('TODO'))
  await navigateToView(page, 'Agenda')
  await tickTwo(page, page.getByTestId('agenda-results-item').filter({ hasText: 'the ferns' }))
})

test('a row that leaves Completed hands the focus to the next @journal', async ({ page }) => {
  await seedSearchBlocks(page, ferns('DONE'))
  await openToday(page)
  await tickTwo(page, page.locator('.done-panel-item').filter({ hasText: 'the ferns' }))
})

test('a row that leaves a query hands the focus to the next @search', async ({ page }) => {
  await seedSearchBlocks(page, [
    { content: '{{query state:TODO prop:context=fern-care}}' },
    ...ferns('TODO'),
  ])
  await openPage(page, 'Projects')
  await tickTwo(page, page.getByTestId('query-result-item'))
})

test('a row that leaves a query’s table hands the focus to the next one’s checkbox @search', async ({
  page,
}) => {
  await seedSearchBlocks(page, [
    { content: '{{query state:DONE prop:context=fern-care table:true}}' },
    ...ferns('DONE'),
  ])
  await openPage(page, 'Projects')
  const boxes = page.getByTestId('query-result').getByRole('row').getByTestId('task-marker')
  await expect(boxes).toHaveCount(3)
  await boxes.first().focus()
  for (const left of [2, 1]) {
    await tickAway(page, boxes, left)
    await expect(boxes.first()).toBeFocused()
  }
})

test('a date set in the Tasks panel’s menu comes back with Undo, and the task’s page has it @journal @pages', async ({
  page,
}) => {
  const [id] = (await seedSearchBlocks(page, [{ content: TASK, todo: 'TODO', due: -2 }])) as [
    string,
  ]
  const { due_date: before } = await ipc<BlockRow>(page, 'get_block', { blockId: id })
  const onPage = page.getByTestId('sortable-block').filter({ hasText: TASK })
  await openToday(page)

  await dueRows(page).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Tomorrow' }).click()
  await expect(toast(page, `“${TASK}” is due tomorrow`)).toBeVisible()
  await expect(dueRows(page).locator('[data-date-kind="due"]')).toHaveText('Tomorrow')
  await undo(page, `“${TASK}” is due tomorrow`)
  await expect(dueRows(page).locator('[data-date-kind="due"]')).toHaveText('2d ago')
  await openPage(page, 'Projects')
  await expect(onPage.locator('time')).toHaveAttribute('datetime', before as string)

  await openToday(page)
  await dueRows(page).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Pick a date…' }).click()
  const today = page.getByRole('button', { name: /^Today, / })
  await expect(today).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dueRows(page)).toBeFocused()
  await page.keyboard.press('Shift+F10')
  await page.getByRole('menuitem', { name: 'Pick a date…' }).press('Enter')
  await today.click()
  await expect(toast(page, `“${TASK}” is due today`)).toBeVisible()
  await openPage(page, 'Projects')
  await expect(onPage.locator('time')).toHaveText('Today')
})

test('a click on a priority in the Agenda goes to the next and never to none, and Undo takes each back @journal', async ({
  page,
}) => {
  const [id] = (await seedSearchBlocks(page, [
    { content: TASK, todo: 'TODO', due: 0, priority: '2' },
  ])) as [string]
  const priorityOf = async () => (await ipc<BlockRow>(page, 'get_block', { blockId: id })).priority
  await settleBackend(page)
  await navigateToView(page, 'Agenda')
  const row = page.getByTestId('agenda-results-item').filter({ hasText: TASK })

  await row.getByTestId('priority-badge').dblclick()
  await expect(toast(page, `“${TASK}” is priority 1`)).toBeVisible()
  await expect(row.getByTestId('priority-badge')).toHaveText('P1')
  await undo(page, `“${TASK}” is priority 1`)
  await expect(row.getByTestId('priority-badge')).toHaveText('P3')
  await undo(page, `“${TASK}” is priority 3`)
  await expect(row.getByTestId('priority-badge')).toHaveText('P2')
  expect(await priorityOf()).toBe('2')

  await row.click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'No priority' }).click()
  await expect(row.getByTestId('priority-badge')).toHaveCount(0)
  await expect(row).toBeFocused()
  await undo(page, `“${TASK}” has no priority`)
  await expect(row.getByTestId('priority-badge')).toHaveText('P2')
})

test('a click ticks a task, and Undo takes it back; a double-click leaves it open @journal', async ({
  page,
}) => {
  const [id] = (await seedSearchBlocks(page, [{ content: TASK, todo: 'TODO', due: 0 }])) as [string]
  await settleBackend(page)
  await navigateToView(page, 'Agenda')
  const row = page.getByTestId('agenda-results-item').filter({ hasText: TASK })

  await row.getByTestId('task-marker').click()
  await expect.poll(() => stateOf(page, id)).toBe('DONE')
  await expect(toast(page, `Done: “${TASK}”`)).toHaveCount(1)
  await undo(page, `Done: “${TASK}”`)
  await expect(row.getByTestId('task-checkbox-todo')).toHaveCount(1)
  expect(await stateOf(page, id)).toBe('TODO')

  await row.getByTestId('task-marker').dblclick()
  await expect(toast(page, `Open again: “${TASK}”`)).toBeVisible()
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
  await expect.poll(() => stateOf(page, id)).toBe('DONE')
  await undo(page, `Done: “${TASK}”`)
  await expect(row.getByTestId('task-checkbox-todo')).toHaveCount(1)
  expect(await stateOf(page, id)).toBe('TODO')
})

test('a task changes its priority on its tag’s page and its date in a query list, and Undo takes each back @pages @search', async ({
  page,
}) => {
  const [id] = (await seedSearchBlocks(page, [
    {
      content: TASK,
      todo: 'TODO',
      priority: '1',
      due: 0,
      tagIds: [SEED_IDS.TAG_IDEA],
      props: { context: 'fern-care' },
    },
    { content: '{{query type:property key:context value:fern-care}}' },
  ])) as [string]
  const read = () => ipc<BlockRow>(page, 'get_block', { blockId: id })
  const { due_date: today } = await read()
  await settleBackend(page)

  await navigateToView(page, 'Tags')
  await page.getByTestId('tag-item-idea').click()
  const tagged = page.getByTestId('tagged-content').getByRole('listitem').filter({ hasText: TASK })
  await tagged.getByTestId('priority-badge').click()
  await expect(tagged.getByTestId('priority-badge')).toHaveText('P2')
  await expect.poll(async () => (await read()).priority).toBe('2')
  await undo(page, `“${TASK}” is priority 2`)
  await expect(tagged.getByTestId('priority-badge')).toHaveText('P1')
  expect((await read()).priority).toBe('1')

  await openPage(page, 'Projects')
  const row = page.getByTestId('query-result-item').filter({ hasText: TASK })
  await row.getByRole('button', { name: /Today/ }).click()
  await page.getByTestId('due-date-popover').getByRole('button', { name: 'Tomorrow' }).click()
  await expect(row.getByRole('button', { name: /Tomorrow/ })).toBeVisible()
  await expect.poll(async () => (await read()).due_date).not.toBe(today)
  await expect(page.locator('[aria-label="Page title"]')).toHaveText('Projects')
  await undo(page, `“${TASK}” is due tomorrow`)
  const chip = row.getByRole('button', { name: /Today/ })
  await expect(chip).toBeFocused()
  await expect(page.getByRole('tooltip')).toHaveCount(0)
  expect((await read()).due_date).toBe(today)

  // Its editor's *Clear* takes the date away, and the row keeps the keyboard.
  await chip.press('Enter')
  await page.getByTestId('due-date-popover').getByRole('button', { name: 'Clear' }).press('Enter')
  await expect(chip).toHaveCount(0)
  await expect(row).toBeFocused()
  expect((await read()).due_date).toBeNull()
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

/** A task, and Getting Started with `query` as its first block. */
async function seedUnderQuery(page: Page, query: string): Promise<string> {
  const [id] = (await seedSearchBlocks(page, [
    { content: TASK, todo: 'TODO', props: { project: 'alpha' } },
  ])) as [string]
  await openPage(page, 'Getting Started')
  await focusBlock(page)
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.type(query, { delay: 20 })
  await saveBlock(page)
  return id
}

async function expectState(page: Page, id: string, row: Locator, state: string): Promise<void> {
  await expect(row.getByTestId(`task-checkbox-${state.toLowerCase()}`)).toBeVisible()
  await expect.poll(() => stateOf(page, id)).toBe(state)
}

test('a query list row ticks by keyboard, and Undo takes it back @search @editor', async ({
  page,
}) => {
  const id = await seedUnderQuery(page, '{{query type:property key:project}}')
  const rows = page.getByTestId('query-result-item')
  const row = rows.filter({ hasText: TASK })
  await rows.first().focus()
  while (!(await row.evaluate((el) => el === document.activeElement))) {
    await page.keyboard.press('ArrowDown')
  }
  await page.keyboard.press('Tab')
  await expect(row.getByTestId('task-marker')).toBeFocused()
  await page.keyboard.press('Space')
  await expectState(page, id, row, 'DONE')
  await undo(page, `Done: “${TASK}”`)
  await expectState(page, id, row, 'TODO')
})

test('a query table row takes a state from its menu by mouse, and keeps it @search @editor', async ({
  page,
}) => {
  const id = await seedUnderQuery(page, '{{query type:property key:project table:true}}')
  const tableRow = page.getByTestId('query-result').getByRole('row').filter({ hasText: TASK })
  await tableRow.getByTestId('task-marker').click({ button: 'right' })
  await stateMenu(page).getByRole('button', { name: 'DOING' }).click()
  await expect(toast(page, `${TASK}: DOING`)).toBeVisible()
  await expectState(page, id, tableRow, 'DOING')

  await reopenPage(page, 'Getting Started')
  await expectState(page, id, tableRow, 'DOING')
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

  await card('TODO').getByTestId('task-marker').press('Enter')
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
  await expect.poll(() => stateOf(page, id)).toBe('DONE')

  await undo(page, `Done: “${TASK}”`)
  await expect(row.getByTestId('task-checkbox-todo')).toBeVisible()
  await expect(block.getByTestId('task-checkbox-todo')).toBeVisible()
  expect(await stateOf(page, id)).toBe('TODO')
})

test('Move to today takes the late tasks under Overdue, a repeating one too, and Undo puts them back @journal', async ({
  page,
}) => {
  const ids = await seedSearchBlocks(page, [
    { content: `${TASK} due`, todo: 'TODO', due: -3, scheduled: 4 },
    { content: `${TASK} planned`, todo: 'TODO', scheduled: -2 },
    { content: `${TASK} weekly`, todo: 'TODO', due: -4, props: { repeat: '+1w' } },
  ])
  const datesOf = () =>
    Promise.all(
      ids.map(async (blockId) => {
        const row = await ipc<BlockRow>(page, 'get_block', { blockId })
        return [row.due_date, row.scheduled_date]
      }),
    )
  const before = await datesOf()
  const today = await page.evaluate(() => new Date().toLocaleDateString('sv'))
  await openToday(page)
  await expect(dueRows(page)).toHaveCount(3)

  await page.getByRole('button', { name: 'Move to today' }).click()
  const said = page.locator('[data-sonner-toast]').filter({ hasText: 'moved to today' })
  // The sample notes can have a late task of their own.
  await expect(said).toBeVisible()
  expect(await datesOf()).toEqual([
    [today, before[0]?.[1]],
    [null, today],
    [today, null],
  ])

  await settleBackend(page)
  await navigateToView(page, 'Agenda')
  const rows = page.getByTestId('agenda-results-item').filter({ hasText: TASK })
  const lateRows = rows.filter({ hasText: /ago|Yesterday/ })
  await expect(rows).toHaveCount(3)
  await expect(lateRows).toHaveCount(0)
  await said.getByRole('button', { name: 'Undo', exact: true }).click()
  await expect(lateRows).toHaveCount(3)
  expect(await datesOf()).toEqual(before)
})

test('Move to today by keyboard leaves the focus in the list @journal', async ({ page }) => {
  await seedSearchBlocks(page, [{ content: TASK, todo: 'TODO', due: -3 }])
  await openToday(page)
  await dueRows(page).waitFor()
  const button = page.getByRole('button', { name: 'Move to today' })
  await button.focus()
  await page.keyboard.press('Enter')
  await expect(button).toBeHidden()
  await expect(page.locator('[data-testid="due-panel-item"]:focus')).toHaveCount(1)
})

test('the arrow beside Move to today moves the late tasks to tomorrow, by keyboard @journal', async ({
  page,
}) => {
  const [id] = (await seedSearchBlocks(page, [{ content: TASK, todo: 'TODO', due: -3 }])) as [
    string,
  ]
  await openToday(page)
  await dueRows(page).waitFor()
  await page.getByRole('button', { name: 'Move to another day' }).focus()
  await page.keyboard.press('Enter')
  await expect(activePopover(page).getByRole('button', { name: 'Tomorrow' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(
    page.locator('[data-sonner-toast]').filter({ hasText: 'moved to tomorrow' }),
  ).toBeVisible()
  const tomorrow = await page.evaluate(() => {
    const day = new Date()
    day.setDate(day.getDate() + 1)
    return day.toLocaleDateString('sv')
  })
  expect((await ipc<BlockRow>(page, 'get_block', { blockId: id })).due_date).toBe(tomorrow)
})

for (const [form, width] of [
  ['list', 1280],
  ['columns', 1680],
] as const) {
  test(`Move to today pressed twice in Week’s ${form} moves once, and leaves the focus in the week @journal`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    const [id] = (await seedSearchBlocks(page, [{ content: TASK, todo: 'TODO', due: -30 }])) as [
      string,
    ]
    const due = async () => (await ipc<BlockRow>(page, 'get_block', { blockId: id })).due_date
    const before = await due()
    await openToday(page)
    await page.getByRole('tab', { name: 'Weekly view' }).click()
    await expect(page.locator('[data-week-columns]')).toHaveCount(form === 'columns' ? 1 : 0)
    const button = page.getByRole('button', { name: 'Move to today' })
    await button.focus()
    await page.keyboard.press('Enter')
    await page.keyboard.press('Enter')
    await expect(button).toBeHidden()
    await expect(page.locator('[data-testid="day-task"]:focus')).toHaveCount(1)
    const said = page.locator('[data-sonner-toast]').filter({ hasText: 'moved to today' })
    await expect(said).toHaveCount(1)
    await said.getByRole('button', { name: 'Undo', exact: true }).click()
    await expect.poll(due).toBe(before)
  })
}
