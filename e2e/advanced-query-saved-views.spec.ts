// @real-backend
/**
 * Advanced query saved views: a saved query is in the *Saved views* menu after
 * leaving the view and coming back, applying it restores its tree and results,
 * rename, delete and its Undo stick, and another space does not list it. A view is a page carrying
 * the `saved_view` property, left out of the Pages list and the `[[`
 * picker, and a deleted one waits in the Trash. A result that stops matching
 * leaves the view's list. *Copy as query block* pastes a
 * view into a page as a block that lists the same blocks, live.
 *
 * Seed ids pointer: `SEED_IDS` in `src/lib/tauri-mock/seed.ts`; the opt-in
 * second space "Work" is `seedWorkSpace` there.
 */
import type { Locator, Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import { openQueryForm, openSavedViews, saveQueryView } from './domain'
import {
  activeSuggestionList,
  chooseSelectOption,
  createPageFromPagesView,
  expect,
  focusBlock,
  ipc,
  navigateToView,
  openPage,
  pasteText,
  pickFilterRow,
  readClipboard,
  saveBlock,
  seedSearchBlocks,
  settleBackend,
  switchToSpace,
  test,
  waitForBoot,
} from './helpers'
import { PAGE_EDITOR, openInPageMode, openPageByTitle, seedPage } from './page-mode'

const VIEW = 'Work blocks'
const RENAMED = 'Work items'

// Every menu and dialog here is a means: drawn at once, half of each test's time is gone.
test.use({ contextOptions: { reducedMotion: 'reduce' } })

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

/** The tag `work` leaf keeps the seeded blocks tagged `work`, and the one that types `#work`. */
const WORK_ROWS = [
  /Weekly standup notes/,
  /Fix login bug/,
  /Ship v2\.0 release/,
  /Try tagging blocks/,
]

/** Saves the query of the blocks tagged `work` as the view `VIEW`. */
async function saveWorkView(page: Page): Promise<void> {
  await navigateToView(page, 'Advanced query')
  const root = page.getByRole('group', { name: 'Filter', exact: true })
  const pop = await pickFilterRow(page, 'Tag', root)
  await pop.getByRole('option', { name: 'work', exact: true }).click()
  await expect(tagLeaf(page)).toBeVisible()
  await expect(resultRows(page)).toHaveText(WORK_ROWS)

  await saveQueryView(page, VIEW)
  await expect(savedViews(page)).toHaveAccessibleName(`Saved views — ${VIEW} applied`)
}

test('a saved view is listed after leaving, is no page in the lists of pages, and loads @search @pages @editor', async ({
  page,
}) => {
  await saveWorkView(page)
  // Clear the builder so only the view can bring the leaf back.
  await page.getByRole('button', { name: 'Clear conditions', exact: true }).click()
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
})

test('a saved view takes a new name, and stays in its space @search @spaces', async ({ page }) => {
  await saveWorkView(page)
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
})

test('a deleted view comes back with Undo, and is in the Trash without it @search @pages', async ({
  page,
}) => {
  await saveWorkView(page)
  await pickViewAction(page, VIEW, 'Delete')
  const deleted = page.locator('[data-sonner-toast]').filter({ hasText: `Deleted view "${VIEW}"` })
  await deleted.getByRole('button', { name: 'Undo', exact: true }).click()
  await reopenAdvancedQuery(page)
  await expectSavedViews(page, [VIEW])

  await pickViewAction(page, VIEW, 'Delete')
  await reopenAdvancedQuery(page)
  await expectSavedViews(page, [])

  await navigateToView(page, 'Trash')
  await expect(page.getByTestId('trash-item').filter({ hasText: VIEW })).toHaveCount(1)
})

/** Types `word` in *Full-text search*, and waits until the query is about it: the words go in late. */
async function searchFor(page: Page, word: string): Promise<void> {
  await page.getByRole('searchbox', { name: 'Full-text search' }).fill(word)
  await expect(resultRows(page).filter({ hasText: word }).first()).toBeVisible()
  await expect(resultRows(page).filter({ hasNotText: word })).toHaveCount(0)
}

test('an opened view takes the changes made to its query, and a refused name stays in its dialog @search', async ({
  page,
}) => {
  await navigateToView(page, 'Advanced query')
  const text = page.getByRole('searchbox', { name: 'Full-text search' })
  await searchFor(page, 'standup')
  await saveQueryView(page, VIEW)
  await expect(savedViews(page)).toHaveAccessibleName(`Saved views — ${VIEW} applied`)

  await searchFor(page, 'groceries')
  await expect(savedViews(page)).toHaveAccessibleName('Saved views')
  await saveQueryView(page, VIEW)
  const dialog = page.getByTestId('save-view-dialog')
  await expect(dialog.getByRole('textbox')).toHaveAccessibleDescription(
    `A page or view named "${VIEW}" already exists in this space`,
  )
  await expect(dialog.getByRole('textbox')).toHaveValue(VIEW)
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()

  // The changed query is still the view's after leaving.
  await reopenAdvancedQuery(page)
  const menu = await openSavedViews(page)
  await menu.getByRole('button', { name: `Save changes to ${VIEW}`, exact: true }).click()
  await expect(savedViews(page)).toHaveAccessibleName(`Saved views — ${VIEW} applied`)

  await text.fill('release')
  await expect(savedViews(page)).toHaveAccessibleName('Saved views')
  await reopenAdvancedQuery(page)
  await expectSavedViews(page, [VIEW])
  await (
    await openSavedViews(page)
  )
    .getByRole('button', { name: `Apply view ${VIEW}`, exact: true })
    .click()
  await expect(page.getByTestId('advanced-query-summary')).toContainText('groceries')
})

test('Undo of the changes saved to a view gives it its old query back @search', async ({
  page,
}) => {
  await navigateToView(page, 'Advanced query')
  await searchFor(page, 'standup')
  await saveQueryView(page, VIEW)
  await searchFor(page, 'groceries')
  await expect(savedViews(page)).toHaveAccessibleName('Saved views')
  const menu = await openSavedViews(page)
  await menu.getByRole('button', { name: `Save changes to ${VIEW}`, exact: true }).click()
  await expect(savedViews(page)).toHaveAccessibleName(`Saved views — ${VIEW} applied`)

  await page
    .locator('[data-sonner-toast]')
    .filter({ hasText: `Saved changes to "${VIEW}"` })
    .getByRole('button', { name: 'Undo', exact: true })
    .click()
  await expect(savedViews(page)).toHaveAccessibleName('Saved views')
  await (
    await openSavedViews(page)
  )
    .getByRole('button', { name: `Apply view ${VIEW}`, exact: true })
    .click()
  await expect(page.getByTestId('advanced-query-summary')).toContainText('standup')
})

test('a result edited so that it no longer matches leaves a saved view, and stays out of it @search @pages', async ({
  page,
}) => {
  await seedSearchBlocks(page, [
    { content: 'marzipan stays open', todo: 'TODO' },
    { content: 'marzipan gets done', todo: 'TODO' },
    { content: 'marzipan was done', todo: 'DONE' },
  ])
  await navigateToView(page, 'Advanced query')
  await page.getByRole('searchbox', { name: 'Full-text search' }).fill('marzipan')
  const root = page.getByRole('group', { name: 'Filter', exact: true })
  const pop = await pickFilterRow(page, 'State', root)
  await pop.getByRole('checkbox', { name: 'TODO', exact: true }).click()
  await pop.getByRole('button', { name: 'Add', exact: true }).click()
  await expect(resultRows(page)).toHaveCount(2)
  await saveQueryView(page, VIEW)
  await page.getByRole('button', { name: 'Clear conditions', exact: true }).click()

  const applyView = async (): Promise<void> => {
    await navigateToView(page, 'Journal')
    await navigateToView(page, 'Advanced query')
    const menu = await openSavedViews(page)
    await menu.getByRole('button', { name: `Apply view ${VIEW}`, exact: true }).click()
  }
  await applyView()
  const row = resultRows(page).filter({ hasText: 'marzipan gets done' })
  await expect(resultRows(page)).toHaveCount(2)
  await row.getByTestId('task-marker').click()
  await expect(row).toHaveCount(0)
  await expect(resultRows(page)).toHaveText([/marzipan stays open/])

  await applyView()
  await expect(resultRows(page)).toHaveText([/marzipan stays open/])
})

test.describe('Copy as query block @search @editor @pages', () => {
  const COPY = 'Copy as query block'
  const PLAIN = 'Copied. Paste it into an empty line.'
  const COPIES = 'View copies'

  test.beforeEach(async ({ page }) => {
    await seedSearchBlocks(page, [
      { content: 'quokka tea', todo: 'TODO' },
      { content: 'quokka lunch', todo: 'DOING' },
      { content: 'quokka trip', todo: 'DONE' },
      { content: 'numbat lunch', todo: 'TODO' },
    ])
    await navigateToView(page, 'Advanced query')
  })

  const root = (page: Page) => page.getByRole('group', { name: 'Filter', exact: true })
  const search = (page: Page) =>
    page.getByRole('searchbox', { name: 'Full-text search' }).fill('quokka')

  async function addStates(page: Page, ...states: string[]): Promise<Locator> {
    const pop = await pickFilterRow(page, 'State', root(page))
    for (const name of states) await pop.getByRole('checkbox', { name, exact: true }).click()
    await pop.getByRole('button', { name: 'Add', exact: true }).click()
    return root(page).getByTestId('filter-group-leaf').last()
  }

  /** Save the query on screen as a view, copy it from its menu and return the line. */
  async function copyView(page: Page, toast: string): Promise<string> {
    await saveQueryView(page, VIEW)
    await expect(savedViews(page)).toHaveAccessibleName(`Saved views — ${VIEW} applied`)
    await pickViewAction(page, VIEW, COPY)
    await expect(page.locator('[data-sonner-toast]').filter({ hasText: toast })).toBeVisible()
    return readClipboard(page)
  }

  /** The quokka and numbat tasks `rows` lists, in order. */
  const tasksIn = async (rows: Locator): Promise<string[]> =>
    (await rows.allTextContents()).flatMap(
      (text) => /(?:quokka|numbat) [a-z]+?(?=Projects|$)/.exec(text) ?? [],
    )

  const pasted = (page: Page) => page.getByTestId('query-result-item')

  /** Finish `task` on its page; the pasted block then lists `left`, and so does the query. */
  async function finishAndCompare(page: Page, task: string, left: string[], queryRows: Locator) {
    await openPageByTitle(page, 'Projects')
    const block = page.getByTestId('sortable-block').filter({ hasText: task })
    await block.getByTestId('task-marker').click()
    await expect(block.getByTestId('task-checkbox-done')).toBeVisible()
    await settleBackend(page)
    await openPageByTitle(page, COPIES)
    await expect.poll(() => tasksIn(pasted(page))).toEqual(left)
    await navigateToView(page, 'Advanced query')
    await expect.poll(() => tasksIn(queryRows)).toEqual(left)
  }

  test('a view with search words is pasted in block mode as readable text, best match first', async ({
    page,
  }) => {
    await search(page)
    await addStates(page, 'TODO', 'DOING')
    // The older task, so not newest first.
    const both = ['quokka tea', 'quokka lunch']
    await expect.poll(() => tasksIn(resultRows(page))).toEqual(both)
    const line = await copyView(page, PLAIN)
    expect(line).toBe('{{query quokka state:TODO state:DOING}}')

    await navigateToView(page, 'Pages')
    await createPageFromPagesView(page, COPIES)
    await pasteText(page.locator('[data-testid="block-editor"] [contenteditable="true"]'), line)
    // The line is whole, so the `{{` picker has nothing to offer.
    await expect(activeSuggestionList(page)).toHaveCount(0)
    await saveBlock(page)
    await expect.poll(() => tasksIn(pasted(page))).toEqual(both)

    await finishAndCompare(page, 'quokka tea', ['quokka lunch'], resultRows(page))
  })

  test('search words that hold Markdown find the same block after a paste, in block and page mode', async ({
    page,
  }) => {
    await seedSearchBlocks(page, [
      { content: 'numbat code in \\_\\_init\\_\\_ here', todo: 'TODO' },
    ])
    await page.getByRole('searchbox', { name: 'Full-text search' }).fill('__init__')
    // A pasted query block holds the words too, and is no task.
    await addStates(page, 'TODO')
    await expect(resultRows(page)).toHaveText([/numbat code/])
    const line = await copyView(page, PLAIN)

    await navigateToView(page, 'Pages')
    await createPageFromPagesView(page, COPIES)
    await pasteText(page.locator('[data-testid="block-editor"] [contenteditable="true"]'), line)
    await saveBlock(page)
    await expect(pasted(page)).toHaveText([/numbat code/])

    await seedPage(page, 'Page copies', [
      [0, ''],
      [0, 'after'],
    ])
    await openInPageMode(page, 'Page copies', 2)
    await page.locator(`${PAGE_EDITOR} [data-page-block]`).first().click()
    await pasteText(page.locator(PAGE_EDITOR), line)
    await page.locator(`${PAGE_EDITOR} [data-page-block]`).last().click()
    await expect(pasted(page)).toHaveText([/numbat code/])
  })

  test('a view with a NOT is pasted in page mode as text, newest first', async ({ page }) => {
    const leaf = await addStates(page, 'DONE', 'No state (unset)')
    await leaf.getByRole('button', { name: 'NOT', exact: true }).click()
    const open = ['numbat lunch', 'quokka lunch', 'quokka tea']
    await expect.poll(() => tasksIn(resultRows(page))).toEqual(open)
    const line = await copyView(page, PLAIN)
    expect(line).toBe('{{query NOT (state:DONE state:none)}}')

    await seedPage(page, COPIES, [
      [0, ''],
      [0, 'after'],
    ])
    await openInPageMode(page, COPIES, 2)
    await page.locator(`${PAGE_EDITOR} [data-page-block]`).first().click()
    await pasteText(page.locator(PAGE_EDITOR), line)
    await expect(activeSuggestionList(page)).toHaveCount(0)
    await page.locator(`${PAGE_EDITOR} [data-page-block]`).last().click()
    await expect.poll(() => tasksIn(pasted(page))).toEqual(open)

    await openPageByTitle(page, 'Projects')
    await openPageByTitle(page, COPIES)
    await expect.poll(() => tasksIn(pasted(page))).toEqual(open)
  })

  // `@real-only`: the mock computes no groups.
  test(
    'a view with groups is pasted without them, and the toast says so',
    { tag: '@real-only' },
    async ({ page }) => {
      await search(page)
      await addStates(page, 'TODO', 'DOING')
      await chooseSelectOption(page, 'Group by', 'State')
      const grouped = page.getByTestId('advanced-query-groups').getByRole('listitem')
      // DOING before TODO; the plain list has the best match first.
      await expect.poll(() => tasksIn(grouped)).toEqual(['quokka lunch', 'quokka tea'])
      const line = await copyView(page, 'Copied without its groups')

      await navigateToView(page, 'Pages')
      await createPageFromPagesView(page, COPIES)
      await pasteText(page.locator('[data-testid="block-editor"] [contenteditable="true"]'), line)
      await saveBlock(page)
      await expect.poll(() => tasksIn(pasted(page))).toEqual(['quokka tea', 'quokka lunch'])

      await finishAndCompare(page, 'quokka lunch', ['quokka tea'], grouped)
    },
  )
})

/** 56 rated blocks: the best are the first made, so newest-first puts them past the first page of 50. */
async function seedRated(page: Page): Promise<void> {
  await ipc(page, 'create_property_def', {
    spaceId: SEED_IDS.SPACE_PERSONAL,
    key: 'rating',
    valueType: 'number',
    options: null,
    multiple: false,
  })
  await seedSearchBlocks(
    page,
    Array.from({ length: 56 }, (_, i) => ({
      content: `tapir book${i}`,
      todo: 'TODO',
      props: { rating: i < 4 ? 9 - i : 1 },
    })),
  )
}

const resultRowsIn = (where: Locator) => where.locator('[data-query-result]')

/** The three best of `seedRated`'s, without the column of their state. */
async function expectBest(table: Locator): Promise<void> {
  await expect(resultRowsIn(table)).toHaveText([/book0.*9/, /book1.*8/, /book2.*7/])
  await expect(table.getByRole('columnheader').filter({ hasText: /./ })).toHaveText([
    'Content',
    'Rating',
    'Page',
  ])
}

/** `saveBestRated`'s view as a query block. */
const BEST_RATED = '{{query tapir table:true filters:rating:gte:7 columns:rating sort:rating:desc}}'

/** Saves the three best of `seedRated`'s, in a table of its own, as the view `VIEW`. */
async function saveBestRated(page: Page): Promise<Locator> {
  await seedRated(page)
  await navigateToView(page, 'Advanced query')
  await page.getByRole('searchbox', { name: 'Full-text search' }).fill('tapir')
  await expect(page.getByTestId('advanced-query-total')).toHaveText('56 matching blocks')
  await page.getByRole('radio', { name: 'Table', exact: true }).click()
  const table = page.getByTestId('advanced-query-table')
  const headers = table.getByRole('columnheader')
  await expect(headers.filter({ hasText: /./ })).toHaveText(['Content', 'State', 'Rating', 'Page'])

  await table.getByRole('button', { name: 'Sort by Rating' }).click()
  await table.getByRole('button', { name: 'Sort by Rating' }).click()
  await expect(resultRowsIn(table).first()).toContainText('tapir book0')
  await table.getByRole('button', { name: 'Options for State' }).click()
  await page.getByRole('button', { name: 'Hide', exact: true }).click()
  await table.getByRole('button', { name: 'Options for Rating' }).click()
  await page.getByRole('button', { name: 'Filter…' }).click()
  await chooseSelectOption(page, 'What to ask', '≥')
  await page.getByRole('textbox', { name: 'Value', exact: true }).fill('7')
  await page.getByRole('button', { name: 'Add', exact: true }).click()
  await expectBest(table)

  await saveQueryView(page, VIEW)
  await expect(savedViews(page)).toHaveAccessibleName(`Saved views — ${VIEW} applied`)
  return table
}

test('a view shown as a table keeps its order, columns and filters @search', async ({ page }) => {
  const table = await saveBestRated(page)
  // Changed and left, so it is the view that brings it back.
  await page.getByRole('button', { name: 'Remove filter Rating ≥ 7' }).click()
  await page.getByRole('radio', { name: 'List', exact: true }).click()
  await expect(page.getByTestId('advanced-query-total')).toHaveText('56 matching blocks')
  await navigateToView(page, 'Pages')
  await navigateToView(page, 'Advanced query')
  await (
    await openSavedViews(page)
  )
    .getByRole('button', { name: `Apply view ${VIEW}`, exact: true })
    .click()
  await expectBest(table)
  await expect(page.getByRole('group', { name: 'Filter: Rating ≥ 7' })).toBeVisible()
})

test('a view shown as a table is copied with its order, columns and filters @search @editor', async ({
  page,
}) => {
  await saveBestRated(page)
  await pickViewAction(page, VIEW, 'Copy as query block')
  await expect.poll(() => readClipboard(page)).toBe(BEST_RATED)
})

test('the pasted copy of a view shown as a table keeps its order, columns and filters @search @editor @pages', async ({
  page,
}) => {
  await seedRated(page)
  await navigateToView(page, 'Pages')
  await createPageFromPagesView(page, 'Best books')
  await pasteText(page.locator('[data-testid="block-editor"] [contenteditable="true"]'), BEST_RATED)
  await saveBlock(page)
  await expectBest(page.getByTestId('query-result'))
  await openPageByTitle(page, 'Projects')
  await openPageByTitle(page, 'Best books')
  await expectBest(page.getByTestId('query-result'))
})

test('a press on the next cell opens it, though the last one is being saved @search', async ({
  page,
}) => {
  await seedRated(page)
  await navigateToView(page, 'Advanced query')
  await page.getByRole('searchbox', { name: 'Full-text search' }).fill('tapir')
  await expect(page.getByTestId('advanced-query-total')).toHaveText('56 matching blocks')
  await page.getByRole('radio', { name: 'Table', exact: true }).click()
  const rows = page.getByTestId('advanced-query-table').locator('[data-query-result]')
  const cell = (n: number) => rows.nth(n).getByRole('button', { name: /^Edit Rating/ })
  const editor = (n: number) => rows.nth(n).getByRole('textbox')
  // Clear of the notice each save slides in at the lower right, which takes a release it is under.
  await page.getByTestId('advanced-query-table').evaluate((el) => el.scrollIntoView())
  await cell(0).click()
  for (const n of [0, 1, 2, 3, 4]) {
    await editor(n).fill('3')
    // As long as a finger holds it: the write is under way when it is let go.
    await cell(n + 1).click({ delay: 80 })
    await expect(editor(n + 1)).toBeVisible()
  }
  await page.keyboard.press('Escape')
  await expect(rows.getByRole('button', { name: 'Edit Rating: 3' })).toHaveCount(5)
})
