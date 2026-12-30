import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  expect,
  focusBlock,
  ipc,
  openPage,
  saveBlock,
  test,
  typeSlashCommand,
  waitForBoot,
} from './helpers'

/**
 * E2E tests for slash commands (/ picker).
 *
 * Seed data (`src/lib/tauri-mock/seed.ts`):
 *   PAGE_GETTING_STARTED ("Getting Started") — 5 child blocks:
 *     GS_1: "Welcome to Agaric! This is your personal knowledge base."
 *     GS_2: contains [[PAGE_QUICK_NOTES]] link
 *     GS_3: "Create new blocks by pressing Enter at the end of any block."
 *     GS_4: contains #[TAG_WORK] and #[TAG_PERSONAL] tag refs
 *     GS_5: contains **bold** text
 *
 * Slash command behaviour:
 *   - Typing / in the editor opens the suggestion popup
 *   - Base commands (empty query): TODO, DOING, DONE, DATE
 *   - Priority commands (progressive disclosure — query must match): PRIORITY 1, 2, 3
 *   - Heading commands (progressive disclosure — query must match): Heading 1–6
 *   - Enter selects the first matching item; ArrowDown/Up to navigate
 */

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
//
// The canonical `typeSlashCommand` helper lives in `./helpers` and is imported
// above. Slash commands NEVER auto-fire: selection is always explicit (Enter or
// click), so each test below presses Enter / clicks the desired suggestion.

// ===========================================================================
// 1. Slash menu basics
// ===========================================================================

test.describe('Slash menu basics @editor', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await openPage(page, 'Getting Started')
  })

  test('typing / opens the slash command menu', async ({ page }) => {
    await focusBlock(page)
    const list = await typeSlashCommand(page, '')
    await expect(list).toBeVisible()
  })

  test('slash menu shows base commands', async ({ page }) => {
    await focusBlock(page)
    const list = await typeSlashCommand(page, '')

    await expect(list.locator('[data-testid="suggestion-item"]', { hasText: 'TODO' })).toBeVisible()
    await expect(
      list.locator('[data-testid="suggestion-item"]', { hasText: 'DOING' }),
    ).toBeVisible()
    await expect(list.locator('[data-testid="suggestion-item"]', { hasText: 'DONE' })).toBeVisible()
    // "DATE" alone is ambiguous — "DUE — Set due date" and "SCHEDULED — Set scheduled date"
    // also contain the substring "date" (hasText is case-insensitive). Anchor via the
    // picker item's id attribute so we pin the DATE base command unambiguously.
    await expect(list.locator('#suggestion-date')).toBeVisible()
  })

  test('a name typed as the menu shows it, spaces included, keeps the menu; other words close it', async ({
    page,
  }) => {
    const editor = await focusBlock(page)
    const list = await typeSlashCommand(page, 'heading 2')
    await expect(list.locator('[data-testid="suggestion-item"]').first()).toContainText('Heading 2')
    await page.keyboard.press('Enter')
    await expect(editor.locator('h2')).toContainText('Welcome to Agaric!')

    await page.keyboard.type(' /date night', { delay: 30 })
    await expect(page.getByTestId('suggestion-popup')).toHaveCount(0)
    await expect(editor.locator('h2')).toContainText('/date night')
  })

  test('Turn into from the keyboard is narrowed by typing, and leaves nothing of it behind', async ({
    page,
  }) => {
    const editor = await focusBlock(page)
    await page.keyboard.press('ControlOrMeta+Shift+L')
    const list = page.getByTestId('suggestion-list')
    await expect(list.getByRole('option')).toHaveCount(9)
    await page.keyboard.type('quo', { delay: 30 })
    await expect(list.getByRole('option')).toHaveCount(1)
    await page.keyboard.press('Enter')
    await expect(editor.locator('blockquote')).toBeVisible()
    await saveBlock(page, 'Escape')
    await expect
      .poll(() => ipc<{ content: string }>(page, 'get_block', { blockId: SEED_IDS.BLOCK_GS_1 }))
      .toMatchObject({ content: '> Welcome to Agaric! This is your personal knowledge base.' })
  })

  test('the menu closes once its line is scrolled away, and Enter then runs nothing', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 900, height: 420 })
    const editor = await focusBlock(page)
    const list = await typeSlashCommand(page, 'todo')
    await page.mouse.move(450, 300)
    await page.mouse.wheel(0, 40)
    await expect(list).toBeVisible()
    await page.mouse.wheel(0, 2000)
    await expect(list).toHaveCount(0)
    await expect(editor).toContainText('/todo')
  })

  test('Escape closes slash menu', async ({ page }) => {
    await focusBlock(page)
    const list = await typeSlashCommand(page, '')
    await expect(list).toBeVisible()

    await page.keyboard.press('Escape')

    await expect(list).not.toBeVisible()
  })
})

