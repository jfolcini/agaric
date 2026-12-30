// @real-backend
/**
 * The group-by picker offers `GroupKey::Property` and
 * `GroupKey::DateBucket`.
 *
 * The backend labels a bucket by its value (`(none)` for the seed, which has
 * no `status` and no due dates). So the first test asserts that a grouped
 * result renders for a property key and that the date-bucket controls work;
 * real bucket labels are pinned by the engine tests (`agaric-store/src/query/tests.rs`)
 * and by the `@real-only` tests below.
 */
import type { Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  chooseSelectOption,
  expect,
  ipc,
  navigateToView,
  seedSearchBlocks,
  test,
  waitForBoot,
} from './helpers'

test.beforeEach(async ({ page }) => {
  await waitForBoot(page)
})

test('group by a property key and by a date bucket from the picker @search', async ({ page }) => {
  await navigateToView(page, 'Advanced query')
  const groupBy = page.getByRole('combobox', { name: 'Group by', exact: true })
  await groupBy.click()
  // Scoped to the picker: an open Select hides the page from assistive tech, but the results'
  // live region stays exposed, so results that land after the picker opens add their options.
  await expect(page.locator('[data-slot="select-content"]').getByRole('option')).toHaveText([
    'None',
    'Tag',
    'Page',
    'State',
    'Block type',
    'Priority',
    'Property',
    'Date',
  ])
  await page.getByRole('option', { name: 'Property', exact: true }).click()
  await chooseSelectOption(page, 'Property key to group by', 'status')

  const section = page.getByTestId('advanced-query-group-section')
  await expect(section.first()).toBeVisible()

  await groupBy.click()
  await page.getByRole('option', { name: 'Date', exact: true }).click()
  await expect(page.getByRole('combobox', { name: 'Date to group by' })).toHaveText('Due')
  const unit = page.getByRole('combobox', { name: 'Bucket size' })
  await expect(unit).toHaveText('Week')
  await unit.click()
  await page.getByRole('option', { name: 'Month', exact: true }).click()
  await expect(unit).toHaveText('Month')
})

/** Each group's header as `key | count | aggregate chip…`. */
function groupHeaders(page: Page): Promise<string[]> {
  return page.getByTestId('advanced-query-group-section').evaluateAll((sections) =>
    sections.map((section) => {
      const header = section.querySelector('header')
      const chips = header?.querySelectorAll('[data-testid="advanced-query-aggregate-chip"]')
      return [
        header?.querySelector('[data-testid="advanced-query-group-key"]')?.textContent ?? '',
        header?.children[1]?.textContent ?? '',
        ...[...(chips ?? [])].map((chip) => chip.textContent ?? ''),
      ].join(' | ')
    }),
  )
}

/** Type `term` as the full-text term once the index holds its `count` blocks. */
async function scopeTo(page: Page, term: string, count: number): Promise<void> {
  // The materializer writes the FTS rows after the seed; poll before the view caches an answer.
  await expect
    .poll(async () => {
      const res = await ipc<{ items: unknown[] }>(page, 'search_blocks', {
        query: term,
        cursor: null,
        limit: 50,
        filter: { scope: { kind: 'spaces', space_ids: [SEED_IDS.SPACE_PERSONAL] } },
      })
      return res.items.length
    })
    .toBe(count)
  await navigateToView(page, 'Advanced query')
  await page.getByRole('searchbox', { name: 'Full-text search' }).fill(term)
  await expect(page.getByTestId('advanced-query-total')).toHaveText(`${count} matching blocks`)
}

