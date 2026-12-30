// @real-backend
/**
 * A query table shows the columns the user picked, in the order they
 * picked, and the choice is stored in the query block itself.
 *
 * Seed data: BLOCK_MTG_1 carries context=@office, project=alpha and
 * BLOCK_MTG_2 context=@remote, project=beta.
 */

import type { Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  activePopover,
  carryOver,
  centerOf,
  chooseSelectOption,
  dndClickGuardLifted,
  expect,
  expectNoHorizontalOverflow,
  focusBlock,
  ipc,
  openPage,
  reopenPage,
  saveBlock,
  test,
  TOUCH_HOLD_MS,
  touchLongPress,
  waitForBoot,
  withTouch,
} from './helpers'
import { modeSwitch, openPageByTitle, PAGE_EDITOR, seedPage } from './page-mode'

test('picked query table columns keep their order after navigating away and back @search @editor', async ({
  page,
}) => {
  await waitForBoot(page)
  await openPage(page, 'Getting Started')
  await focusBlock(page)
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.type('{{query type:property key:project table:true}}', { delay: 20 })
  await saveBlock(page)

  const queryResult = page
    .locator('[data-testid="sortable-block"]')
    .first()
    .locator('[data-testid="query-result"]')
  const headers = queryResult.getByRole('columnheader')
  // Neither row is a task, so the task fields are left out.
  await expect(headers).toHaveText(['Content', 'Context', 'Project', 'Page'])

  const picker = queryResult.getByRole('button', { name: 'Choose columns' })
  await picker.click()
  await page.getByRole('button', { name: 'Move Project up' }).click()
  await page.getByRole('checkbox', { name: 'Due date', exact: true }).click()
  await page.keyboard.press('Escape')
  await expect(headers).toHaveText(['Content', 'Project', 'Context', 'Due date', 'Page'])

  await reopenPage(page, 'Getting Started')
  await expect(headers).toHaveText(['Content', 'Project', 'Context', 'Due date', 'Page'])
  // Each row's cells follow the header order: project, then context.
  await expect(queryResult.getByRole('row').filter({ hasText: 'alpha' })).toContainText(
    'alpha@office',
  )
})

/** Sixty runs, each with its number as its distance: more than the first page of them. */
async function seedRuns(page: Page): Promise<string[]> {
  const { ids } = await seedPage(
    page,
    'Runs',
    Array.from({ length: 60 }, (_, n): [number, string] => [0, `Run ${n + 1}`]),
  )
  for (const [n, id] of ids.entries()) {
    await ipc(page, 'set_property', {
      blockId: id,
      key: 'distance',
      value: {
        value_text: null,
        value_num: n + 1,
        value_date: null,
        value_ref: null,
        value_bool: null,
      },
    })
  }
  return ids
}

test('a heading sorts every match, not the first page of them, and the block keeps it @search @editor', async ({
  page,
}) => {
  await waitForBoot(page)
  await seedRuns(page)
  await seedPage(page, 'Longest runs', [[0, '{{query type:property key:distance table:true}}']])
  await openPageByTitle(page, 'Longest runs')
  const table = page.locator('[data-testid="query-result"] table')
  const first = table.locator('tbody tr').first()
  await expect(table.locator('tbody tr')).toHaveCount(50)

  const heading = table.getByRole('button', { name: 'Sort by Distance' })
  await heading.click()
  await expect(first).toContainText('Run 1')
  await expect(table.getByRole('columnheader', { name: 'Sort by Distance' })).toHaveAttribute(
    'aria-sort',
    'ascending',
  )
  await heading.click()
  await expect(first).toContainText('Run 60')
  // The heading is still there under the pointer and the focus: the table never went away.
  await expect(heading).toBeFocused()

  await reopenPage(page, 'Longest runs')
  await expect(first).toContainText('Run 60')
})

