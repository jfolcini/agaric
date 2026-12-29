// @real-backend
import type { Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  activeAlertDialog,
  activeMenu,
  activePopover,
  activeSheet,
  chooseSelectOption,
  clearConsoleErrors,
  expect,
  focusBlock,
  getConsoleErrors,
  ipc,
  navigateToView,
  openPage,
  openPagePropertiesFromMenu,
  openPropertySheet,
  openSettingsTab,
  reopenPage,
  switchToSpace,
  test,
  waitForBoot,
} from './helpers'

/**
 * E2E tests for the properties system.
 *
 * Covers:
 *  1. Property chips visible on blocks that have properties
 *  2. Property drawer shows correct values for a block
 *  3. Setting a new property on a block via the drawer
 *  4. Deleting a property from a block via the drawer
 *  5. Property definitions view (browse/create/delete definitions)
 *
 * Seed data (`src/lib/tauri-mock/seed.ts`):
 *   PAGE_MEETINGS ("Meetings") — 2 child blocks:
 *     BLOCK_MTG_1: "Weekly standup notes"  — context: @office, project: alpha
 *     BLOCK_MTG_2: "Design review feedback" — context: @remote, project: beta
 *   Property definitions:
 *     context (text), project (select: alpha, beta, gamma)
 */

const QUICK_NOTES = SEED_IDS.PAGE_QUICK_NOTES

function storedDefinition(page: Page, key: string): Promise<unknown> {
  return ipc(page, 'get_property_def', { spaceId: SEED_IDS.SPACE_PERSONAL, key })
}

// ===========================================================================
// 1. Property chips visible on blocks
// ===========================================================================

test.describe('Property chips on blocks @editor', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('Meetings page blocks show property chips', async ({ page }) => {
    await openPage(page, 'Meetings')

    // Both meeting blocks should be visible
    const blocks = page.locator('[data-testid="sortable-block"]')
    await expect(blocks).toHaveCount(2, { timeout: 5000 })

    // First block (Weekly standup notes) should have property chips
    const firstBlock = blocks.first()
    await expect(firstBlock).toContainText('Weekly standup notes')
    // Exact text: a text (context) and a select (project) value show as
    // stored, not as an unresolved `[[…]]` link.
    await expect(firstBlock.locator('[data-testid="property-chip"]')).toHaveText([
      'Context:@office',
      'Project:alpha',
    ])
  })

  test('second meeting block shows its own property values', async ({ page }) => {
    await openPage(page, 'Meetings')

    const secondBlock = page.locator('[data-testid="sortable-block"]').nth(1)
    await expect(secondBlock).toContainText('Design review feedback')

    await expect(secondBlock.locator('[data-testid="property-chip"]')).toHaveText([
      'Context:@remote',
      'Project:beta',
    ])
  })
})

// ===========================================================================
// 2. Property drawer shows block properties
// ===========================================================================

test.describe('Property drawer @editor', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('opening property drawer via context menu shows correct properties', async ({ page }) => {
    await openPage(page, 'Meetings')

    // Right-click the first block to open context menu
    const firstBlock = page.locator('[data-testid="sortable-block"]').first()
    await expect(firstBlock).toBeVisible()
    await firstBlock.click({ button: 'right' })

    // Scope to the active `role="menu"` so stale context-menu DOM
    // from a previous test (which lives in `document.body` after it closes
    // and may briefly coexist with the fresh menu) can't match first.
    const menu = activeMenu(page)
    await expect(menu).toBeVisible()
    await menu.locator('[role="menuitem"]', { hasText: 'Properties' }).click()

    // The property drawer is a Radix Sheet; scope to the active
    // sheet-content so stale Sheet portals from previous tests can't match.
    const sheet = activeSheet(page)
    await expect(sheet.getByText('Block properties')).toBeVisible()

    // Verify both properties are listed: context and project
    await expect(sheet.getByText('context', { exact: true })).toBeVisible()
    await expect(sheet.getByText('Project', { exact: true })).toBeVisible()
  })

  test('property drawer shows editable input with current values', async ({ page }) => {
    await openPage(page, 'Meetings')

    // Open the property drawer for the first meeting block
    const firstBlock = page.locator('[data-testid="sortable-block"]').first()
    await firstBlock.click({ button: 'right' })
    const menu = activeMenu(page)
    await expect(menu).toBeVisible()
    await menu.locator('[role="menuitem"]', { hasText: 'Properties' }).click()

    const sheet = activeSheet(page)
    await expect(sheet.getByText('Block properties')).toBeVisible()

    // The drawer shows a text field for a text and a list of its options for a select
    // context = "@office", project = "alpha".
    // Use per-key data-testids (set in BlockPropertyDrawer) for stable
    // selection — the raw class name was brittle and drifted when the
    // wrapping div (not the input itself) owned `flex-1`.
    const contextInput = sheet.locator('input[data-testid="property-value-input-context"]')
    const projectInput = sheet.getByRole('combobox', { name: 'project value' })
    await expect(contextInput).toBeVisible()
    await expect(projectInput).toBeVisible()

    // Verify input values match seed data
    await expect(contextInput).toHaveValue('@office')
    await expect(projectInput).toHaveText('alpha')
  })
})