// `@real-only`: the mock computes no groups.
test(
  'groups by state with per-group counts and a Count summary, kept after leaving @search',
  { tag: '@real-only' },
  async ({ page }) => {
    await seedSearchBlocks(page, [
      { content: 'grpword one', todo: 'TODO' },
      { content: 'grpword two', todo: 'TODO' },
      { content: 'grpword six', todo: 'TODO' },
      { content: 'grpword ten', todo: 'DOING' },
      { content: 'grpword win', todo: 'DOING' },
      { content: 'grpword cup', todo: 'DONE' },
    ])
    await scopeTo(page, 'grpword', 6)
    await chooseSelectOption(page, 'Group by', 'State')
    // `gcount DESC, gkey ASC`; grouped mode's total counts the buckets.
    await expect
      .poll(() => groupHeaders(page))
      .toEqual(['TODO | 3 blocks', 'DOING | 2 blocks', 'DONE | 1 block'])
    await expect(page.getByTestId('advanced-query-total')).toHaveText('3 groups')

    await page.getByRole('button', { name: 'Add summary', exact: true }).click()
    const counted = [
      'TODO | 3 blocks | Count: 3',
      'DOING | 2 blocks | Count: 2',
      'DONE | 1 block | Count: 1',
    ]
    const global = page
      .getByTestId('advanced-query-aggregate-summary')
      .getByTestId('advanced-query-aggregate-chip')
    await expect.poll(() => groupHeaders(page)).toEqual(counted)
    await expect(global).toHaveText(['Count: 6'])

    await navigateToView(page, 'Journal')
    await navigateToView(page, 'Advanced query')
    await expect.poll(() => groupHeaders(page)).toEqual(counted)
    await expect(global).toHaveText(['Count: 6'])
    await expect(page.getByTestId('advanced-query-total')).toHaveText('3 groups')
  },
)

test(
  "a block holding two items of a list key sits in both items' groups (#6741) @search",
  { tag: '@real-only' },
  async ({ page }) => {
    await ipc(page, 'create_property_def', {
      spaceId: SEED_IDS.SPACE_PERSONAL,
      key: 'authors',
      valueType: 'text',
      options: null,
      multiple: true,
    })
    const ids = await seedSearchBlocks(page, [
      { content: 'lstword one' },
      { content: 'lstword two' },
      { content: 'lstword six' },
    ])
    const lists = [['Ann', 'Bob'], ['Ann', 'Ann'], ['Cy']]
    await Promise.all(
      ids.map((blockId, i) =>
        ipc(page, 'set_property', {
          blockId,
          key: 'authors',
          value: {
            value_text: null,
            value_num: null,
            value_date: null,
            value_ref: null,
            value_bool: null,
            value_list: lists[i],
          },
        }),
      ),
    )
    await scopeTo(page, 'lstword', 3)
    await chooseSelectOption(page, 'Group by', 'Property')
    await chooseSelectOption(page, 'Property key to group by', 'authors')
    // Block two's repeated Ann counts once.
    const groups = ['Ann | 2 blocks', 'Bob | 1 block', 'Cy | 1 block']
    await expect.poll(() => groupHeaders(page)).toEqual(groups)

    await navigateToView(page, 'Journal')
    await navigateToView(page, 'Advanced query')
    await expect.poll(() => groupHeaders(page)).toEqual(groups)
  },
)

test(
  'groups by page and then by state, the smallest first, kept after leaving (#7858) @search',
  { tag: '@real-only' },
  async ({ page }) => {
    const notes = SEED_IDS.PAGE_QUICK_NOTES
    const start = SEED_IDS.PAGE_GETTING_STARTED
    await seedSearchBlocks(page, [
      { content: 'nstword one', todo: 'TODO', parentId: notes },
      { content: 'nstword two', todo: 'DONE', parentId: notes },
      { content: 'nstword six', todo: 'DONE', parentId: notes },
      { content: 'nstword ten', todo: 'TODO', parentId: start },
      { content: 'nstword win', todo: 'TODO', parentId: start },
    ])
    await scopeTo(page, 'nstword', 5)
    await chooseSelectOption(page, 'Group by', 'Page')
    await chooseSelectOption(page, 'Then by', 'State')
    const bySize = [
      'Quick Notes | 3 blocks',
      'DONE | 2 blocks',
      'TODO | 1 block',
      'Getting Started | 2 blocks',
      'TODO | 2 blocks',
    ]
    await expect.poll(() => groupHeaders(page)).toEqual(bySize)

    await chooseSelectOption(page, 'Order of the groups', 'Ascending')
    const smallestFirst = [
      'Getting Started | 2 blocks',
      'TODO | 2 blocks',
      'Quick Notes | 3 blocks',
      'TODO | 1 block',
      'DONE | 2 blocks',
    ]
    await expect.poll(() => groupHeaders(page)).toEqual(smallestFirst)

    await navigateToView(page, 'Journal')
    await navigateToView(page, 'Advanced query')
    await expect.poll(() => groupHeaders(page)).toEqual(smallestFirst)
    await expect(page.getByText('grouped by Page › State · groups sorted by')).toBeVisible()
  },
)

