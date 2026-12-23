import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import { expect, ipc, navigateToView, settleBackend, test, waitForBoot } from './helpers'

/**
 * The Agenda's Sort by and Group by choices survive leaving the Journal and
 * coming back. App renders one view at a time (ViewDispatcher), so the
 * round trip remounts AgendaView and the choices are re-read from where they
 * were kept.
 *
 * A grouped list orders rows by its group's own key chain (AgendaResults) and
 * ignores Sort by, so the row order pins the grouping and only the Sort by
 * list's current choice pins the sort.
 * Default TODO + DOING list (seed.ts), grouped by state:
 *   DOING: Fix login bug (due today, P1), Review pull requests (due today, P2)
 *   TODO:  Submit report (yesterday), Buy groceries (today),
 *          Ship v2.0 release (tomorrow), Design new dashboard (next week)
 * The default grouping, by page, orders them differently.
 */

const BY_STATE = [
  /Fix login bug/,
  /Review pull requests/,
  /Submit report/,
  /Buy groceries/,
  /Ship v2\.0 release/,
  /Design new dashboard/,
]

test('Sort by and Group by choices are kept across a trip to Pages @journal', async ({ page }) => {
  await waitForBoot(page)
  await page.getByRole('tab', { name: 'Agenda view' }).click()
  const view = page.getByRole('button', { name: 'View', exact: true })
  const sortBy = page.getByRole('list', { name: 'Sort by' })
  const groupBy = page.getByRole('list', { name: 'Group by' })
  const current = (list: typeof sortBy, name: string) =>
    expect(list.getByRole('button', { name, exact: true })).toHaveAttribute('aria-current', 'true')

  await view.click()
  await sortBy.getByText('Priority', { exact: true }).click()
  await groupBy.getByText('State', { exact: true }).click()

  const headers = page.getByTestId('agenda-group-header')
  const rows = page.getByTestId('agenda-results-item')
  await current(sortBy, 'Priority')
  await current(groupBy, 'State')
  await page.keyboard.press('Escape')
  await expect(headers).toHaveText([/DOING/, /TODO/])
  await expect(rows).toHaveText(BY_STATE)

  await navigateToView(page, 'Pages')
  await expect(page.getByTestId('agenda-view')).toHaveCount(0)
  await navigateToView(page, 'Agenda')

  await expect(headers).toHaveText([/DOING/, /TODO/])
  await expect(rows).toHaveText(BY_STATE)
  await view.click()
  await current(sortBy, 'Priority')
  await current(groupBy, 'State')
})

/**
 * Group by Date and None, Sort by Date and State. Ungrouped, the rows
 * follow Sort by: by date the overdue task leads and today's DOING tasks
 * precede today's TODO one; by state both DOING tasks lead (BY_STATE). By
 * date, the seed's tasks fall in Overdue, Today, Tomorrow and next week's day.
 */
const BY_DATE = [
  /Submit report/,
  /Fix login bug/,
  /Review pull requests/,
  /Buy groceries/,
  /Ship v2\.0 release/,
  /Design new dashboard/,
]

/** What the Agenda opens on: by date, and within a day the P1 before the P2. */
const BY_DATE_THEN_PRIORITY = [
  /Submit report/,
  /Fix login bug/,
  /Buy groceries/,
  /Review pull requests/,
  /Ship v2\.0 release/,
  /Design new dashboard/,
]

