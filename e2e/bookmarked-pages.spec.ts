// @real-backend
import { devices, type Locator, type Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  createPageFromPagesView,
  dragBlock,
  dragBlockTouch,
  expect,
  ipc,
  navigateToView,
  openMobileSidebar,
  openPage,
  test,
  waitForBoot,
} from './helpers'

/**
 * E2E coverage for the PageBrowser's unified
 * `Starred` + `Pages` model.
 *
 * The PageBrowser used to ship a toolbar Star toggle that filtered the
 * list down to starred pages only. That toggle was replaced with
 * always-visible grouping: starred pages render on top under a
 * `Starred` section header, non-starred under `Other pages`, and sort
 * applies independently within each group. A later change then unified the
 * two organising axes (favourites vs hierarchy) into a stable
 * two-section model: `Starred` (flat, conditional) + `Pages` (single
 * section interleaving top-level flat pages and namespace roots). A
 * starred-and-namespaced page renders twice — once flat in `Starred`
 * with its full `work/foo` title, once nested under `Pages` in its
 * namespace position.
 *
 * Seed data (tauri-mock seed):
 *   PAGE_GETTING_STARTED ("Getting Started")
 *   PAGE_QUICK_NOTES ("Quick Notes")
 *   PAGE_DAILY (today's date)
 *   PAGE_PROJECTS ("Projects")
 *   PAGE_MEETINGS ("Meetings")
 *
 * Five seeded pages, none contain `/` so there is no folder
 * on mount. A bookmark is the page's `bookmark` property, whose number is its
 * place in the sidebar.
 */

// Seed ids (`src/lib/tauri-mock/seed.ts`), in the order the reorder specs bookmark them.
const BOOKMARKED = [
  SEED_IDS.PAGE_QUICK_NOTES, // Quick Notes
  SEED_IDS.PAGE_PROJECTS, // Projects
  SEED_IDS.PAGE_MEETINGS, // Meetings
]

/**
 * Leave the seed pages in the device's old localStorage bookmark list, then
 * boot: the one-time migration moves them into the `bookmark` property, in
 * that order, and deletes the list.
 */
async function bookmarkSeedPages(page: Page): Promise<void> {
  await page.evaluate(
    (ids) => window.localStorage.setItem('starred-pages', JSON.stringify(ids)),
    BOOKMARKED,
  )
  await waitForBoot(page)
  await expect
    .poll(() => storedBookmarkOrder(page))
    .toEqual(['Quick Notes', 'Projects', 'Meetings'])
  expect(await page.evaluate(() => window.localStorage.getItem('starred-pages'))).toBeNull()
}

/** The bookmarked pages' titles as the backend orders them, by the property's number. */
async function storedBookmarkOrder(page: Page): Promise<string[]> {
  const { items } = await ipc<{ items: Array<{ id: string; content: string | null }> }>(
    page,
    'query_by_property',
    {
      request: {
        key: 'bookmark',
        valueText: null,
        valueDate: null,
        operator: null,
        cursor: null,
        limit: 50,
        excludeParentId: null,
        contentNonEmpty: null,
        blockType: 'page',
        valueTextIn: null,
        valueDateRange: null,
        excludeTodoStates: null,
      },
      scope: { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL },
    },
  )
  const props = await ipc<Record<string, Array<{ key: string; value_num: number | null }>>>(
    page,
    'get_batch_properties',
    { blockIds: items.map((item) => item.id) },
  )
  const order = (id: string) =>
    props[id]?.find((p) => p.key === 'bookmark')?.value_num ?? Number.NaN
  return items.toSorted((a, b) => order(a.id) - order(b.id)).map((item) => item.content ?? '')
}

/** The sidebar's bookmark rows (the open buttons, not the remove actions). */
function sidebarBookmarkRows(scope: Page | Locator) {
  return scope.getByTestId('sidebar-bookmarks').locator('[data-sidebar="menu-button"]')
}

/** What ends a sidebar row is in the middle of the row and level with its name. */
async function expectMiddleOfRow(end: Locator, name: string): Promise<void> {
  // One read: a sidebar that shifts between two would read as an offset.
  const read = await end.evaluate((el) => {
    const row = el
      .closest('[data-sidebar="menu-item"]')
      ?.querySelector('[data-sidebar="menu-button"]')
    const label = row?.querySelector(':scope > span:last-of-type')
    if (!row || !label) throw new Error('not a sidebar row')
    const middle = (of: Element) => {
      const box = of.getBoundingClientRect()
      return box.top + box.height / 2
    }
    return {
      name: label.textContent,
      offRow: Math.abs(middle(el) - middle(row)),
      offName: Math.abs(middle(el) - middle(label)),
    }
  })
  expect(read.name).toBe(name)
  expect(read.offRow).toBeLessThanOrEqual(1)
  expect(read.offName).toBeLessThanOrEqual(1)
}