// ===========================================================================
// 3. Set a new property on a block
// ===========================================================================

test.describe('Set property via drawer @editor', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('adding a property from definitions appears in the drawer', async ({ page }) => {
    await openPage(page, 'Getting Started')

    // Right-click the first block and open properties
    const firstBlock = page.locator('[data-testid="sortable-block"]').first()
    await firstBlock.click({ button: 'right' })
    const menu = activeMenu(page)
    await expect(menu).toBeVisible()
    await menu.locator('[role="menuitem"]', { hasText: 'Properties' }).click()

    const sheet = activeSheet(page)
    await expect(sheet.getByText('Block properties')).toBeVisible()

    // Should show "No properties set" initially for GS_1
    await expect(sheet.getByText('No properties set')).toBeVisible()

    // Click the "Add property" button to open the popover (scoped to the Sheet)
    await sheet.getByRole('button', { name: 'Add property' }).click()

    // The definition picker is a Radix Popover separate from the
    // Sheet; scope to the active popover-content so stale popover DOM
    // cannot match the same label text.
    const popover = activePopover(page)
    await expect(popover.getByText('context')).toBeVisible()
    await expect(popover.getByText('project')).toBeVisible()

    // Select "context" definition
    await popover.getByText('context').click()

    // An input field should appear for the newly-added property value.
    // Target the data-testid (set in BlockPropertyDrawer) rather than a
    // placeholder that was never rendered for text-type properties.
    const valueInput = sheet.locator('input[data-testid="property-value-input-context"]')
    await expect(valueInput).toBeVisible()
    await valueInput.fill('@home')

    // Commit the value. The drawer has no dedicated Save button — pressing
    // Enter triggers the input's onKeyDown→blur handler in PropertyField,
    // which calls onSave and persists via setProperty.
    await valueInput.press('Enter')

    // The "No properties set" message should disappear
    await expect(sheet.getByText('No properties set')).not.toBeVisible()

    // The new property should now appear in the drawer
    await expect(sheet.getByText('context', { exact: true })).toBeVisible()
  })
})

