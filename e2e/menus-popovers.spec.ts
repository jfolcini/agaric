/**
 * E2E — menu / popover / dropdown open → item → Escape → focus-restore flows
 * (#1171).
 *
 * These five non-touch surfaces have unit coverage but no end-to-end proof
 * that, in the real app shell, the trigger opens the overlay, an item inside
 * fires, and dismissal (Escape / outside-click / select) both closes the
 * overlay AND restores focus to the trigger. We assert on rendered DOM only —
 * a visible popover, a checked item, `toBeFocused()` — never component
 * internals.
 *
 * Surfaces covered:
 *   1. TabBar tab switcher               (src/components/layout/TabBar.tsx)
 *   2. Source page picker (Add filter)   (src/components/backlink-filter/categories/SourcePageFilterForm.tsx)
 *   3. FilterHelperPopover (Add filter)  (src/components/search/FilterHelperPopover.tsx)
 *   4. JournalCalendarDropdown           (src/components/journal/JournalCalendarDropdown.tsx)
 *   5. HasTagFilterForm tag picker       (src/components/backlink-filter/categories/HasTagFilterForm.tsx)
 *
 * Harness: the established `./helpers` exports (`waitForBoot`, `openPage`,
 * `openSearchView`, `activePopover`) — no bespoke scaffolding.
 */

import type { Page } from '@playwright/test'

import {
  activePopover,
  chooseSelectOption,
  expect,
  openPage,
  openSearchView,
  test,
  waitForBoot,
} from './helpers'

// ===========================================================================
// 1. TabBar tab switcher
// ===========================================================================
//
// The TabBar renders on a desktop viewport with two or more tabs; Ctrl+T
// duplicates the active page into a second tab. The caret left of the tabs
// opens the switcher (its filter flow is in tab-switcher.spec.ts).

test.describe('TabBar tab switcher (#1171 surface 1) @pages @search @journal', () => {
  test('open → switch tab → Escape closes and restores focus to the caret', async ({ page }) => {
    await waitForBoot(page)
    await openPage(page, 'Getting Started')
    await page.keyboard.press('Control+t')

    const tablist = page.getByRole('tablist', { name: 'Editor tabs' })
    await expect(tablist.getByRole('tab', { selected: true })).toHaveCount(1)
    const caret = page.getByRole('button', { name: 'Switch tab', exact: true })
    const switcher = page.getByRole('dialog', { name: 'Switch tab' })

    await caret.click()
    const rows = switcher.getByRole('option')
    await expect(rows).toHaveCount(2)
    await rows.nth(0).click()
    await expect(switcher).toHaveCount(0)
    await expect(tablist.getByRole('tab').nth(0)).toHaveAttribute('aria-selected', 'true')

    await caret.click()
    await expect(switcher).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(switcher).toHaveCount(0)
    await expect(caret).toBeFocused()
  })
})

// ===========================================================================
// 2. Source page picker (linked references › Add filter › Source page)
// ===========================================================================
//
// SourcePageFilterForm (src/components/backlink-filter/categories/
// SourcePageFilterForm.tsx) mounts in the add-filter row when the Source page
// category is picked. Its picker button opens a popover listing the pages the
// references come from. Seed data: "Quick Notes" QN_1 contains
// [[PAGE_GETTING_STARTED]], so "Getting Started" lists Quick Notes. The picker
// sits inside the add-filter form, whose Escape cancels the row: an Escape that
// closes the list must leave the row and its picker in place.

/** Open Add filter on Getting Started's references and pick the Source page category. */
async function openSourcePagePicker(page: Page) {
  await waitForBoot(page)
  await openPage(page, 'Getting Started')
  const refs = page.getByTestId('linked-references')
  await refs.getByRole('button', { name: 'Add filter', exact: true }).click()
  await chooseSelectOption(page, 'Filter category', 'Source page')
  return refs.getByTestId('source-page-picker')
}