/** The first bookmark's remove button and the Trash row's count, one block trashed. */
async function expectRowEndsInTheMiddle(scope: Page | Locator): Promise<void> {
  await expectMiddleOfRow(
    scope.getByRole('button', { name: 'Remove Quick Notes from bookmarks', exact: true }),
    'Quick Notes',
  )
  await expect(scope.getByRole('button', { name: 'Trash, 1 item', exact: true })).toBeVisible()
  await expectMiddleOfRow(scope.locator('[data-sidebar="menu-badge"]'), 'Trash')
}

async function openPagesView(page: import('@playwright/test').Page) {
  await page
    .locator('[data-slot="sidebar"]')
    .getByRole('button', { name: 'Pages', exact: true })
    .click()
  // Wait for the page-list grid to render (flipped from
  // `role="listbox"` so the mixed-mode flat/tree rows have a uniform
  // ARIA contract).
  await expect(page.getByRole('grid')).toBeVisible()
}

test.describe(' + PageBrowser unified Bookmarks + Pages model @pages @mobile', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('no Bookmarks header when nothing is bookmarked; Pages still renders', async ({ page }) => {
    await openPagesView(page)

    // The `Starred` section is hidden because it would be empty.
    await expect(page.locator('[data-page-section="starred"]')).toHaveCount(0)
    // The `Pages` section renders all flat seeded pages.
    await expect(page.locator('[data-page-section="pages"]')).toBeVisible()
    // The viewport's accessible name reflects the non-grouped state.
    const grid = page.getByRole('grid')
    await expect(grid).toHaveAttribute('aria-label', 'Page list')
  })

  test('bookmarking a page surfaces the Bookmarks header and moves the row to the top', async ({
    page,
  }) => {
    await openPagesView(page)

    // Locate "Quick Notes" via its row + click its star toggle.
    const quickNotesRow = page.locator('[data-page-item]:has-text("Quick Notes")')
    await quickNotesRow.locator('.star-toggle').click()

    // Starred header is now visible.
    await expect(page.locator('[data-page-section="starred"]')).toBeVisible()
    // Pages header is also visible (non-starred remain).
    await expect(page.locator('[data-page-section="pages"]')).toBeVisible()

    // Quick Notes is now the first page row in the grid.
    const firstPageRow = page.locator('[data-page-item]').first()
    await expect(firstPageRow).toContainText('Quick Notes')
    await expect(firstPageRow).toHaveAttribute('data-starred', 'true')

    // Viewport aria-label reflects the grouped state.
    await expect(page.getByRole('grid')).toHaveAttribute(
      'aria-label',
      'Page list, grouped by bookmarked',
    )
  })

  test('a bookmark is stored on the page and survives navigating away and back', async ({
    page,
  }) => {
    await openPagesView(page)

    // Star "Projects".
    await page.locator('[data-page-item]:has-text("Projects") .star-toggle').click()
    await expect(page.locator('[data-page-item]').first()).toContainText('Projects')

    // The persistence contract: the page carries the property, and no
    // device-local list does.
    await expect.poll(() => storedBookmarkOrder(page)).toEqual(['Projects'])
    expect(await page.evaluate(() => window.localStorage.getItem('starred-pages'))).toBeNull()

    await navigateToView(page, 'Journal')
    await openPagesView(page)
    await expect(page.locator('[data-page-section="starred"]')).toBeVisible()
    await expect(page.locator('[data-page-item]').first()).toContainText('Projects')
  })

  test('bookmarking a second page respects the active sort within the group', async ({ page }) => {
    await openPagesView(page)

    // Star "Quick Notes" then "Meetings". Default sort is alphabetical
    // → starred ordering should be Meetings, Quick Notes (M < Q).
    const pageRows = page.locator('[data-page-item]')
    await page.locator('[data-page-item]:has-text("Quick Notes") .star-toggle').click()
    // The list re-sorts a task after the click and keeps each row element at
    // its position, so a row found before the re-sort shows another page by
    // the time it is clicked.
    await expect(pageRows.nth(0)).toContainText('Quick Notes')
    await page.locator('[data-page-item]:has-text("Meetings") .star-toggle').click()

    await expect(pageRows.nth(0)).toContainText('Meetings')
    await expect(pageRows.nth(1)).toContainText('Quick Notes')
  })

  test('removing a bookmark drops the page back into Pages', async ({ page }) => {
    await openPagesView(page)

    // Star then unstar "Quick Notes" — should round-trip out of the
    // Starred group.
    const star = page.locator('[data-page-item]:has-text("Quick Notes") .star-toggle')
    await star.click()
    await expect(page.locator('[data-page-section="starred"]')).toBeVisible()

    await star.click()
    await expect(page.locator('[data-page-section="starred"]')).toHaveCount(0)
    // The row's data-starred reverts to "false".
    await expect(page.locator('[data-page-item]:has-text("Quick Notes")')).toHaveAttribute(
      'data-starred',
      'false',
    )
  })

  test('search narrows both groups; emptied group hides its own header', async ({ page }) => {
    await openPagesView(page)

    // Star "Quick Notes" so we have a populated Starred group.
    await page.locator('[data-page-item]:has-text("Quick Notes") .star-toggle').click()
    await expect(page.locator('[data-page-section="starred"]')).toBeVisible()
    await expect(page.locator('[data-page-section="pages"]')).toBeVisible()

    // Search for "Project" — only "Projects" matches; the Starred
    // group becomes empty so its header should hide while the Pages
    // header stays visible.
    const search = page.getByPlaceholder('Search pages...')
    await search.fill('Project')

    await expect(page.locator('[data-page-section="starred"]')).toHaveCount(0)
    await expect(page.locator('[data-page-section="pages"]')).toBeVisible()
    await expect(page.locator('[data-page-item]')).toHaveCount(1)
    await expect(page.locator('[data-page-item]').first()).toContainText('Projects')
  })

  /**
   * The sidebar Bookmarks section renders the same list. A page
   * created during the session is in no resolve-cache scan (`preload` runs on
   * boot, on a space switch and on `sync:complete`), and the section used to
   * drop every bookmark it could not resolve — then claim, to a user whose
   * only bookmark this was, that they had none.
   */
  test('the sidebar lists a page bookmarked in the session it was created in', async ({ page }) => {
    await openPagesView(page)
    await createPageFromPagesView(page, 'Brand New Page')

    await openPagesView(page)
    await page.locator('[data-page-item]:has-text("Brand New Page") .star-toggle').click()

    await expect(page.getByTestId('sidebar-bookmarks')).toContainText('Brand New Page')
  })

  test('namespaced pages and bookmarks coexist in the unified layout', async ({ page }) => {
    await openPagesView(page)

    // Create a namespaced page — under this no longer flips
    // the entire view to a tree-only mode. The flat seeded pages
    // continue to render alongside the new folder under
    // `Pages`, and any starred page keeps its `Starred` row.
    await createPageFromPagesView(page, 'work/project-a')

    // Creating a page opens it in the editor; go back to Pages.
    await openPagesView(page)

    // Star a flat page — under the `Starred` header DOES
    // render even when namespaced pages exist.
    await page.locator('[data-page-item]:has-text("Quick Notes") .star-toggle').click()

    // Both sections render.
    await expect(page.locator('[data-page-section="starred"]')).toBeVisible()
    await expect(page.locator('[data-page-section="pages"]')).toBeVisible()
    // The `work` namespace folder appears inside `Pages`.
    await expect(page.getByText('work', { exact: true })).toBeVisible()
  })
})

