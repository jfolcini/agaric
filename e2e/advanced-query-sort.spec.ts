// @real-backend
/**
 * An advanced query sorts its whole result by a property, in the order of the
 * property's type, and a saved view keeps the sort.
 *
 * On the real backend: the order is the engine's, over more rows than a page.
 */

import type { Locator, Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import { openQueryForm, openSavedViews, saveQueryView } from './domain'
import {
  chooseSelectOption,
  expect,
  ipc,
  navigateToView,
  seedSearchBlocks,
  test,
  waitForBoot,
} from './helpers'

const resultRows = (page: Page): Locator =>
  page.getByRole('list', { name: 'Query results' }).getByRole('listitem')

/** The first three results, top to bottom. */
async function expectTopRows(page: Page, words: [string, string, string]): Promise<void> {
  for (const [i, word] of words.entries()) {
    await expect(resultRows(page).nth(i)).toContainText(`srtword ${word}`)
  }
}

/** Three rated blocks and `unrated` more, and a query for them all, sorted by their rating. */
async function sortByRating(page: Page, unrated: number): Promise<void> {
  await waitForBoot(page)
  await ipc(page, 'create_property_def', {
    spaceId: SEED_IDS.SPACE_PERSONAL,
    key: 'rating',
    valueType: 'number',
    options: null,
    multiple: false,
  })
  // The first ones made, so newest-first puts them past the first page of 50.
  await seedSearchBlocks(page, [
    { content: 'srtword nine', props: { rating: 9 } },
    { content: 'srtword ten', props: { rating: 10 } },
    { content: 'srtword minus', props: { rating: -1 } },
    ...Array.from({ length: unrated }, (_, i) => ({ content: `srtword unrated${i}` })),
  ])

  await navigateToView(page, 'Advanced query')
  await page.getByRole('searchbox', { name: 'Full-text search' }).fill('srtword')
  await expect(page.getByTestId('advanced-query-total')).toHaveText(
    `${3 + unrated} matching blocks`,
  )
  await page.getByRole('button', { name: 'Add sort' }).click()
  await chooseSelectOption(page, 'Sort field', 'Property')
  await chooseSelectOption(page, 'Property to sort by', 'Rating')
  await expectTopRows(page, ['minus', 'nine', 'ten'])
}

test('sorts by a number property over every row @search', async ({ page }) => {
  await sortByRating(page, 52)
  await chooseSelectOption(page, 'Sort direction', 'Descending')
  // No value stays last: the rated rows lead both ways.
  await expectTopRows(page, ['ten', 'nine', 'minus'])
})

test('a saved view keeps the sort by a property @search', async ({ page }) => {
  await sortByRating(page, 1)
  await chooseSelectOption(page, 'Sort direction', 'Descending')
  await expectTopRows(page, ['ten', 'nine', 'minus'])

  await saveQueryView(page, 'Best rated')
  await navigateToView(page, 'Pages')
  await navigateToView(page, 'Advanced query')
  // The view of the last visit is still up: turn its sort round, so it is the view that turns it back.
  await openQueryForm(page)
  await chooseSelectOption(page, 'Sort direction', 'Ascending')
  await expectTopRows(page, ['minus', 'nine', 'ten'])
  const views = await openSavedViews(page)
  await views.getByRole('button', { name: 'Apply view Best rated' }).click()
  await expectTopRows(page, ['ten', 'nine', 'minus'])
  await expect(page.getByText('sorted by Rating ↓')).toBeVisible()
})