test.describe('Source page picker (#1171 surface 2) @pages @search @journal', () => {
  test('open → pick a page → Escape closes the list and restores focus to its trigger', async ({
    page,
  }) => {
    const trigger = await openSourcePagePicker(page)
    await expect(trigger).toHaveText('Select page')
    await trigger.click()

    const popover = activePopover(page)
    await expect(popover.getByPlaceholder('Search pages...')).toBeVisible()

    // Picking a row closes the list and names the page on the trigger.
    await popover.getByRole('button', { name: /^Quick Notes/ }).click()
    await expect(activePopover(page)).toHaveCount(0)
    await expect(trigger).toHaveText('Quick Notes')

    await trigger.click()
    await expect(activePopover(page)).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(activePopover(page)).toHaveCount(0)
    await expect(trigger).toBeFocused()
  })

  test('outside-click closes the Source page list', async ({ page }) => {
    const trigger = await openSourcePagePicker(page)
    await trigger.click()
    await expect(activePopover(page)).toBeVisible()

    // Click the page title (well outside the popover) → Radix outside-click
    // dismissal.
    await page.locator('[aria-label="Page title"]').click()
    await expect(activePopover(page)).toHaveCount(0)
  })
})

// ===========================================================================
// 3. FilterHelperPopover — search panel "Add filter"
// ===========================================================================
//
// FilterHelperPopover (src/components/search/FilterHelperPopover.tsx) anchors
// the "Add filter" button (data-testid="add-filter-button", line 239) in the
// SearchPanel. Clicking it opens the category menu (data-testid
// "filter-helper-menu", line 250); picking "Tag" swaps the content in place to
// the tag value form (data-testid "filter-helper-tag", line 291); selecting an
// option applies the filter and closes the popover (handleTagSelect, lines
// 173-176).

test.describe('FilterHelperPopover +Filter (#1171 surface 3) @pages @search @journal', () => {
  test.beforeEach(async ({ page }) => {
    await openSearchView(page)
  })

  test('open menu → pick Tag dimension → value form → apply closes the popover', async ({
    page,
  }) => {
    await page.getByTestId('add-filter-button').click()

    // Main category menu.
    const helperMenu = page.getByTestId('filter-helper-menu')
    await expect(helperMenu).toBeVisible()

    // Pick the "Tag" dimension → the in-place tag value form replaces the menu.
    await helperMenu.getByText('Tag', { exact: true }).click()
    const tagForm = page.getByTestId('filter-helper-tag')
    await expect(tagForm).toBeVisible()
    await expect(helperMenu).toHaveCount(0)

    // The tag listbox is an ARIA combobox/listbox; seed tags come from
    // list_tags_by_prefix. Applying #work routes through onAddTag and closes
    // the popover (FilterHelperPopover.tsx lines 173-176).
    await tagForm.getByRole('option', { name: '#work' }).click()
    await expect(page.getByTestId('filter-helper-tag')).toHaveCount(0)

    // The applied filter surfaces as a chip and is reflected in the query.
    await expect(page.getByTestId('filter-chip-bar')).toContainText('tag:#work')
  })

  test('Escape inside the tag form closes the FilterHelperPopover', async ({ page }) => {
    await page.getByTestId('add-filter-button').click()
    await page.getByTestId('filter-helper-menu').getByText('Tag', { exact: true }).click()
    const tagInput = page.getByTestId('filter-helper-tag').getByRole('combobox')
    await expect(tagInput).toBeVisible()

    // The tag combobox handles Escape → handleOpenChange(false) (lines
    // 198-201), closing the whole popover.
    await tagInput.press('Escape')
    await expect(page.getByTestId('filter-helper-tag')).toHaveCount(0)
    await expect(page.getByTestId('filter-helper-menu')).toHaveCount(0)
  })

  test('outside-click closes the FilterHelperPopover', async ({ page }) => {
    await page.getByTestId('add-filter-button').click()
    await expect(page.getByTestId('filter-helper-menu')).toBeVisible()

    // Click the search input (outside the Radix popover) → dismissal.
    await page.getByPlaceholder('Search blocks...').click()
    await expect(page.getByTestId('filter-helper-menu')).toHaveCount(0)
  })
})

