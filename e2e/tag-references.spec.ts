// @real-backend
/**
 * A page-reference key takes the pages of a tag: set beside the key in *Fields
 * and bulk edit*, its pickers list the tag's pages first and *Create* tags the
 * new page. The page then lists what holds it under the key.
 *
 * On the real backend: which pages carry the tag is read from the tables the
 * tagging, and a tag typed in a title, write.
 */

import type { Locator, Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  activePopover,
  chooseSelectOption,
  expect,
  ipc,
  navigateToView,
  openPage,
  pageTitle,
  test,
  waitForBoot,
} from './helpers'

const SPACE = SEED_IDS.SPACE_PERSONAL

async function createTag(page: Page, content: string): Promise<string> {
  const { id } = await ipc<{ id: string }>(page, 'create_block', {
    blockType: 'tag',
    content,
    parentId: null,
    index: null,
    scope: { kind: 'active', space_id: SPACE },
    blockId: null,
  })
  return id
}

const createPage = (page: Page, content: string): Promise<string> =>
  ipc<string>(page, 'create_page_in_space', { parentId: null, content, spaceId: SPACE })

async function openBookFields(page: Page): Promise<Locator> {
  await navigateToView(page, 'Tags')
  await page.getByTestId('tag-item-book').click()
  await expect(pageTitle(page)).toHaveText('book')
  const section = page.getByRole('region', { name: 'Fields and bulk edit', exact: true })
  const header = section.getByRole('button', { name: /^(Expand|Collapse) Fields and bulk edit$/ })
  if ((await header.getAttribute('aria-expanded')) === 'false') await header.click()
  await expect(section.getByRole('combobox', { name: 'Pages author takes' })).toBeVisible()
  return section
}

/** Open *Properties* of the page titled `title` and the picker of its `author`. */
async function openAuthorPicker(page: Page, title: string): Promise<Locator> {
  await openPage(page, title)
  await page.getByRole('button', { name: 'Properties 1', exact: true }).click()
  await authorValue(page).click()
  return activePopover(page)
}

/** `item` ends inside `picker`, so nothing of it is cut off. */
async function expectWithin(picker: Locator, item: Locator): Promise<void> {
  const right = (at: Locator) => at.evaluate((el) => el.getBoundingClientRect().right)
  expect(await right(item)).toBeLessThanOrEqual(await right(picker))
}

const LONG_TITLE = 'Notes on every letter the publisher kept from that year'

const authorValue = (page: Page): Locator =>
  page.getByRole('button', { name: 'author value', exact: true })

let frank: string
let dune: string

/**
 * `book` lists `author`; *Frank Herbert* has the tag `person` attached, *Zadie
 * Smith* has it in the title, and *Dune* is by Frank Herbert.
 */
test.beforeEach(async ({ page }) => {
  await waitForBoot(page)
  await ipc(page, 'create_property_def', {
    spaceId: SPACE,
    key: 'author',
    valueType: 'ref',
    options: null,
  })
  const book = await createTag(page, 'book')
  const person = await createTag(page, 'person')
  await ipc(page, 'set_property', {
    blockId: book,
    key: 'tag_properties',
    value: { value_list: ['author'] },
  })
  await createPage(page, `Zadie Smith #[${person}]`)
  await createPage(page, 'Aardvark notes')
  await createPage(page, LONG_TITLE)
  frank = await createPage(page, 'Frank Herbert')
  await ipc(page, 'add_tag', { blockId: frank, tagId: person })
  dune = await createPage(page, 'Dune')
  await ipc(page, 'set_property', { blockId: dune, key: 'author', value: { value_ref: frank } })
})

