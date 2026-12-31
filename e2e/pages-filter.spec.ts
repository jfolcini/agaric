import {
  activePopover,
  chooseSelectOption,
  expect,
  openAddFilter,
  pickFilterRow,
  seedBulkPages,
  test,
  waitForBoot,
} from './helpers'

/**
 * E2E coverage for Pages-view compound-filter chip-row.
 *
 * The chip-row is the Pages experience: every page row renders via the
 * metadata-rich `list_pages_with_metadata` path with the compound-filter
 * chip-row above it.
 *
 * The tauri-mock (`src/lib/tauri-mock/handlers.ts`) derives `block_links`
 * edges from `[[ULID]]` tokens in seed content, so the link facets are
 * faithful here:
 *   - `Getting Started` ⇄ `Quick Notes` cross-reference each other — both
 *     have inbound + outbound links, so neither is an orphan / no-inbound.
 *   - `Projects`, `Meetings`, `Daily`, the meeting template have no links in
 *     either direction — they ARE orphans / no-inbound.
 * Every seeded page has child blocks, so *Empty page*
 * narrows the list to zero — exercising the "chip row stays reachable at zero
 * results" path.
 */

async function openPagesView(page: import('@playwright/test').Page): Promise<void> {
  await page
    .locator('[data-slot="sidebar"]')
    .getByRole('button', { name: 'Pages', exact: true })
    .click()
  await expect(page.getByRole('grid')).toBeVisible()
}

/** Add a filter whose row applies at once. */
async function addBooleanFacet(
  page: import('@playwright/test').Page,
  label: 'No links in or out' | 'Empty page' | 'No incoming links',
): Promise<void> {
  await pickFilterRow(page, label)
}

interface BootOpts {
  /** Seed N extra "Bulk Page NNN" pages for pagination / virtualization. */
  extraPages?: number
}

/** Boot, seed through the real commands, then open the Pages view. */
async function bootPages(
  page: import('@playwright/test').Page,
  opts: BootOpts = {},
): Promise<void> {
  const { extraPages = 0 } = opts
  await waitForBoot(page)
  if (extraPages > 0) await seedBulkPages(page, extraPages)
  await openPagesView(page)
}

/** Scroll the virtualized grid viewport to the bottom (triggers load-more). */
async function scrollGridToBottom(page: import('@playwright/test').Page): Promise<void> {
  await page.getByRole('grid').evaluate((el) => {
    el.scrollTop = el.scrollHeight
  })
}

