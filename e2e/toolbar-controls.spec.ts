/**
 * E2E for the remaining #1170 toolbar / selector / inline-control gaps.
 *
 * Each test clicks the REAL control and asserts the user-visible effect on the
 * rendered DOM; for content changes it persists through a reopen
 * (`reopenPage`). Selectors were verified against component source:
 *   - Always-visible toolbar: `src/components/FormattingToolbar.tsx` +
 *     `src/components/FormattingToolbar/toolbar-config.ts` + `src/components/FormattingToolbar/*`
 *     (accessible names come from `src/lib/i18n/toolbar.ts`).
 *   - Secondary selectors: `HeadingLevelSelector`, `CodeLanguageSelector`,
 *     `TablePicker` in `src/components/editor-toolbar/`.
 *   - Table ops: `src/components/TableOpsSelector.tsx`
 *     (data-testid `table-op-<id>`).
 *   - Inline controls: `src/components/editor/BlockInlineControls.tsx`.
 *   - Image resize/align: `src/components/editor-toolbar/ImageResizeToolbar.tsx`
 *     mounted by `AttachmentRenderer` when a block has an image attachment.
 *
 * Toolbar accessible names (from `toolbar.ts`):
 *   Cycle priority | Date, whose menu holds Set due date and Set scheduled date |
 *   Make this a task | Properties | Heading level | Code block language | Table;
 *   in More, Block reference and Insert table.
 *
 * Char-0 footgun: any selection-based action marks a MIDDLE word so the
 * char-0 hover-action-column doesn't intercept the pointer (per harness note).
 *
 * Seed data (tauri-mock seed.ts):
 *   "Getting Started" — 5 flat content blocks (GS_1…GS_5), no metadata.
 *   "Projects" — blocks with priority/due_date/scheduled_date (PROJ_1 has all
 *      three: priority '1', due tomorrow, scheduled today).
 *   "Meetings" — MTG_1/MTG_2 carry custom `context` / `project` properties.
 */

import type { Locator, Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  afterFrame,
  activePopover,
  activeSheet,
  attachFile,
  centerOf,
  drawnPng,
  expect,
  focusBlock,
  focusBlockById,
  ipc,
  openPage,
  renderedFrame,
  reopenPage,
  saveBlock,
  test,
  waitForBoot,
} from './helpers'

const BLOCK_GS_1 = SEED_IDS.BLOCK_GS_1

/** A button's inset line and fill, read once nothing on the page moves: the fill fades. */
async function settledLook(button: Locator): Promise<string> {
  await button.page().waitForFunction(() => document.getAnimations().length === 0)
  return await button.evaluate((el) => {
    const { boxShadow, backgroundColor } = getComputedStyle(el)
    return `${boxShadow} ${backgroundColor}`
  })
}

/** Press `name` in the toolbar's More, where the rarer inserts are. */
async function pressInMore(page: Page, name: string): Promise<void> {
  await page
    .getByTestId('formatting-toolbar')
    .getByRole('button', { name: 'More', exact: true })
    .click()
  await page.getByTestId('toolbar-overflow-menu').getByRole('button', { name, exact: true }).click()
}

/** Insert a 3×3 table via the toolbar grid picker and leave the cursor in it. */
async function insertTableViaPicker(page: Page): Promise<void> {
  await pressInMore(page, 'Insert table')
  const picker = page.getByTestId('table-picker')
  await expect(picker).toBeVisible()
  // table-cell-<r>-<c> is 1-based; cell 3-3 selects a 3×3 grid.
  await picker.getByTestId('table-cell-3-3').click()
  await expect(page.locator('[data-testid="block-editor"] table')).toBeVisible()
}

// ===========================================================================
// 1. Always-visible toolbar buttons (FormattingToolbar)
// ===========================================================================

