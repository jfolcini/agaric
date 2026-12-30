// @real-backend
/**
 * A tag gives its blocks a default under a key it lists: set beside the key in
 * *Fields and bulk edit*, written when a block gets the tag, and taken back
 * with the tag by one undo.
 *
 * On the real backend: the default is written in the transaction that tags the
 * block, whichever command that is.
 */

import type { Locator, Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import { blockRow } from './domain'
import {
  activePopover,
  blurEditors,
  chooseSelectOption,
  expect,
  focusBlockById,
  ipc,
  navigateToView,
  openPage,
  openPropertySheet,
  openSettingsTab,
  pageTitle,
  reopenPage,
  saveBlock,
  test,
  waitForBoot,
} from './helpers'

const PAGE = 'Getting Started'
const GS1 = SEED_IDS.BLOCK_GS_1
const GS2 = SEED_IDS.BLOCK_GS_2
const SPACE = SEED_IDS.SPACE_PERSONAL

interface Row {
  key: string
  value_text: string | null
  value_date: string | null
}

async function held(page: Page, blockId: string, key: string): Promise<Row | null> {
  const rows = await ipc<Row[]>(page, 'get_properties', { blockId })
  return rows.find((row) => row.key === key) ?? null
}

const stage = async (page: Page, blockId: string): Promise<string | null> =>
  (await held(page, blockId, 'stage'))?.value_text ?? null

/** A tag `book` that lists `stage`, a select, and `begun`, a date. */
async function createBook(page: Page): Promise<string> {
  for (const [key, valueType, options] of [
    ['stage', 'select', '["draft","final"]'],
    ['begun', 'date', null],
  ]) {
    await ipc(page, 'create_property_def', { spaceId: SPACE, key, valueType, options })
  }
  const { id } = await ipc<{ id: string }>(page, 'create_block', {
    blockType: 'tag',
    content: 'book',
    parentId: null,
    index: null,
    scope: { kind: 'active', space_id: SPACE },
    blockId: null,
  })
  await ipc(page, 'set_property', {
    blockId: id,
    key: 'tag_properties',
    value: { value_list: ['stage', 'begun'] },
  })
  return id
}

async function openTag(page: Page): Promise<void> {
  await navigateToView(page, 'Tags')
  await page.getByTestId('tag-item-book').click()
  await expect(pageTitle(page)).toHaveText('book')
}

/** Open `book`'s page and its *Fields and bulk edit*. */
async function openFields(page: Page): Promise<Locator> {
  await openTag(page)
  const section = page.getByRole('region', { name: 'Fields and bulk edit', exact: true })
  const header = section.getByRole('button', { name: /^(Expand|Collapse) Fields and bulk edit$/ })
  if ((await header.getAttribute('aria-expanded')) === 'false') await header.click()
  await expect(section.getByRole('group', { name: 'Default for Stage' })).toBeVisible()
  return section
}

async function pickStageDefault(page: Page, section: Locator, option: string): Promise<void> {
  await section.getByRole('combobox', { name: 'Default for Stage', exact: true }).click()
  await page.getByRole('option', { name: option, exact: true }).click()
}

test.beforeEach(async ({ page }) => {
  await waitForBoot(page)
  await createBook(page)
})

test('a default set on the tag is written on the block #book is typed in, and is there after leaving the page @pages @editor', async ({
  page,
}) => {
  await ipc(page, 'edit_block', { blockId: GS1, toText: 'Dune' })
  let section = await openFields(page)
  await pickStageDefault(page, section, 'draft')
  await expect(
    page.getByText('Blocks that get this tag now get the default for Stage'),
  ).toBeVisible()
  await section.getByRole('button', { name: 'Day tagged', exact: true }).click()
  await expect(section.getByRole('button', { name: 'Default for Begun', exact: true })).toHaveText(
    'Day tagged',
  )

  await openPage(page, PAGE)
  const editor = await focusBlockById(page, GS1)
  await editor.press('End')
  await page.keyboard.type(' #book ', { delay: 30 })
  await expect(editor.getByTestId('tag-ref-chip')).toHaveCount(1)
  await saveBlock(page)
  await expect(blockRow(page, GS1).getByTestId('property-chip')).toContainText(['Stage:draft'])
  expect((await held(page, GS1, 'begun'))?.value_date).toMatch(/^\d{4}-\d{2}-\d{2}$/)

  await reopenPage(page, PAGE)
  await expect(blockRow(page, GS1).getByTestId('property-chip')).toContainText(['Stage:draft'])
  section = await openFields(page)
  await expect(section.getByRole('combobox', { name: 'Default for Stage' })).toHaveText('draft')
  await expect(section.getByRole('button', { name: 'Default for Begun', exact: true })).toHaveText(
    'Day tagged',
  )
})

test('one Ctrl+Z after #book is typed takes back the tag and its default @pages @editor', async ({
  page,
}) => {
  await ipc(page, 'edit_block', { blockId: GS1, toText: 'Dune' })
  await pickStageDefault(page, await openFields(page), 'draft')
  await openPage(page, PAGE)
  const editor = await focusBlockById(page, GS1)
  await editor.press('End')
  await page.keyboard.type(' #book ', { delay: 30 })
  await expect(editor.getByTestId('tag-ref-chip')).toHaveCount(1)
  await saveBlock(page, 'Escape')
  await expect(blockRow(page, GS1).getByTestId('property-chip')).toContainText(['Stage:draft'])

  await blurEditors(page)
  await page.keyboard.press('Control+z')
  await expect.poll(() => stage(page, GS1)).toBeNull()
  expect((await ipc<{ content: string }>(page, 'get_block', { blockId: GS1 })).content).toBe('Dune')
  await expect(blockRow(page, GS1).getByTestId('property-chip')).toHaveCount(0)
})

test('a page tagged by the picker gets the default, and one already tagged keeps its lack @pages', async ({
  page,
}) => {
  const tags = await ipc<{ tag_id: string; name: string }[]>(page, 'list_all_tags_in_space', {
    scope: { kind: 'active', space_id: SPACE },
  })
  const book = tags.find((tag) => tag.name === 'book')?.tag_id
  await ipc(page, 'add_tag', { blockId: GS2, tagId: book })
  await pickStageDefault(page, await openFields(page), 'final')

  await openPage(page, PAGE)
  await page.getByRole('button', { name: 'Page actions', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Add tag', exact: true }).click()
  await activePopover(page).getByRole('textbox').fill('book')
  await activePopover(page).getByRole('button', { name: 'book', exact: true }).click()
  await expect.poll(() => stage(page, SEED_IDS.PAGE_GETTING_STARTED)).toBe('final')
  expect(await stage(page, GS2)).toBeNull()

  await reopenPage(page, PAGE)
  expect(await stage(page, SEED_IDS.PAGE_GETTING_STARTED)).toBe('final')
})

test('pages tagged together get the default where they have no value @pages', async ({ page }) => {
  await pickStageDefault(page, await openFields(page), 'draft')
  const ids: string[] = []
  for (const content of ['Batch one', 'Batch two']) {
    ids.push(
      await ipc<string>(page, 'create_page_in_space', { parentId: null, content, spaceId: SPACE }),
    )
  }
  const [bare, own] = ids as [string, string]
  await ipc(page, 'set_property', { blockId: own, key: 'stage', value: { value_text: 'final' } })
  await navigateToView(page, 'Pages')
  for (const id of ids) {
    await page.getByTestId(`page-select-${id}`).click({ modifiers: ['ControlOrMeta'] })
  }
  const toolbar = page.getByRole('toolbar', { name: '2 selected', exact: true })
  await toolbar.getByRole('button', { name: 'Add tag', exact: true }).click()
  await chooseSelectOption(page, 'Choose a tag…', 'book')
  await toolbar.getByRole('button', { name: 'Add', exact: true }).click()
  await expect(page.getByText('Tagged 2 pages')).toBeVisible()
  expect(await stage(page, bare)).toBe('draft')
  expect(await stage(page, own)).toBe('final')

  await openPage(page, 'Batch one')
  await page.getByRole('button', { name: 'Properties 1', exact: true }).click()
  await expect(page.getByRole('combobox', { name: 'Stage value', exact: true })).toHaveText('draft')
})

test('a renamed property keeps its place and default on the tag, and Undo renames both back @pages @settings', async ({
  page,
}) => {
  await pickStageDefault(page, await openFields(page), 'draft')
  await navigateToView(page, 'Settings')
  await openSettingsTab(page, 'Properties')
  const sheet = await openPropertySheet(page, 'stage')
  await sheet.getByRole('textbox', { name: 'Name' }).fill('phase')
  await sheet.getByRole('button', { name: 'Save' }).click()
  const renamed = page.locator('[data-sonner-toast]').filter({ hasText: 'phase' })
  await expect(renamed).toBeVisible()

  await openTag(page)
  const section = page.getByRole('region', { name: 'Fields and bulk edit', exact: true })
  await expect(section.getByRole('combobox', { name: 'Default for Phase' })).toHaveText('draft')
  await expect(section.getByRole('group', { name: 'Default for Stage' })).toHaveCount(0)

  await renamed.getByRole('button', { name: 'Undo' }).click()
  await expect(section.getByRole('combobox', { name: 'Default for Stage' })).toHaveText('draft')
  await expect(section.getByRole('group', { name: 'Default for Phase' })).toHaveCount(0)
})
