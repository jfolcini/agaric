import type { Locator, Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import { expect, focusBlock, navigateToView, seedSearchBlocks, test, waitForBoot } from './helpers'

/** Week in seven columns, where the pane is wide enough, on Wed, Mar 11, 2026. */

const [MONDAY, WEDNESDAY, FRIDAY] = ['2026-03-09', '2026-03-11', '2026-03-13']

const day = (page: Page, iso: string): Locator => page.locator(`#journal-${iso}`)
const columns = (page: Page): Locator => page.locator('[data-week-columns]')
const task = (within: Page | Locator, text: string): Locator =>
  within.getByTestId('day-task').filter({ hasText: text })

async function openWeek(page: Page): Promise<void> {
  await navigateToView(page, 'Pages')
  await navigateToView(page, 'Journal')
  await page.getByRole('tab', { name: 'Weekly view' }).click()
  await expect(day(page, FRIDAY)).toBeVisible()
}

const foldSidebar = (page: Page): Promise<void> =>
  page.getByRole('button', { name: 'Collapse sidebar', exact: true }).click()

test.use({ viewport: { width: 1680, height: 900 } })
test.beforeEach(async ({ page }) => {
  await page.clock.install({ time: new Date('2026-03-11T12:00:00') })
  await waitForBoot(page)
})

test('the week is a list beside the sidebar at 1440 px, and columns once it folds @journal', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await openWeek(page)
  await expect(columns(page)).toHaveCount(0)
  await foldSidebar(page)
  await expect(columns(page)).toBeVisible()

  // The title starts where the columns do, and they reach the window's bottom.
  // Polled, because both still move while the sidebar slides shut.
  const left = async (box: Locator): Promise<number> =>
    Math.round((await box.boundingBox())?.x ?? Number.NaN)
  const title = page.getByRole('heading', { level: 1 })
  await expect.poll(async () => (await left(title)) - (await left(columns(page)))).toBe(0)
  const frame = await columns(page).boundingBox()
  expect((frame?.y ?? 0) + (frame?.height ?? 0)).toBeGreaterThan(860)
  expect((frame?.y ?? 0) + (frame?.height ?? 0)).toBeLessThanOrEqual(900)
})

test('text being written is kept when the week turns to columns @journal @editor', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await openWeek(page)
  const editor = await focusBlock(page)
  // Only the save on leaving turns the text into a tag; the draft would keep it as text.
  await editor.pressSequentially(' and moss #mossy')
  await page.setViewportSize({ width: 1680, height: 900 })
  await expect(columns(page)).toBeVisible()
  await day(page, WEDNESDAY).getByRole('heading').getByRole('button').click()
  await expect(page.getByTestId('block-tree').first()).toContainText('and moss')
  await expect(page.getByTestId('tag-ref-chip').filter({ hasText: 'mossy' })).toBeVisible()
})

test('a task ticked in a column is gone after leaving and coming back @journal', async ({
  page,
}) => {
  await seedSearchBlocks(page, [{ content: 'Post the parcel', todo: 'TODO', due: 2 }])
  await openWeek(page)
  await task(day(page, FRIDAY), 'Post the parcel').getByTestId('task-marker').click()
  await openWeek(page)
  await expect(columns(page)).toBeVisible()
  await expect(task(page, 'Post the parcel')).toHaveCount(0)
})