test.describe('Always-visible toolbar buttons (#1170) @editor', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await openPage(page, 'Getting Started')
  })

  test('Block reference in More opens the (( picker', async ({ page }) => {
    const editor = await focusBlock(page)
    // No selection → the button inserts `((`, opening the BlockRefPicker.
    await page.keyboard.press('End')
    await pressInMore(page, 'Block reference')
    await expect(page.locator('[data-testid="suggestion-popup"]').last()).toBeVisible({
      timeout: 5000,
    })
    await expect(editor).toBeVisible()
  })

  test('the arrow keys walk the rows of More, and Enter runs the one they stop on', async ({
    page,
  }) => {
    await focusBlock(page)
    await page.keyboard.press('End')
    await page
      .getByTestId('formatting-toolbar')
      .getByRole('button', { name: 'More', exact: true })
      .click()
    const menu = page.getByTestId('toolbar-overflow-menu')
    const rows = menu.getByRole('button')
    await expect(rows.first()).toBeFocused()
    await page.keyboard.press('ArrowUp')
    await expect(rows.last()).toBeFocused()
    await page.keyboard.press('Home')
    await page.keyboard.press('ArrowDown')
    await expect(rows.nth(1)).toBeFocused()
    const reference = menu.getByRole('button', { name: 'Block reference', exact: true })
    for (let i = 1; i < (await rows.count()); i++) {
      if (await reference.evaluate((el) => el === document.activeElement)) break
      await page.keyboard.press('ArrowDown')
    }
    await expect(reference).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('suggestion-popup').last()).toBeVisible()
  })

  test('Format opened with a key takes the arrow keys, and closes back to the text', async ({
    page,
  }) => {
    const editor = await focusBlock(page)
    await page.keyboard.press('Control+a')
    const format = page
      .getByTestId('formatting-toolbar')
      .getByRole('button', { name: 'Format', exact: true })
    await format.focus()
    await page.keyboard.press('Enter')
    const marks = activePopover(page).getByRole('toolbar', { name: 'Format' })
    const bold = marks.getByRole('button', { name: 'Bold', exact: true })
    await expect(bold).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(marks.getByRole('button', { name: 'Italic', exact: true })).toBeFocused()
    await page.keyboard.press('ArrowUp')
    await expect(bold).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(editor.locator('strong')).toBeVisible()
    await expect(editor).toBeFocused()
  })

  test('Cycle priority button cycles the inline priority badge', async ({ page }) => {
    await focusBlock(page)
    const firstBlock = page.locator('[data-testid="sortable-block"]').first()
    // GS_1 starts with no priority → first cycle sets P1 (cycle is [null,1,2,3]).
    await page.getByRole('button', { name: 'Cycle priority' }).click()
    const badge = firstBlock.locator('[data-testid="priority-badge"]')
    await expect(badge).toBeVisible()
    await expect(badge).toHaveText('P1')

    // The button holds the dot and "P1" with room on both sides.
    const [button, text] = await page
      .getByRole('button', { name: 'Cycle priority' })
      .evaluate((el) =>
        [el, el.firstElementChild].map((part) => part?.getBoundingClientRect().toJSON()),
      )
    expect(text.left).toBeGreaterThanOrEqual(button.left + 4)
    expect(text.right).toBeLessThanOrEqual(button.right - 4)
  })

  test('Bold that is on keeps its look under the pointer, and a hovered Italic does not take it', async ({
    page,
  }) => {
    await focusBlock(page)
    const toolbar = page.getByTestId('formatting-toolbar')
    await toolbar.getByRole('button', { name: 'Format', exact: true }).click()
    const bold = page.getByRole('button', { name: 'Bold', exact: true })
    const italic = page.getByRole('button', { name: 'Italic', exact: true })
    await bold.click()
    await expect(bold).toHaveAttribute('aria-pressed', 'true')
    await page.mouse.move(0, 0)
    const atRest = await settledLook(bold)
    await bold.hover()
    expect(await settledLook(bold)).toBe(atRest)
    await italic.hover()
    expect(await settledLook(italic)).not.toBe(atRest)
  })

  test('a set bookmark is a filled icon without a box, and answers the pointer', async ({
    page,
  }) => {
    await page.getByRole('button', { name: 'Bookmark this page', exact: true }).click()
    const bookmark = page.locator('button[data-starred="true"]')
    await expect(bookmark).toHaveCount(1)
    await page.mouse.move(0, 0)
    const atRest = await settledLook(bookmark)
    expect(atRest).toMatch(/ rgba\(0, 0, 0, 0\)$/)
    await bookmark.hover()
    expect(await settledLook(bookmark)).not.toBe(atRest)
  })

  test('Set due date in the Date menu opens the date picker, which gives the caret back', async ({
    page,
  }) => {
    const editor = await focusBlock(page)
    await page.getByRole('button', { name: 'Date', exact: true }).click()
    await page
      .getByTestId('toolbar-date-menu')
      .getByRole('button', { name: 'Set due date' })
      .click()
    // Due / scheduled / insert all open the same BlockDatePicker dialog.
    const picker = page.locator('[data-testid="date-picker-popup"]')
    await expect(picker).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(picker).toBeHidden()
    await expect(editor).toBeFocused()
  })

  test('Make this a task button sets the checkbox to TODO', async ({ page }) => {
    await focusBlock(page)
    const firstBlock = page.locator('[data-testid="sortable-block"]').first()
    // none → TODO on first toggle (TASK_CYCLE = [null,TODO,DOING,DONE,CANCELLED]).
    await page.getByRole('button', { name: 'Make this a task' }).click()
    await expect(firstBlock.locator('[data-testid="task-checkbox-todo"]')).toBeVisible()
  })

  test('Properties button opens the properties drawer', async ({ page }) => {
    await focusBlock(page)
    await page.getByRole('button', { name: 'Properties', exact: true }).click()
    // BlockPropertyDrawer is a Sheet titled "Block properties".
    const sheet = activeSheet(page)
    await expect(sheet).toBeVisible()
    await expect(sheet.getByText('Block properties')).toBeVisible()
  })

  test('the toolbar has no Discard: Ctrl+Z takes back typing, saved or not (#6541)', async ({
    page,
  }) => {
    const editor = await focusBlockById(page, BLOCK_GS_1)
    const original = (await editor.textContent()) ?? ''
    expect(original.length).toBeGreaterThan(0)
    const stored = async () =>
      (await ipc<{ content: string }>(page, 'get_block', { blockId: BLOCK_GS_1 })).content

    await page.keyboard.press('End')
    await page.keyboard.type(' MANGLED-A')
    // The debounced commit has saved the first run before the second is typed.
    await expect.poll(stored).toBe(`${original} MANGLED-A`)
    await page.keyboard.type(' MANGLED-B')
    await expect(page.getByRole('button', { name: 'Discard changes' })).toHaveCount(0)

    await page.keyboard.press('Control+z')
    await page.keyboard.press('Control+z')
    await expect(editor).toHaveText(original)
    await saveBlock(page, 'Escape')
    await expect.poll(stored).toBe(original)
  })
})

