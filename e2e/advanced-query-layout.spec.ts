/**
 * Advanced query layout: a query that has run shows its results
 * first, under a one-line summary of the query whose *Edit query* button opens
 * the form; on a phone the form fits the screen with its add buttons in the
 * form's column; and result rows are the shared list row with a type icon.
 * Each is what one surface draws over IPC calls the mock models, so the mock
 * lane shows it failing.
 */
import { devices, type Locator, type Page } from '@playwright/test'

import { openSavedViews, saveQueryView } from './domain'
import {
  chooseSelectOption,
  expect,
  expectNoHorizontalOverflow,
  navigateToView,
  pickFilterRow,
  test,
  waitForBoot,
} from './helpers'

const pixel = devices['Pixel 7']
const PHONE = {
  viewport: { width: 412, height: 915 },
  userAgent: pixel.userAgent,
  hasTouch: true,
  isMobile: true,
  deviceScaleFactor: 1,
}

test.beforeEach(async ({ page }) => {
  await waitForBoot(page)
})

function resultList(page: Page): Locator {
  return page.getByRole('list', { name: 'Query results' })
}

function rootGroup(page: Page): Locator {
  return page.getByRole('group', { name: 'Filter', exact: true })
}

function editQuery(page: Page): Locator {
  return page.getByRole('button', { name: 'Edit query', exact: true })
}

async function box(el: Locator): Promise<{ x: number; y: number; width: number; height: number }> {
  const b = await el.boundingBox()
  if (b === null) throw new Error('not laid out')
  return b
}

/** Save "tag work, sorted by Created" as a view, clear the builder, and load the view. */
async function loadWorkView(page: Page): Promise<void> {
  await navigateToView(page, 'Advanced query')
  const pop = await pickFilterRow(page, 'Tag', rootGroup(page))
  await pop.getByRole('option', { name: 'work', exact: true }).click()
  await page.getByRole('button', { name: 'Add sort', exact: true }).click()
  await saveQueryView(page, 'Work blocks')
  await page.getByRole('button', { name: 'Clear conditions', exact: true }).click()
  const menu = await openSavedViews(page)
  await menu.getByRole('button', { name: 'Apply view Work blocks', exact: true }).click()
  await expect(resultList(page).getByRole('listitem')).toHaveCount(4)
}

/** The view's four results sit on screen below the folded form's summary. */
async function expectResultsFirst(page: Page): Promise<void> {
  const rows = resultList(page).getByRole('listitem')
  await expect(rows).toHaveCount(4)
  for (const row of await rows.all()) await expect(row).toBeInViewport({ ratio: 1 })
  await expect(editQuery(page)).toHaveAttribute('aria-expanded', 'false')
  await expect(rootGroup(page)).toBeHidden()
  const summary = page.getByTestId('advanced-query-summary')
  await expect(summary).toHaveText('tag: work · sorted by Created ↑')
  expect((await box(summary)).y).toBeLessThan((await box(resultList(page))).y)
}

/** Load a saved view, check it opens on its results, come back to it, and unfold its form. */
async function resultsFirstJourney(page: Page): Promise<void> {
  await loadWorkView(page)
  await expectResultsFirst(page)

  // Coming back to a query that has run keeps the form folded.
  await navigateToView(page, 'Journal')
  await navigateToView(page, 'Advanced query')
  await expectResultsFirst(page)

  await editQuery(page).click()
  await expect(editQuery(page)).toHaveAttribute('aria-expanded', 'true')
  await expect(rootGroup(page).getByRole('group', { name: 'tag: work', exact: true })).toBeVisible()
}

test("a loaded saved view shows its results first, under the folded form's summary @search", async ({
  page,
}) => {
  await resultsFirstJourney(page)
})

