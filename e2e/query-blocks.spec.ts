// @real-backend
import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  expect,
  focusBlock,
  openPage,
  pageTitle,
  reopenPage,
  replaceEditorText,
  saveBlock,
  seedSearchBlocks,
  test,
  typeSlashCommand,
  waitForBoot,
  writeQueryBlock,
} from './helpers'

/**
 * E2E tests for query blocks — created via the /query slash command.
 *
 * A query block's content looks like `{{query tag:work}}` or
 * `{{query property:context=@office}}`. The StaticBlock component detects
 * this pattern and renders a <QueryResult> widget that executes the query
 * against the backend (mock IPC in E2E) and displays matching blocks.
 *
 * Seed data (`src/lib/tauri-mock/seed.ts`):
 *   TAG_WORK  ("work")     — applied to BLOCK_PROJ_1, BLOCK_PROJ_2, BLOCK_MTG_1
 *   TAG_PERSONAL ("personal") — applied to BLOCK_DAILY_3
 *   Properties:
 *     BLOCK_MTG_1: context=@office, project=alpha
 *     BLOCK_MTG_2: context=@remote, project=beta
 */

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
//
// The canonical race-free `typeSlashCommand` helper lives in `./helpers` and
// is imported above. See the JSDoc there for the split-keystroke rationale
// (it avoids the slash-extension's 200ms single-match auto-execute timer).

// ===========================================================================
// 1. Creating a query block via /query slash command
// ===========================================================================

