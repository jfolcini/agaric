import type { Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  activePopover,
  expect,
  navigateToView,
  seedSearchBlocks,
  test,
  waitForBoot,
} from './helpers'

/**
 * The Due panel's tabs on today's page and another day's list,
 * and its overdue rows (the chip that says how late, and the click that opens
 * the task on its page). Both are frontend behaviour over rows the mock serves as
 * the backend does (`list_blocks` agenda date, `query_by_property` on
 * `todo_state`), so the mock lane can show either one failing.
 *
 * The clock is pinned so "today", "3 days ago" and "next week" are fixed dates
 * and the day count never straddles a DST change or a month boundary by luck.
 */

const TODAY = new Date('2026-10-14T10:00:00')

/** Leave and re-enter the journal so the Due panel refetches what a spec seeded. */
async function refetchDuePanel(page: Page): Promise<void> {
  await navigateToView(page, 'Pages')
  await navigateToView(page, 'Journal')
}

test.beforeEach(async ({ page }) => {
  await page.clock.install({ time: TODAY })
  await waitForBoot(page)
})

test('today’s tabs list a task under its date’s tab, and a past day lists its own tasks @journal', async ({
  page,
}) => {
  // Dates are days from the pinned today (a Wednesday); the blocks land under
  // the seeded Projects page.
  await seedSearchBlocks(page, [
    { content: 'Plan the offsite', todo: 'TODO', scheduled: 2 },
    { content: 'Book the venue', todo: 'TODO', due: 9 },
    { content: 'Renew passport', todo: 'TODO', due: -3 },
  ])
  await refetchDuePanel(page)

  const panel = page.getByTestId('due-panel')
  const rows = panel.getByTestId('due-panel-item')
  await expect(panel.getByRole('switch')).toHaveCount(0)
  await panel.getByRole('tab', { name: /^This week \d+$/ }).click()
  await expect(rows.filter({ hasText: 'Plan the offsite' })).toHaveCount(1)
  await expect(rows.filter({ hasText: 'Book the venue' })).toHaveCount(0)
  await panel.getByRole('tab', { name: /^Later \d+$/ }).click()
  await expect(rows.filter({ hasText: 'Book the venue' })).toHaveCount(1)
  await expect(rows.filter({ hasText: 'Plan the offsite' })).toHaveCount(0)

  // Three days back: no tabs, just that day's own task.
  for (let i = 0; i < 3; i++) await page.getByRole('button', { name: 'Previous day' }).click()
  await expect(panel.getByRole('tab')).toHaveCount(0)
  await expect(rows).toHaveText([/Renew passport/])
})

test('Group: Page heads each page’s tasks, kept across views, and tomorrow’s page names its own tab @journal', async ({
  page,
}) => {
  // Tall enough that the windowed list mounts every row and heading.
  await page.setViewportSize({ width: 1280, height: 1400 })
  await seedSearchBlocks(page, [
    { content: 'Plan the offsite', todo: 'TODO', due: 2 },
    // The seeded Meetings page.
    { content: 'Call the plumber', todo: 'TODO', due: 1, parentId: SEED_IDS.PAGE_MEETINGS },
  ])
  await refetchDuePanel(page)

  const panel = page.getByTestId('due-panel')
  const offsite = panel.getByTestId('due-panel-item').filter({ hasText: 'Plan the offsite' })
  const offsitePage = offsite.locator('.due-panel-breadcrumb')
  await expect(offsitePage).toHaveText('Projects')
  await panel.getByTestId('due-panel-group').click()
  await page.getByRole('button', { name: 'Page', exact: true }).click()
  const groups = panel.getByTestId('due-panel-page-group')
  await expect(groups.first()).toBeVisible()
  // Each page's heading, then its rows; a row does not name its page again.
  const order = await panel
    .locator('[data-testid="due-panel-page-group"], [data-testid="due-panel-item"]')
    .evaluateAll((rows) =>
      rows
        .map((row) =>
          row.matches('[data-testid="due-panel-page-group"]')
            ? `# ${row.textContent}`
            : (row.textContent?.match(/Plan the offsite|Call the plumber/)?.[0] ?? null),
        )
        .filter((label) => label !== null),
    )
  expect(order[order.indexOf('Plan the offsite') - 1]).toBe('# Projects')
  expect(order[order.indexOf('Call the plumber') - 1]).toBe('# Meetings')
  await expect(offsitePage).toBeHidden()

  // Kept per device, like the Agenda's grouping.
  await refetchDuePanel(page)
  await expect(panel.getByTestId('due-panel-group')).toHaveText(/Group: Page/)
  await expect(groups.first()).toBeVisible()

  // Tomorrow's page: today's seeded task is not late there, nor on that page at all.
  await page.getByRole('button', { name: 'Next day' }).click()
  await panel.getByRole('tab', { name: /^Tomorrow \d+$/ }).click()
  await expect(
    panel.getByTestId('due-panel-item').filter({ hasText: 'Call the plumber' }),
  ).toHaveCount(1)
  await panel.getByRole('tab', { name: /^All \d+$/ }).click()
  await expect(
    panel.getByTestId('due-panel-item').filter({ hasText: 'Submit report' }),
  ).toHaveCount(1)
  await expect(
    panel.getByTestId('due-panel-item').filter({ hasText: 'Fix login bug' }),
  ).toHaveCount(0)
  await panel.getByRole('tab', { name: /^This week \d+$/ }).click()
  await expect(
    panel.getByTestId('due-panel-item').filter({ hasText: 'Plan the offsite' }),
  ).toHaveCount(1)
})

