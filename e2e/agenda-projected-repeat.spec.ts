// @real-backend
import type { Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  activeMenu,
  activePopover,
  activeSheet,
  expect,
  focusBlockById,
  ipc,
  navigateToView,
  openPage,
  reopenPage,
  type SearchSeed,
  seedSearchBlocks,
  settleBackend,
  test,
  typeSlashCommand,
  waitForBoot,
} from './helpers'

/**
 * Repeating tasks: projection, anchoring modes and the drawer.
 *
 * A TODO due today that repeats occurs again later, and the Due panel of that day lists it as a
 * `projected-entry` (DuePanel.tsx) from `list_projected_agenda`; Agenda mode lists the same
 * projection over the coming week. The projection stops at `repeat-until` and after
 * `repeat-count` occurrences. The mock answers that command with an empty page, so those tests
 * are `@real-only`.
 *
 * Completing a repeating task makes its next occurrence in the same transaction: `.+` counts the
 * interval from today, `++` steps the stale date forward until it passes today, and the rule and
 * bounds edited in the property drawer are the ones completion reads. The mock makes the same
 * occurrence (`src/lib/tauri-mock/recurrence.ts`), so those tests run on both.
 *
 * Each task lives on a page of its own: the journal's Due panel leaves out the day's own blocks.
 */

const SPACE = SEED_IDS.SPACE_PERSONAL
const SCOPE = { kind: 'active', space_id: SPACE }

/** The local calendar day `offset` days from today, as `YYYY-MM-DD`. */
function localDay(offset: number): string {
  const d = new Date()
  d.setDate(d.getDate() + offset)
  return iso(d)
}

function iso(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/**
 * The local calendar day `offset` days from today as the drawer's date shows it:
 * as the date chips do, "Dec 3", with the year when it is not this year's.
 */
function chipDay(offset: number): string {
  const d = new Date()
  d.setDate(d.getDate() + offset)
  const thisYear = d.getFullYear() === new Date().getFullYear()
  return d.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    ...(thisYear ? {} : { year: 'numeric' }),
  })
}

/** Local calendar days `from` to `from + count - 1` from today. */
function localDays(from: number, count: number): string[] {
  return Array.from({ length: count }, (_, i) => localDay(from + i))
}

interface SeededTask {
  task: string
  due: string
  repeat?: string
  count?: number
  until?: string
  /** Tags at the start of its text, each a chip before the text. */
  tags?: string[]
}

/** Create page `title` holding each of `tasks` as an open TODO, and return the page's and the tasks' ids. */
async function seedTasks(
  page: Page,
  title: string,
  tasks: SeededTask[],
): Promise<{ pageId: string; ids: string[] }> {
  const pageId = await ipc<string>(page, 'create_page_in_space', {
    parentId: null,
    content: title,
    spaceId: SPACE,
  })
  const seeds: SearchSeed[] = []
  for (const { task, due, repeat, count, until, tags = [] } of tasks) {
    const chips: string[] = []
    for (const tag of tags) {
      const row = await ipc<{ id: string }>(page, 'create_block', {
        blockType: 'tag',
        content: tag,
        parentId: null,
        index: null,
        scope: SCOPE,
        blockId: null,
      })
      chips.push(`#[${row.id}] `)
    }
    seeds.push({
      content: `${chips.join('')}${task}`,
      parentId: pageId,
      todo: 'TODO',
      due,
      props: {
        ...(repeat !== undefined && { repeat }),
        ...(count !== undefined && { 'repeat-count': count }),
        ...(until !== undefined && { 'repeat-until': { value_date: until } }),
      },
    })
  }
  return { pageId, ids: await seedSearchBlocks(page, seeds) }
}

interface TaskRow {
  id: string
  content: string | null
  todo_state: string | null
  due_date: string | null
}

/** The page's tasks whose text holds `task`, as the backend reads them now. */
async function rowsOf(page: Page, pageId: string, task: string): Promise<TaskRow[]> {
  const { items } = await ipc<{ items: TaskRow[] }>(page, 'list_blocks', {
    request: {
      parentId: pageId,
      blockType: null,
      tagId: null,
      date: null,
      dateRange: null,
      source: null,
      excludeTodoStates: null,
      cursor: null,
      limit: 100,
    },
    scope: SCOPE,
  })
  return items.filter((row) => (row.content ?? '').includes(task))
}