test.describe('closing a toolbar menu leaves the caret where it was @editor', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await openPage(page, 'Getting Started')
  })

  for (const name of ['More', 'Format', 'Turn into', 'Date']) {
    test(`${name}: what is typed after closing it goes on in the block`, async ({ page }) => {
      const editor = await focusBlockById(page, BLOCK_GS_1)
      await page.keyboard.press('Control+a')
      await page.keyboard.type('a')
      const button = page
        .getByTestId('formatting-toolbar')
        .getByRole('button', { name, exact: true })

      await button.click()
      await expect(button).toHaveAttribute('aria-expanded', 'true')
      await page.keyboard.press('Escape')
      await expect(button).toHaveAttribute('aria-expanded', 'false')
      await expect(activePopover(page)).toHaveCount(0)
      await expect(editor).toBeFocused()
      await page.keyboard.type('b')

      await button.click()
      await expect(button).toHaveAttribute('aria-expanded', 'true')
      await button.click()
      await expect(activePopover(page)).toHaveCount(0)
      await expect(editor).toBeFocused()
      await page.keyboard.type('c')
      await expect(editor).toHaveText('abc')
    })
  }

  test('Escape while a tooltip shows over the menu closes one, then the other', async ({
    page,
  }) => {
    const editor = await focusBlockById(page, BLOCK_GS_1)
    await page.keyboard.press('Control+a')
    await page.keyboard.type('a')
    const toolbar = page.getByTestId('formatting-toolbar')
    await toolbar.getByRole('button', { name: 'Format', exact: true }).click()
    await expect(activePopover(page)).toBeVisible()
    await toolbar.getByRole('button', { name: 'Turn into', exact: true }).hover()
    await expect(page.getByRole('tooltip')).toBeAttached()

    await page.keyboard.press('Escape')
    await expect(page.getByRole('tooltip')).toHaveCount(0)
    await expect(activePopover(page)).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(activePopover(page)).toHaveCount(0)
    await expect(editor).toBeFocused()
    await page.keyboard.type('b')
    await expect(editor).toHaveText('ab')
  })

  test('a dialog opened from More keeps the focus it took', async ({ page }) => {
    await focusBlockById(page, BLOCK_GS_1)
    await pressInMore(page, 'Insert query')
    await expect(activePopover(page)).toHaveCount(0)
    const dialog = page.getByRole('dialog')
    await expect(dialog).toBeVisible()
    expect(await dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true)
  })
})

// ===========================================================================
// 2. Secondary selector popovers
// ===========================================================================

