// @real-backend
/**
 * A tag with fields shows what it is on as a table: its pages, and its blocks
 * that hold a value in one of the fields, each value edited in place; its other
 * blocks stay in the list below. *New* is the table's last row.
 *
 * On the real backend: which list a block stands in is the engine's answer
 * after each write, and a new page is two writes.
 */

import type { Locator, Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  activePopover,
  answerHeld,
  carryOver,
  centerOf,
  chooseSelectOption,
  clearInvokeCalls,
  expect,
  expectNoHorizontalOverflow,
  getInvokeCalls,
  holdAnswer,
  installIpcRecorder,
  ipc,
  navigateToView,
  orderedIds,
  pageTitle,
  settleBackend,
  test,
  typeDate,
  waitForBoot,
  withTouch,
} from './helpers'

const SPACE = SEED_IDS.SPACE_PERSONAL
const EMPTY = {
  value_text: null,
  value_num: null,
  value_date: null,
  value_ref: null,
  value_bool: null,
}

interface Row {
  key: string
  value_text: string | null
  value_num: number | null
}

const createPage = (page: Page, title: string): Promise<string> =>
  ipc<string>(page, 'create_page_in_space', { parentId: null, content: title, spaceId: SPACE })

async function createBlock(
  page: Page,
  content: string,
  parentId: string | null,
  blockType = 'content',
): Promise<string> {
  const row = await ipc<{ id: string }>(page, 'create_block', {
    blockType,
    content,
    parentId,
    index: null,
    scope: { kind: 'active', space_id: SPACE },
    blockId: null,
  })
  return row.id
}

const setProperty = (page: Page, blockId: string, key: string, value: object): Promise<unknown> =>
  ipc(page, 'set_property', { blockId, key, value: { ...EMPTY, ...value } })

const tag = (page: Page, blockId: string, tagId: string): Promise<unknown> =>
  ipc(page, 'add_tag', { blockId, tagId })

/** The tag `name`, with a field for each of `fields`. */
async function createTag(
  page: Page,
  name: string,
  fields: ReadonlyArray<{ key: string; type: string; multiple?: boolean }>,
): Promise<string> {
  const id = await createBlock(page, name, null, 'tag')
  for (const { key, type, multiple = false } of fields) {
    await ipc(page, 'create_property_def', {
      spaceId: SPACE,
      key,
      valueType: type,
      options: null,
      multiple,
    })
  }
  if (fields.length > 0) {
    await setProperty(page, id, 'tag_properties', { value_list: fields.map(({ key }) => key) })
  }
  return id
}

async function openTag(page: Page, name: string): Promise<Locator> {
  await navigateToView(page, 'Tags')
  await page.getByTestId(`tag-item-${name}`).click()
  await expect(pageTitle(page)).toHaveText(name)
  const table = page.getByTestId('tagged-table')
  await expect(table).toBeVisible()
  return table
}

/** The titles in the table, top to bottom. */
const titles = (table: Locator): Locator => table.locator('tbody td:first-child button')

const newField = (page: Page, name = 'book'): Locator =>
  page.getByRole('textbox', { name: `New page with #${name}` })

const alsoTagged = (page: Page): Locator => page.getByRole('region', { name: /^Also tagged/ })

const undoToast = (page: Page, text: string): Locator =>
  page.locator('[data-sonner-toast]', { hasText: text }).getByRole('button', { name: 'Undo' })

/** Close the message of a write, so that the next one with `text` is the next write's. */
async function closeToast(page: Page, text: string): Promise<void> {
  const shown = page.locator('[data-sonner-toast]', { hasText: text })
  await shown.getByRole('button', { name: 'Close toast' }).click()
  await expect(shown).toHaveCount(0)
}

async function held(page: Page, blockId: string, key: string): Promise<Row | undefined> {
  return (await ipc<Row[]>(page, 'get_properties', { blockId })).find((row) => row.key === key)
}

const AUTHOR = { key: 'author', type: 'text' }
const RATING = { key: 'rating', type: 'number' }

test('a task in the table ticks there, and Undo takes it back @pages @editor', async ({ page }) => {
  await waitForBoot(page)
  const book = await createTag(page, 'book', [AUTHOR])
  const notes = await createPage(page, 'Reading notes')
  const task = await createBlock(page, 'Return Dune', notes)
  await tag(page, task, book)
  await setProperty(page, task, 'author', { value_text: 'Herbert' })
  await ipc(page, 'set_todo_state', { blockId: task, state: 'TODO' })
  const stateOf = async () =>
    (await ipc<{ todo_state: string | null }>(page, 'get_block', { blockId: task })).todo_state

  const table = await openTag(page, 'book')
  await table.getByTestId('task-marker').click()
  await expect(table.getByTestId('task-checkbox-done')).toHaveCount(1)
  await expect.poll(stateOf).toBe('DONE')
  await undoToast(page, 'Done: “Return Dune”').click()
  await expect(table.getByTestId('task-checkbox-todo')).toHaveCount(1)
  expect(await stateOf()).toBe('TODO')
})