/** Tick block `id`'s task checkbox. */
async function tick(page: Page, id: string): Promise<void> {
  const marker = page.locator(`[data-block-id="${id}"] [data-testid="task-marker"]`)
  await marker.click()
  await expect(marker).toHaveAttribute('aria-label', 'Done')
}

/** The texts of the projected entries in the Due panel of journal day `day`. */
function projectedEntries(page: Page, day: string) {
  return page.locator(`section[id="journal-${day}"] [data-testid="projected-entry"]`)
}

/** Open the Daily journal on today, then step one "Next day" to each of `days`. */
async function stepJournalOver(page: Page, days: string[]): Promise<void> {
  await navigateToView(page, 'Journal')
  await page.getByRole('button', { name: 'Go to today' }).click()
  await expect(page.locator(`section[id="journal-${localDay(0)}"]`)).toBeVisible()
  for (const day of days) {
    await page.getByRole('button', { name: 'Next day' }).click()
    await expect(page.locator(`section[id="journal-${day}"]`)).toBeVisible()
  }
}

async function openPropertyDrawer(page: Page, id: string) {
  await page.locator(`[data-testid="sortable-block"][data-block-id="${id}"]`).click({
    button: 'right',
  })
  await activeMenu(page).getByRole('menuitem', { name: 'Properties' }).click()
  const sheet = activeSheet(page)
  await expect(sheet.getByText('Block properties')).toBeVisible()
  return sheet
}

async function closePropertyDrawer(page: Page): Promise<void> {
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog').filter({ hasText: 'Block properties' })).toHaveCount(0)
}

/** Replace the open drawer's `key` value with `value`; Enter blurs the field, which saves it. */
async function setDrawerField(page: Page, key: string, value: string): Promise<void> {
  const input = activeSheet(page).locator(`input[data-testid="property-value-input-${key}"]`)
  await input.fill(value)
  await input.press('Enter')
}

/** Type `value` in the date editor of the open drawer's `key`. */
async function setDrawerDate(page: Page, key: string, value: string): Promise<void> {
  await activeSheet(page).getByTestId(`property-value-input-${key}`).click()
  await activePopover(page).getByRole('textbox', { name: 'Type a date' }).fill(value)
  await page.keyboard.press('Enter')
  await expect(activePopover(page)).toHaveCount(0)
}

/** The open drawer's value for each of `keys`; a date is the text of its button. */
async function drawerValues(page: Page, keys: string[]): Promise<Record<string, string>> {
  const sheet = activeSheet(page)
  const values: Record<string, string> = {}
  for (const key of keys) {
    const control =
      key === 'due'
        ? sheet.getByRole('button', { name: 'Due value' })
        : sheet.getByTestId(`property-value-input-${key}`)
    await expect(control).toBeVisible()
    values[key] = ['due', 'repeat-until'].includes(key)
      ? ((await control.textContent()) ?? '')
      : await control.inputValue()
  }
  return values
}

