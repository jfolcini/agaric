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
  settleBackend,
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

test('sorts by a number property over every row, and a saved view keeps the sort @search', async ({
  page,
}) => {
  await waitForBoot(page)
  await ipc(page, 'create_property_def', {
    spaceId: SEED_IDS.SPACE_PERSONAL,
    key: 'rating',
    valueType: 'number',
    options: null,
    multiple: false,
  })
  // The first ones made, so newest-first puts them past the first page of 50.
  const rated = await seedSearchBlocks(page, [
    { content: 'srtword nine' },
    { content: 'srtword ten' },
    { content: 'srtword minus' },
  ])
  for (const [i, rating] of [9, 10, -1].entries()) {
    await ipc(page, 'set_property', {
      blockId: rated[i],
      key: 'rating',
      value: {
        value_text: null,
        value_num: rating,
        value_date: null,
        value_ref: null,
        value_bool: null,
      },
    })
  }
  await seedSearchBlocks(
    page,
    Array.from({ length: 52 }, (_, i) => ({ content: `srtword unrated${i}` })),
  )
  await settleBackend(page)

  await navigateToView(page, 'Advanced query')
  await page.getByRole('searchbox', { name: 'Full-text search' }).fill('srtword')
  await expect(page.getByTestId('advanced-query-total')).toHaveText('55 matching blocks')
  await page.getByRole('button', { name: 'Add sort' }).click()
  await chooseSelectOption(page, 'Sort field', 'Property')
  await chooseSelectOption(page, 'Property to sort by', 'rating')
  await expectTopRows(page, ['minus', 'nine', 'ten'])
  await chooseSelectOption(page, 'Sort direction', 'Descending')
  // No value stays last: the rated rows lead both ways.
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
  await expect(page.getByText('sorted by rating ↓')).toBeVisible()
})