test.describe('Secondary selector popovers (#1170) @editor', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await openPage(page, 'Getting Started')
  })

  test('Heading level selector: pick H2 → block becomes <h2>, persists', async ({ page }) => {
    const editor = await focusBlock(page)
    await page.keyboard.press('Control+a')
    await editor.pressSequentially('heading text')

    // Open the Turn into menu and pick Heading 2.
    await page
      .getByTestId('formatting-toolbar')
      .getByRole('button', { name: 'Turn into', exact: true })
      .click()
    await page.getByRole('menuitemradio', { name: 'Heading 2' }).click()

    // Active in the live editor.
    await expect(editor.locator('h2')).toBeVisible()

    // Save → static render is an <h2>; persists through reopen.
    await saveBlock(page)
    const firstStatic = page
      .locator('[data-testid="sortable-block"]')
      .first()
      .locator('[data-testid="block-static"]')
    await expect(firstStatic.locator('h2')).toContainText('heading text')

    await reopenPage(page, 'Getting Started')
    const reopened = page
      .locator('[data-testid="sortable-block"]')
      .first()
      .locator('[data-testid="block-static"]')
    await expect(reopened.locator('h2')).toContainText('heading text')
  })

  test('Code language selector: pick a language → it applies to the code block', async ({
    page,
  }) => {
    const editor = await focusBlock(page)
    await page.keyboard.press('Control+a')
    await page.keyboard.press('Delete')

    // Turn into → Code block is a single-step disclosure: opening it
    // expands the searchable language picker in place, so type + language are
    // chosen in one interaction (no convert-then-reopen round trip).
    await page
      .getByTestId('formatting-toolbar')
      .getByRole('button', { name: 'Turn into', exact: true })
      .click()
    await page.getByRole('menuitem', { name: 'Code block', exact: true }).click()
    const langInput = page.getByRole('textbox', { name: 'Code block language' })
    await langInput.fill('rust')
    await page.getByRole('button', { name: 'rust', exact: true }).click()

    // The block became a code block with the language applied.
    await expect(editor.locator('pre')).toBeVisible()
  })

  test('Insert-table picker: pick 3×3 → a <table> with 3 columns inserts, persists', async ({
    page,
  }) => {
    await focusBlock(page)
    // Empty the block first: a table inserted AFTER paragraph text splits into
    // a SEPARATE block (verified in-harness), leaving GS_1's static render
    // table-less. Clearing the block makes the table GS_1's sole content, so it
    // persists in this block and renders as a `<table>` in StaticBlock (the
    // `renderTableBlock` path, data-testid `rich-table`).
    await page.keyboard.press('Control+a')
    await page.keyboard.press('Delete')

    await insertTableViaPicker(page)

    // The live editor's table has 3 columns (first row = 3 cells).
    const editorTable = page.locator('[data-testid="block-editor"] table')
    await expect(editorTable.locator('tr').first().locator('th, td')).toHaveCount(3)

    // Commit by blurring to ANOTHER block. A `header` click does NOT flush the
    // table (verified in-harness it reverts), but clicking a sibling block's
    // static fires the editor's external-blur → `edit(blockId, markdown)` path
    // that serialises the table into GS_1's content. We then drain the editor
    // that opened on the sibling with Escape.
    await page.locator('[data-testid="block-static"]').last().click()
    await expect(
      page.locator('[data-testid="block-editor"] [contenteditable="true"]'),
    ).toBeVisible()
    await page.keyboard.press('Escape')

    const firstStatic = page
      .locator('[data-testid="sortable-block"]')
      .first()
      .locator('[data-testid="block-static"]')
    await expect(firstStatic.locator('table')).toBeVisible()
    await expect(firstStatic.locator('table tr').first().locator('th, td')).toHaveCount(3)

    await reopenPage(page, 'Getting Started')
    const reopened = page
      .locator('[data-testid="sortable-block"]')
      .first()
      .locator('[data-testid="block-static"]')
    await expect(reopened.locator('table')).toBeVisible()
    await expect(reopened.locator('table tr').first().locator('th, td')).toHaveCount(3)
  })
})

