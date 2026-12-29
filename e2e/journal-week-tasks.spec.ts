// @real-backend
import type { Locator, Page } from '@playwright/test'

import { expect, ipc, navigateToView, seedSearchBlocks, test, waitForBoot } from './helpers'

/**
 * Week lists the open tasks of each day under it, and a drag moves the date
 * that put a task there. The week is the next one, whose days all lie ahead
 * and past the seed's tasks.
 */

/** Next week's day, 0 for its Monday, as `YYYY-MM-DD`. */
function nextWeek(day: number): string {
  const d = new Date()
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7) + 7 + day)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
const [WEDNESDAY, THURSDAY, FRIDAY] = [nextWeek(2), nextWeek(3), nextWeek(4)]

async function openNextWeek(page: Page): Promise<void> {
  await navigateToView(page, 'Journal')
  await page.getByRole('tab', { name: 'Weekly view' }).click()
  await page.getByRole('button', { name: 'Next week' }).click()
  await expect(page.locator(`#journal-${FRIDAY}`)).toBeVisible()
}

/** The journal comes back on the week it was left on. */
async function leaveAndReturn(page: Page): Promise<void> {
  await navigateToView(page, 'Pages')
  await expect(page.getByTestId('header-label')).toContainText('Pages')
  await navigateToView(page, 'Journal')
}

const day = (page: Page, iso: string): Locator => page.locator(`#journal-${iso}`)
const row = (list: Locator, text: string): Locator =>
  list.getByTestId('day-task').filter({ hasText: text })

async function dragTo(task: Locator, target: Locator): Promise<void> {
  await task.scrollIntoViewIfNeeded()
  await task.dragTo(target, { steps: 10 })
}

/** With the sidebar open, a week is a list in the one and columns in the other. */
const [LIST, COLUMNS] = [1440, 1680]

for (const [name, width] of [
  ['the list', LIST],
  ['the columns', COLUMNS],
] as const) {
  test.describe(() => {
    test.use({ viewport: { width, height: 1200 } })

    test(`an undated task dragged to a day, then to the next, is there in the day too, in ${name} @journal`, async ({
      page,
    }) => {
      await waitForBoot(page)
      await seedSearchBlocks(page, [{ content: 'Oil the hinges', todo: 'TODO' }])
      await openNextWeek(page)

      const noDate = page.getByRole('region', { name: 'No date' })
      // The columns have it open at their side.
      if (width === LIST) await noDate.getByRole('button', { name: /^No date/ }).click()
      await dragTo(row(noDate, 'Oil the hinges'), day(page, THURSDAY).getByRole('heading'))
      await expect(row(day(page, THURSDAY), 'Oil the hinges')).toBeVisible()
      await expect(row(noDate, 'Oil the hinges')).toHaveCount(0)

      await dragTo(
        row(day(page, THURSDAY), 'Oil the hinges'),
        day(page, FRIDAY).getByRole('heading'),
      )
      await expect(row(day(page, FRIDAY), 'Oil the hinges')).toBeVisible()
      await expect(row(day(page, THURSDAY), 'Oil the hinges')).toHaveCount(0)

      await leaveAndReturn(page)
      await expect(row(day(page, FRIDAY), 'Oil the hinges')).toBeVisible()
      await expect(row(day(page, THURSDAY), 'Oil the hinges')).toHaveCount(0)
      await day(page, FRIDAY).getByRole('heading').getByRole('button').click()
      await expect(
        page.getByTestId('due-panel-item').filter({ hasText: 'Oil the hinges' }),
      ).toBeVisible()
    })

    test(`a task planned for one day and due on another moves only the date it is dragged by, in ${name} @journal`, async ({
      page,
    }) => {
      await waitForBoot(page)
      const [id] = await seedSearchBlocks(page, [
        { content: 'Send the parcel', todo: 'TODO', scheduled: WEDNESDAY, due: FRIDAY },
      ])
      await openNextWeek(page)
      await expect(row(day(page, FRIDAY), 'Send the parcel')).toBeVisible()

      await dragTo(
        row(day(page, WEDNESDAY), 'Send the parcel'),
        day(page, THURSDAY).getByRole('heading'),
      )
      await expect(row(day(page, THURSDAY), 'Send the parcel')).toBeVisible()
      await expect(row(day(page, WEDNESDAY), 'Send the parcel')).toHaveCount(0)
      await expect(row(day(page, FRIDAY), 'Send the parcel')).toBeVisible()
      expect(await ipc(page, 'get_block', { blockId: id })).toMatchObject({
        scheduled_date: THURSDAY,
        due_date: FRIDAY,
      })
    })
  })
}

test('a long task shortens itself before its page’s name @journal', async ({ page }) => {
  await page.setViewportSize({ width: LIST, height: 1200 })
  await waitForBoot(page)
  await seedSearchBlocks(page, [
    { content: `Water ${'every plant in the house and '.repeat(12)}`, todo: 'TODO', due: FRIDAY },
  ])
  await openNextWeek(page)
  const name = row(day(page, FRIDAY), 'Water').locator('span.truncate').last()
  await expect(name).toBeVisible()
  expect(await name.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
})
