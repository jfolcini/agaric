// @real-backend
/**
 * A task row just pressed stays in its place, changed, until two seconds after the last press:
 * a second press in the same place, and one on the row below, act on what is seen there. In
 * the Agenda, the day's Tasks, Week, a query and a board.
 *
 * On `REAL_BACKEND_SPECS`: each list is read again after the press, from what the
 * materializer has indexed by then.
 */

import type { Locator, Page } from '@playwright/test'

import type { BlockRow } from '../src/lib/bindings'
import {
  centerOf,
  expect,
  ipc,
  navigateToView,
  openPage,
  seedSearchBlocks,
  settleBackend,
  test,
  waitForBoot,
} from './helpers'

const TASKS = ['errand one', 'errand two', 'errand three', 'errand four']
const errands = TASKS.map((content) => ({
  content,
  todo: 'TODO',
  due: 0,
  priority: '1',
  props: { context: 'errands' },
}))

const blockOf = (page: Page, blockId: string | undefined) =>
  ipc<BlockRow>(page, 'get_block', { blockId })
const statesOf = (page: Page, ids: string[]) =>
  Promise.all(ids.map(async (id) => (await blockOf(page, id)).todo_state))

/** The time stands still from here on, but for what the test lets pass. */
async function stopClock(page: Page): Promise<void> {
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1000)
}

/** A slow double-click's gap and more: whatever the first press brings is on the screen. */
async function letListsReadAgain(page: Page): Promise<void> {
  await settleBackend(page)
  // The debounce of the change event, the read it asks for, and its answer's.
  for (let i = 0; i < 6; i++) await page.clock.runFor(200)
}

/** In a list of four open tasks: twice on the second one's checkbox, then once on it and once on the third's. */
async function pressAround(page: Page, rows: Locator, ids: string[]): Promise<void> {
  await expect(rows).toHaveCount(4)
  // A day keeps its lists hidden until its notes are drawn.
  await expect(rows.first()).toBeVisible()
  const marker = (index: number) => rows.nth(index).getByTestId('task-marker')
  // In the order drawn, which is not always the order made.
  const texts = await rows.allInnerTexts()
  const drawn = texts.map((text) => ids[TASKS.findIndex((task) => text.includes(task))] as string)
  await letListsReadAgain(page)
  await stopClock(page)
  await rows.nth(3).scrollIntoViewIfNeeded()
  const second = await centerOf(marker(1), 'the second checkbox')
  const third = await centerOf(marker(2), 'the third checkbox')

  await page.mouse.click(second.x, second.y)
  await expect(marker(1).getByTestId('task-checkbox-done')).toHaveCount(1)
  await expect.poll(() => statesOf(page, drawn)).toEqual(['TODO', 'DONE', 'TODO', 'TODO'])
  await letListsReadAgain(page)
  await page.mouse.click(second.x, second.y)
  await expect(marker(1).getByTestId('task-checkbox-todo')).toHaveCount(1)
  await expect.poll(() => statesOf(page, drawn)).toEqual(['TODO', 'TODO', 'TODO', 'TODO'])

  await page.mouse.click(second.x, second.y)
  await expect.poll(() => statesOf(page, drawn)).toEqual(['TODO', 'DONE', 'TODO', 'TODO'])
  await letListsReadAgain(page)
  await page.mouse.click(third.x, third.y)
  await expect.poll(() => statesOf(page, drawn)).toEqual(['TODO', 'DONE', 'DONE', 'TODO'])
  await letListsReadAgain(page)
  await expect(rows).toHaveCount(4)
  await page.clock.runFor(2000)
  await page.clock.resume()
  await expect(rows).toHaveCount(2)
}

test.beforeEach(async ({ page }) => {
  await page.clock.install()
  await waitForBoot(page)
})

test('a second press acts on what is seen there: the Agenda @journal', async ({ page }) => {
  const ids = await seedSearchBlocks(page, errands)
  await navigateToView(page, 'Agenda')
  const rows = page.getByTestId('agenda-results-item').filter({ hasText: 'errand' })
  await pressAround(page, rows, ids)
})

test('a second press acts on what is seen there: the day’s Tasks, with Completed under them @journal', async ({
  page,
}) => {
  const ids = await seedSearchBlocks(page, errands)
  await navigateToView(page, 'Pages')
  await navigateToView(page, 'Journal')
  await pressAround(page, page.getByTestId('due-panel-item').filter({ hasText: 'errand' }), ids)
  await expect(page.locator('.done-panel-item').filter({ hasText: 'errand' })).toHaveCount(2)
})

test('a second press acts on what is seen there: a query @search @pages', async ({ page }) => {
  const [, ...ids] = await seedSearchBlocks(page, [
    { content: '{{query state:TODO prop:context=errands}}' },
    ...errands,
  ])
  await openPage(page, 'Projects')
  await pressAround(page, page.getByTestId('query-result-item'), ids)
})