/**
 * A bookmark made from the page header is the page's `bookmark`
 * property, listed in the sidebar in the property's order, and a drag there
 * rewrites that order on the page itself, which is what syncs.
 */
test.describe('Bookmarks as a page property @pages', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('bookmark pages from the header, reorder them in the sidebar, and the order is stored', async ({
    page,
  }) => {
    const bookmarkButton = page.getByRole('button', { name: 'Bookmark this page' })
    await openPage(page, 'Quick Notes')
    await bookmarkButton.click()
    await openPage(page, 'Projects')
    await bookmarkButton.click()

    const rows = sidebarBookmarkRows(page)
    await expect(rows).toHaveText(['Quick Notes', 'Projects'])
    await expect.poll(() => storedBookmarkOrder(page)).toEqual(['Quick Notes', 'Projects'])

    // Away and back, through the bookmark: the header reads the page as
    // bookmarked, and the sidebar keeps its order.
    await navigateToView(page, 'Journal')
    await rows.nth(0).click()
    await expect(page.locator('[aria-label="Page title"]')).toHaveText('Quick Notes')
    await expect(
      page.getByRole('button', { name: 'Remove this page from bookmarks' }),
    ).toBeVisible()
    await expect(rows).toHaveText(['Quick Notes', 'Projects'])

    await dragBlock(page, rows.nth(1), rows.nth(0))

    await expect(rows).toHaveText(['Projects', 'Quick Notes'])
    await expect.poll(() => storedBookmarkOrder(page)).toEqual(['Projects', 'Quick Notes'])
    await navigateToView(page, 'Journal')
    await expect(rows).toHaveText(['Projects', 'Quick Notes'])

    // By keyboard, where the view has a list of its own that hears the arrows.
    await navigateToView(page, 'Pages')
    await expect(page.locator('[data-page-item]').first()).toBeVisible()
    await rows.nth(0).focus()
    await page.keyboard.press('Space')
    // dnd-kit's keyboard sensor starts listening on a timer the Space sets.
    await page.evaluate(() => new Promise((resolve) => setTimeout(resolve)))
    await page.keyboard.press('ArrowDown')
    await expect(
      page.getByRole('status').filter({ hasText: 'Projects moved over Quick Notes.' }),
    ).toBeAttached()
    await expect(rows.nth(0)).toBeFocused()
    await page.keyboard.press('Space')
    await expect(rows).toHaveText(['Quick Notes', 'Projects'])
    await expect.poll(() => storedBookmarkOrder(page)).toEqual(['Quick Notes', 'Projects'])
  })
})

