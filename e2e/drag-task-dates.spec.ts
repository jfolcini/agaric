// @real-backend
import type { Locator, Page } from '@playwright/test'
import { devices } from '@playwright/test'

import {
  activePopover,
  carryOver,
  centerOf,
  dndClickGuardLifted,
  dragBlock,
  expect,
  ipc,
  navigateToView,
  openPage,
  renderedFrame,
  seedSearchBlocks,
  test,
  waitForBoot,
  withTouch,
} from './helpers'

/**
 * A task dragged to another day, with a real mouse. The week is the next one,
 * whose days all lie ahead and past the seed's tasks.
 */

/** Next week's day, 0 for its Monday, as `YYYY-MM-DD`. */
function nextWeek(day: number): string {
  const d = new Date()
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7) + 7 + day)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
const [MONDAY, TUESDAY, WEDNESDAY, THURSDAY, FRIDAY] = [0, 1, 2, 3, 4].map(nextWeek) as [
  string,
  string,
  string,
  string,
  string,
]

/** With the sidebar open, a week is a list in the one and columns in the other. */
const LAYOUTS = [
  ['the list', 1440],
  ['the columns', 1680],
] as const

const day = (page: Page, iso: string): Locator => page.locator(`#journal-${iso}`)
const zone = (page: Page, date: string): Locator => page.getByTestId(`reschedule-drop-zone-${date}`)
const row = (list: Locator, text: string): Locator =>
  list.getByTestId('day-task').filter({ hasText: text })
const heading = (page: Page, iso: string): Locator => day(page, iso).getByRole('heading')
const card = (page: Page): Locator => page.getByTestId('task-drag-card')
const toast = (page: Page, text: string | RegExp): Locator =>
  page.locator('[data-sonner-toast]').filter({ hasText: text })
const undo = (page: Page, text: string | RegExp): Promise<void> =>
  toast(page, text).getByRole('button', { name: 'Undo' }).click()

const block = (page: Page, id: string): Locator =>
  page.locator(`[data-testid="sortable-block"][data-block-id="${id}"]`)
async function grip(page: Page, id: string): Promise<Locator> {
  await block(page, id).scrollIntoViewIfNeeded()
  await block(page, id).hover()
  return block(page, id).getByTestId('drag-handle')
}

async function openNextWeek(page: Page): Promise<void> {
  await navigateToView(page, 'Journal')
  await page.getByRole('tab', { name: 'Weekly view' }).click()
  await page.getByRole('button', { name: 'Next week' }).click()
  await expect(day(page, FRIDAY)).toBeVisible()
}

/** The journal comes back on the week it was left on. */
async function leaveAndReturn(page: Page): Promise<void> {
  await navigateToView(page, 'Pages')
  await expect(page.getByTestId('header-label')).toContainText('Pages')
  await navigateToView(page, 'Journal')
}

/** Presses `source` and carries it over `target`, still held. */
async function carry(page: Page, source: Locator, target: Locator): Promise<void> {
  await source.scrollIntoViewIfNeeded()
  const from = await centerOf(source, 'the dragged task')
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await carryOver(from, target, (x, y) => page.mouse.move(x, y))
  await renderedFrame(page)
}

async function letGo(page: Page): Promise<void> {
  await page.mouse.up()
  await dndClickGuardLifted(page)
}

async function drag(page: Page, source: Locator, target: Locator): Promise<void> {
  await carry(page, source, target)
  await letGo(page)
}

const datesOf = (page: Page, id: string) =>
  ipc<{ due_date: string | null; scheduled_date: string | null }>(page, 'get_block', {
    blockId: id,
  }).then(({ due_date, scheduled_date }) => ({ due_date, scheduled_date }))