test.describe('Query block creation @editor @search', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await openPage(page, 'Getting Started')
  })

  test('/query slash command opens the visual builder and inserts a query on save (#215)', async ({
    page,
  }) => {
    await focusBlock(page)
    await replaceEditorText(page, '')
    const list = await typeSlashCommand(page, 'query')

    // The QUERY command should be visible in the suggestion list
    await expect(
      list.locator('[data-testid="suggestion-item"]', { hasText: 'QUERY' }),
    ).toBeVisible()

    // Selecting it opens the visual builder instead of dumping raw syntax.
    await page.keyboard.press('Enter')

    // Build a tag query and insert it.
    await page.getByRole('dialog').getByRole('option', { name: 'work', exact: true }).click()
    await page.getByRole('button', { name: 'Insert query' }).click()

    // The block now renders as a QueryResult.
    const firstBlock = page.locator('[data-testid="sortable-block"]').first()
    await expect(firstBlock.locator('[data-testid="query-result"]')).toBeVisible({ timeout: 5000 })
    // It stays so once the dialog is gone: what is typed next is not added to the query.
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await page.keyboard.type('notes')
    await expect(page.getByTestId('block-editor')).toHaveCount(0)
    await expect(firstBlock.locator('[data-testid="query-result"]')).toBeVisible()
    await reopenPage(page, 'Getting Started')
    await expect(firstBlock.getByTestId('query-result')).toContainText('result')
  })

  test('/query opens on the search field, and Escape goes back to the line', async ({ page }) => {
    await focusBlock(page)
    await replaceEditorText(page, 'My notes')
    await typeSlashCommand(page, 'query')
    await page.keyboard.press('Enter')
    const dialog = page.getByRole('dialog')
    await expect(dialog.getByRole('combobox')).toBeFocused()
    await page.keyboard.type('wor')
    await expect(dialog.getByRole('option')).toHaveCount(1)

    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await page.keyboard.type('and more')
    await expect(page.getByTestId('block-editor')).toContainText(/My notes\s+and more/)
  })

  test('typing {{ opens the visual builder and inserts a query on save (#215)', async ({
    page,
  }) => {
    await focusBlock(page)
    await page.keyboard.press('ControlOrMeta+a')

    // Typing `{{` surfaces the embed-query affordance in the suggestion list.
    await page.keyboard.type('{{', { delay: 20 })
    const list = page.locator('[data-testid="suggestion-list"]').last()
    await expect(
      list.locator('[data-testid="suggestion-item"]', { hasText: 'Insert query' }),
    ).toBeVisible()

    // Selecting it opens the visual builder (same path as /query).
    await page.keyboard.press('Enter')

    await page.getByRole('dialog').getByRole('option', { name: 'work', exact: true }).click()
    await page.getByRole('button', { name: 'Insert query' }).click()

    const firstBlock = page.locator('[data-testid="sortable-block"]').first()
    await expect(firstBlock.locator('[data-testid="query-result"]')).toBeVisible({ timeout: 5000 })
  })

  test('/query in a block with text keeps it and puts the query in a new block below', async ({
    page,
  }) => {
    await focusBlock(page)
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.type('open work ', { delay: 20 })
    await typeSlashCommand(page, 'query')
    await page.keyboard.press('Enter')
    await page.getByRole('dialog').getByRole('option', { name: 'work', exact: true }).click()
    await page.getByRole('button', { name: 'Insert query' }).click()

    await reopenPage(page, 'Getting Started')
    const blocks = page.locator('[data-testid="sortable-block"]')
    await expect(blocks.nth(0)).toContainText('open work')
    await expect(blocks.nth(0).getByTestId('query-result')).toHaveCount(0)
    await expect(blocks.nth(1).getByTestId('query-result')).toContainText('4 result')
  })

  test('the builder picks a backlink target by page title', async ({ page }) => {
    await focusBlock(page)
    await replaceEditorText(page, '')
    await typeSlashCommand(page, 'query')
    await page.keyboard.press('Enter')

    await page.getByRole('radio', { name: 'Incoming links' }).click()
    const target = page.getByRole('group', { name: 'Target page' })
    await target.getByRole('textbox', { name: 'Search pages' }).fill('Getting')
    await target.getByRole('button', { name: 'Getting Started' }).click()
    await expect(page.getByTestId('readable-preview')).toHaveText(
      'Blocks that link to Getting Started',
    )
    await page.getByRole('button', { name: 'Insert query' }).click()

    // The block stores the page's id: the one block linking to Getting Started
    // sits on Quick Notes, and it is still listed after leaving the page.
    await reopenPage(page, 'Getting Started')
    const queryResult = page
      .locator('[data-testid="sortable-block"]')
      .first()
      .locator('[data-testid="query-result"]')
    await expect(queryResult).toContainText('1 result', { timeout: 5000 })
    await expect(queryResult.locator('[data-testid="query-result-item"]')).toContainText(
      'These notes complement the',
    )
  })

  test('/query block renders QueryResult after save', async ({ page }) => {
    await focusBlock(page)

    // Clear the editor content and type a complete query block
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.type('{{query tag:work}}', { delay: 20 })

    // Save the block
    await saveBlock(page)

    // The first block should now render as a QueryResult component
    const firstBlock = page.locator('[data-testid="sortable-block"]').first()
    await expect(firstBlock.locator('[data-testid="query-result"]')).toBeVisible({ timeout: 5000 })
  })

  // A structured `v2:` block (authored by the advanced nested builder) is a
  // base64url payload that runs through the rich `run_advanced_query` engine.
  // `{filter: And[]}` is the match-everything tree, so it renders a QueryResult
  // labelled as an Advanced query against the seed space.
  test('structured v2 query block renders via the rich engine', async ({ page }) => {
    await focusBlock(page)
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.type('{{query v2:eyJmaWx0ZXIiOnsidHlwZSI6IkFuZCIsImNoaWxkcmVuIjpbXX19}}', {
      delay: 20,
    })
    await saveBlock(page)

    const firstBlock = page.locator('[data-testid="sortable-block"]').first()
    const result = firstBlock.locator('[data-testid="query-result"]')
    await expect(result).toBeVisible({ timeout: 5000 })
    // The opaque payload renders as the labelled Advanced-query badge, not raw text.
    await expect(result.getByText(/Advanced query/i)).toBeVisible()
  })
})

// ===========================================================================
// 2. Tag-based query (tag:work)
// ===========================================================================