test('a row its edited cell sorts off the page stays until the next cell is done @search @editor', async ({
  page,
}) => {
  await waitForBoot(page)
  const ids = await seedRuns(page)
  await ipc(page, 'set_property', {
    blockId: ids[29],
    key: 'shoe',
    value: {
      value_text: 'old',
      value_num: null,
      value_date: null,
      value_ref: null,
      value_bool: null,
    },
  })
  await seedPage(page, 'Runs by distance', [
    [0, '{{query type:property key:distance table:true sort:distance}}'],
  ])
  await openPageByTitle(page, 'Runs by distance')
  const rows = page.locator('[data-testid="query-result"] tbody tr')
  const row = rows.filter({ hasText: 'Run 30' })
  await row.getByRole('button', { name: 'Edit Distance: 30' }).click()
  await row.getByRole('textbox', { name: 'Distance value' }).fill('99')
  await row.getByRole('button', { name: 'Edit Shoe: old' }).click()
  const shoe = row.getByRole('textbox', { name: 'Shoe value' })
  await shoe.fill('ne')
  await expect(row).toContainText('99')
  await shoe.pressSequentially('w')
  await shoe.press('Enter')
  // Now it is past the fifty that are loaded.
  await expect(row).toHaveCount(0)
  // The one that takes its place comes with its values.
  await expect(rows.last().getByRole('button', { name: 'Edit Distance: 51' })).toBeVisible()
  await expect
    .poll(async () => {
      const held = await ipc<{ key: string; value_text: string | null }[]>(page, 'get_properties', {
        blockId: ids[29],
      })
      return held.find(({ key }) => key === 'shoe')?.value_text
    })
    .toBe('new')
})

test('a heading filters every match, not the first page of them, and the block keeps it @search @editor', async ({
  page,
}) => {
  await waitForBoot(page)
  await ipc(page, 'create_property_def', {
    spaceId: SEED_IDS.SPACE_PERSONAL,
    key: 'splits',
    valueType: 'number',
    options: null,
    multiple: true,
  })
  const { ids } = await seedPage(
    page,
    'Runs',
    Array.from({ length: 60 }, (_, n): [number, string] => [0, `Run ${n + 1}`]),
  )
  for (const [n, id] of ids.entries()) {
    const none = { value_text: null, value_num: null, value_date: null, value_ref: null }
    // Every run has an item on each side of 40, and only one a split at it.
    await ipc(page, 'set_property', {
      blockId: id,
      key: 'splits',
      value: { ...none, value_bool: null, value_list: n === 0 ? [1, 40, 99] : [1, 99] },
    })
  }
  await seedPage(page, 'Even runs', [[0, '{{query type:property key:splits table:true}}']])
  await openPageByTitle(page, 'Even runs')
  const result = page.getByTestId('query-result')
  const rows = result.locator('[data-query-result]')
  await expect(rows).toHaveCount(50)
  // The oldest run is past the first page.
  await expect(rows.filter({ hasText: /^Run 1\D/ })).toHaveCount(0)

  const heading = result.getByRole('button', { name: 'Options for Splits' })
  const form = page.getByTestId('column-filter-form')
  const range = async (from: string, to: string) => {
    await heading.press('Enter')
    await activePopover(page).getByRole('button', { name: 'Filter…' }).press('Enter')
    await chooseSelectOption(page, 'What to ask', 'is between')
    await form.getByRole('textbox', { name: 'From' }).fill(from)
    await form.getByRole('textbox', { name: 'To' }).fill(to)
    await page.keyboard.press('Enter')
  }
  // One split has to be in the range: not one above its start and another below its end.
  await range('45', '30')
  await expect(rows).toHaveCount(1)
  await expect(rows).toContainText('Run 1')
  const chip = result.getByRole('group', { name: 'Filter: Splits is between 30 and 45' })
  await expect(chip).toBeVisible()

  await reopenPage(page, 'Even runs')
  await expect(rows).toHaveCount(1)
  await range('50', '60')
  await expect(rows).toHaveCount(0)
  await result.getByRole('button', { name: 'Remove filter Splits is between 50 and 60' }).click()
  await expect(rows).toHaveCount(1)
  await chip.getByRole('button', { name: /^Remove filter/ }).press('Delete')
  await expect(rows).toHaveCount(50)
  await expect(result.getByRole('group', { name: /^Filter:/ })).toHaveCount(0)
})