test.describe('on a phone @search @mobile @pages', () => {
  test.use(PHONE)

  test("a loaded saved view shows its results first, under the folded form's summary", async ({
    page,
  }) => {
    await resultsFirstJourney(page)
  })

  test('Saved views and Edit query fit a narrow screen in German, the longest', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 360, height: 780 })
    await navigateToView(page, 'Advanced query')
    await page.evaluate(() => localStorage.setItem('agaric-language', 'de'))
    await page.reload()
    for (const name of ['Gespeicherte Ansichten', 'Abfrage bearbeiten']) {
      await expect(page.getByRole('button', { name, exact: true })).toBeInViewport({ ratio: 1 })
    }
  })

  test('the query form fits the screen, its add buttons in the form column', async ({ page }) => {
    await navigateToView(page, 'Advanced query')
    const row = resultList(page).getByRole('listitem').first()
    const rowHeight = Math.round((await box(row)).height)

    await page.getByRole('button', { name: 'Add sort', exact: true }).click()
    await page.getByRole('button', { name: 'Add summary', exact: true }).click()
    await chooseSelectOption(page, 'Summarize', 'Property')
    // Not `chooseSelectOption`: the date grouping adds a "Date to group by" picker.
    await page.getByRole('combobox', { name: 'Group by', exact: true }).click()
    await page.getByRole('option', { name: 'Date', exact: true }).click()
    await expect(page.getByTestId('advanced-query-group-date')).toBeVisible()
    await expectNoHorizontalOverflow(page)

    const form = page.getByRole('group', { name: 'Query controls' })
    const formLeft = Math.round((await box(form)).x)
    for (const name of ['Add sort', 'Add summary']) {
      const button = page.getByRole('button', { name, exact: true })
      expect(Math.round((await box(button)).x), name).toBe(formLeft)
    }

    // A summary's two pickers share a line; its property key takes the next.
    const opPicker = await box(page.getByRole('combobox', { name: 'Summary type' }))
    const target = await box(page.getByRole('combobox', { name: 'Summarize', exact: true }))
    const key = await box(page.getByRole('combobox', { name: 'Property to summarize' }))
    expect(Math.round(target.y)).toBe(Math.round(opPicker.y))
    expect(key.y).toBeGreaterThan(opPicker.y + opPicker.height)

    // NOT paints the 36 px of the All / Any segments beside it, both there for two conditions.
    await page.getByRole('button', { name: 'Add group', exact: true }).last().click()
    await page.getByRole('button', { name: 'Add group', exact: true }).last().click()
    const header = rootGroup(page).locator('> div').first()
    const not = header.getByRole('button', { name: 'NOT', exact: true })
    const op = header.getByRole('radiogroup', { name: 'Match' })
    expect(Math.round((await box(not)).height)).toBe(36)
    expect(Math.round((await box(op)).height)).toBe(36)
    // The segments span what NOT leaves of its line, not a line of their own.
    expect(Math.round((await box(op)).y)).toBe(Math.round((await box(not)).y))

    // A result row is as tall as a Pages row.
    await navigateToView(page, 'Pages')
    const pageRow = page.getByRole('grid').getByRole('row').nth(1)
    expect(rowHeight).toBe(Math.round((await box(pageRow)).height))
  })
})

test('result rows carry a type icon and the shared list row height @search', async ({ page }) => {
  await navigateToView(page, 'Advanced query')
  const list = resultList(page)
  const type = (name: string | RegExp): Locator =>
    list.getByRole('listitem', { name, exact: true }).getByTestId('query-result-type')
  await expect(type('work')).toHaveAttribute('data-type', 'tag')
  await expect(type('Getting Started')).toHaveAttribute('data-type', 'page')
  // A journal page goes by its date as the app writes it.
  await expect(type(/^\w{3}, \w{3} \d{1,2}, \d{4}$/).first()).toHaveAttribute(
    'data-type',
    'journal',
  )
  await expect(type('Weekly standup notes Meetings')).toHaveAttribute('data-type', 'block')
  // A task shows its state's checkbox instead.
  await expect(
    list.getByRole('listitem', { name: /^TODO Buy groceries/ }).locator('.task-checkbox'),
  ).toHaveCount(1)
  await expect(
    list
      .getByRole('listitem')
      .filter({ hasNot: page.locator('[data-testid="query-result-type"], .task-checkbox') }),
  ).toHaveCount(0)

  // `listRowVariants`' default density: py-2.5 around a text-sm line.
  for (const name of ['Getting Started', /^TODO Buy groceries/]) {
    expect((await box(list.getByRole('listitem', { name }).first())).height).toBe(40)
  }

  // An empty query starts with its form open.
  await expect(editQuery(page)).toHaveAttribute('aria-expanded', 'true')
})