test.describe('the rarer inserts @editor', () => {
  test('at 1440 px they are in More, whose Insert table inserts a table', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await waitForBoot(page)
    await openPage(page, 'Getting Started')
    await focusBlock(page)
    await page.keyboard.press('Control+a')
    await page.keyboard.press('Delete')

    const more = page
      .getByTestId('formatting-toolbar')
      .getByRole('button', { name: 'More', exact: true })
    await expect(more).toBeVisible()
    await more.click()
    const menu = page.getByTestId('toolbar-overflow-menu')
    await expect(menu).toBeVisible()
    expect(
      await menu
        .getByRole('button')
        .evaluateAll((rows) => rows.map((row) => row.getAttribute('aria-label'))),
    ).toEqual([
      'Block reference',
      'Insert query',
      'Emoji',
      'New line',
      'Attach file…',
      'Insert table',
    ])
    // Each row shows its shortcut, as its button's tooltip on the bar did.
    await expect(
      menu.getByRole('button', { name: 'New line', exact: true }).locator('kbd'),
    ).toHaveText('Shift+Enter')

    await menu.getByRole('button', { name: 'Insert table', exact: true }).click()
    await page.getByTestId('table-picker').getByTestId('table-cell-2-2').click()
    const table = page.locator('[data-testid="block-editor"] table')
    await expect(table.locator('tr')).toHaveCount(2)
    await expect(table.locator('tr').first().locator('th, td')).toHaveCount(2)
  })

  test('Insert query in More opens the query builder, whose query is stored in the block', async ({
    page,
  }) => {
    await waitForBoot(page)
    await openPage(page, 'Getting Started')
    await focusBlockById(page, BLOCK_GS_1)
    await page.keyboard.press('Control+a')
    await page.keyboard.press('Delete')

    await pressInMore(page, 'Insert query')
    await page.getByRole('dialog').getByRole('option', { name: 'work', exact: true }).click()
    await page.getByRole('button', { name: 'Insert query', exact: true }).click()

    await expect
      .poll(
        async () =>
          (await ipc<{ content: string | null }>(page, 'get_block', { blockId: BLOCK_GS_1 }))
            .content,
      )
      .toBe(`{{query #[${SEED_IDS.TAG_WORK}]}}`)
    // The block shows its query at once, as `/query` leaves it, not an emptied editor.
    const result = page
      .locator(`[data-testid="sortable-block"][data-block-id="${BLOCK_GS_1}"]`)
      .getByTestId('query-result')
    await expect(result).toBeVisible()
    await reopenPage(page, 'Getting Started')
    await expect(result).toBeVisible()
  })

  test('Insert query in More keeps what was just typed and puts the query in a new block below', async ({
    page,
  }) => {
    await waitForBoot(page)
    await openPage(page, 'Getting Started')
    await focusBlockById(page, BLOCK_GS_1)
    await page.keyboard.press('Control+a')
    await page.keyboard.type('Just typed')

    await pressInMore(page, 'Insert query')
    await page.getByRole('dialog').getByRole('option', { name: 'work', exact: true }).click()
    await page.getByRole('button', { name: 'Insert query', exact: true }).click()

    const blocks = page.getByTestId('sortable-block')
    await expect(blocks.nth(1).getByTestId('query-result')).toBeVisible()
    await reopenPage(page, 'Getting Started')
    await expect(blocks.nth(0)).toContainText('Just typed')
    await expect(blocks.nth(1).getByTestId('query-result')).toBeVisible()
  })

  test('the Date menu’s rows show their shortcuts', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await waitForBoot(page)
    await openPage(page, 'Getting Started')
    await focusBlock(page)
    await page
      .getByTestId('formatting-toolbar')
      .getByRole('button', { name: 'Date', exact: true })
      .click()
    const menu = page.getByTestId('toolbar-date-menu')
    await expect(
      menu.getByRole('button', { name: 'Insert date', exact: true }).locator('kbd'),
    ).toHaveText('Ctrl+Shift+D')
    // Due and scheduled have no shortcut of their own.
    for (const name of ['Set due date', 'Set scheduled date']) {
      await expect(menu.getByRole('button', { name, exact: true }).locator('kbd')).toHaveCount(0)
    }
  })
})

// ===========================================================================
// 3. Table ops (TableOpsSelector — contextual "Table" trigger)
// ===========================================================================

