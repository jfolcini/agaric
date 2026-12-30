// @real-backend
import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  activeSuggestionList,
  activeSuggestionPopup,
  answerHeld,
  expect,
  focusBlock,
  holdAnswer,
  openPage,
  settleBackend,
  test,
  waitForBoot,
} from './helpers'
import {
  backendTexts,
  caret,
  openInPageMode,
  openPageByTitle,
  PAGE_EDITOR,
  seedPage,
} from './page-mode'

/**
 * E2E tests for suggestion popup + keyboard interactions.
 *
 * Verifies that Enter, Tab, Escape, and Backspace work correctly when a
 * suggestion popup is open.  These interactions were fixed in session 228
 * (Enter/Tab/Escape/Backspace passthrough to Suggestion plugin).
 *
 * Seed data (`src/lib/tauri-mock/seed.ts`):
 *   PAGE_GETTING_STARTED ("Getting Started") — 5 child blocks
 *   PAGE_QUICK_NOTES ("Quick Notes") — 2 child blocks
 *   Tags: work, personal, idea
 */

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Type [[ to open the page link picker and wait for it. */
async function openPagePicker(page: import('@playwright/test').Page) {
  await page.keyboard.press('End')
  await page.keyboard.type(' [[', { delay: 30 })
  // Scope to the active popup; stale popups from a previous test
  // can transiently coexist with the fresh one in `document.body`.
  const popup = activeSuggestionPopup(page)
  await expect(popup).toBeVisible()
  return popup
}

/** Type @ to open the tag picker and wait for it. */
async function openTagPicker(page: import('@playwright/test').Page) {
  await page.keyboard.press('End')
  await page.keyboard.type(' @', { delay: 30 })
  const popup = activeSuggestionPopup(page)
  await expect(popup).toBeVisible()
  return popup
}

/** Type / to open the slash command picker and wait for it. */
async function openSlashPicker(page: import('@playwright/test').Page) {
  await page.keyboard.press('End')
  await page.keyboard.type(' /', { delay: 30 })
  const popup = activeSuggestionPopup(page)
  await expect(popup).toBeVisible()
  return popup
}

// ===========================================================================
// 1. Enter selects suggestion item (not create new block)
// ===========================================================================

test.describe('Enter key with suggestion popup @editor', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await openPage(page, 'Getting Started')
  })

  test('[[ picker: Enter selects highlighted item instead of creating new block', async ({
    page,
  }) => {
    await focusBlock(page)
    await openPagePicker(page)

    // Type a query to filter
    await page.keyboard.type('Quick', { delay: 30 })

    // The suggestion list should have a "Quick Notes" item
    const list = activeSuggestionList(page)
    await expect(
      list.locator('[data-testid="suggestion-item"]', { hasText: 'Quick Notes' }),
    ).toBeVisible()

    // Press Enter to select the item
    await page.keyboard.press('Enter')

    // The suggestion popup should close
    await expect(activeSuggestionPopup(page)).not.toBeVisible()

    // A block_link chip should be inserted (not a new block).
    // Scope to the active editor: `block-link-chip` also appears in the
    // block-tree sidebar (Quick Notes entry) so a root-level query hits two.
    await expect(
      page
        .locator('[data-testid="block-editor"] [data-testid="block-link-chip"]')
        .filter({ hasText: 'Quick Notes' }),
    ).toBeVisible()
  })

  test('[[ picker: a longer query moves the highlight back to its best match', async ({ page }) => {
    await focusBlock(page)
    await openPagePicker(page)
    const items = activeSuggestionList(page).getByTestId('suggestion-item')

    await page.keyboard.type('Me', { delay: 30 })
    await expect(items.filter({ hasText: 'Meeting Notes Template' })).toBeVisible()
    await page.keyboard.press('ArrowDown')
    await expect(items.nth(1)).toHaveAttribute('aria-selected', 'true')
    await page.keyboard.type('et', { delay: 30 })
    await expect(items.first()).toHaveAttribute('aria-selected', 'true')
    const best = (await items.first().textContent()) ?? ''
    await page.keyboard.press('Enter')

    await expect(
      page.locator('[data-testid="block-editor"] [data-testid="block-link-chip"]').last(),
    ).toHaveText(best)
  })

  test('[[ picker: a third letter keeps the title that starts with it above one that holds it', async ({
    page,
  }) => {
    await seedPage(page, 'Improve process', [])
    await seedPage(page, 'Product roadmap', [])
    await focusBlock(page)
    await openPagePicker(page)
    await page.keyboard.type('pro', { delay: 30 })
    const options = activeSuggestionPopup(page).getByRole('option')
    await expect(options.filter({ hasText: 'Improve process' })).toBeVisible()
    // The rows for "pr" can still be up.
    await expect
      .poll(async () => {
        const names = await options.allInnerTexts()
        return names.filter((name) => ['Product roadmap', 'Improve process'].includes(name))
      })
      .toEqual(['Product roadmap', 'Improve process'])
  })

  test('/ picker: a resting mouse chooses no row, and moving it does', async ({ page }) => {
    await focusBlock(page)
    const popup = await openSlashPicker(page)
    const box = await popup.getByRole('option').nth(2).boundingBox()
    if (box === null) throw new Error('the third row has no box')
    await page.keyboard.press('Backspace')
    await expect(activeSuggestionPopup(page)).toHaveCount(0)

    await page.mouse.move(box.x + 60, box.y + 10, { steps: 5 })
    await page.keyboard.type('/', { delay: 30 })
    const rows = activeSuggestionPopup(page).getByRole('option')
    await expect(rows.first()).toBeVisible()
    await page.keyboard.type('t', { delay: 30 })
    await page.keyboard.press('Backspace')
    await expect(rows.first()).toHaveAttribute('aria-selected', 'true')

    await page.mouse.move(box.x + 70, box.y + 10, { steps: 5 })
    await expect(rows.nth(2)).toHaveAttribute('aria-selected', 'true')
  })

  test('# picker: Enter on a new tag that others only hold writes the tag typed', async ({
    page,
  }) => {
    await focusBlock(page)
    await page.keyboard.press('End')
    // "work" holds it.
    await page.keyboard.type(' #ork', { delay: 30 })
    const options = activeSuggestionPopup(page).getByRole('option')
    await expect(options).toHaveText([/^Create/, 'work'])
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('block-editor').getByTestId('tag-ref-chip')).toHaveText('ork')
  })

  test('@ picker: Enter selects highlighted tag', async ({ page }) => {
    await focusBlock(page)
    await openTagPicker(page)

    await page.keyboard.type('work', { delay: 30 })

    const list = activeSuggestionList(page)
    await expect(list.locator('[data-testid="suggestion-item"]', { hasText: 'work' })).toBeVisible()

    await page.keyboard.press('Enter')

    await expect(activeSuggestionPopup(page)).not.toBeVisible()
    // Scope to the active editor: another static block may render the same
    // tag chip (e.g. "Try tagging blocks with #work") so a root query hits two.
    await expect(
      page
        .locator('[data-testid="block-editor"] [data-testid="tag-ref-chip"]')
        .filter({ hasText: 'work' }),
    ).toBeVisible()
  })
})