test('a value written or removed moves a block between the table and the list below it @pages @editor', async ({
  page,
}) => {
  await waitForBoot(page)
  const book = await createTag(page, 'book', [AUTHOR, RATING])
  const dune = await createPage(page, 'Dune')
  await tag(page, dune, book)
  await setProperty(page, dune, 'rating', { value_num: 5 })
  const notes = await createPage(page, 'Reading notes')
  const lent = await createBlock(page, 'Lent from the library', notes)
  await tag(page, lent, book)
  await setProperty(page, lent, 'rating', { value_num: 3 })
  const bring = await createBlock(page, 'Bring one back', notes)
  await tag(page, bring, book)

  const table = await openTag(page, 'book')
  await expect(table.getByRole('columnheader')).toHaveText([
    'Title',
    'Author',
    'Rating',
    'Page',
    '',
  ])
  // Newest first, the pages and the block that holds a rating.
  await expect(titles(table)).toHaveText(['Lent from the library', 'Dune'])
  const row = await table.getByRole('row').filter({ hasText: 'Dune' }).boundingBox()
  expect(Math.abs((row?.height ?? 0) - 40)).toBeLessThanOrEqual(1)
  await expect(alsoTagged(page)).toHaveAccessibleName('Also tagged 1')
  await expect(alsoTagged(page).locator('[data-backlink-item]')).toHaveText(['Bring one back'])

  await setProperty(page, bring, 'author', { value_text: 'Anonymous' })
  await expect(titles(table)).toHaveText(['Bring one back', 'Lent from the library', 'Dune'])
  await expect(alsoTagged(page)).toHaveCount(0)

  await table.getByRole('button', { name: 'Edit Rating: 3' }).press('Enter')
  await table.getByRole('textbox', { name: 'Rating value' }).fill('')
  await page.keyboard.press('Enter')
  await expect(titles(table)).toHaveText(['Bring one back', 'Dune'])
  await expect(alsoTagged(page).locator('[data-backlink-item]')).toHaveText([
    'Lent from the library',
  ])
  expect(await held(page, lent, 'rating')).toBeUndefined()
})

test('a page is edited in its cell, stays so after going away, and Undo takes it back @pages @editor', async ({
  page,
}) => {
  await waitForBoot(page)
  const book = await createTag(page, 'book', [AUTHOR, RATING])
  const dune = await createPage(page, 'Dune')
  await tag(page, dune, book)

  let table = await openTag(page, 'book')
  await table.getByRole('button', { name: 'Set Author' }).press('Enter')
  await page.keyboard.type('Frank Herbert')
  await page.keyboard.press('Enter')
  await expect(table.getByRole('button', { name: 'Edit Author: Frank Herbert' })).toBeFocused()
  await closeToast(page, 'Author')

  table = await openTag(page, 'book')
  await table.getByRole('button', { name: 'Edit Author: Frank Herbert' }).press('Enter')
  await table.getByRole('textbox', { name: 'Author value' }).fill('Brian Herbert')
  await page.keyboard.press('Enter')
  await expect(table.getByRole('button', { name: 'Edit Author: Brian Herbert' })).toBeVisible()
  await expect
    .poll(async () => (await held(page, dune, 'author'))?.value_text)
    .toBe('Brian Herbert')

  await undoToast(page, 'Author').click()
  await expect(table.getByRole('button', { name: 'Edit Author: Frank Herbert' })).toBeVisible()
  expect((await held(page, dune, 'author'))?.value_text).toBe('Frank Herbert')

  await table.getByRole('button', { name: 'Dune' }).click()
  await expect(pageTitle(page)).toHaveText('Dune')
})

test('a block that loses its last item stays until its editor is closed @pages @editor', async ({
  page,
}) => {
  await waitForBoot(page)
  const book = await createTag(page, 'book', [{ key: 'themes', type: 'text', multiple: true }])
  const notes = await createPage(page, 'Reading notes')
  const lent = await createBlock(page, 'Lent from the library', notes)
  await tag(page, lent, book)
  await setProperty(page, lent, 'themes', { value_list: ['Sand'] })

  const table = await openTag(page, 'book')
  await table.getByRole('button', { name: 'Edit Themes: Sand' }).click()
  await activePopover(page).getByRole('button', { name: /Sand/ }).click()
  // The list below has the block, so the table has read its rows again too.
  await expect(alsoTagged(page).locator('[data-backlink-item]')).toHaveCount(1)
  await expect(activePopover(page)).toBeVisible()
  await expect(titles(table)).toHaveText(['Lent from the library'])

  await page.keyboard.press('Escape')
  await expect(titles(table)).toHaveCount(0)
})