test.describe('Tag-based query blocks @editor @search', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await openPage(page, 'Getting Started')
  })

  test('tag:work query shows matching blocks', async ({ page }) => {
    await focusBlock(page)

    // Replace block content with a tag query
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.type('{{query tag:work}}', { delay: 20 })
    await saveBlock(page)

    // The QueryResult should be visible and show results
    const firstBlock = page.locator('[data-testid="sortable-block"]').first()
    const queryResult = firstBlock.locator('[data-testid="query-result"]')
    await expect(queryResult).toBeVisible({ timeout: 5000 })

    // Wait for results to load (should show count, not "...")

    // Seed data has 3 blocks tagged with TAG_WORK:
    //   BLOCK_PROJ_1 ("Ship v2.0 release")
    //   BLOCK_PROJ_2 ("Fix login bug")
    //   BLOCK_MTG_1 ("Weekly standup notes")
    // and BLOCK_GS_4 names it inline (`#[TAG_WORK]`), which counts too.
    await expect(queryResult).toContainText('4 result', { timeout: 5000 })

    // Verify specific result items are rendered
    await expect(
      queryResult.locator('[data-testid="query-result-item"]', { hasText: 'Ship v2.0 release' }),
    ).toBeVisible()
    await expect(
      queryResult.locator('[data-testid="query-result-item"]', { hasText: 'Fix login bug' }),
    ).toBeVisible()
    await expect(
      queryResult.locator('[data-testid="query-result-item"]', { hasText: 'Weekly standup notes' }),
    ).toBeVisible()

    // Among a page's blocks the rows stay compact: py-1.5 around a text-sm line.
    const row = await queryResult
      .locator('[data-testid="query-result-item"]', { hasText: 'Weekly standup notes' })
      .boundingBox()
    expect(row?.height).toBe(32)
  })

  test('tag:personal query shows matching blocks', async ({ page }) => {
    await focusBlock(page)

    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.type('{{query tag:personal}}', { delay: 20 })
    await saveBlock(page)

    const firstBlock = page.locator('[data-testid="sortable-block"]').first()
    const queryResult = firstBlock.locator('[data-testid="query-result"]')
    await expect(queryResult).toBeVisible({ timeout: 5000 })

    // Wait for loading to complete

    // Seed data has 1 block tagged with TAG_PERSONAL, BLOCK_DAILY_3 ("Buy groceries"),
    // and BLOCK_GS_4 names it inline.
    await expect(queryResult).toContainText('2 result', { timeout: 5000 })
    await expect(
      queryResult.locator('[data-testid="query-result-item"]', { hasText: 'Buy groceries' }),
    ).toBeVisible()
  })

  test('tag query with no matches shows empty state', async ({ page }) => {
    await focusBlock(page)

    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.type('{{query tag:nonexistenttag}}', { delay: 20 })
    await saveBlock(page)

    const firstBlock = page.locator('[data-testid="sortable-block"]').first()
    const queryResult = firstBlock.locator('[data-testid="query-result"]')
    await expect(queryResult).toBeVisible({ timeout: 5000 })

    // Wait for loading to complete

    // Should show "No results" for a non-matching tag
    await expect(queryResult).toContainText('0 result', { timeout: 5000 })
    await expect(queryResult.locator('text=No results')).toBeVisible()
  })
})

// ===========================================================================
// 3. Property-based query (property:key=value)
// ===========================================================================

