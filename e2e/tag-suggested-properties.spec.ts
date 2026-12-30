// @real-backend
import type { Locator, Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  activeAlertDialog,
  activeMenu,
  activePopover,
  activeSheet,
  expect,
  ipc,
  navigateToView,
  openPage,
  reopenPage,
  settleBackend,
  shownPropertyName,
  test,
  waitForBoot,
} from './helpers'

/**
 * #6755, mock lane: a tag names the properties its blocks should have. Added
 * on the tag's page, in "Fields and bulk edit", a key is an empty
 * row under "From #work" in the drawer of a block tagged `work`, written once
 * filled, the caret then in the next one; "Set on tagged blocks" sets a value on every block tagged `work`
 * that lacks it, and the toast's Undo takes the whole set back. Its two boxes
 * reach a block tagged with a nested tag and replace a value a block holds.
 *
 * `work` is on Projects' two blocks and the first Meetings block (attached)
 * and on a Getting Started block (inline); `effort` is a select of the seed's
 * space, held by none of them.
 */

const PROJ_1 = SEED_IDS.BLOCK_PROJ_1

function blockRow(page: Page, blockId: string): Locator {
  return page.locator(`[data-testid="sortable-block"][data-block-id="${blockId}"]`)
}

async function openBlockDrawer(page: Page, blockId: string): Promise<Locator> {
  await blockRow(page, blockId).click({ button: 'right' })
  await activeMenu(page)
    .getByRole('menuitem', { name: /^Properties/ })
    .click()
  const sheet = activeSheet(page)
  await expect(sheet.getByText('Block Properties')).toBeVisible()
  return sheet
}

/** Open `work`'s page and its closed *Fields and bulk edit*. */
async function openFieldsOfWork(page: Page): Promise<Locator> {
  await navigateToView(page, 'Tags')
  await page.getByTestId('tag-item-work').click()
  await expect(page.locator('[aria-label="Page title"]')).toHaveText('work')
  const section = page.getByRole('region', { name: 'Fields and bulk edit', exact: true })
  await section.getByRole('button', { name: 'Expand Fields and bulk edit', exact: true }).click()
  return section
}

/** Open `work`'s page and offer `effort` to its blocks. */
async function offerEffortOnWork(page: Page): Promise<Locator> {
  const section = await openFieldsOfWork(page)
  await section.getByRole('button', { name: 'Add property', exact: true }).click()
  await activePopover(page)
    .getByRole('button', { name: /^Effort/ })
    .click()
  await expect(section.getByRole('button', { name: 'Remove Effort', exact: true })).toBeVisible()
  // The tag's first field brings in its table above the section, which pushes an open list off the screen.
  await expect(page.getByTestId('tagged-table')).toBeVisible()
  return section
}

async function pickOption(page: Page, scope: Locator, key: string, option: string): Promise<void> {
  await scope
    .getByRole('combobox', { name: `${shownPropertyName(key)} value`, exact: true })
    .click()
  await page.getByRole('option', { name: option, exact: true }).click()
}

function effortOf(page: Page, blockId: string): Promise<string | null> {
  return page.evaluate(async (id) => {
    const invoke = (
      window as unknown as {
        __TAURI_INTERNALS__: { invoke: (c: string, a?: unknown) => Promise<unknown> }
      }
    ).__TAURI_INTERNALS__.invoke
    const rows = (await invoke('get_properties', { blockId: id })) as {
      key: string
      value_text: string | null
    }[]
    return rows.find((r) => r.key === 'effort')?.value_text ?? null
  }, blockId)
}

test.beforeEach(async ({ page }) => {
  await waitForBoot(page)
})

