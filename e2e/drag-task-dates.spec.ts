import type { Locator, Page } from '@playwright/test'

import {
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

      await toast(page, /“Oil the hinges” is due Thu, /)
        .getByRole('button', { name: 'Undo' })
        .click()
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
  const block = (page: Page, id: string): Locator =>
    page.locator(`[data-testid="sortable-block"][data-block-id="${id}"]`)
  async function grip(page: Page, id: string): Promise<Locator> {
    await block(page, id).scrollIntoViewIfNeeded()
    await block(page, id).hover()
    return block(page, id).getByTestId('drag-handle')
  }

  test('a task in the notes is lifted by its grip: in its day it reorders, over another it changes the date @journal @editor', async ({
    page,
  }) => {
    await waitForBoot(page)
    const [first, second, , line] = (await writeWednesday(page)) as [string, string, string, string]
    await openNextWeek(page)
    await day(page, WEDNESDAY).scrollIntoViewIfNeeded()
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

    // A line that is no task goes nowhere, and is not reordered either.
    const before = await order()
    await carry(page, await grip(page, line), heading(page, THURSDAY))
    await expect(page.locator('[data-drop-over]')).toHaveCount(0)
    await letGo(page)
    expect(await order()).toEqual(before)
    expect(await datesOf(page, line)).toEqual({ due_date: null, scheduled_date: null })
  })

  test('selected tasks go to another day together @journal @editor', async ({ page }) => {
    await waitForBoot(page)
    const [first, second, third, line] = (await writeWednesday(page)) as [
      string,
      string,
      string,
      string,
    ]
    await openNextWeek(page)
    await day(page, WEDNESDAY).scrollIntoViewIfNeeded()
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
    await expect(toast(page, /3 tasks moved to Tue, /)).toBeVisible()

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
  await moved.getByRole('button', { name: /^Task: TODO/ }).click()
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