for (const [name, iso] of [
  ['with no notes', FRIDAY],
  ['with notes', WEDNESDAY],
] as const) {
  test(`"+" opens a day ${name}, with the cursor in a new block @journal @editor`, async ({
    page,
  }) => {
    await openWeek(page)
    await day(page, iso).getByRole('button', { name: 'Add block' }).click()
    await expect(page.getByRole('tab', { name: 'Daily view' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    const editor = page.getByRole('textbox', { name: 'Block editor' })
    await expect(editor).toBeFocused()
    await expect(editor).toHaveText('')
    await editor.pressSequentially('moss ledger')
    await openWeek(page)
    await day(page, iso).getByRole('heading').getByRole('button').click()
    await expect(page.getByTestId('block-static').filter({ hasText: 'moss ledger' })).toHaveCount(1)
  })
}

test('nothing is cut or scrolls sideways, and a calendar shown on hover takes no line @journal', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await foldSidebar(page)
  await seedSearchBlocks(page, [
    { content: `Rindfleischetikettierungsgesetz${'x'.repeat(60)}`, todo: 'TODO', due: 2 },
    { content: 'Plain', todo: 'TODO', priority: '1', due: 2 },
  ])
  await openWeek(page)
  const friday = day(page, FRIDAY)
  await expect(task(friday, 'Rindfleisch')).toBeVisible()
  for (const el of [
    page.locator('[data-slot="main-content"]'),
    friday,
    task(friday, 'Rindfleisch'),
  ])
    expect(await el.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(0)

  const row = task(friday, 'Plain')
  const height = await row.evaluate((node) => node.clientHeight)
  // A title and one line under it.
  expect(height).toBeLessThan(60)
  await row.hover()
  await expect(row.getByTestId('reschedule-btn')).toHaveCSS('opacity', '1')
  expect(await row.evaluate((node) => node.clientHeight)).toBe(height)
})

test('what is undated and the names of the days stay in view while a full day scrolls @journal', async ({
  page,
}) => {
  await seedSearchBlocks(page, [
    { content: 'Undated one', todo: 'TODO' },
    ...Array.from({ length: 25 }, (_, i) => ({
      content: `Monday task ${i}`,
      todo: 'TODO' as const,
      due: -2,
    })),
  ])
  await openWeek(page)
  await task(day(page, MONDAY), 'Monday task 24').scrollIntoViewIfNeeded()
  await expect(page.getByRole('heading', { name: /^No date/ })).toBeInViewport()
  await expect(day(page, MONDAY).getByRole('heading')).toBeInViewport()

  // The rows the arrow keys go up to stop below the head.
  const row = (i: number) =>
    day(page, MONDAY)
      .getByTestId('day-task')
      .filter({ has: page.getByRole('button', { name: `Monday task ${i} To do`, exact: true }) })
  await day(page, MONDAY).getByRole('heading').getByRole('button').focus()
  await page.keyboard.press('Tab')
  await page.keyboard.press('End')
  await expect(row(24)).toBeFocused()
  for (let i = 23; i >= 5; i--) await page.keyboard.press('ArrowUp')
  await expect(row(5)).toBeFocused()
  const head = await day(page, MONDAY).getByRole('heading').boundingBox()
  await expect
    .poll(async () => (await row(5).boundingBox())?.y)
    .toBeGreaterThanOrEqual((head?.y ?? 0) + (head?.height ?? 0))

  // Under the title, over the rows: a press there opens the day.
  await day(page, WEDNESDAY).getByRole('heading').getByRole('button').click()
  await expect(page.getByRole('tab', { name: 'Daily view' })).toHaveAttribute(
    'aria-selected',
    'true',
  )
})

test('Tab goes from a day’s head to its first task, arrows go on, and Enter opens @journal', async ({
  page,
}) => {
  await seedSearchBlocks(page, [
    { content: 'First errand', todo: 'TODO', priority: '1', due: 2 },
    { content: 'Second errand', todo: 'TODO', priority: '2', due: 2 },
  ])
  await openWeek(page)
  const friday = day(page, FRIDAY)
  await expect(task(friday, 'Second errand')).toBeVisible()
  await friday.getByRole('heading').getByRole('button').focus()
  await page.keyboard.press('Tab')
  await expect(task(friday, 'First errand')).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(task(friday, 'Second errand')).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('textbox', { name: 'Page title' })).toHaveText('Projects')
})

test('the calendar button of a task with nothing under its title lies beside the title @journal', async ({
  page,
}) => {
  await seedSearchBlocks(page, [
    { content: 'Ask Sam and Jo', todo: 'TODO', parentId: SEED_IDS.PAGE_DAILY, due: 0 },
  ])
  await page.setViewportSize({ width: 1680, height: 900 })
  await openWeek(page)
  const row = task(day(page, WEDNESDAY), 'Ask Sam and Jo')
  await row.hover()
  const words = await row.getByText('Ask Sam and Jo').evaluate((el) => {
    const range = document.createRange()
    range.selectNodeContents(el)
    return Math.max(...Array.from(range.getClientRects(), (r) => r.right))
  })
  const button = await row.getByRole('button', { name: /reschedule/i }).boundingBox()
  expect(button?.x ?? 0).toBeGreaterThanOrEqual(words)
})
