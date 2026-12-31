// @real-backend
import type { Locator, Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  activeDialog,
  activePopover,
  expect,
  focusBlockById,
  ipc,
  navigateToView,
  openPage,
  reopenPage,
  settleBackend,
  test,
  ungroupAgenda,
  waitForBoot,
} from './helpers'

/**
 * Editing a block's dates through the two date pickers:
 *
 *   - The Agenda due-date chip opens `DateChipEditor` (`BlockListItem.tsx`):
 *     a natural-language input parsed by `parseDate` (`src/lib/parse-date.ts`),
 *     Enter applies the parsed date, Escape closes the popover unchanged.
 *   - The journal Due panel's task rows carry the same chip: a date
 *     set on an Overdue row, due or scheduled, moves the task to the Today
 *     tab.
 *   - The toolbar Date menu's "Set scheduled date" opens `BlockDatePicker`; a calendar
 *     day becomes the block's scheduled date.
 *
 * All persist through a command of the backend, so each test
 * reads the chip, then leaves the view and comes back (the remount re-queries)
 * and reads it again. The mock shows a failure of either path, so the spec
 * lives in `e2e/`.
 *
 * The clock is pinned to Wednesday 2026-03-11 so every parsed date is fixed:
 * `+3d` is Saturday, Mar 14, `next monday` Mar 16, `Apr 15` this year's Apr 15. The
 * clock is the browser's only, so each Agenda and Due panel test dates the
 * tasks it edits itself: "Submit report" (BLOCK_OVERDUE_1) due yesterday,
 * Mar 10.
 */

const PINNED_NOW = new Date('2026-03-11T12:00:00')

test.beforeEach(async ({ page }) => {
  await page.clock.install({ time: PINNED_NOW })
  await waitForBoot(page)
})

async function openAgenda(page: Page): Promise<void> {
  await navigateToView(page, 'Journal')
  await page.getByRole('tab', { name: 'Agenda view' }).click()
  await expect(page.getByTestId('agenda-view')).toBeVisible()
}

function submitReportChip(page: Page): Locator {
  return page
    .getByTestId('agenda-results-item')
    .filter({ hasText: 'Submit report' })
    .locator('.due-date-chip')
}

/** Open the chip's editor and type `input`, waiting for the parse preview. */
async function typeIntoChipEditor(page: Page, input: string, parsed: string): Promise<Locator> {
  await submitReportChip(page).click()
  const popover = activePopover(page)
  const field = popover.getByRole('textbox', { name: 'Type a date' })
  await expect(field).toBeFocused()
  await field.fill(input)
  // Enter applies only once the debounced parse has produced a preview.
  await expect(popover.getByText(`${parsed} · Enter`, { exact: true })).toBeVisible()
  return popover
}

async function leaveAndReturnToAgenda(page: Page): Promise<void> {
  await navigateToView(page, 'Tags')
  await expect(page.getByTestId('header-label')).toContainText('Tags')
  await openAgenda(page)
}

test.describe('Agenda due-date chip editor @editor @journal', () => {
  test.beforeEach(async ({ page }) => {
    await ipc(page, 'set_property', {
      blockId: SEED_IDS.BLOCK_OVERDUE_1,
      key: 'due_date',
      value: { value_date: '2026-03-10' },
    })
  })

  for (const { input, parsed, chip } of [
    { input: '+3d', parsed: 'Sat, Mar 14, 2026', chip: 'Saturday' },
    { input: 'next monday', parsed: 'Mon, Mar 16, 2026', chip: 'Monday' },
    { input: 'Apr 15', parsed: 'Wed, Apr 15, 2026', chip: 'Apr 15' },
  ]) {
    test(`"${input}" + Enter moves the due date and it persists`, async ({ page }) => {
      await openAgenda(page)
      await ungroupAgenda(page)
      await expect(submitReportChip(page)).toHaveText('Yesterday')

      const popover = await typeIntoChipEditor(page, input, parsed)
      await page.keyboard.press('Enter')
      await expect(popover).toBeHidden()
      await expect(submitReportChip(page)).toHaveText(chip)

      await leaveAndReturnToAgenda(page)
      await expect(submitReportChip(page)).toHaveText(chip)
    })
  }

  test('Escape closes the editor without changing the due date', async ({ page }) => {
    await openAgenda(page)
    await expect(submitReportChip(page)).toHaveText('Yesterday')

    const popover = await typeIntoChipEditor(page, '+3d', 'Sat, Mar 14, 2026')
    await page.keyboard.press('Escape')
    await expect(popover).toBeHidden()
    await expect(submitReportChip(page)).toHaveText('Yesterday')

    await leaveAndReturnToAgenda(page)
    await expect(submitReportChip(page)).toHaveText('Yesterday')
  })
})