for (const [name, width] of LAYOUTS) {
  test.describe(() => {
    test.use({ viewport: { width, height: 1200 } })

    test(`a task goes from No date to a day and back, in ${name} @journal`, async ({ page }) => {
      await waitForBoot(page)
      const [id] = (await seedSearchBlocks(page, [
        { content: 'Oil the hinges', todo: 'TODO' },
      ])) as [string]
      await openNextWeek(page)

      const noDate = page.getByRole('region', { name: 'No date' })
      const toggle = noDate.getByRole('button', { name: /^No date/ })
      // The columns have it open at their side.
      if (width === 1440) await toggle.click()

      await carry(page, row(noDate, 'Oil the hinges'), heading(page, THURSDAY))
      await expect(card(page)).toContainText('Oil the hinges')
      // It hangs at the pointer, though the row starts far left of it.
      const target = await centerOf(heading(page, THURSDAY), 'Thursday')
      const box = await card(page).boundingBox()
      expect(Math.abs((box?.x ?? 0) - target.x)).toBeLessThan(30)
      expect(Math.abs((box?.y ?? 0) - target.y)).toBeLessThan(30)
      await expect(row(noDate, 'Oil the hinges')).toHaveCSS('opacity', '0.5')
      await expect(page.locator('[data-drop-over]')).toHaveCount(1)
      await expect(zone(page, THURSDAY)).toHaveAttribute('data-drop-over')
      await letGo(page)
      await expect(card(page)).toHaveCount(0)
      await expect(page.locator('[data-drop-over]')).toHaveCount(0)
      await expect(row(day(page, THURSDAY), 'Oil the hinges')).toBeVisible()
      await expect(row(noDate, 'Oil the hinges')).toHaveCount(0)

      await undo(page, /“Oil the hinges” is due Thu,\s/)
      await expect(row(noDate, 'Oil the hinges')).toBeVisible()
      await expect(row(day(page, THURSDAY), 'Oil the hinges')).toHaveCount(0)
      await drag(page, row(noDate, 'Oil the hinges'), heading(page, THURSDAY))
      await expect(row(day(page, THURSDAY), 'Oil the hinges')).toBeVisible()
      await leaveAndReturn(page)
      await expect(row(day(page, THURSDAY), 'Oil the hinges')).toBeVisible()

      // Folded again, as the list comes back.
      await drag(
        page,
        row(day(page, THURSDAY), 'Oil the hinges'),
        noDate.getByText('No date', { exact: true }),
      )
      await expect(row(day(page, THURSDAY), 'Oil the hinges')).toHaveCount(0)
      await expect(toast(page, '“Oil the hinges” has no date')).toBeVisible()
      await leaveAndReturn(page)
      if (width === 1440) await toggle.click()
      await expect(row(noDate, 'Oil the hinges')).toBeVisible()
      expect(await datesOf(page, id)).toEqual({ due_date: null, scheduled_date: null })
    })

    test(`Escape, the task's own day, and Overdue change nothing, in ${name} @journal`, async ({
      page,
    }) => {
      await waitForBoot(page)
      const [id] = (await seedSearchBlocks(page, [
        { content: 'Oil the hinges', todo: 'TODO', scheduled: MONDAY, due: FRIDAY },
        { content: 'Long gone', todo: 'TODO', due: -20 },
      ])) as [string, string]
      await openNextWeek(page)
      const task = row(day(page, MONDAY), 'Oil the hinges')

      await carry(page, task, heading(page, THURSDAY))
      await expect(zone(page, THURSDAY)).toHaveAttribute('data-drop-over')
      await page.keyboard.press('Escape')
      await expect(card(page)).toHaveCount(0)
      await letGo(page)

      // Let go over the task itself, which a click opens.
      await carry(page, task, heading(page, THURSDAY))
      await task.hover()
      await page.keyboard.press('Escape')
      await dndClickGuardLifted(page)
      await letGo(page)

      await carry(page, task, heading(page, MONDAY))
      await expect(card(page)).toBeVisible()
      await expect(page.locator('[data-drop-over]')).toHaveCount(0)
      await letGo(page)

      const overdue = page.getByRole('region', { name: 'Overdue' })
      await carry(page, task, overdue.getByText('Overdue', { exact: true }))
      await expect(card(page)).toBeVisible()
      await expect(page.locator('[data-drop-over]')).toHaveCount(0)
      await letGo(page)

      expect(await datesOf(page, id)).toEqual({ due_date: FRIDAY, scheduled_date: MONDAY })
      // A click still opens the task.
      await task.getByText('Oil the hinges').click()
      await expect(page.getByRole('textbox', { name: 'Page title' })).toBeVisible()
    })
  })
}

