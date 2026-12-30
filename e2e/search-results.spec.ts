// @real-backend
/**
 * E2E — search results: grouping + click-through + keyboard nav
 * and the alias-match card.
 *
 * The mock `search_blocks` handler returns raw seed blocks with NO
 * `snippet` / `match_offsets` fields, so `SearchResultBlockRow` falls back to
 * plain content there; the `<mark>` highlight is the `@real-only` test in the
 * backend's-index group below.
 */

import {
  blurEditors,
  expect,
  expectSearchListed,
  focusBlockById,
  ipc,
  navigateToView,
  openPage,
  openSearchView,
  replaceEditorText,
  seedSearchBlocks,
  submitSearch,
  test,
} from './helpers'

/** Run a query from the search view and wait for the result region. */
async function runSearch(page: import('@playwright/test').Page, query: string) {
  const input = page.getByPlaceholder('Search blocks...')
  await input.fill(query)
  await input.press('Enter')
  const region = page.getByTestId('search-result-region')
  await expect(region).toBeVisible()
  return region
}

test.describe('Search results — grouping + interaction @search', () => {
  test.beforeEach(async ({ page }) => {
    await openSearchView(page)
  })

  test('results group by page with per-group match counts', async ({ page }) => {
    // "Review" matches seed blocks across two pages:
    //   - PAGE_DAILY: "Review project milestones", "Review pull requests"
    //   - PAGE_MEETINGS: "Design review feedback"
    const region = await runSearch(page, 'Review')
    const groups = region.locator('[data-testid^="search-result-group-"]')
    await expect(groups).toHaveCount(2)
    // The result-count summary above the groups reflects the totals.
    await expect(region).toContainText(/3 matches in 2 pages/)
  })

  test('collapsing page groups leaves the result-count summary unchanged', async ({ page }) => {
    const region = await runSearch(page, 'Review')
    const summary = region.getByTestId('search-result-count-summary')
    const expanded = region.locator('button[aria-expanded="true"]')
    await expect(expanded).toHaveCount(2)
    await expanded.first().click()
    await expect(expanded).toHaveCount(1)
    await expect(summary).toHaveText('3 matches in 2 pages')
    await expanded.first().click()
    await expect(expanded).toHaveCount(0)
    await expect(summary).toHaveText('3 matches in 2 pages')
  })

  test('clicking a result row navigates to its page', async ({ page }) => {
    const region = await runSearch(page, 'Welcome')
    // "Welcome to Agaric!..." lives under "Getting Started".
    const firstRow = region.locator('[role="option"]').first()
    await expect(firstRow).toBeVisible()
    await firstRow.click()
    // Navigation lands on the result's OWNING page — "Welcome…" lives under
    // "Getting Started", so assert WHICH page we landed on, not just that a
    // title region is visible.
    await expect(
      page.locator('[aria-label="Page title"]', { hasText: 'Getting Started' }),
    ).toBeVisible()
  })

  test('a click on a result opens it while a filter is half typed', async ({ page }) => {
    const region = await runSearch(page, 'Welcome')
    await page.getByRole('combobox', { name: 'Search blocks' }).pressSequentially(' state:TO')
    await expect(page.getByTestId('autocomplete-popover')).toBeVisible()
    // The press takes the focus from the field, where the filter would be judged and its chip
    // would move the result away before the release.
    await region.getByRole('option').first().click()
    await expect(page.locator('[aria-label="Page title"]')).toHaveText('Getting Started')
  })

  test('keyboard ArrowDown roves the active option', async ({ page }) => {
    const region = await runSearch(page, 'Review')
    const listbox = region.locator('[role="listbox"]').first()
    await listbox.focus()
    await listbox.press('ArrowDown')
    // The roving model marks exactly one option aria-selected=true.
    await expect(region.locator('[role="option"][aria-selected="true"]')).toHaveCount(1)
  })

  test('keyboard Enter activates the focused option → navigates', async ({ page }) => {
    // "Welcome..." is a single result under the normal "Getting Started" page
    // (not the journal/daily page, which would open the journal view instead).
    const region = await runSearch(page, 'Welcome')
    const listbox = region.locator('[role="listbox"]').first()
    await listbox.focus()
    // focusedIndex defaults to 0 (the first flat row); Enter selects it and
    // navigates to that block's owning page.
    await listbox.press('Enter')
    // "Welcome…" (the first flat row) navigates to its owning "Getting Started"
    // page — assert the specific destination, not just any title region.
    await expect(
      page.locator('[aria-label="Page title"]', { hasText: 'Getting Started' }),
    ).toBeVisible()
  })

  test('ArrowDown goes from the field to the first result, and ArrowUp there comes back', async ({
    page,
  }) => {
    const region = await runSearch(page, 'Review')
    const field = page.getByRole('combobox', { name: 'Search blocks' })
    const active = region.locator('[role="listbox"]:focus')
    const first = await region.getByRole('option').first().getAttribute('id')

    // Among an IME's candidates the arrow is the IME's.
    await field.dispatchEvent('keydown', { key: 'ArrowDown', isComposing: true })
    await expect(field).toBeFocused()

    await field.press('ArrowDown')
    await expect(active).toHaveAttribute('aria-activedescendant', String(first))
    await page.keyboard.press('ArrowDown')
    await expect(active).not.toHaveAttribute('aria-activedescendant', String(first))
    await page.keyboard.press('ArrowUp')
    await expect(active).toHaveAttribute('aria-activedescendant', String(first))

    await page.keyboard.press('ArrowUp')
    await expect(field).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
    await expect(field).toHaveCount(0)
  })

  test('Ctrl+click opens a result, and a card’s page, in a tab behind the search', async ({
    page,
  }) => {
    const region = await runSearch(page, 'Welcome')
    const tabs = page.getByRole('tab')
    const before = await tabs.count()

    await region
      .getByRole('option')
      .first()
      .click({ modifiers: ['Control'] })
    await expect(tabs).toHaveCount(Math.max(before, 1) + 1)
    await region.getByRole('link', { name: 'Getting Started' }).click({ modifiers: ['Control'] })
    await expect(tabs).toHaveCount(Math.max(before, 1) + 2)

    await expect(page.getByRole('combobox', { name: 'Search blocks' })).toHaveValue('Welcome')
    await expect(region).toBeVisible()
  })

  test('a tag among the results stands under Tags and opens its page', async ({ page }) => {
    const region = await runSearch(page, 'personal')
    const card = region.locator('.search-result-group').filter({ hasText: 'Tags' })
    const row = card.getByRole('option')
    await expect(row).toHaveText(/^personal/)

    await row.click()

    await expect(page.locator('[aria-label="Page title"]')).toHaveText('personal')
  })

  // Load-More / pagination.
  //
  // The product paginates results via cursor + `PAGINATION_LIMIT` (50) and
  // renders a "Load more" button (`LoadMoreButton`) only while
  // `usePaginatedQuery.hasMore` is true (it derives directly from the IPC
  // `has_more` flag). On the web+mock harness the `search_blocks` handler
  // (`src/lib/tauri-mock/handlers.ts`) returns the ENTIRE folded match set in
  // one page with `next_cursor: null, has_more: false` — it ignores the
  // `cursor` / `limit` args entirely. The seed data also tops out at a
  // handful of blocks per query, far under the 50-row page size, so a second
  // page can never be produced here. The Load-More affordance is therefore
  // unreachable on this harness; we assert its ABSENCE on a query that *does*
  // return multiple rows (so the check isn't vacuous on an empty result set).
  // The append-on-load-more growth path is covered at the hook layer
  // (`usePaginatedQuery` tests).
  test('multi-result query renders rows but no Load-More control (mock returns a single page)', async ({
    page,
  }) => {
    // "Review" matches 3 seed blocks across 2 pages (see the grouping test
    // above) — a real, multi-row result set.
    const region = await runSearch(page, 'Review')
    // Sanity: rows actually rendered, so the absence assertion below is
    // meaningful rather than trivially true on a blank panel.
    await expect(region.locator('[role="option"]')).toHaveCount(3)
    // The mock answers in one page (`has_more: false`), so `LoadMoreButton`
    // returns null and no "Load more" button is mounted.
    await expect(page.getByRole('button', { name: 'Load more' })).toHaveCount(0)
  })
})

