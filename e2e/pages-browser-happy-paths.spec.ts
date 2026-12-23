import type { Locator, Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  activeAlertDialog,
  activeDialog,
  activePopover,
  clearConsoleErrors,
  createPageFromPagesView,
  expect,
  failNext,
  getConsoleErrors,
  navigateToView,
  openAddFilter,
  test,
  waitForBoot,
} from './helpers'

/**
 * Pages browser happy paths: creating a page from a namespace
 * folder's `+`, multi-select batch Trash, saved views (pages of their own,
 * #6544, which the list leaves out and the Trash keeps), and a header rename
 * refused for a taken title. Each is one view's state over IPC calls the mock
 * models, so it is shown failing here, in `e2e/`.
 *
 * The default "Exclude journal pages" chip stays on, so the seed lists
 * five pages: Getting Started, Meeting Notes Template, Meetings, Projects,
 * Quick Notes.
 */

// `SEED_IDS` in `src/lib/tauri-mock/seed.ts`.
const PAGE_PROJECTS = SEED_IDS.PAGE_PROJECTS
const PAGE_MEETINGS = SEED_IDS.PAGE_MEETINGS
const PAGE_TMPL_MEETING = SEED_IDS.PAGE_TMPL_MEETING

const grid = (page: Page): Locator => page.getByRole('grid')

const flatPageTitles = (page: Page): Locator =>
  grid(page).locator('[data-page-item] .page-browser-item-title')

async function openPagesView(page: Page): Promise<void> {
  await navigateToView(page, 'Pages')
  await expect(grid(page)).toBeVisible()
}

async function selectSort(page: Page, option: string): Promise<void> {
  await page.getByRole('combobox', { name: 'Sort order' }).click()
  await page.getByRole('option', { name: option, exact: true }).click()
  await expect(page.getByRole('listbox')).toHaveCount(0)
}

test.beforeEach(async ({ page }) => {
  await waitForBoot(page)
  await openPagesView(page)
})

test('the + on a namespace folder creates a page inside it through the New page dialog @pages', async ({
  page,
}) => {
  // The seed has no namespaced page, so make the `Work` folder first.
  await createPageFromPagesView(page, 'Work/Alpha')
  await openPagesView(page)

  await page.getByRole('button', { name: 'Create page under Work', exact: true }).click()
  const dialog = activeDialog(page)
  const input = dialog.getByRole('textbox', { name: 'New page title' })
  await expect(input).toBeFocused()
  await expect(input).toHaveValue('Work/')
  await expect(dialog.getByTestId('new-page-parent-path')).toHaveText('Inside Work')

  await input.press('End')
  await input.pressSequentially('Beta')
  await input.press('Enter')
  await expect(page.locator('[aria-label="Page title"]')).toHaveText('Work/Beta')

  await openPagesView(page)
  const folder = page.locator('[data-page-tree-row]').filter({
    has: page.getByRole('button', { name: 'Toggle Work namespace', exact: true }),
  })
  await expect(folder.locator('span[data-page-title^="Work/"]')).toHaveText(['Alpha', 'Beta'])
})

test('Ctrl+Click and Shift+Click select three pages, and batch Trash moves them to Trash @pages', async ({
  page,
}) => {
  await expect(flatPageTitles(page)).toHaveText([
    'Getting Started',
    'Meeting Notes Template',
    'Meetings',
    'Projects',
    'Quick Notes',
  ])

  await page.getByTestId(`page-select-${PAGE_TMPL_MEETING}`).click({ modifiers: ['ControlOrMeta'] })
  await page.getByTestId(`page-select-${PAGE_PROJECTS}`).click({ modifiers: ['Shift'] })
  const toolbar = page.getByRole('toolbar', { name: '3 selected', exact: true })
  await expect(toolbar).toBeVisible()
  // Never clicked: the Shift range swept it in.
  await expect(page.getByTestId(`page-select-${PAGE_MEETINGS}`)).toBeChecked()

  await toolbar.getByRole('button', { name: 'Trash', exact: true }).click()
  const confirm = activeAlertDialog(page)
  await expect(confirm.getByText('Move 3 pages to the Trash?', { exact: true })).toBeVisible()
  await confirm.getByRole('button', { name: 'Move to Trash', exact: true }).click()
  await expect(flatPageTitles(page)).toHaveText(['Getting Started', 'Quick Notes'])

  await navigateToView(page, 'Trash')
  await expect(page.getByTestId('trash-item')).toHaveCount(3)
  for (const id of [PAGE_TMPL_MEETING, PAGE_MEETINGS, PAGE_PROJECTS]) {
    await expect(page.locator(`#trash-item-${id}`)).toBeVisible()
  }

  await openPagesView(page)
  await expect(flatPageTitles(page)).toHaveText(['Getting Started', 'Quick Notes'])
})