test.describe('Enter pressed before the results, and more typed @editor', () => {
  for (const mode of ['block', 'page'] as const) {
    test(`[[ picker: the link goes where Enter was pressed, in ${mode} mode`, async ({ page }) => {
      await waitForBoot(page)
      const title = `Held pick in ${mode} mode`
      const { pageId } = await seedPage(page, title, [[0, 'see']])
      await settleBackend(page)
      const editor = page.locator(
        mode === 'page' ? PAGE_EDITOR : '[data-testid="block-editor"] [contenteditable="true"]',
      )
      if (mode === 'page') {
        await openInPageMode(page, title, 1)
        await caret(page, 0, 'end')
      } else {
        await openPageByTitle(page, title)
        await focusBlock(page)
        await page.keyboard.press('End')
      }

      // The first list of pages, so that Enter comes before the popup has shown any result.
      await holdAnswer(page, 'list_all_pages_in_space')
      await page.keyboard.type(' [[Qu')
      await page.keyboard.press('Enter')
      await page.keyboard.type(' and more')
      await expect(editor).toHaveText('see [[Qu and more')
      await expect(activeSuggestionPopup(page)).toHaveCount(0)

      await answerHeld(page)
      await expect(editor.getByTestId('block-link-chip')).toHaveText('Quick Notes')
      await page.keyboard.type(' typed')
      await expect
        .poll(() => backendTexts(page, pageId))
        .toEqual([`see [[${SEED_IDS.PAGE_QUICK_NOTES}]] and more typed`])

      await openPageByTitle(page, 'Getting Started')
      await openPageByTitle(page, title)
      await expect(page.getByTestId('block-link-chip')).toHaveText('Quick Notes')
    })
  }
})

// ===========================================================================
// 2. Tab autocompletes with highlighted item
// ===========================================================================