test.describe('Properties the drawer creates and leaves out @editor @pages', () => {
  const BLOCK = SEED_IDS.BLOCK_GS_1

  async function openDrawer(page: Page) {
    await page
      .locator(`[data-testid="sortable-block"][data-block-id="${BLOCK}"]`)
      .click({ button: 'right' })
    await activeMenu(page)
      .getByRole('menuitem', { name: /^Properties/ })
      .click()
    const sheet = activeSheet(page)
    await expect(sheet.getByText('Block properties')).toBeVisible()
    return sheet
  }

  test('a property with a new name is created from a block, and its value is kept', async ({
    page,
  }) => {
    await waitForBoot(page)
    await openPage(page, 'Getting Started')
    let sheet = await openDrawer(page)
    await sheet.getByRole('button', { name: 'Add property', exact: true }).click()
    const picker = activePopover(page)
    await picker.getByLabel('Search definitions').fill('mileage')
    await picker.getByRole('button', { name: /^Create "mileage"/ }).click()
    await chooseSelectOption(page, 'Value type', 'number')
    await picker.getByRole('button', { name: 'Create definition', exact: true }).click()

    const field = sheet.getByTestId('property-value-input-mileage')
    await field.fill('42')
    await field.press('Enter')
    await expect
      .poll(async () => {
        const row = await ipc<{ value_num: number | null } | null>(page, 'get_property', {
          blockId: BLOCK,
          key: 'mileage',
        })
        return row?.value_num
      })
      .toBe(42)
    expect(await storedDefinition(page, 'mileage')).toMatchObject({ value_type: 'number' })
    await sheet.getByRole('button', { name: 'Close', exact: true }).click()

    await reopenPage(page, 'Getting Started')
    sheet = await openDrawer(page)
    await expect(sheet.getByTestId('property-value-input-mileage')).toHaveValue('42')
  })

  test("a bookmark and a list's style are not properties the user sees", async ({ page }) => {
    await waitForBoot(page)
    for (const [blockId, key, value] of [
      [QUICK_NOTES, 'bookmark', { value_num: 1 }],
      [BLOCK, 'listStyle', { value_text: 'bullet' }],
    ] as const) {
      await ipc(page, 'set_property', { blockId, key, value })
    }

    await openPage(page, 'Getting Started')
    const sheet = await openDrawer(page)
    await expect(sheet.getByText('No properties set')).toBeVisible()
    await sheet.getByRole('button', { name: 'Close', exact: true }).click()

    await openPage(page, 'Quick Notes')
    const dialog = await openPagePropertiesFromMenu(page)
    await expect(dialog.getByRole('button', { name: 'Add property' })).toBeVisible()
    await expect(dialog.getByText('bookmark', { exact: false })).toHaveCount(0)
    await expect(
      page.getByRole('button', { name: /^Properties \d+$/, includeHidden: true }),
    ).toHaveCount(0)
  })
})

// ===========================================================================
// 4. Delete a property from a block
// ===========================================================================

test.describe('Delete property via drawer @editor', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('deleting a property removes it from the drawer', async ({ page }) => {
    await openPage(page, 'Meetings')

    // Open the property drawer for the first meeting block (has context + project)
    const firstBlock = page.locator('[data-testid="sortable-block"]').first()
    await firstBlock.click({ button: 'right' })
    const menu = activeMenu(page)
    await expect(menu).toBeVisible()
    await menu.locator('[role="menuitem"]', { hasText: 'Properties' }).click()
    const sheet = activeSheet(page)
    await expect(sheet.getByText('Block properties')).toBeVisible()

    // Both properties should be visible
    await expect(sheet.getByText('context', { exact: true })).toBeVisible()
    await expect(sheet.getByText('Project', { exact: true })).toBeVisible()

    // Click the delete (X) button for the first property
    const deleteButtons = sheet.locator('button[aria-label^="Delete property "]')
    await expect(deleteButtons.first()).toBeVisible()
    await deleteButtons.first().click()

    // The "context" property should disappear from the drawer
    // (project should remain)
    await expect(sheet.getByText('context', { exact: true })).not.toBeVisible()
    await expect(sheet.getByText('Project', { exact: true })).toBeVisible()
  })
})

// ===========================================================================
// 5. Property definitions view (browse, create, delete)
// ===========================================================================