test('New makes a page with the tag, or tags the page that has the title @pages', async ({
  page,
}) => {
  await waitForBoot(page)
  const old = await createPage(page, 'Solaris')
  const book = await createTag(page, 'book', [AUTHOR, RATING])
  const dune = await createPage(page, 'Dune')
  await tag(page, dune, book)

  const table = await openTag(page, 'book')
  await newField(page).click()
  await page.keyboard.type('Piranesi')
  await page.keyboard.press('Enter')
  // Right above New, with the field empty for the next one.
  await expect(titles(table)).toHaveText(['Dune', 'Piranesi'])
  await expect(newField(page)).toBeFocused()
  await expect(newField(page)).toHaveValue('')

  await page.keyboard.type('solaris')
  await page.keyboard.press('Enter')
  await expect(titles(table)).toHaveText(['Dune', 'Piranesi', 'Solaris'])
  await expect(page.getByText('Solaris was there already and now has #book')).toBeVisible()
  await undoToast(page, 'was there already').click()
  await expect(titles(table)).toHaveText(['Dune', 'Piranesi'])
  expect(await ipc<string[]>(page, 'list_tags_for_block', { blockId: old })).toEqual([])

  await newField(page).fill('Solaris')
  await newField(page).press('Enter')
  await expect(titles(table)).toHaveText(['Dune', 'Piranesi', 'Solaris'])
  await newField(page).fill('An unfinished ti')
  await table
    .getByRole('row')
    .filter({ hasText: 'Piranesi' })
    .getByRole('button', { name: 'Set Rating' })
    .click()
  await page.keyboard.type('4')
  await page.keyboard.press('Enter')
  await expect(table.getByRole('button', { name: 'Edit Rating: 4' })).toBeVisible()
  await expect(newField(page)).toHaveValue('An unfinished ti')
  await newField(page).press('Escape')
  await expect(newField(page)).toHaveValue('')

  // Opened again, they stand where their age puts them.
  await openTag(page, 'book')
  await expect(titles(table)).toHaveText(['Piranesi', 'Dune', 'Solaris'])
  const pages = await ipc<{ content: string }[]>(page, 'list_all_pages_in_space', {
    scope: { kind: 'active', space_id: SPACE },
    tagIds: null,
  })
  const named = (title: string) => pages.filter((p) => p.content === title).length
  expect([named('Piranesi'), named('Solaris'), named('solaris')]).toEqual([1, 1, 0])

  // The row's menu takes the tag off again.
  await titles(table).filter({ hasText: 'Solaris' }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Remove #book' }).click()
  await expect(titles(table)).toHaveText(['Piranesi', 'Dune'])
  expect(await ipc<string[]>(page, 'list_tags_for_block', { blockId: old })).toEqual([])
  await undoToast(page, '#book is no longer on').click()
  await expect(titles(table)).toHaveText(['Piranesi', 'Dune', 'Solaris'])
})

test('the first field brings in the table above and leaves the fields in view @pages', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1100, height: 700 })
  await waitForBoot(page)
  await ipc(page, 'create_property_def', {
    spaceId: SPACE,
    key: 'author',
    valueType: 'text',
    options: null,
    multiple: false,
  })
  const book = await createTag(page, 'book', [])
  for (let i = 1; i <= 14; i++) await tag(page, await createPage(page, `Book ${i}`), book)
  await navigateToView(page, 'Tags')
  await page.getByTestId('tag-item-book').click()
  await expect(pageTitle(page)).toHaveText('book')
  const fields = page.getByRole('region', { name: 'Fields and bulk edit', exact: true })
  await fields.getByRole('button', { name: 'Expand Fields and bulk edit' }).click()
  await fields.getByRole('button', { name: 'Add property' }).click()
  await activePopover(page)
    .getByRole('button', { name: /^Author/ })
    .waitFor()

  // The table comes once the focus is back on the button, as it does where reading takes a while.
  await holdAnswer(page, 'get_properties')
  await activePopover(page)
    .getByRole('button', { name: /^Author/ })
    .click()
  await expect(fields.getByRole('button', { name: 'Add property' })).toBeFocused()
  await answerHeld(page)
  await expect(page.getByTestId('tagged-table')).toBeVisible()
  await expect(fields.getByText('Author', { exact: true }).first()).toBeInViewport({ ratio: 1 })
  await expect(fields.getByRole('button', { name: 'Add property' })).toBeInViewport({ ratio: 1 })
})

test('a nested tag also has its parents’ columns, and + adds one of its own @pages', async ({
  page,
}) => {
  await waitForBoot(page)
  await createTag(page, 'book', [AUTHOR, RATING])
  const novel = await createTag(page, 'book/novel', [{ key: 'series', type: 'text' }])
  const dune = await createPage(page, 'Dune')
  await tag(page, dune, novel)
  await setProperty(page, dune, 'rating', { value_num: 5 })

  const table = await openTag(page, 'book/novel')
  const headings = table.getByRole('columnheader')
  await expect(headings).toHaveText(['Title', 'Series', 'Author', 'Rating', ''])
  await expect(table.getByRole('button', { name: 'Edit Rating: 5' })).toBeVisible()

  await table.getByRole('button', { name: 'Add property' }).click()
  await activePopover(page)
    .getByRole('textbox', { name: 'Find or create a property' })
    .fill('effort')
  await page.keyboard.press('Enter')
  await expect(headings).toHaveText(['Title', 'Series', 'Effort', 'Author', 'Rating', ''])
  await expect(titles(table)).toHaveText(['Dune'])

  // Written elsewhere, by a sync or an MCP client.
  await setProperty(page, novel, 'tag_properties', { value_list: ['effort'] })
  await expect(headings).toHaveText(['Title', 'Effort', 'Author', 'Rating', ''])
})

