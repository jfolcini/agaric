// @real-backend
import { devices, type Locator, type Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import { folderToggle, pageRow, pickInPageMenu, selectPageByHold } from './domain'
import {
  activeAlertDialog,
  activeDialog,
  activePopover,
  clearConsoleErrors,
  createPageFromPagesView,
  expect,
  failNext,
  getConsoleErrors,
  ipc,
  navigateToView,
  pickFilterRow,
  settleBackend,
  switchToSpace,
  test,
  waitForBoot,
} from './helpers'

/**
 * Pages browser happy paths: creating a page from a folder's
 * `+`, a row's menu and what a page in a folder shows, multi-select batch Trash, saved views (pages of their own,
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

test('the + on a folder creates a page inside it through the New page dialog @pages', async ({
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
  await expect(folderToggle(page, 'Work')).toHaveAccessibleName(/^Work\s*2 pages$/)
  await expect(grid(page).locator('[data-page-title^="Work/"]')).toHaveText(['Alpha', 'Beta'])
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

test.describe('a saved view @pages', () => {
  const VIEW = 'Orphans by size'
  // Orphans outside the journal, most child blocks first (`compareMetaRows`).
  const viewRows = ['Projects', 'Meeting Notes Template', 'Meetings']
  const sort = (page: Page) => page.getByRole('combobox', { name: 'Sort order' })
  const orphanChip = (page: Page) =>
    page.getByRole('group', { name: 'Filter: No links in or out', exact: true })
  const savedViews = (page: Page) => page.getByTestId('saved-views-trigger')
  const pickInViews = async (page: Page, name: string) => {
    await savedViews(page).click()
    await activePopover(page).getByRole('button', { name, exact: true }).click()
  }
  const applied = `Saved views — ${VIEW} applied`

  test.beforeEach(async ({ page }) => {
    await selectSort(page, 'Most content')
    await pickFilterRow(page, 'No links in or out')
    await expect(flatPageTitles(page)).toHaveText(viewRows)
    await pickInViews(page, 'Save current view…')
    const dialog = activeDialog(page)
    await dialog.getByRole('textbox', { name: 'Name' }).fill(VIEW)
    await dialog.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(savedViews(page)).toHaveAccessibleName(applied)
  })

  test('restores its sort and filter chips, and stays out of the list', async ({ page }) => {
    const journalChip = page.getByRole('group', { name: 'Filter: Exclude journal pages' })
    await page.getByRole('button', { name: 'Clear all', exact: true }).click()
    await selectSort(page, 'Alphabetical')
    await expect(journalChip).toHaveCount(0)
    // The six seeded pages, and not the view's own page.
    await expect(flatPageTitles(page)).toHaveCount(6)
    await expect(grid(page).getByText(VIEW, { exact: true })).toHaveCount(0)
    await expect(savedViews(page)).toHaveAccessibleName('Saved views')

    await navigateToView(page, 'Journal')
    await openPagesView(page)
    await pickInViews(page, `Apply view ${VIEW}`)

    await expect(sort(page)).toHaveText('Most content')
    await expect(orphanChip(page)).toBeVisible()
    await expect(journalChip).toBeVisible()
    await expect(flatPageTitles(page)).toHaveText(viewRows)
    await expect(savedViews(page)).toHaveAccessibleName(applied)
  })

  test('takes a change, also after leaving, and Undo gives its old sort back', async ({ page }) => {
    await selectSort(page, 'Alphabetical')
    await navigateToView(page, 'Journal')
    await openPagesView(page)
    await expect(savedViews(page)).toHaveAccessibleName('Saved views')
    await pickInViews(page, `Save changes to ${VIEW}`)
    await expect(savedViews(page)).toHaveAccessibleName(applied)
    await expect(sort(page)).toHaveText('Alphabetical')
    await toast(page, `Saved changes to "${VIEW}"`)
      .getByRole('button', { name: 'Undo', exact: true })
      .click()
    await expect(savedViews(page)).toHaveAccessibleName('Saved views')
    await pickInViews(page, `Apply view ${VIEW}`)
    await expect(sort(page)).toHaveText('Most content')
  })

  test('goes to the Trash when it is deleted', async ({ page }) => {
    await pickInViews(page, `Delete view ${VIEW}`)
    await expect(savedViews(page)).toHaveAccessibleName('Saved views')
    await navigateToView(page, 'Trash')
    await expect(page.getByTestId('trash-item').filter({ hasText: VIEW })).toHaveCount(1)
  })
})

// A rename onto a free title is covered by `rename-invalidation.spec.ts`.
test('renaming a page in its header onto an existing title is refused and leaves the page its old title @pages', async ({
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
  await expect(title).toHaveText('Meetings')
  await expect(title).toHaveAttribute('aria-invalid', 'true')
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
  await expect(title).toHaveText('MEETINGS')
  await expect(title).toHaveAttribute('aria-invalid', 'true')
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
  await expect(toast(page, 'Undid 2 changes')).toBeVisible()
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
  await expect(toast(page, 'Undid delete')).toBeVisible()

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
  const deleteRow = (title: string) => pickInPageMenu(page, title, 'Delete')
  const confirm = activeAlertDialog(page)

  await deleteRow('Projects')
  await confirm.getByRole('button', { name: 'Move to Trash', exact: true }).click()
  await expect(grid(page).getByText('Projects', { exact: true })).toHaveCount(0)
  await toast(page, 'Moved “Projects” to Trash')
    .getByRole('button', { name: 'Undo', exact: true })
    .click()
  await expect(toast(page, 'Undid delete')).toBeVisible()
  await navigateToView(page, 'Trash')
  await expect(page.getByText('Nothing in trash. Deleted items will appear here.')).toBeVisible()
  await openPagesView(page)
  await expect(grid(page).getByText('Projects', { exact: true })).toBeVisible()

  // The first delete fails; the confirm stays open, and Retry deletes once it is closed.
  await failNext(page, 'delete_block', 'database is locked')
  await deleteRow('Meetings')
  await confirm.getByRole('button', { name: 'Move to Trash', exact: true }).click()
  const failed = toast(page, 'Could not move the page to Trash')
  await expect(failed).toBeVisible()
  await expect(confirm).toBeVisible()
  clearConsoleErrors(page)
  await confirm.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(confirm).toHaveCount(0)
  await expect(grid(page).getByText('Meetings', { exact: true })).toBeVisible()

  await failed.getByRole('button', { name: 'Retry', exact: true }).click()
  await expect(toast(page, 'Moved “Meetings” to Trash')).toBeVisible()
  await navigateToView(page, 'Trash')
  await expect(page.getByTestId('trash-item').filter({ hasText: 'Meetings' })).toHaveCount(1)
  await openPagesView(page)
  await expect(grid(page).getByText('Meetings', { exact: true })).toHaveCount(0)
})

const createPages = async (page: Page, titles: string[]): Promise<void> => {
  for (const content of titles) {
    await ipc(page, 'create_page_in_space', {
      parentId: null,
      content,
      spaceId: SEED_IDS.SPACE_PERSONAL,
    })
  }
  await settleBackend(page)
}

test('a row’s menu renames a page into another folder, and moves it to another space @pages', async ({
  page,
}) => {
  await createPages(page, ['Garden/Beds', 'House/Roof'])
  await expect(pageRow(page, 'Garden/Beds')).toBeVisible()

  await pickInPageMenu(page, 'Garden/Beds', 'Rename')
  const title = activeDialog(page).getByRole('textbox', { name: 'Page title' })
  await expect(title).toHaveValue('Garden/Beds')
  await title.fill('House/Beds')
  await title.press('Enter')
  await expect(toast(page, 'Page renamed')).toBeVisible()
  await expect(folderToggle(page, 'House')).toHaveAccessibleName(/^House\s*2 pages$/)
  await expect(folderToggle(page, 'Garden')).toHaveCount(0)

  await pickInPageMenu(page, 'House/Beds', 'Move to space…')
  await activeDialog(page).getByRole('button', { name: 'Work', exact: true }).click()
  await expect(toast(page, 'Page moved to Work')).toBeVisible()
  await expect(pageRow(page, 'House/Beds')).toHaveCount(0)
  await expect(folderToggle(page, 'House')).toHaveAccessibleName(/^House\s*1 page$/)

  await switchToSpace(page, 'Work')
  await openPagesView(page)
  await expect(pageRow(page, 'House/Beds')).toBeVisible()
})

test('a folded folder is still folded on the way back to Pages @pages', async ({ page }) => {
  await createPages(page, ['Garden/Beds', 'House/Roof'])
  await folderToggle(page, 'Garden').click()
  await expect(pageRow(page, 'Garden/Beds')).toHaveCount(0)

  await navigateToView(page, 'Journal')
  await openPagesView(page)
  await expect(pageRow(page, 'House/Roof')).toBeVisible()
  await expect(folderToggle(page, 'Garden')).toHaveAttribute('aria-expanded', 'false')
  await expect(pageRow(page, 'Garden/Beds')).toHaveCount(0)
})

const { defaultBrowserType: _defaultBrowserType, ...iPhone13 } = devices['iPhone 13']

test.describe('a page in a folder, on a phone @pages @mobile', () => {
  test.use(iPhone13)

  test('is as tall as any row, and is ticked, bookmarked and opened from it', async ({ page }) => {
    await createPages(page, ['Garden', 'Garden/Beds', 'House/Roof'])
    const nested = pageRow(page, 'Garden/Beds')
    const rows = [
      pageRow(page, 'Meetings'),
      pageRow(page, 'Garden'),
      nested,
      folderToggle(page, 'House').locator('xpath=ancestor::*[@role="row"]'),
      pageRow(page, 'House/Roof'),
    ]
    const heights = await Promise.all(rows.map(async (row) => (await row.boundingBox())?.height))
    expect(heights).toEqual([44, 44, 44, 44, 44])
    // The finger's wide arrow moves no title: a page starts where the pages under it do.
    const titleX = async (row: Locator) =>
      (await row.locator('.page-browser-item-title').boundingBox())?.x
    expect(await titleX(pageRow(page, 'Garden'))).toBe(await titleX(nested))

    await selectPageByHold(page, 'Garden/Beds')
    await expect(nested.getByRole('checkbox')).toBeChecked()
    await page.getByTestId('page-batch-bookmark-btn').tap()
    const starred = grid(page).locator('[data-page-item][data-starred="true"]')
    await expect(starred.locator('.page-browser-item-title')).toHaveText(['Garden/Beds', 'Beds'])

    await starred.last().locator('.page-browser-item').tap()
    await expect(page.locator('[aria-label="Page title"]')).toHaveText('Garden/Beds')
  })
})