test.describe('Repeating tasks (#5366, #5734, #5735, #5736) @journal @editor', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test(
    'the tasks of a page leave the day lists while it is the journal template',
    { tag: '@real-only' },
    async ({ page }) => {
      const [today, tomorrow] = localDays(0, 2) as [string, string]
      const { pageId } = await seedTasks(page, 'Kitchen garden', [
        { task: 'Order potatoes', due: tomorrow },
        { task: 'Sweep the path', due: today, repeat: 'daily' },
      ])
      // As an Obsidian import leaves it: only `true` makes a template (#7786).
      await ipc(page, 'set_property', {
        blockId: pageId,
        key: 'template',
        value: { value_text: 'Daily' },
      })
      await seedTasks(page, 'Day plan', [
        { task: 'Water the beds', due: tomorrow },
        { task: 'Feed the hens', due: today, repeat: 'daily' },
      ])
      const pageAction = async (name: string): Promise<void> => {
        await openPage(page, 'Day plan')
        await page.getByRole('button', { name: 'Page actions' }).click()
        await activeMenu(page).getByRole('menuitem', { name }).click()
        await settleBackend(page)
      }
      const panel = page.locator(`section[id="journal-${tomorrow}"]`)
      const dated = panel.getByTestId('due-panel-item')
      const repeated = panel.getByTestId('projected-entry')

      await pageAction('Set as journal template')
      await stepJournalOver(page, [tomorrow])
      await expect(dated.filter({ hasText: 'Order potatoes' })).toBeVisible()
      await expect(repeated.filter({ hasText: 'Sweep the path' })).toBeVisible()
      await expect(panel.getByText('Water the beds')).toHaveCount(0)
      await expect(panel.getByText('Feed the hens')).toHaveCount(0)

      await pageAction('Remove journal template')
      await stepJournalOver(page, [tomorrow])
      await expect(dated.filter({ hasText: 'Water the beds' })).toBeVisible()
      await expect(repeated.filter({ hasText: 'Feed the hens' })).toBeVisible()
    },
  )

  test(
    'stops projecting a daily task after its repeat-until date and its repeat-count',
    { tag: '@real-only' },
    async ({ page }) => {
      const days = localDays(0, 5)
      const [today, inOne, inTwo, inThree, inFour] = days as [
        string,
        string,
        string,
        string,
        string,
      ]
      const daily = { due: today, repeat: 'daily' }
      await seedTasks(page, 'Bounds page', [
        { task: 'count three', ...daily, count: 3 },
        { task: 'until two', ...daily, until: inTwo },
        { task: 'unbounded', ...daily },
      ])

      const seen: Record<string, string[]> = {}
      await stepJournalOver(page, [])
      for (const day of days.slice(1)) {
        await page.getByRole('button', { name: 'Next day' }).click()
        // The unbounded task, projected every day, says the day's panel has answered.
        const entries = projectedEntries(page, day)
        await expect(entries.filter({ hasText: 'unbounded' })).toBeVisible()
        seen[day] = (await entries.allTextContents())
          .map((text) => ['count three', 'until two'].find((task) => text.includes(task)))
          .filter((task) => task !== undefined)
          .toSorted()
      }
      expect(seen).toEqual({
        [inOne]: ['count three', 'until two'],
        [inTwo]: ['count three', 'until two'],
        [inThree]: ['count three'],
        [inFour]: [],
      })
    },
  )

  test(
    'lists a weekly TODO due today as projected in the Due panel a week out',
    { tag: '@real-only' },
    async ({ page }) => {
      const days = localDays(1, 7)
      await seedTasks(page, 'Weekly page', [
        { task: 'weekly chore', due: localDay(0), repeat: '+1w' },
      ])
      await stepJournalOver(page, days)
      await expect(
        projectedEntries(page, localDay(7)).filter({ hasText: 'weekly chore' }),
      ).toBeVisible()
    },
  )

  test(
    'a repeating task stands under its day on All, first with Home and its heading with it, and not on No date',
    { tag: '@real-only' },
    async ({ page }) => {
      const [today, tomorrow] = localDays(0, 2) as [string, string]
      const { ids } = await seedTasks(page, 'Rounds', [
        { task: 'Feed the hens', due: today, repeat: 'daily' },
        ...Array.from({ length: 40 }, (_, i) => ({ task: `Errand ${i + 1}`, due: today })),
      ])
      for (const id of ids.slice(1)) await ipc(page, 'set_due_date', { blockId: id, date: null })
      // Seeded for today and tomorrow, they would stand above it.
      for (const key of [
        'DAILY_3',
        'DAILY_4',
        'PROJ_1',
        'PROJ_2',
        'PROJ_4',
        'OVERDUE_1',
      ] as const) {
        const blockId = SEED_IDS[`BLOCK_${key}`]
        await ipc(page, 'set_todo_state', { blockId, state: 'CANCELLED' })
      }
      await settleBackend(page)
      await stepJournalOver(page, [tomorrow])
      const panel = page.locator(`section[id="journal-${tomorrow}"]`)
      const entry = projectedEntries(page, tomorrow)
      await expect(entry).toHaveText(/Feed the hens/)

      await panel.getByRole('tab', { name: /^No date/ }).click()
      await expect(panel.getByTestId('due-panel-item').first()).toContainText('Errand')
      await expect(entry).toHaveCount(0)
      await panel.getByRole('tab', { name: /^All/ }).click()

      await entry.focus()
      await page.keyboard.press('End')
      const headings = panel.getByRole('heading', { name: /^(?:Tomorrow|Projected)/ })
      await expect(headings.first()).not.toBeInViewport()
      await page.keyboard.press('Home')
      await expect(entry).toBeFocused()
      await expect(headings).toHaveCount(2)
      for (const heading of await headings.all()) await expect(heading).toBeInViewport({ ratio: 1 })
    },
  )

  test(
    'Week and Month list a repeating task on the days it comes back on, and Month leaves out a daily one',
    { tag: '@real-only' },
    async ({ page }) => {
      const [today, inAWeek] = [localDay(0), localDay(7)]
      await seedTasks(page, 'Bins page', [
        { task: 'put the bins out', due: today, repeat: 'weekly' },
        { task: 'take the pills', due: today, repeat: 'daily' },
      ])
      const repeats = (day: string) =>
        page.locator(`[data-drop-date="${day}"]`).getByTestId('projected-entry')
      await navigateToView(page, 'Journal')
      await page.getByRole('button', { name: 'Go to today' }).click()

      await page.getByRole('tab', { name: 'Weekly view' }).click()
      await page.getByRole('button', { name: 'Next week' }).click()
      await expect(repeats(inAWeek)).toHaveCount(2)
      const bins = repeats(inAWeek).filter({ hasText: 'put the bins out' })
      await expect(bins).toBeVisible()
      await expect(bins.getByRole('button')).toHaveCount(0)

      // The month of that week, which has its day.
      await page.getByRole('tab', { name: 'Monthly view' }).click()
      await expect(repeats(inAWeek)).toHaveCount(1)
      await expect(repeats(inAWeek)).toHaveText('put the bins out')
    },
  )

  test(
    'a Due panel projects again after a reschedule made while the journal was away',
    { tag: '@real-only' },
    async ({ page }) => {
      const days = localDays(1, 7)
      const {
        ids: [weeklyId = ''],
      } = await seedTasks(page, 'Away page', [
        { task: 'weekly errand', due: localDay(1), repeat: '+1w' },
        { task: 'daily marker', due: localDay(0), repeat: 'daily' },
      ])
      await stepJournalOver(page, days)
      const entries = projectedEntries(page, localDay(7))
      // The daily task, projected every day, says the day's panel has answered.
      await expect(entries.filter({ hasText: 'daily marker' })).toBeVisible()
      await expect(entries.filter({ hasText: 'weekly errand' })).toHaveCount(0)

      // Rescheduled to today, it next occurs a week out: on the day just shown.
      await navigateToView(page, 'Pages')
      await ipc(page, 'set_due_date', { blockId: weeklyId, date: localDay(0) })
      await settleBackend(page)

      await stepJournalOver(page, days)
      await expect(entries.filter({ hasText: 'weekly errand' })).toBeVisible()
    },
  )

  test('/repeat .+ counts from today and ++ steps past stale dates, weekly and monthly', async ({
    page,
  }) => {
    const today = new Date()
    today.setHours(0, 0, 0, 0)
    // A month on from today keeps the day, clamped to the month's length.
    const y = today.getFullYear()
    const m = today.getMonth() + 1
    const monthOn = iso(new Date(y, m, Math.min(today.getDate(), new Date(y, m + 1, 0).getDate())))
    // The 5th never clamps, so stepping it a month at a time stays on the 5th.
    let fifth = new Date(y, today.getMonth() - 2, 5)
    const staleFifth = iso(fifth)
    while (fifth <= today) fifth = new Date(fifth.getFullYear(), fifth.getMonth() + 1, 5)
    const modes = [
      { task: 'dot week', due: localDay(-10), command: 'REPEAT WEEKLY (from completion)' },
      { task: 'plus week', due: localDay(-10), command: 'REPEAT WEEKLY (catch-up)' },
      { task: 'dot month', due: localDay(-40), command: 'REPEAT MONTHLY (from completion)' },
      { task: 'plus month', due: staleFifth, command: 'REPEAT MONTHLY (catch-up)' },
    ]
    const { pageId, ids } = await seedTasks(page, 'Anchor page', modes)

    await openPage(page, 'Anchor page')
    for (const [i, { command }] of modes.entries()) {
      await focusBlockById(page, ids[i] ?? '')
      const list = await typeSlashCommand(page, 'repeat')
      await list.getByTestId('suggestion-item').filter({ hasText: command }).click()
      await page.keyboard.press('Escape')
      await expect(
        page.locator(`[data-block-id="${ids[i]}"] .repeat-indicator`),
        `${command} put no repeat chip on its task`,
      ).toBeVisible()
    }
    for (const id of ids) await tick(page, id)
    await settleBackend(page)

    const next: Record<string, string | null> = {}
    for (const { task, command } of modes) {
      const open = (await rowsOf(page, pageId, task)).filter((row) => row.todo_state === 'TODO')
      next[command] = open.length === 1 ? (open[0]?.due_date ?? null) : `${open.length} open`
    }
    expect(next).toEqual({
      'REPEAT WEEKLY (from completion)': localDay(7),
      'REPEAT WEEKLY (catch-up)': localDay(4),
      'REPEAT MONTHLY (from completion)': monthOn,
      'REPEAT MONTHLY (catch-up)': iso(fifth),
    })
  })

  test('the drawer sets a rule and a count, which the next occurrence carries on', async ({
    page,
  }) => {
    const {
      pageId,
      ids: [ruledId = ''],
    } = await seedTasks(page, 'Drawer page', [
      { task: 'ruled task', due: localDay(0), repeat: 'daily', count: 9 },
    ])

    // Weekly, and only one more occurrence.
    await openPage(page, 'Drawer page')
    await openPropertyDrawer(page, ruledId)
    await setDrawerField(page, 'repeat', 'weekly')
    await setDrawerField(page, 'repeat-count', '1')
    await closePropertyDrawer(page)
    await settleBackend(page)

    await reopenPage(page, 'Drawer page')
    await openPropertyDrawer(page, ruledId)
    expect(await drawerValues(page, ['repeat', 'repeat-count'])).toEqual({
      repeat: 'weekly',
      'repeat-count': '1',
    })
    await closePropertyDrawer(page)
    await tick(page, ruledId)
    await settleBackend(page)

    // The next occurrence carries the rule on, its sequence rolled to one.
    await reopenPage(page, 'Drawer page')
    const nextId =
      (await rowsOf(page, pageId, 'ruled task')).find((row) => row.todo_state === 'TODO')?.id ??
      'no next occurrence'
    await openPropertyDrawer(page, nextId)
    expect(await drawerValues(page, ['due', 'repeat', 'repeat-count', 'repeat-seq'])).toEqual({
      due: chipDay(7),
      repeat: 'weekly',
      'repeat-count': '1',
      'repeat-seq': '1',
    })
    await closePropertyDrawer(page)

    // The one more occurrence the count allows, then none.
    await tick(page, nextId)
    await settleBackend(page)
    expect(await rowsOf(page, pageId, 'ruled task')).toHaveLength(2)
  })

  test('the drawer sets the last day of a repeat, after which there is no occurrence', async ({
    page,
  }) => {
    const today = localDay(0)
    const {
      pageId,
      ids: [boundedId = ''],
    } = await seedTasks(page, 'Drawer page', [
      { task: 'bounded task', due: today, repeat: 'daily', until: localDay(300) },
    ])
    await openPage(page, 'Drawer page')
    await openPropertyDrawer(page, boundedId)
    await setDrawerDate(page, 'repeat-until', today)
    await closePropertyDrawer(page)
    await settleBackend(page)

    await reopenPage(page, 'Drawer page')
    await openPropertyDrawer(page, boundedId)
    expect(await drawerValues(page, ['repeat-until'])).toEqual({ 'repeat-until': chipDay(0) })
    await closePropertyDrawer(page)

    // Tomorrow is past the date: completing it makes no next occurrence.
    await tick(page, boundedId)
    await settleBackend(page)
    expect(await rowsOf(page, pageId, 'bounded task')).toHaveLength(1)
  })

  test(
    'lists the coming week of projected occurrences in Agenda mode, up to each bound',
    { tag: '@real-only' },
    async ({ page }) => {
      // With no date filter Agenda mode projects today and the six days after.
      const after = localDays(1, 6)
      const daily = { due: localDay(0), repeat: 'daily' }
      await seedTasks(page, 'Agenda page', [
        { task: 'agenda count', ...daily, count: 3 },
        { task: 'agenda until', ...daily, until: localDay(2) },
        { task: 'agenda open', ...daily },
      ])
      await navigateToView(page, 'Journal')
      await page.getByRole('tab', { name: 'Agenda view' }).click()

      const rows = (task: string) =>
        page.evaluate(
          (marker) =>
            [
              ...document.querySelectorAll(
                '[data-testid="agenda-view"] [data-testid="projected-entry"]',
              ),
            ]
              .filter((row) => (row.textContent ?? '').includes(marker))
              .map((row) => ({
                date: row.querySelector('time')?.getAttribute('datetime') ?? '',
                labelled: (row.textContent ?? '').includes('Projected'),
              })),
          task,
        )
      await expect
        .poll(async () => (await rows('agenda open')).map((row) => row.date))
        .toEqual(after)
      const counted = await rows('agenda count')
      const until = await rows('agenda until')
      expect({
        counted: counted.map((row) => row.date),
        until: until.map((row) => row.date),
        labelled: [...counted, ...until].every((row) => row.labelled),
      }).toEqual({ counted: after.slice(0, 3), until: after.slice(0, 2), labelled: true })
    },
  )

  test(
    'a projected row of Arabic mixed with English reads right to left (#7040)',
    { tag: '@real-only' },
    async ({ page }) => {
      await seedTasks(page, 'RTL agenda page', [
        { task: 'مرحبا Agaric عالم', due: localDay(0), repeat: 'daily' },
      ])
      await navigateToView(page, 'Journal')
      await page.getByRole('tab', { name: 'Agenda view' }).click()
      const row = page
        .getByTestId('agenda-view')
        .getByTestId('projected-entry')
        .filter({ hasText: 'Agaric' })
        .first()
      await expect(row).toBeVisible()
      // The x of each word's left edge: its first word sits right of the English one.
      const x = (word: string) =>
        row.evaluate((root, needle) => {
          const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
          let node = walker.nextNode()
          while (node !== null && !node.textContent?.includes(needle)) node = walker.nextNode()
          if (node === null) throw new Error(`no text node with ${needle}`)
          const start = (node.textContent as string).indexOf(needle)
          const range = document.createRange()
          range.setStart(node, start)
          range.setEnd(node, start + needle.length)
          return range.getBoundingClientRect().left
        }, word)
      expect(await x('مرحبا')).toBeGreaterThan(await x('Agaric'))
    },
  )
})