test.describe('Property definitions view @editor', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('Properties sidebar shows seed property definitions', async ({ page }) => {
    // Navigate to Properties view via sidebar
    // Properties live under Settings → Properties tab (the old sidebar
    // Properties item was merged into Settings).
    await page
      .locator('[data-slot="sidebar"]')
      .getByRole('button', { name: 'Settings', exact: true })
      .click()
    await page.getByRole('tab', { name: 'Properties' }).click()

    await expect(
      page.locator('[data-testid="settings-panel-properties"]').getByLabel('Search properties...'),
    ).toBeVisible()

    // Seed definitions: context (text) and project (select) — scope to
    // the settings panel so the sidebar's own <ul><li> menu doesn't match.
    const settingsPanel = page.locator('[data-testid="settings-panel-properties"]')
    await expect(settingsPanel.locator('li', { hasText: 'context' })).toBeVisible()
    await expect(settingsPanel.locator('li', { hasText: 'project' })).toBeVisible()
    await expect(settingsPanel.locator('li', { hasText: 'context' })).toContainText('text')
    await expect(settingsPanel.locator('li', { hasText: 'project' })).toContainText('select')
  })

  test('search filters property definitions by key', async ({ page }) => {
    // Properties live under Settings → Properties tab (the old sidebar
    // Properties item was merged into Settings).
    await page
      .locator('[data-slot="sidebar"]')
      .getByRole('button', { name: 'Settings', exact: true })
      .click()
    await page.getByRole('tab', { name: 'Properties' }).click()
    await expect(
      page.locator('[data-testid="settings-panel-properties"]').getByLabel('Search properties...'),
    ).toBeVisible()

    // Type into the search input
    const settingsPanel = page.locator('[data-testid="settings-panel-properties"]')
    const searchInput = settingsPanel.getByLabel('Search properties...')
    await searchInput.fill('proj')

    // Only "project" should remain visible, "context" should be filtered out
    await expect(settingsPanel.getByText('project')).toBeVisible()

    // The definitions list should only contain the project definition
    const defItems = settingsPanel.locator('ul > li')
    await expect(defItems).toHaveCount(1)
  })

  test('creating a new property definition adds it to the list', async ({ page }) => {
    // Properties live under Settings → Properties tab (the old sidebar
    // Properties item was merged into Settings).
    await page
      .locator('[data-slot="sidebar"]')
      .getByRole('button', { name: 'Settings', exact: true })
      .click()
    await page.getByRole('tab', { name: 'Properties' }).click()
    await expect(
      page.locator('[data-testid="settings-panel-properties"]').getByLabel('Search properties...'),
    ).toBeVisible()

    // Fill in the create form (scoped to the settings panel so the sidebar's
    // "New page" button / other UI doesn't confuse the locator).
    const settingsPanel = page.locator('[data-testid="settings-panel-properties"]')
    const keyInput = settingsPanel.getByLabel('Property key')
    await keyInput.fill('mood')

    // Select "text" type (default)
    await settingsPanel.getByRole('button', { name: 'Create' }).click()

    // New definition should appear in the list
    await expect(settingsPanel.locator('ul li', { hasText: 'mood' })).toBeVisible()
  })

  // The backend refuses a select definition without options.
  test('creating a select definition asks for its options', async ({ page }) => {
    await page
      .locator('[data-slot="sidebar"]')
      .getByRole('button', { name: 'Settings', exact: true })
      .click()
    await page.getByRole('tab', { name: 'Properties' }).click()

    const settingsPanel = page.locator('[data-testid="settings-panel-properties"]')
    await settingsPanel.getByLabel('Property key').fill('size')
    await settingsPanel.getByRole('combobox', { name: 'Type' }).click()
    await page.getByRole('option', { name: 'select', exact: true }).click()
    const create = settingsPanel.getByRole('button', { name: 'Create' })
    await expect(create).toBeDisabled()

    await settingsPanel
      .getByRole('textbox', { name: 'Options, comma-separated', exact: true })
      .fill('small, large')
    await create.click()

    await expect(settingsPanel.locator('ul > li', { hasText: 'Size' })).toContainText('select')
    expect(await storedDefinition(page, 'size')).toMatchObject({
      value_type: 'select',
      options: '["small","large"]',
    })
  })

  // The type Select's default `w-full` used to take the whole row and squeeze
  // the key input to ~24px, too narrow to show its placeholder.
  test('the create row gives the key input more room than the type select', async ({ page }) => {
    await page
      .locator('[data-slot="sidebar"]')
      .getByRole('button', { name: 'Settings', exact: true })
      .click()
    await page.getByRole('tab', { name: 'Properties' }).click()

    const settingsPanel = page.locator('[data-testid="settings-panel-properties"]')
    const keyBox = await settingsPanel.getByLabel('Property key').boundingBox()
    const typeBox = await settingsPanel.getByRole('combobox', { name: 'Type' }).boundingBox()
    expect(keyBox?.width ?? 0).toBeGreaterThan(typeBox?.width ?? 0)
  })

  test('deleting a property definition with confirmation removes it', async ({ page }) => {
    // Properties live under Settings → Properties tab (the old sidebar
    // Properties item was merged into Settings).
    await page
      .locator('[data-slot="sidebar"]')
      .getByRole('button', { name: 'Settings', exact: true })
      .click()
    await page.getByRole('tab', { name: 'Properties' }).click()
    await expect(
      page.locator('[data-testid="settings-panel-properties"]').getByLabel('Search properties...'),
    ).toBeVisible()

    const settingsPanel = page.locator('[data-testid="settings-panel-properties"]')

    // Deletes `reviewer`, the seeded definition no block uses.
    // `delete_property_def` refuses a key that any `block_properties` row still
    // references, and both `context` and `project` are carried by seeded
    // blocks. This spec used to delete `context` and passed only because the
    // mock had no such guard; against the real backend that flow refuses.
    const sheet = await openPropertySheet(page, 'reviewer')
    await sheet.getByRole('button', { name: 'Delete property', exact: true }).click()

    // The confirmation is a Radix AlertDialog; scope to the
    // active alert-dialog-content so a stale AlertDialog from a previous
    // test can't match.
    const confirm = activeAlertDialog(page)
    await expect(confirm.getByText(/^Delete the property “.+”\?$/)).toBeVisible()

    // Confirm deletion
    await confirm.getByRole('button', { name: 'Delete property', exact: true }).click()

    // "reviewer" should no longer be in the list
    await expect(settingsPanel.locator('ul > li', { hasText: 'reviewer' })).not.toBeVisible()

    // the in-use definitions are untouched
    await expect(page.locator('ul > li', { hasText: 'project' })).toBeVisible()
    await expect(page.locator('ul > li', { hasText: 'context' })).toBeVisible()
  })

  test('creating a select definition from a page asks for its options', async ({ page }) => {
    await openPage(page, 'Quick Notes')
    const properties = await openPagePropertiesFromMenu(page)
    await properties.getByRole('button', { name: 'Add property', exact: true }).click()
    const picker = activePopover(page)
    await picker.getByRole('textbox', { name: 'Search definitions' }).fill('size')
    await picker.getByRole('button', { name: /^Create "size"/ }).click()
    await picker.getByRole('combobox', { name: 'Value type' }).click()
    await page.getByRole('option', { name: 'select', exact: true }).click()
    const create = picker.getByRole('button', { name: 'Create definition', exact: true })
    await expect(create).toBeDisabled()

    await picker
      .getByRole('textbox', { name: 'Options, comma-separated', exact: true })
      .fill('small, large')
    await create.click()
    await expect
      .poll(() => storedDefinition(page, 'size'))
      .toMatchObject({ value_type: 'select', options: '["small","large"]' })

    // The new property takes one of those options as its value.
    await page.getByRole('combobox', { name: 'size value', exact: true }).click()
    await page.getByRole('option', { name: 'large', exact: true }).click()
    await expect
      .poll(async () => {
        const rows = await ipc<Array<{ key: string; value_text: string | null }>>(
          page,
          'get_properties',
          { blockId: QUICK_NOTES },
        )
        return Object.fromEntries(rows.map((row) => [row.key, row.value_text]))
      })
      .toEqual({ size: 'large' })
  })

  test("a select property's sheet shows its options", async ({ page }) => {
    // Properties live under Settings → Properties tab (the old sidebar
    // Properties item was merged into Settings).
    await page
      .locator('[data-slot="sidebar"]')
      .getByRole('button', { name: 'Settings', exact: true })
      .click()
    await page.getByRole('tab', { name: 'Properties' }).click()
    await expect(
      page.locator('[data-testid="settings-panel-properties"]').getByLabel('Search properties...'),
    ).toBeVisible()

    // The "project" definition (type: select) lists its options in its sheet.
    const sheet = await openPropertySheet(page, 'project')
    await expect(sheet.getByRole('button', { name: 'Rename option alpha' })).toBeVisible()
  })

  // Built-in definitions are fixed: a lock, and no edit or delete.
  test('built-in definitions show a lock and offer no action', async ({ page }) => {
    await page
      .locator('[data-slot="sidebar"]')
      .getByRole('button', { name: 'Settings', exact: true })
      .click()
    await page.getByRole('tab', { name: 'Properties' }).click()

    const settingsPanel = page.locator('[data-testid="settings-panel-properties"]')
    await expect(settingsPanel.getByTestId('builtin-lock-priority')).toHaveCount(0)
    await settingsPanel.getByRole('button', { name: 'Built-in properties' }).click()
    for (const key of ['priority', 'todo_state', 'repeat']) {
      await expect(settingsPanel.getByTestId(`builtin-lock-${key}`)).toBeVisible()
      // `has` resolves inside each row, so it is rooted at the page.
      const row = settingsPanel
        .locator('ul > li')
        .filter({ has: page.getByTestId(`builtin-lock-${key}`) })
      await expect(row).toHaveCount(1)
      await expect(row.getByRole('button', { name: /^Edit property / })).toHaveCount(0)
    }
    const projectRow = settingsPanel.locator('ul > li', { hasText: 'project' })
    await expect(projectRow.getByTestId('builtin-lock-project')).toHaveCount(0)

    const refusal = await page.evaluate(async (spaceId) => {
      try {
        await (
          window as unknown as {
            __TAURI_INTERNALS__: { invoke: (c: string, a?: unknown) => Promise<unknown> }
          }
        ).__TAURI_INTERNALS__.invoke('update_property_def_options', {
          spaceId,
          key: 'priority',
          options: '["P0","1","2","3"]',
        })
        return null
      } catch (err) {
        const e = err as { kind?: string; code?: string }
        return { kind: e.kind, code: e.code }
      }
    }, SEED_IDS.SPACE_PERSONAL)
    expect(refusal).toEqual({ kind: 'validation', code: 'BuiltinPropertyLocked' })
    await expect
      .poll(() => storedDefinition(page, 'priority'))
      .toMatchObject({ options: '["1","2","3"]', builtin: true })
  })
})

