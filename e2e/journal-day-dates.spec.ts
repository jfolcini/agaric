/**
 * Dates on today's journal page (#7590): a task due today does not say so while
 * it rests, its chip is there while the block has focus, and a date changed from
 * that chip is on the task after leaving the view and coming back.
 */

import type { Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import { expectBeside } from './domain'
import {
  activePopover,
  expect,
  focusBlockById,
  navigateToView,
  seedSearchBlocks,
  test,
  waitForBoot,
} from './helpers'

// A Wednesday, so tomorrow is in the same month.
test.beforeEach(({ page }) => page.clock.install({ time: new Date('2026-03-11T12:00:00') }))

async function openDayWithTask(page: Page): Promise<string> {
  await waitForBoot(page)
  const [id] = await seedSearchBlocks(page, [
    { content: 'Water the ferns', todo: 'TODO', due: 0, parentId: SEED_IDS.PAGE_DAILY },
  ])
  if (id === undefined) throw new Error('no task seeded')
  await leaveAndReturn(page)
  return id
}

async function leaveAndReturn(page: Page): Promise<void> {
  await navigateToView(page, 'Pages')
  await expect(page.getByTestId('header-label')).toContainText('Pages')
  await navigateToView(page, 'Journal')
}

test('a task due today shows its date only while it has focus, and a change made there stays @journal @editor', async ({
  page,
}) => {
  const id = await openDayWithTask(page)
  const task = page.locator(`[data-testid="sortable-block"][data-block-id="${id}"]`)
  const chip = task.locator('.due-date-chip')
  await expect(task).toContainText('Water the ferns')
  await expect(chip).toHaveCount(0)

  await focusBlockById(page, id)
  await expect(chip).toHaveText('Today')

  await chip.click()
  const picker = page.getByTestId('date-picker-popup')
  await expect(picker).toBeVisible()
  await picker.getByRole('textbox').fill('tomorrow')
  await page.keyboard.press('Enter')
  await expect(picker).toBeHidden()
  await expect(chip).toHaveText('Tomorrow')

  await leaveAndReturn(page)
  await expect(chip).toHaveText('Tomorrow')
})

test('a task under Today has no chip for today, and its calendar button changes that date @journal', async ({
  page,
}) => {
  await waitForBoot(page)
  await seedSearchBlocks(page, [{ content: 'Post the parcel', todo: 'TODO', due: 0 }])
  await leaveAndReturn(page)
  const row = page
    .getByTestId('due-panel')
    .getByTestId('due-panel-item')
    .filter({ hasText: 'Post the parcel' })
  await expect(row).toBeVisible()
  await expect(row.locator('.due-date-chip')).toHaveCount(0)

  await row.hover()
  await row.getByRole('button', { name: /reschedule/i }).click()
  await activePopover(page)
    .locator('[role="gridcell"][data-day="2026-03-12"]')
    .getByRole('button')
    .click()
  await expect(row.locator('.due-date-chip')).toHaveText('Tomorrow')

  await leaveAndReturn(page)
  await expect(row.locator('.due-date-chip')).toHaveText('Tomorrow')
})

test('the calendar button of a task planned for today moves that date, not its later due date @journal', async ({
  page,
}) => {
  await waitForBoot(page)
  await seedSearchBlocks(page, [{ content: 'Paint the fence', todo: 'TODO', due: 2, scheduled: 0 }])
  await leaveAndReturn(page)
  const row = page
    .getByTestId('due-panel')
    .getByTestId('due-panel-item')
    .filter({ hasText: 'Paint the fence' })
  await expect(row.locator('.due-date-chip')).toHaveText('Friday')
  await expect(row.locator('.scheduled-chip')).toHaveCount(0)

  await row.hover()
  await row.getByRole('button', { name: /reschedule/i }).click()
  await activePopover(page)
    .locator('[role="gridcell"][data-day="2026-03-12"]')
    .getByRole('button')
    .click()
  await expect(row.locator('.scheduled-chip')).toHaveText('Tomorrow')

  await leaveAndReturn(page)
  await expect(row.locator('.scheduled-chip')).toHaveText('Tomorrow')
  await expect(row.locator('.due-date-chip')).toHaveText('Friday')
})

test('Tab reaches the date of a task due today that is not being edited @journal @editor', async ({
  page,
}) => {
  const id = await openDayWithTask(page)
  const task = page.locator(`[data-testid="sortable-block"][data-block-id="${id}"]`)
  const chip = task.locator('.due-date-chip')
  await expect(task).toContainText('Water the ferns')
  await expect(chip).toHaveCount(0)

  const marker = task.getByTestId('task-marker')
  await marker.focus()
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Tab')
  await expect(marker).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(chip).toBeFocused()
  const place = await chip.boundingBox()
  await page.keyboard.press('Enter')
  const picker = page.getByTestId('date-picker-popup')
  // The chip shows only while its row has the focus, which the picker takes.
  await expect(picker.getByRole('textbox')).toBeFocused()
  await expectBeside(picker, place)
  await picker.getByRole('textbox').fill('tomorrow')
  await page.keyboard.press('Enter')
  await expect(picker).toBeHidden()
  await expect(chip).toHaveText('Tomorrow')
})

test('closing a task row’s date editor leaves no tooltip over the title @journal', async ({
  page,
}) => {
  await waitForBoot(page)
  await seedSearchBlocks(page, [{ content: 'Post the parcel', todo: 'TODO', due: -2 }])
  await leaveAndReturn(page)
  const chip = page
    .getByTestId('due-panel-item')
    .filter({ hasText: 'Post the parcel' })
    .locator('.due-date-chip')
  await chip.click()
  await expect(page.getByTestId('due-date-popover')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('due-date-popover')).toBeHidden()
  await expect(chip).toBeFocused()
  await page.mouse.move(0, 0)
  await expect(page.getByRole('tooltip', { name: /^Due / })).toHaveCount(0)

  // The next focus that a keyboard brings opens it again.
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Tab')
  await expect(chip).toBeFocused()
  await expect(page.getByRole('tooltip', { name: /^Due / })).toBeVisible()
})

for (const [where, viewport] of [
  ['beside the notes', { width: 1440, height: 900 }],
  ['on a phone', { width: 400, height: 900 }],
] as const) {
  test(`grouped by page ${where}, a row under Today with no chip takes one line @journal @mobile`, async ({
    page,
  }) => {
    // Set before the boot: a resize moves the panel, so the row could move while it is measured.
    await page.setViewportSize(viewport)
    await page.addInitScript(() => localStorage.setItem('agaric:duePanel:groupBy', 'page'))
    await waitForBoot(page)
    await seedSearchBlocks(page, [{ content: 'Post the parcel', todo: 'TODO', due: 0 }])
    await leaveAndReturn(page)
    const row = page
      .getByTestId('due-panel')
      .getByTestId('due-panel-item')
      .filter({ hasText: 'Post the parcel' })
    const [text = NaN, marker, reschedule] = await row.evaluate((node) =>
      ['.due-panel-item-text', '[data-testid="task-marker"]', '[data-testid="reschedule-btn"]'].map(
        (part) => {
          const box = node.querySelector(part)?.getBoundingClientRect()
          return box === undefined ? NaN : box.top + box.height / 2
        },
      ),
    )
    for (const control of [marker, reschedule]) {
      expect(Math.abs(text - (control ?? NaN))).toBeLessThanOrEqual(3)
    }
  })
}
