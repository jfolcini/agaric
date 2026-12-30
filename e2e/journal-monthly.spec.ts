// @real-backend
import type { Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import { expect, ipc, seedSearchBlocks, test, waitForBoot } from './helpers'

/**
 * Monthly mode, where its cells are too narrow for words, and the journal date
 * picker: a day with a due and a scheduled task shows one dot per source, an empty day shows none, and clicking a
 * dotted Monthly day opens Daily on that date with its journal page and its
 * tasks.
 *
 * The seeded days are in next month: the current month's journal pages are
 * cached at boot (`calendar-page-dates-cache.ts`), and a page created over IPC,
 * unlike one created in the journal, is not merged into that cache. They are
 * dated from the real clock, as the backend dates its seed, and from the 8th
 * on, past every seeded task (due at most a week from today).
 */

/** Day `day` of next month, at local midnight. */
function nextMonthDay(day: number): Date {
  const now = new Date()
  return new Date(now.getFullYear(), now.getMonth() + 1, day)
}

function iso(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

const DOTTED = [nextMonthDay(12), nextMonthDay(26)] as const
const DOTTED_DAYS = DOTTED.map(iso)
const EMPTY = nextMonthDay(19)
const EMPTY_DAY = iso(EMPTY)
const CLICKED = DOTTED[1]

async function seedDay(page: Page, day: string): Promise<void> {
  const journalId = await ipc<string>(page, 'create_page_in_space', {
    parentId: null,
    content: day,
    spaceId: SEED_IDS.SPACE_PERSONAL,
  })
  await seedSearchBlocks(page, [
    { content: `Note for ${day}`, parentId: journalId },
    { content: `Due on ${day}`, todo: 'TODO', due: day },
    { content: `Scheduled on ${day}`, todo: 'TODO', scheduled: day },
  ])
}

test('Monthly mode dots each source on a day, none on an empty day, and a click opens Daily @journal', async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 800 })
  await waitForBoot(page)
  for (const day of DOTTED_DAYS) await seedDay(page, day)

  const viewMode = page.getByRole('button', { name: /^Journal view mode/ })
  await viewMode.click()
  await page.getByRole('button', { name: 'Month', exact: true }).click()
  await page.getByRole('button', { name: 'Next month' }).click()
  await expect(page.getByTestId('date-display')).toHaveText(
    CLICKED.toLocaleDateString('en-US', { month: 'short', year: 'numeric' }),
  )
  const grid = page.getByRole('grid', { name: 'Monthly calendar' })
  const cell = (date: string) => grid.locator(`[role="gridcell"][data-date="${date}"]`)

  // The dots are aria-hidden spans whose colour token is the source type.
  for (const day of DOTTED_DAYS) {
    await expect(cell(day)).toHaveAccessibleName(/, 2 agenda items$/)
    await expect(cell(day).locator('span.bg-date-due-foreground')).toHaveCount(1)
    await expect(cell(day).locator('span.bg-date-scheduled-foreground')).toHaveCount(1)
  }
  await expect(cell(EMPTY_DAY)).toHaveAccessibleName(
    EMPTY.toLocaleDateString('en-US', {
      weekday: 'long',
      month: 'long',
      day: 'numeric',
      year: 'numeric',
    }),
  )
  await expect(cell(EMPTY_DAY).locator('span[aria-hidden="true"]')).toHaveCount(0)

  await cell(iso(CLICKED)).click()

  await expect(viewMode).toHaveAccessibleName('Journal view mode: Day')
  await expect(page.getByTestId('date-display')).toHaveText(
    CLICKED.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
    { useInnerText: true },
  )
  await expect(page.getByText(`Note for ${iso(CLICKED)}`, { exact: true })).toBeVisible()
  const duePanel = page.getByTestId('due-panel')
  await expect(duePanel.getByText(`Due on ${iso(CLICKED)}`)).toBeVisible()
  await expect(duePanel.getByText(`Scheduled on ${iso(CLICKED)}`)).toBeVisible()
})

test('the date picker dots each source on a day and none on an empty day @journal', async ({
  page,
}) => {
  await waitForBoot(page)
  for (const day of DOTTED_DAYS) await seedDay(page, day)

  await page.getByRole('button', { name: /Open calendar picker$/ }).click()
  const picker = page.getByRole('dialog', { name: 'Date picker' })
  await picker.getByRole('button', { name: 'Go to the Next Month' }).click()
  const cell = (date: string) => picker.locator(`[role="gridcell"][data-day="${date}"]`)

  // Page, due and scheduled each have their own colour token.
  for (const day of DOTTED_DAYS) {
    const dots = cell(day).getByTestId('calendar-dots')
    await expect(dots.locator('span.bg-primary')).toHaveCount(1)
    await expect(dots.locator('span.bg-date-due-foreground')).toHaveCount(1)
    await expect(dots.locator('span.bg-date-scheduled-foreground')).toHaveCount(1)
  }
  await expect(picker).toHaveAttribute('aria-busy', 'false')
  await expect(cell(EMPTY_DAY)).toBeVisible()
  await expect(cell(EMPTY_DAY).getByTestId('calendar-dots')).toHaveCount(0)
})

test('an open task with two dates has its dot on the first of them only @journal', async ({
  page,
}) => {
  await waitForBoot(page)
  const [planned, due] = DOTTED_DAYS as [string, string]
  await seedSearchBlocks(page, [
    { content: 'Renew the visa', todo: 'TODO', scheduled: planned, due },
  ])

  await page.getByRole('button', { name: /Open calendar picker$/ }).click()
  const picker = page.getByRole('dialog', { name: 'Date picker' })
  await picker.getByRole('button', { name: 'Go to the Next Month' }).click()
  const dots = (date: string) =>
    picker.locator(`[role="gridcell"][data-day="${date}"]`).getByTestId('calendar-dots')
  await expect(dots(planned).locator('span.bg-date-scheduled-foreground')).toHaveCount(1)
  await expect(picker).toHaveAttribute('aria-busy', 'false')
  await expect(dots(due)).toHaveCount(0)
})

test('a press on a day of the month beside opens it @journal', async ({ page }) => {
  await waitForBoot(page)
  await page.getByRole('tab', { name: 'Monthly view' }).click()
  const grid = page.getByRole('grid', { name: 'Monthly calendar' })
  // A month fills whole weeks only four times in a leap cycle's Februaries: page to one that does not.
  const beside = grid.locator('[role="gridcell"]:not([tabindex])').last()
  if ((await beside.count()) === 0) await page.getByRole('button', { name: 'Next month' }).click()
  const date = new Date(`${await beside.getAttribute('data-date')}T12:00`)
  await beside.click()
  await expect(page.getByRole('tab', { name: 'Daily view' })).toHaveAttribute(
    'aria-selected',
    'true',
  )
  await expect(page.getByTestId('date-display')).toHaveText(
    date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
    { useInnerText: true },
  )
})