// ===========================================================================
// 4. JournalCalendarDropdown (journal date picker)
// ===========================================================================
//
// JournalControls (src/components/journal/JournalControls.tsx) renders the
// calendar icon button (aria-label "Open calendar picker",
// journal.openCalendar / pages.ts:40) which toggles the
// JournalCalendarDropdown. The dropdown is a non-modal role="dialog"
// (JournalCalendarDropdown.tsx line 217, aria-label "Date picker"). It owns
// its own Escape handler (lines 181-190) and restores focus to the opener on
// unmount (lines 173-178). Selecting a non-selected, in-month day fires
// onSelectDate (Calendar onSelect, line 233) → navigateToDate + close. The app
// boots into the journal daily view, so the control is present without extra
// navigation.

test.describe('JournalCalendarDropdown (#1171 surface 4) @pages @search @journal', () => {
  test('open → pick a date → dropdown closes and focus restores to the calendar button', async ({
    page,
  }) => {
    await waitForBoot(page)

    const calBtn = page.getByRole('button', { name: 'Open calendar picker' })
    await expect(calBtn).toBeVisible()
    await calBtn.click()

    // The dropdown is a role="dialog" labelled "Date picker".
    const dropdown = page.getByRole('dialog', { name: 'Date picker' })
    await expect(dropdown).toBeVisible()
    await expect(calBtn).toHaveAttribute('aria-expanded', 'true')

    // Week-number and month navigation are present (showWeekNumber +
    // onWeekNumberClick / onMonthClick, JournalCalendarDropdown.tsx lines
    // 236-239) — assert the affordances render.
    await expect(dropdown.getByRole('button', { name: /Go to week/ }).first()).toBeVisible()
    await expect(dropdown.getByRole('button', { name: 'Go to monthly view' })).toBeVisible()

    // Pick a real, in-month, non-selected day. react-day-picker renders each
    // day as a role="gridcell" with data-selected/data-outside markers
    // (DayPicker grid); the inner <button> is the click target. Selecting the
    // already-selected day would deselect (onSelect receives undefined → our
    // guard `day && onSelectDate(day)` no-ops), so we deliberately avoid
    // [data-today]/[data-selected]/[data-outside].
    const day = dropdown
      .locator(
        '[role="gridcell"]:not([data-outside]):not([data-selected]):not([data-today]) button',
      )
      .first()
    await expect(day).toBeVisible()
    await day.click()

    // Selecting a date unmounts the dropdown (setCalendarOpen(false)) — the
    // change fired. Focus restores to the opener via the unmount effect.
    await expect(page.getByRole('dialog', { name: 'Date picker' })).toHaveCount(0)
    await expect(calBtn).toBeFocused()
  })

  test('Escape closes the JournalCalendarDropdown and restores focus', async ({ page }) => {
    await waitForBoot(page)

    const calBtn = page.getByRole('button', { name: 'Open calendar picker' })
    await calBtn.click()
    await expect(page.getByRole('dialog', { name: 'Date picker' })).toBeVisible()

    // The dropdown's own keydown handler closes on Escape (lines 181-190).
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog', { name: 'Date picker' })).toHaveCount(0)
    await expect(calBtn).toBeFocused()
  })

  test('outside-click (backdrop) closes the JournalCalendarDropdown', async ({ page }) => {
    await waitForBoot(page)

    const calBtn = page.getByRole('button', { name: 'Open calendar picker' })
    await calBtn.click()
    const dropdown = page.getByRole('dialog', { name: 'Date picker' })
    await expect(dropdown).toBeVisible()

    // The dropdown renders a fixed full-screen backdrop (role="presentation",
    // line 213) whose onClick fires onClose. Click the top-left corner, away
    // from the anchored calendar panel (which sits at the top-right).
    await page.mouse.click(8, 8)
    await expect(page.getByRole('dialog', { name: 'Date picker' })).toHaveCount(0)
  })
})

