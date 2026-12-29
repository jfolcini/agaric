// @real-backend
import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  activePopover,
  chooseSelectOption,
  createTagInView,
  expect,
  focusBlock,
  ipc,
  navigateToView,
  openPage,
  pickTagAction,
  saveBlock,
  tagField,
  test,
  waitForBoot,
} from './helpers'

/**
 * E2E tests for tag management flows.
 *
 * Covers:
 *  1. Tags view shows seed tags (work, personal, idea)
 *  2. Finding a tag in the field, and creating the name none has
 *  3. Tag deletion with confirmation dialog
 *  4. Tag insertion via @ picker in the block editor
 *  5. A tag colour kept by the tag's synced `color` property
 *
 * Seed data (`src/lib/tauri-mock/seed.ts`):
 *   Tags: work, personal, idea
 *   PAGE_GETTING_STARTED ("Getting Started") — 5 child blocks
 *   BLOCK_GS_4 contains #[TAG_WORK] and #[TAG_PERSONAL] tag refs
 */

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function navigateToTags(page: import('@playwright/test').Page) {
  await page
    .locator('[data-slot="sidebar"]')
    .getByRole('button', { name: 'Tags', exact: true })
    .click()
}

// ===========================================================================
// 1. Tags view shows seed tags
// ===========================================================================

test.describe('Tags view — seed tags @pages', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('Tags sidebar button navigates to tags view showing seed tags', async ({ page }) => {
    await navigateToTags(page)

    // All three seed tags should be visible via their stable data-testids
    // (the visible button text is `${tag.name} ${usage_count}`, e.g. "work 3",
    // so a getByText('work', { exact: true }) query does not match).
    await expect(page.getByTestId('tag-item-work')).toBeVisible()
    await expect(page.getByTestId('tag-item-personal')).toBeVisible()
    await expect(page.getByTestId('tag-item-idea')).toBeVisible()
  })

  test('anywhere on a row opens its tag, but on its ⋮', async ({ page }) => {
    await navigateToTags(page)
    const row = page.getByRole('listitem').filter({ has: page.getByTestId('tag-item-idea') })
    const box = await row.boundingBox()
    if (!box) throw new Error('the row is not laid out')
    const actions = page.getByRole('button', { name: 'Actions for idea', exact: true })
    await actions.click()
    await expect(page.getByRole('menu', { name: 'Actions for idea' })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('menu')).toHaveCount(0)

    await page.mouse.click(box.x + box.width * 0.7, box.y + 3)
    await expect(page.locator('[aria-label="Page title"]')).toHaveText('idea')
  })

  test('at 320 px a long name is cut, shows whole on hover, and leaves room for its ⋮', async ({
    page,
  }) => {
    const name = `long-${'winding-'.repeat(11)}name`
    await navigateToTags(page)
    await createTagInView(page, name)
    await page.setViewportSize({ width: 320, height: 700 })
    const text = page.getByTestId(`tag-item-${name}`).locator('[data-slot="truncated-text"]')
    await text.hover()
    await expect(text).toHaveAttribute('title', name)

    const actions = page.getByRole('button', { name: `Actions for ${name}`, exact: true })
    await expect(actions).toBeInViewport({ ratio: 1 })
    await actions.click()
    await page.getByRole('menuitem', { name: 'Delete tag', exact: true }).click()
    await expect(page.getByRole('dialog', { name: /^Delete the tag/ })).toBeVisible()
  })

  test('the field finds a tag as you type, and sorts by use, kept on return', async ({ page }) => {
    await navigateToTags(page)
    const names = () =>
      page
        .getByTestId(/^tag-item-/)
        .evaluateAll((els) =>
          els.map((el) => el.getAttribute('data-testid')?.replace('tag-item-', '')),
        )
    await expect.poll(names).toEqual(['idea', 'personal', 'work'])

    await tagField(page).fill('ERSON')
    await expect.poll(names).toEqual(['personal'])
    await tagField(page).fill('')

    await chooseSelectOption(page, 'Sort order', 'Most used')
    const uses = () =>
      page
        .locator('[data-testid^="tag-item-"] [data-slot="badge"] > span:last-child')
        .evaluateAll((els) => els.map((el) => Number(el.textContent)))
    const counts = await uses()
    expect(new Set(counts).size).toBeGreaterThan(1)
    expect(counts).toEqual(counts.toSorted((a, b) => b - a))
    await navigateToView(page, 'Pages')
    await navigateToTags(page)
    await expect.poll(uses).toEqual(counts)
  })
})