test.describe('Property-based query blocks @editor @search', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await openPage(page, 'Getting Started')
  })

  test('property:context=@office query shows matching blocks', async ({ page }) => {
    await focusBlock(page)

    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.type('{{query property:context=@office}}', { delay: 20 })
    await saveBlock(page)

    const firstBlock = page.locator('[data-testid="sortable-block"]').first()
    const queryResult = firstBlock.locator('[data-testid="query-result"]')
    await expect(queryResult).toBeVisible({ timeout: 5000 })

    // Wait for loading to complete

    // Seed data: BLOCK_MTG_1 has context=@office
    await expect(queryResult).toContainText('1 result', { timeout: 5000 })
    await expect(
      queryResult.locator('[data-testid="query-result-item"]', { hasText: 'Weekly standup notes' }),
    ).toBeVisible()
  })

  test('property:project=beta query shows matching blocks', async ({ page }) => {
    await focusBlock(page)

    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.type('{{query property:project=beta}}', { delay: 20 })
    await saveBlock(page)

    const firstBlock = page.locator('[data-testid="sortable-block"]').first()
    const queryResult = firstBlock.locator('[data-testid="query-result"]')
    await expect(queryResult).toBeVisible({ timeout: 5000 })

    // Wait for loading to complete

    // Seed data: BLOCK_MTG_2 has project=beta
    await expect(queryResult).toContainText('1 result', { timeout: 5000 })
    await expect(
      queryResult.locator('[data-testid="query-result-item"]', {
        hasText: 'Design review feedback',
      }),
    ).toBeVisible()
  })
})

// ===========================================================================
// 4. Legacy query syntax (type:tag expr:prefix)
// ===========================================================================

test.describe('Legacy query syntax @editor @search', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await openPage(page, 'Getting Started')
  })

  test('type:tag expr:work query renders matching blocks', async ({ page }) => {
    await focusBlock(page)

    // Use the legacy explicit-type syntax that /query slash command templates
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.type('{{query type:tag expr:work}}', { delay: 20 })
    await saveBlock(page)

    const firstBlock = page.locator('[data-testid="sortable-block"]').first()
    const queryResult = firstBlock.locator('[data-testid="query-result"]')
    await expect(queryResult).toBeVisible({ timeout: 5000 })

    // Wait for loading to complete

    // The 3 blocks tagged with "work" and BLOCK_GS_4, which names it inline
    await expect(queryResult).toContainText('4 result', { timeout: 5000 })
  })

  test('type:property key:context value:@remote query renders matching blocks', async ({
    page,
  }) => {
    await focusBlock(page)

    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.type('{{query type:property key:context value:@remote}}', { delay: 20 })
    await saveBlock(page)

    const firstBlock = page.locator('[data-testid="sortable-block"]').first()
    const queryResult = firstBlock.locator('[data-testid="query-result"]')
    await expect(queryResult).toBeVisible({ timeout: 5000 })

    // Wait for loading to complete

    // Seed data: BLOCK_MTG_2 has context=@remote
    await expect(queryResult).toContainText('1 result', { timeout: 5000 })
  })

  test('type:backlinks lists the blocks linking to the target, not its children', async ({
    page,
  }) => {
    await focusBlock(page)

    // Getting Started (PAGE01) has child blocks; the one block linking to it
    // sits on Quick Notes.
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.type('{{query type:backlinks target:00000000000000000000PAGE01}}', {
      delay: 20,
    })
    await saveBlock(page)

    const firstBlock = page.locator('[data-testid="sortable-block"]').first()
    const queryResult = firstBlock.locator('[data-testid="query-result"]')
    const items = queryResult.locator('[data-testid="query-result-item"]')
    await expect(queryResult).toContainText('1 result', { timeout: 5000 })
    await expect(items).toHaveCount(1)
    await expect(items.first()).toContainText('These notes complement the')
  })
})

// ===========================================================================
// 4b. Backlinks query in table mode: column sort and Load more
// ===========================================================================