// ===========================================================================
// 2. Task commands
// ===========================================================================

test.describe('Task commands @editor', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await openPage(page, 'Getting Started')
  })

  test('/todo sets block as TODO and persists after save', async ({ page }) => {
    await focusBlock(page)
    await typeSlashCommand(page, 'todo')
    await page.keyboard.press('Enter')

    const firstBlock = page.locator('[data-testid="sortable-block"]').first()
    await expect(firstBlock.locator('[data-testid="task-checkbox-todo"]')).toBeVisible()

    // Save the block and verify TODO persists in static view
    await saveBlock(page)
    await expect(firstBlock.locator('[data-testid="task-checkbox-todo"]')).toBeVisible()

    // Re-open the block and verify TODO is still there
    await firstBlock.locator('[data-testid="block-static"]').click()
    await expect(
      page.locator('[data-testid="block-editor"] [contenteditable="true"]'),
    ).toBeVisible()
    await expect(firstBlock.locator('[data-testid="task-checkbox-todo"]')).toBeVisible()
  })

  test('/doing sets block as DOING and persists after save', async ({ page }) => {
    await focusBlock(page)
    await typeSlashCommand(page, 'doing')
    await page.keyboard.press('Enter')

    const firstBlock = page.locator('[data-testid="sortable-block"]').first()
    await expect(firstBlock.locator('[data-testid="task-checkbox-doing"]')).toBeVisible()

    await saveBlock(page)
    await expect(firstBlock.locator('[data-testid="task-checkbox-doing"]')).toBeVisible()
  })

  test('/done sets block as DONE and persists after save', async ({ page }) => {
    await focusBlock(page)
    await typeSlashCommand(page, 'done')
    await page.keyboard.press('Enter')

    const firstBlock = page.locator('[data-testid="sortable-block"]').first()
    await expect(firstBlock.locator('[data-testid="task-checkbox-done"]')).toBeVisible()

    await saveBlock(page)
    await expect(firstBlock.locator('[data-testid="task-checkbox-done"]')).toBeVisible()
  })
})

// ===========================================================================
// 3. Priority commands (progressive disclosure)
// ===========================================================================