test.describe(() => {
  test.use({ viewport: { width: 1440, height: 1200 } })

  /** Three tasks and a line that is none, written in Wednesday's note. */
  async function writeWednesday(page: Page): Promise<string[]> {
    const pageId = await ipc<string>(page, 'create_page_in_space', {
      parentId: null,
      content: WEDNESDAY,
      spaceId: (await ipc<{ id: string; name: string }[]>(page, 'list_spaces', {})).find(
        (space) => space.name === 'Personal',
      )?.id,
    })
    return seedSearchBlocks(page, [
      { content: 'First task', parentId: pageId, todo: 'TODO' },
      { content: 'Second task', parentId: pageId, todo: 'TODO', scheduled: MONDAY },
      { content: 'Third task', parentId: pageId, todo: 'TODO', scheduled: WEDNESDAY, due: FRIDAY },
      { content: 'A plain line', parentId: pageId },
    ])
  }

  /** Its notes stay where they are only once Monday, above them, lists its task. */
  async function openWednesday(page: Page): Promise<void> {
    await openNextWeek(page)
    await expect(row(day(page, MONDAY), 'Second task')).toBeVisible()
    await day(page, WEDNESDAY).scrollIntoViewIfNeeded()
  }

  test('in Day a task in the notes goes to the tabs that are a day, and to no other place @journal @editor', async ({
    page,
  }) => {
    await waitForBoot(page)
    const [first, , third] = (await writeWednesday(page)) as [string, string, string]
    await openNextWeek(page)
    await heading(page, WEDNESDAY).getByRole('button').click()
    await expect(block(page, third)).toBeVisible()
    const order = () =>
      page
        .getByTestId('sortable-block')
        .evaluateAll((rows) => rows.map((r) => r.getAttribute('data-block-id')))
    const written = await order()

    await drag(page, await grip(page, first), page.getByTestId('due-panel-tab-later'))
    // It is planned for the day shown, so that day's tab does not take it.
    await carry(page, await grip(page, third), page.getByTestId('due-panel-tab-today'))
    await expect(card(page)).toContainText('Third task')
    await expect(page.locator('[data-drop-over]')).toHaveCount(0)
    await letGo(page)

    // In a narrow window the row of tabs scrolls to No date.
    await page.setViewportSize({ width: 420, height: 1200 })
    const noDate = page.getByTestId('due-panel-tab-noDate')
    await expect(noDate).not.toBeInViewport()
    await carry(page, await grip(page, third), page.getByTestId('due-panel-tab-today'))
    const tabs = await page
      .getByTestId('due-panel')
      .getByRole('tablist')
      .locator('..')
      .boundingBox()
    const edge = { x: 400, y: (tabs?.y ?? 0) + (tabs?.height ?? 0) / 2 }
    await page.mouse.move(edge.x, edge.y, { steps: 3 })
    await expect(noDate).toBeInViewport({ ratio: 0.9 })
    await carryOver(edge, noDate, (x, y) => page.mouse.move(x, y), 2)
    // The drop's box is all it shows: the mouse's fill, wider than the tab, would cross its edges.
    await expect(noDate).toHaveAttribute('data-drop-over')
    await expect
      .poll(() => noDate.evaluate((el) => getComputedStyle(el, '::before').display))
      .toBe('none')
    await letGo(page)
    await expect.poll(() => datesOf(page, third)).toEqual({ due_date: null, scheduled_date: null })
    expect(await datesOf(page, first)).toEqual({ due_date: null, scheduled_date: null })
    expect(await order()).toEqual(written)
  })

  test('a task in the notes is lifted by its grip: in its day it reorders, over another it changes the date @journal @editor', async ({
    page,
  }) => {
    await waitForBoot(page)
    const [first, second, , line] = (await writeWednesday(page)) as [string, string, string, string]
    await openWednesday(page)
    const order = () =>
      day(page, WEDNESDAY)
        .getByTestId('sortable-block')
        .evaluateAll((rows) => rows.map((r) => r.getAttribute('data-block-id')))

    await dragBlock(page, await grip(page, first), block(page, second))
    await dndClickGuardLifted(page)
    await expect.poll(async () => (await order()).slice(0, 2)).toEqual([second, first])
    expect(await datesOf(page, first)).toEqual({ due_date: null, scheduled_date: null })

    await carry(page, await grip(page, first), heading(page, THURSDAY))
    await expect(card(page)).toContainText('First task')
    await expect(zone(page, THURSDAY)).toHaveAttribute('data-drop-over')
    await letGo(page)
    await expect
      .poll(() => datesOf(page, first))
      .toEqual({
        due_date: THURSDAY,
        scheduled_date: null,
      })
    await expect(block(page, first).locator('.due-date-chip time')).toHaveAttribute(
      'datetime',
      THURSDAY,
    )

    // It is no line of Thursday's: nothing is written there.
    await expect(day(page, THURSDAY).getByTestId('sortable-block')).toHaveCount(0)
    expect(await order()).toContain(line)
  })

  test('a line that is no task moves to the day it is dropped on, and one Ctrl+Z brings it back @journal @editor', async ({
    page,
  }) => {
    await waitForBoot(page)
    const [first, second, third, line] = (await writeWednesday(page)) as [
      string,
      string,
      string,
      string,
    ]
    const [under] = await seedSearchBlocks(page, [{ content: 'Under the line', parentId: line }])
    await openWednesday(page)
    const linesOf = (iso: string) =>
      day(page, iso)
        .getByTestId('sortable-block')
        .evaluateAll((rows) => rows.map((r) => r.getAttribute('data-block-id')))
    const written = [first, second, third, line, under]
    await expect.poll(() => linesOf(WEDNESDAY)).toEqual(written)

    // Thursday has no page yet.
    await carry(page, await grip(page, line), heading(page, THURSDAY))
    await expect(zone(page, THURSDAY)).toHaveAttribute('data-drop-over')
    await letGo(page)
    await expect.poll(() => linesOf(THURSDAY)).toEqual([line, under])
    expect(await linesOf(WEDNESDAY)).toEqual([first, second, third])
    await expect(toast(page, 'Moved to ')).toBeVisible()

    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(() => linesOf(WEDNESDAY)).toEqual(written)
    expect(await linesOf(THURSDAY)).toEqual([])
    await leaveAndReturn(page)
    await expect.poll(() => linesOf(WEDNESDAY)).toEqual(written)
    expect(await linesOf(THURSDAY)).toEqual([])
  })

  test('selected tasks go to another day together @journal @editor', async ({ page }) => {
    await waitForBoot(page)
    const [first, second, third, line] = (await writeWednesday(page)) as [
      string,
      string,
      string,
      string,
    ]
    await openWednesday(page)
    for (const id of [first, second, third, line]) {
      await block(page, id)
        .getByTestId('block-static')
        .click({ modifiers: ['ControlOrMeta'] })
    }

    await carry(page, await grip(page, second), heading(page, TUESDAY))
    await expect(card(page)).toHaveText('3 tasks')
    await letGo(page)
    // Undated: a due date. One date: that one. Both: the one that is Wednesday's.
    await expect
      .poll(() => datesOf(page, third))
      .toEqual({
        due_date: FRIDAY,
        scheduled_date: TUESDAY,
      })
    expect(await datesOf(page, first)).toEqual({ due_date: TUESDAY, scheduled_date: null })
    expect(await datesOf(page, second)).toEqual({ due_date: null, scheduled_date: TUESDAY })
    expect(await datesOf(page, line)).toEqual({ due_date: null, scheduled_date: null })
    await expect(toast(page, /3 tasks moved to Tue,\s/)).toBeVisible()

    // One Ctrl+Z on their page takes all of it back.
    await page.keyboard.press('ControlOrMeta+z')
    await expect
      .poll(() => Promise.all([first, second, third].map((id) => datesOf(page, id))))
      .toEqual([
        { due_date: null, scheduled_date: null },
        { due_date: null, scheduled_date: MONDAY },
        { due_date: FRIDAY, scheduled_date: WEDNESDAY },
      ])
  })
})

test('a repeating task moved to another day repeats from there @journal', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1200 })
  await waitForBoot(page)
  await seedSearchBlocks(page, [
    { content: 'Water the plants', todo: 'TODO', due: MONDAY, props: { repeat: '+1w' } },
  ])
  await openNextWeek(page)
  await drag(page, row(day(page, MONDAY), 'Water the plants'), heading(page, THURSDAY))
  const moved = row(day(page, THURSDAY), 'Water the plants')
  await moved.getByRole('button', { name: / To do$/ }).click()
  await expect(moved).toHaveCount(0)
  await page.getByRole('button', { name: 'Next week' }).click()
  const [y, m, d] = THURSDAY.split('-').map(Number) as [number, number, number]
  const next = new Date(y, m - 1, d + 7)
  const nextIso = `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, '0')}-${String(next.getDate()).padStart(2, '0')}`
  await expect(row(day(page, nextIso), 'Water the plants')).toBeVisible()
})