// The per-group `<ul role="listbox">` is simultaneously the scroll
// container and the virtualizer's size element. The old `height: totalSize`
// inline style could not make the element overflow ITSELF, so once totalSize
// exceeded the `max-h` cap, `scrollHeight` collapsed to the mounted
// window+overscan rows: the scrollbar thumb lied and far scroll offsets were
// unreachable. The fix reserves totalSize with an in-flow `::before` spacer
// (height fed by the `--vrl-total-size` custom property). jsdom has no
// scroll geometry, so this is the only layer that can verify it for real.
test.describe('Tall search group — scroll geometry via ::before spacer (#737) @search', () => {
  // MUST stay at or below one search page (`PAGINATION_LIMIT` = 50, what
  // `useSearchResults` sends as `search_blocks`' `limit`), because this spec
  // never clicks "Load more": it asserts that EVERY seeded row is reachable by
  // scrolling, which only holds while the whole fixture fits the first page.
  //
  // This used to be 60 and passed only against the old mock, whose
  // `search_blocks` ignored `limit` and returned its entire folded-substring
  // scan in one response. The backend never did that: `search_blocks_inner`
  // builds a `PageRequest` (`limit` 50 here), `search_fts` clamps it to
  // `MAX_SEARCH_RESULTS` and fetches `effective_limit + 1`
  // (`agaric-store/src/fts/search/cursor.rs:103-105`), so a 60-block fixture
  // answers with 50 rows + `has_more` and the last ten are a second page away.
  // #3927 taught the mock the same ceiling, and the 60-row fixture then
  // stalled at `data-index` 49. 40 keeps the group far taller than the `max-h`
  // cap (~34px/row vs a 400px viewport) with headroom under the page limit.
  const SEEDED = 40

  // `@mock-only`: `__addMockAgendaItems` writes the mock's store directly.
  const mockOnly = { tag: '@mock-only' }
  test(
    'scrollHeight equals totalSize and the last row is reachable',
    mockOnly,
    async ({ page }) => {
      await openSearchView(page)
      // Bulk-seed the content blocks under PAGE_PROJECTS — one group far
      // taller than the listbox's `max-h` viewport cap.
      await page.evaluate((n) => {
        ;(
          window as unknown as { __addMockAgendaItems: (c: number) => string[] }
        ).__addMockAgendaItems(n)
      }, SEEDED)
      const region = await runSearch(page, 'Agenda load item')
      const listbox = region.locator('[role="listbox"]').first()
      await expect(listbox).toBeVisible()
      await expect(listbox.locator('[role="option"]').first()).toBeVisible()

      // Virtualization sanity: only a window of the 60 rows is mounted.
      const mounted = await listbox.locator('[role="option"]').count()
      expect(mounted).toBeGreaterThan(0)
      expect(mounted).toBeLessThan(SEEDED)

      // The load-bearing geometry: the ::before spacer makes the scroll
      // container's scrollHeight track the virtualizer's totalSize even
      // though only the window is mounted. Poll — `measureElement` refines
      // row heights (and thus totalSize) shortly after first paint.
      await expect
        .poll(async () =>
          listbox.evaluate((el) => {
            const totalSize = Number.parseFloat(
              (el as HTMLElement).style.getPropertyValue('--vrl-total-size'),
            )
            return Math.abs(el.scrollHeight - totalSize)
          }),
        )
        .toBeLessThanOrEqual(2)
      const geo = await listbox.evaluate((el) => ({
        scrollHeight: el.scrollHeight,
        clientHeight: el.clientHeight,
      }))
      // The group genuinely overflows its max-h cap (the bug's trigger).
      expect(geo.scrollHeight).toBeGreaterThan(geo.clientHeight)

      // Far scroll: every offset must be reachable, mounting the final row.
      // Under the old collapsed-scrollHeight geometry this clamped well
      // short of the end and the last rows could never mount.
      await listbox.evaluate((el) => {
        el.scrollTop = el.scrollHeight
      })
      await expect
        .poll(async () =>
          listbox
            .locator('[role="option"]')
            .evaluateAll((els) =>
              Math.max(...els.map((el) => Number(el.getAttribute('data-index') ?? -1))),
            ),
        )
        .toBe(SEEDED - 1)
    },
  )
})