test('Include nested tags adds what carries book/novel, and stays on after going away @pages', async ({
  page,
}) => {
  await waitForBoot(page)
  const book = await createTag(page, 'book', [AUTHOR])
  const novel = await createTag(page, 'book/novel', [])
  const atlas = await createPage(page, 'Atlas')
  await tag(page, atlas, book)
  const dune = await createPage(page, 'Dune')
  await tag(page, dune, novel)
  const lent = await createBlock(page, 'Lent to a friend', dune)
  await tag(page, lent, novel)

  let table = await openTag(page, 'book')
  const toggle = page.getByRole('switch', { name: 'Include nested tags' })
  await expect(toggle).not.toBeChecked()
  await expect(titles(table)).toHaveText(['Atlas'])
  await expect(alsoTagged(page)).toHaveCount(0)

  await toggle.press('Space')
  await expect(toggle).toBeChecked()
  await expect(toggle).toBeFocused()
  await expect(titles(table)).toHaveText(['Dune', 'Atlas'])
  await expect(alsoTagged(page)).toContainText('Lent to a friend')

  table = await openTag(page, 'book')
  await expect(toggle).toBeChecked()
  await expect(titles(table)).toHaveText(['Dune', 'Atlas'])
  await toggle.click()
  await expect(titles(table)).toHaveText(['Atlas'])
  await expect(alsoTagged(page)).toHaveCount(0)

  // Nothing is nested under the nested tag.
  await openTag(page, 'book/novel')
  await expect(toggle).toHaveCount(0)
})

test('a renamed property keeps its place, sort and filter in the table, and Undo takes them back @pages', async ({
  page,
}) => {
  await waitForBoot(page)
  const book = await createTag(page, 'book', [
    { key: 'shelf', type: 'text' },
    { key: 'pages', type: 'number' },
  ])
  for (const [name, shelf] of [
    ['Atlas', 'oak'],
    ['Dune', 'pine'],
    ['Emma', 'oak, top'],
  ] as const) {
    const id = await createPage(page, name)
    await setProperty(page, id, 'shelf', { value_text: shelf })
    await tag(page, id, book)
  }
  const shelf = { type: 'Property', key: 'shelf' }
  await setProperty(page, book, 'tag_table', {
    value_text: JSON.stringify({
      sort: [{ source: shelf, desc: true }],
      order: ['pages', 'shelf'],
      hidden: [],
      filters: [{ column: 'shelf', op: 'contains', values: ['oak'] }],
      nested: false,
    }),
  })
  const headings = page.getByTestId('tagged-table').getByRole('columnheader')

  const { op_refs: ops } = await ipc<{ op_refs: unknown[] }>(page, 'rename_property_key', {
    spaceId: SPACE,
    oldKey: 'shelf',
    newKey: 'place',
  })
  let table = await openTag(page, 'book')
  await expect(headings).toHaveText(['Title', 'Pages', 'Place', ''])
  await expect(headings.nth(2)).toHaveAttribute('aria-sort', 'descending')
  await expect(titles(table)).toHaveText(['Emma', 'Atlas'])

  await ipc(page, 'undo_ops', { ops })
  table = await openTag(page, 'book')
  await expect(headings).toHaveText(['Title', 'Pages', 'Shelf', ''])
  await expect(titles(table)).toHaveText(['Emma', 'Atlas'])
})

test('a long title uses the room its column has @pages', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await waitForBoot(page)
  const book = await createTag(page, 'book', [RATING])
  const long = 'The Strange Case of Dr Jekyll and Mr Hyde, and Other Stories'
  await tag(page, await createPage(page, long), book)

  const title = titles(await openTag(page, 'book'))
  await expect(title).toHaveText(long)
  expect(
    await title.locator('> span').evaluate((el) => el.scrollWidth - el.clientWidth),
  ).toBeLessThanOrEqual(0)

  // One word that is longer than that is broken, not cut.
  await tag(page, await createPage(page, `Report_${'section_'.repeat(8)}final`), book)
  const word = titles(await openTag(page, 'book')).filter({ hasText: 'Report_' })
  expect(
    await word.locator('> span').evaluate((el) => el.scrollWidth - el.clientWidth),
  ).toBeLessThanOrEqual(0)
})