// ===========================================================================
// 6. Definitions are per space
// ===========================================================================

test.describe('Per-space property definitions @editor @spaces @settings', () => {
  const DEFINITIONS_IN = 'Definitions in'

  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  async function openPropertiesSettings(page: Page) {
    await navigateToView(page, 'Settings')
    await openSettingsTab(page, 'Properties')
    const panel = page.getByTestId('settings-panel-properties')
    await expect(panel.getByRole('combobox', { name: DEFINITIONS_IN })).toBeVisible()
    return panel
  }

  test("the selector lists the picked space's definitions", async ({ page }) => {
    const panel = await openPropertiesSettings(page)
    const row = (key: string) => panel.locator('ul > li', { hasText: key })

    // The active space, Personal, is the default.
    await expect(panel.getByRole('combobox', { name: DEFINITIONS_IN })).toHaveText('Personal')
    await expect(row('context')).toBeVisible()

    await chooseSelectOption(page, DEFINITIONS_IN, 'Work')
    await expect(row('status')).toContainText('select')
    await expect(row('context')).toHaveCount(0)

    await chooseSelectOption(page, DEFINITIONS_IN, 'Personal')
    await expect(row('context')).toBeVisible()
  })

  /** A page `title` in `spaceId` holding one block `anchor`; returns that block's id. */
  async function seedAnchor(page: Page, spaceId: string, title: string, anchor: string) {
    const pageId = await ipc<string>(page, 'create_page_in_space', {
      parentId: null,
      content: title,
      spaceId,
    })
    const { blocks } = await ipc<{ blocks: Array<{ id: string }> }>(page, 'create_blocks_batch', {
      specs: [{ blockType: 'content', content: anchor, parentId: pageId, position: null }],
    })
    return blocks[0]?.id ?? ''
  }

  /** On the open page, make `size:: <value>` the first block's only text, and leave it. */
  async function typeSizeLine(page: Page, value: string): Promise<void> {
    await focusBlock(page)
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.type(`size:: ${value}`, { delay: 30 })
    await page.keyboard.press('Escape')
  }

  async function stored(page: Page, blockId: string) {
    const { content } = await ipc<{ content: string }>(page, 'get_block', { blockId })
    const rows = await ipc<Array<{ key: string; value_text: string | null }>>(
      page,
      'get_properties',
      { blockId },
    )
    return { content, size: rows.find((row) => row.key === 'size')?.value_text ?? null }
  }

  // The two spaces are each other's control: Work shows the line is read and stored when
  // its type admits it, so Personal's kept text is not a parser that never ran.
  test('reads one key by each space’s own type (#5841)', async ({ page }) => {
    for (const [spaceId, valueType] of [
      [SEED_IDS.SPACE_PERSONAL, 'number'],
      [SEED_IDS.SPACE_WORK, 'text'],
    ] as const) {
      await ipc(page, 'create_property_def', { spaceId, key: 'size', valueType, options: null })
    }
    const inWork = await seedAnchor(page, SEED_IDS.SPACE_WORK, 'Size work', 'work anchor')
    const inPersonal = await seedAnchor(page, SEED_IDS.SPACE_PERSONAL, 'Size home', 'home anchor')

    await switchToSpace(page, 'Work')
    await openPage(page, 'Size work')
    await typeSizeLine(page, 'plum')
    await expect.poll(() => stored(page, inWork)).toEqual({ content: '', size: 'plum' })

    await switchToSpace(page, 'Personal')
    await openPage(page, 'Size home')
    await typeSizeLine(page, 'plum')
    await expect(
      page.locator('[data-sonner-toast]').filter({ hasText: 'size:: plum' }),
    ).toBeVisible()
    await expect
      .poll(() => stored(page, inPersonal))
      .toEqual({ content: 'size:: plum', size: null })

    await reopenPage(page, 'Size home')
    await expect(page.getByTestId('block-static')).toHaveText(['size:: plum'])
    await switchToSpace(page, 'Work')
    await reopenPage(page, 'Size work')
    await expect(
      page.locator('[data-testid="property-chip"][aria-label="Size: plum"]'),
    ).toBeVisible()
  })

  test('copies a definition to another space, where it stays', async ({ page }) => {
    await openPropertiesSettings(page)
    const sheet = await openPropertySheet(page, 'project')
    await sheet.getByRole('button', { name: 'Copy to another space…' }).click()
    await activePopover(page).getByRole('button', { name: 'Work', exact: true }).click()
    await expect(page.getByText('Copied project to Work')).toBeVisible()
    // The copied property's sheet stays open; close it to leave the view.
    await sheet.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(sheet).toBeHidden()

    // Leave the view and come back: the copy is in Work's stored definitions.
    await navigateToView(page, 'Journal')
    const panel = await openPropertiesSettings(page)
    await chooseSelectOption(page, DEFINITIONS_IN, 'Work')
    await expect(panel.locator('ul > li', { hasText: 'project' })).toContainText('select')
  })
})

