// @real-backend
import type { Locator, Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  activePopover,
  expect,
  getInvokeCalls,
  installIpcRecorder,
  ipc,
  navigateToView,
  pageTitle,
  pickFilterRow,
  settleBackend,
  switchToSpace,
  test,
  waitForBoot,
} from './helpers'

/**
 * The Agenda filter builder narrows the rendered list by state, by priority
 * and by tag, alone and together, and "Clear all" restores the full
 * list. Assertions read the rendered rows, never the IPC payload. The filter
 * outlives opening a task, and an undated task is given a date from its row.
 *
 * Unfiltered, the agenda lists every dated block plus undated tasks: the
 * eight seeded tasks below (seed.ts). The spec adds one tag, `errand`, through
 * the mock IPC: the seeded `work` and `personal` tags are also referenced
 * inline by a Getting Started block, a `block_tag_refs` row the mock does not
 * model, so a filter on them would pin seed drift.
 *
 * | Task                  | State  | Priority | errand |
 * |-----------------------|--------|----------|--------|
 * | Buy groceries         | TODO   | 1        | yes    |
 * | Review pull requests  | DOING  | 2        |        |
 * | Write documentation   | DONE   | 3        |        |
 * | Ship v2.0 release     | TODO   | 1        |        |
 * | Fix login bug         | DOING  | 1        | yes    |
 * | Update dependencies   | DONE   |          |        |
 * | Design new dashboard  | TODO   | 2        | yes    |
 * | Submit report         | TODO   | 1        |        |
 *
 * TODO, priority 1 and errand together match only Buy groceries, and dropping
 * any one of the three admits another task, so the combined case fails if any
 * dimension is ignored.
 */

const PERSONAL = SEED_IDS.SPACE_PERSONAL
// SEED_IDS (src/lib/tauri-mock/seed.ts): BLOCK_DAILY_3, BLOCK_PROJ_2, BLOCK_PROJ_4.
const ERRAND_TASKS = [SEED_IDS.BLOCK_DAILY_3, SEED_IDS.BLOCK_PROJ_2, SEED_IDS.BLOCK_PROJ_4]

const ALL_TASKS = [
  'Buy groceries',
  'Review pull requests',
  'Write documentation',
  'Ship v2.0 release',
  'Fix login bug',
  'Update dependencies',
  'Design new dashboard',
  'Submit report',
]

async function seedErrandTag(page: Page): Promise<void> {
  const tag = await ipc<{ id: string }>(page, 'create_block', {
    blockType: 'tag',
    content: 'errand',
    parentId: null,
    index: null,
    scope: { kind: 'active', space_id: PERSONAL },
    blockId: null,
  })
  for (const blockId of ERRAND_TASKS) await ipc(page, 'add_tag', { blockId, tagId: tag.id })
}

/** The task titles the agenda renders, sorted; one read per poll so a list mid-refetch never mixes. */
async function listedTasks(page: Page): Promise<string[]> {
  const rows = await page.getByTestId('agenda-results-item').allTextContents()
  return rows.map((text) => ALL_TASKS.find((title) => text.includes(title)) ?? text).toSorted()
}

async function expectListed(page: Page, titles: string[]): Promise<void> {
  await expect.poll(() => listedTasks(page)).toEqual(titles.toSorted())
}

async function addFilter(
  page: Page,
  dimension: string,
  pickValue: (popover: Locator) => Promise<void>,
): Promise<void> {
  const popover = await pickFilterRow(page, dimension)
  await pickValue(popover)
  await popover.getByRole('button', { name: 'Add', exact: true }).click()
  await expect(popover).toBeHidden()
}

function check(choice: string) {
  return (popover: Locator) => popover.getByRole('checkbox', { name: choice, exact: true }).check()
}

async function pickErrand(popover: Locator): Promise<void> {
  await popover.getByRole('combobox', { name: 'Search tags...', exact: true }).fill('errand')
  await popover.getByRole('option', { name: /^errand/ }).click()
}

async function clearAllFilters(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Clear all', exact: true }).click()
}

