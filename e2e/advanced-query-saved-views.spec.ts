/**
 * Advanced query saved views: a saved query is in the *Saved views* menu after
 * leaving the view and coming back, applying it restores its tree and results,
 * rename, delete and its Undo stick, and another space does not list it. A view is a page carrying
 * the `saved_view` property, left out of the Pages list and the `[[`
 * picker, and a deleted one waits in the Trash.
 *
 * Seed ids pointer: `SEED_IDS` in `src/lib/tauri-mock/seed.ts`; the opt-in
 * second space "Work" is `seedWorkSpace` there.
 */
import type { Locator, Page } from '@playwright/test'

import { openQueryForm, openSavedViews, saveQueryView } from './domain'
import {
  activeSuggestionList,
  expect,
  focusBlock,
  navigateToView,
  openPage,
  pickFilterRow,
  switchToSpace,
  test,
  waitForBoot,
} from './helpers'

const VIEW = 'Work blocks'
const RENAMED = 'Work items'

test.beforeEach(async ({ page }) => {
  await waitForBoot(page)
})

function resultRows(page: Page): Locator {
  return page.getByRole('list', { name: 'Query results' }).getByRole('listitem')
}

const savedViews = (page: Page): Locator => page.getByTestId('saved-views-trigger')

/** Press `row` in the own menu of the view named `name`. */
async function pickViewAction(page: Page, name: string, row: string): Promise<void> {
  const menu = await openSavedViews(page)
  await menu.getByRole('button', { name: `Actions for ${name}`, exact: true }).click()
  await menu.getByRole('button', { name: row, exact: true }).click()
  await expect(menu).toBeHidden()
}

/** The menu lists `names`, or says that there are none. */
async function expectSavedViews(page: Page, names: string[]): Promise<void> {
  const menu = await openSavedViews(page)
  await expect(menu.getByRole('listitem')).toHaveText(names)
  await expect(menu.getByText('No saved views yet')).toHaveCount(names.length === 0 ? 1 : 0)
  await page.keyboard.press('Escape')
  await expect(menu).toBeHidden()
}

function tagLeaf(page: Page): Locator {
  return page
    .getByRole('group', { name: 'Filter', exact: true })
    .getByRole('group', { name: 'tag: work', exact: true })
}

/** Leave Advanced query for the journal and open it again, its form unfolded. */
async function reopenAdvancedQuery(page: Page): Promise<void> {
  await navigateToView(page, 'Journal')
  await navigateToView(page, 'Advanced query')
  await openQueryForm(page)
}

/** The tag `work` leaf keeps exactly the three seeded blocks tagged `work`. */
const WORK_ROWS = [/Weekly standup notes/, /Fix login bug/, /Ship v2\.0 release/]

test('a saved view is listed after leaving, loads, renames, deletes to the Trash, and stays in its space @search @spaces @pages @editor', async ({
  page,
}) => {
  await navigateToView(page, 'Advanced query')
  const root = page.getByRole('group', { name: 'Filter', exact: true })
  const pop = await pickFilterRow(page, 'Tag', root)
  await pop.getByRole('option', { name: 'work', exact: true }).click()
  await expect(tagLeaf(page)).toBeVisible()
  await expect(resultRows(page)).toHaveText(WORK_ROWS)

  await saveQueryView(page, VIEW)
  await expect(savedViews(page)).toHaveAccessibleName(`Saved views — ${VIEW} applied`)

  // Clear the builder so only the view can bring the leaf back.
  await page.getByRole('button', { name: 'Clear all', exact: true }).click()
  await expect(tagLeaf(page)).toHaveCount(0)
  await expect(savedViews(page)).toHaveAccessibleName('Saved views')

  await reopenAdvancedQuery(page)
  await expectSavedViews(page, [VIEW])
  await expect(tagLeaf(page)).toHaveCount(0)

  // The view's page is in no page list: not in the Pages view, not offered by `[[`.
  await navigateToView(page, 'Pages')
  await expect(page.getByRole('grid').getByText('Quick Notes', { exact: true })).toBeVisible()
  await expect(page.getByRole('grid').getByText(VIEW, { exact: true })).toHaveCount(0)
  await openPage(page, 'Getting Started')
  await focusBlock(page)
  await page.keyboard.press('End')
  await page.keyboard.type(' [[Work bl', { delay: 30 })
  await expect(activeSuggestionList(page).getByTestId('suggestion-item')).toHaveText([
    /^Create\s*Work bl$/,
  ])
  await page.keyboard.press('Escape')
  await navigateToView(page, 'Advanced query')
  const menu = await openSavedViews(page)
  await menu.getByRole('button', { name: `Apply view ${VIEW}`, exact: true }).click()
  // Applying it folds the form under the query's summary.
  await expect(page.getByTestId('advanced-query-summary')).toHaveText('tag: work')
  await expect(resultRows(page)).toHaveText(WORK_ROWS)
  await openQueryForm(page)
  await expect(tagLeaf(page)).toBeVisible()

  await pickViewAction(page, VIEW, 'Rename')
  const renameDialog = page.getByRole('dialog', { name: 'Rename', exact: true })
  await expect(renameDialog.getByRole('textbox')).toBeFocused()
  await renameDialog.getByRole('textbox').fill(RENAMED)
  await renameDialog.getByRole('button', { name: 'Save', exact: true }).click()
  await reopenAdvancedQuery(page)
  await expectSavedViews(page, [RENAMED])

  await switchToSpace(page, 'Work')
  await navigateToView(page, 'Advanced query')
  await expectSavedViews(page, [])
  await switchToSpace(page, 'Personal')
  await navigateToView(page, 'Advanced query')
  await openQueryForm(page)
  await expectSavedViews(page, [RENAMED])

  await pickViewAction(page, RENAMED, 'Delete')
  const deleted = page
    .locator('[data-sonner-toast]')
    .filter({ hasText: `Deleted view "${RENAMED}"` })
  await deleted.getByRole('button', { name: 'Undo', exact: true }).click()
  await reopenAdvancedQuery(page)
  await expectSavedViews(page, [RENAMED])

  await pickViewAction(page, RENAMED, 'Delete')
  await reopenAdvancedQuery(page)
  await expectSavedViews(page, [])

  await navigateToView(page, 'Trash')
  await expect(page.getByTestId('trash-item').filter({ hasText: RENAMED })).toHaveCount(1)
})