test('Group by Date and None, Sort by Date and State order the rows, and the choice is kept @journal', async ({
  page,
}) => {
  const nextWeek = new Date()
  nextWeek.setDate(nextWeek.getDate() + 7)
  const nextWeekLabel = nextWeek.toLocaleDateString('en', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    ...(nextWeek.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }),
  })
  await waitForBoot(page)
  await page.getByRole('tab', { name: 'Agenda view' }).click()
  const view = page.getByRole('button', { name: 'View', exact: true })
  const sortBy = page.getByRole('list', { name: 'Sort by' })
  const groupBy = page.getByRole('list', { name: 'Group by' })
  const headers = page.getByTestId('agenda-group-header')
  const rows = page.getByTestId('agenda-results-item')

  await expect(headers).toHaveText([
    /^Overdue/,
    /^Today/,
    /^Tomorrow/,
    new RegExp(`^${nextWeekLabel}`),
  ])
  await expect(rows).toHaveText(BY_DATE_THEN_PRIORITY)
  await view.click()
  await sortBy.getByText('Date', { exact: true }).click()
  await expect(rows).toHaveText(BY_DATE)

  await groupBy.getByText('None', { exact: true }).click()
  await expect(headers).toHaveCount(0)
  await expect(rows).toHaveText(BY_DATE)
  await sortBy.getByText('State', { exact: true }).click()
  await expect(rows).toHaveText(BY_STATE)
  await sortBy.getByText('Date', { exact: true }).click()
  await expect(rows).toHaveText(BY_DATE)
  await page.keyboard.press('Escape')

  await navigateToView(page, 'Pages')
  await expect(page.getByTestId('agenda-view')).toHaveCount(0)
  await navigateToView(page, 'Agenda')
  await expect(rows).toHaveText(BY_DATE)
  await expect(headers).toHaveCount(0)
})

test('clicking an Agenda row opens its page on the task @journal @pages', async ({ page }) => {
  await waitForBoot(page)
  await page.getByRole('tab', { name: 'Agenda view' }).click()
  await page.getByTestId('agenda-results-item').getByText('Fix login bug', { exact: true }).click()

  await expect(page.locator('[aria-label="Page title"]')).toHaveText('Projects')
  const task = page.locator(`[data-block-id="${SEED_IDS.BLOCK_PROJ_2}"] [contenteditable="true"]`)
  await expect(task).toBeFocused()
  await expect(task).toHaveText('Fix login bug')
})

test(
  'a failed Agenda load shows an error, and Retry lists the tasks @journal',
  { tag: '@mock-only' },
  async ({ page }) => {
    await waitForBoot(page)
    await page.evaluate(() =>
      (
        window as unknown as { __injectMockError: (cmd: string, message: string) => void }
      ).__injectMockError('filtered_blocks_query', 'agenda query failed'),
    )
    await page.getByRole('tab', { name: 'Agenda view' }).click()
    const error = page.getByRole('alert').filter({ hasText: 'Failed to load agenda' })
    await expect(error).toBeVisible()
    await expect(page.getByTestId('agenda-results-item')).toHaveCount(0)

    await page.evaluate(() =>
      (window as unknown as { __clearMockErrors: () => void }).__clearMockErrors(),
    )
    await error.getByRole('button', { name: 'Retry', exact: true }).click()
    await expect(error).toHaveCount(0)
    await expect(page.getByTestId('agenda-results-item')).toHaveCount(BY_STATE.length)
  },
)

test('Load more lists the tasks past the first page @journal', async ({ page }) => {
  await waitForBoot(page)
  const spaceId = SEED_IDS.SPACE_PERSONAL
  const pageId = await ipc<string>(page, 'create_page_in_space', {
    parentId: null,
    content: 'Agenda paging',
    spaceId,
  })
  const { blocks } = await ipc<{ blocks: Array<{ id: string }> }>(page, 'create_blocks_batch', {
    specs: Array.from({ length: 205 }, (_, i) => ({
      blockType: 'content',
      content: `paging task ${i + 1}`,
      parentId: pageId,
      position: null,
    })),
  })
  await ipc(page, 'set_todo_state_batch', { blockIds: blocks.map((b) => b.id), state: 'TODO' })
  await settleBackend(page)
  await page.getByRole('tab', { name: 'Agenda view' }).click()

  // The seed's six open tasks and the 205 above; a page holds 200.
  const count = page.getByTestId('agenda-view').locator('output.sr-only')
  await expect(count).toHaveText('200 results')
  await expect(page.getByTestId('agenda-partial-order-notice')).toBeVisible()

  await page.getByRole('button', { name: 'Load more tasks', exact: true }).click()
  await expect(count).toHaveText('211 results')
  await expect(page.getByRole('button', { name: 'Load more tasks', exact: true })).toHaveCount(0)
  await expect(page.getByTestId('agenda-partial-order-notice')).toHaveCount(0)
})