test.describe('Agenda filter builder narrows the rendered list (#5366) @journal @search @editor', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await seedErrandTag(page)
    await page.getByRole('tab', { name: 'Agenda view' }).click()
    await expect(page.getByTestId('agenda-filter-builder')).toBeVisible()
    // The agenda opens on its default TODO + DOING state filter.
    await clearAllFilters(page)
    await expectListed(page, ALL_TASKS)
  })

  test('status alone, then clearing restores the full list', async ({ page }) => {
    await addFilter(page, 'State', check('TODO'))
    await expectListed(page, [
      'Buy groceries',
      'Ship v2.0 release',
      'Design new dashboard',
      'Submit report',
    ])

    await clearAllFilters(page)
    await expectListed(page, ALL_TASKS)
  })

  test('priority alone, then clearing restores the full list', async ({ page }) => {
    await addFilter(page, 'Priority', check('1'))
    await expectListed(page, [
      'Buy groceries',
      'Ship v2.0 release',
      'Fix login bug',
      'Submit report',
    ])

    await clearAllFilters(page)
    await expectListed(page, ALL_TASKS)
  })

  test('tag alone, then clearing restores the full list', async ({ page }) => {
    await addFilter(page, 'Tag', pickErrand)
    await expectListed(page, ['Buy groceries', 'Fix login bug', 'Design new dashboard'])

    await clearAllFilters(page)
    await expectListed(page, ALL_TASKS)
  })

  test('status, priority and tag combine, then clearing restores the full list', async ({
    page,
  }) => {
    await addFilter(page, 'State', check('TODO'))
    await addFilter(page, 'Priority', check('1'))
    await expectListed(page, ['Buy groceries', 'Ship v2.0 release', 'Submit report'])

    await addFilter(page, 'Tag', pickErrand)
    await expectListed(page, ['Buy groceries'])

    await clearAllFilters(page)
    await expectListed(page, ALL_TASKS)
  })
})

/**
 * A date preset and a property filter AND with the default TODO + DOING
 * state filter, and removing them returns the default list. "Next 7
 * days" holds the seed's tasks due today and tomorrow, and neither yesterday's
 * nor the one due a week out, on whatever day the run lands; the real backend
 * stamps its seed by its own clock, which `page.clock` does not move.
 *
 * `context = @office` goes on one task due next week, so neither filter alone
 * yields the combined result.
 */
test.describe('Agenda date preset and property filter (#5735) @journal @search @editor', () => {
  // SEED_IDS (src/lib/tauri-mock/seed.ts): BLOCK_PROJ_1, BLOCK_PROJ_2, BLOCK_PROJ_4.
  const OFFICE_TASKS = [SEED_IDS.BLOCK_PROJ_1, SEED_IDS.BLOCK_PROJ_2, SEED_IDS.BLOCK_PROJ_4]
  const DEFAULT_LIST = [
    'Buy groceries',
    'Review pull requests',
    'Ship v2.0 release',
    'Fix login bug',
    'Design new dashboard',
    'Submit report',
  ]

  test('Due in the next 7 days and a property narrow the default list, and removing them restores it', async ({
    page,
  }) => {
    await waitForBoot(page)
    for (const blockId of OFFICE_TASKS) {
      await ipc(page, 'set_property', { blockId, key: 'context', value: { value_text: '@office' } })
    }
    await page.getByRole('tab', { name: 'Agenda view' }).click()
    await expectListed(page, DEFAULT_LIST)

    await addFilter(page, 'Due date', check('Next 7 days'))
    await expectListed(page, [
      'Buy groceries',
      'Review pull requests',
      'Ship v2.0 release',
      'Fix login bug',
    ])

    await addFilter(page, 'Property', async (popover) => {
      await popover.getByRole('combobox', { name: 'Property key', exact: true }).click()
      await page.getByRole('option', { name: 'context', exact: true }).click()
      await popover.getByRole('textbox', { name: 'Value (optional)', exact: true }).fill('@office')
    })
    await expectListed(page, ['Ship v2.0 release', 'Fix login bug'])

    // Its chip edits the value, and each edit asks for the list once: the picker used to ask on
    // every render, for as long as the popover stayed open.
    await installIpcRecorder(page)
    await page.getByRole('button', { name: 'Edit context = @office filter', exact: true }).click()
    const popover = activePopover(page)
    const value = popover.getByRole('textbox', { name: 'Value (optional)', exact: true })
    await expect(value).toHaveValue('@office')
    await value.fill('@home')
    await expect(page.getByTestId('agenda-results-item')).toHaveCount(0)
    await value.fill('@office')
    await expectListed(page, ['Ship v2.0 release', 'Fix login bug'])
    expect(await getInvokeCalls(page, 'filtered_blocks_query')).toHaveLength(2)
    await page.keyboard.press('Escape')

    await page.getByRole('button', { name: 'Remove context = @office filter', exact: true }).click()
    await page.getByRole('button', { name: 'Remove Due date filter', exact: true }).click()
    await expect(page.getByRole('group', { name: 'Edit State: TODO, DOING filter' })).toBeVisible()
    await expectListed(page, DEFAULT_LIST)
  })
})

/**
 * The Scheduled, Completed and Created date dimensions, each applied chip
 * edited in its popover, and the no-match state's Clear all filters.
 * Seed dates are relative to the run's day: Ship v2.0 release is scheduled
 * today and Design new dashboard tomorrow; the backend stamps `created_at` on
 * the open tasks and `completed_at` on the DONE ones with today, and the spec
 * backdates one of each by 20 days, so Last 7 days leaves it out and Last 30
 * days takes it in on any day.
 */
