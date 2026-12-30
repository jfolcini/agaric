import type { Locator, Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import { blockRow, runSlashCommand } from './domain'
import {
  activeDialog,
  activeMenu,
  expect,
  focusBlockById,
  ipc,
  openPage,
  pageTitle,
  reopenTitled,
  replaceEditorText,
  selectedCheckboxes,
  test,
  waitForBoot,
} from './helpers'
import { caret, cursor, modeSwitch, PAGE_EDITOR, shownBlocks } from './page-mode'

/**
 * The ways into *Move to page…*, and out of its window: a block's menu, the
 * selection bar, `/move`, a page made on the spot, and Escape, in Blocks view and in
 * Page view, whose block menu acts on a selection. What a moved block
 * keeps, the views that follow it and its undo are `move-to-page-kept.spec.ts`'s,
 * on the real backend.
 */

const SOURCE = 'Trip'
const TARGET = 'Porto'
const TARGET_ALIAS = 'Oporto'

const texts = (page: Page) => page.locator('[data-testid="block-static"]')
const field = (dialog: Locator) => dialog.getByRole('combobox')

/** *Trip* with `one` to `four`, *Porto*, also called *Oporto*, with `already there`, and *Trip* open; the ids of Trip's blocks. */
async function seed(page: Page): Promise<string[]> {
  const add = async (parentId: string, content: string) =>
    (
      await ipc<{ id: string }>(page, 'create_block', {
        blockType: 'content',
        content,
        parentId,
        index: null,
        scope: { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL },
      })
    ).id
  const makePage = (content: string) =>
    ipc<string>(page, 'create_page_in_space', {
      parentId: null,
      content,
      spaceId: SEED_IDS.SPACE_PERSONAL,
    })
  const target = await makePage(TARGET)
  await add(target, 'already there')
  await ipc(page, 'set_page_aliases', { pageId: target, aliases: [TARGET_ALIAS] })
  const source = await makePage(SOURCE)
  const ids: string[] = []
  for (const content of ['one', 'two', 'three', 'four']) ids.push(await add(source, content))
  await openPage(page, SOURCE)
  return ids
}

async function selectWithControl(page: Page, id: string): Promise<void> {
  await blockRow(page, id)
    .locator('[data-testid="block-static"]')
    .click({ modifiers: ['Control'], position: { x: 6, y: 6 } })
}

/** Open the window from block `id`'s menu. */
async function openFromMenu(page: Page, id: string): Promise<Locator> {
  await blockRow(page, id).locator('[data-testid="block-static"]').click({ button: 'right' })
  await chooseMoveToPage(page)
  return expectWindow(page)
}

async function chooseMoveToPage(page: Page): Promise<void> {
  const menu = activeMenu(page)
  await menu.getByRole('menuitem', { name: 'Move & arrange' }).click()
  await menu.getByRole('menuitem', { name: 'Move to page…' }).click()
}

async function expectWindow(page: Page): Promise<Locator> {
  const dialog = activeDialog(page)
  await expect(dialog.getByRole('heading', { name: 'Move to page' })).toBeVisible()
  await expect(field(dialog)).toBeFocused()
  return dialog
}

/** Search for `name` and take the row `option` with Enter. */
async function pick(page: Page, dialog: Locator, name: string, option: string): Promise<void> {
  await page.keyboard.type(name)
  await expect(dialog.getByRole('option', { name: option, selected: true })).toBeVisible()
  await page.keyboard.press('Enter')
  await expect(dialog).toBeHidden()
}

test.describe('Move to page @editor @pages', () => {
  let ids: string[] = []
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    ids = await seed(page)
  })

  test('the block menu moves one block, and the toast opens the page it went to', async ({
    page,
  }) => {
    await selectWithControl(page, ids[0] as string)
    const dialog = await openFromMenu(page, ids[1] as string)
    await pick(page, dialog, TARGET, TARGET)
    await expect(texts(page)).toHaveText(['one', 'three', 'four'])
    await expect(selectedCheckboxes(page)).toHaveCount(0)

    const toast = page.locator('[data-sonner-toast]', { hasText: 'Moved to Porto' })
    await toast.getByRole('button', { name: 'Open page' }).click()
    await expect(pageTitle(page)).toHaveText(TARGET)
    await expect(texts(page)).toHaveText(['already there', 'two'])
  })

  test('the selection bar moves the selected blocks in document order, one link in their place', async ({
    page,
  }) => {
    for (const id of [ids[3], ids[0], ids[2]]) await selectWithControl(page, id as string)
    await page.getByTestId('batch-toolbar').getByRole('button', { name: 'Move to page…' }).click()
    const dialog = await expectWindow(page)
    await dialog.getByRole('checkbox', { name: 'Leave a link here' }).click()
    await field(dialog).focus()
    await pick(page, dialog, TARGET, TARGET)

    await expect(page.getByText('3 blocks moved to Porto')).toBeVisible()
    await expect(texts(page)).toHaveText([TARGET, 'two'])
    await expect(selectedCheckboxes(page)).toHaveCount(0)
    await expect(page.getByTestId('batch-toolbar')).toHaveCount(0)

    await page.locator('[data-testid="block-link-chip"]', { hasText: TARGET }).click()
    await expect(pageTitle(page)).toHaveText(TARGET)
    await expect(texts(page)).toHaveText(['already there', 'one', 'three', 'four'])
  })

  test('/move takes the text typed just before it along, to a page made on the spot', async ({
    page,
  }) => {
    await focusBlockById(page, ids[1] as string)
    await replaceEditorText(page, 'two, edited')
    await runSlashCommand(page, 'move', 'MOVE')
    const dialog = await expectWindow(page)
    await pick(page, dialog, 'Brand new', 'Create page “Brand new”')

    await expect(texts(page)).toHaveText(['one', 'four'])
    await expect(page.locator('[data-testid="block-editor"]')).toHaveText('three')
    await openPage(page, 'Brand new')
    await expect(texts(page)).toHaveText(['two, edited'])
  })

  test('a page found by its alias goes by its own title, and its alias is no new page', async ({
    page,
  }) => {
    const dialog = await openFromMenu(page, ids[1] as string)
    await field(dialog).fill(TARGET_ALIAS)
    const rows = dialog.getByRole('option')
    await expect(rows).toHaveText([`${TARGET}alias: ${TARGET_ALIAS}`])
    await page.keyboard.press('Enter')

    await expect(page.getByText('Moved to Porto', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Open page' }).click()
    await expect(pageTitle(page)).toHaveText(TARGET)
    await expect(texts(page)).toHaveText(['already there', 'two'])
  })

  test('a folded heading takes the section its fold hides, and the toast counts it as one', async ({
    page,
  }) => {
    const heading = blockRow(page, ids[1] as string)
    await ipc(page, 'edit_block', { blockId: ids[1], toText: '## two' })
    await reopenTitled(page, SOURCE)
    await heading.hover()
    await heading.getByTestId('collapse-toggle').click()
    await expect(texts(page)).toHaveText(['one', 'two'])

    const dialog = await openFromMenu(page, ids[1] as string)
    await pick(page, dialog, TARGET, TARGET)
    await expect(page.getByText('Moved to Porto', { exact: true })).toBeVisible()
    await expect(texts(page)).toHaveText(['one'])
    await reopenTitled(page, TARGET)
    await expect(texts(page)).toHaveText(['already there', 'two', 'three', 'four'])
  })

  for (const way of ['/move', 'the block menu']) {
    test(`Escape in the window from ${way} moves nothing and gives the caret back`, async ({
      page,
    }) => {
      const editor = await focusBlockById(page, ids[1] as string)
      if (way === '/move') {
        await runSlashCommand(page, 'move', 'MOVE')
      } else {
        await page.keyboard.press('Shift+F10')
        await chooseMoveToPage(page)
      }
      const dialog = await expectWindow(page)
      await page.keyboard.type(TARGET)
      await page.keyboard.press('Escape')
      await expect(dialog).toBeHidden()
      await expect(editor).toBeFocused()
      await page.keyboard.type('!')
      await expect(editor).toHaveText(/^two ?!$/)
      await expect(page.locator('[data-testid="sortable-block"]')).toHaveCount(4)
    })
  }
})

test.describe('Move to page in Page view @editor @pages', () => {
  const shown = async (page: Page) => (await shownBlocks(page)).map(({ text }) => text)
  const openMenu = async (page: Page) => {
    await page.keyboard.press('Shift+F10')
    await chooseMoveToPage(page)
    return expectWindow(page)
  }

  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await seed(page)
    await modeSwitch(page, 'Page').click()
    await expect.poll(() => shown(page)).toEqual(['one', 'two', 'three', 'four'])
  })

  test('the block menu moves the blocks a selection touches, one link in their place', async ({
    page,
  }) => {
    await caret(page, 1, 1, { index: 2, offset: 2 })
    const dialog = await openMenu(page)
    await dialog.getByRole('checkbox', { name: 'Leave a link here' }).click()
    await field(dialog).focus()
    await pick(page, dialog, TARGET, TARGET)

    await expect(page.getByText('2 blocks moved to Porto')).toBeVisible()
    await expect.poll(() => shown(page)).toEqual(['one', TARGET, 'four'])
    await page.getByRole('button', { name: 'Open page' }).click()
    await expect(pageTitle(page)).toHaveText(TARGET)
    await expect(texts(page)).toHaveText(['already there', 'two', 'three'])
  })

  test('/move takes the text typed just before it along, to a page made on the spot', async ({
    page,
  }) => {
    await caret(page, 1, 'end')
    await page.keyboard.type(', edited ')
    await runSlashCommand(page, 'move', 'MOVE')
    const dialog = await expectWindow(page)
    await pick(page, dialog, 'Brand new', 'Create page “Brand new”')

    await expect.poll(() => shown(page)).toEqual(['one', 'three', 'four'])
    await openPage(page, 'Brand new')
    await expect(texts(page)).toHaveText(['two, edited'])
  })

  test('Escape in the window moves nothing and gives the caret back', async ({ page }) => {
    await caret(page, 1, 2)
    await openMenu(page)
    await page.keyboard.press('Escape')
    await expect(activeDialog(page)).toBeHidden()

    await expect(page.locator(PAGE_EDITOR)).toBeFocused()
    expect(await cursor(page)).toEqual({ index: 1, offset: 2 })
    expect(await shown(page)).toEqual(['one', 'two', 'three', 'four'])
  })
})