test('the card stays at the pointer when something comes in above its row @journal', async ({
  page,
}) => {
  await waitForBoot(page)
  await seedSearchBlocks(page, [{ content: 'Oil the hinges', todo: 'TODO', due: MONDAY }])
  await openNextWeek(page)
  await carry(page, row(day(page, MONDAY), 'Oil the hinges'), heading(page, TUESDAY))
  await day(page, MONDAY).evaluate((el) => {
    const added = document.createElement('div')
    added.style.height = '100px'
    el.prepend(added)
  })
  await page.mouse.move(600, 300)
  await renderedFrame(page)
  expect(await card(page).boundingBox()).toMatchObject({ x: 612, y: 308 })
  await page.keyboard.press('Escape')
  await letGo(page)
})

test('the page scrolls while a task is held at its edge @journal', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 420 })
  await waitForBoot(page)
  await seedSearchBlocks(page, [{ content: 'Oil the hinges', todo: 'TODO', due: MONDAY }])
  await openNextWeek(page)
  const task = row(day(page, MONDAY), 'Oil the hinges')
  await task.scrollIntoViewIfNeeded()
  const from = await centerOf(task, 'the dragged task')
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(from.x, 400, { steps: 5 })
  await expect(day(page, FRIDAY)).toBeInViewport({ timeout: 10_000 })
  // The outline leaves a day that scrolls away from under a pointer held still.
  const at = { x: from.x, y: 210 }
  await page.mouse.move(at.x, at.y)
  await zone(page, WEDNESDAY).evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await carryOver(at, zone(page, WEDNESDAY), (x, y) => page.mouse.move(x, y))
  await expect(zone(page, WEDNESDAY)).toHaveAttribute('data-drop-over')
  await page.mouse.wheel(0, -250)
  await expect(zone(page, WEDNESDAY)).not.toHaveAttribute('data-drop-over')
  await page.keyboard.press('Escape')
  await letGo(page)
  await openPage(page, 'Projects')
})