test.describe('Search alias-match card @search', () => {
  test.beforeEach(async ({ page }) => {
    await openSearchView(page)
  })

  test('typing a page alias surfaces the alias-match card', async ({ page }) => {
    // Seed alias: 'gs' → "Getting Started" (SPACE_PERSONAL). No block content
    // contains "gs", so FTS returns nothing and the alias card stands alone.
    const input = page.getByPlaceholder('Search blocks...')
    await input.fill('gs')
    await input.press('Enter')

    const card = page.getByTestId('alias-match')
    await expect(card).toBeVisible()
    await expect(card).toContainText('Getting Started')
    // The card carries the "via alias" label.
    await expect(page.getByTestId('alias-match-label')).toContainText(/via alias: gs/)
  })

  test('clicking the alias-match card navigates to the page', async ({ page }) => {
    // Use 'getting-started' (a seed alias for "Getting Started"). No seed block
    // content contains that string, so the FTS set is empty and the alias card
    // is NOT suppressed by a duplicate result row.
    const input = page.getByPlaceholder('Search blocks...')
    await input.fill('getting-started')
    await input.press('Enter')
    const card = page.getByTestId('alias-match')
    await expect(card).toBeVisible()
    await expect(card).toContainText('Getting Started')
    await card.getByRole('button').first().click()
    // The alias 'getting-started' resolves to the "Getting Started" page — assert
    // we landed there specifically.
    await expect(
      page.locator('[aria-label="Page title"]', { hasText: 'Getting Started' }),
    ).toBeVisible()
  })
})

