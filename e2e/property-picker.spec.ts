// @real-backend
import type { Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  expect,
  focusBlock,
  focusBlockById,
  ipc,
  openPage,
  openSearchView,
  reopenPage,
  settleBackend,
  test,
  waitForBoot,
} from './helpers'
import {
  PAGE_EDITOR,
  backendBlocks,
  caret,
  modeSwitch,
  openPageByTitle,
  seedPage,
} from './page-mode'

/**
 * E2E tests for the :: property picker.
 *
 * Seed data (`src/lib/tauri-mock/seed.ts`):
 *   list_property_keys returns keys gathered from the `properties` map
 *   plus the hard-coded 'todo' and 'priority' keys.  With default seed
 *   data the full sorted list is:
 *     completed_at, context, priority, project, template, todo
 *
 * Property picker behaviour:
 *   - Typing :: in the editor opens the suggestion popup
 *   - The popup lists property keys as suggestion items
 *   - Selecting an item inserts `key:: ` (key + double-colon + space)
 *   - Escape dismisses without inserting
 *   - Typing further characters after :: filters the list
 *   - #2675: a line that is EXACTLY `key:: value` commits the property at
 *     save time (blur/flush) via the typed property API and the line is
 *     stripped from the block content; `key:: ` with no value stays literal
 *     and writes nothing.
 */

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const GS_1 = SEED_IDS.BLOCK_GS_1

/** The block's stored properties as `key → value_text`, read from the mock backend. */
async function storedProperties(page: Page, blockId: string): Promise<Record<string, unknown>> {
  const rows = await page.evaluate(
    (id) =>
      (
        window as unknown as {
          __TAURI_INTERNALS__: { invoke: (c: string, a?: unknown) => Promise<unknown> }
        }
      ).__TAURI_INTERNALS__.invoke('get_properties', { blockId: id }) as Promise<
        Array<{ key: string; value_text: string | null }>
      >,
    blockId,
  )
  return Object.fromEntries(rows.map((row) => [row.key, row.value_text]))
}

const PERSONAL = { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL } as const
const WORK = { kind: 'active', space_id: SEED_IDS.SPACE_WORK } as const

/** Create a content block under `parentId` holding each of `props` as text; returns its id. */
async function blockWith(
  page: Page,
  parentId: string,
  scope: typeof PERSONAL | typeof WORK,
  props: Record<string, string>,
): Promise<string> {
  const { id } = await ipc<{ id: string }>(page, 'create_block', {
    blockType: 'content',
    content: 'holder',
    parentId,
    index: null,
    scope,
  })
  for (const [key, value] of Object.entries(props)) {
    await ipc(page, 'set_property', { blockId: id, key, value: { value_text: value } })
  }
  return id
}

/**
 * Three holders of `zzmood`, each with a key of its own: a live block of the
 * active space (Personal), a block of that space the user deleted, and a block
 * of the Work space.
 */
async function seedThreeHolders(page: Page): Promise<void> {
  await blockWith(page, SEED_IDS.PAGE_PROJECTS, PERSONAL, { zzhere: 'x', zzmood: 'calm' })
  const gone = await blockWith(page, SEED_IDS.PAGE_PROJECTS, PERSONAL, {
    zzgone: 'x',
    zzmood: 'grim',
  })
  await ipc(page, 'delete_block', { blockId: gone })
  const { id: away } = await ipc<{ id: string }>(page, 'create_block', {
    blockType: 'page',
    content: 'Away',
    parentId: null,
    index: null,
    scope: WORK,
  })
  await blockWith(page, away, WORK, { zzaway: 'x', zzmood: 'far' })
  await settleBackend(page)
}

/** Type :: on a new line to open the property picker and wait for the popup. */
async function openPropertyPicker(page: import('@playwright/test').Page) {
  await page.keyboard.press('End')
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.type('::', { delay: 30 })
  const popup = page.locator('[data-testid="suggestion-popup"]')
  await expect(popup).toBeVisible()
  return popup
}

// ===========================================================================
// Property picker — :: trigger
// ===========================================================================