test.describe('A tag names the properties of its blocks @pages @editor', () => {
  test('the section stays as it was left, on every tag', async ({ page }) => {
    await openFieldsOfWork(page)
    await expect(page.getByRole('button', { name: 'Add property', exact: true })).toBeVisible()

    await navigateToView(page, 'Tags')
    await page.getByTestId('tag-item-idea').click()
    await expect(page.locator('[aria-label="Page title"]')).toHaveText('idea')
    await expect(page.getByRole('button', { name: 'Add property', exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Collapse Fields and bulk edit', exact: true }).click()

    await navigateToView(page, 'Tags')
    await page.getByTestId('tag-item-work').click()
    await expect(page.locator('[aria-label="Page title"]')).toHaveText('work')
    await expect(
      page.getByRole('button', { name: 'Expand Fields and bulk edit', exact: true }),
    ).toBeVisible()
    await expect(page.getByRole('button', { name: 'Add property', exact: true })).toHaveCount(0)
  })

  test('a key the tag offers is an empty row in a tagged block, kept once filled', async ({
    page,
  }) => {
    await offerEffortOnWork(page)

    await openPage(page, 'Projects')
    let sheet = await openBlockDrawer(page, PROJ_1)
    const suggested = sheet.getByTestId('suggested-property-effort')
    await expect(sheet.getByText('From #work', { exact: true })).toBeVisible()
    await pickOption(page, suggested, 'effort', '1h')
    await expect(sheet.getByTestId('suggested-property-effort')).toHaveCount(0)
    await sheet.getByRole('button', { name: 'Close', exact: true }).click()

    await reopenPage(page, 'Projects')
    await expect(blockRow(page, PROJ_1).getByTestId('property-chip')).toContainText(['Effort:1h'])
    sheet = await openBlockDrawer(page, PROJ_1)
    await expect(sheet.getByTestId('suggested-property-effort')).toHaveCount(0)
    await expect(sheet.getByRole('combobox', { name: 'Effort value' })).toHaveText('1h')
  })

  test('properties created on the tag are its fields, and Tab goes from one to the next', async ({
    page,
  }) => {
    const section = await openFieldsOfWork(page)
    for (const key of ['shelf', 'isbn']) {
      await section.getByRole('button', { name: 'Add property', exact: true }).click()
      const picker = activePopover(page)
      await picker.getByLabel('Find or create a property').fill(key)
      await picker.getByRole('button', { name: new RegExp(`^Create "${key}"`) }).click()
      await picker.getByRole('button', { name: 'Create property', exact: true }).click()
      await expect(
        section.getByRole('button', { name: `Remove ${shownPropertyName(key)}`, exact: true }),
      ).toBeVisible()
    }

    await openPage(page, 'Projects')
    let sheet = await openBlockDrawer(page, PROJ_1)
    await expect(sheet.getByText('From #work', { exact: true })).toHaveCount(1)
    await sheet.getByLabel('Shelf value', { exact: true }).fill('Basement')
    await page.keyboard.press('Tab')
    await expect(sheet.getByTestId('suggested-property-shelf')).toHaveCount(0)
    await expect(sheet.getByLabel('Isbn value', { exact: true })).toBeFocused()
    await page.keyboard.type('978')
    await page.keyboard.press('Tab')
    await expect(sheet.getByTestId('suggested-property-isbn')).toHaveCount(0)
    // No offered field is left, so the focus goes on to what follows them.
    await expect(sheet.getByRole('button', { name: 'Add property', exact: true })).toBeFocused()
    await sheet.getByRole('button', { name: 'Close', exact: true }).click()

    await reopenPage(page, 'Projects')
    sheet = await openBlockDrawer(page, PROJ_1)
    await expect(sheet.getByTestId('property-value-input-shelf')).toHaveValue('Basement')
    await expect(sheet.getByTestId('property-value-input-isbn')).toHaveValue('978')
  })

  test('"Set on tagged blocks" writes every tagged block, and one Undo takes it back', async ({
    page,
  }) => {
    const section = await offerEffortOnWork(page)
    const form = section.getByTestId('set-on-tagged-blocks')
    await pickOption(page, form, 'effort', '2h')
    await form.getByRole('button', { name: 'Set on tagged blocks…', exact: true }).click()

    const dialog = activeAlertDialog(page)
    await expect(dialog.getByText('Blocks that will get it: 4.')).toBeVisible()
    await dialog.getByRole('button', { name: 'Set', exact: true }).click()
    const toast = page.locator('[data-sonner-toast]', { hasText: 'effort set on tagged blocks: 4' })
    await expect(toast).toBeVisible()
    await expect.poll(() => effortOf(page, PROJ_1)).toBe('2h')
    await expect.poll(() => effortOf(page, SEED_IDS.BLOCK_MTG_1)).toBe('2h')

    await toast.getByRole('button', { name: 'Undo', exact: true }).click()
    await reopenPage(page, 'Projects')
    await expect(blockRow(page, PROJ_1)).toBeVisible()
    await expect(blockRow(page, PROJ_1).getByText('Effort:2h')).toHaveCount(0)
    await expect.poll(() => effortOf(page, PROJ_1)).toBeNull()
    await expect.poll(() => effortOf(page, SEED_IDS.BLOCK_MTG_1)).toBeNull()
  })

  test('with both boxes checked, a block under a nested tag gets the value and a held one is replaced', async ({
    page,
  }) => {
    const scope = { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL }
    await ipc(page, 'set_property', { blockId: PROJ_1, key: 'effort', value: { value_text: '1h' } })
    const sub = await ipc<{ id: string }>(page, 'create_block', {
      blockType: 'tag',
      content: 'work/sub',
      parentId: null,
      index: null,
      scope,
      blockId: null,
    })
    const pageId = await ipc<string>(page, 'create_page_in_space', {
      parentId: null,
      content: 'Nested tag page',
      spaceId: SEED_IDS.SPACE_PERSONAL,
    })
    const nested = await ipc<{ id: string }>(page, 'create_block', {
      blockType: 'content',
      content: 'Tagged work/sub',
      parentId: pageId,
      index: null,
      scope,
      blockId: null,
    })
    await ipc(page, 'add_tag', { blockId: nested.id, tagId: sub.id })
    await settleBackend(page)

    const section = await offerEffortOnWork(page)
    const form = section.getByTestId('set-on-tagged-blocks')
    await pickOption(page, form, 'effort', '2h')
    await form.getByRole('checkbox', { name: 'Also blocks tagged with nested tags' }).click()
    await form.getByRole('checkbox', { name: 'Overwrite existing values' }).click()
    await form.getByRole('button', { name: 'Set on tagged blocks…', exact: true }).click()

    const dialog = activeAlertDialog(page)
    await expect(
      dialog.getByText('Blocks that will get it: 4. Values that will change: 1.'),
    ).toBeVisible()
    await dialog.getByRole('button', { name: 'Set', exact: true }).click()
    await expect(
      page.locator('[data-sonner-toast]', { hasText: 'effort set on tagged blocks: 5' }),
    ).toBeVisible()

    await reopenPage(page, 'Projects')
    await expect(blockRow(page, PROJ_1).getByTestId('property-chip')).toContainText(['Effort:2h'])
    await openPage(page, 'Nested tag page')
    await expect(blockRow(page, nested.id).getByTestId('property-chip')).toContainText([
      'Effort:2h',
    ])
  })
})