async function leaveAndReturnToJournal(page: Page): Promise<void> {
  await navigateToView(page, 'Tags')
  await expect(page.getByTestId('header-label')).toContainText('Tags')
  await navigateToView(page, 'Journal')
}

test.describe('Due panel row date chips @editor @journal', () => {
  test.beforeEach(async ({ page }) => {
    // Both overdue: one due yesterday, one scheduled two days ago with no due date.
    await ipc(page, 'set_due_date', { blockId: SEED_IDS.BLOCK_OVERDUE_1, date: '2026-03-10' })
    await ipc(page, 'set_due_date', { blockId: SEED_IDS.BLOCK_PROJ_4, date: null })
    await ipc(page, 'set_scheduled_date', { blockId: SEED_IDS.BLOCK_PROJ_4, date: '2026-03-09' })
    await settleBackend(page)
    // The panel mounted at boot: remount it so it reads those dates.
    await leaveAndReturnToJournal(page)
  })

  for (const { task, before } of [
    { task: 'Submit report', before: 'Yesterday' },
    { task: 'Design new dashboard', before: '2d ago' },
  ]) {
    test(`an Overdue row's "${before}" chip set to "today" moves the task to the Today tab and it persists`, async ({
      page,
    }) => {
      const panel = page.getByTestId('due-panel')
      const row = panel.getByTestId('due-panel-item').filter({ hasText: task })
      const showTab = async (name: string) => {
        await panel.getByRole('tab', { name: new RegExp(`^${name}`) }).click()
        await expect(panel.getByRole('tab', { name: new RegExp(`^${name}`) })).toHaveAttribute(
          'aria-selected',
          'true',
        )
      }

      await showTab('Overdue')
      await row.getByText(before, { exact: true }).click()
      const popover = activePopover(page)
      const field = popover.getByRole('textbox', { name: 'Type a date' })
      await expect(field).toBeFocused()
      await field.fill('today')
      await expect(popover.getByText('Wed, Mar 11, 2026 · Enter', { exact: true })).toBeVisible()
      await page.keyboard.press('Enter')
      await expect(popover).toBeHidden()
      await expect(row).toHaveCount(0)

      for (const pass of ['now', 'after a remount']) {
        if (pass !== 'now') await leaveAndReturnToJournal(page)
        await showTab('Today')
        // Its heading says the date, so the row does not.
        await expect(row).toBeVisible()
        await expect(row.locator('time')).toHaveCount(0)
        await showTab('Overdue')
        await expect(row).toHaveCount(0)
      }
    })
  }
})

test('toolbar Set scheduled date: the picked day becomes a scheduled chip that persists @editor @journal', async ({
  page,
}) => {
  await openPage(page, 'Getting Started')
  await focusBlockById(page, SEED_IDS.BLOCK_GS_1)
  await page.getByRole('button', { name: 'Date', exact: true }).click()
  await page
    .getByTestId('toolbar-date-menu')
    .getByRole('button', { name: 'Set scheduled date' })
    .click()

  const picker = activeDialog(page)
  await expect(picker).toHaveAttribute('data-testid', 'date-picker-popup')
  await picker.locator('[role="gridcell"][data-day="2026-03-20"]').getByRole('button').click()
  await expect(picker).toBeHidden()

  const chip = page.getByRole('button', { name: /Scheduled .*March 20/ })
  await expect(chip).toBeVisible()

  await reopenPage(page, 'Getting Started')
  await expect(chip).toBeVisible()
})

test('the block menu’s days under Due date set the block’s, and No date takes it away @editor @journal', async ({
  page,
}) => {
  await openPage(page, 'Getting Started')
  const block = page
    .getByTestId('sortable-block')
    .and(page.locator(`[data-block-id="${SEED_IDS.BLOCK_GS_1}"]`))
  const chip = block.locator('.due-date-chip')
  const pick = async (day: RegExp): Promise<void> => {
    await block.getByTestId('block-static').click({ button: 'right' })
    const menu = page.getByRole('menu', { name: 'Block actions' })
    await menu.getByRole('menuitem', { name: 'Due date' }).click()
    await menu.getByRole('menuitem', { name: day }).click()
    await expect(menu).toHaveCount(0)
  }

  for (const [day, shown] of [
    [/^Today/, 'Today'],
    [/^Tomorrow/, 'Tomorrow'],
    [/^Next week/, 'Monday'],
  ] as const) {
    await pick(day)
    await expect(chip).toHaveText(shown)
  }
  await reopenPage(page, 'Getting Started')
  await expect(chip).toHaveText('Monday')

  await pick(/^No date/)
  await expect(chip).toHaveCount(0)
  await reopenPage(page, 'Getting Started')
  await expect(block).toBeVisible()
  await expect(chip).toHaveCount(0)
})