// ===========================================================================
// 5. HasTagFilterForm tag picker (backlink "Has tag" filter)
// ===========================================================================
//
// The backlink BacklinkFilterBuilder (LinkedReferences.tsx lines 356-366)
// exposes an "Add filter" button (backlink.addFilterLabel = "Add filter",
// BacklinkFilterBuilder.tsx lines 202-211). It reveals AddFilterRow, whose
// category Select offers "Has tag" (AddFilterRow.tsx line 251), mounting
// HasTagFilterForm. That form's trigger
// (data-testid="tag-search-popover", HasTagFilterForm.tsx line 87) opens a
// Radix popover wrapping a cmdk Command list of seed tags; selecting one fires
// handleSelect → close (lines 75-78).

test.describe('HasTagFilterForm tag picker (#1171 surface 5) @pages @search @journal', () => {
  test('Has tag filter → tag picker opens → select a tag → Escape closes', async ({ page }) => {
    await waitForBoot(page)
    await openPage(page, 'Getting Started')

    const refs = page.getByTestId('linked-references')
    await expect(refs).toBeVisible()

    // Reveal the AddFilterRow inside the backlink filter builder. This "Add
    // filter" button is scoped to the linked-references panel (distinct from
    // the pages-view "Add filter").
    await refs.getByRole('button', { name: 'Add filter', exact: true }).click()

    // Pick the "Has tag" category from the Select. The trigger is labelled
    // "Filter category" (backlink.filterCategoryLabel, references.ts:109).
    await refs.getByRole('combobox', { name: 'Filter category' }).click()
    await page.getByRole('option', { name: 'Has tag' }).click()

    // HasTagFilterForm mounts its trigger button (data-testid
    // "tag-search-popover", HasTagFilterForm.tsx lines 82-90).
    const tagTrigger = page.getByTestId('tag-search-popover')
    await expect(tagTrigger).toBeVisible()
    await tagTrigger.click()

    // The popover (MenuPopoverContent → data-slot="popover-content") hosts the
    // cmdk Command list seeded with work/personal/idea tags.
    const popover = activePopover(page)
    await expect(popover).toBeVisible()
    await expect(popover.getByPlaceholder('Search tags...')).toBeVisible()

    // Select a tag (cmdk CommandItem rows render the tag name). Selecting fires
    // handleSelect → setTagSearchOpen(false): the popover closes and the
    // trigger relabels to the chosen tag.
    await popover.getByRole('option', { name: 'work' }).click()
    await expect(activePopover(page)).toHaveCount(0)
    await expect(page.getByTestId('tag-search-popover')).toHaveText('work')

    // Re-open and confirm Escape dismisses the Radix popover.
    await page.getByTestId('tag-search-popover').click()
    await expect(activePopover(page)).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(activePopover(page)).toHaveCount(0)
  })

  // #6729: the Select returns focus to its trigger one timer after its list
  // unmounts. The timer is held here until the picker is open, the order a
  // stalled main thread produces by chance.
  test('the tag picker stays open when the category Select refocuses late', async ({ page }) => {
    await waitForBoot(page)
    await openPage(page, 'Getting Started')

    const refs = page.getByTestId('linked-references')
    await refs.getByRole('button', { name: 'Add filter', exact: true }).click()
    await refs.getByRole('combobox', { name: 'Filter category' }).click()

    await page.evaluate(() => {
      const w = window as unknown as { __held: Array<() => void>; setTimeout: unknown }
      const realSetTimeout = window.setTimeout.bind(window)
      w.__held = []
      w.setTimeout = (fn: () => void, ms?: number, ...rest: unknown[]) => {
        if (ms) return realSetTimeout(fn, ms, ...rest)
        w.__held.push(fn)
        return 0
      }
    })
    await page.getByRole('option', { name: 'Has tag' }).click()

    await page.getByTestId('tag-search-popover').click()
    const popover = activePopover(page)
    await expect(popover.getByPlaceholder('Search tags...')).toBeFocused()

    const released = await page.evaluate(() => {
      const w = window as unknown as { __held: Array<() => void> }
      const held = w.__held.splice(0)
      for (const fn of held) fn()
      return held.length
    })
    expect(released).toBeGreaterThan(0)

    await expect(popover.getByPlaceholder('Search tags...')).toBeFocused()
    await popover.getByRole('option', { name: 'work' }).click()
    await expect(page.getByTestId('tag-search-popover')).toHaveText('work')
  })
})