// Agenda mode's projected occurrences page past the first window, and each opens its task.
test.describe('Projected occurrences in Agenda mode (#7343) @journal', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test(
    'Load more projected occurrences lists the ones past the first page',
    { tag: '@real-only' },
    async ({ page }) => {
      // Twenty daily tasks project six days each; a page holds 100.
      await seedTasks(
        page,
        'Projected paging page',
        Array.from({ length: 20 }, (_, i) => ({
          task: `projected paging ${i + 1}`,
          due: localDay(0),
          repeat: 'daily',
        })),
      )
      await navigateToView(page, 'Journal')
      await page.getByRole('tab', { name: 'Agenda view' }).click()
      const entries = page.getByTestId('agenda-view').getByTestId('projected-entry')
      const loadMore = page.getByRole('button', {
        name: 'Load more projected occurrences',
        exact: true,
      })
      await expect(entries).toHaveCount(100)

      // The rows passed on the way down are measured only now; a button that moves loses the press.
      const moved = await loadMore.evaluate(async (button) => {
        button.scrollIntoView({ block: 'end' })
        const { top } = button.getBoundingClientRect()
        for (let i = 0; i < 5; i++) await new Promise(requestAnimationFrame)
        return button.getBoundingClientRect().top - top
      })
      expect(moved).toBe(0)
      await loadMore.click()
      await expect(entries).toHaveCount(120)
      await expect(loadMore).toHaveCount(0)
    },
  )

  test(
    'clicking a projected entry opens its task’s page',
    { tag: '@real-only' },
    async ({ page }) => {
      const {
        ids: [taskId],
      } = await seedTasks(page, 'Projected click page', [
        { task: 'water the plants', due: localDay(0), repeat: 'daily' },
      ])
      await navigateToView(page, 'Journal')
      await page.getByRole('tab', { name: 'Agenda view' }).click()
      await page
        .getByTestId('agenda-view')
        .getByTestId('projected-entry')
        .filter({ hasText: 'water the plants' })
        .first()
        .click()

      await expect(page.locator('[aria-label="Page title"]')).toHaveText('Projected click page')
      const task = page.locator(`[data-block-id="${taskId}"] [contenteditable="true"]`)
      await expect(task).toBeFocused()
      await expect(task).toHaveText('water the plants')
    },
  )
})