test('a key set to a tag lists its pages first, and tags the page it creates @pages', async ({
  page,
}) => {
  await openBookFields(page)
  await chooseSelectOption(page, 'Pages author takes', '#person')
  await expect(page.getByText('author now offers pages tagged #person first')).toBeVisible()

  let picker = await openAuthorPicker(page, 'Dune')
  await expect(picker.getByText('Tagged #person')).toBeVisible()
  const first = (): Locator => picker.getByRole('button')
  await expect(first().nth(0)).toHaveText('Frank Herbert')
  await expect(first().nth(1)).toHaveText('Zadie Smith person')
  await expect(picker.getByRole('button', { name: 'Aardvark notes', exact: true })).toBeVisible()
  await expectWithin(picker, picker.getByRole('button', { name: LONG_TITLE }))
  await picker.getByRole('textbox').fill('Ursula')
  const create = picker.getByRole('button', { name: 'Create new page "Ursula" tagged #person' })
  // Whole, the tag it names included.
  await expect(create).toBeInViewport({ ratio: 1 })
  expect(await create.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  await create.click()
  await expect(authorValue(page)).toHaveText('Ursula')
  const sheet = page.getByRole('dialog', { name: 'Properties', exact: true })
  await sheet.getByRole('button', { name: 'Close' }).click()
  await expect(sheet).toBeHidden()

  const section = await openBookFields(page)
  await expect(section.getByRole('combobox', { name: 'Pages author takes' })).toHaveText('#person')
  picker = await openAuthorPicker(page, 'Dune')
  await expect(first().nth(1)).toHaveText('Ursula')
  await expect(first().nth(2)).toHaveText('Zadie Smith person')
})

test('a page without the tag can be chosen @pages', async ({ page }) => {
  await openBookFields(page)
  await chooseSelectOption(page, 'Pages author takes', '#person')
  const picker = await openAuthorPicker(page, 'Dune')
  await expect(picker.getByText('Other pages')).toBeVisible()
  await picker.getByRole('button', { name: 'Aardvark notes', exact: true }).click()
  await expect(authorValue(page)).toHaveText('Aardvark notes')
})

test('Undo gives the key every page alike again @pages', async ({ page }) => {
  const section = await openBookFields(page)
  await chooseSelectOption(page, 'Pages author takes', '#person')
  await page
    .locator('[data-sonner-toast]')
    .filter({ hasText: 'author now offers' })
    .getByRole('button', { name: 'Undo' })
    .click()
  await expect(section.getByRole('combobox', { name: 'Pages author takes' })).toHaveText('Any page')
  const picker = await openAuthorPicker(page, 'Dune')
  await expect(picker.getByRole('button', { name: 'Frank Herbert', exact: true })).toBeVisible()
  await expect(picker.getByText('Tagged #person')).toHaveCount(0)
})

test('a page lists what holds it under a property, and follows it there and back @pages', async ({
  page,
}) => {
  await openPage(page, 'Frank Herbert')
  const books = page.getByRole('region', { name: '#book · Author', exact: true })
  await expect(books.getByRole('listitem')).toHaveText(['Dune'])
  await books.getByRole('listitem').click()
  await expect(pageTitle(page)).toHaveText('Dune')

  // Written on another page, a block's value is there on the way back.
  const { id: note } = await ipc<{ id: string }>(page, 'create_block', {
    blockType: 'content',
    content: 'Read the letters',
    parentId: dune,
    index: null,
    scope: { kind: 'active', space_id: SPACE },
    blockId: null,
  })
  await ipc(page, 'set_property', { blockId: note, key: 'author', value: { value_ref: frank } })
  await openPage(page, 'Frank Herbert')
  await expect(books.getByRole('button', { name: '#book · Author 2' })).toBeVisible()
  await expect(books.getByRole('listitem')).toHaveCount(2)
  await expect(books.getByRole('listitem').first()).toContainText('Read the letters')

  await openPage(page, 'Aardvark notes')
  await expect(books).toHaveCount(0)
})

test('a day lists what holds it under a property @pages @journal', async ({ page }) => {
  const now = new Date()
  const today = [now.getFullYear(), now.getMonth() + 1, now.getDate()]
    .map((part) => String(part).padStart(2, '0'))
    .join('-')
  const held = await ipc<{ id: string } | null>(page, 'get_journal_page_by_date', {
    date: today,
    scope: { kind: 'active', space_id: SPACE },
  })
  const day = held?.id ?? (await createPage(page, today))
  await ipc(page, 'set_property', { blockId: dune, key: 'author', value: { value_ref: day } })

  await navigateToView(page, 'Journal')
  const books = page.getByRole('region', { name: '#book · Author', exact: true })
  await expect(books.getByRole('listitem')).toHaveText(['Dune'])
  await books.getByRole('listitem').click()
  await expect(pageTitle(page)).toHaveText('Dune')
  await navigateToView(page, 'Journal')
  await expect(books.getByRole('listitem')).toHaveText(['Dune'])
})