test('on a wide window the table leaves the reading column, no wider than its content or the pane @pages', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1920, height: 900 })
  await waitForBoot(page)
  const keys = ['author', 'series', 'publisher', 'language', 'translator']
  const book = await createTag(
    page,
    'book',
    keys.map((key) => ({ key, type: 'text' })),
  )
  const dune = await createPage(page, 'Dune')
  await tag(page, dune, book)
  for (const key of keys) await setProperty(page, dune, key, { value_text: `The ${key} of Dune` })
  const table = await openTag(page, 'book')
  const inner = table.locator('[data-slot="scroll-area-viewport"]')
  const hidden = () => inner.evaluate((el) => el.scrollWidth - el.clientWidth)
  const box = async (el: Locator) => {
    const found = await el.boundingBox()
    if (found === null) throw new Error('it has no box')
    return { ...found, right: found.x + found.width }
  }
  const pane = page.locator('[data-slot="main-content"]')
  const title = titles(table)

  // Room enough: every column shows, under the page's title.
  await expect.poll(hidden).toBeLessThanOrEqual(0)
  const heading = await box(pageTitle(page))
  // The heading's own box hangs its inset, 4 px.
  expect(Math.abs((await box(title)).x - heading.x)).toBeLessThanOrEqual(4)
  expect((await box(inner)).right).toBeLessThan((await box(pane)).right - 100)

  // Less: it reaches to the left as well, and stays inside the pane.
  await page.setViewportSize({ width: 1280, height: 900 })
  const fromHeading = async () => (await box(title)).x - (await box(pageTitle(page))).x
  await expect.poll(fromHeading).toBeLessThan(-40)
  expect(await hidden()).toBeLessThanOrEqual(0)
  const [narrow, narrowPane] = [await box(inner), await box(pane)]
  expect(narrow.x).toBeGreaterThanOrEqual(narrowPane.x)
  expect(narrow.right).toBeLessThanOrEqual(narrowPane.right)
  await expectNoHorizontalOverflow(page)

  // A table that needs no more than the reading column keeps to it.
  await page.setViewportSize({ width: 1920, height: 900 })
  for (const key of keys.slice(1)) await ipc(page, 'delete_property', { blockId: dune, key })
  await setProperty(page, book, 'tag_properties', { value_list: ['author'] })
  await expect(headings(table)).toHaveCount(3)
  await expect
    .poll(async () => Math.round((await box(inner)).right))
    .toBeLessThanOrEqual(Math.round((await box(page.locator('.page-editor'))).right + 12))
})

test('a click anywhere in a cell opens it @pages', async ({ page }) => {
  await waitForBoot(page)
  const book = await createTag(page, 'book', [RATING])
  await tag(page, await createPage(page, 'Dune'), book)
  const table = await openTag(page, 'book')
  const cell = table.getByRole('row').filter({ hasText: 'Dune' }).locator('td').nth(1)
  await cell.click({ position: { x: 3, y: 3 } })
  await expect(cell.getByRole('textbox')).toBeFocused()
})

test('a checkbox stands in its cell, one click ticks it, and new rows still appear @pages', async ({
  page,
}) => {
  await waitForBoot(page)
  const book = await createTag(page, 'book', [{ key: 'owned', type: 'boolean' }])
  const dune = await createPage(page, 'Dune')
  await tag(page, dune, book)
  const owned = async () =>
    (
      await ipc<Array<Row & { value_bool: number | null }>>(page, 'get_properties', {
        blockId: dune,
      })
    ).find((row) => row.key === 'owned')?.value_bool
  const table = await openTag(page, 'book')
  const row = table.getByRole('row').filter({ hasText: 'Dune' })
  const checkbox = row.getByRole('checkbox', { name: 'Owned' })

  await expect(checkbox).toHaveAttribute('aria-checked', 'mixed')
  await row
    .locator('td')
    .nth(1)
    .click({ position: { x: 3, y: 3 } })
  // The box shows a press before it is written.
  await expect(checkbox).toBeChecked()
  await expect.poll(owned).toBe(1)
  await closeToast(page, 'Owned updated')
  await newField(page).fill('Emma')
  await newField(page).press('Enter')
  await expect(titles(table)).toHaveText(['Dune', 'Emma'])

  await checkbox.press(' ')
  await expect(checkbox).not.toBeChecked()
  await expect(checkbox).toHaveAttribute('aria-checked', 'false')
  await expect.poll(owned).toBe(0)
  await undoToast(page, 'Owned updated').click()
  await expect(checkbox).toBeChecked()
  expect(await owned()).toBe(1)
})

test('120 pages load in batches, and a heading sorts all of them, kept on the tag @pages', async ({
  page,
}) => {
  await waitForBoot(page)
  await installIpcRecorder(page)
  const book = await createTag(page, 'book', [RATING])
  const ids = orderedIds(120)
  await ipc(page, 'create_blocks_batch', {
    specs: ids.map((blockId, i) => ({
      blockId,
      blockType: 'page',
      content: `Book ${i + 1}`,
      parentId: null,
      position: null,
      typedProperties: { space: { value_ref: SPACE }, rating: { value_num: i + 1 } },
    })),
  })
  await ipc(page, 'add_tags_by_ids', { blockIds: ids, tagId: book })
  await settleBackend(page)

  const table = await openTag(page, 'book')
  await expect(titles(table)).toHaveCount(50)
  await expect(titles(table).first()).toHaveText('Book 120')
  await expect(page.getByText('Loaded 50 of 120')).toBeVisible()
  await clearInvokeCalls(page)
  await page.getByRole('button', { name: 'Load more' }).click()
  await expect(titles(table)).toHaveCount(100)
  const batches = await getInvokeCalls(page, 'get_batch_properties')
  expect(batches.map((args) => (args['blockIds'] as string[]).length)).toEqual([50])

  // By size over all 120, not over the hundred loaded, whose smallest is 21.
  await table.getByRole('button', { name: 'Sort by Rating' }).click()
  await expect(titles(table).first()).toHaveText('Book 1')
  await table.getByRole('button', { name: 'Sort by Rating' }).click()
  await expect(titles(table).first()).toHaveText('Book 120')
  await expect(titles(table).nth(20)).toHaveText('Book 100')

  await navigateToView(page, 'Pages')
  await openTag(page, 'book')
  await expect(titles(table).nth(20)).toHaveText('Book 100')
  await expect(table.getByRole('columnheader', { name: 'Sort by Rating' })).toHaveAttribute(
    'aria-sort',
    'descending',
  )
})