/**
 * The sidebar is the one surface that shows the stored bookmark order,
 * and dragging a row rewrites it. A drag is not a click: the page it moved
 * must not open.
 */
test.describe('Sidebar bookmark reorder @pages @mobile', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await bookmarkSeedPages(page)
  })

  test('a mouse drag reorders bookmarks, and the order is stored', async ({ page }) => {
    const rows = sidebarBookmarkRows(page)
    await expect(rows).toHaveText(['Quick Notes', 'Projects', 'Meetings'])

    await dragBlock(page, rows.nth(2), rows.nth(0))

    await expect(rows).toHaveText(['Meetings', 'Quick Notes', 'Projects'])
    // Still on the journal: opening the page would swap this header for its title.
    await expect(page.getByTestId('journal-header')).toBeVisible()

    await expect
      .poll(() => storedBookmarkOrder(page))
      .toEqual(['Meetings', 'Quick Notes', 'Projects'])
  })
})

/**
 * The sidebar row's own remove action unbookmarks the page (the property goes,
 * so every surface reads it as unbookmarked), and the section's header folds
 * it away, a device preference the next launch keeps.
 */
test.describe('Sidebar Bookmarks section @pages', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await bookmarkSeedPages(page)
  })

  test('the remove button and the Trash count are in the middle of their rows', async ({
    page,
  }) => {
    await ipc(page, 'delete_block', { blockId: SEED_IDS.BLOCK_GS_1 })
    await expectRowEndsInTheMiddle(page.locator('[data-slot="sidebar"]'))
  })

  test('a row’s remove action unbookmarks the page everywhere', async ({ page }) => {
    const rows = sidebarBookmarkRows(page)
    await expect(rows).toHaveText(['Quick Notes', 'Projects', 'Meetings'])

    // Scoped: the page header and the Pages rows carry remove buttons too.
    await page
      .getByTestId('sidebar-bookmarks')
      .getByRole('button', { name: 'Remove Projects from bookmarks', exact: true })
      .click()

    await expect(rows).toHaveText(['Quick Notes', 'Meetings'])
    // The action is not the row: the page does not open.
    await expect(page.getByTestId('journal-header')).toBeVisible()
    await expect.poll(() => storedBookmarkOrder(page)).toEqual(['Quick Notes', 'Meetings'])

    await openPagesView(page)
    await expect(page.locator('[data-page-item]:has-text("Projects")')).toHaveAttribute(
      'data-starred',
      'false',
    )
    await openPage(page, 'Projects')
    await expect(page.getByRole('button', { name: 'Bookmark this page' })).toBeVisible()
    await expect(rows).toHaveText(['Quick Notes', 'Meetings'])
  })

  test('the frame says where you are: at the bookmark, in Pages, or away from the open page', async ({
    page,
  }) => {
    const current = page.locator('[data-slot="sidebar"] [aria-current]')
    const tabs = page.getByRole('tablist', { name: 'Editor tabs' }).getByRole('tab')
    await sidebarBookmarkRows(page).nth(1).click()
    await expect(page.locator('[aria-label="Page title"]')).toHaveText('Projects')
    await expect(current).toHaveText(['Projects'])
    // A page without a bookmark, in a second tab.
    await openPagesView(page)
    await page
      .locator('.page-browser-item', { hasText: 'Getting Started' })
      .click({ button: 'middle' })
    await expect(tabs).toHaveCount(2)
    await tabs.nth(1).click()
    await expect(current).toHaveText(['Pages'])

    const lineAndFill = () =>
      tabs
        .nth(1)
        .evaluate((tab) => [
          getComputedStyle(tab).borderTopColor,
          getComputedStyle(tab).backgroundColor,
        ])
    const onPage = await lineAndFill()
    await navigateToView(page, 'Tags')
    await expect(current).toHaveText(['Tags'])
    await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true')
    const away = await lineAndFill()
    expect(away).toEqual(['rgba(0, 0, 0, 0)', 'rgba(0, 0, 0, 0)'])
    expect(onPage).not.toContain('rgba(0, 0, 0, 0)')

    await tabs.nth(1).click()
    await expect.poll(lineAndFill).toEqual(onPage)
  })

  test('the header folds the section away, and the next launch opens it folded', async ({
    page,
  }) => {
    const header = page.getByTestId('sidebar-bookmarks-toggle')
    const rows = sidebarBookmarkRows(page)
    await expect(rows).toHaveCount(3)

    await header.click()
    await expect(header).toHaveAttribute('aria-expanded', 'false')
    await expect(rows).toHaveCount(0)

    const nextLaunch = await page.context().newPage()
    await waitForBoot(nextLaunch)
    const nextHeader = nextLaunch.getByTestId('sidebar-bookmarks-toggle')
    await expect(nextHeader).toHaveAttribute('aria-expanded', 'false')
    await nextHeader.click()
    await expect(sidebarBookmarkRows(nextLaunch)).toHaveText([
      'Quick Notes',
      'Projects',
      'Meetings',
    ])
  })
})