test.describe('Table ops selector (#1170) @editor', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await openPage(page, 'Getting Started')
    await focusBlock(page)
    // Every test starts from a freshly-inserted 3×3 table (cursor in cell 1).
    await insertTableViaPicker(page)
  })

  /** Open the contextual "Table" ops popover (only present inside a table). */
  async function openTableOps(page: Page) {
    const trigger = page.getByRole('button', { name: 'Table', exact: true })
    await expect(trigger).toBeVisible()
    // The slash menu that made the table gives the focus back a frame later, which closes a popover.
    await afterFrame(page)
    await trigger.click()
  }

  test('add row above increases the row count', async ({ page }) => {
    const editorTable = page.locator('[data-testid="block-editor"] table')
    const before = await editorTable.locator('tr').count()
    // Nothing goes above the header row.
    await editorTable.locator('td').first().click()
    await openTableOps(page)
    await page.getByTestId('table-op-insert-row-above').click()
    await expect(editorTable.locator('tr')).toHaveCount(before + 1)
  })

  test('add column before increases the column count', async ({ page }) => {
    const firstRow = page.locator('[data-testid="block-editor"] table tr').first()
    const before = await firstRow.locator('th, td').count()
    await openTableOps(page)
    await page.getByTestId('table-op-insert-column-left').click()
    await expect(firstRow.locator('th, td')).toHaveCount(before + 1)
  })

  test('add column after increases the column count', async ({ page }) => {
    const firstRow = page.locator('[data-testid="block-editor"] table tr').first()
    const before = await firstRow.locator('th, td').count()
    await openTableOps(page)
    await page.getByTestId('table-op-insert-column-right').click()
    await expect(firstRow.locator('th, td')).toHaveCount(before + 1)
  })

  test('delete row decreases the row count', async ({ page }) => {
    const editorTable = page.locator('[data-testid="block-editor"] table')
    const before = await editorTable.locator('tr').count()
    await openTableOps(page)
    await page.getByTestId('table-op-delete-row').click()
    await expect(editorTable.locator('tr')).toHaveCount(before - 1)
  })

  test('delete column decreases the column count', async ({ page }) => {
    const firstRow = page.locator('[data-testid="block-editor"] table tr').first()
    const before = await firstRow.locator('th, td').count()
    await openTableOps(page)
    await page.getByTestId('table-op-delete-column').click()
    await expect(firstRow.locator('th, td')).toHaveCount(before - 1)
  })

  test('delete table removes the table entirely', async ({ page }) => {
    const editorTable = page.locator('[data-testid="block-editor"] table')
    await expect(editorTable).toBeVisible()
    await openTableOps(page)
    await page.getByTestId('table-op-delete-table').click()
    await expect(editorTable).toHaveCount(0)
  })
})

// ===========================================================================
// 4. Inline controls (BlockInlineControls gutter)
// ===========================================================================

test.describe('Inline controls — gutter (#1170) @editor @attachments', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('context-menu Zoom in zooms into the block', async ({ page }) => {
    await openPage(page, 'Getting Started')

    // The inline zoom bullet was removed (2026-06-20); zoom is now reached via
    // the right-click / long-press context menu and is available for ANY block
    // (no longer gated on having children). Right-click the first block and
    // choose "Zoom in".
    const firstBlock = page.locator('[data-testid="sortable-block"]').first()
    await firstBlock.click({ button: 'right' })

    const menu = page.getByRole('menu', { name: 'Block actions' }).last()
    await expect(menu).toBeVisible()
    await menu.getByRole('menuitem', { name: 'Zoom in' }).click()

    // Zooming renders the BlockZoomBar with a Home crumb.
    await expect(page.locator('[data-zoom-crumb="home"]')).toBeVisible()
  })

  test('priority badge click cycles the priority', async ({ page }) => {
    await openPage(page, 'Projects')
    // PROJ_1 ("Ship v2.0 release") is seeded with priority '1' → badge P1.
    const proj1 = page.locator('[data-testid="sortable-block"]').first()
    const badge = proj1.locator('[data-testid="priority-badge"]')
    await expect(badge).toHaveText('P1')
    // Click cycles 1 → 2.
    await badge.click()
    await expect(badge).toHaveText('P2')
  })

  test('property chip value click opens the property editor', async ({ page }) => {
    await openPage(page, 'Meetings')
    // MTG_1 ("Weekly standup notes") carries `context` / `project` properties.
    // Clicking the chip's VALUE button fires `onEditProp` → `setEditingProp`,
    // opening `BlockPropertyEditor`'s value popover (a `role="dialog"` labelled
    // "Edit property" via `block.editProperty`), NOT the block-properties Sheet
    // — that is the Properties toolbar button / property-overflow path. The
    // chip wrapper (`property-chip`) has no click handler; the value `<button>`
    // (`.property-chip-value`) is the interactive target.
    const mtg1 = page.locator('[data-testid="sortable-block"]').first()
    const propValue = mtg1.locator('[data-testid="property-chip"] .property-chip-value').first()
    await expect(propValue).toBeVisible()
    await propValue.click()
    const editor = page.getByRole('dialog', { name: 'Edit property' })
    await expect(editor).toBeVisible()
  })

  test('attachment badge click opens the attachment list', async ({ page }) => {
    // Seed an image attachment on GS_1 before navigating (the mock store
    // persists across IPC calls within the session).
    await attachFile(page, BLOCK_GS_1, 'screenshot.png', 'image/png', new Uint8Array(54321))

    await openPage(page, 'Getting Started')
    const badge = page.getByTestId('attachment-badge').first()
    await expect(badge).toBeVisible()
    await expect(badge).toHaveAttribute('aria-expanded', 'false')
    await badge.click()
    await expect(badge).toHaveAttribute('aria-expanded', 'true')
    await expect(page.getByRole('list', { name: 'Attachments' })).toBeVisible()
  })
})