test.describe('Property picker — :: trigger @editor', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await openPage(page, 'Getting Started')
  })

  test(':: trigger opens suggestion popup', async ({ page }) => {
    await focusBlock(page)
    await openPropertyPicker(page)
    await expect(page.locator('[data-testid="suggestion-popup"]')).toBeVisible()
  })

  test('picker shows property definitions', async ({ page }) => {
    await focusBlock(page)
    await openPropertyPicker(page)
    const list = page.locator('[data-testid="suggestion-list"]')
    await expect(list).toBeVisible()
    // Seed data provides at least: completed_at, context, priority, project, template, todo
    const items = list.locator('[data-testid="suggestion-item"]')
    await expect(items).not.toHaveCount(0)
    // Verify a couple of known seeded property keys are present
    await expect(
      list.locator('[data-testid="suggestion-item"]', { hasText: 'context' }),
    ).toBeVisible()
    await expect(
      list.locator('[data-testid="suggestion-item"]', { hasText: 'project' }),
    ).toBeVisible()
  })

  test('selecting a property inserts key:: text', async ({ page }) => {
    const editor = await focusBlock(page)
    await openPropertyPicker(page)

    // Type 'con' to narrow to 'context'
    await page.keyboard.type('con', { delay: 30 })
    const list = page.locator('[data-testid="suggestion-list"]')
    await expect(
      list.locator('[data-testid="suggestion-item"]', { hasText: 'context' }),
    ).toBeVisible()

    // Press Enter to select
    await page.keyboard.press('Enter')

    // Popup should close
    await expect(page.locator('[data-testid="suggestion-popup"]')).not.toBeVisible()

    // The editor should contain the property key followed by ::
    await expect(editor).toContainText('context::')
  })

  test('Escape dismisses the picker without inserting', async ({ page }) => {
    const editor = await focusBlock(page)

    await openPropertyPicker(page)
    await expect(page.locator('[data-testid="suggestion-popup"]')).toBeVisible()

    await page.keyboard.press('Escape')
    await expect(page.locator('[data-testid="suggestion-popup"]')).not.toBeVisible()

    // Editor should still be mounted
    await expect(editor).toBeVisible()
  })

  test('picker filters results as user types', async ({ page }) => {
    await focusBlock(page)
    await openPropertyPicker(page)
    const items = page.getByTestId('suggestion-list').getByTestId('suggestion-item')
    await expect(items.filter({ hasText: 'context' })).toBeVisible()

    await page.keyboard.type('pro', { delay: 30 })

    await expect(items.filter({ hasText: 'context' })).toHaveCount(0)
    await expect(items.filter({ hasText: 'project' })).toBeVisible()
  })

  test('clicking a suggestion item selects it', async ({ page }) => {
    const editor = await focusBlock(page)
    await openPropertyPicker(page)
    const list = page.locator('[data-testid="suggestion-list"]')
    await expect(list).toBeVisible()

    // Click the 'context' item directly
    const contextItem = list.locator('[data-testid="suggestion-item"]', { hasText: 'context' })
    await expect(contextItem).toBeVisible()
    await contextItem.click()

    // Popup should close
    await expect(page.locator('[data-testid="suggestion-popup"]')).not.toBeVisible()

    // The editor should contain the property key
    await expect(editor).toContainText('context::')
  })

  test('ArrowDown navigates suggestion items', async ({ page }) => {
    await focusBlock(page)
    await openPropertyPicker(page)
    const list = page.locator('[data-testid="suggestion-list"]')
    const items = list.locator('[data-testid="suggestion-item"]')

    // First item should be selected by default
    await expect(items.first()).toHaveAttribute('aria-selected', 'true')

    // ArrowDown should move selection to second item
    await page.keyboard.press('ArrowDown')
    await expect(items.nth(1)).toHaveAttribute('aria-selected', 'true')
    await expect(items.first()).toHaveAttribute('aria-selected', 'false')
  })

  // -------------------------------------------------------------------------
  // Pick key → type value → blur commits the property
  // -------------------------------------------------------------------------
  test('typing a value after a picked key commits the property on blur (#2675)', async ({
    page,
  }) => {
    // A property line must be a WHOLE line (the importer's line-level semantics),
    // so start a fresh empty block below the first one.
    const editor = await focusBlock(page)
    await editor.press('End')
    await editor.press('Enter')
    const editing = page.locator('[data-testid="sortable-block"]:has([data-testid="block-editor"])')
    await expect.poll(() => editing.getAttribute('data-block-id')).not.toBe(GS_1)
    const blockId = await editing.getAttribute('data-block-id')
    if (blockId === null) throw new Error('the new block has no id')

    // Pick `context` (a seeded free-text property) from the :: picker.
    await page.keyboard.type('::', { delay: 30 })
    const popup = page.locator('[data-testid="suggestion-popup"]')
    await expect(popup).toBeVisible()
    await page.keyboard.type('con', { delay: 30 })
    const list = page.locator('[data-testid="suggestion-list"]')
    await expect(
      list.locator('[data-testid="suggestion-item"]', { hasText: 'context' }),
    ).toBeVisible()
    await page.keyboard.press('Enter')
    await expect(popup).not.toBeVisible()

    // Type the value, then blur by clicking another block, which runs the
    // save-time `key:: value` parser on the one being left.
    await page.keyboard.type('home', { delay: 30 })
    await page.locator(`[data-testid="block-static"][data-block-id="${GS_1}"]`).click()

    // Stored before anything else could save it: reopening the page below
    // would flush a block still being edited.
    await expect.poll(() => storedProperties(page, blockId)).toEqual({ context: 'home' })

    // The chip renders after the properties re-fetch, and the property line
    // was stripped from the committed block text.
    await reopenPage(page, 'Getting Started')
    await expect(
      page
        .locator(`[data-testid="sortable-block"][data-block-id="${blockId}"]`)
        .getByTestId('property-chip'),
    ).toHaveText(['Context:home'])
    await expect(page.getByText('context:: home')).toHaveCount(0)
  })

  test('a picked key with NO value stays literal text and writes no property (#2675)', async ({
    page,
  }) => {
    const editor = await focusBlock(page)
    await editor.press('End')
    await editor.press('Enter')

    await page.keyboard.type('::', { delay: 30 })
    await expect(page.locator('[data-testid="suggestion-popup"]')).toBeVisible()
    await page.keyboard.type('con', { delay: 30 })
    await page.keyboard.press('Enter')

    // Blur immediately — the value was never typed. The backend rejects empty
    // property values, so the text must survive literally (nothing lost, no
    // property written).
    await page.keyboard.press('ArrowUp')

    await reopenPage(page, 'Getting Started')
    await expect(page.getByText('context::')).toBeVisible()
    // No chip carries a bare `context` value on the new block — the seeded
    // context chips (@office/@remote) live on OTHER pages' blocks, so the
    // Getting Started page shows no context chip at all.
    await expect(page.locator('[data-testid="property-chip"]', { hasText: 'context' })).toHaveCount(
      0,
    )
  })
})