test('Ctrl+Click and Shift+Click on page titles select them instead of opening them @pages', async ({
  page,
}) => {
  const title = (name: string) => grid(page).getByText(name, { exact: true })
  await title('Meeting Notes Template').click({ modifiers: ['ControlOrMeta'] })
  await expect(page.getByRole('toolbar', { name: '1 selected', exact: true })).toBeVisible()
  await title('Projects').click({ modifiers: ['Shift'] })
  await expect(page.getByRole('toolbar', { name: '3 selected', exact: true })).toBeVisible()
  await expect(page.getByTestId(`page-select-${PAGE_MEETINGS}`)).toBeChecked()

  await title('Meetings').click({ modifiers: ['ControlOrMeta'] })
  await expect(page.getByRole('toolbar', { name: '2 selected', exact: true })).toBeVisible()
  await expect(page.getByTestId(`page-select-${PAGE_MEETINGS}`)).not.toBeChecked()
  await expect(page.locator('[aria-label="Page title"]')).toHaveCount(0)
  // The range is the pages', not a stretch of selected text.
  expect(await page.evaluate(() => String(getSelection()))).toBe('')

  await title('Quick Notes').click()
  await expect(page.locator('[aria-label="Page title"]')).toHaveText('Quick Notes')
})

test('a saved view restores its sort and filter chips, stays out of the list, and deletes to the Trash @pages', async ({
  page,
}) => {
  const sort = page.getByRole('combobox', { name: 'Sort order' })
  const orphanChip = page.getByRole('group', { name: 'Filter: Orphan', exact: true })
  const journalChip = page.getByRole('group', { name: 'Filter: Exclude journal pages' })
  const savedViews = page.getByTestId('saved-views-trigger')
  // Orphans outside the journal, most child blocks first (`compareMetaRows`).
  const viewRows = ['Projects', 'Meeting Notes Template', 'Meetings']

  await selectSort(page, 'Most content')
  await openAddFilter(page)
  await activePopover(page)
    .getByRole('button', { name: /^Orphan/ })
    .click()
  await expect(orphanChip).toBeVisible()
  await expect(flatPageTitles(page)).toHaveText(viewRows)

  await savedViews.click()
  await activePopover(page).getByRole('button', { name: 'Save current view…' }).click()
  const dialog = activeDialog(page)
  await dialog.getByRole('textbox', { name: 'Name' }).fill('Orphans by size')
  await dialog.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(savedViews).toHaveAccessibleName('Saved views — Orphans by size applied')

  await page.getByRole('button', { name: 'Clear all', exact: true }).click()
  await selectSort(page, 'Alphabetical')
  await expect(journalChip).toHaveCount(0)
  // The six seeded pages, and not the view's own page.
  await expect(flatPageTitles(page)).toHaveCount(6)
  await expect(grid(page).getByText('Orphans by size', { exact: true })).toHaveCount(0)
  await expect(savedViews).toHaveAccessibleName('Saved views')

  await navigateToView(page, 'Journal')
  await openPagesView(page)
  await savedViews.click()
  await activePopover(page).getByRole('button', { name: 'Apply view Orphans by size' }).click()

  await expect(sort).toHaveText('Most content')
  await expect(orphanChip).toBeVisible()
  await expect(journalChip).toBeVisible()
  await expect(flatPageTitles(page)).toHaveText(viewRows)
  await expect(savedViews).toHaveAccessibleName('Saved views — Orphans by size applied')

  await savedViews.click()
  await activePopover(page).getByRole('button', { name: 'Delete view Orphans by size' }).click()
  await expect(savedViews).toHaveAccessibleName('Saved views')
  await navigateToView(page, 'Trash')
  await expect(page.getByTestId('trash-item').filter({ hasText: 'Orphans by size' })).toHaveCount(1)
})

// A rename onto a free title is covered by `rename-invalidation.spec.ts`.
test('renaming a page in its header onto an existing title is refused and keeps the old title @pages', async ({
  page,
}) => {
  const title = page.locator('[aria-label="Page title"]')
  await grid(page).getByText('Projects', { exact: true }).click()
  await expect(title).toHaveText('Projects')

  await title.fill('Meetings')
  await title.press('Enter')
  await expect(
    page
      .locator('[data-sonner-toast]')
      .getByText('A page with this title already exists in this space', { exact: true }),
  ).toBeVisible()
  await expect(title).toHaveText('Projects')
  // The refusal is logged on purpose.
  await expect
    .poll(() => getConsoleErrors(page))
    .toEqual([expect.stringContaining('Failed to rename page')])
  clearConsoleErrors(page)

  await openPagesView(page)
  await expect(flatPageTitles(page)).toHaveText([
    'Getting Started',
    'Meeting Notes Template',
    'Meetings',
    'Projects',
    'Quick Notes',
  ])
  await grid(page).getByText('Projects', { exact: true }).click()
  await expect(title).toHaveText('Projects')
})