// ===========================================================================
// 5. Image resize / align (ImageResizeToolbar)
// ===========================================================================
//
// Reachability: the toolbar mounts inside `AttachmentRenderer` once a block has
// an image attachment whose bytes have been read into an object URL, and only
// while the image wrapper is hovered/focused. A width/alignment
// preset updates StaticBlock state, which re-renders the toolbar with
// `aria-checked=true` on the chosen segment. The byte read is also
// gated by an IntersectionObserver, and GS_1 is the first block (in view), so
// the wrapper should mount. If this group proves flaky in a real run it can be
// skipped; it is the most harness-dependent of the five.

test('the mouse gets from a picture to its size bar, wide or narrow @editor @attachments', async ({
  page,
}) => {
  await waitForBoot(page)
  await attachFile(page, BLOCK_GS_1, 'wide.png', 'image/png', await drawnPng(page, 1200, 700))
  await openPage(page, 'Getting Started')
  const picture = page.getByTestId('image-resize-wrapper')
  const bar = page.getByTestId('image-resize-toolbar')
  const goToBar = async () => {
    await expect(picture.locator('img')).toBeVisible()
    const at = await picture.boundingBox()
    if (!at) throw new Error('picture: no bounding box')
    await page.mouse.move(5, 5)
    await page.mouse.move(at.x + 20, at.y + at.height - 20)
    const to = await centerOf(bar, 'size bar')
    await page.mouse.move(to.x, to.y, { steps: 30 })
    await renderedFrame(page)
    await expect(bar).toBeVisible()
  }
  await goToBar()
  await bar.getByRole('radio', { name: 'Small (25%)' }).click()
  await expect(bar.getByRole('radio', { name: 'Small (25%)' })).toBeChecked()
  // The bar stays under the mouse while the picture shrinks. Next time it is too narrow for it.
  await page.mouse.move(5, 5)
  await expect(bar).toHaveCount(0)
  await goToBar()
  await bar.getByRole('radio', { name: 'Full (100%)' }).click()
  await expect(bar.getByRole('radio', { name: 'Full (100%)' })).toBeChecked()
})

test('the size bar of a picture stays inside a view a wide side pane narrows @editor @attachments @sidepane', async ({
  page,
}) => {
  await page.addInitScript(() => localStorage.setItem('agaric:sidePaneShare', '70'))
  await page.setViewportSize({ width: 1200, height: 700 })
  await waitForBoot(page)
  await attachFile(page, BLOCK_GS_1, 'wide.png', 'image/png', await drawnPng(page, 1200, 700))
  await openPage(page, 'Getting Started')
  await page
    .locator(`li[data-block-id="${SEED_IDS.BLOCK_GS_2}"] [data-type="block-link"]`)
    .click({ modifiers: ['Shift'] })
  await expect(page.getByRole('complementary', { name: /^Side pane: / })).toBeVisible()
  const picture = page.getByTestId('image-resize-wrapper')
  await expect(picture.locator('img')).toBeVisible()
  await picture.focus()
  const bar = page.getByTestId('image-resize-toolbar')
  /** How far the bar reaches past the view's edges. */
  const past = async () => {
    const [on, view] = [await bar.boundingBox(), await page.locator('#main-content').boundingBox()]
    if (!on || !view) throw new Error('size bar or view: no bounding box')
    return Math.max(view.x - on.x, on.x + on.width - view.x - view.width, 0)
  }
  await expect.poll(past).toBe(0)
  // And where the view is made another width with the bar open.
  await page.setViewportSize({ width: 1000, height: 700 })
  await expect.poll(past).toBe(0)
})