test('Shift and a click sort the ties by a second column, a title without regard to case @pages', async ({
  page,
}) => {
  await waitForBoot(page)
  const book = await createTag(page, 'book', [RATING])
  for (const [title, rating] of [
    ['beta', 5],
    ['Alpha', 5],
    ['Unrated', null],
    ['Gamma', 3],
  ] as const) {
    const id = await createPage(page, title)
    await tag(page, id, book)
    if (rating !== null) await setProperty(page, id, 'rating', { value_num: rating })
  }
  const table = await openTag(page, 'book')
  const rating = table.getByRole('button', { name: /^Sort by Rating/ })
  await rating.click()
  await rating.click()
  await table.getByRole('button', { name: 'Sort by Title' }).click({ modifiers: ['Shift'] })
  await expect(titles(table)).toHaveText(['Alpha', 'beta', 'Gamma', 'Unrated'])

  // From the keyboard: down, then off again.
  await table.getByRole('button', { name: 'Sort by Title, 2 of 2' }).press('Shift+Enter')
  await expect(titles(table)).toHaveText(['beta', 'Alpha', 'Gamma', 'Unrated'])
  await table.getByRole('button', { name: 'Sort by Title, 2 of 2' }).press('Shift+Enter')
  await expect(table.getByRole('button', { name: 'Sort by Title', exact: true })).toBeFocused()
  await rating.click()
  await expect(rating.locator('xpath=ancestor::th')).toHaveAttribute('aria-sort', 'none')
  await expect(titles(table)).toHaveText(['Gamma', 'Unrated', 'Alpha', 'beta'])
})

const headings = (table: Locator): Locator => table.getByRole('columnheader')

test('a heading dragged or moved from its menu, and a hidden one, stay so after going away @pages', async ({
  page,
}) => {
  await waitForBoot(page)
  const text = (key: string) => ({ key, type: 'text' })
  const book = await createTag(page, 'book', [AUTHOR, text('series'), text('shelf')])
  await tag(page, await createPage(page, 'Dune'), book)
  const table = await openTag(page, 'book')
  await expect(headings(table)).toHaveText(['Title', 'Author', 'Series', 'Shelf', ''])

  // Onto the last column: the line stands after it, and so does the column.
  const author = table.getByRole('button', { name: 'Sort by Author' })
  const from = await centerOf(author, 'the heading')
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await carryOver(from, headings(table).nth(3), (x, y) => page.mouse.move(x, y), 8)
  const line = await centerOf(page.getByTestId('column-drop-line'), 'the drop line')
  const shelf = await headings(table).nth(3).boundingBox()
  expect(Math.abs(line.x - ((shelf?.x ?? 0) + (shelf?.width ?? 0)))).toBeLessThan(3)
  await page.mouse.up()
  await expect(headings(table)).toHaveText(['Title', 'Series', 'Shelf', 'Author', ''])
  // The drag's release is no press on the heading.
  await expect(headings(table).nth(3)).toHaveAttribute('aria-sort', 'none')

  const menu = table.getByRole('button', { name: 'Options for Author' })
  const moveLeft = page.getByRole('button', { name: 'Move left' })
  // For a moment after a drop the drag takes every click, the one Enter makes too.
  await expect(async () => {
    await menu.press('Enter')
    await expect(moveLeft).toBeVisible({ timeout: 1000 })
  }).toPass()
  await moveLeft.click()
  await expect(headings(table)).toHaveText(['Title', 'Series', 'Author', 'Shelf', ''])
  await expect(menu).toBeFocused()
  await table.getByRole('button', { name: 'Sort by Series' }).click({ button: 'right' })
  await page.getByRole('button', { name: 'Hide' }).click()
  await expect(headings(table)).toHaveText(['Title', 'Author', 'Shelf', ''])

  await navigateToView(page, 'Pages')
  await openTag(page, 'book')
  await expect(headings(table)).toHaveText(['Title', 'Author', 'Shelf', ''])
  await table.getByRole('button', { name: 'Choose columns' }).click()
  await page.getByRole('checkbox', { name: 'Series' }).click()
  await expect(headings(table)).toHaveText(['Title', 'Author', 'Shelf', 'Series', ''])
})