/** With the keyboard: tick the first two of four open tasks, and stop on the third. */
async function tickDown(page: Page, rows: Locator): Promise<void> {
  await expect(rows).toHaveCount(4)
  await letListsReadAgain(page)
  await stopClock(page)
  const third = (await rows.nth(2).textContent())?.match(/errand (one|two|three|four)/)?.[0] ?? ''
  for (const index of [0, 1]) {
    // The arrow keys go on from the row the checkbox is in.
    await rows.nth(index).getByTestId('task-marker').press('Space')
    await expect(rows.nth(index).getByTestId('task-checkbox-done')).toHaveCount(1)
    await page.keyboard.press('ArrowDown')
    await expect(rows.nth(index + 1)).toBeFocused()
  }
  await letListsReadAgain(page)
  await page.clock.runFor(2000)
  await page.clock.resume()
  await expect(rows).toHaveCount(2)
  await expect(rows.nth(0)).toContainText(third)
  await expect(rows.nth(0)).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(rows.nth(1)).toBeFocused()
}

/** On the third task's checkbox as the two ticked above it leave: Space still ticks it. */
async function tickThird(page: Page, rows: Locator): Promise<void> {
  await expect(rows).toHaveCount(4)
  await letListsReadAgain(page)
  await stopClock(page)
  const marker = (index: number) => rows.nth(index).getByTestId('task-marker')
  for (const index of [0, 1]) {
    await marker(index).press('Space')
    await expect(marker(index).getByTestId('task-checkbox-done')).toHaveCount(1)
    // The list's cursor comes along.
    await page.keyboard.press('ArrowDown')
  }
  await marker(2).focus()
  await letListsReadAgain(page)
  await page.clock.runFor(2000)
  await page.clock.resume()
  await expect(rows).toHaveCount(2)
  await expect(marker(0)).toBeFocused()
  await page.keyboard.press('Space')
  await expect(marker(0).getByTestId('task-checkbox-done')).toHaveCount(1)
}

test('the keyboard stays on its row as the ones ticked above it leave: the Agenda @journal', async ({
  page,
}) => {
  await seedSearchBlocks(page, errands)
  await navigateToView(page, 'Agenda')
  await tickDown(page, page.getByTestId('agenda-results-item').filter({ hasText: 'errand' }))
})

test('the keyboard stays on its row as the ones ticked above it leave: the day’s Tasks @journal', async ({
  page,
}) => {
  await seedSearchBlocks(page, errands)
  await navigateToView(page, 'Pages')
  await navigateToView(page, 'Journal')
  await tickDown(page, page.getByTestId('due-panel-item').filter({ hasText: 'errand' }))
})

test('the keyboard stays on its row as the ones ticked above it leave: a query @search @pages', async ({
  page,
}) => {
  await seedSearchBlocks(page, [
    { content: '{{query state:TODO prop:context=errands}}' },
    ...errands,
  ])
  await openPage(page, 'Projects')
  await tickDown(page, page.getByTestId('query-result-item'))
})

test('a focused checkbox keeps the keyboard as rows ticked above it leave: a query @search @pages', async ({
  page,
}) => {
  await seedSearchBlocks(page, [
    { content: '{{query state:TODO prop:context=errands}}' },
    ...errands,
  ])
  await openPage(page, 'Projects')
  await tickThird(page, page.getByTestId('query-result-item'))
})

test('a focused checkbox keeps the keyboard as cards ticked above it leave: a board @search', async ({
  page,
}) => {
  await seedSearchBlocks(page, errands)
  await navigateToView(page, 'Advanced query')
  await page.getByRole('radio', { name: 'Board' }).click()
  const column = page.getByRole('region', { name: 'TODO', exact: true })
  await tickThird(page, column.getByRole('listitem').filter({ hasText: 'errand' }))
})

test('a second press acts on what is seen there: a board @search', async ({ page }) => {
  const ids = await seedSearchBlocks(page, errands)
  await navigateToView(page, 'Advanced query')
  await page.getByRole('radio', { name: 'Board' }).click()
  const column = (name: string) => page.getByRole('region', { name, exact: true })
  const cards = (name: string) => column(name).getByRole('listitem').filter({ hasText: 'errand' })
  await pressAround(page, cards('TODO'), ids)
  await expect(cards('DONE')).toHaveCount(2)
})

test.describe('columns @journal', () => {
  test.use({ viewport: { width: 1680, height: 900 } })

  const openWeek = async (page: Page) => {
    await navigateToView(page, 'Pages')
    await navigateToView(page, 'Journal')
    await page.getByRole('tab', { name: 'Weekly view' }).click()
  }

  test('a second press acts on what is seen there: Week, on a checkbox and a priority @journal', async ({
    page,
  }) => {
    const ids = await seedSearchBlocks(page, errands)
    await openWeek(page)
    const rows = page.getByTestId('day-task').filter({ hasText: 'errand' })
    await expect(rows).toHaveCount(4)
    const badge = rows.first().getByTestId('priority-badge')
    await letListsReadAgain(page)
    await stopClock(page)
    const at = await centerOf(badge, 'the priority')
    for (const level of ['P2', 'P3', 'P1']) {
      await page.mouse.click(at.x, at.y)
      await expect(badge).toHaveText(level)
      await letListsReadAgain(page)
    }
    await page.clock.resume()

    await openWeek(page)
    await pressAround(page, rows, ids)
  })
})