test('a text is another in any case, and an option of a select is not @search @editor', async ({
  page,
}) => {
  await waitForBoot(page)
  await ipc(page, 'create_property_def', {
    spaceId: SEED_IDS.SPACE_PERSONAL,
    key: 'shelf',
    valueType: 'select',
    options: '["home","Home"]',
    multiple: false,
  })
  const { ids } = await seedPage(page, 'Shelf', [
    [0, 'First book'],
    [0, 'Second book'],
    [0, 'Third book'],
  ])
  const none = { value_num: null, value_date: null, value_ref: null, value_bool: null }
  for (const [n, [series, shelf]] of [
    ['Dune', 'home'],
    ['dune', 'Home'],
    ['Emma', 'home'],
  ].entries()) {
    for (const [key, value_text] of [
      ['series', series],
      ['shelf', shelf],
    ]) {
      await ipc(page, 'set_property', { blockId: ids[n], key, value: { ...none, value_text } })
    }
  }
  const asked = async (title: string, query: string, books: string[]) => {
    await seedPage(page, title, [[0, `{{query type:property ${query} table:true}}`]])
    await openPageByTitle(page, title)
    const rows = page.getByTestId('query-result').locator('[data-query-result]')
    await expect(rows).toHaveCount(books.length)
    for (const book of books) await expect(rows.filter({ hasText: book })).toHaveCount(1)
  }
  await asked('One shelf', 'key:shelf value:Home', ['Second book'])
  await asked('One series', 'key:series value:DUNE', ['First book', 'Second book'])
  await asked('Every series', 'key:series', ['First book', 'Second book', 'Third book'])

  const result = page.getByTestId('query-result')
  await result.getByRole('button', { name: 'Options for Series' }).press('Enter')
  await activePopover(page).getByRole('button', { name: 'Filter…' }).press('Enter')
  await chooseSelectOption(page, 'What to ask', 'is')
  await page.getByTestId('column-filter-form').getByRole('textbox').fill('DUNE')
  await page.keyboard.press('Enter')
  const rows = result.locator('[data-query-result]')
  await expect(rows).toHaveCount(2)
  await reopenPage(page, 'Every series')
  await expect(rows).toHaveCount(2)
})

test('a heading dragged in a query block moves its column, and not the block @search @editor', async ({
  page,
}) => {
  await waitForBoot(page)
  await seedPage(page, 'Projects table', [
    [0, 'Above'],
    [0, '{{query type:property key:project table:true}}'],
  ])
  await openPageByTitle(page, 'Projects table')
  const table = page.locator('[data-testid="query-result"] table')
  const headers = table.getByRole('columnheader')
  await expect(headers).toHaveText(['Content', 'Context', 'Project', 'Page'])
  const from = await centerOf(table.getByRole('button', { name: 'Sort by Project' }), 'heading')
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await carryOver(from, headers.nth(1), (x, y) => page.mouse.move(x, y), 8)
  await expect(page.getByTestId('column-drop-line')).toBeVisible()
  await page.mouse.up()
  await dndClickGuardLifted(page)
  await expect(headers).toHaveText(['Content', 'Project', 'Context', 'Page'])

  await reopenPage(page, 'Projects table')
  await expect(headers).toHaveText(['Content', 'Project', 'Context', 'Page'])
  await expect(page.locator('[data-testid="sortable-block"]').first()).toContainText('Above')
})

test.describe('with a finger @search @editor @mobile', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
  test('a hold on a heading in a query block opens no block menu, and behind its sheet lifts nothing', async ({
    page,
  }) => {
    await waitForBoot(page)
    await seedPage(page, 'Projects table', [
      [0, 'Above'],
      [0, '{{query type:property key:project table:true}}'],
    ])
    await openPageByTitle(page, 'Projects table')
    const table = page.locator('[data-testid="query-result"] table')
    // By tag: an open sheet hides the table from the accessibility tree.
    const headers = table.locator('th')
    const automatic = ['Content', 'Context', 'Project', 'Page']
    await expect(headers).toHaveText(automatic)
    const heading = table.getByRole('button', { name: 'Context', exact: true })

    // Past the block's own hold.
    await touchLongPress(page, '[data-testid="query-result"] th:nth-child(2) button', 900)
    await expect(page.locator('[role="menu"], [role="dialog"]')).toHaveCount(0)
    await expect(headers).toHaveText(automatic)

    await heading.tap()
    const sheet = page.getByRole('dialog', { name: 'Context' })
    await expect(sheet).toBeVisible()
    await withTouch(page, async (touch) => {
      await touch.start(60, 80)
      // Longer than the hold that lifts a heading.
      await page.waitForTimeout(TOUCH_HOLD_MS)
      for (let x = 70; x <= 300; x += 10) await touch.move(x, 80)
      await expect(headers.nth(1)).toHaveCSS('opacity', '1')
      await touch.end()
    })
    await expect(headers).toHaveText(automatic)
  })
})