/** Four books, open in the table of their tag, and what opens a heading's filter and adds one. */
async function openBooksToFilter(page: Page) {
  await waitForBoot(page)
  const book = await createTag(page, 'book', [
    { key: 'writer', type: 'ref' },
    { key: 'finished', type: 'datetime' },
    { key: 'lent', type: 'boolean' },
  ])
  const herbert = await createPage(page, 'Frank Herbert')
  const eliot = await createPage(page, 'George Eliot')
  for (const [title, writer, finished, lent] of [
    ['Dune', herbert, '2020-03-01T12:00Z', true],
    ['Children of Dune', herbert, '2020-03-09T12:00Z', false],
    ['Dune Messiah', herbert, null, null],
    ['Middlemarch', eliot, '2020-03-01T12:00Z', null],
  ] as const) {
    const id = await createPage(page, title)
    await tag(page, id, book)
    await setProperty(page, id, 'writer', { value_ref: writer })
    if (finished !== null) await setProperty(page, id, 'finished', { value_date: finished })
    if (lent !== null) await setProperty(page, id, 'lent', { value_bool: lent })
  }
  const table = await openTag(page, 'book')
  await expect(titles(table)).toHaveCount(4)
  const form = page.getByTestId('column-filter-form')
  const openForm = async (column: string) => {
    // The one before it takes a moment to go.
    await expect(form).toHaveCount(0)
    await table.getByRole('button', { name: `Options for ${column}` }).press('Enter')
    await activePopover(page).getByRole('button', { name: 'Filter…' }).press('Enter')
    await expect(form).toBeVisible()
  }
  const ask = (what: string) => chooseSelectOption(page, 'What to ask', what)
  const add = () => form.getByRole('button', { name: 'Add', exact: true }).click()
  return { table, form, openForm, ask, add }
}

test('headings filter by a page and a checkbox, together, and the tag keeps it @pages', async ({
  page,
}) => {
  const { table, form, openForm, ask, add } = await openBooksToFilter(page)
  await openForm('Writer')
  await form.getByRole('button', { name: 'Frank Herbert' }).click()
  await add()
  await expect(titles(table)).toHaveText(['Dune Messiah', 'Children of Dune', 'Dune'])
  await expect(page.getByRole('group', { name: 'Filter: Writer is Frank Herbert' })).toBeVisible()

  // Not lent is what is false and what nobody has said.
  await openForm('Lent')
  await ask('is not checked')
  await add()
  await expect(titles(table)).toHaveText(['Dune Messiah', 'Children of Dune'])

  await navigateToView(page, 'Pages')
  await openTag(page, 'book')
  await expect(titles(table)).toHaveText(['Dune Messiah', 'Children of Dune'])

  await page.getByRole('button', { name: 'Lent is not checked', exact: true }).click()
  await ask('is checked')
  await form.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(titles(table)).toHaveText(['Dune'])
  await page.getByRole('button', { name: 'Remove filter Lent is checked' }).click()
  await page.getByRole('button', { name: 'Remove filter Writer is Frank Herbert' }).click()
  await expect(titles(table)).toHaveCount(4)
})

test('a heading filters by a day, or by there being none @pages', async ({ page }) => {
  const { table, form, openForm, ask, add } = await openBooksToFilter(page)
  await openForm('Finished')
  await ask('is empty')
  await add()
  await expect(titles(table)).toHaveText(['Dune Messiah'])
  await page.getByRole('button', { name: 'Remove filter Finished is empty' }).click()
  await openForm('Finished')
  await ask('is between')
  await typeDate(page, form.getByRole('button', { name: 'From', exact: true }), '2020-02-28')
  await typeDate(page, form.getByRole('button', { name: 'To', exact: true }), '2020-03-01')
  await add()
  await expect(titles(table)).toHaveText(['Middlemarch', 'Dune'])
})