const dayFromToday = (days: number): string => {
  const d = new Date()
  d.setDate(d.getDate() + days)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
const calendarDay = (page: Page, iso: string): Locator =>
  page.getByRole('dialog', { name: 'Date picker' }).locator(`[data-drop-date="${iso}"]`)

async function groupAgendaBy(page: Page, group: 'Date' | 'Page'): Promise<Locator> {
  await page.getByRole('button', { name: 'View', exact: true }).click()
  const groups = page.getByRole('list', { name: 'Group by' })
  await groups.getByText(group, { exact: true }).click()
  await page.keyboard.press('Escape')
  // Closing, it still lies over the tasks.
  await expect(groups).toHaveCount(0)
  return page.getByRole('list', { name: 'Agenda results' })
}

async function openAgenda(page: Page, group: 'Date' | 'Page'): Promise<Locator> {
  await navigateToView(page, 'Journal')
  await page.getByRole('tab', { name: 'Agenda view' }).click()
  return groupAgendaBy(page, group)
}

test.describe('the Agenda @journal', () => {
  test('an overdue task goes to Tomorrow, and to No date @journal', async ({ page }) => {
    await waitForBoot(page)
    const [late, coming] = (await seedSearchBlocks(page, [
      { content: 'Oil the hinges', todo: 'TODO', due: -9, scheduled: -12 },
      { content: 'Paint the door', todo: 'TODO', due: 1 },
      { content: 'Someday', todo: 'TODO' },
    ])) as [string, string, string]
    const list = await openAgenda(page, 'Date')
    const task = (text: string) => list.getByTestId('agenda-results-item').filter({ hasText: text })
    const group = (name: string) =>
      list.getByRole('heading').filter({ hasText: new RegExp(`^${name}`) })

    await expect(group('Tomorrow')).toContainText('2')
    await carry(page, task('Oil the hinges'), task('Paint the door'))
    await expect(page.locator('[data-drop-over]')).toHaveCount(1)
    await expect(page.locator('[data-drop-over]')).toHaveAttribute(
      'data-drop-date',
      dayFromToday(1),
    )
    await letGo(page)
    await expect
      .poll(() => datesOf(page, late))
      .toEqual({
        due_date: dayFromToday(1),
        scheduled_date: dayFromToday(1),
      })
    await leaveAndReturn(page)
    await page.getByRole('tab', { name: 'Agenda view' }).click()
    await expect(group('Tomorrow')).toContainText('3')

    await drag(page, task('Paint the door'), group('No date'))
    await expect.poll(() => datesOf(page, coming)).toEqual({ due_date: null, scheduled_date: null })
    await undo(page, '“Paint the door” has no date')
    await expect
      .poll(() => datesOf(page, coming))
      .toEqual({ due_date: dayFromToday(1), scheduled_date: null })
    await expect(group('Tomorrow')).toContainText('3')
  })

  test('grouped by page, a task goes to the calendar only @journal', async ({ page }) => {
    await waitForBoot(page)
    const [id] = (await seedSearchBlocks(page, [
      { content: 'Oil the hinges', todo: 'TODO', due: 1 },
    ])) as [string]
    const list = await openAgenda(page, 'Page')
    const task = list.getByTestId('agenda-results-item').filter({ hasText: 'Oil the hinges' })
    await carry(page, task, list.getByRole('heading').last())
    await expect(card(page)).toBeVisible()
    await expect(page.locator('[data-drop-over]')).toHaveCount(0)
    const button = page.getByRole('button', { name: 'Open calendar picker' })
    await carryOver(await centerOf(task, 'the task'), button, (x, y) => page.mouse.move(x, y))
    await expect(calendarDay(page, dayFromToday(0))).toBeVisible()
    await carryOver(
      await centerOf(button, 'the button'),
      calendarDay(page, dayFromToday(0)),
      (x, y) => page.mouse.move(x, y),
    )
    await letGo(page)
    await expect.poll(async () => (await datesOf(page, id)).due_date).toBe(dayFromToday(0))
    await expect(page.getByRole('dialog', { name: 'Date picker' })).toHaveCount(0)
  })
})

/** Day, with a task under today that has the dates `dates`, and one without a date. */
async function hingesInDay(
  page: Page,
  dates: { due: number; scheduled?: number },
): Promise<{ id: string; task: Locator }> {
  // No edge near the tabs: the page would scroll them from under the pointer.
  await page.setViewportSize({ width: 1280, height: 1100 })
  await waitForBoot(page)
  const [id] = (await seedSearchBlocks(page, [
    { content: 'Oil the hinges', todo: 'TODO', ...dates },
    { content: 'Someday', todo: 'TODO' },
  ])) as [string]
  await navigateToView(page, 'Journal')
  await page.getByRole('tab', { name: 'Daily view' }).click()
  const panel = page.getByTestId('due-panel')
  const task = panel.getByTestId('due-panel-item').filter({ hasText: 'Oil the hinges' })

  // The list may have read the first task before it had its date.
  await expect(panel.getByTestId('due-panel-item').filter({ hasText: 'Someday' })).toBeVisible()
  return { id, task }
}

test('a day’s task goes to the next day and to No date, and nowhere on its own day @journal', async ({
  page,
}) => {
  const { id, task } = await hingesInDay(page, { due: 0, scheduled: -1 })
  // It is due today, so it goes nowhere on Today, by the tab or the heading.
  await carry(page, task, page.getByTestId('due-panel-tab-today'))
  await expect(card(page)).toBeVisible()
  await expect(page.locator('[data-drop-over]')).toHaveCount(0)
  await letGo(page)

  await drag(page, task, page.getByRole('button', { name: 'Next day' }))
  // Both hold it under Today: due that day, and planned for one gone by.
  await expect
    .poll(() => datesOf(page, id))
    .toEqual({
      due_date: dayFromToday(1),
      scheduled_date: dayFromToday(1),
    })

  // Drawn where it is now, under This week.
  await expect(task.getByText('Tomorrow')).toHaveCount(2)
  await drag(page, task, page.getByTestId('due-panel-tab-noDate'))
  await expect.poll(() => datesOf(page, id)).toEqual({ due_date: null, scheduled_date: null })
  await expect(task.getByText('Tomorrow')).toHaveCount(0)
})

test('a day’s task goes through the calendar to a later month @journal', async ({ page }) => {
  const { id, task } = await hingesInDay(page, { due: 0 })
  const button = page.getByRole('button', { name: /Open calendar picker/ })
  const fifteenth = page
    .getByRole('dialog', { name: 'Date picker' })
    .locator('[data-drop-date$="-15"]')
  await carry(page, task, button)
  const shown = `${dayFromToday(0).slice(0, 8)}15`
  await expect(fifteenth).toHaveAttribute('data-drop-date', shown)
  const arrow = page.getByRole('button', { name: /next month/i })
  await carryOver(await centerOf(button, 'the button'), arrow, (x, y) => page.mouse.move(x, y))
  // It turns a month for as long as the task stays on it, so read which one it got to.
  await expect(fifteenth).not.toHaveAttribute('data-drop-date', shown)
  const grid = await centerOf(page.getByRole('dialog').getByRole('grid'), 'the month')
  await page.mouse.move(grid.x, grid.y)
  const target = (await fifteenth.getAttribute('data-drop-date')) ?? ''
  await carryOver(grid, fifteenth, (x, y) => page.mouse.move(x, y))
  await expect(fifteenth).toHaveAttribute('data-drop-over')
  await letGo(page)
  await expect.poll(async () => (await datesOf(page, id)).due_date).toBe(target)
  await expect(page.getByRole('dialog', { name: 'Date picker' })).toHaveCount(0)

  await undo(page, /“Oil the hinges” is due \w+,\s\w+\s15/)
  await expect
    .poll(() => datesOf(page, id))
    .toEqual({ due_date: dayFromToday(0), scheduled_date: null })
  await expect(task).toBeVisible()
})

test('under the notes a task is dropped on the rows of a day @journal', async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 1100 })
  await waitForBoot(page)
  const [, id] = (await seedSearchBlocks(page, [
    { content: 'Oil the hinges', todo: 'TODO', due: 0 },
    { content: 'Someday', todo: 'TODO' },
  ])) as [string, string]
  await navigateToView(page, 'Journal')
  const task = (text: string) => page.getByTestId('due-panel-item').filter({ hasText: text })

  await drag(page, task('Someday'), task('Oil the hinges'))
  await expect
    .poll(() => datesOf(page, id))
    .toEqual({ due_date: dayFromToday(0), scheduled_date: null })
})

test('in Month a task’s line goes to a dimmed day of the next month, by the date that put it there @journal', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  await waitForBoot(page)
  const now = new Date()
  const iso = (d: Date) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  // The first month from the next one on whose grid ends in days of the month after it.
  let shown = 1
  const lastOf = (n: number) => new Date(now.getFullYear(), now.getMonth() + n + 1, 0)
  while (lastOf(shown).getDay() === 0 || lastOf(shown).getDay() === 6) shown++
  const last = lastOf(shown)
  const after = iso(new Date(last.getFullYear(), last.getMonth(), last.getDate() + 1))
  const plan = iso(new Date(last.getFullYear(), last.getMonth(), 12))
  // Later than either day it is planned for, or it would be under this one.
  const due = iso(new Date(last.getFullYear(), last.getMonth(), last.getDate() + 20))
  const [id] = (await seedSearchBlocks(page, [
    { content: 'Renew the visa', todo: 'TODO', due, scheduled: plan },
  ])) as [string]
  await navigateToView(page, 'Journal')
  await page.getByRole('tab', { name: 'Monthly view' }).click()
  for (let i = 0; i < shown; i++) await page.getByRole('button', { name: 'Next month' }).click()
  const cell = (date: string) => page.locator(`[role="gridcell"][data-date="${date}"]`)

  await carry(page, cell(plan).getByText('Renew the visa'), cell(after))
  await expect(card(page)).toContainText('Renew the visa')
  await expect(page.locator('[data-drop-over]')).toHaveCount(1)
  await expect(cell(after)).toHaveAttribute('data-drop-over')
  await letGo(page)
  await expect.poll(() => datesOf(page, id)).toEqual({ due_date: due, scheduled_date: after })
  await expect(cell(after)).toContainText('Renew the visa')
  await expect(cell(plan)).not.toContainText('Renew the visa')
  await undo(page, /“Renew the visa” is scheduled for /)
  await expect(cell(plan)).toContainText('Renew the visa')
  await expect(cell(after)).not.toContainText('Renew the visa')

  // The line still opens its day.
  await cell(plan).getByText('Renew the visa').click()
  await expect(page.getByRole('tab', { name: 'Daily view' })).toHaveAttribute(
    'aria-selected',
    'true',
  )
})