test(
  'a group shows its first ten blocks and then all of them @search',
  { tag: '@real-only' },
  async ({ page }) => {
    await seedSearchBlocks(
      page,
      Array.from({ length: 12 }, (_, i) => ({
        content: `allword ${i}`,
        todo: 'TODO' as const,
        priority: i % 2 === 0 ? ('1' as const) : ('2' as const),
      })),
    )
    await seedSearchBlocks(page, [{ content: 'allword done', todo: 'DONE' }])
    await scopeTo(page, 'allword', 13)
    await page.getByRole('button', { name: 'Add sort', exact: true }).click()
    await chooseSelectOption(page, 'Sort field', 'Priority')
    await chooseSelectOption(page, 'Group by', 'State')
    const group = page.getByTestId('advanced-query-group-section')
    const rows = group.first().getByTestId('query-result-item')
    // Both by priority, the newest first in each: the ten are the first of the twelve.
    const sorted = [10, 8, 6, 4, 2, 0, 11, 9, 7, 5, 3, 1].map((n) => new RegExp(`^allword ${n}P`))
    await expect(rows).toHaveText(sorted.slice(0, 10))
    await group.first().getByRole('button', { name: 'Show all 12', exact: true }).press('Enter')
    await expect(rows).toHaveText(sorted)
    await expect(rows.nth(10)).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(rows.nth(11)).toBeFocused()
    await expect(group.getByRole('button', { name: /Show all|Load more/ })).toHaveCount(0)

    // A ticked task leaves the open group's rows as it leaves its count.
    await rows.last().getByRole('button', { name: /To do/ }).click()
    await expect(rows).toHaveCount(11)
  },
)

test(
  'groups the days around New Year as one week, by name @search',
  { tag: '@real-only' },
  async ({ page }) => {
    // Only the names are seen from today, and the browser writes them.
    await page.clock.setFixedTime(new Date('2026-12-29T12:00:00'))
    await seedSearchBlocks(page, [
      { content: 'wkword one', due: '2026-12-28' },
      { content: 'wkword two', due: '2026-12-31' },
      { content: 'wkword six', due: '2027-01-01' },
      { content: 'wkword ten', due: '2027-01-03' },
      { content: 'wkword win', due: '2027-01-04' },
    ])
    await scopeTo(page, 'wkword', 5)
    await chooseSelectOption(page, 'Group by', 'Date')
    await expect
      .poll(() => groupHeaders(page))
      .toEqual(['This week | 4 blocks', 'Next week | 1 block'])

    await chooseSelectOption(page, 'Bucket size', 'Month')
    await expect
      .poll(() => groupHeaders(page))
      .toEqual(['January 2027 | 3 blocks', 'December 2026 | 2 blocks'])
    await chooseSelectOption(page, 'Bucket size', 'Day')
    await expect
      .poll(() => groupHeaders(page))
      .toEqual(['Yesterday', 'Thursday', 'Friday', 'Sunday', 'Monday'].map((d) => `${d} | 1 block`))
  },
)

test(
  'groups by weeks from the Sunday, where weeks start on one @search',
  { tag: '@real-only' },
  async ({ page }) => {
    await page.evaluate(() => localStorage.setItem('week-start-preference', '0'))
    await page.clock.setFixedTime(new Date('2026-12-29T12:00:00'))
    await seedSearchBlocks(page, [
      { content: 'sunword one', due: '2026-12-27' },
      { content: 'sunword two', due: '2027-01-02' },
      { content: 'sunword six', due: '2027-01-03' },
    ])
    await scopeTo(page, 'sunword', 3)
    await chooseSelectOption(page, 'Group by', 'Date')
    await expect
      .poll(() => groupHeaders(page))
      .toEqual(['This week | 2 blocks', 'Next week | 1 block'])
  },
)