test('a column whose only value is removed stays until the page is opened again @search @editor', async ({
  page,
}) => {
  await waitForBoot(page)
  const { ids } = await seedPage(page, 'Emptied task', [[0, 'Return the book']])
  await ipc(page, 'set_due_date', { blockId: ids[0], date: '2099-01-15' })
  await ipc(page, 'set_todo_state', { blockId: ids[0], state: 'TODO' })
  await ipc(page, 'set_property', {
    blockId: ids[0],
    key: 'lent-by',
    value: {
      value_text: 'Ann',
      value_num: null,
      value_date: null,
      value_ref: null,
      value_bool: null,
    },
  })
  await seedPage(page, 'Emptied table', [[0, '{{query type:property key:lent-by table:true}}']])
  await openPageByTitle(page, 'Emptied table')
  const table = page.locator('[data-testid="query-result"] table')
  const headers = table.getByRole('columnheader')
  await expect(headers).toHaveText(['Content', 'State', 'Due date', 'Lent By', 'Page'])

  await table.getByRole('button', { name: 'Edit Due date: Jan 15, 2099' }).click()
  await page.getByRole('button', { name: 'Clear', exact: true }).click()
  await expect(table.getByRole('button', { name: 'Set Due date' })).toBeFocused()
  await expect(headers).toHaveText(['Content', 'State', 'Due date', 'Lent By', 'Page'])

  await reopenPage(page, 'Emptied table')
  await expect(headers).toHaveText(['Content', 'State', 'Lent By', 'Page'])
})

test('query table cells hold their words whole beside a long one, in block mode and page mode @search @editor', async ({
  page,
}) => {
  await waitForBoot(page)
  const { ids } = await seedPage(page, 'Whole words task', [
    [0, 'A task with a long sentence for its text. '.repeat(6).trim()],
  ])
  await seedPage(page, 'Whole words table', [
    [0, '{{query type:property key:shelf-side table:true}}'],
  ])
  const text = (value: string) => ({
    value_text: value,
    value_num: null,
    value_date: null,
    value_ref: null,
    value_bool: null,
  })
  await ipc(page, 'set_todo_state', { blockId: ids[0], state: 'DOING' })
  await ipc(page, 'set_due_date', { blockId: ids[0], date: '2099-01-15' })
  await ipc(page, 'set_scheduled_date', { blockId: ids[0], date: '2099-01-14' })
  await ipc(page, 'set_property', { blockId: ids[0], key: 'shelf-side', value: text('left') })
  // A long value still wraps between its words.
  const long = 'What the shelf is for, in a sentence. '.repeat(5).trim()
  await ipc(page, 'set_property', { blockId: ids[0], key: 'about', value: text(long) })

  const table = page.locator('[data-testid="query-result"] table')
  /** How many lines each header and value is drawn over. */
  const lines = () =>
    table.locator('th, td').evaluateAll((cells) =>
      Object.fromEntries(
        cells.map((cell) => {
          const tops = new Set<number>()
          const words = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT)
          for (let node = words.nextNode(); node !== null; node = words.nextNode()) {
            const range = document.createRange()
            range.selectNodeContents(node)
            for (const line of range.getClientRects()) tops.add(Math.round(line.top))
          }
          return [cell.textContent, tops.size]
        }),
      ),
    )
  const expectWhole = async (where: string) => {
    await expect(table.getByRole('cell', { name: 'Jan 15, 2099' })).toBeVisible()
    // The property columns come in after the rows.
    await expect(table.getByRole('cell', { name: long })).toBeVisible()
    const { [long]: longLines, ...rest } = await lines()
    expect(longLines, `${where}: a long value wraps`).toBeGreaterThan(1)
    expect(rest, where).toEqual(Object.fromEntries(Object.keys(rest).map((cell) => [cell, 1])))
    expect(Object.keys(rest)).toEqual(
      expect.arrayContaining([
        'Due date',
        'Scheduled',
        'Shelf Side',
        'DOING',
        'Jan 15, 2099',
        'Jan 14, 2099',
      ]),
    )
    await expectNoHorizontalOverflow(page, undefined, where)
  }

  await openPageByTitle(page, 'Whole words table')
  for (const viewport of [
    { width: 1280, height: 800 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(viewport)
    await expectWhole(`block mode, ${viewport.width} px`)
  }
  await page.setViewportSize({ width: 900, height: 800 })
  await modeSwitch(page, 'Page').click()
  // Block mode's table is gone before page mode's is measured.
  await expect(page.locator(PAGE_EDITOR).locator('table')).toBeVisible()
  await expect(table).toHaveCount(1)
  await expectWhole('page mode')
})