test('in Stream a task in the notes goes to another day on screen, and reorders in its own @journal @editor', async ({
  page,
}) => {
  await waitForBoot(page)
  await navigateToView(page, 'Journal')
  await page.getByRole('tab', { name: 'Continuous stream view' }).click()
  const today = day(page, dayFromToday(0))
  const tasks = today.getByTestId('sortable-block')
  await expect(tasks.filter({ hasText: 'Buy groceries' })).toBeVisible()
  const idOf = async (text: string) =>
    (await tasks.filter({ hasText: text }).getAttribute('data-block-id')) as string
  const [task, first, second] = [
    await idOf('Buy groceries'),
    await idOf('Morning standup'),
    await idOf('Review project'),
  ]
  await dragBlock(page, await grip(page, first), block(page, second))
  await dndClickGuardLifted(page)
  await expect(tasks.nth(1)).toHaveAttribute('data-block-id', first)

  const before = await datesOf(page, task)
  await drag(page, await grip(page, task), heading(page, dayFromToday(-1)))
  await expect
    .poll(async () => Object.values(await datesOf(page, task)))
    .toContain(dayFromToday(-1))
  expect(await datesOf(page, task)).not.toEqual(before)
  await expect(tasks.filter({ hasText: 'Buy groceries' })).toHaveCount(1)
  await undo(page, /“Buy groceries” is .*yesterday/)
  await expect.poll(() => datesOf(page, task)).toEqual(before)
})

test('in Stream a held task goes to a day far down, past those Stream keeps open @journal @editor', async ({
  page,
}) => {
  await waitForBoot(page)
  const spaceId = (await ipc<{ id: string; name: string }[]>(page, 'list_spaces', {})).find(
    (space) => space.name === 'Personal',
  )?.id
  for (let back = 2; back <= 14; back++) {
    const parentId = await ipc<string>(page, 'create_page_in_space', {
      parentId: null,
      content: dayFromToday(-back),
      spaceId,
    })
    await seedSearchBlocks(page, [{ content: `Note of ${back} days ago`, parentId }])
  }
  await navigateToView(page, 'Journal')
  await page.getByRole('tab', { name: 'Continuous stream view' }).click()
  const task = day(page, dayFromToday(0))
    .getByTestId('sortable-block')
    .filter({ hasText: 'Buy groceries' })
  const id = (await task.getAttribute('data-block-id')) as string

  await carry(page, await grip(page, id), heading(page, dayFromToday(0)))
  for (let back = 1; back <= 14; back++) {
    await heading(page, dayFromToday(-back)).scrollIntoViewIfNeeded()
    if (back > 1) await expect(page.getByText(`Note of ${back} days ago`)).toBeVisible()
  }
  await expect(card(page)).toContainText('Buy groceries')
  const target = heading(page, dayFromToday(-14))
  await target.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await target.hover()
  await letGo(page)
  await expect.poll(async () => Object.values(await datesOf(page, id))).toContain(dayFromToday(-14))
})

const motion = (page: Page) => page.emulateMedia({ reducedMotion: 'no-preference' })

/** Holds `source` until it lifts, carries it over each of `targets` in turn, and lets go on the last. */
async function dragByFinger(page: Page, source: Locator, ...targets: Locator[]): Promise<void> {
  await motion(page)
  await source.scrollIntoViewIfNeeded()
  let from = await centerOf(source, 'the dragged task')
  await withTouch(page, async (touch) => {
    await touch.start(from.x, from.y)
    await expect(card(page)).toBeVisible()
    for (const target of targets) {
      // In view, and not under the bar at the bottom.
      await expect
        .poll(() =>
          target.evaluate((el) => {
            const { x, y, width, height } = el.getBoundingClientRect()
            return el.contains(document.elementFromPoint(x + width / 2, y + height / 2))
          }),
        )
        .toBe(true)
      await carryOver(from, target, touch.move)
      from = await centerOf(target, 'the day')
    }
    await renderedFrame(page)
    await touch.end()
  })
  await dndClickGuardLifted(page)
}

test.describe('With a finger on a tablet @journal @mobile', () => {
  const { defaultBrowserType: _, ...tablet } = devices['Galaxy Tab S9 landscape']
  test.use(tablet)

  test('in Month a held task goes to a day beside it, and the month stays', async ({ page }) => {
    // Tuesday and Friday of a week that lies within the next month.
    const now = new Date()
    const second = new Date(now.getFullYear(), now.getMonth() + 1, 8)
    const inWeek = (weekday: number) => {
      const d = new Date(second)
      d.setDate(d.getDate() - ((d.getDay() + 6) % 7) + weekday)
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    }
    const [tuesday, friday] = [inWeek(1), inWeek(4)]
    const cell = (date: string) => page.locator(`[role="gridcell"][data-date="${date}"]`)

    await waitForBoot(page)
    await seedSearchBlocks(page, [{ content: 'Oil the hinges', todo: 'TODO', due: tuesday }])
    await page.getByRole('tab', { name: 'Monthly view' }).tap()
    await page.getByRole('button', { name: 'Next month' }).tap()
    await dragByFinger(page, cell(tuesday).getByText('Oil the hinges'), cell(friday))
    await expect(cell(friday).getByText('Oil the hinges')).toBeVisible()
    await dragByFinger(page, cell(friday).getByText('Oil the hinges'), cell(tuesday))
    await expect(cell(tuesday).getByText('Oil the hinges')).toBeVisible()
  })
})