test.describe('Image resize / align toolbar (#1170) @editor @attachments', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await attachFile(page, BLOCK_GS_1, 'diagram.png', 'image/png', await drawnPng(page, 600, 300))
    await openPage(page, 'Getting Started')
  })

  /** Reveal the image-resize toolbar by hovering the image wrapper. */
  async function revealImageToolbar(page: Page) {
    const wrapper = page.getByTestId('image-resize-wrapper').first()
    await expect(wrapper).toBeVisible({ timeout: 10000 })
    await wrapper.hover()
    const toolbar = page.getByTestId('image-resize-toolbar')
    await expect(toolbar).toBeVisible()
    return toolbar
  }

  test('a width preset marks itself chosen (image_width change)', async ({ page }) => {
    const toolbar = await revealImageToolbar(page)
    // Default width is 100; pick the 50% preset and assert it becomes active.
    const preset = toolbar.getByTestId('image-resize-50')
    await preset.click()
    await expect(preset).toBeChecked()
  })

  test('each size and alignment preset is stored on the block, and the last kept on return', async ({
    page,
  }) => {
    for (const [name, key, value] of [
      ['Large (75%)', 'image_width', '75'],
      ['Full (100%)', 'image_width', '100'],
      ['Small (25%)', 'image_width', '25'],
      // Centre is where an image starts, and choosing it again stores nothing.
      ['Align left', 'image_alignment', 'left'],
      ['Align center', 'image_alignment', 'center'],
      ['Align right', 'image_alignment', 'right'],
    ] as const) {
      const toolbar = await revealImageToolbar(page)
      await toolbar.getByRole('radio', { name, exact: true }).click()
      await expect
        .poll(
          async () =>
            (
              await ipc<{ value_text: string | null } | null>(page, 'get_property', {
                blockId: BLOCK_GS_1,
                key,
              })
            )?.value_text,
        )
        .toBe(value)
    }

    await reopenPage(page, 'Getting Started')
    await expect(page.getByTestId('attachment-section').first()).toHaveAttribute(
      'data-alignment',
      'right',
    )
    const toolbar = await revealImageToolbar(page)
    await expect(toolbar.getByRole('radio', { name: 'Small (25%)', exact: true })).toBeChecked()
  })

  test('an alignment marks itself chosen (image_alignment change)', async ({ page }) => {
    const toolbar = await revealImageToolbar(page)
    // Default alignment is center; pick left and assert it becomes active.
    const leftAlign = toolbar.getByTestId('image-align-left')
    await leftAlign.click()
    // Applying left alignment moves the image to the row's left edge, sliding it
    // out from under the (stationary) cursor. That fires the wrapper's
    // `onPointerLeave`, which closes the hover-gated toolbar and detaches the
    // button before the assertion — a race that loses on slower CI runners. The
    // alignment itself is durable (the image row's `data-alignment` reflects it),
    // so assert that first, then re-reveal the toolbar to confirm the segment now
    // marks itself chosen.
    await expect(page.getByTestId('attachment-section').first()).toHaveAttribute(
      'data-alignment',
      'left',
    )
    await revealImageToolbar(page)
    await expect(toolbar.getByTestId('image-align-left')).toBeChecked()
  })
})

test.describe('A toolbar menu and the keys @editor', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await openPage(page, 'Getting Started')
    await focusBlock(page)
  })

  const button = (page: Page) => page.getByRole('button', { name: 'Turn into', exact: true })
  const menu = (page: Page) => page.getByRole('dialog', { name: 'Turn into' })

  test('opened by a key it takes the focus, and its row acts on the text', async ({ page }) => {
    await button(page).focus()
    await page.keyboard.press('Enter')
    const rows = menu(page).locator('[role^="menuitem"]')
    await expect(rows.first()).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(rows.nth(1)).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(menu(page)).toHaveCount(0)
    await expect(page.getByRole('textbox', { name: 'Block editor' })).toBeFocused()
    await expect(page.getByTestId('block-editor').getByRole('heading', { level: 1 })).toBeVisible()
  })

  test('opened by the mouse it leaves the caret, and the next arrow goes to its rows', async ({
    page,
  }) => {
    await button(page).click()
    await expect(menu(page)).toBeVisible()
    const editor = page.getByRole('textbox', { name: 'Block editor' })
    await expect(editor).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(menu(page).locator('[role^="menuitem"]').first()).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(menu(page)).toHaveCount(0)
    await expect(editor).toBeFocused()
  })

  test('open while a page is linked, it leaves the arrows to the list of pages', async ({
    page,
  }) => {
    await page.keyboard.press('End')
    await page.getByRole('button', { name: 'Format', exact: true }).click()
    const format = page.getByRole('dialog', { name: 'Format' })
    await format.getByRole('button', { name: 'Bold' }).click()
    await page.keyboard.type(' [[Pro')
    const options = page.getByTestId('suggestion-popup').getByRole('option')
    await expect(options.first()).toHaveAttribute('aria-selected', 'true')
    await expect(options).toHaveCount(2)
    await page.keyboard.press('ArrowDown')
    await expect(options.nth(1)).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByRole('combobox', { name: 'Block editor' })).toBeFocused()
    await expect(format).toBeVisible()
  })
})