// ===========================================================================
// 2. Tag creation via TagList
// ===========================================================================

test.describe('Tag creation @pages', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await navigateToTags(page)
  })

  test('a name no tag has is offered as a new tag, which is there on return', async ({ page }) => {
    await createTagInView(page, 'urgent')

    // The new tag should appear in the list — query by stable data-testid so
    // the usage_count suffix in the button text does not confuse exact text match.
    await expect(page.getByTestId('tag-item-urgent')).toBeVisible()
    await navigateToView(page, 'Pages')
    await navigateToTags(page)
    await expect(page.getByTestId('tag-item-urgent')).toBeVisible()
    await tagField(page).fill('URGENT')
    await expect(page.getByTestId('tag-item-urgent')).toBeVisible()
    await expect(page.getByRole('button', { name: /^Create "#/ })).toHaveCount(0)
  })
})

// ===========================================================================
// 3. Tag deletion with confirmation
// ===========================================================================

test.describe('Tag deletion @pages', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await navigateToTags(page)
  })

  test('Delete tag opens confirmation dialog', async ({ page }) => {
    await pickTagAction(page, 'idea', 'Delete tag')

    // Confirmation dialog should appear
    await expect(page.getByText(/^Delete the tag “.+”\?$/)).toBeVisible()
    await expect(page.getByRole('button', { name: 'Cancel', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Delete tag', exact: true })).toBeVisible()
  })

  test('cancelling deletion keeps the tag', async ({ page }) => {
    await pickTagAction(page, 'idea', 'Delete tag')

    // Click Cancel
    await page.getByRole('button', { name: 'Cancel', exact: true }).click()

    // Tag should still be visible — query by stable data-testid.
    await expect(page.getByTestId('tag-item-idea')).toBeVisible()
  })

  test('confirming deletion removes the tag from the list', async ({ page }) => {
    await pickTagAction(page, 'idea', 'Delete tag')

    // Click Delete to confirm
    await page.getByRole('button', { name: 'Delete tag', exact: true }).click()

    // "idea" tag should no longer be visible
    await expect(page.getByTestId('tag-item-idea')).not.toBeVisible()

    // Other tags should still be present
    await expect(page.getByTestId('tag-item-work')).toBeVisible()
    await expect(page.getByTestId('tag-item-personal')).toBeVisible()
  })
})

// ===========================================================================
// 4. Tag insertion via @ picker
// ===========================================================================

test.describe('Tag insertion via @ picker @pages @editor', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('typing @ in editor opens tag suggestion list', async ({ page }) => {
    await openPage(page, 'Getting Started')
    const editor = await focusBlock(page)

    // Clear content and type @ to trigger tag picker
    await page.keyboard.press('Control+a')
    await editor.pressSequentially('test @')

    // The suggestion list should appear
    await expect(page.locator('[data-testid="suggestion-list"]')).toBeVisible({ timeout: 5000 })
  })

  test('selecting a tag from @ picker inserts tag-ref chip', async ({ page }) => {
    await openPage(page, 'Getting Started')
    const editor = await focusBlock(page)

    // Clear and type content then trigger @ picker
    await page.keyboard.press('Control+a')
    await editor.pressSequentially('tagged: ')
    await page.getByRole('button', { name: 'Insert tag' }).click()

    // Wait for suggestion list and select the first tag
    const suggestionList = page.locator('[data-testid="suggestion-list"]')
    await expect(suggestionList).toBeVisible({ timeout: 5000 })
    await suggestionList.locator('[data-testid="suggestion-item"]').first().click()

    // Verify tag-ref chip appears in the editor
    await expect(editor.locator('[data-testid="tag-ref-chip"]')).toBeVisible()
  })

  test('tag chip persists after saving the block', async ({ page }) => {
    await openPage(page, 'Getting Started')
    const editor = await focusBlock(page)

    // Insert a tag reference
    await page.keyboard.press('Control+a')
    await editor.pressSequentially('saved tag: ')
    await page.getByRole('button', { name: 'Insert tag' }).click()

    const suggestionList = page.locator('[data-testid="suggestion-list"]')
    await expect(suggestionList).toBeVisible({ timeout: 5000 })
    await suggestionList.locator('[data-testid="suggestion-item"]').first().click()
    await expect(editor.locator('[data-testid="tag-ref-chip"]')).toBeVisible()

    // Re-focus the editor so keyboard events reach TipTap, then save via Enter.
    // The product's Enter handler moves the roving editor to a newly-created
    // sibling below — use `saveBlock` which correctly waits for the specific
    // block-under-edit to transition to its static render, rather than the
    // (always-false) "no editor anywhere" assertion.
    await editor.click()
    await saveBlock(page)

    // Verify tag chip appears in the static render
    const staticBlock = page
      .locator('[data-testid="sortable-block"]')
      .first()
      .locator('[data-testid="block-static"]')
    await expect(staticBlock.locator('[data-testid="tag-ref-chip"]')).toBeVisible()
  })

  test('seed block GS_4 renders existing tag-ref chips', async ({ page }) => {
    await openPage(page, 'Getting Started')

    // GS_4 contains "Try tagging blocks with #[TAG_WORK] or #[TAG_PERSONAL]"
    // Find the block containing "Try tagging" text that has tag-ref-chips
    const gs4Block = page.locator('[data-testid="block-static"]', { hasText: 'Try tagging' })
    await expect(gs4Block).toBeVisible({ timeout: 5000 })

    // Should have 2 tag-ref chips rendered (work and personal)
    const tagChips = gs4Block.locator('[data-testid="tag-ref-chip"]')
    await expect(tagChips).toHaveCount(2, { timeout: 5000 })
  })
})

