import type { Locator, Page } from '@playwright/test'

import { focusBlock, saveBlock } from './editor'
import { expect } from './fixtures'
import { waitForBoot } from './navigation'
import { activePopover, activeSheet } from './overlays'

/** Boot the app and open the find-in-files Search view (SearchPanel). */
export async function openSearchView(page: Page): Promise<Locator> {
  await waitForBoot(page)
  await page
    .locator('[data-slot="sidebar"]')
    .getByRole('button', { name: 'Search', exact: true })
    .click()
  await expect(page.getByTestId('header-label')).toContainText('Search')
  const input = page.getByPlaceholder('Search blocks...')
  await expect(input).toBeVisible()
  return input
}

/** Type `query` into the Search view and submit it. */
export async function submitSearch(page: Page, query: string): Promise<void> {
  // The placeholder changes in regex mode; the accessible name does not.
  const input = page.getByRole('combobox', { name: 'Search blocks' })
  await input.fill(query)
  await input.press('Enter')
}

/** Block ids of the rendered search result rows, sorted. */
export async function searchResultIds(page: Page): Promise<string[]> {
  const ids = await page
    .locator('[data-testid^="search-result-row-"]')
    .evaluateAll((rows) =>
      rows.map((r) => r.getAttribute('data-testid')?.replace('search-result-row-', '') ?? ''),
    )
  return ids.toSorted()
}

/**
 * Submit `query` until the listed result ids are exactly `ids`, in that order when `ordered`. Each
 * try submits again, which re-runs the search, so the retry waits out the backend's FTS write;
 * seeding through a helper that settles the backend first, as `seedSearchBlocks` does, makes the
 * first try the one that lands.
 */
export async function expectSearchListed(
  page: Page,
  query: string,
  ids: string[],
  ordered = false,
): Promise<void> {
  const want = ordered ? ids : ids.toSorted()
  await expect(async () => {
    await submitSearch(page, query)
    await expect
      .poll(
        async () => {
          if (!ordered) return searchResultIds(page)
          return page
            .locator('[data-testid^="search-result-row-"]')
            .evaluateAll((rows) =>
              rows.map(
                (r) => r.getAttribute('data-testid')?.replace('search-result-row-', '') ?? '',
              ),
            )
        },
        { timeout: 2_000 },
      )
      .toEqual(want)
  }).toPass()
}

/** Open the search sheet on *This page*, from the ⋮ menu of the page or journal day. */
export async function openFindInPageMobile(page: Page): Promise<Locator> {
  await page.getByRole('button', { name: 'Page actions', exact: true }).first().click()
  await page
    .getByRole('menu', { name: 'Page actions' })
    .getByRole('menuitem', { name: 'Find in page', exact: true })
    .click()
  const sheet = page.getByTestId('search-sheet')
  await expect(sheet.getByTestId('in-page-find-input')).toBeVisible()
  await sheet.evaluate((el) => Promise.all(el.getAnimations().map((slide) => slide.finished)))
  return sheet
}

/**
 * Open the *Add filter* menu in `scope` (a popover, a bottom sheet on a phone)
 * and return its content locator, guaranteeing it is visible before the caller
 * interacts with it.
 *
 * Why a helper: a bare `getByRole('Add filter').click()` is racy under the
 * pre-push load — the click can land a frame before Radix wires the trigger,
 * so the popover never opens and the *next* interaction times out with a
 * misleading "element not found" deep inside the popover. Here we click,
 * wait for the popover, and (only if it never appeared) click once more.
 * The re-click fires solely on the not-opened path, so it can't toggle an
 * already-open popover shut.
 */
export async function openAddFilter(page: Page, scope: Page | Locator = page): Promise<Locator> {
  const trigger = scope.getByRole('button', { name: 'Add filter', exact: true })
  const pop = activePopover(page).or(activeSheet(page))
  await trigger.click()
  try {
    await expect(pop).toBeVisible({ timeout: 5000 })
  } catch {
    await trigger.click()
    await expect(pop).toBeVisible({ timeout: 10000 })
  }
  return pop
}

/** Press the row `filter` of the *Add filter* menu in `scope`, and return the popover it is in. */
export async function pickFilterRow(
  page: Page,
  filter: string,
  scope: Page | Locator = page,
): Promise<Locator> {
  const pop = await openAddFilter(page, scope)
  await pop.getByTestId('add-filter-menu').getByText(filter, { exact: true }).click()
  return pop
}

/**
 * Remove the Pages view's default "Exclude journal pages" chip, for a
 * spec whose fixture is a journal page. Call with the Pages view open.
 */
export async function showJournalPages(page: Page): Promise<void> {
  const chip = page.getByRole('group', { name: 'Filter: Exclude journal pages' })
  await chip.getByRole('button', { name: 'Remove filter Exclude journal pages' }).click()
  await expect(chip).toHaveCount(0)
}

/** Open a phone's Filters sheet, on Pages, Search or Graph, and return it. */
export async function openFiltersSheet(page: Page): Promise<Locator> {
  await page.getByTestId('filters-button').tap()
  const sheet = page.getByRole('dialog', { name: 'Filters', exact: true })
  await expect(sheet).toBeVisible()
  return sheet
}

/** Add a filter of the Pages menu that needs no value from the open Filters sheet. */
export async function addPagesFilterInSheet(
  page: Page,
  sheet: Locator,
  filter: string,
): Promise<void> {
  await sheet.getByRole('button', { name: 'Add filter', exact: true }).tap()
  const menu = page.getByRole('dialog', { name: 'Add filter', exact: true })
  await menu.getByRole('button', { name: new RegExp(`^${filter}`) }).tap()
  await expect(menu).toBeHidden()
  await expect(sheet.locator('[data-slot="filter-pill"]', { hasText: filter })).toBeVisible()
}

/** Make the first block of the open page the query `text`; returns its result widget. */
export async function writeQueryBlock(page: Page, text: string): Promise<Locator> {
  await focusBlock(page)
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.type(`{{query ${text}}}`, { delay: 10 })
  await saveBlock(page)
  return page.getByTestId('sortable-block').first().getByTestId('query-result')
}

/** Runs a palette command by its label, from the Commands mode Ctrl+P opens. */
export async function runPaletteCommand(page: Page, label: string): Promise<void> {
  await page.keyboard.press('Control+p')
  const input = page.getByTestId('command-palette-input')
  await expect(input).toBeFocused()
  await input.fill(label)
  await page
    .getByTestId('command-palette')
    .getByRole('option', { name: label, exact: true })
    .click()
  await expect(input).toBeHidden()
}