test.describe('Tab key with suggestion popup @editor', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await openPage(page, 'Getting Started')
  })

  test('[[ picker: Tab selects highlighted item (autocomplete)', async ({ page }) => {
    await focusBlock(page)
    await openPagePicker(page)

    await page.keyboard.type('Quick', { delay: 30 })
    await expect(
      activeSuggestionList(page).locator('[data-testid="suggestion-item"]', {
        hasText: 'Quick Notes',
      }),
    ).toBeVisible()

    // Tab should autocomplete (select first item)
    await page.keyboard.press('Tab')

    await expect(activeSuggestionPopup(page)).not.toBeVisible()
    // Scope to the active editor: `block-link-chip` also appears in the
    // block-tree sidebar (Quick Notes entry) so a root-level query hits two.
    await expect(
      page
        .locator('[data-testid="block-editor"] [data-testid="block-link-chip"]')
        .filter({ hasText: 'Quick Notes' }),
    ).toBeVisible()
  })

  test('Tab does NOT indent block when popup is open', async ({ page }) => {
    await focusBlock(page)

    await openSlashPicker(page)

    // Tab with popup open should select, not indent
    await page.keyboard.press('Tab')

    // Popup should close (command selected)
    await expect(activeSuggestionPopup(page)).not.toBeVisible()
  })
})

// ===========================================================================
// 3. Escape dismisses popup (not close editor)
// ===========================================================================

test.describe('Escape key with suggestion popup @editor', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await openPage(page, 'Getting Started')
  })

  test('Escape closes popup but keeps editor focused', async ({ page }) => {
    await focusBlock(page)
    await openPagePicker(page)

    // Press Escape — should dismiss popup, NOT unmount the editor
    await page.keyboard.press('Escape')

    // Popup should be gone
    await expect(activeSuggestionPopup(page)).not.toBeVisible()

    // Editor should still be mounted (contenteditable visible)
    await expect(
      page.locator('[data-testid="block-editor"] [contenteditable="true"]'),
    ).toBeVisible()
  })

  test('second Escape after popup dismissed closes the editor', async ({ page }) => {
    await focusBlock(page)
    await openPagePicker(page)

    // First Escape: dismiss popup
    await page.keyboard.press('Escape')
    await expect(activeSuggestionPopup(page)).not.toBeVisible()

    // Second Escape: close editor (return to static block)
    await page.keyboard.press('Escape')
    await expect(
      page.locator('[data-testid="block-editor"] [contenteditable="true"]'),
    ).not.toBeVisible()
  })
})

// ===========================================================================
// 4. Backspace edits query (not merge blocks)
// ===========================================================================

test.describe('Backspace key with suggestion popup @editor', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await openPage(page, 'Getting Started')
  })

  test('Backspace deletes query character instead of merging blocks', async ({ page }) => {
    const editor = await focusBlock(page)
    await openTagPicker(page)
    const work = activeSuggestionList(page)
      .getByTestId('suggestion-item')
      .filter({ hasText: /^work$/ })
    await expect(work).toBeVisible()

    // No tag holds an `x`, so `work` comes back only once the `x` is gone from the query.
    await page.keyboard.type('worx', { delay: 30 })
    await expect(editor).toHaveText(/ @worx$/)
    await expect(work).toHaveCount(0)
    await page.keyboard.press('Backspace')

    await expect(editor).toHaveText(/ @wor$/)
    await expect(work).toBeVisible()
  })
})

// ===========================================================================
// 5. Arrow keys navigate within popup
// ===========================================================================

test.describe('Arrow key navigation in popup @editor', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await openPage(page, 'Getting Started')
  })

  test('ArrowDown walks the slash menu row by row, as drawn', async ({ page }) => {
    await focusBlock(page)
    await openSlashPicker(page)

    const list = activeSuggestionList(page)
    const items = list.locator('[data-testid="suggestion-item"]')

    // First item should be selected by default
    await expect(items.first()).toHaveAttribute('aria-selected', 'true')

    // Down to EMBED, whose group the menu draws long before its place in the catalogue.
    const embed = await items.evaluateAll((rows) =>
      rows.findIndex((row) => row.id === 'suggestion-embed'),
    )
    expect(embed).toBeGreaterThan(1)
    for (let i = 1; i <= embed; i += 1) {
      await page.keyboard.press('ArrowDown')
      await expect(items.nth(i)).toHaveAttribute('aria-selected', 'true')
    }
    await expect(items.first()).toHaveAttribute('aria-selected', 'false')
  })
})