// ===========================================================================
// 7. How many live blocks use each definition
// ===========================================================================

test.describe('Property definitions view usage count @editor @settings', () => {
  const MTG_1 = SEED_IDS.BLOCK_MTG_1
  const MTG_2 = SEED_IDS.BLOCK_MTG_2

  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  async function openPropertiesSettings(page: Page) {
    await navigateToView(page, 'Settings')
    await openSettingsTab(page, 'Properties')
    return page.getByTestId('settings-panel-properties')
  }

  test('counts live uses, and a trashed one still blocks the delete', async ({ page }) => {
    let panel = await openPropertiesSettings(page)
    await panel.getByLabel('Property key').fill('stage')
    await panel.getByRole('button', { name: 'Create', exact: true }).click()
    await expect(panel.getByTestId('property-usage-stage')).toHaveText('0 uses')

    for (const blockId of [MTG_1, MTG_2]) {
      await ipc(page, 'set_property', { blockId, key: 'stage', value: { value_text: 'draft' } })
    }
    await navigateToView(page, 'Journal')
    panel = await openPropertiesSettings(page)
    await expect(panel.getByTestId('property-usage-stage')).toHaveText('2 uses')

    await ipc(page, 'delete_block', { blockId: MTG_1 })
    await navigateToView(page, 'Journal')
    panel = await openPropertiesSettings(page)
    await expect(panel.getByTestId('property-usage-stage')).toHaveText('1 use')

    await (
      await openPropertySheet(page, 'stage')
    )
      .getByRole('button', { name: 'Delete property', exact: true })
      .click()
    await activeAlertDialog(page)
      .getByRole('button', { name: 'Delete property', exact: true })
      .click()
    await expect(
      page.getByText(
        /^Can't delete 'stage': 2 block\(s\) still use it\. .* Blocks in the Trash count too/,
      ),
    ).toBeVisible()
    // The refusal is a deliberate `logger.error`; take it out of the global console gate.
    expect(getConsoleErrors(page).some((error) => error.includes('property.errorDelete'))).toBe(
      true,
    )
    clearConsoleErrors(page)
    await navigateToView(page, 'Journal')
    panel = await openPropertiesSettings(page)
    await expect(panel.getByTestId('property-usage-stage')).toHaveText('1 use')
  })
})