test('an overdue task reads "3d ago" and a click opens it focused on its page @journal @editor', async ({
  page,
}) => {
  const [id] = await seedSearchBlocks(page, [{ content: 'Renew passport', todo: 'TODO', due: -3 }])
  await refetchDuePanel(page)

  const row = page
    .getByTestId('due-panel')
    .getByTestId('due-panel-item')
    .filter({ hasText: 'Renew passport' })
  await expect(row.locator('.due-date-chip')).toHaveText('3d ago')

  await row.click()
  await expect(page.getByRole('textbox', { name: 'Page title' })).toHaveText('Projects')
  const editor = page.locator(
    `[data-block-id="${id}"] [data-testid="block-editor"] [contenteditable="true"]`,
  )
  await expect(editor).toBeFocused()
  await expect(editor).toHaveText('Renew passport')
})

// Hundreds of open tasks are common: the panel mounts the rows in view, not all of them.
test('with 500 open tasks the panel mounts only a window of rows @journal', async ({ page }) => {
  await page.evaluate(() =>
    (window as unknown as { __addMockAgendaItems: (n: number) => string[] }).__addMockAgendaItems(
      500,
    ),
  )
  await refetchDuePanel(page)
  const panel = page.getByTestId('due-panel')
  await expect(panel.getByRole('tab', { name: /^All \d+$/ })).toHaveAccessibleName(/^All 50\d$/)
  await expect(panel.getByTestId('due-panel-item').first()).toBeVisible()
  expect(await panel.getByTestId('due-panel-item').count()).toBeLessThan(50)
  // The window follows a scroll: the first rows leave, later ones mount.
  const row = (text: string) =>
    panel.getByTestId('due-panel-item').filter({ has: page.getByText(text, { exact: true }) })
  const first = row('Agenda load item 1')
  await expect(first).toHaveCount(1)
  // Rows are measured as they mount, so the end moves on the first scroll to it.
  await expect(async () => {
    await page.locator('#main-content').evaluate((el) => el.scrollTo(0, el.scrollHeight))
    await expect(row('Agenda load item 500')).toHaveCount(1, { timeout: 500 })
  }).toPass()
  await expect(first).toHaveCount(0)
})

test('All lists every tab’s tasks under their headings again, and Group: None drops the page headings @journal', async ({
  page,
}) => {
  // Tall enough that the windowed list mounts every row and heading.
  await page.setViewportSize({ width: 1280, height: 1400 })
  await seedSearchBlocks(page, [
    { content: 'Plan the offsite', todo: 'TODO', due: 2 },
    { content: 'Book the venue', todo: 'TODO', due: 9 },
  ])
  await refetchDuePanel(page)

  const panel = page.getByTestId('due-panel')
  const rows = panel.getByTestId('due-panel-item')
  const offsite = rows.filter({ hasText: 'Plan the offsite' })
  const later = panel.getByRole('heading', { name: 'Later', exact: true })
  await panel.getByRole('tab', { name: /^Later \d+$/ }).click()
  await expect(offsite).toHaveCount(0)
  await expect(later).toHaveCount(0)
  await panel.getByRole('tab', { name: /^All \d+$/ }).click()
  await expect(offsite).toHaveCount(1)
  await expect(rows.filter({ hasText: 'Book the venue' })).toHaveCount(1)
  await expect(panel.getByRole('heading', { name: 'This week', exact: true })).toBeVisible()
  await expect(later).toBeVisible()

  const group = panel.getByTestId('due-panel-group')
  const pageGroups = panel.getByTestId('due-panel-page-group')
  await group.click()
  await activePopover(page).getByRole('button', { name: 'Page', exact: true }).click()
  await expect(pageGroups.first()).toBeVisible()
  await group.click()
  await activePopover(page).getByRole('button', { name: 'None', exact: true }).click()
  await expect(group).toHaveText(/Group: None/)
  await expect(pageGroups).toHaveCount(0)
  await expect(offsite.locator('.due-panel-breadcrumb')).toHaveText('Projects')
  await expect(later).toBeVisible()
})