test.describe('Agenda date dimensions and the chip edit popover (#7343) @journal @search', () => {
  const OPEN_TASKS = [
    'Buy groceries',
    'Review pull requests',
    'Ship v2.0 release',
    'Fix login bug',
    'Design new dashboard',
    'Submit report',
  ]

  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  async function openClearedAgenda(page: Page): Promise<void> {
    await page.getByRole('tab', { name: 'Agenda view' }).click()
    await expect(page.getByTestId('agenda-filter-builder')).toBeVisible()
    await clearAllFilters(page)
    await expectListed(page, ALL_TASKS)
  }

  async function editChip(page: Page, chip: string): Promise<Locator> {
    await page.getByRole('button', { name: `Edit ${chip} filter`, exact: true }).click()
    const popover = activePopover(page)
    await expect(popover).toBeVisible()
    return popover
  }

  test('Scheduled date narrows the list, its chip edits the presets, and Remove in the popover restores the list', async ({
    page,
  }) => {
    await openClearedAgenda(page)

    await addFilter(page, 'Scheduled date', check('Today'))
    await expectListed(page, ['Ship v2.0 release'])

    const popover = await editChip(page, 'Scheduled date: Today')
    await popover.getByRole('checkbox', { name: 'Next 7 days', exact: true }).check()
    await popover.getByRole('checkbox', { name: 'Today', exact: true }).uncheck()
    await expect(
      page.getByRole('group', { name: 'Edit Scheduled date: Next 7 days filter' }),
    ).toBeVisible()
    await expectListed(page, ['Ship v2.0 release', 'Design new dashboard'])

    await popover.getByRole('button', { name: 'Remove Scheduled date filter', exact: true }).click()
    await expect(popover).toBeHidden()
    await expect(
      page.getByRole('list', { name: 'Applied filters' }).getByRole('group'),
    ).toHaveCount(0)
    await expectListed(page, ALL_TASKS)
  })

  test('Overdue lists the late tasks that are open, alone and with Today', async ({ page }) => {
    const late = new Date()
    late.setDate(late.getDate() - 3)
    const threeDaysAgo = [
      late.getFullYear(),
      String(late.getMonth() + 1).padStart(2, '0'),
      String(late.getDate()).padStart(2, '0'),
    ].join('-')
    // Design new dashboard, cancelled after its day went by.
    await ipc(page, 'set_due_date', { blockId: SEED_IDS.BLOCK_PROJ_4, date: threeDaysAgo })
    await ipc(page, 'set_todo_state', { blockId: SEED_IDS.BLOCK_PROJ_4, state: 'CANCELLED' })
    await settleBackend(page)
    await openClearedAgenda(page)

    await addFilter(page, 'Due date', check('Overdue'))
    await expectListed(page, ['Submit report'])
    const popover = await editChip(page, 'Due date: Overdue')
    await popover.getByRole('checkbox', { name: 'Today', exact: true }).check()
    await expectListed(page, [
      'Submit report',
      'Buy groceries',
      'Review pull requests',
      'Write documentation',
      'Fix login bug',
    ])
  })

  test('Completed date and Created date take Last 7 days, and the chip widens them to Last 30 days', async ({
    page,
  }) => {
    const past = new Date()
    past.setDate(past.getDate() - 20)
    const twentyDaysAgo = [
      past.getFullYear(),
      String(past.getMonth() + 1).padStart(2, '0'),
      String(past.getDate()).padStart(2, '0'),
    ].join('-')
    for (const [blockId, key] of [
      [SEED_IDS.BLOCK_DAILY_5, 'completed_at'],
      [SEED_IDS.BLOCK_OVERDUE_1, 'created_at'],
    ]) {
      await ipc(page, 'set_property', { blockId, key, value: { value_date: twentyDaysAgo } })
    }
    await settleBackend(page)
    await openClearedAgenda(page)

    await addFilter(page, 'Completed date', check('Last 7 days'))
    await expectListed(page, ['Update dependencies'])
    const completed = await editChip(page, 'Completed date: Last 7 days')
    await completed.getByRole('checkbox', { name: 'Last 30 days', exact: true }).check()
    await expectListed(page, ['Update dependencies', 'Write documentation'])
    await page.keyboard.press('Escape')
    await expect(completed).toBeHidden()

    await clearAllFilters(page)
    await addFilter(page, 'Created date', check('Last 7 days'))
    await expectListed(
      page,
      OPEN_TASKS.filter((task) => task !== 'Submit report'),
    )
    const created = await editChip(page, 'Created date: Last 7 days')
    await created.getByRole('checkbox', { name: 'Last 30 days', exact: true }).check()
    await expectListed(page, OPEN_TASKS)
  })

  test('a filter that matches nothing offers Clear all filters, which returns the default list', async ({
    page,
  }) => {
    await openClearedAgenda(page)

    await addFilter(page, 'Scheduled date', check('Overdue'))
    const noMatch = page.getByRole('status').filter({ hasText: 'No blocks match your filters.' })
    await expect(noMatch).toBeVisible()
    await expect(page.getByTestId('agenda-results-item')).toHaveCount(0)

    await noMatch.getByRole('button', { name: 'Clear all filters', exact: true }).click()
    await expect(page.getByRole('group', { name: 'Edit State: TODO, DOING filter' })).toBeVisible()
    await expectListed(page, OPEN_TASKS)
  })
})