test.describe('With a finger @journal @mobile', () => {
  const { defaultBrowserType: _, ...iPhone13 } = devices['iPhone 13']
  // The menus on the way to a drag open and close at once; a list scrolls under one held at its
  // end only with `motion` on.
  test.use({ ...iPhone13, contextOptions: { reducedMotion: 'reduce' } })

  async function openJournal(page: Page, mode: string): Promise<void> {
    await page.getByRole('button', { name: /^Journal view mode/ }).tap()
    await activePopover(page).getByRole('button', { name: mode, exact: true }).tap()
  }

  /** Week on the next one, with a task due on its Tuesday in view. */
  async function taskOnTuesday(page: Page): Promise<{ id: string; task: Locator }> {
    await waitForBoot(page)
    const [id] = (await seedSearchBlocks(page, [
      { content: 'Oil the hinges', todo: 'TODO', due: TUESDAY },
    ])) as [string]
    await openJournal(page, 'Week')
    await page.getByRole('button', { name: 'Next week' }).tap()
    const task = row(day(page, TUESDAY), 'Oil the hinges')
    await task.scrollIntoViewIfNeeded()
    return { id, task }
  }

  test('in Week a held task goes to a day, and let go where it is it opens its menu @journal @mobile', async ({
    page,
  }) => {
    const { id, task } = await taskOnTuesday(page)

    const at = await centerOf(task, 'the task')
    const menu = page.getByRole('dialog', { name: 'Block actions' })
    await withTouch(page, async (touch) => {
      await touch.start(at.x, at.y)
      await expect(card(page)).toBeVisible()
      const lifted = await card(page).boundingBox()
      expect(lifted && lifted.y + lifted.height, 'above the finger').toBeLessThan(at.y)
      await expect(menu).toHaveCount(0)
      await touch.end()
    })
    await expect(card(page)).toHaveCount(0)
    await expect(menu.getByRole('button', { name: 'Tomorrow' })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(menu).toHaveCount(0)
    expect(await datesOf(page, id)).toEqual({ due_date: TUESDAY, scheduled_date: null })

    await dragByFinger(page, task, heading(page, WEDNESDAY))
    await expect(row(day(page, WEDNESDAY), 'Oil the hinges')).toBeVisible()
    await expect(menu).toHaveCount(0)
    await undo(page, /“Oil the hinges” is due Wed,\s/)
    await expect(task).toBeVisible()
  })

  test('in Week a swipe on a task scrolls, a second finger leaves the one held where it is, and a tap opens it @journal @mobile', async ({
    page,
  }) => {
    const { id, task } = await taskOnTuesday(page)
    await withTouch(page, async (touch) => {
      const { x, y } = await centerOf(task, 'the task')
      await touch.start(x, y)
      for (let i = 1; i <= 10; i++) await touch.move(x, y - i * 10)
      await expect(card(page)).toHaveCount(0)
      await touch.end()
    })

    const wednesday = heading(page, WEDNESDAY)
    await task.scrollIntoViewIfNeeded()
    await withTouch(page, async (touch) => {
      const from = await centerOf(task, 'the task')
      await touch.start(from.x, from.y)
      await expect(card(page)).toBeVisible()
      await carryOver(from, wednesday, touch.move)
      const held = await centerOf(wednesday, 'Wednesday')
      const other = await centerOf(heading(page, TUESDAY), 'Tuesday')
      await touch.start(held.x, held.y, other)
      await touch.move(held.x, held.y, { x: other.x + 5, y: other.y + 5 })
      await touch.move(held.x, held.y, other)
      await renderedFrame(page)
      await expect(zone(page, WEDNESDAY)).toHaveAttribute('data-drop-over')
      await touch.end()
    })
    await dndClickGuardLifted(page)
    await expect.poll(async () => (await datesOf(page, id)).due_date).toBe(WEDNESDAY)
    await undo(page, /“Oil the hinges” is due Wed,\s/)

    await task.getByText('Oil the hinges').tap()
    await expect(page.getByTestId('header-label')).not.toContainText('Journal')
  })

  test('in the Agenda a held task goes to a day down the list @journal @mobile', async ({
    page,
  }) => {
    await waitForBoot(page)
    const [late] = (await seedSearchBlocks(page, [
      { content: 'Oil the hinges', todo: 'TODO', due: -9 },
      { content: 'Paint the door', todo: 'TODO', due: 0 },
      { content: 'Someday', todo: 'TODO' },
      { content: 'Call the plumber', todo: 'TODO', due: 1 },
    ])) as [string]
    await openJournal(page, 'Agenda')
    const list = await groupAgendaBy(page, 'Date')
    const tomorrow = list.getByRole('heading').filter({ hasText: /^Tomorrow/ })
    const overdue = list.getByTestId('agenda-results-item').filter({ hasText: 'Oil the hinges' })
    await dragByFinger(
      page,
      overdue,
      // The list scrolls while the task is held over the bar at its end.
      page.getByTestId('phone-nav-capture'),
      tomorrow,
    )
    await expect.poll(async () => (await datesOf(page, late)).due_date).toBe(dayFromToday(1))
    await undo(page, '“Oil the hinges” is due tomorrow')
    await expect.poll(async () => (await datesOf(page, late)).due_date).toBe(dayFromToday(-9))
  })

  test('in the Agenda the field of a row’s own date editor takes a tap @journal @mobile', async ({
    page,
  }) => {
    await waitForBoot(page)
    await seedSearchBlocks(page, [{ content: 'Oil the hinges', todo: 'TODO', due: -9 }])
    await openJournal(page, 'Agenda')
    const task = page.getByTestId('agenda-results-item').filter({ hasText: 'Oil the hinges' })
    await task.locator('[data-date-kind="due"]').tap()
    const field = page.getByRole('textbox', { name: 'Type a date' })
    await field.blur()
    await field.tap()
    await expect(field).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(field).toHaveCount(0)
  })

  /** Day, scrolled to its tasks: one due today, one without a date. */
  async function taskOfToday(page: Page): Promise<{ id: string; task: Locator; noDate: Locator }> {
    await waitForBoot(page)
    const [id] = (await seedSearchBlocks(page, [
      { content: 'Paint the door', todo: 'TODO', due: 0 },
      { content: 'Someday', todo: 'TODO' },
    ])) as [string]
    await openJournal(page, 'Day')
    const task = page
      .getByTestId('due-panel')
      .getByTestId('due-panel-item')
      .filter({ hasText: 'Paint the door' })
    const noDate = page.getByTestId('due-panel-tab-noDate')
    // The day's own rows are drawn first; the other open tasks come in above them.
    await expect(noDate).toHaveText('No date 1')
    await showPanel(page)
    return { id, task, noDate }
  }

  /** The panel from its tabs on, its rows clear of the toasts. */
  const showPanel = (page: Page) =>
    page.getByTestId('due-panel').evaluate((el) => el.scrollIntoView())

  test('in Day a held task goes to No date, at the end of the tabs that do not fit @journal @mobile', async ({
    page,
  }) => {
    const { id, task, noDate } = await taskOfToday(page)
    await motion(page)
    const from = await centerOf(task, 'the task')
    await withTouch(page, async (touch) => {
      await touch.start(from.x, from.y)
      await expect(card(page)).toBeVisible()
      // The tabs do not all fit: held at their end, they scroll.
      await expect(noDate).not.toBeInViewport({ ratio: 1 })
      const { y } = await centerOf(noDate, 'No date')
      const edge = iPhone13.viewport.width - 20
      for (let i = 1; i <= 10; i++) {
        await touch.move(from.x + ((edge - from.x) * i) / 10, from.y + ((y - from.y) * i) / 10)
      }
      await expect(noDate).toBeInViewport({ ratio: 1 })
      await carryOver({ x: edge, y }, noDate, touch.move)
      await expect(noDate).toHaveAttribute('data-drop-over')
      const held = await card(page).boundingBox()
      expect(held && held.x + held.width, 'in the window').toBeLessThan(iPhone13.viewport.width)
      await touch.end()
    })
    await dndClickGuardLifted(page)
    await expect.poll(async () => (await datesOf(page, id)).due_date).toBeNull()
    await expect(noDate).toHaveText('No date 2')
    await undo(page, '“Paint the door” has no date')
    await expect(noDate).toHaveText('No date 1')
    await expect.poll(async () => (await datesOf(page, id)).due_date).toBe(dayFromToday(0))
  })

  test('in Day a held task goes to the next day @journal @mobile', async ({ page }) => {
    const { id, task } = await taskOfToday(page)
    await dragByFinger(page, task, page.getByRole('button', { name: 'Next day' }))
    await expect.poll(async () => (await datesOf(page, id)).due_date).toBe(dayFromToday(1))
    await expect(task.getByText('Tomorrow')).toBeVisible()
    await undo(page, '“Paint the door” is due tomorrow')
    await expect(task.getByText('Tomorrow')).toHaveCount(0)
  })

  test('in Day a held task goes through the calendar to another day @journal @mobile', async ({
    page,
  }) => {
    const { id, task } = await taskOfToday(page)
    // Held on its button, the calendar opens under the finger.
    const calendar = page.getByRole('dialog').getByRole('grid')
    const other = dayFromToday(new Date().getDate() > 14 ? -7 : 7)
    await dragByFinger(
      page,
      task,
      page.getByRole('button', { name: 'Open calendar picker' }),
      calendar.locator(`[data-drop-date="${other}"]`),
    )
    await expect.poll(async () => (await datesOf(page, id)).due_date).toBe(other)
    await expect(calendar).toHaveCount(0)
  })

  test.describe(() => {
    test.use({ viewport: { width: 1180, height: 820 } })

    test('on a tablet a task held by the name of its page lifts, and opens its own menu @journal @mobile', async ({
      page,
    }) => {
      await waitForBoot(page)
      const [id] = (await seedSearchBlocks(page, [
        { content: 'Oil the hinges', todo: 'TODO', due: 0 },
        { content: 'Paint the door', todo: 'TODO', due: 1 },
      ])) as [string]
      const list = await openAgenda(page, 'Date')
      const link = list
        .getByTestId('agenda-results-item')
        .filter({ hasText: 'Oil the hinges' })
        .getByRole('link')
      const menu = page.getByRole('menu')
      await link.scrollIntoViewIfNeeded()
      await withTouch(page, async (touch) => {
        const { x, y } = await centerOf(link, 'the page name')
        await touch.start(x, y)
        await expect(card(page)).toBeVisible()
        await touch.end()
      })
      await expect(menu.getByRole('menuitem', { name: 'Due today' })).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(menu).toHaveCount(0)

      await dragByFinger(page, link, list.getByRole('heading').filter({ hasText: /^Tomorrow/ }))
      await expect(menu).toHaveCount(0)
      await expect.poll(async () => (await datesOf(page, id)).due_date).toBe(dayFromToday(1))
    })
  })
})
