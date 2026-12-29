// @real-backend
/**
 * E2E — search matches block text as the editor shows it: a
 * backslash escape is found by the character it shows, and a `((ULID))` block
 * ref by its target's first line. The mock strips each block at query time
 * (`stripForFts`) but returns no snippet, so a row here shows raw content; the
 * referrer's row text, and an edit to the target re-stripping its referrer in
 * the backend's index, are the `@real-only` test below.
 */

import { devices, type Locator } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  expect,
  expectSearchListed,
  ipc,
  navigateMobile,
  openSearchSheet,
  openSearchView,
  searchResultIds,
  seedSearchBlocks,
  submitSearch,
  test,
  waitForBoot,
} from './helpers'

/** The first mark of `row` is within the box the row cuts its text to. */
async function expectMarkInSight(row: Locator): Promise<void> {
  const mark = row.locator('mark').first()
  await expect(mark).toHaveText('zirconia')
  const inside = await mark.evaluate((el) => {
    let box: Element = el
    while (getComputedStyle(box).overflowX !== 'hidden') box = box.parentElement as Element
    const [m, b] = [el.getBoundingClientRect(), box.getBoundingClientRect()]
    return m.right <= b.right && m.bottom <= b.bottom + 1
  })
  expect(inside).toBe(true)
}