/**
 * Search as the backend's FTS index answers it. The index is written in the background after a
 * block's commit, so each check submits again until the listed rows match.
 */
test.describe('Search on the backend’s index (#6926) @search', () => {
  test.beforeEach(async ({ page }) => {
    await openSearchView(page)
  })

  // `@real-only`: the mock returns neither a snippet nor match offsets, so its rows mark nothing.
  test('a result row marks the matched word (#828)', { tag: '@real-only' }, async ({ page }) => {
    const [id] = await seedSearchBlocks(page, [{ content: 'ink vermilion pod' }])
    await expectSearchListed(page, 'vermilion', [id as string])
    await expect(page.getByTestId(`search-result-row-${id}`).locator('mark')).toHaveText([
      'vermilion',
    ])
  })

  test('a two-character term is found alone and beside a longer word (#6752)', async ({ page }) => {
    const [term, both] = await seedSearchBlocks(page, [
      { content: 'ink qz pod' },
      { content: 'owl qz hen' },
      { content: 'owl fig hen' },
    ])
    await expectSearchListed(page, 'qz', [term as string, both as string])
    await expectSearchListed(page, 'owl qz', [both as string])
  })

  test('an edited block is found by its new word and not by its old one (#5366)', async ({
    page,
  }) => {
    const [kept, edited] = await seedSearchBlocks(page, [
      { content: 'kept quartzite' },
      { content: 'edited quartzite' },
    ])
    await expectSearchListed(page, 'quartzite', [kept as string, edited as string])

    await openPage(page, 'Projects')
    await focusBlockById(page, edited as string)
    await replaceEditorText(page, 'edited violetite')
    await blurEditors(page)
    await expect(
      page.locator(`[data-testid="block-static"][data-block-id="${edited}"]`),
    ).toHaveText('edited violetite')

    await navigateToView(page, 'Search')
    await expectSearchListed(page, 'violetite', [edited as string])
    await expectSearchListed(page, 'quartzite', [kept as string])
  })

  test('words found nowhere lead to the block in the Trash that holds them', async ({ page }) => {
    const [id] = await seedSearchBlocks(page, [{ content: 'ink heliotrope pod' }])
    await expectSearchListed(page, 'pod heliotrope', [id as string])
    await ipc(page, 'delete_block', { blockId: id })
    await expectSearchListed(page, 'pod heliotrope', [])

    await page.getByRole('button', { name: 'Look in the Trash' }).click()
    await expect(page.getByTestId('trash-filter-input')).toHaveValue('pod heliotrope')
    await expect(page.getByText('ink heliotrope pod')).toBeVisible()
  })

  test('the words are marked where a result opens, and find opens with them', async ({ page }) => {
    const [id] = await seedSearchBlocks(page, [{ content: 'ink sepia pod' }])
    await expectSearchListed(page, 'sepia pod', [id as string])
    await page.getByTestId(`search-result-row-${id}`).click()
    await expect(page.locator('[aria-label="Page title"]')).toHaveText('Projects')
    const marked = () =>
      page.evaluate(() =>
        [...(CSS.highlights.get('find-match') ?? [])].map((r) => (r as Range).toString()),
      )
    await expect.poll(marked).toEqual(['sepia pod'])
    await expect.poll(marked).toEqual([])

    await page.keyboard.press('ControlOrMeta+f')
    await expect(page.getByTestId('in-page-find-input')).toHaveValue('sepia pod')
    await expect(page.getByTestId('in-page-find-counter')).toHaveText('1 of 1')
  })

  // `@real-only`: the mock ranks by its own rule, not bm25.
  test(
    'results are ordered by bm25, not by how often the term occurs (#4671)',
    { tag: '@real-only' },
    async ({ page }) => {
      const [sparse, dense] = await seedSearchBlocks(page, [
        { content: 'zap of ink' },
        { content: 'zap fig zap owl zap bun zap kit zap hen jam pod ivy' },
      ])
      await expectSearchListed(page, 'zap', [dense as string, sparse as string], true)
    },
  )

  // `@real-only`: the mock answers every match in one page, so only the backend's cursor pages.
  const pagedMatches = [
    {
      name: 'Load more pages through every match and lists each block once (#5738)',
      content: (seq: string) => `pagedword seq-${seq}`,
    },
    {
      // Most blocks hold the word, so its weight is near zero and the ranks, set by the lengths,
      // sit closer together than a fixed tolerance can tell apart.
      name: 'Load more lists each block once for a word most blocks hold',
      content: (seq: string) => `pagedword seq-${seq}${' fill'.repeat(1200 - Number(seq))}`,
    },
  ]
  for (const { name, content } of pagedMatches) {
    test(name, { tag: '@real-only' }, async ({ page }) => {
      const seqs = Array.from({ length: 120 }, (_, i) => String(i + 1).padStart(3, '0'))
      await seedSearchBlocks(
        page,
        seqs.map((seq) => ({ content: content(seq) })),
      )
      const summary = page.getByTestId('search-result-count-summary')
      const loadMore = page.locator('.search-load-more').getByRole('button')
      await submitSearch(page, 'pagedword')
      await expect(summary).toHaveText('First 50 matches')
      await loadMore.click()
      await expect(summary).toHaveText('First 100 matches')
      await loadMore.click()
      await expect(loadMore).toHaveCount(0)

      // Every row of the virtualized list, read by scrolling it end to end.
      const listed = await page
        .getByTestId('search-result-region')
        .getByRole('listbox')
        .evaluate(async (list) => {
          const seen = new Map<number, string>()
          list.scrollTop = 0
          for (let step = 0; step < 500; step++) {
            await new Promise((resolve) =>
              requestAnimationFrame(() => requestAnimationFrame(resolve)),
            )
            for (const row of list.querySelectorAll('[data-index]')) {
              seen.set(Number(row.getAttribute('data-index')), row.textContent ?? '')
            }
            if (list.scrollTop + list.clientHeight >= list.scrollHeight - 1) break
            list.scrollTop += Math.max(1, list.clientHeight / 2)
          }
          return [...seen.entries()].toSorted(([a], [b]) => a - b).map(([, text]) => text)
        })
      expect(listed.map((text) => /seq-(\d{3})/.exec(text)?.[1] ?? text).toSorted()).toEqual(seqs)
    })
  }
})
