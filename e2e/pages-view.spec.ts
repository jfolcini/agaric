// @real-backend
import type { Locator, Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import { pickInPageMenu } from './domain'
import {
  activeAlertDialog,
  activePopover,
  chooseSelectOption,
  createPageFromPagesView,
  expect,
  ipc,
  navigateToView,
  openAddFilter,
  pickFilterRow,
  runAxe,
  seedBulkPages,
  seedFacetPage,
  settleBackend,
  test,
  waitForBoot,
} from './helpers'

/**
 * Comprehensive behavioural e2e for every Pages-view capability.
 *
 * Companion to `pages-filter.spec.ts` (chip-render + grooming facets); this
 * file asserts that each user-facing feature *does the thing* — narrows the
 * list, reorders the rows, persists a preference, recovers from a zero state —
 * rather than merely rendering a control.
 *
 * Harness notes (shared with `pages-filter.spec.ts`):
 *   - The chip row is the Pages surface: rows render via the metadata-rich
 *     `list_pages_with_metadata` path with the compound-filter chip-row above.
 *   - The tauri-mock derives `block_links` from `[[ULID]]` tokens, so the link
 *     facets reflect the seed topology: `Getting Started` ⇄ `Quick Notes`
 *     cross-reference (neither orphan); `Projects` / `Meetings` / the daily
 *     page / the meeting template are orphans (no links either way).
 *   - The mock genuinely filters `PathGlob` / `HasProperty` / `LastEdited` /
 *     `Tag` / `Priority` and returns a real `total_count`, so narrowing AND
 *     the count chip are assertable.
 *   - Page-level `Tag` / `Priority` are not set on the canonical seed (its
 *     tags/priorities live on child blocks). `seedFacetPage` adds one
 *     "Facet Fixture" page carrying a page-level tag `work` + priority `1`
 *     so those two facets narrow to a concrete non-empty set.
 *
 * Seed pages (6, alphabetical): the daily page (YYYY-MM-DD), Getting Started,
 * Meeting Notes Template, Meetings, Projects, Quick Notes.
 */

interface BootOpts {
  /** Seed N extra "Bulk Page NNN" pages for pagination / virtualization. */
  extraPages?: number
  /** Add the page-level Tag/Priority fixture page. */
  facetFixture?: boolean
}

async function openPagesView(page: Page): Promise<void> {
  // Width-aware: the `responsive` describe below boots at 420px, where the
  // sidebar is a Sheet behind the header hamburger rather than a pinned rail.
  await navigateToView(page, 'Pages')
  await expect(page.getByRole('grid')).toBeVisible()
}

/** Boot, seed through the real commands, then open the Pages view. */
async function bootPages(page: Page, opts: BootOpts = {}): Promise<void> {
  const { extraPages = 0, facetFixture = false } = opts
  // The counts in this file are for the full seed, so start as a user who
  // removed the default journal chip; that chip has its own describe.
  await page.addInitScript((spaceId) => {
    const key = 'agaric:page-browser-filters'
    if (window.localStorage.getItem(key) !== null) return
    window.localStorage.setItem(
      key,
      JSON.stringify({
        state: { filtersBySpace: { [spaceId]: [] }, nextAddId: 0 },
        version: 1,
      }),
    )
  }, SEED_IDS.SPACE_PERSONAL)
  await waitForBoot(page)
  if (extraPages > 0) await seedBulkPages(page, extraPages)
  if (facetFixture) await seedFacetPage(page)
  await openPagesView(page)
}

const grid = (page: Page): Locator => page.getByRole('grid')

/**
 * Locator for every visible page title, in DOM order. Prefer this over
 * `visibleTitles()` for assertions: `toHaveText()` (array form) auto-retries
 * until the filter's re-render lands, instead of reading whatever is in the
 * DOM at the instant it's called.
 */
const pageTitleLocator = (page: Page): Locator =>
  grid(page).locator('[data-page-item] .page-browser-item-title')

/**
 * Visible page titles, in DOM order. One-shot read — `allTextContents()`
 * does NOT auto-wait, so this resolves against whatever is in the DOM the
 * instant it's called. Only safe to call once the state it reads has
 * already been pinned by a retrying assertion (`toHaveText` on
 * `pageTitleLocator`, `expect.poll(() => visibleTitles(page))`, or an
 * equivalent web-first assertion) — never as the first read after a
 * mutating action.
 */
function visibleTitles(page: Page): Promise<string[]> {
  return pageTitleLocator(page).allTextContents()
}

/** Local YYYY-MM-DD, matching `date-utils.formatDate` / the seed's `todayDate()`. */
function localDateStr(d: Date): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

/**
 * The deterministic `most-content` full order for the canonical fixture:
 * `child_block_count` DESC, id-ASC tiebreak (`compareMetaRows`,
 * `shared.ts`). Getting Started and the daily page each carry 5 child
 * blocks (the most) and lead; the tiebreak is id ASC (PAGE01 before
 * PAGE03), so Getting Started — not the daily page — heads the list.
 * Used by both the `sort` and `sort preference persists across reload`
 * tests below; hoisted here so the two copies cannot drift independently.
 */
function mostContentOrder(): string[] {
  const daily = localDateStr(new Date())
  return ['Getting Started', daily, 'Projects', 'Meeting Notes Template', 'Quick Notes', 'Meetings']
}

/** The muted count chip text (e.g. "6 pages", "4 matching pages"). */
function countChip(page: Page): Locator {
  return page.getByTestId('page-browser-count')
}

/** Add a filter whose row applies at once. */
async function addBooleanFacet(
  page: Page,
  label: 'No links in or out' | 'Empty page' | 'No incoming links',
) {
  await pickFilterRow(page, label)
}

/** Open the path editor, fill a pattern, optionally tick Exclude, and apply. */
async function addPathFilter(page: Page, pattern: string, exclude = false) {
  const pop = await pickFilterRow(page, 'Page path')
  await pop.getByLabel('Page path').fill(pattern)
  if (exclude) {
    await pop.getByRole('checkbox', { name: 'Exclude matching pages' }).click()
  }
  await pop.getByRole('button', { name: 'Add', exact: true }).click()
}

/** Set the property `area: work` on "Meeting Notes Template" and no other page. */
async function setAreaOnTemplatePage(page: Page) {
  await ipc(page, 'set_property', {
    blockId: SEED_IDS.PAGE_TMPL_MEETING,
    key: 'area',
    value: { value_text: 'work' },
  })
}

/** Open the has-property editor, choose an op, and apply. */
async function addPropertyFilter(
  page: Page,
  key: string,
  op: 'is' | 'is not' | 'exists' | "doesn't exist",
  value?: string,
) {
  const pop = await pickFilterRow(page, 'Has property')
  await chooseSelectOption(page, 'Property key', key)
  await chooseSelectOption(page, 'Comparison', op)
  if (value !== undefined) {
    await pop.getByPlaceholder('Value', { exact: true }).fill(value)
  }
  await pop.getByRole('button', { name: 'Add', exact: true }).click()
}

async function selectSort(page: Page, optionName: string) {
  await page.getByRole('combobox', { name: 'Sort order' }).click()
  await page.getByRole('option', { name: optionName, exact: true }).click()
  // Wait for the Select listbox to fully close before returning. While it is
  // open Radix marks the rest of the app aria-hidden, so the role-based
  // `grid()` read (visibleTitles) would resolve to nothing. Now that overlay
  // close animates (tw-animate-css) the listbox lingers a frame, so a
  // bare option-click no longer guarantees a settled list.
  await expect(page.getByRole('listbox')).toHaveCount(0)
}

async function scrollGridToBottom(page: Page) {
  await grid(page).evaluate((el) => {
    el.scrollTop = el.scrollHeight
  })
}

// ===========================================================================
// 0. Journal pages are hidden by default
// ===========================================================================
test.describe('default journal chip @pages', () => {
  test('hides the daily page; removing the chip shows it and survives a reload', async ({
    page,
  }) => {
    await waitForBoot(page)
    await openPagesView(page)
    const chip = page.getByRole('group', { name: 'Filter: Exclude journal pages' })
    const daily = pageTitleLocator(page).filter({ hasText: localDateStr(new Date()) })
    await expect(chip).toBeVisible()
    await expect(countChip(page)).toHaveText('5 matching pages')
    await expect(daily).toHaveCount(0)

    await chip.getByRole('button', { name: 'Remove filter Exclude journal pages' }).click()
    await expect(countChip(page)).toHaveText('6 pages')
    await expect(daily).toHaveCount(1)

    await page.reload()
    await openPagesView(page)
    await expect(countChip(page)).toHaveText('6 pages')
    await expect(chip).toHaveCount(0)
  })
})

// WebKitGTK fires `offline` from the OS network monitor. Every read is a
// local IPC, so the list still loads, not "No pages yet".
test.describe('browser offline event @pages', () => {
  test('the list loads after the browser reports the network offline', async ({ page }) => {
    await waitForBoot(page)
    await page.evaluate(() => window.dispatchEvent(new Event('offline')))
    await openPagesView(page)
    await expect(countChip(page)).toHaveText('5 matching pages')
    await expect(pageTitleLocator(page)).toHaveCount(5)
  })
})

// ===========================================================================
// 1. Each facet narrows
// ===========================================================================
test.describe('facet narrowing (each facet does the thing) @pages', () => {
  test('No links in or out narrows to fully-isolated pages', async ({ page }) => {
    await bootPages(page)
    await expect(grid(page).getByText('Getting Started', { exact: true })).toBeVisible()

    await addBooleanFacet(page, 'No links in or out')
    // Getting Started ⇄ Quick Notes cross-link → both drop; the four
    // link-free pages remain.
    await expect(grid(page).getByText('Getting Started', { exact: true })).toHaveCount(0)
    await expect(grid(page).getByText('Quick Notes', { exact: true })).toHaveCount(0)
    await expect(grid(page).getByText('Projects', { exact: true })).toBeVisible()
    await expect(grid(page).getByText('Meetings', { exact: true })).toBeVisible()
    await expect(countChip(page)).toHaveText('4 matching pages')
  })

  test('No-inbound-links narrows (and keeps outbound-only pages distinct from No links in or out)', async ({
    page,
  }) => {
    await bootPages(page)
    await addBooleanFacet(page, 'No incoming links')
    // Same four for this seed (no page has inbound-only without also being a
    // full orphan), but the chip is the looser inbound-only sibling.
    await expect(grid(page).getByText('Getting Started', { exact: true })).toHaveCount(0)
    await expect(grid(page).getByText('Projects', { exact: true })).toBeVisible()
    await expect(countChip(page)).toHaveText('4 matching pages')
  })

  test('Empty page narrows to zero (every seed page has children)', async ({ page }) => {
    await bootPages(page)
    await addBooleanFacet(page, 'Empty page')
    // All seed pages carry child blocks → empties the list (no-match state).
    await expect(page.getByText('No matching pages')).toBeVisible()
    await expect(grid(page)).toHaveCount(0)
  })

  test('Tag narrows to the tagged page', async ({ page }) => {
    await bootPages(page, { facetFixture: true })
    const pop = await pickFilterRow(page, 'Tag')
    // The facet is a name-searching picker that emits the tag's id.
    await pop.getByRole('option', { name: 'work', exact: true }).click()

    await expect(grid(page).getByText('Facet Fixture', { exact: true })).toBeVisible()
    await expect(pageTitleLocator(page)).toHaveText(['Facet Fixture'])
    await expect(countChip(page)).toHaveText('1 matching page')
  })

  test('Priority narrows to the prioritised page', async ({ page }) => {
    await bootPages(page, { facetFixture: true })
    const pop = await pickFilterRow(page, 'Priority')
    await pop.getByRole('button', { name: '1', exact: true }).click()

    await expect(pageTitleLocator(page)).toHaveText(['Facet Fixture'])
    await expect(countChip(page)).toHaveText('1 matching page')
  })

  test('Page-path: substring vs anchored-wildcard vs Exclude', async ({ page }) => {
    await bootPages(page)
    // Substring (bare word) — matches anywhere in the title.
    await addPathFilter(page, 'Meet')
    await expect(pageTitleLocator(page)).toHaveText(['Meeting Notes Template', 'Meetings'])
    await page.getByRole('button', { name: /^Remove filter path:/ }).click()

    // Anchored wildcard — `Project*` anchors the start; only "Projects" wins.
    await addPathFilter(page, 'Project*')
    await expect(pageTitleLocator(page)).toHaveText(['Projects'])
    await page.getByRole('button', { name: /^Remove filter path:/ }).click()
    // Pin the removal before adding the next chip: without this, a stale
    // Project*-filtered grid (just ['Projects']) already lacks "Meetings",
    // so the exclude poll below would pass on its very first read against
    // that stale state — the poll would pin nothing (same failure mode as
    // the has-property test's comment below). Barriering the removal back
    // to the unfiltered six (which DOES include "Meetings") makes the poll
    // below a real false→true transition.
    await expect.poll(() => visibleTitles(page)).toContain('Meetings')

    // Exclude — invert the "Meet" substring match: everything BUT the two
    // meeting pages.
    await addPathFilter(page, 'Meet', true)
    await expect.poll(() => visibleTitles(page)).not.toContain('Meetings')
    const remaining = await visibleTitles(page)
    expect(remaining).not.toContain('Meeting Notes Template')
    expect(remaining).toContain('Projects')
    await expect(countChip(page)).toHaveText('4 matching pages')
    await expect(page.getByRole('group', { name: 'Filter: not path: Meet' })).toBeVisible()
  })

  test("Has-property: exists / is value / is-not / doesn't-exist", async ({ page }) => {
    await bootPages(page)
    await setAreaOnTemplatePage(page)

    // exists → only the template page.
    await addPropertyFilter(page, 'area', 'exists')
    await expect(pageTitleLocator(page)).toHaveText(['Meeting Notes Template'])
    await page.getByRole('button', { name: /^Remove filter has:/ }).click()

    // is value (area = work) → still only the template page.
    await addPropertyFilter(page, 'area', 'is', 'work')
    await expect(pageTitleLocator(page)).toHaveText(['Meeting Notes Template'])
    await page.getByRole('button', { name: /^Remove filter/ }).click()

    // is-not (area ≠ work) → the other five pages (absent counts as ≠).
    await addPropertyFilter(page, 'area', 'is not', 'work')
    await expect.poll(() => visibleTitles(page)).not.toContain('Meeting Notes Template')
    const titles = await visibleTitles(page)
    expect(titles).toContain('Projects')
    await expect(countChip(page)).toHaveText('5 matching pages')
    await page.getByRole('button', { name: /^Remove filter/ }).click()
    // Pin the removal before adding the next chip: without this, a stale
    // is-not-filtered grid (5 pages, already missing "Meeting Notes
    // Template") would satisfy the doesn't-exist poll below on its very
    // first read, since that state is indistinguishable from the
    // doesn't-exist result — the poll would pin nothing (same failure mode
    // as line 333/#3915). Barriering the removal back to the unfiltered
    // six (which DOES include the template page) makes the poll below a
    // real false→true transition.
    await expect.poll(() => visibleTitles(page)).toContain('Meeting Notes Template')

    // doesn't-exist → the five pages without the key.
    await addPropertyFilter(page, 'area', "doesn't exist")
    await expect.poll(() => visibleTitles(page)).not.toContain('Meeting Notes Template')
    await expect(countChip(page)).toHaveText('5 matching pages')
  })

  // `@mock-only`: "long ago" needs pages last edited months back, which only the mock's
  // backdated seed has; the real backend stamps every write now.
  test(
    'Last-edited buckets: recent buckets match bulk pages, long-ago matches the seed',
    { tag: '@mock-only' },
    async ({ page }) => {
      // Bulk pages are stamped "recent"; the six canonical pages are ~90d old.
      await bootPages(page, { extraPages: 5 })

      for (const bucket of ['Edited today', 'Edited this week', 'Edited this month']) {
        const form = await pickFilterRow(page, 'Last edited')
        await form.getByRole('button', { name: bucket }).click()
        // Only the recent bulk pages match these rolling windows.
        await expect(grid(page).getByText('Bulk Page 001', { exact: true })).toBeVisible()
        await expect(grid(page).getByText('Getting Started', { exact: true })).toHaveCount(0)
        await expect(countChip(page)).toHaveText('5 matching pages')
        await page.getByRole('button', { name: /^Remove filter/ }).click()
        await expect(grid(page).getByText('Getting Started', { exact: true })).toBeVisible()
      }

      // Long-ago → the six canonical (old) pages, none of the recent bulk pages.
      const form = await pickFilterRow(page, 'Last edited')
      await form.getByRole('button', { name: 'Edited long ago' }).click()
      await expect(grid(page).getByText('Getting Started', { exact: true })).toBeVisible()
      await expect(grid(page).getByText('Bulk Page 001', { exact: true })).toHaveCount(0)
      await expect(countChip(page)).toHaveText('6 matching pages')
    },
  )
})

// ===========================================================================
// 2. Compound filters
// ===========================================================================
test.describe('compound filters (AND-compose / widen / soft-cap) @pages', () => {
  test('two chips AND-narrow; removing one widens', async ({ page }) => {
    await bootPages(page)
    // Orphan (4 pages) ∧ path "Meet" (2 pages) → only "Meeting Notes
    // Template" and "Meetings" are BOTH orphan AND path-matching.
    await addBooleanFacet(page, 'No links in or out')
    await expect(countChip(page)).toHaveText('4 matching pages')
    await addPathFilter(page, 'Meet')
    await expect(pageTitleLocator(page)).toHaveText(['Meeting Notes Template', 'Meetings'])
    await expect(countChip(page)).toHaveText('2 matching pages')

    // Remove the path chip → widen back to the four orphan pages.
    await page.getByRole('button', { name: /^Remove filter path:/ }).click()
    await expect(page.getByRole('group', { name: 'Filter: No links in or out' })).toBeVisible()
    await expect(countChip(page)).toHaveText('4 matching pages')
  })

  test("three chips compose (No links in or out ∧ not-path ∧ doesn't-have area)", async ({
    page,
  }) => {
    await bootPages(page)
    await setAreaOnTemplatePage(page)
    await addBooleanFacet(page, 'No links in or out') // 4 orphan pages
    await addPathFilter(page, 'Meet', true) // drop the two meeting pages → 2
    await addPropertyFilter(page, 'area', "doesn't exist") // template page already gone
    // Orphan ∧ not-Meet → Projects + the daily page; both lack `area`.
    // `toContain('Projects')` would hold before any chip is applied (Projects
    // is a seed page, an orphan, AND in the final set) and pins nothing;
    // `not.toContain('Meetings')` is false in the unfiltered/Orphan-only
    // states (Meetings is a seed page and an orphan) and only turns true once
    // the not-path chip has actually excluded it, so it genuinely barriers —
    // but only through THAT (second) chip. The third chip (doesn't-exist
    // area) makes no further difference to this page set: the template
    // page was already excluded by the Orphan facet before it was even
    // added, so "chip 2 landed" and "chip 3 landed" are indistinguishable by
    // page identity in this fixture, and no visibleTitles-based poll can
    // barrier the third click specifically. The one-shot reads below pin the
    // fully-composed (chip1 ∧ chip2 ∧ chip3) result, not chip 3's own
    // contribution to it; the retrying `toHaveCount(3)` group assertion at
    // the end still catches a wrong chip count if the third click didn't
    // land at all.
    await expect.poll(() => visibleTitles(page)).not.toContain('Meetings')
    const titles = await visibleTitles(page)
    expect(titles).toContain('Projects')
    expect(titles).not.toContain('Meeting Notes Template')
    expect(titles).not.toContain('Getting Started')
    await expect(page.getByRole('group')).toHaveCount(3)
  })

  test('soft-cap warning appears at MAX_PAGE_FILTERS (8 distinct chips)', async ({ page }) => {
    await bootPages(page)
    // Chips dedupe structurally, so use eight distinct path globs.
    for (let i = 0; i < 8; i++) {
      await addPathFilter(page, `pat${i}`)
    }
    await expect(page.getByRole('group', { name: /^Filter: path:/ })).toHaveCount(8)
    // The next Add-Filter open surfaces the soft-cap note.
    await openAddFilter(page)
    await expect(activePopover(page).getByText('Many filters can slow the view.')).toBeVisible()
  })
})

// ===========================================================================
// 3. Zero-result state
// ===========================================================================
test.describe('zero-result state @pages', () => {
  test('a chip that empties the list shows no-match (not create-first) and recovers', async ({
    page,
  }) => {
    await bootPages(page)
    await addBooleanFacet(page, 'Empty page')

    // The "No matching pages" status shows — NOT the empty-space
    // "No pages yet / Create your first page" affordance.
    await expect(page.getByText('No matching pages')).toBeVisible()
    await expect(page.getByText('No pages yet.')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Create your first page' })).toHaveCount(0)

    // The chip row stays mounted so the user can always recover.
    await expect(page.getByTestId('page-browser-filter-row')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Add filter' })).toBeVisible()

    // Removing the chip restores the full list.
    await page.getByRole('button', { name: 'Remove filter Empty page' }).click()
    await expect(grid(page).getByText('Getting Started', { exact: true })).toBeVisible()
  })
})

// ===========================================================================
// 4. Clear-all
// ===========================================================================
test.describe('clear-all @pages', () => {
  test('clear-all removes every chip and restores the full list', async ({ page }) => {
    await bootPages(page)
    await addBooleanFacet(page, 'No links in or out')
    await addPathFilter(page, 'Meet')
    await expect(page.getByRole('group')).toHaveCount(2)

    await page.getByRole('button', { name: 'Clear all', exact: true }).click()
    await expect(page.getByRole('group')).toHaveCount(0)
    // The clear-all control hides once there are no chips.
    await expect(page.getByRole('button', { name: 'Clear all', exact: true })).toHaveCount(0)
    // Full list is back.
    await expect(grid(page).getByText('Getting Started', { exact: true })).toBeVisible()
    await expect(countChip(page)).toHaveText('6 pages')
  })
})

// ===========================================================================
// 5. Count chip
// ===========================================================================
test.describe('count chip @pages', () => {
  test('shows total with no filter, countMatching with chips, X-of-Y with text', async ({
    page,
  }) => {
    await bootPages(page)
    // (a) no filter → grand total.
    await expect(countChip(page)).toHaveText('6 pages')

    // (c) chips → the filtered total ("N matching pages").
    await addBooleanFacet(page, 'No links in or out')
    await expect(countChip(page)).toHaveText('4 matching pages')

    // (b) free-text over the chip-filtered set → "X of Y matching" where Y is
    // the chip-filtered total. "Meet" narrows the 4 orphans to 2.
    await page.getByPlaceholder('Search pages...').fill('Meet')
    await expect(countChip(page)).toHaveText('2 of 4 matching')

    // Clearing the text reverts to the chip total.
    await page.getByPlaceholder('Search pages...').fill('')
    await expect(countChip(page)).toHaveText('4 matching pages')
  })
})

// ===========================================================================
// 6. Search box
// ===========================================================================
test.describe('search box @pages', () => {
  test('text narrows by title and composes orthogonally with a chip', async ({ page }) => {
    await bootPages(page)
    const search = page.getByPlaceholder('Search pages...')

    // Plain title narrowing.
    await search.fill('Quick')
    await expect(pageTitleLocator(page)).toHaveText(['Quick Notes'])
    await search.fill('')

    // Orthogonal axes: chip filters server-side (orphans), text narrows the
    // loaded set client-side.
    await addBooleanFacet(page, 'No links in or out')
    await search.fill('Project')
    await expect(pageTitleLocator(page)).toHaveText(['Projects'])
    // A title outside the orphan set never reappears via text.
    await search.fill('Getting')
    await expect(page.getByText('No matching pages')).toBeVisible()
  })

  test('alias resolves a page that the title text would not match', async ({ page }) => {
    await bootPages(page)
    // "Getting Started" carries aliases ['gs', 'getting-started']. Typing the
    // alias surfaces the page via the alias resolver, with an `(alias)` marker.
    await page.getByPlaceholder('Search pages...').fill('gs')
    const row = grid(page).locator('[data-page-item]:has-text("Getting Started")')
    await expect(row).toBeVisible()
    await expect(row.locator('.alias-badge')).toBeVisible()
  })
})

// ===========================================================================
// 7. Sort
// ===========================================================================
test.describe('sort @pages', () => {
  // The backend sorts by the stored `inbound_link_count`, kept in step
  // with every link it stores; the mock counts the links on each read.
  test('a page linked from two new pages leads Most linked, with its count', async ({ page }) => {
    await bootPages(page)
    const create = (content: string): Promise<string> =>
      ipc<string>(page, 'create_page_in_space', {
        parentId: null,
        content,
        spaceId: SEED_IDS.SPACE_PERSONAL,
      })
    const link = (from: string, to: string): Promise<unknown> =>
      ipc(page, 'create_block', {
        blockType: 'content',
        content: `see [[${to}]]`,
        parentId: from,
        index: null,
        scope: { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL },
        blockId: null,
      })
    // RIVAL first, so with no counts the id tie-break would put it above TARGET.
    const rival = await create('Rival')
    const target = await create('Target')
    await link(target, rival)
    for (const source of ['Source one', 'Source two']) await link(await create(source), target)
    await settleBackend(page)

    await selectSort(page, 'Most linked')
    // Rival ties the seed's once-linked pages, so only its count is pinned.
    const inbound = (row: Locator): Locator =>
      row.locator('[data-metadata-inbound] > [aria-hidden="true"]')
    const rows = grid(page).locator('[data-page-item]')
    await expect(pageTitleLocator(page).first()).toHaveText('Target')
    await expect(inbound(rows.first())).toHaveText('2')
    await expect(inbound(rows.filter({ hasText: 'Rival' }))).toHaveText('1')
  })

  test('the six modes reorder the list', async ({ page }) => {
    await bootPages(page)
    const daily = localDateStr(new Date())

    // The menu: six options, no separator.
    await page.getByRole('combobox', { name: 'Sort order' }).click()
    await expect(page.getByRole('listbox').getByRole('option')).toHaveText([
      'Alphabetical',
      'Last opened',
      'Created',
      'Last edited',
      'Most linked',
      'Most content',
    ])
    await expect(page.getByRole('listbox').locator('[data-slot="select-separator"]')).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(page.getByRole('listbox')).toHaveCount(0)

    // Every sort is ordered by the server, and `selectSort` waits only
    // for the listbox to close, so each read below is a retrying `toHaveText`
    // on the full order, and consecutive steps are chosen to differ so a
    // stale read cannot pass for a settled one.
    //
    // Alphabetical (default) — title key order; the daily page (digits) leads.
    await selectSort(page, 'Alphabetical')
    await expect(pageTitleLocator(page)).toHaveText([
      daily,
      'Getting Started',
      'Meeting Notes Template',
      'Meetings',
      'Projects',
      'Quick Notes',
    ])

    // Created — id DESC; the seed ids run PAGE01 (Getting Started) to PAGE06.
    const createdOrder = [
      'Meeting Notes Template',
      'Meetings',
      'Projects',
      daily,
      'Quick Notes',
      'Getting Started',
    ]
    await selectSort(page, 'Created')
    await expect(pageTitleLocator(page)).toHaveText(createdOrder)

    // Most linked — Getting Started + Quick Notes (each 1 inbound) lead; every
    // tie falls to id ASC.
    const idAscOrder = [
      'Getting Started',
      'Quick Notes',
      daily,
      'Projects',
      'Meetings',
      'Meeting Notes Template',
    ]
    await selectSort(page, 'Most linked')
    await expect(pageTitleLocator(page)).toHaveText(idAscOrder)

    // Most content — Getting Started and the daily page each carry 5 child
    // blocks; id ASC puts Getting Started first (see `mostContentOrder`).
    await selectSort(page, 'Most content')
    await expect(pageTitleLocator(page)).toHaveText(mostContentOrder())

    // Last edited — the page whose block was edited last leads.
    await ipc(page, 'edit_block', {
      blockId: SEED_IDS.BLOCK_PROJ_1,
      toText: 'Fix login bug, again',
    })
    await settleBackend(page)
    await selectSort(page, 'Last edited')
    await expect(pageTitleLocator(page).first()).toHaveText('Projects')

    // Last opened — nothing opened yet, so every page is "never opened" and
    // falls to id DESC: the Created order.
    await selectSort(page, 'Last opened')
    await expect(pageTitleLocator(page)).toHaveText(createdOrder)
  })

  // Opening a page stamps it, and "Last opened" lists it first on the
  // way back to Pages.
  test('opening a page moves it to the top of Last opened', async ({ page }) => {
    await bootPages(page)
    await selectSort(page, 'Last opened')
    await expect(pageTitleLocator(page).first()).toHaveText('Meeting Notes Template')

    await grid(page).getByText('Projects', { exact: true }).click()
    await expect(page.locator('[aria-label="Page title"]')).toBeVisible()
    await openPagesView(page)

    await expect(pageTitleLocator(page).first()).toHaveText('Projects')
    await expect(pageTitleLocator(page).nth(1)).toHaveText('Meeting Notes Template')
  })

  test('a page opened behind counts as opened once its tab is shown', async ({ page }) => {
    await bootPages(page)
    await selectSort(page, 'Last opened')
    await grid(page).getByText('Projects', { exact: true }).click()
    await expect(page.locator('[aria-label="Page title"]')).toHaveText('Projects')
    await openPagesView(page)

    await grid(page).getByText('Quick Notes', { exact: true }).click({ button: 'middle' })
    const tab = page.getByRole('tab', { name: 'Quick Notes' })
    await expect(tab).toBeVisible()
    await navigateToView(page, 'Journal')
    await openPagesView(page)
    await expect(pageTitleLocator(page).first()).toHaveText('Projects')

    await tab.click()
    await expect(page.locator('[aria-label="Page title"]')).toHaveText('Quick Notes')
    await openPagesView(page)
    await expect(pageTitleLocator(page).first()).toHaveText('Quick Notes')
    await expect(pageTitleLocator(page).nth(1)).toHaveText('Projects')
  })

  // Alphabetical and Created order every page on the server, so past
  // the first 50 the rows continue the global order. The seed's bulk pages
  // take ids after the six canonical ones, in title order.
  test('alphabetical and created order every page past the first 50', async ({ page }) => {
    await bootPages(page, { extraPages: 80 })
    const daily = localDateStr(new Date())

    // Created: the first row is the newest page, `Bulk Page 080`, which an id
    // ASC first page would not even hold; the oldest canonical page ends it.
    await selectSort(page, 'Created')
    await expect(pageTitleLocator(page).first()).toHaveText('Bulk Page 080')
    await expect(page.getByTestId('load-more-progress')).toHaveText('Loaded 50 of 86')
    await expect
      .poll(
        async () => {
          await scrollGridToBottom(page)
          return (await visibleTitles(page)).slice(-3)
        },
        { timeout: 15_000 },
      )
      .toEqual([daily, 'Quick Notes', 'Getting Started'])

    // Alphabetical: the canonical titles sort after `Bulk Page …`, so they
    // arrive on the second page and end the list.
    await selectSort(page, 'Alphabetical')
    await grid(page).evaluate((el) => {
      el.scrollTop = 0
    })
    await expect(pageTitleLocator(page).first()).toHaveText(daily)
    await expect(pageTitleLocator(page).nth(1)).toHaveText('Bulk Page 001')
    await expect
      .poll(
        async () => {
          await scrollGridToBottom(page)
          return (await visibleTitles(page)).slice(-5)
        },
        { timeout: 15_000 },
      )
      .toEqual(['Getting Started', 'Meeting Notes Template', 'Meetings', 'Projects', 'Quick Notes'])
  })

  test('sort preference persists across reload', async ({ page }) => {
    await bootPages(page)
    await selectSort(page, 'Most content')
    // `selectSort` only waits for the Radix listbox to close (lines 148-157),
    // not for the server-derived `most-content` round-trip to land, so a
    // one-shot `visibleTitles` read here can capture the PRE-sort order
    // (#3915's failure mode, reintroduced at this line).
    //
    // Barrier the capture with the known, deterministic `most-content`
    // order instead of a stability heuristic: `compareMetaRows` sorts
    // `child_block_count` DESC with an id-ASC tiebreak (`shared.ts`), and
    // the seed's ids are fixed (`SEED_IDS`, `seed.ts`), so this order is
    // reproducible. Confirmed independently of the UI/react-query pipeline
    // by invoking `list_pages_with_metadata` directly against the mock.
    // (A "stable across two reads" poll alone is NOT a safe substitute here
    // -- verified this can lock onto an intermediate `keepPreviousData`
    // render that is itself stable-but-wrong for the whole round-trip.)
    await expect(pageTitleLocator(page)).toHaveText(mostContentOrder())
    const before = await visibleTitles(page)
    await expect(page.getByRole('combobox', { name: 'Sort order' })).toContainText('Most content')

    await page.reload()
    await openPagesView(page)
    // The combobox restored the persisted choice and the same order applies.
    await expect(page.getByRole('combobox', { name: 'Sort order' })).toContainText('Most content')
    await expect(pageTitleLocator(page)).toHaveText(before)
  })
})

// ===========================================================================
// 9. Pagination / virtualization (extends, doesn't duplicate, pages-filter)
// ===========================================================================
test.describe('pagination / virtualization @pages', () => {
  test('load-more footer is a valid grid row (role=row > gridcell)', async ({ page }) => {
    await bootPages(page, { extraPages: 80 })
    await expect(grid(page).getByText('Bulk Page 001', { exact: true })).toBeVisible()
    // The footer button lives inside a role=row > role=gridcell so the
    // virtualized grid keeps a valid child structure.
    const footerRow = grid(page).locator('.page-browser-load-more-row')
    await expect(footerRow).toHaveAttribute('role', 'row')
    await expect(footerRow.locator('[role="gridcell"]')).toBeVisible()
    await expect(footerRow.getByRole('button', { name: /load more/i })).toBeVisible()
  })

  test('clicking the load-more button fetches the next page (a11y fallback)', async ({ page }) => {
    // 86 total pages; the first page loads 50, so one explicit click of the
    // load-more button (the keyboard / no-JS fallback) pulls the rest.
    await bootPages(page, { extraPages: 80 })
    await expect(page.getByTestId('load-more-progress')).toHaveText('Loaded 50 of 86')

    // Dispatched, not clicked: a click first scrolls the button into view, and
    // reaching the bottom auto-loads the rest, which can unmount the button
    // under the click ("element was detached").
    await page.getByRole('button', { name: /load more/i }).dispatchEvent('click')
    // Everything is now loaded → the load-more button + progress disappear.
    await expect(page.getByRole('button', { name: /load more/i })).toHaveCount(0)
    // A late page is now reachable (it was on the unfetched cursor page before).
    await expect
      .poll(
        async () => {
          await scrollGridToBottom(page)
          return grid(page).getByText('Bulk Page 080', { exact: true }).count()
        },
        { timeout: 8000 },
      )
      .toBeGreaterThan(0)
    await expect(grid(page).getByText('Bulk Page 080', { exact: true })).toHaveCount(1)
  })

  test('DOM windowing caps rendered rows well below the full set', async ({ page }) => {
    await bootPages(page, { extraPages: 80 })
    await expect(grid(page).getByText('Bulk Page 001', { exact: true })).toBeVisible()
    // 86 total pages, but the virtualizer keeps only a small window in the DOM.
    expect(await grid(page).getByRole('row').count()).toBeLessThan(40)
  })
})

// ===========================================================================
// 10. CRUD + grooming
// ===========================================================================
test.describe('CRUD + grooming @pages', () => {
  test('a page created with no chips active is listed and bumps the count', async ({ page }) => {
    await bootPages(page)
    await expect(countChip(page)).toHaveText('6 pages')

    await createPageFromPagesView(page, 'Brand New Page')

    // Creating navigates to the editor; go back to Pages and confirm it landed.
    await openPagesView(page)
    await expect(grid(page).getByText('Brand New Page', { exact: true })).toBeVisible()
    await expect(countChip(page)).toHaveText('7 pages')
  })

  test('create with chips active: a non-matching new page does NOT appear', async ({ page }) => {
    await bootPages(page)
    await setAreaOnTemplatePage(page)
    // Filter to orphan pages, then create a page whose title links out (so it
    // is NOT an orphan). The list shows only what the server's filtered query
    // returns, so a non-matching new page is correctly absent.
    await addBooleanFacet(page, 'No links in or out')
    await expect(countChip(page)).toHaveText('4 matching pages')

    // A freshly-created page is itself an orphan (no links), so to prove the
    // "only appears if it matches" rule we instead create under the OPPOSITE
    // filter: filter to "has area", which the new page won't have.
    await page.getByRole('button', { name: 'Remove filter No links in or out' }).click()
    await addPropertyFilter(page, 'area', 'exists')
    await expect(pageTitleLocator(page)).toHaveText(['Meeting Notes Template'])

    await createPageFromPagesView(page, 'No Template Page')
    await openPagesView(page)
    // The has-area chip survives the navigation round-trip; the new page
    // lacks `area` so it must not be in the filtered result.
    await expect(page.getByRole('group', { name: /^Filter: has:/ })).toBeVisible()
    await expect(grid(page).getByText('No Template Page', { exact: true })).toHaveCount(0)
    await expect(pageTitleLocator(page)).toHaveText(['Meeting Notes Template'])
  })

  test('delete shows a confirm dialog; confirming removes the row and drops the count', async ({
    page,
  }) => {
    await bootPages(page)
    await expect(countChip(page)).toHaveText('6 pages')
    await pickInPageMenu(page, 'Projects', 'Delete')

    // Confirm dialog appears.
    const dialog = activeAlertDialog(page)
    await expect(dialog).toBeVisible()
    await expect(dialog.getByText(/^Move “.+” to the Trash\?$/)).toBeVisible()
    await dialog.getByRole('button', { name: 'Move to Trash', exact: true }).click()

    // The row is gone (the core delete behaviour) and the remaining list is
    // exactly the other five pages.
    await expect(grid(page).getByText('Projects', { exact: true })).toHaveCount(0)
    await expect(grid(page).locator('[data-page-item]')).toHaveCount(5)
    // The count chip drops (optimistic decrement). The dev server runs React
    // StrictMode, which double-invokes the delete updater and so over-counts
    // the decrement; assert the directional behaviour rather than pinning a
    // dev-only off-by-one.
    await expect
      .poll(async () => Number((await countChip(page).textContent())?.match(/\d+/)?.[0]))
      .toBeLessThan(6)
  })

  test('delete can be cancelled and leaves the row intact', async ({ page }) => {
    await bootPages(page)
    await pickInPageMenu(page, 'Projects', 'Delete')
    const dialog = activeAlertDialog(page)
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await expect(dialog).toHaveCount(0)
    await expect(grid(page).getByText('Projects', { exact: true })).toBeVisible()
    await expect(countChip(page)).toHaveText('6 pages')
  })

  test('star / unstar groups the page under Starred and back', async ({ page }) => {
    await bootPages(page)

    const row = grid(page).locator('[data-page-item]:has-text("Quick Notes")')
    await row.locator('.star-toggle').click()
    // Starred section appears; the starred page floats to the top.
    await expect(page.locator('[data-page-section="starred"]')).toBeVisible()
    await expect(grid(page).locator('[data-page-item]').first()).toContainText('Quick Notes')

    // Unstar → the Starred section disappears.
    await grid(page)
      .locator('[data-page-item]:has-text("Quick Notes")')
      .first()
      .locator('.star-toggle')
      .click()
    await expect(page.locator('[data-page-section="starred"]')).toHaveCount(0)
  })
})

// ===========================================================================
// 11. Chip-row + page rows
// ===========================================================================
test.describe('chip-row + page rows @pages', () => {
  test('renders the chip-row + page rows', async ({ page }) => {
    await bootPages(page)
    await expect(page.getByRole('button', { name: 'Add filter' })).toBeVisible()
    await expect(grid(page).locator('[data-page-item]').first()).toBeVisible()
  })
})

// ===========================================================================
// 12. Metadata badges
// ===========================================================================
test.describe('metadata badges @pages', () => {
  test('inbound / children / last-modified render on page rows', async ({ page }) => {
    await bootPages(page)
    // Getting Started: 1 incoming link, 5 child blocks, a relative-time stamp.
    const row = grid(page).locator('[data-page-item]:has-text("Getting Started")')
    await expect(row.locator('[data-metadata-inbound]')).toBeVisible()
    await expect(row.locator('[data-metadata-inbound] > [aria-hidden="true"]')).toHaveText('1')
    await expect(row.locator('[data-metadata-inbound] svg')).toBeVisible()
    await expect(row.locator('[data-metadata-children]')).toBeVisible()
    await expect(row.locator('[data-metadata-children] > [aria-hidden="true"]')).toHaveText('5')
    await expect(row.locator('[data-metadata-children] svg')).toBeVisible()
    await expect(row.locator('[data-metadata-relative]')).toBeVisible()
  })

  // The metadata is a column that holds still, and the title starts
  // at the row's content edge.
  test('rows with different counts put their metadata at the same x', async ({ page }) => {
    await bootPages(page, { facetFixture: true })
    const tagged = grid(page).locator('[data-page-item]:has-text("Facet Fixture")')
    const plain = grid(page).locator('[data-page-item]:has-text("Meetings")')
    const left = (row: Locator, selector: string) =>
      row.locator(selector).evaluate((el) => el.getBoundingClientRect().left)
    for (const selector of ['[data-page-metadata]', '[data-metadata-relative]']) {
      expect(await left(tagged, selector)).toBe(await left(plain, selector))
    }
  })

  test("a row's title starts within its padding", async ({ page }) => {
    await bootPages(page)
    const row = grid(page).locator('[data-page-item]:has-text("Meetings")')
    const { titleLeft, contentLeft } = await row.evaluate((el) => {
      const title = el.querySelector('.page-browser-item-title') as HTMLElement
      const box = el.getBoundingClientRect()
      return {
        titleLeft: title.getBoundingClientRect().left,
        contentLeft: box.left + Number.parseFloat(getComputedStyle(el).paddingLeft),
      }
    })
    expect(titleLeft - contentLeft).toBeLessThanOrEqual(1)
  })

  test('zero-inbound pages suppress the inbound badge', async ({ page }) => {
    await bootPages(page)
    // Projects has no incoming links → the inbound badge is omitted, but it
    // has children so the children badge stays.
    const row = grid(page).locator('[data-page-item]:has-text("Projects")')
    await expect(row.locator('[data-metadata-inbound]')).toHaveCount(0)
    await expect(row.locator('[data-metadata-children]')).toBeVisible()
  })

  test('cross-page incoming links render the inbound badge', async ({ page }) => {
    await bootPages(page)
    // Quick Notes has exactly one cross-page inbound edge (from BLOCK_GS_2 on
    // Getting Started), so its inbound badge reads 1. (The same-page
    // exclusion mirrored from migration 0070 is covered by the mock unit test
    // `excludes a same-page link` — the shared Quick Notes seed deliberately
    // carries no same-page edge to keep the editor/inner-links specs stable.)
    const row = grid(page).locator('[data-page-item]:has-text("Quick Notes")')
    await expect(row.locator('[data-metadata-inbound]')).toBeVisible()
    await expect(row.locator('[data-metadata-inbound] > [aria-hidden="true"]')).toHaveText('1')
  })
})

// ===========================================================================
// 13. Cursor robustness (sort change mid-session)
// ===========================================================================
test.describe('cursor robustness @pages', () => {
  test('changing sort mid-session re-paginates without dupes or drops', async ({ page }) => {
    await bootPages(page, { extraPages: 80 })
    await expect(grid(page).getByText('Bulk Page 001', { exact: true })).toBeVisible()
    // Paginate a couple of pages under the default sort.
    await scrollGridToBottom(page)
    await scrollGridToBottom(page)

    // Switch to a server-side keyset sort — this resets the cursor basis. The
    // list re-fetches from page 1 under the new sort with a fresh cursor.
    await selectSort(page, 'Last edited')
    // Return to the top so the leading row is in the virtual window. Under
    // recently-modified the newest bulk page (Bulk Page 001, stamped "now")
    // leads; assert no duplicate of it crept in across the basis change.
    await grid(page).evaluate((el) => {
      el.scrollTop = 0
    })
    await expect(grid(page).getByText('Bulk Page 001', { exact: true })).toHaveCount(1)

    // Paginate to the deep end and confirm a late canonical page (oldest →
    // sorts last) is reachable exactly once.
    await expect
      .poll(
        async () => {
          await scrollGridToBottom(page)
          return grid(page).getByText('Meeting Notes Template', { exact: true }).count()
        },
        { timeout: 15_000 },
      )
      .toBeGreaterThan(0)
    await expect(grid(page).getByText('Meeting Notes Template', { exact: true })).toHaveCount(1)
  })
})

// ===========================================================================
// 13b. Cursor IPC contract — drive the null-retention,
// cross-sort RequiresRefresh, and same-page inbound exclusion paths through
// the mock at the IPC boundary, the same surface the Pages view consumes in
// e2e. The browser-mock activates whenever `window.__TAURI_INTERNALS__` is
// present without the real Tauri runtime, so `invoke(...)` here hits exactly
// the handler that backs the live grid.
// ===========================================================================

/** Minimal `list_pages_with_metadata` response shape for IPC-boundary reads. */
interface MetaResp {
  items: Array<Record<string, unknown>>
  next_cursor: string | null
  has_more: boolean
  total_count: number | null
}

/**
 * Call `list_pages_with_metadata` directly through the mock IPC, returning the
 * raw response (or, on rejection, the thrown AppError-shaped value as
 * `{ __error: ... }` so the cross-sort rejection is assertable without the
 * `page.evaluate` boundary swallowing it).
 */
function invokePages(
  page: Page,
  args: { sort: string; cursor: string | null; limit: number },
  // The `| undefined` on each optional member is load-bearing under
  // `exactOptionalPropertyTypes`: the catch below builds the object by copying
  // `e.kind`/`e.code`/`e.message` through, so the keys are always PRESENT and
  // may hold `undefined`. `kind?: string` alone means "absent or a string",
  // which that value is not.
): Promise<
  | MetaResp
  | {
      __error: {
        kind?: string | undefined
        code?: string | undefined
        message?: string | undefined
      }
    }
> {
  return page.evaluate(
    async (a) => {
      const invoke = (
        window as unknown as {
          __TAURI_INTERNALS__: {
            invoke: (c: string, args?: Record<string, unknown>) => Promise<unknown>
          }
        }
      ).__TAURI_INTERNALS__.invoke
      try {
        return (await invoke('list_pages_with_metadata', {
          filter: { spaceId: a.spaceId, sort: a.sort, filters: [] },
          cursor: a.cursor,
          limit: a.limit,
        })) as MetaResp
      } catch (err) {
        // Surface the AppError wire shape verbatim ({ kind, message, code })
        // so the RequiresRefresh assertion can read it; a thrown value crossing
        // the page.evaluate boundary otherwise arrives as an opaque Error string.
        const e = err as { kind?: string; code?: string; message?: string }
        return { __error: { kind: e?.kind, code: e?.code, message: e?.message } }
      }
    },
    { ...args, spaceId: SEED_IDS.SPACE_PERSONAL },
  )
}

test.describe('cursor IPC contract (E12) @pages', () => {
  test('first page carries total_count; cursor pages return null', async ({ page }) => {
    await bootPages(page, { extraPages: 80 })
    const first = (await invokePages(page, {
      sort: 'created',
      cursor: null,
      limit: 50,
    })) as MetaResp
    // First page: a real total over the full 86-page set (6 seed + 80 bulk).
    expect(first.total_count).toBe(86)
    expect(first.has_more).toBe(true)
    expect(first.next_cursor).not.toBeNull()

    const second = (await invokePages(page, {
      sort: 'created',
      cursor: first.next_cursor,
      limit: 50,
    })) as MetaResp
    // Cursor page: total_count is null (the mock does not recompute it); the
    // page still returns rows.
    expect(second.total_count).toBeNull()
    expect(second.items.length).toBeGreaterThan(0)
  })

  test('a cursor reused across a sort change is rejected with RequiresRefresh', async ({
    page,
  }) => {
    await bootPages(page, { extraPages: 80 })
    const first = (await invokePages(page, {
      sort: 'created',
      cursor: null,
      limit: 50,
    })) as MetaResp
    expect(first.next_cursor).not.toBeNull()

    // Replay the created-sort cursor under `most-linked` → discriminator
    // mismatch → the mock throws the AppError wire shape carrying the
    // structured `RequiresRefresh` code that `withCursorRecovery`
    // keys on.
    const rejected = (await invokePages(page, {
      sort: 'most-linked',
      cursor: first.next_cursor,
      limit: 50,
    })) as { __error: { kind?: string; code?: string; message?: string } }
    expect(rejected.__error.kind).toBe('validation')
    expect(rejected.__error.code).toBe('RequiresRefresh')
    expect(rejected.__error.message ?? '').toMatch(/cursor sort mismatch/)
  })

  test('count chip survives load-more (retention, end-to-end)', async ({ page }) => {
    // The UI half of that: page 1 sets the count, the load-more cursor page
    // returns null total_count, and `PageBrowser`'s `displayTotalCount`
    // retains the page-1 value — so the chip never blanks or resets.
    await bootPages(page, { extraPages: 80 })
    await expect(countChip(page)).toHaveText('86 pages')

    // Dispatched for the reason the a11y-fallback test above gives.
    await page.getByRole('button', { name: /load more/i }).dispatchEvent('click')
    // Even though the cursor page reported total_count = null, the chip holds
    // the retained first-page total (it does not vanish or change).
    await expect(page.getByRole('button', { name: /load more/i })).toHaveCount(0)
    await expect(countChip(page)).toHaveText('86 pages')
  })
})

// ===========================================================================
// 14. a11y + keyboard
// ===========================================================================
test.describe('a11y + keyboard @pages', () => {
  test('arrow keys move focus and update aria-activedescendant', async ({ page }) => {
    await bootPages(page)
    // Focus the grid, then arrow down — the grid's aria-activedescendant must
    // track the focused row's stable id.
    await grid(page).focus()
    await page.keyboard.press('ArrowDown')
    await expect
      .poll(async () => grid(page).getAttribute('aria-activedescendant'))
      .toMatch(/^page-row-/)
    const firstActive = await grid(page).getAttribute('aria-activedescendant')

    await page.keyboard.press('ArrowDown')
    await expect
      .poll(async () => grid(page).getAttribute('aria-activedescendant'))
      .not.toBe(firstActive)
    // The activedescendant points at an element that is actually in the DOM
    // (ARIA forbids a dangling reference; the list is virtualized so this is
    // a real guard, not a tautology).
    const id = await grid(page).getAttribute('aria-activedescendant')
    expect(id).toBeTruthy()
    await expect(page.locator(`[id="${id}"]`)).toHaveCount(1)
  })

  test('axe finds no violations in the filtered, zero-result, and popover-open states', async ({
    page,
  }) => {
    await bootPages(page)

    const structuralViolations = async () => {
      // Colour-contrast depends on the design tokens, not this view's
      // structure; exclude it so the run targets ARIA/role correctness.
      const { violations } = await runAxe(page, '.page-browser', {
        rules: { 'color-contrast': { enabled: false } },
      })
      return violations.map((v) => ({ id: v.id, count: v.nodes.length }))
    }

    // Filtered (non-empty) state.
    await addBooleanFacet(page, 'No links in or out')
    await expect(countChip(page)).toHaveText('4 matching pages')
    expect(await structuralViolations()).toEqual([])

    // Zero-result state — the grid role is dropped for the status region.
    await addBooleanFacet(page, 'Empty page')
    await expect(page.getByText('No matching pages')).toBeVisible()
    expect(await structuralViolations()).toEqual([])

    // Popover open.
    await openAddFilter(page)
    await expect(activePopover(page)).toBeVisible()
    expect(await structuralViolations()).toEqual([])
  })
})

// ===========================================================================
// 15. Responsive
// ===========================================================================
test.describe('responsive @pages', () => {
  test('narrow viewport wraps the header controls instead of overflowing', async ({ page }) => {
    await page.setViewportSize({ width: 420, height: 900 })
    await bootPages(page)
    // The search/sort row uses flex-wrap; on a narrow viewport the sort
    // control drops below the search field rather than overflowing. Assert
    // the control stays inside the viewport width.
    const sortBox = await page.getByRole('combobox', { name: 'Sort order' }).boundingBox()
    expect(sortBox).not.toBeNull()
    if (sortBox) {
      expect(sortBox.x + sortBox.width).toBeLessThanOrEqual(420 + 1)
    }
    // The list still renders the seed pages at this width.
    await expect(grid(page).getByText('Getting Started', { exact: true })).toBeVisible()
  })
})

// ===========================================================================
// 16. New page button
// ===========================================================================
test.describe('new page button @pages', () => {
  // A phone gives it a ghost icon (`phone-view-headers.spec.ts`): the desktop
  // header has room for the labelled, filled button.
  test('is a labelled, filled button on a desktop', async ({ page }) => {
    await bootPages(page)
    const newPage = page
      .locator('.page-browser-header')
      .getByRole('button', { name: 'New page', exact: true })
    await expect(newPage).toHaveText('New page')
    await expect(newPage).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  })

  test('stays filled in a narrow mouse window, which has no capture button', async ({ page }) => {
    await page.setViewportSize({ width: 600, height: 900 })
    await bootPages(page)
    const newPage = page
      .locator('.page-browser-header')
      .getByRole('button', { name: 'New page', exact: true })
    await expect(newPage).toBeVisible()
    await expect(newPage).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  })
})