// ===========================================================================
// Both pickers read the live blocks of the active space
// ===========================================================================

test.describe('Property pickers — the active space only @editor @search @spaces', () => {
  for (const mode of ['Blocks', 'Page'] as const) {
    test(`the :: picker leaves out a deleted block’s key and another space’s, in ${mode}`, async ({
      page,
    }) => {
      await waitForBoot(page)
      await seedThreeHolders(page)
      await openPage(page, 'Getting Started')
      if (mode === 'Blocks') {
        await focusBlock(page)
      } else {
        await page
          .getByRole('radiogroup', { name: 'Editing mode' })
          .getByRole('radio', { name: 'Page' })
          .click()
        await page.locator('[data-testid="page-mode-editor"] [data-page-block]').first().click()
      }
      await openPropertyPicker(page)
      await page.keyboard.type('zz', { delay: 30 })

      await expect(
        page.locator('[data-testid="suggestion-list"] [data-testid="suggestion-item"]'),
      ).toHaveText(['zzhere', 'zzmood', 'Create zz'])
    })

    test(`a property with fixed choices offers them after its colons, in ${mode}`, async ({
      page,
    }) => {
      await waitForBoot(page)
      await ipc(page, 'create_property_def', {
        key: 'zzstage',
        valueType: 'select',
        options: JSON.stringify(['to read', 'reading', 'read']),
        multiple: false,
        spaceId: SEED_IDS.SPACE_PERSONAL,
      })
      const { pageId, ids } = await seedPage(page, 'Choices', [
        [0, ''],
        [0, 'next'],
      ])
      await openPageByTitle(page, 'Choices')
      if (mode === 'Blocks') {
        await focusBlockById(page, ids[0] as string)
      } else {
        await modeSwitch(page, 'Page').click()
        await expect(page.locator(`${PAGE_EDITOR} [data-page-block]`)).toHaveCount(2)
        await caret(page, 0, 'end')
      }
      const rows = page.locator('[data-testid="suggestion-list"] [data-testid="suggestion-item"]')

      // The key from its own list, whose close leaves the next list announced; no block holds it yet.
      await page.keyboard.type('::zzsta', { delay: 30 })
      await expect(rows).toHaveText(['zzstage', 'Create zzsta'])
      await page.keyboard.press('Enter')
      await expect(rows).toHaveText(['to read', 'reading', 'read'])
      const editor = page.locator('.ProseMirror-focused')
      await expect(editor).toHaveAttribute('role', 'combobox')
      await expect(editor).toHaveAttribute('aria-controls', /./)

      // The whole value in other letters first, then the one it begins.
      await page.keyboard.type('READ', { delay: 30 })
      await expect(rows).toHaveText(['read', 'reading', 'to read'])
      await page.keyboard.type('i', { delay: 30 })
      await expect(rows).toHaveText(['reading'])
      await page.keyboard.press('Enter')
      await expect(rows).toHaveCount(0)
      await page.keyboard.press('ArrowDown')

      await expect
        .poll(async () => (await storedProperties(page, ids[0] as string))['zzstage'])
        .toBe('reading')

      // Escape closes the list and leaves the caret in the line, where the value is typed on.
      await page.keyboard.press('End')
      await page.keyboard.press('Shift+Enter')
      await page.keyboard.type('zzstage:: ', { delay: 30 })
      await expect(rows).toHaveCount(3)
      await page.keyboard.press('Escape')
      await expect(rows).toHaveCount(0)
      await page.keyboard.type('to read')
      await page.keyboard.press('ArrowUp')
      await page.keyboard.press('ArrowUp')
      await expect
        .poll(async () => (await storedProperties(page, ids[1] as string))['zzstage'])
        .toBe('to read')
      await expect
        .poll(async () => (await backendBlocks(page, pageId)).map(({ text }) => text))
        .toEqual(['', 'next'])
    })
  }

  test('the search value autocomplete leaves out a deleted block’s value and another space’s', async ({
    page,
  }) => {
    const input = await openSearchView(page)
    await seedThreeHolders(page)
    await input.click()
    await input.fill('prop:zzmood=')

    await expect(
      page.getByTestId('autocomplete-popover').locator('[data-testid^="autocomplete-item-"]'),
    ).toHaveText(['calm'])
  })
})
