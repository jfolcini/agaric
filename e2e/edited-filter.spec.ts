import type { Page } from '@playwright/test'

import { SEED_IDS, todayDate } from '../src/lib/tauri-mock/seed'
import type { Bridge } from './bridge'
import {
  chooseSelectOption,
  expect,
  expectSearchListed,
  focusBlock,
  focusBlockById,
  navigateToView,
  openPage,
  saveBlock,
  searchResultIds,
  seedSearchBlocks,
  settleBackend,
  submitSearch,
  test,
  waitForBoot,
} from './helpers'

/**
 * `edited:` finds the block whose last change falls in its window. The op log
 * dates every write of a test now, so the spec dates the two blocks it makes
 * ten days ago in the vault itself, then edits one of them in the app.
 */

const PROJECTS = 'Projects'

/** Two blocks holding `mark` on Projects, both ten days old, the first then edited; their ids. */
async function editOneOfTwo(
  page: Page,
  bridge: Bridge | null,
  mark: string,
): Promise<[string, string]> {
  if (bridge === null) throw new Error('this spec runs on the real backend')
  await waitForBoot(page)
  const [edited, untouched] = (await seedSearchBlocks(
    page,
    ['one', 'two'].map((n) => ({ content: `${mark} ${n}`, parentId: SEED_IDS.PAGE_PROJECTS })),
  )) as [string, string]
  await bridge.backdate(edited, 10)
  await bridge.backdate(untouched, 10)
  await openPage(page, PROJECTS)
  await focusBlockById(page, edited)
  await page.keyboard.press('End')
  await page.keyboard.type(' again')
  await saveBlock(page, 'Escape')
  await settleBackend(page)
  return [edited, untouched]
}

test.describe('The edited: filter @search @editor', () => {
  test('a date finds the block edited that day, in Search and in a query block', async ({
    page,
    bridge,
  }) => {
    const [edited, untouched] = await editOneOfTwo(page, bridge, 'numbat')
    const text = `path:Projects edited:${todayDate()} numbat`

    await navigateToView(page, 'Search')
    await expectSearchListed(page, 'path:Projects numbat', [edited, untouched])
    await expectSearchListed(page, text, [edited])
    await expectSearchListed(
      page,
      `path:Projects numbat (edited:<${todayDate()} OR edited:>${todayDate()})`,
      [untouched],
    )

    await openPage(page, 'Getting Started')
    await focusBlock(page)
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.type(`{{query ${text}}}`, { delay: 20 })
    await saveBlock(page)
    await expect(
      page.getByTestId('query-result').first().getByTestId('query-result-item'),
    ).toHaveText([/numbat one again/])
  })

  test('Add filter > Last edited adds the token, and removing its chip lifts it', async ({
    page,
    bridge,
  }) => {
    const [edited, untouched] = await editOneOfTwo(page, bridge, 'dunnart')
    await navigateToView(page, 'Search')
    await submitSearch(page, 'path:Projects dunnart')
    await expect.poll(() => searchResultIds(page)).toEqual([edited, untouched].toSorted())

    await page.getByTestId('add-filter-button').click()
    await page.getByTestId('filter-helper-menu').getByText('Last edited', { exact: true }).click()
    await chooseSelectOption(page, 'Date filter shape', 'Number of days')
    await page.getByRole('spinbutton', { name: 'Number of days' }).fill('3')
    await page.getByRole('button', { name: 'Add', exact: true }).click()

    const chips = page.getByTestId('filter-chip-bar')
    await expect(chips).toContainText('edited:3d')
    await expect.poll(() => searchResultIds(page)).toEqual([edited])

    await chips.getByRole('button', { name: /Remove filter edited:3d/ }).click()
    await expect.poll(() => searchResultIds(page)).toEqual([edited, untouched].toSorted())
  })
})