test('on a phone the table scrolls inside its own area @pages', async ({ page }) => {
  await waitForBoot(page)
  const book = await createTag(
    page,
    'book',
    ['author', 'series', 'publisher', 'language', 'shelf-mark', 'translator'].map((key) => ({
      key,
      type: 'text',
    })),
  )
  const dune = await createPage(page, 'Dune')
  await tag(page, dune, book)
  const table = await openTag(page, 'book')
  await page.setViewportSize({ width: 390, height: 844 })
  const inner = table.locator('[data-slot="scroll-area-viewport"]')
  // It scrolls once it has measured what it holds.
  await expect(inner).not.toHaveCSS('overflow-x', 'hidden')
  await expectNoHorizontalOverflow(page)
  expect(await inner.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeGreaterThan(100)
})

test.describe('with a finger @pages', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
  test('a tap anywhere in a row’s height opens its page', async ({ page }) => {
    await waitForBoot(page)
    const book = await createTag(page, 'book', [RATING])
    await tag(page, await createPage(page, 'Dune'), book)
    const table = await openTag(page, 'book')
    const row = table.getByRole('row').filter({ hasText: 'Dune' })
    const box = await row.boundingBox()
    if (box === null) throw new Error('the row has no box')
    await page.touchscreen.tap(box.x + 30, box.y + 4)
    await expect(pageTitle(page)).toHaveText('Dune')
  })

  test('a tap in the corner of a yes or no cell ticks its box, not the one beside it', async ({
    page,
  }) => {
    await waitForBoot(page)
    const book = await createTag(page, 'book', [
      { key: 'owned', type: 'boolean' },
      { key: 'lent', type: 'boolean' },
    ])
    await tag(page, await createPage(page, 'Dune'), book)
    const table = await openTag(page, 'book')
    const row = table.getByRole('row').filter({ hasText: 'Dune' })
    const cell = row.locator('td').nth(2)
    await cell.scrollIntoViewIfNeeded()
    const box = await cell.boundingBox()
    if (box === null) throw new Error('the cell has no box')
    await page.touchscreen.tap(box.x + 3, box.y + 3)
    await expect(row.getByRole('checkbox', { name: 'Lent' })).toBeChecked()
    await expect(row.getByRole('checkbox', { name: 'Owned' })).not.toBeChecked()
  })

  test('the titles stay in view while the values scroll, and cover none at the end', async ({
    page,
  }) => {
    await waitForBoot(page)
    const book = await createTag(
      page,
      'book',
      ['author', 'series', 'publisher', 'language'].map((key) => ({ key, type: 'text' })),
    )
    const long = 'Entangled Life: How Fungi Make Our Worlds, Change Our Minds and Shape Our Futures'
    await tag(page, await createPage(page, long), book)
    const table = await openTag(page, 'book')
    const row = table.getByRole('row').filter({ hasText: 'Entangled Life' })
    await table
      .locator('[data-slot="scroll-area-viewport"]')
      .evaluate((view) => view.scrollBy(view.scrollWidth, 0))

    for (const first of [headings(table).first(), row.locator('td').first()]) {
      await expect(first).toBeInViewport({ ratio: 1 })
      expect((await first.boundingBox())?.width).toBeLessThanOrEqual(0.46 * 390)
    }
    await expect(newField(page)).toBeInViewport({ ratio: 1 })
    const [cell, title] = [row.locator('td').first(), titles(table)]
    const right = async (el: Locator) => {
      const box = await el.boundingBox()
      return box === null ? Number.NaN : box.x + box.width
    }
    expect(await right(title)).toBeLessThanOrEqual(await right(cell))
    await row.getByRole('button', { name: 'Set Language' }).tap()
    await expect(row.getByRole('textbox')).toBeFocused()
  })

  test('a hold and a drag move a column, a swipe scrolls the table, and a tap opens the sheet', async ({
    page,
  }) => {
    await waitForBoot(page)
    const keys = ['author', 'series', 'publisher', 'language', 'translator']
    const book = await createTag(
      page,
      'book',
      keys.map((key) => ({ key, type: 'text' })),
    )
    await tag(page, await createPage(page, 'Dune'), book)
    const table = await openTag(page, 'book')
    const heading = table.getByRole('button', { name: 'Author', exact: true })
    const first = await centerOf(heading, 'the heading')

    await withTouch(page, async (touch) => {
      await touch.start(first.x, first.y)
      await expect(headings(table).nth(1)).toHaveCSS('opacity', '0.5')
      await carryOver(first, headings(table).nth(2), touch.move, 8)
      await expect(page.getByTestId('column-drop-line')).toBeVisible()
      await touch.end()
    })
    await expect(headings(table)).toHaveText([
      'Title',
      'Series',
      'Author',
      'Publisher',
      'Language',
      'Translator',
      '',
    ])

    const scroller = table.locator('[data-slot="scroll-area-viewport"]')
    const before = await scroller.evaluate((el) => el.scrollLeft)
    // It flings: until its `scrollend` a tap only stops the table.
    const swipeEnd = await scroller.evaluateHandle((el) => ({
      scrollLeft: new Promise<number>((resolve) => {
        el.addEventListener('scrollend', () => resolve(el.scrollLeft), { once: true })
      }),
    }))
    const swipe = await centerOf(headings(table).nth(2), 'the heading')
    await withTouch(page, async (touch) => {
      await touch.start(swipe.x, swipe.y)
      for (let dx = 10; dx <= 120; dx += 10) await touch.move(swipe.x - dx, swipe.y)
      await touch.end()
    })
    expect(await swipeEnd.evaluate((end) => end.scrollLeft)).toBeGreaterThan(before + 50)

    await heading.tap()
    const sheet = page.getByRole('dialog', { name: 'Author' })
    await sheet.getByRole('button', { name: 'Filter…' }).tap()
    await sheet.getByRole('textbox', { name: 'Value' }).fill('Eliot')
    await sheet.getByRole('button', { name: 'Add', exact: true }).tap()
    await expect(titles(table)).toHaveCount(0)
    await expectNoHorizontalOverflow(page)
    await page.getByRole('button', { name: 'Remove filter Author contains Eliot' }).tap()
    await expect(titles(table)).toHaveText(['Dune'])

    await heading.tap()
    await sheet.getByRole('button', { name: 'Hide' }).tap()
    await expect(headings(table)).toHaveCount(6)
  })
})