test.describe('Sidebar bookmark reorder on touch (iPhone viewport) @pages @mobile', () => {
  const iPhone13 = devices['iPhone 13']
  test.use({
    viewport: iPhone13.viewport,
    hasTouch: iPhone13.hasTouch,
    isMobile: iPhone13.isMobile,
  })

  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await bookmarkSeedPages(page)
  })

  test('the remove button and the Trash count are in the middle of their rows', async ({
    page,
  }) => {
    await ipc(page, 'delete_block', { blockId: SEED_IDS.BLOCK_GS_1 })
    await expectRowEndsInTheMiddle(await openMobileSidebar(page))
  })

  test('a hold-then-drag reorders bookmarks and leaves the drawer open', async ({ page }) => {
    const drawer = await openMobileSidebar(page)
    const rows = sidebarBookmarkRows(drawer)
    await expect(rows).toHaveText(['Quick Notes', 'Projects', 'Meetings'])
    await rows.nth(2).scrollIntoViewIfNeeded()

    await dragBlockTouch(page, rows.nth(2), rows.nth(0))

    await expect(rows).toHaveText(['Meetings', 'Quick Notes', 'Projects'])
    // Opening a bookmark closes the drawer; a drag must not. `data-state`, not
    // visibility: a closing drawer stays visible through its exit animation.
    await expect(drawer).toHaveAttribute('data-state', 'open')

    await expect
      .poll(() => storedBookmarkOrder(page))
      .toEqual(['Meetings', 'Quick Notes', 'Projects'])
  })
})

/** A tablet keeps the pinned sidebar: a wide window with no mouse to hover with. */
test.describe('Sidebar bookmarks on a touch tablet @pages @mobile', () => {
  test.use({ viewport: { width: 1280, height: 800 }, hasTouch: true, isMobile: true })

  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await bookmarkSeedPages(page)
  })

  test('the remove button shows at rest and takes a tap beside its icon', async ({ page }) => {
    const sidebar = page.locator('[data-slot="sidebar"]')
    const rows = sidebarBookmarkRows(sidebar)
    const remove = sidebar.getByRole('button', {
      name: 'Remove Quick Notes from bookmarks',
      exact: true,
    })
    await expect(remove).toHaveCSS('opacity', '1')
    await expectMiddleOfRow(remove, 'Quick Notes')

    const box = await remove.boundingBox()
    if (box === null) throw new Error('not rendered')
    // Left of the 20 px button, inside its 44 px hit area.
    await page.touchscreen.tap(box.x - 8, box.y + box.height / 2)
    await expect(rows).toHaveText(['Projects', 'Meetings'])
  })
})
