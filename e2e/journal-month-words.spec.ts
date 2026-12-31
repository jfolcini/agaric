// @real-backend
import type { Locator, Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  expect,
  focusBlock,
  ipc,
  navigateToView,
  openPage,
  replaceEditorText,
  saveBlock,
  seedSearchBlocks,
  settleBackend,
  test,
  waitForBoot,
} from './helpers'

/**
 * Month in a wide window: a day shows its first words and its open tasks, both
 * read again after they change, a dot for a date on a line that is no task, and
 * the grid fills the window.
 *
 * The days are in next month, past every seeded task (due at most a week from
 * today).
 */

const now = new Date()
const NEXT_MONTH = new Date(now.getFullYear(), now.getMonth() + 1, 1)

function dayIso(day: number): string {
  return `${NEXT_MONTH.getFullYear()}-${String(NEXT_MONTH.getMonth() + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

const DAY = dayIso(12)

function createDayPage(page: Page, day: string): Promise<string> {
  return ipc<string>(page, 'create_page_in_space', {
    parentId: null,
    content: day,
    spaceId: SEED_IDS.SPACE_PERSONAL,
  })
}

async function openNextMonth(page: Page): Promise<Locator> {
  await navigateToView(page, 'Journal')
  await page.getByRole('tab', { name: 'Monthly view' }).click()
  await page.getByRole('button', { name: 'Next month' }).click()
  return page.getByRole('grid', { name: 'Monthly calendar' })
}

test('Month shows what a day says and what is due, and follows an edit and a tick @journal', async ({
  page,
}) => {
  await waitForBoot(page)
  const journalId = await createDayPage(page, DAY)
  const [, taskId] = await seedSearchBlocks(page, [
    { content: 'Walked to the lake', parentId: journalId },
    { content: 'Renew the visa', todo: 'TODO', due: DAY },
    { content: 'The lease ends', due: dayIso(20) },
  ])

  const grid = await openNextMonth(page)
  const cell = grid.locator(`[role="gridcell"][data-date="${DAY}"]`)
  await expect(cell).toHaveText('12Walked to the lakeRenew the visa')
  // The number stands over the words, not in the middle of a box of its own.
  const lefts = await cell.evaluate((el) =>
    ['12', 'Walked to the lake'].map((text) => {
      const line = [...el.querySelectorAll('span, p')].find((e) => e.textContent === text)
      const range = document.createRange()
      range.selectNodeContents(line as Element)
      return range.getBoundingClientRect().left
    }),
  )
  expect(lefts[0]).toBeCloseTo(lefts[1] as number, 0)
  await expect(grid.locator(`[data-date="${dayIso(20)}"]`)).toHaveText('201')

  // A task renamed beside the open Month, as from the side pane.
  await ipc(page, 'edit_block', { blockId: taskId, toText: 'Renew the passport' })
  await expect(cell).toHaveText('12Walked to the lakeRenew the passport')
  await expect(cell).toHaveAccessibleName(/, Walked to the lake, 1 agenda item$/)

  // The cell opens its day; there the line changes, and the task is ticked on its own page.
  await cell.click()
  await expect(page.getByRole('tab', { name: 'Daily view' })).toHaveAttribute(
    'aria-selected',
    'true',
  )
  await focusBlock(page)
  await replaceEditorText(page, 'Rained all day')
  await saveBlock(page)
  await openPage(page, 'Projects')
  const task = page.getByTestId('sortable-block').filter({ hasText: 'Renew the passport' })
  await task.getByTestId('task-marker').click()
  await expect(task.getByTestId('task-checkbox-done')).toBeVisible()

  await navigateToView(page, 'Journal')
  await page.getByRole('tab', { name: 'Monthly view' }).click()
  await expect(cell).toHaveText('12Rained all day')
})

test('Month counts a task once, though a property has its date too @journal', async ({ page }) => {
  await waitForBoot(page)
  const [taskId] = await seedSearchBlocks(page, [
    { content: 'Renew the visa', todo: 'TODO', due: DAY },
  ])
  await ipc(page, 'create_property_def', {
    spaceId: SEED_IDS.SPACE_PERSONAL,
    key: 'deadline',
    valueType: 'date',
    options: null,
    multiple: null,
    description: null,
  })
  await ipc(page, 'set_property', {
    blockId: taskId,
    key: 'deadline',
    value: { value_date: DAY },
  })
  await settleBackend(page)

  const cell = (await openNextMonth(page)).locator(`[role="gridcell"][data-date="${DAY}"]`)
  // First, as the text is the same before the counts are in.
  await expect(cell).toHaveAccessibleName(/, 1 agenda item$/)
  await expect(cell).toHaveText('12Renew the visa')
})

test('the lists of a day leave out a template’s task, and keep the dot of a dated line @journal', async ({
  page,
}) => {
  await waitForBoot(page)
  const templateId = await ipc<string>(page, 'create_page_in_space', {
    parentId: null,
    content: 'Trip template',
    spaceId: SEED_IDS.SPACE_PERSONAL,
  })
  await ipc(page, 'set_property', {
    blockId: templateId,
    key: 'template',
    value: { value_text: 'true' },
  })
  await seedSearchBlocks(page, [
    { content: 'Pack the bags', todo: 'TODO', due: DAY, parentId: templateId },
    { content: 'Renew the visa', todo: 'TODO', due: DAY },
    { content: 'The lease ends', due: DAY },
  ])
  await settleBackend(page)

  const cell = (await openNextMonth(page)).locator(`[role="gridcell"][data-date="${DAY}"]`)
  await expect(cell).toHaveAccessibleName(/, 2 agenda items$/)
  await expect(cell).toHaveText('121Renew the visa')

  await cell.click()
  const tasks = page.getByTestId('due-panel-item')
  await expect(tasks.filter({ hasText: 'Renew the visa' })).toBeVisible()
  await expect(tasks.filter({ hasText: 'Pack the bags' })).toHaveCount(0)

  await page.getByRole('tab', { name: 'Weekly view' }).click()
  const main = page.locator('#main-content')
  await expect(main.getByText('Renew the visa')).toBeVisible()
  await expect(main.getByText('Pack the bags')).toHaveCount(0)
})

test('Month fills a wide window, scrolls in a low one, and keeps every day in its cell @journal', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await waitForBoot(page)
  const long = 'A long line about everything that happened on that day, with no end to it. '
  const journalId = await createDayPage(page, DAY)
  const otherId = await createDayPage(page, dayIso(13))
  await seedSearchBlocks(page, [
    { content: long.repeat(4), parentId: journalId },
    { content: 'Donaudampfschifffahrtsgesellschaft'.repeat(6), parentId: otherId },
    ...[1, 2, 3, 4].map((n) => ({ content: `${long}${n}`, todo: 'TODO', due: DAY })),
  ])
  const grid = await openNextMonth(page)
  await expect(grid.locator(`[data-date="${DAY}"]`)).toContainText(`${long}4`)

  const layout = () =>
    grid.evaluate((el) => {
      const pane = el.closest('#main-content')
      if (!pane) throw new Error('no pane around the grid')
      // A cell's paragraphs clip what does not fit, so a word too long for its line shows there.
      const boxes = [...el.querySelectorAll('[role="gridcell"], [role="gridcell"] p')]
      const rows = [...el.querySelectorAll('[role="row"]')].slice(1)
      return {
        // Under the grid is the pane's padding, the same as beside it.
        below: pane.getBoundingClientRect().bottom - el.getBoundingClientRect().bottom,
        scrolls: pane.scrollHeight > pane.clientHeight,
        rowHeights: rows.map((row) => Math.round(row.getBoundingClientRect().height)),
        tooTall: boxes.filter((b) => b.matches('div') && b.scrollHeight > b.clientHeight).length,
        tooWide: boxes.filter((b) => b.scrollWidth > b.clientWidth).length,
      }
    })

  const tall = await layout()
  expect.soft(tall.scrolls).toBe(false)
  expect.soft(tall.below).toBeGreaterThanOrEqual(0)
  expect.soft(tall.below).toBeLessThanOrEqual(32)
  expect.soft(Math.max(...tall.rowHeights) - Math.min(...tall.rowHeights)).toBeLessThanOrEqual(1)
  expect.soft(tall.tooTall).toBe(0)
  expect.soft(tall.tooWide).toBe(0)

  await page.setViewportSize({ width: 1440, height: 420 })
  await expect.poll(async () => (await layout()).scrolls).toBe(true)
  await expect(grid.locator(`[data-date="${DAY}"]`)).toContainText('2 more')
  expect.soft((await layout()).tooTall).toBe(0)

  // Weeks with nothing in them keep their height too.
  await page.getByRole('button', { name: 'Next month' }).click()
  await expect(grid.locator(`[data-date="${DAY}"]`)).toHaveCount(0)
  expect.soft(Math.min(...(await layout()).rowHeights)).toBeGreaterThanOrEqual(96)
})

test('a day in Month with more tasks than fit is full to its last line, and no fuller @journal', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await waitForBoot(page)
  const journalId = await createDayPage(page, DAY)
  await seedSearchBlocks(page, [
    { content: 'What happened on that day', parentId: journalId },
    ...Array.from({ length: 12 }, (_, n) => ({ content: `Task ${n}`, todo: 'TODO', due: DAY })),
  ])
  const grid = await openNextMonth(page)
  const cell = grid.locator(`[data-date="${DAY}"]`)
  await expect(cell).toContainText(/\d more/)

  // A week grows by one line over about a hundred pixels of the window.
  for (let height = 900; height <= 1000; height += 20) {
    await page.setViewportSize({ width: 1440, height })
    const room = () =>
      cell.evaluate((el) => {
        const pane = el.closest('#main-content')
        const texts = [...el.querySelectorAll('p, li, span')].map(
          (line) => line.getBoundingClientRect().bottom,
        )
        const { paddingBottom } = getComputedStyle(el)
        const spare =
          el.getBoundingClientRect().bottom - Number.parseFloat(paddingBottom) - Math.max(...texts)
        return {
          paneScrolls: (pane?.scrollHeight ?? 0) > (pane?.clientHeight ?? 0),
          spare: Math.round(spare),
        }
      })
    await expect
      .poll(room, `${height} px high`)
      .toEqual({ paneScrolls: false, spare: expect.any(Number) })
    const { spare } = await room()
    expect.soft(spare, `room left at ${height} px`).toBeGreaterThanOrEqual(0)
    expect.soft(spare, `room left at ${height} px`).toBeLessThan(17)
  }
})