// A title is one name in any case: another spelling of a taken title
// is refused the same way.
test('renaming a page in its header onto another case of a taken title is refused @pages', async ({
  page,
}) => {
  const title = page.locator('[aria-label="Page title"]')
  await grid(page).getByText('Projects', { exact: true }).click()
  await expect(title).toHaveText('Projects')

  await title.fill('MEETINGS')
  await title.press('Enter')
  await expect(
    page
      .locator('[data-sonner-toast]')
      .getByText('A page with this title already exists in this space', { exact: true }),
  ).toBeVisible()
  await expect(title).toHaveText('Projects')
  await expect
    .poll(() => getConsoleErrors(page))
    .toEqual([expect.stringContaining('Failed to rename page')])
  clearConsoleErrors(page)

  await openPagesView(page)
  await expect(flatPageTitles(page)).toHaveText([
    'Getting Started',
    'Meeting Notes Template',
    'Meetings',
    'Projects',
    'Quick Notes',
  ])
})

function toast(page: Page, text: string): Locator {
  return page.locator('[data-sonner-toast]').filter({ hasText: text })
}

test('Undo on a batch Trash brings the pages back, and the Trash holds none of them @pages', async ({
  page,
}) => {
  await page.getByTestId(`page-select-${PAGE_MEETINGS}`).click({ modifiers: ['ControlOrMeta'] })
  await page.getByTestId(`page-select-${PAGE_PROJECTS}`).click({ modifiers: ['ControlOrMeta'] })
  const toolbar = page.getByRole('toolbar', { name: '2 selected', exact: true })
  await toolbar.getByRole('button', { name: 'Trash', exact: true }).click()
  await activeAlertDialog(page).getByRole('button', { name: 'Move to Trash', exact: true }).click()
  // The trash itself is the test above's; the toast lasts a few seconds.
  await toast(page, 'Moved 2 pages to Trash').getByRole('button', { name: 'Undo' }).click()
  await expect(toast(page, 'Restored 2 pages')).toBeVisible()
  await expect(flatPageTitles(page)).toHaveCount(5)

  await navigateToView(page, 'Trash')
  await expect(page.getByText('Nothing in trash. Deleted items will appear here.')).toBeVisible()
  await openPagesView(page)
  await expect(flatPageTitles(page)).toHaveText([
    'Getting Started',
    'Meeting Notes Template',
    'Meetings',
    'Projects',
    'Quick Notes',
  ])
})

test('Undo on a deleted saved view brings it back to the list of views @pages', async ({
  page,
}) => {
  const savedViews = page.getByTestId('saved-views-trigger')
  await selectSort(page, 'Most content')
  await savedViews.click()
  await activePopover(page).getByRole('button', { name: 'Save current view…' }).click()
  const dialog = activeDialog(page)
  await dialog.getByRole('textbox', { name: 'Name' }).fill('By size')
  await dialog.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(dialog).toHaveCount(0)

  await savedViews.click()
  await activePopover(page).getByRole('button', { name: 'Delete view By size' }).click()
  await toast(page, 'Deleted view "By size"').getByRole('button', { name: 'Undo' }).click()
  await expect(toast(page, 'Restored view "By size"')).toBeVisible()

  await navigateToView(page, 'Trash')
  await expect(page.getByTestId('trash-item').filter({ hasText: 'By size' })).toHaveCount(0)
  await openPagesView(page)
  await savedViews.click()
  await expect(
    activePopover(page).getByRole('button', { name: 'Apply view By size', exact: true }),
  ).toBeVisible()
})

test('a page deleted from the list comes back on Undo, and a failed delete goes through on Retry @pages', async ({
  page,
}) => {
  const deleteRow = async (title: string) => {
    await grid(page)
      .locator(`[data-page-item]:has-text("${title}")`)
      .getByRole('button', { name: 'Delete page' })
      .click()
  }
  const confirm = activeAlertDialog(page)

  await deleteRow('Projects')
  await confirm.getByRole('button', { name: 'Move to Trash', exact: true }).click()
  await expect(grid(page).getByText('Projects', { exact: true })).toHaveCount(0)
  await toast(page, 'Page deleted').getByRole('button', { name: 'Undo', exact: true }).click()
  await expect(toast(page, 'Page restored')).toBeVisible()
  await navigateToView(page, 'Trash')
  await expect(page.getByText('Nothing in trash. Deleted items will appear here.')).toBeVisible()
  await openPagesView(page)
  await expect(grid(page).getByText('Projects', { exact: true })).toBeVisible()

  // The first delete fails; the confirm stays open, and Retry deletes once it is closed.
  await failNext(page, 'delete_block', 'database is locked')
  await deleteRow('Meetings')
  await confirm.getByRole('button', { name: 'Move to Trash', exact: true }).click()
  const failed = toast(page, 'Failed to delete page')
  await expect(failed).toBeVisible()
  await expect(confirm).toBeVisible()
  clearConsoleErrors(page)
  await confirm.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(confirm).toHaveCount(0)
  await expect(grid(page).getByText('Meetings', { exact: true })).toBeVisible()

  await failed.getByRole('button', { name: 'Retry', exact: true }).click()
  await expect(toast(page, 'Page deleted')).toBeVisible()
  await navigateToView(page, 'Trash')
  await expect(page.getByTestId('trash-item').filter({ hasText: 'Meetings' })).toHaveCount(1)
  await openPagesView(page)
  await expect(grid(page).getByText('Meetings', { exact: true })).toHaveCount(0)
})