test.describe('Pages compound-filter chip-row @pages @search', () => {
  test('renders the chip row', async ({ page }) => {
    await bootPages(page)
    await expect(page.getByRole('button', { name: 'Add filter' })).toBeVisible()
    await expect(page.getByTestId('page-browser-filter-row')).toBeVisible()
  })

  test('Add-Filter popover offers the shared and Pages-only facets', async ({ page }) => {
    await bootPages(page)
    const pop = await openAddFilter(page)
    // The row says what such a filter looks like, or nothing where it applies at once.
    await expect(pop.getByTestId('add-filter-menu').getByRole('button')).toHaveText([
      'Tag#work',
      'Page pathWork/*',
      'Has propertystatus = done',
      'Last editedthis week',
      'Priority1',
      'No links in or out',
      'Empty page',
      'No incoming links',
      'Exclude journal pages2026-01-31',
    ])

    // Search-only primitives are NEVER offered on the Pages surface.
    await expect(pop.getByText('Regex', { exact: true })).toHaveCount(0)
    await expect(pop.getByText('Whole word', { exact: true })).toHaveCount(0)
  })

  test('No-inbound-links facet narrows to orphan pages and restores on remove', async ({
    page,
  }) => {
    await bootPages(page)
    const grid = page.getByRole('grid')
    // Baseline: both linked and orphan pages are present.
    await expect(grid.getByText('Getting Started')).toBeVisible()
    await expect(grid.getByText('Projects')).toBeVisible()

    await addBooleanFacet(page, 'No incoming links')

    // The chip renders…
    await expect(page.getByRole('group', { name: 'Filter: No incoming links' })).toBeVisible()
    // …and the list narrows: cross-referenced pages drop out, orphans stay.
    await expect(grid.getByText('Projects')).toBeVisible()
    await expect(grid.getByText('Meetings')).toBeVisible()
    await expect(grid.getByText('Getting Started')).toHaveCount(0)
    await expect(grid.getByText('Quick Notes')).toHaveCount(0)

    // Removing the chip widens back to the full list.
    await page.getByRole('button', { name: 'Remove filter No incoming links' }).click()
    await expect(page.getByRole('group', { name: 'Filter: No incoming links' })).toHaveCount(0)
    await expect(grid.getByText('Getting Started')).toBeVisible()
    await expect(grid.getByText('Quick Notes')).toBeVisible()
  })

  test('Empty page narrows to zero yet keeps the chip row reachable; remove restores', async ({
    page,
  }) => {
    await bootPages(page)
    const grid = page.getByRole('grid')
    await expect(grid.getByText('Getting Started')).toBeVisible()

    await addBooleanFacet(page, 'Empty page')

    // Every seeded page has children → Empty page empties the result set.
    await expect(page.getByRole('group', { name: 'Filter: Empty page' })).toBeVisible()
    await expect(grid.getByText('Getting Started')).toHaveCount(0)
    await expect(grid.getByText('Projects')).toHaveCount(0)
    // Crucially, the chip row stays mounted so the user can always recover.
    await expect(page.getByTestId('page-browser-filter-row')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Add filter' })).toBeVisible()

    await page.getByRole('button', { name: 'Remove filter Empty page' }).click()
    await expect(page.getByRole('group', { name: 'Filter: Empty page' })).toHaveCount(0)
    await expect(page.getByRole('grid').getByText('Getting Started')).toBeVisible()
  })

  test('two facets AND-compose and chip removal is selective', async ({ page }) => {
    await bootPages(page)
    const grid = page.getByRole('grid')

    // Add "No incoming links" (keeps orphan pages) then "Empty page" (needs 0
    // children) — the intersection is empty for the seed.
    await addBooleanFacet(page, 'No incoming links')
    await addBooleanFacet(page, 'Empty page')

    await expect(page.getByRole('group', { name: 'Filter: No incoming links' })).toBeVisible()
    await expect(page.getByRole('group', { name: 'Filter: Empty page' })).toBeVisible()
    await expect(grid.getByText('Projects')).toHaveCount(0)

    // Remove ONLY the Empty page chip — the other chip survives and the
    // no-inbound result set returns.
    await page.getByRole('button', { name: 'Remove filter Empty page' }).click()
    await expect(page.getByRole('group', { name: 'Filter: Empty page' })).toHaveCount(0)
    await expect(page.getByRole('group', { name: 'Filter: No incoming links' })).toBeVisible()
    await expect(page.getByRole('grid').getByText('Projects')).toBeVisible()
  })

  test('Escape closes the popover and restores focus to the trigger', async ({ page }) => {
    await bootPages(page)
    const addFilter = page.getByRole('button', { name: 'Add filter' })
    await addFilter.click()
    await expect(activePopover(page)).toBeVisible()

    await page.keyboard.press('Escape')
    await expect(activePopover(page)).toHaveCount(0)
    // Keyboard users land back on the affordance they opened.
    await expect(addFilter).toBeFocused()
  })

  test('virtualizes and paginates a large page set', async ({ page }) => {
    // 130 bulk + 6 seed pages = 136, well past the 100-row first page.
    await bootPages(page, { extraPages: 130 })
    const grid = page.getByRole('grid')
    await expect(grid.getByText('Bulk Page 001', { exact: true })).toBeVisible()

    // Virtualization: only a small window of the 136 pages is in the DOM.
    expect(await grid.getByRole('row').count()).toBeLessThan(40)
    // Pagination: the first page didn't pull the whole set.
    await expect(page.getByRole('button', { name: /load more/i })).toBeVisible()
    // A late page is neither fetched nor virtualized in yet.
    await expect(grid.getByText('Bulk Page 130', { exact: true })).toHaveCount(0)

    // Scrolling drives cursor pagination + virtualization until the last page
    // renders — exercising the keyset cursor across multiple fetches.
    await expect
      .poll(
        async () => {
          await scrollGridToBottom(page)
          return grid.getByText('Bulk Page 130', { exact: true }).count()
        },
        { timeout: 15_000 },
      )
      .toBeGreaterThan(0)
    await expect(grid.getByText('Bulk Page 130', { exact: true })).toBeVisible()
    // No keyset boundary duplicated the row we scrolled to.
    await expect(grid.getByText('Bulk Page 130', { exact: true })).toHaveCount(1)
  })

  test('paginates a filtered large set (No incoming links)', async ({ page }) => {
    await bootPages(page, { extraPages: 130 })
    const grid = page.getByRole('grid')

    await addBooleanFacet(page, 'No incoming links')
    await expect(page.getByRole('group', { name: 'Filter: No incoming links' })).toBeVisible()

    // 130 bulk + 4 seed orphans all match → still more than one result page.
    await expect(page.getByRole('button', { name: /load more/i })).toBeVisible()
    await expect(grid.getByText('Bulk Page 001', { exact: true })).toBeVisible()
    await expect(grid.getByText('Bulk Page 130', { exact: true })).toHaveCount(0)

    await expect
      .poll(
        async () => {
          await scrollGridToBottom(page)
          return grid.getByText('Bulk Page 130', { exact: true }).count()
        },
        { timeout: 15_000 },
      )
      .toBeGreaterThan(0)
    // Linked pages stay excluded even deep into the filtered, paginated set.
    await expect(grid.getByText('Getting Started', { exact: true })).toHaveCount(0)
  })

  test('clears the saved scroll offset when a filter changes', async ({ page }) => {
    await bootPages(page, { extraPages: 130 })
    const offsetPrefix = 'pageBrowser:scrollOffset:'
    const savedKey = () =>
      page.evaluate(
        (p) => Object.keys(sessionStorage).find((k) => k.startsWith(p)) ?? null,
        offsetPrefix,
      )

    // Scrolling persists a (debounced) offset for this space. Mid-list, not at
    // the bottom: there the shorter filtered list clamps scrollTop, and that
    // scroll rightly saves an offset for the new set, refilling the key.
    await page.getByRole('grid').evaluate((el) => {
      el.scrollTop = 400
    })
    await expect.poll(savedKey).not.toBeNull()

    // Adding a filter invalidates the saved position against the new result set.
    await addBooleanFacet(page, 'No incoming links')
    await expect(page.getByRole('group', { name: 'Filter: No incoming links' })).toBeVisible()
    await expect.poll(savedKey).toBeNull()
  })

  test('Tag picker: Back returns to the menu, picking a tag applies a chip', async ({ page }) => {
    await bootPages(page)
    const pop = await pickFilterRow(page, 'Tag')
    await expect(pop.getByRole('combobox', { name: 'Search tags...' })).toBeFocused()
    await pop.getByRole('button', { name: 'Back to all filters' }).click()
    await expect(pop.getByRole('button', { name: /^Tag/ })).toBeFocused()

    // Re-open and pick a tag by NAME — the facet is a picker, not a ULID box.
    await pop.getByRole('button', { name: /^Tag/ }).click()
    await pop.getByLabel('Search tags').fill('wor')
    await pop.getByRole('option', { name: 'work', exact: true }).click()
    await expect(page.getByRole('group', { name: /Filter: tag:/ })).toBeVisible()
  })

  test('Page-path inline editor adds a chip', async ({ page }) => {
    await bootPages(page)
    const pop = await pickFilterRow(page, 'Page path')
    await pop.getByLabel('Page path').fill('Projects/*')
    await pop.getByRole('button', { name: 'Add', exact: true }).click()
    await expect(page.getByRole('group', { name: 'Filter: path: Projects/*' })).toBeVisible()
  })

  test('Has-property editor adds a key=value chip', async ({ page }) => {
    await bootPages(page)
    const pop = await pickFilterRow(page, 'Has property')
    await chooseSelectOption(page, 'Property key', 'Context')
    // Default op is `is` (Eq) → the value input is shown and required.
    await pop.getByPlaceholder('Value', { exact: true }).fill('active')
    await pop.getByRole('button', { name: 'Add', exact: true }).click()
    await expect(page.getByRole('group', { name: 'Filter: Context = active' })).toBeVisible()
  })

  test('Priority and Last-edited quick-picks add chips', async ({ page }) => {
    await bootPages(page)
    const priority = await pickFilterRow(page, 'Priority')
    await priority.getByRole('button', { name: '1', exact: true }).click()
    await expect(page.getByRole('group', { name: 'Filter: priority 1' })).toBeVisible()

    const edited = await pickFilterRow(page, 'Last edited')
    await edited.getByRole('button', { name: 'Edited today' }).click()
    await expect(page.getByRole('group', { name: 'Filter: Edited today' })).toBeVisible()
  })

  test('does not jump to the top when a page loads in mid-scroll', async ({ page }) => {
    await bootPages(page, { extraPages: 130 })
    const grid = page.getByRole('grid')
    await expect(grid.getByText('Bulk Page 001', { exact: true })).toBeVisible()

    const initialScrollHeight = await grid.evaluate((el) => el.scrollHeight)
    // Scroll to the bottom of the first page to trigger one cursor fetch.
    await grid.evaluate((el) => {
      el.scrollTop = el.scrollHeight
    })
    // Wait until the next page has hydrated (content grew).
    await page.waitForFunction(
      (h) => (document.querySelector('[role="grid"]') as HTMLElement).scrollHeight > h,
      initialScrollHeight,
    )
    // The viewport must hold the user's position — not snap back to the top.
    expect(await grid.evaluate((el) => el.scrollTop)).toBeGreaterThan(200)
  })

  test('shows the soft-cap warning once the chip limit is reached', async ({ page }) => {
    await bootPages(page)
    // The chip set dedupes structurally-identical primitives,
    // so eight *distinct* chips are needed to reach MAX_PAGE_FILTERS (8). Use
    // eight different path globs — each is a unique `PathGlob{pattern}` so none
    // collapse, and none narrow the seed to zero in a way that hides the row.
    for (let i = 0; i < 8; i++) {
      const pop = await pickFilterRow(page, 'Page path')
      await pop.getByLabel('Page path').fill(`p${i}`)
      await pop.getByRole('button', { name: 'Add', exact: true }).click()
    }
    await expect(page.getByRole('group', { name: /^Filter: path:/ })).toHaveCount(8)

    // The ninth Add-Filter open surfaces the soft-cap warning note.
    await openAddFilter(page)
    await expect(activePopover(page).getByText('Many filters can slow the view.')).toBeVisible()
  })

  test('dedupes a structurally-identical chip (re-adding No links in or out is a no-op)', async ({
    page,
  }) => {
    await bootPages(page)
    // Re-applying the same boolean facet must not stack a
    // duplicate pill (an AND of a condition with itself is pure noise).
    await addBooleanFacet(page, 'No links in or out')
    await expect(page.getByRole('group', { name: 'Filter: No links in or out' })).toHaveCount(1)
    await addBooleanFacet(page, 'No links in or out')
    await expect(page.getByRole('group', { name: 'Filter: No links in or out' })).toHaveCount(1)
  })

  test('paginates a filtered set under the recently-modified (last-edited keyset) sort', async ({
    page,
  }) => {
    await bootPages(page, { extraPages: 130 })
    // Switch to the last-edited keyset sort, then layer a filter and paginate
    // across it.
    await page.getByRole('combobox', { name: 'Sort order' }).click()
    await page.getByRole('option', { name: 'Last edited' }).click()

    await addBooleanFacet(page, 'No incoming links')
    await expect(page.getByRole('group', { name: 'Filter: No incoming links' })).toBeVisible()

    const grid = page.getByRole('grid')
    await expect(page.getByRole('button', { name: /load more/i })).toBeVisible()
    // Canonical pages sort last under recently-modified, so the template page is
    // on a later result page; reaching it exercises the last-edited cursor
    // across fetches. (Bulk pages can't anchor this assertion — the mock derives
    // `lastModifiedAt` from the id prefix, which isn't monotonic with their index.)
    await expect(grid.getByText('Meeting Notes Template', { exact: true })).toHaveCount(0)
    await expect
      .poll(
        async () => {
          await scrollGridToBottom(page)
          return grid.getByText('Meeting Notes Template', { exact: true }).count()
        },
        { timeout: 15_000 },
      )
      .toBeGreaterThan(0)
  })

  test('free-text search finds a page past the first loaded ones', async ({ page }) => {
    await bootPages(page, { extraPages: 120 })
    const grid = page.getByRole('grid')
    await expect(grid.getByText('Bulk Page 001', { exact: true })).toBeVisible()

    await page.getByPlaceholder('Search pages...').fill('Page 118')
    await expect(grid.locator('[data-page-title="Bulk Page 118"]')).toBeVisible()

    await page.getByPlaceholder('Search pages...').fill('Page 999')
    await expect(page.getByText('No matching pages')).toBeVisible()
  })

  test('free-text search composes with a compound chip', async ({ page }) => {
    await bootPages(page)
    const grid = page.getByRole('grid')

    // Server-side chip keeps the orphan pages (incl. Projects + the Meeting pages).
    await addBooleanFacet(page, 'No incoming links')
    await expect(page.getByRole('group', { name: 'Filter: No incoming links' })).toBeVisible()
    await expect(grid.getByText('Projects', { exact: true })).toBeVisible()

    // Client-side text filter narrows the chip-filtered set further.
    await page.getByPlaceholder('Search pages...').fill('Meet')
    await expect(grid.getByText('Meetings', { exact: true })).toBeVisible()
    await expect(grid.getByText('Meeting Notes Template', { exact: true })).toBeVisible()
    await expect(grid.getByText('Projects', { exact: true })).toHaveCount(0)
  })
})