// ===========================================================================
// 8. Date and URL definitions, and a select's option order
// ===========================================================================

test.describe('Property definitions made and edited in Settings @settings @editor', () => {
  const MTG_1 = SEED_IDS.BLOCK_MTG_1

  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  async function openPropertiesSettings(page: Page) {
    await navigateToView(page, 'Settings')
    await openSettingsTab(page, 'Properties')
    return page.getByTestId('settings-panel-properties')
  }

  async function storedOptions(page: Page, key: string): Promise<unknown> {
    const def = await ipc<{ options: string | null }>(page, 'get_property_def', {
      spaceId: SEED_IDS.SPACE_PERSONAL,
      key,
    })
    return def.options === null ? null : JSON.parse(def.options)
  }

  function heldValue(page: Page, blockId: string, key: string) {
    return ipc<{ value_text: string | null; value_date: string | null } | null>(
      page,
      'get_property',
      { blockId, key },
    )
  }

  test("a date and a url definition are offered in a page's Properties with their editors", async ({
    page,
  }) => {
    let panel = await openPropertiesSettings(page)
    for (const [key, type] of [
      ['launch', 'date'],
      ['homepage', 'url'],
    ] as const) {
      const keyField = panel.getByRole('textbox', { name: 'Property key' })
      await keyField.fill(key)
      await chooseSelectOption(page, 'Type', type)
      await panel.getByRole('button', { name: 'Create', exact: true }).click()
      // The form resets once the create returns; a fill before then is wiped.
      await expect(keyField).toHaveValue('')
    }
    const typeOf = (name: string) =>
      panel.locator('ul > li', { hasText: name }).getByText(/^(text|date|url)$/)
    await expect(typeOf('Launch')).toHaveText('date')
    await expect(typeOf('Homepage')).toHaveText('url')

    await navigateToView(page, 'Journal')
    panel = await openPropertiesSettings(page)
    await expect(typeOf('Launch')).toHaveText('date')
    await expect(typeOf('Homepage')).toHaveText('url')

    await openPage(page, 'Quick Notes')
    const properties = await openPagePropertiesFromMenu(page)
    const add = async (name: string) => {
      await properties.getByRole('button', { name: 'Add property', exact: true }).click()
      await activePopover(page).getByRole('button', { name, exact: true }).click()
    }
    await add('Launch date')
    await page.getByRole('button', { name: 'launch value', exact: true }).click()
    await activePopover(page).getByRole('textbox', { name: 'Type a date' }).fill('2026-11-14')
    await page.keyboard.press('Enter')
    await expect
      .poll(async () => (await heldValue(page, QUICK_NOTES, 'launch'))?.value_date)
      .toBe('2026-11-14')

    await add('Homepage url')
    const url = page.getByRole('textbox', { name: 'homepage value', exact: true })
    await url.fill('https://example.com')
    await url.press('Enter')
    await expect
      .poll(async () => (await heldValue(page, QUICK_NOTES, 'homepage'))?.value_text)
      .toBe('https://example.com')
  })

  test("a select's options move up and down in its sheet; Cancel and Cancel rename write nothing", async ({
    page,
  }) => {
    await openPropertiesSettings(page)
    let sheet = await openPropertySheet(page, 'project')
    const move = (option: string, way: 'up' | 'down') =>
      sheet.getByRole('button', { name: `Move option ${option} ${way}`, exact: true }).click()
    await move('gamma', 'up')
    await move('alpha', 'down')
    await sheet.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(sheet).toBeHidden()
    expect(await storedOptions(page, 'project')).toEqual(['alpha', 'beta', 'gamma'])

    sheet = await openPropertySheet(page, 'project')
    await sheet.getByRole('button', { name: 'Rename option beta', exact: true }).click()
    await sheet.getByRole('textbox', { name: 'New name for beta', exact: true }).fill('bravo')
    await sheet.getByRole('button', { name: 'Cancel rename', exact: true }).click()
    await expect(
      sheet.getByRole('button', { name: 'Rename option beta', exact: true }),
    ).toBeVisible()
    expect(await storedOptions(page, 'project')).toEqual(['alpha', 'beta', 'gamma'])

    await move('gamma', 'up')
    await move('alpha', 'down')
    await sheet.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(sheet).toBeHidden()
    await expect.poll(() => storedOptions(page, 'project')).toEqual(['gamma', 'alpha', 'beta'])

    await openPage(page, 'Meetings')
    await page
      .locator(`[data-testid="sortable-block"][data-block-id="${MTG_1}"]`)
      .getByRole('button', { name: 'Project: alpha', exact: true })
      .click()
    await expect(
      page.getByRole('listbox', { name: 'Edit property' }).getByRole('option'),
    ).toHaveText(['gamma', 'alpha', 'beta'])
  })
})