test.describe('The property filter’s key select (#6183) @journal @search @editor', () => {
  for (const width of [1280, 768]) {
    test(`keeps its chevron inside the box at ${width} px`, async ({ page }) => {
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await waitForBoot(page)
      // Below the desktop layout the mode tabs fold into a menu; the view stays.
      await page.getByRole('tab', { name: 'Agenda view' }).click()
      await page.setViewportSize({ width, height: 800 })
      const popover = await pickFilterRow(page, 'Property')
      const trigger = popover.getByRole('combobox', { name: 'Property key', exact: true })
      await expect(trigger).toBeVisible()

      const box = await trigger.boundingBox()
      const chevron = await trigger.locator('svg').boundingBox()
      if (box === null || chevron === null) throw new Error('the key select is not laid out')
      expect(chevron.y + chevron.height).toBeLessThanOrEqual(box.y + box.height)
    })
  }
})

test('the filter survives opening a task and coming back, and stays in its space @journal @pages @spaces', async ({
  page,
}) => {
  await waitForBoot(page)
  await page.getByRole('tab', { name: 'Agenda view' }).click()
  await addFilter(page, 'Priority', check('1'))
  const listed = ['Buy groceries', 'Ship v2.0 release', 'Fix login bug', 'Submit report']
  await expectListed(page, listed)

  await page.getByTestId('agenda-results-item').getByText('Submit report').click()
  await expect(pageTitle(page)).toHaveText('Projects')
  await page.locator('header').first().getByRole('button', { name: 'Back', exact: true }).click()
  await expectListed(page, listed)
  const priority = page.getByTestId('agenda-filter-builder').getByText(/^Priority/)
  await expect(priority).toBeVisible()

  // The other space opens on its own filter, and this one keeps its.
  await switchToSpace(page, 'Work')
  await navigateToView(page, 'Journal')
  await page.getByRole('tab', { name: 'Agenda view' }).click()
  await expect(page.getByTestId('agenda-filter-builder')).toBeVisible()
  await expect(priority).toHaveCount(0)
  await switchToSpace(page, 'Personal')
  await navigateToView(page, 'Journal')
  await page.getByRole('tab', { name: 'Agenda view' }).click()
  await expectListed(page, listed)
})

test('an undated task gets a date from its row in the Agenda @journal @editor', async ({
  page,
}) => {
  await waitForBoot(page)
  await ipc(page, 'set_todo_state', { blockId: SEED_IDS.BLOCK_GS_2, state: 'TODO' })
  await settleBackend(page)
  await page.getByRole('tab', { name: 'Agenda view' }).click()
  const row = page.getByTestId('agenda-results-item').filter({ hasText: 'Use the sidebar' })
  await expect(row).toBeVisible()
  await expect(row.getByRole('button', { name: /\bDue / })).toHaveCount(0)

  const calendar = row.getByTestId('reschedule-btn')
  await expect(calendar).toHaveCSS('opacity', '0')
  await row.hover()
  await expect(calendar).toHaveCSS('opacity', '1')
  await calendar.click()
  await expect(activePopover(page)).toBeVisible()
  // The open calendar still points at its button once the mouse is off the row.
  await page.mouse.move(0, 0)
  await calendar.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)))
  await expect(calendar).toHaveCSS('opacity', '1')
  await activePopover(page).locator('[role="gridcell"][data-today]').getByRole('button').click()
  await expect(activePopover(page)).toHaveCount(0)
  // Under Today, whose heading says the date for the row.
  await expect(page.getByTestId('agenda-group-header').filter({ hasText: 'No date' })).toHaveCount(
    0,
  )
  const { due_date } = await ipc<{ due_date: string | null }>(page, 'get_block', {
    blockId: SEED_IDS.BLOCK_GS_2,
  })
  expect(due_date).toBe(new Date().toLocaleDateString('sv'))
  await expect(row.getByRole('button', { name: /\bDue / })).toHaveCount(0)
  // The row has moved, and takes the focus back.
  await expect(row).toBeFocused()
})
