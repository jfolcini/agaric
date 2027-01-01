// @real-backend
/**
 * E2E — search happy paths: Enter commits a search without waiting
 * for the debounce, and searches again on an unchanged query; a result click
 * opens its page with the block scrolled into view and focused; and the
 * palette's Toggle sidebar and Keyboard shortcuts entries. Each step is one
 * mock IPC or none, so the mock lane shows every failure.
 */

import type { Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  activeSheet,
  expect,
  ipc,
  navigateToView,
  openPage,
  openSearchView,
  pauseClock,
  reopenPage,
  searchResultIds,
  seedSearchBlocks,
  submitSearch,
  test,
  waitForBoot,
} from './helpers'

const MARK = 'quokka'

/**
 * The real backend indexes a block in the background, so a search waits until
 * the index holds it; the mock indexes at once.
 */
async function waitIndexed(page: Page, id: string): Promise<void> {
  await expect
    .poll(
      async () => {
        const found = await ipc<{ items: Array<{ id: string }> }>(page, 'search_blocks', {
          query: MARK,
          cursor: null,
          limit: 10,
          filter: { scope: { kind: 'spaces', space_ids: [SEED_IDS.SPACE_PERSONAL] } },
        })
        return found.items.map((item) => item.id)
      },
      { timeout: 15_000 },
    )
    .toContain(id)
}

test('Enter runs the search without waiting for the debounce @search', async ({ page }) => {
  await page.clock.install()
  const input = await openSearchView(page)
  const [id] = await seedSearchBlocks(page, [{ content: `${MARK} on enter` }])
  // Paused, the input's debounce never fires: a result can only come from Enter.
  await pauseClock(page)

  await input.fill(MARK)
  await input.press('Enter')
  // `runFor(0)` fires only timers already due (TanStack Query's zero-delay
  // notify), so the clock never reaches the debounce.
  await expect
    .poll(async () => {
      await page.clock.runFor(0)
      return searchResultIds(page)
    })
    .toEqual([id])
})

// A block written just before a search can miss the index; Enter again retries.
test('Enter on an unchanged query searches again and lists a block indexed since @search', async ({
  page,
}) => {
  await openSearchView(page)
  const [before = ''] = await seedSearchBlocks(page, [{ content: `${MARK} before` }])
  await waitIndexed(page, before)
  await submitSearch(page, MARK)
  await expect.poll(() => searchResultIds(page)).toEqual([before])

  const [after = ''] = await seedSearchBlocks(page, [{ content: `${MARK} after` }])
  await waitIndexed(page, after)
  await page.getByRole('combobox', { name: 'Search blocks' }).press('Enter')

  await expect.poll(() => searchResultIds(page)).toEqual([before, after].toSorted())
})

test('clicking a result opens its page with the block in view and focused @search', async ({
  page,
}) => {
  await openSearchView(page)
  // Far past the tree's initial render window, so the row starts below the fold.
  const ids = await seedSearchBlocks(page, [
    ...Array.from({ length: 60 }, (_, i) => ({ content: `filler row ${i}` })),
    { content: `${MARK} far down` },
    ...Array.from({ length: 20 }, (_, i) => ({ content: `tail row ${i}` })),
  ])
  const target = ids[60] as string
  await waitIndexed(page, target)
  await submitSearch(page, MARK)
  await page.getByRole('option', { name: `${MARK} far down` }).click()

  await expect(page.locator('[aria-label="Page title"]')).toHaveText('Projects')
  const row = page.locator(`[data-testid="sortable-block"][data-block-id="${target}"]`)
  await expect(row).toBeInViewport()
  // Centred, not left on the fold, where rows rendering above it push it out of view.
  await expect
    .poll(() =>
      row.evaluate((el) => {
        const box = el.getBoundingClientRect()
        return Math.abs(box.top + box.height / 2 - innerHeight / 2) < innerHeight / 4
      }),
    )
    .toBe(true)
  await expect(row.locator('[data-testid="block-editor"] [contenteditable="true"]')).toBeFocused()
})