// ===========================================================================
// 5. @ picker — create new tag & Tab autocomplete
// ===========================================================================

test.describe('@ picker — create new tag & Tab autocomplete @pages @editor', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await openPage(page, 'Getting Started')
  })

  test('create new tag via @ picker', async ({ page }) => {
    const editor = await focusBlock(page)

    // Clear content and type @ followed by a tag name that doesn't exist
    await page.keyboard.press('Control+a')
    await editor.pressSequentially('hello @nonexistenttag', { delay: 30 })

    // The suggestion list should appear with a "Create" option
    const list = page.locator('[data-testid="suggestion-list"]')
    await expect(list).toBeVisible({ timeout: 5000 })

    const createItem = list.locator('[data-testid="suggestion-item"]', { hasText: /[Cc]reate/ })
    await expect(createItem).toBeVisible({ timeout: 5000 })

    // Click the Create option
    await createItem.click()

    // A tag-ref chip should appear in the editor
    await expect(editor.locator('[data-testid="tag-ref-chip"]')).toBeVisible({ timeout: 5000 })
  })

  // The exact lifecycle the fix targets: a tag created via the
  // `@` picker must (a) be space-scoped so a FRESH `@` search finds it as an
  // existing tag (not just a "Create" affordance), and (b) navigate when its
  // pill is clicked. Without the `SetProperty(space)` write in
  // `onCreateTag`, the new tag stays an ORPHAN — excluded from
  // `listAllTagsInSpace` (the picker index) — so step 2 would show only a
  // "Create" item and the tag would never surface in search.
  test('created tag surfaces in a fresh @ search and its pill navigates', async ({ page }) => {
    const editor = await focusBlock(page)

    // 1. Create a brand-new tag via the @ picker's Create option.
    await page.keyboard.press('Control+a')
    await editor.pressSequentially('crux @zzcruxtag', { delay: 30 })
    const list = page.locator('[data-testid="suggestion-list"]')
    await expect(list).toBeVisible({ timeout: 5000 })
    const createItem = list.locator('[data-testid="suggestion-item"]', { hasText: /[Cc]reate/ })
    await expect(createItem).toBeVisible({ timeout: 5000 })
    await createItem.click()
    const chip = editor.locator('[data-testid="tag-ref-chip"]', { hasText: 'zzcruxtag' })
    await expect(chip.first()).toBeVisible({ timeout: 5000 })

    // 2. A fresh @ search must now find the tag as an EXISTING match.
    //    When an exact match exists, `searchTags` OMITS the "Create" item, so
    //    the absence of a Create affordance (with a matching item present) is
    //    the space-scoping proof: an orphan tag would instead yield ONLY a
    //    Create item.
    await page.keyboard.type(' @zzcruxtag', { delay: 30 })
    await expect(list).toBeVisible({ timeout: 5000 })
    await expect(
      list.locator('[data-testid="suggestion-item"]', { hasText: 'zzcruxtag' }).first(),
    ).toBeVisible({ timeout: 5000 })
    await expect(
      list.locator('[data-testid="suggestion-item"]', { hasText: /[Cc]reate/ }),
    ).toHaveCount(0)

    // Dismiss the picker without inserting a second chip.
    await page.keyboard.press('Escape')

    // 3. Clicking the created tag's pill navigates to its tag page.
    //    The resolve cache was seeded on create, so the guard's fast path
    //    fires. `dispatchEvent('click')` is used for the atomic inline
    //    NodeView per the headless-pointer note in inner-links.spec.ts.
    await chip.first().dispatchEvent('click')
    await expect(page.locator('[aria-label="Page title"]', { hasText: 'zzcruxtag' })).toBeVisible({
      timeout: 5000,
    })
  })

  test('Tab autocomplete with @ picker', async ({ page }) => {
    const editor = await focusBlock(page)

    // Clear and type partial content, then use the Insert tag button
    await page.keyboard.press('Control+a')
    await editor.pressSequentially('autocomplete: ')
    await page.getByRole('button', { name: 'Insert tag' }).click()

    // Wait for the suggestion list to appear
    const list = page.locator('[data-testid="suggestion-list"]')
    await expect(list).toBeVisible({ timeout: 5000 })

    // Type partial query to filter down to "work"
    await page.keyboard.type('wor', { delay: 30 })
    const workItem = list.locator('[data-testid="suggestion-item"]', { hasText: 'work' })
    await expect(workItem).toBeVisible({ timeout: 5000 })

    // Select by clicking the filtered suggestion (autocomplete behaviour)
    await workItem.click()

    // A tag-ref chip with "work" should appear in the editor
    await expect(editor.locator('[data-testid="tag-ref-chip"]', { hasText: 'work' })).toBeVisible({
      timeout: 5000,
    })
  })
})

test.describe('Tag colour from the synced property (#6544) @pages', () => {
  test('keeps a tag colour with localStorage cleared, after leaving the view', async ({ page }) => {
    await waitForBoot(page)
    await navigateToTags(page)
    const badge = page.getByTestId('tag-item-idea').locator('[data-slot="badge"]')
    const colour = () => badge.evaluate((el) => el.style.getPropertyValue('--tag-color'))
    const rose = 'var(--accent-rose, var(--accent-current))'

    await pickTagAction(page, 'idea', 'Set tag color')
    await activePopover(page).getByRole('radio', { name: 'Rose' }).click()
    await expect.poll(colour).toBe(rose)

    // Only the property can keep the colour now.
    await page.evaluate(() => localStorage.removeItem('tag-colors'))
    await navigateToView(page, 'Journal')
    await navigateToTags(page)
    await expect.poll(colour).toBe(rose)
    const scope = { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL }
    expect(await ipc<string[]>(page, 'list_property_values', { key: 'color', scope })).toContain(
      'accent-rose',
    )
  })
})
