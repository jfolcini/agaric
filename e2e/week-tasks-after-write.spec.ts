// @real-backend
import { expect, navigateToView, test, typeSlashCommand, waitForBoot } from './helpers'

/**
 * The week's list of a day's tasks follows a date set in that view.
 *
 * `/due` writes `due_date`; the list reads the open tasks once the change feed
 * says that they changed, which the real backend does in the background, after
 * the command answered. This spec's bridge starts every background batch a
 * second late, and the spec never leaves the week between the write and the
 * list. Finishing the task takes it off the list again.
 */
test.use({ slowMaterializerMs: 1000 })

const TASK = 'listed once it is due'

function iso(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

test('the week lists a task under the day it was just made due, without leaving the view @journal @editor', async ({
  page,
}) => {
  // Another day of this week than today, whose own notes hold the task.
  const now = new Date()
  const other = new Date(now)
  other.setDate(now.getDate() + (now.getDay() === 0 ? -1 : 1))

  await waitForBoot(page)
  await navigateToView(page, 'Journal')
  await page.getByRole('tab', { name: 'Weekly view' }).click()
  const today = page.locator(`section[id="journal-${iso(now)}"]`)
  await today.scrollIntoViewIfNeeded()

  await today.getByRole('button', { name: 'Add block', exact: true }).click()
  await expect(today.locator('[data-testid="block-editor"] [contenteditable="true"]')).toBeFocused()
  await page.keyboard.type(TASK)
  await typeSlashCommand(page, 'todo')
  await page.locator('#suggestion-todo').click()
  await typeSlashCommand(page, 'due')
  await page.locator('#suggestion-due').click()
  const picker = page.locator('[data-testid="date-picker-popup"]')
  await picker.getByRole('textbox').fill(iso(other))
  await page.keyboard.press('Enter')
  await expect(picker).toBeHidden()

  const listed = page
    .locator(`section[id="journal-${iso(other)}"]`)
    .getByTestId('day-task')
    .filter({ hasText: TASK })
  await expect(listed).toBeVisible()

  // Finished, it is no longer due.
  const marker = today
    .locator('[data-testid="sortable-block"]', { hasText: TASK })
    .getByTestId('task-marker')
  await marker.click()
  await expect(marker).toHaveAttribute('aria-label', 'Done')
  await expect(listed).toHaveCount(0)
})