test.describe('Backlinks query sort and pagination @editor @search', () => {
  // Meetings (`SEED_IDS.PAGE_MEETINGS`, src/lib/tauri-mock/seed.ts) has no
  // referrers in the seed, so the seeded blocks below are the whole set.
  const PAGE_MEETINGS = SEED_IDS.PAGE_MEETINGS
  const pad = (n: number): string => String(n).padStart(2, '0')
  const odds = Array.from({ length: 28 }, (_, i) => pad(2 * i + 1))
  const evens = Array.from({ length: 27 }, (_, i) => pad(2 * i + 2))
  // Odds are created before evens, so the default newest-id-first order is not
  // the content order: the first 50 rows are every even plus the odds 55..11.
  const byIdDesc = [...odds, ...evens].toReversed()
  const firstPage = byIdDesc.slice(0, 50)
  const ascending = byIdDesc.toSorted()
  const descending = ascending.toReversed()
  const rowsFor = (labels: string[]): RegExp[] =>
    labels.map((n) => new RegExp(`^Referrer ${n} links`))

  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    // More referrers than one `useQueryExecution` page (`PAGE_SIZE`) holds.
    await seedSearchBlocks(
      page,
      [...odds, ...evens].map((n) => ({ content: `Referrer ${n} links [[${PAGE_MEETINGS}]]` })),
    )
    await openPage(page, 'Getting Started')
  })

  test('sorts the referrers by a column and Load more fetches the rest', async ({ page }) => {
    await focusBlock(page)
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.type(`{{query type:backlinks target:${PAGE_MEETINGS} table:true}}`, {
      delay: 20,
    })
    await saveBlock(page)

    const queryResult = page
      .locator('[data-testid="sortable-block"]')
      .first()
      .locator('[data-testid="query-result"]')
    const table = queryResult.getByRole('table')
    const rows = table.getByRole('rowgroup').last().getByRole('row')
    const contentHeader = table.getByRole('columnheader', { name: /^Sort by Content/ })
    const loadMore = queryResult.getByRole('button', { name: 'Load more', exact: true })

    await expect(queryResult).toContainText('first 50 loaded')
    await expect(rows).toHaveText(rowsFor(firstPage))
    await expect(contentHeader).toHaveAttribute('aria-sort', 'none')

    await contentHeader.getByRole('button', { name: 'Sort by Content' }).click()
    await expect(contentHeader).toHaveAttribute('aria-sort', 'ascending')
    await expect(rows).toHaveText(rowsFor(ascending.slice(0, 50)))

    await contentHeader.getByRole('button', { name: 'Sort by Content' }).click()
    await expect(contentHeader).toHaveAttribute('aria-sort', 'descending')
    await expect(rows).toHaveText(rowsFor(descending.slice(0, 50)))

    await loadMore.click()
    await expect(rows).toHaveText(rowsFor(descending))
    await expect(loadMore).toHaveCount(0)
    await expect(queryResult).toContainText('55 results')
    await expect(contentHeader).toHaveAttribute('aria-sort', 'descending')

    // The query block keeps the sort; on return it re-fetches every loaded page.
    await reopenPage(page, 'Getting Started')
    await expect(queryResult).toContainText('55 results')
    await expect(rows).toHaveText(rowsFor(descending))
    await expect(contentHeader).toHaveAttribute('aria-sort', 'descending')
    await expect(loadMore).toHaveCount(0)
  })
})

// ===========================================================================
// 5. QueryResult collapse/expand interaction
// ===========================================================================

