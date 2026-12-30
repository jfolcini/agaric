import { expect, test } from './helpers'

/**
 * In the Journal (Day/Week/Month) views the per-block gutter controls
 * (drag handle, history, delete) must reveal ONLY for the block the user is
 * engaging (hover / focus-within / multi-select / open editor), exactly like
 * the page editor. The regression: `DaySection` wrapped the whole `BlockTree`
 * in a bare `group`, and Tailwind `group-hover:` matches ANY ancestor with the
 * `group` class — so hovering anywhere in the day revealed EVERY row's controls
 * at once. The existing #370 test only covered the page editor (no such
 * wrapper), so it stayed green. This spec exercises the journal render path.
 */

/** Add a block to the (default) journal daily view via the Add block button. */
async function addJournalBlock(page: import('@playwright/test').Page, text: string) {
  await page
    .getByRole('button', { name: /add block/i })
    .first()
    .click()
  const editor = page.getByRole('textbox', { name: 'Block editor' })
  await expect(editor).toBeFocused()
  await page.keyboard.type(text)
  await page.keyboard.press('Enter')
  // The new line under it takes the editor, and goes again when it is left empty.
  await expect(page.getByTestId('block-static').filter({ hasText: text })).toBeVisible()
  await expect(editor).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(editor).toHaveCount(0)
}

const dragHandleOpacity = (block: import('@playwright/test').Locator) =>
  block
    .locator('[data-testid="drag-handle"]')
    .evaluate((el) => Number.parseFloat(getComputedStyle(el as HTMLElement).opacity))

test.describe('Journal gutter controls reveal per-block (#1243) @editor @journal', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/')
    await expect(page.getByRole('button', { name: 'Journal', exact: true })).toBeVisible()
  })

  test('hovering one block reveals only its own gutter controls, not every block', async ({
    page,
  }) => {
    const blocks = page.locator('[data-testid="sortable-block"]')
    await expect(page.getByText('Buy groceries')).toBeVisible()
    const seeded = await blocks.count()
    await addJournalBlock(page, 'Alpha journal block')
    await addJournalBlock(page, 'Bravo journal block')
    await expect(blocks).toHaveCount(seeded + 2)

    const first = blocks.nth(0)
    const second = blocks.nth(1)

    // At rest (cursor parked off the list), no grip is painted on any row.
    await page.mouse.move(0, 0)
    await expect.poll(() => dragHandleOpacity(first)).toBe(0)
    await expect.poll(() => dragHandleOpacity(second)).toBe(0)

    // Hovering the SECOND block reveals ONLY its own handle …
    await second.hover()
    await expect.poll(() => dragHandleOpacity(second)).toBe(1)
    // … the sibling row stays hidden (the regression revealed every
    // row at once because a `group` ancestor wrapped the whole day).
    await expect.poll(() => dragHandleOpacity(first)).toBe(0)
  })
})