test.describe('Priority commands @editor', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await openPage(page, 'Getting Started')
  })

  test('/priority shows priority commands', async ({ page }) => {
    await focusBlock(page)
    const list = await typeSlashCommand(page, 'priority')

    await expect(
      list.locator('[data-testid="suggestion-item"]', { hasText: 'PRIORITY 1' }),
    ).toBeVisible()
    await expect(
      list.locator('[data-testid="suggestion-item"]', { hasText: 'PRIORITY 2' }),
    ).toBeVisible()
    await expect(
      list.locator('[data-testid="suggestion-item"]', { hasText: 'PRIORITY 3' }),
    ).toBeVisible()
  })

  test('/priority 1 sets high priority and persists after save', async ({ page }) => {
    await focusBlock(page)
    const list = await typeSlashCommand(page, 'priority')
    const item = list.locator('[data-testid="suggestion-item"]', { hasText: 'PRIORITY 1' })
    await expect(item).toBeVisible()
    await item.click()

    const firstBlock = page.locator('[data-testid="sortable-block"]').first()
    const badge = firstBlock.locator('[data-testid="priority-badge"]')
    await expect(badge).toBeVisible()
    await expect(badge).toContainText('1')

    // Save and verify persists
    await saveBlock(page)
    await expect(firstBlock.locator('[data-testid="priority-badge"]')).toBeVisible()
    await expect(firstBlock.locator('[data-testid="priority-badge"]')).toContainText('1')
  })

  test('/priority 2 sets medium priority and persists after save', async ({ page }) => {
    await focusBlock(page)
    const list = await typeSlashCommand(page, 'priority')
    const item = list.locator('[data-testid="suggestion-item"]', { hasText: 'PRIORITY 2' })
    await expect(item).toBeVisible()
    await item.click()

    const firstBlock = page.locator('[data-testid="sortable-block"]').first()
    const badge = firstBlock.locator('[data-testid="priority-badge"]')
    await expect(badge).toBeVisible()
    await expect(badge).toContainText('2')

    await saveBlock(page)
    await expect(firstBlock.locator('[data-testid="priority-badge"]')).toBeVisible()
    await expect(firstBlock.locator('[data-testid="priority-badge"]')).toContainText('2')
  })

  test('/priority 3 sets low priority and persists after save', async ({ page }) => {
    await focusBlock(page)
    const list = await typeSlashCommand(page, 'priority')
    const item = list.locator('[data-testid="suggestion-item"]', { hasText: 'PRIORITY 3' })
    await expect(item).toBeVisible()
    await item.click()

    const firstBlock = page.locator('[data-testid="sortable-block"]').first()
    const badge = firstBlock.locator('[data-testid="priority-badge"]')
    await expect(badge).toBeVisible()
    await expect(badge).toContainText('3')

    await saveBlock(page)
    await expect(firstBlock.locator('[data-testid="priority-badge"]')).toBeVisible()
    await expect(firstBlock.locator('[data-testid="priority-badge"]')).toContainText('3')
  })
})

// ===========================================================================
// 4. Heading commands (progressive disclosure)
// ===========================================================================

test.describe('Heading commands @editor', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await openPage(page, 'Getting Started')
  })

  test('/h1 sets heading level 1 and persists after save', async ({ page }) => {
    await focusBlock(page)

    // "heading" matches all heading commands; first is "Heading 1"
    const list = await typeSlashCommand(page, 'heading')
    await expect(
      list.locator('[data-testid="suggestion-item"]', { hasText: 'Heading 1' }),
    ).toBeVisible()
    await page.keyboard.press('Enter')

    // Editor re-mounts with # prefix -- wait for it to settle
    await expect(
      page.locator('[data-testid="block-editor"] [contenteditable="true"]'),
    ).toBeVisible()

    // Save the block (Enter) instead of Escape (which cancels)
    await saveBlock(page)

    // The first block should render an <h1> heading in static view
    const firstBlock = page.locator('[data-testid="sortable-block"]').first()
    await expect(firstBlock.locator('h1')).toBeVisible()
  })

  test('/h2 sets heading level 2 and persists after save', async ({ page }) => {
    await focusBlock(page)

    // "heading" matches all heading commands; click "Heading 2" directly
    const list = await typeSlashCommand(page, 'heading')
    const h2Item = list.locator('[data-testid="suggestion-item"]', { hasText: 'Heading 2' })
    await expect(h2Item).toBeVisible()
    await h2Item.click()

    // Editor re-mounts with ## prefix
    await expect(
      page.locator('[data-testid="block-editor"] [contenteditable="true"]'),
    ).toBeVisible()

    // Save the block (Enter) instead of Escape (which cancels)
    await saveBlock(page)

    // The first block should render an <h2> heading in static view
    const firstBlock = page.locator('[data-testid="sortable-block"]').first()
    await expect(firstBlock.locator('h2')).toBeVisible()
  })
})

// ===========================================================================
// 5. Date command
// ===========================================================================

test.describe('Date command @editor', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await openPage(page, 'Getting Started')
  })

  test('/date opens the date picker', async ({ page }) => {
    await focusBlock(page)
    await typeSlashCommand(page, 'date')
    await page.keyboard.press('Enter')

    await expect(page.locator('[data-testid="date-picker-popup"]')).toBeVisible()
  })
})