// The row's text is one truncated line, and what clips it must not clip the chips' touch area.
test.describe('Repeating tasks on a phone (#6532) @journal @mobile', () => {
  test.use({ viewport: { width: 360, height: 780 }, hasTouch: true, isMobile: true })

  test(
    "a projected row's tag chips take a 44 px touch area in a 360 px window, on one truncated line",
    { tag: '@real-only' },
    async ({ page }) => {
      await waitForBoot(page)
      const task = 'chips on a projected row that truncates in a narrow window'
      await seedTasks(page, 'Chips page', [
        { task, tags: ['pa', 'pb'], due: localDay(0), repeat: 'daily' },
      ])
      await stepJournalOver(page, [localDay(1)])
      const row = projectedEntries(page, localDay(1)).filter({ hasText: task })
      await expect(row).toBeVisible()

      const measured = await row.evaluate((li) => {
        // A point outside the viewport hits nothing.
        li.scrollIntoView({ block: 'center' })
        const chips = [...li.querySelectorAll<HTMLElement>('.tag-ref-chip')]
        const text = li.querySelector<HTMLElement>('.tag-chip-row')
        const [a, b] = chips.map((chip) => chip.getBoundingClientRect())
        if (a === undefined || b === undefined || text === null) return null
        const hit = (x: number, y: number) => {
          const at = document.elementFromPoint(x, y)
          const chip = chips.findIndex((el) => el.contains(at))
          if (chip !== -1) return `chip ${chip}`
          return li.contains(at) ? 'row' : 'outside the row'
        }
        const middle = (r: DOMRect) => [r.left + r.width / 2, r.top + r.height / 2] as const
        return {
          rowHeight: li.getBoundingClientRect().height,
          truncated: text.scrollWidth > text.clientWidth,
          drawnUnder30: chips.every((chip) => chip.getBoundingClientRect().height < 30),
          // 21 px above and below each chip's middle: a 44 px box less a pixel.
          aboveBelow: [a, b].flatMap((r) => {
            const [x, y] = middle(r)
            return [hit(x, y - 21), hit(x, y + 21)]
          }),
          // Just past each chip and midway between them, at their middle.
          between: [a.right + 1, (a.right + b.left) / 2, b.left - 1].map((x) =>
            hit(x, middle(a)[1]),
          ),
        }
      })
      expect(measured).toEqual({
        rowHeight: 44,
        truncated: true,
        drawnUnder30: true,
        aboveBelow: ['chip 0', 'chip 0', 'chip 1', 'chip 1'],
        between: ['row', 'row', 'row'],
      })
    },
  )
})

// A projected entry is a block's text in a list, which follows the note text size.
for (const [size, text] of [
  ['medium', '14px / 20px'],
  ['large', '15.75px / 22.5px'],
] as const) {
  test.describe(`a projected entry at ${size} note text @journal @settings`, () => {
    test('its text keeps its ratio to the note text', { tag: '@real-only' }, async ({ page }) => {
      await page.addInitScript((s) => localStorage.setItem('agaric-font-size', s), size)
      await waitForBoot(page)
      const tomorrow = localDay(1)
      await seedTasks(page, `Projected ${size}`, [
        { task: 'daily standup', due: localDay(0), repeat: 'daily' },
      ])
      await stepJournalOver(page, [tomorrow])
      const entry = projectedEntries(page, tomorrow).filter({ hasText: 'daily standup' })
      await expect(entry).toBeVisible()
      expect(
        await entry.getByText('daily standup').evaluate((el) => {
          const style = getComputedStyle(el)
          return `${style.fontSize} / ${style.lineHeight}`
        }),
      ).toBe(text)
    })
  })
}