test.describe('Search matches block text as the editor shows it (#6277) @search', () => {
  test.beforeEach(async ({ page }) => {
    await openSearchView(page)
  })

  test('an escaped bracket is found by the bracket', async ({ page }) => {
    const [id] = await seedSearchBlocks(page, [{ content: 'arr\\[0\\] is the first' }])
    await submitSearch(page, 'arr[0]')
    await expect.poll(() => searchResultIds(page)).toEqual([id])
  })

  test('escaped underscores are found by the underscores', async ({ page }) => {
    const [id] = await seedSearchBlocks(page, [{ content: '\\_\\_init\\_\\_ runs' }])
    await submitSearch(page, '__init__')
    await expect.poll(() => searchResultIds(page)).toEqual([id])
  })

  test("a block ref is found by its target's first line", async ({ page }) => {
    const [targetId] = await seedSearchBlocks(page, [{ content: 'Quarterly plan\nsecond line' }])
    const [refId] = await seedSearchBlocks(page, [{ content: `see ((${targetId}))` }])
    await submitSearch(page, 'Quarterly plan')
    await expect
      .poll(() => searchResultIds(page))
      .toEqual(expect.arrayContaining([refId, targetId]))
    expect(await searchResultIds(page)).toHaveLength(2)
  })

  // `@real-only`: the mock strips at query time, so only the backend's index can keep the
  // referrer's row under the target's old first line.
  test(
    "a block ref is found by its target's new first line, and not by its old one",
    { tag: '@real-only' },
    async ({ page }) => {
      const [kept, target] = await seedSearchBlocks(page, [
        { content: 'kept amberine' },
        { content: 'target amberine' },
      ])
      const [ref] = await seedSearchBlocks(page, [{ content: `referrer see ((${target}))` }])
      await expectSearchListed(page, 'amberine', [kept as string, target as string, ref as string])

      await ipc(page, 'edit_block', { blockId: target, toText: 'target cobaltine' })
      await expectSearchListed(page, 'cobaltine', [target as string, ref as string])
      // The row shows the indexed text: the target's line, not the ref.
      const row = page.getByTestId(`search-result-row-${ref}`)
      await expect(row).toContainText('cobaltine')
      await expect(row).not.toHaveText(/\(\(|[0-9A-Z]{26}/)
      await expectSearchListed(page, 'amberine', [kept as string])
    },
  )

  // `@real-only`, as every test of a row's text here: the mock returns no snippet.
  test(
    'a short word, and each search mode, shows names in place of ids',
    { tag: '@real-only' },
    async ({ page }) => {
      const [id] = await seedSearchBlocks(page, [
        {
          content: `🚀 **Qz** plan on [[${SEED_IDS.PAGE_QUICK_NOTES}]] with #[${SEED_IDS.TAG_WORK}]`,
        },
      ])
      const row = page.getByTestId(`search-result-row-${id}`)
      const text = '🚀 Qz plan on Quick Notes with work'
      await expectSearchListed(page, 'Qz', [id as string])
      await expect(row).toHaveText(text)
      await expect(row.locator('mark')).toHaveText(['Qz'])

      for (const mode of ['case-sensitive', 'whole-word', 'regex']) {
        const toggle = page.getByTestId(`search-toggle-${mode}`)
        await toggle.click()
        await expect(toggle).toHaveAttribute('aria-pressed', 'true')
        await expect(row).toHaveText(text)
        await expect(row.locator('mark')).toHaveText(['Qz'])
        await toggle.click()
      }
    },
  )

  const SENTENCE =
    'We agreed to paint the hall before the guests arrive on Friday, with the two tins of white left over from upstairs, and the zirconia lamp'

  test('a sentence reads whole in its row', { tag: '@real-only' }, async ({ page }) => {
    const [id] = await seedSearchBlocks(page, [{ content: SENTENCE }])
    await expectSearchListed(page, 'zirconia', [id as string])
    await expect(page.getByTestId(`search-result-row-${id}`)).toHaveText(SENTENCE, {
      useInnerText: true,
    })
  })

  test(
    'the found word is in sight at every width, beside a date too',
    { tag: '@real-only' },
    async ({ page }) => {
      const long = `${'We agreed to paint the hall before the guests arrive. '.repeat(3)}Mind the zirconia`
      const ids = await seedSearchBlocks(page, [
        { content: long },
        { content: long, priority: '1', due: 1, scheduled: 0 },
      ])
      await expectSearchListed(page, 'zirconia', ids)
      for (const width of [780, 1000, 1200]) {
        await page.setViewportSize({ width, height: 700 })
        for (const id of ids) await expectMarkInSight(page.getByTestId(`search-result-row-${id}`))
      }
    },
  )

  test(
    'the palette, whose rows are one line, shows the found word of a long sentence',
    { tag: '@real-only' },
    async ({ page }) => {
      const [id] = await seedSearchBlocks(page, [{ content: SENTENCE }])
      await expectSearchListed(page, 'zirconia', [id as string])
      await page.keyboard.press('Control+k')
      await page.getByTestId('command-palette-input').fill('zirconia')
      await expectMarkInSight(page.getByTestId(`palette-block-${id}`))
    },
  )

  test("a block ref is no longer found by a purged target's first line (#6843)", async ({
    page,
  }) => {
    const [kept, target] = await seedSearchBlocks(page, [
      { content: 'kept garnetine' },
      { content: 'target garnetine' },
    ])
    const [ref] = await seedSearchBlocks(page, [{ content: `referrer see ((${target}))` }])
    await expectSearchListed(page, 'garnetine', [kept as string, target as string, ref as string])

    await ipc(page, 'delete_block', { blockId: target })
    await ipc(page, 'purge_block', { blockId: target })
    await expectSearchListed(page, 'garnetine', [kept as string])
  })
})

const pixel7 = devices['Pixel 7']

test.describe('Search rows on a phone @search @mobile', () => {
  test.use({
    viewport: pixel7.viewport,
    hasTouch: pixel7.hasTouch,
    isMobile: pixel7.isMobile,
    deviceScaleFactor: pixel7.deviceScaleFactor,
    userAgent: pixel7.userAgent,
  })

  test(
    'the found word of a long sentence is in sight, in the view and in the sheet',
    { tag: '@real-only' },
    async ({ page }) => {
      const sentence = `${'We agreed to paint the hall before the guests arrive. '.repeat(3)}The zirconia lamp`
      await waitForBoot(page)
      await navigateMobile(page, 'Search')
      const [id] = await seedSearchBlocks(page, [{ content: sentence }])
      await expectSearchListed(page, 'zirconia', [id as string])
      await expectMarkInSight(page.getByTestId(`search-result-row-${id}`))

      await navigateMobile(page, 'Pages')
      await openSearchSheet(page)
      await page.getByTestId('command-palette-input').fill('zirconia')
      await expectMarkInSight(page.getByTestId(`palette-block-${id}`))
    },
  )
})