test('clicking a result shows its block on a page last left scrolled elsewhere @search', async ({
  page,
}) => {
  await openSearchView(page)
  const ids = await seedSearchBlocks(page, [
    ...Array.from({ length: 60 }, (_, i) => ({ content: `filler row ${i}` })),
    { content: `${MARK} far down` },
    ...Array.from({ length: 20 }, (_, i) => ({ content: `tail row ${i}` })),
  ])
  const target = ids[60] as string
  await waitIndexed(page, target)
  await openPage(page, 'Projects')
  const main = page.locator('#main-content')
  await expect.poll(() => main.evaluate((el) => el.scrollHeight)).toBeGreaterThan(2000)
  await main.evaluate((el) => el.scrollTo(0, 400))
  await navigateToView(page, 'Search')
  await submitSearch(page, MARK)
  await page.getByRole('option', { name: `${MARK} far down` }).click()

  await expect(page.locator('[aria-label="Page title"]')).toHaveText('Projects')
  const row = page.locator(`[data-testid="sortable-block"][data-block-id="${target}"]`)
  await expect(row).toBeInViewport()
  // Centred, not left on the fold, where rows rendering above it push it out of view.
  await expect
    .poll(() =>
      row.evaluate((el) => {
        const box = el.getBoundingClientRect()
        return Math.abs(box.top + box.height / 2 - innerHeight / 2) < innerHeight / 4
      }),
    )
    .toBe(true)
  await expect(row.locator('[data-testid="block-editor"] [contenteditable="true"]')).toBeFocused()
})

test('clicking a result that is the first block of a page last left scrolled down shows it @search', async ({
  page,
}) => {
  await openSearchView(page)
  await seedSearchBlocks(
    page,
    Array.from({ length: 80 }, (_, i) => ({ content: `filler row ${i}` })),
  )
  await openPage(page, 'Projects')
  const main = page.locator('#main-content')
  await expect.poll(() => main.evaluate((el) => el.scrollHeight)).toBeGreaterThan(2000)
  const target = await page.getByTestId('sortable-block').first().getAttribute('data-block-id')
  if (target === null) throw new Error('the page has no block')
  await ipc(page, 'edit_block', { blockId: target, toText: `${MARK} first` })
  await waitIndexed(page, target)
  await main.evaluate((el) => el.scrollTo(0, 1500))
  await navigateToView(page, 'Search')
  await submitSearch(page, MARK)
  await page.getByRole('option', { name: `${MARK} first` }).click()

  await expect(page.locator('[aria-label="Page title"]')).toHaveText('Projects')
  const row = page.locator(`[data-testid="sortable-block"][data-block-id="${target}"]`)
  await expect(row.locator('[data-testid="block-editor"] [contenteditable="true"]')).toBeFocused()
  // The page's old place could only come back once it is tall enough to hold it.
  await expect.poll(() => main.evaluate((el) => el.scrollHeight)).toBeGreaterThan(2000)
  await main.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  )
  await expect(row).toBeInViewport()

  // Left there, it opens there.
  await reopenPage(page, 'Projects')
  await expect.poll(() => main.evaluate((el) => el.scrollHeight)).toBeGreaterThan(2000)
  await expect(row).toBeInViewport()
})

test.describe('Command palette actions @search @settings', () => {
  async function runPaletteCommand(page: Page, name: string): Promise<void> {
    await page.getByTestId('header-search-button').click()
    await page.getByTestId('command-palette-input').fill(`>${name}`)
    await page.getByRole('option', { name }).click()
  }

  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('Toggle sidebar collapses the sidebar', async ({ page }) => {
    await runPaletteCommand(page, 'Toggle sidebar')
    await expect(page.getByRole('button', { name: 'Expand sidebar' })).toBeVisible()
  })

  test('Keyboard shortcuts opens the quick reference', async ({ page }) => {
    await runPaletteCommand(page, 'Keyboard shortcuts')
    await expect(activeSheet(page).getByRole('heading', { name: 'Quick reference' })).toBeVisible()
  })
})

// The field is empty, as `''` handed over leaves it: a caret must not be left waiting for the
// first letter.
test('words typed on arriving from Search across all pages stay in order @search', async ({
  page,
}) => {
  await waitForBoot(page)
  const [id] = await seedSearchBlocks(page, [{ content: 'garden gate' }])

  await page.keyboard.press('Control+k')
  await page.getByTestId('command-palette-input').fill('search across')
  await expect(page.getByRole('option', { name: 'Search across all pages…' })).toHaveAttribute(
    'aria-selected',
    'true',
  )
  await page.keyboard.press('Enter')

  const field = page.getByRole('combobox', { name: 'Search blocks' })
  await expect(field).toBeFocused()
  await page.keyboard.type('garden')

  await expect(field).toHaveValue('garden')
  await expect.poll(() => searchResultIds(page)).toEqual([id])
})