test.describe('Query result interactions @editor @search', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await openPage(page, 'Getting Started')
  })

  test('query result header shows expression and can be collapsed', async ({ page }) => {
    await focusBlock(page)

    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.type('{{query tag:work}}', { delay: 20 })
    await saveBlock(page)

    const firstBlock = page.locator('[data-testid="sortable-block"]').first()
    const queryResult = firstBlock.locator('[data-testid="query-result"]')
    await expect(queryResult).toBeVisible({ timeout: 5000 })

    // Wait for results to load

    // The header shows the expression as filter pills.
    await expect(queryResult.getByText('tag: work', { exact: true })).toBeVisible()

    // Results should be visible initially
    await expect(queryResult.locator('[data-testid="query-result-item"]').first()).toBeVisible()

    // Click the chevron to collapse
    await queryResult.locator('button').first().click()

    // Results should be hidden after collapse
    await expect(queryResult.locator('[data-testid="query-result-item"]')).not.toBeVisible()
  })

  test('a press on a result opens it, not the query', async ({ page }) => {
    const query = await writeQueryBlock(page, 'tag:work')
    const result = query.getByTestId('query-result-item').filter({ hasText: 'Projects' }).first()
    // The text, which is no control of its own.
    await result.click({ position: { x: 80, y: 10 } })
    await expect(pageTitle(page)).toHaveText('Projects')
  })

  test('a press beside a short title in a table opens the result too', async ({ page }) => {
    const query = await writeQueryBlock(page, 'tag:work table:true')
    const title = query.getByRole('cell').filter({ hasText: 'Fix login bug' })
    const box = await title.boundingBox()
    await title.click({ position: { x: (box?.width ?? 0) - 6, y: 3 } })
    await expect(pageTitle(page)).toHaveText('Projects')
  })

  test('in a narrow pane a table’s titles leave room for its values', async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 800 })
    await seedSearchBlocks(page, [
      {
        content: 'A long title that would take more than the whole pane if it could',
        todo: 'TODO',
      },
    ])
    const query = await writeQueryBlock(page, 'state:TODO table:true')
    await query
      .getByRole('button', {
        name: 'A long title that would take more than the whole pane if it could',
        exact: true,
      })
      .click({ modifiers: ['Shift'] })
    await expect(page.getByRole('complementary', { name: /^Side pane/ })).toBeVisible()
    const share = await query.locator('table').evaluate((table) => {
      const box = table.closest('[data-slot="scroll-area-viewport"]')?.clientWidth ?? 0
      return (table.querySelector('tbody td')?.clientWidth ?? 0) / box
    })
    expect(share).toBeLessThan(0.5)
  })

  test('query result shows the task checkbox for task blocks', async ({ page }) => {
    await focusBlock(page)

    // Query for blocks tagged "work" — BLOCK_PROJ_1 is TODO, BLOCK_PROJ_2 is DOING
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.type('{{query tag:work}}', { delay: 20 })
    await saveBlock(page)

    const firstBlock = page.locator('[data-testid="sortable-block"]').first()
    const queryResult = firstBlock.locator('[data-testid="query-result"]')
    await expect(queryResult).toBeVisible({ timeout: 5000 })

    // Wait for loading to complete

    // Seed data: BLOCK_PROJ_1 (TODO), BLOCK_PROJ_2 (DOING) have todo_state set.
    // A row draws the block's checkbox for its state, and its name says it.
    await expect(queryResult.getByTestId('task-checkbox-todo')).toBeVisible()
    await expect(queryResult.getByTestId('task-checkbox-doing')).toBeVisible()
    await expect(queryResult.getByRole('listitem', { name: /^TODO / })).toHaveCount(1)
    await expect(queryResult.getByRole('listitem', { name: /^DOING / })).toHaveCount(1)
  })
})

// ===========================================================================
// 6. Query results update when matching blocks change
// ===========================================================================

test.describe('Query result reactivity @editor @search', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await openPage(page, 'Getting Started')
  })

  test('editing a query block expression updates the results', async ({ page }) => {
    // First, create a tag:work query
    await focusBlock(page)
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.type('{{query tag:work}}', { delay: 20 })
    await saveBlock(page)

    const firstBlock = page.locator('[data-testid="sortable-block"]').first()
    let queryResult = firstBlock.locator('[data-testid="query-result"]')
    await expect(queryResult).toBeVisible({ timeout: 5000 })

    // Should show 4 results for tag:work (one names it inline)
    await expect(queryResult).toContainText('4 result', { timeout: 5000 })

    // Now click the header to re-enter edit mode and change to tag:personal
    await queryResult.getByText('tag: work', { exact: true }).click()
    const editor = page.locator('[data-testid="block-editor"] [contenteditable="true"]')
    await expect(editor).toBeFocused()

    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.type('{{query tag:personal}}', { delay: 20 })
    await saveBlock(page)

    // The query should now show 2 results for tag:personal (one names it inline)
    queryResult = firstBlock.locator('[data-testid="query-result"]')
    await expect(queryResult).toBeVisible({ timeout: 5000 })
    await expect(queryResult).toContainText('2 result', { timeout: 5000 })
    await expect(
      queryResult.locator('[data-testid="query-result-item"]', { hasText: 'Buy groceries' }),
    ).toBeVisible()
  })
})
