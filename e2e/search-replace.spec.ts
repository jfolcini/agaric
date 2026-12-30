// @real-backend
/**
 * Replace across pages from the Search view. With the replace row
 * open, the results are the blocks a replace would change, each ticked. The
 * run is asked for first, writes every ticked block in one command and leaves
 * the rest (an unticked block, a link's label) as they were; the toast's Undo
 * puts a run back. Every check reads the backend, and the page after leaving
 * the Search view.
 */
import type { Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  activeAlertDialog,
  expect,
  ipc,
  navigateToView,
  openPage,
  openSearchView,
  settleBackend,
  submitSearch,
  test,
} from './helpers'

const SCOPE = { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL }

async function seedPage(page: Page, title: string, contents: string[]): Promise<string> {
  const pageId = await ipc<string>(page, 'create_page_in_space', {
    parentId: null,
    content: title,
    spaceId: SCOPE.space_id,
  })
  await ipc(page, 'create_blocks_batch', {
    specs: contents.map((content) => ({
      blockType: 'content',
      content: content.replace('$PAGE', pageId),
      parentId: pageId,
      position: null,
    })),
  })
  // A search is run once, so the blocks are indexed before it.
  await settleBackend(page)
  return pageId
}

/** The text of every block of the page, as the backend holds it. */
async function stored(page: Page, pageId: string): Promise<string[]> {
  const { blocks } = await ipc<{
    blocks: Array<{ parent_id: string; position: number; content: string | null }>
  }>(page, 'load_page_subtree', { rootBlockId: pageId, scope: SCOPE })
  return blocks
    .filter((b) => b.parent_id === pageId)
    .toSorted((a, b) => a.position - b.position)
    .map((b) => b.content ?? '')
}

/** Search `find` with the replace row open and `replacement` typed. */
async function previewReplace(page: Page, find: string, replacement: string) {
  await submitSearch(page, find)
  const toggle = page.getByRole('button', { name: 'Replace across pages' })
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click()
  await page.getByRole('textbox', { name: 'Replace with' }).fill(replacement)
}

async function confirmReplace(page: Page, label: string): Promise<void> {
  await page.getByRole('button', { name: label }).click()
  const dialog = activeAlertDialog(page)
  await expect(dialog).toContainText(`${label}?`)
  await dialog.getByRole('button', { name: 'Replace', exact: true }).click()
}

test.describe('Replace across pages from Search @search @pages @editor', () => {
  test('replaces the ticked blocks on two pages, and Undo puts a run back', async ({ page }) => {
    await openSearchView(page)
    const alpha = await seedPage(page, 'Replace Alpha', ['first needle', 'second needle'])
    const beta = await seedPage(page, 'Replace Beta', [
      'third **nee**dle',
      'see [[$PAGE|needle link]]',
    ])

    await previewReplace(page, 'needle', 'zorbex')
    const rows = page.getByRole('option')
    await expect(rows).toHaveCount(3)
    await expect(
      page.getByRole('button', { name: 'Replace in 3 blocks across 2 pages' }),
    ).toBeEnabled()
    await expect(page.getByTestId('search-replace-status')).toHaveText(
      '1 match is in a link, tag or block reference and will be left as it is',
    )
    // The preview shows the change, and nothing is written yet.
    await expect(rows.filter({ hasText: 'first' })).toContainText('first needlezorbex')
    expect(await stored(page, alpha)).toEqual(['first needle', 'second needle'])

    // A click unticks a row.
    await rows.filter({ hasText: 'second' }).click()
    await expect(rows.filter({ hasText: 'second' })).toHaveAttribute('aria-selected', 'false')

    await confirmReplace(page, 'Replace in 2 blocks across 2 pages')
    const toast = page.locator('[data-sonner-toast][data-front="true"]')
    await expect(toast).toContainText('Replaced in 2 blocks across 2 pages')
    await expect.poll(() => stored(page, alpha)).toEqual(['first zorbex', 'second needle'])
    expect(await stored(page, beta)).toEqual(['third **zorbex**', `see [[${beta}|needle link]]`])
    // The search ran again: the unticked block is the one still to replace.
    await expect(rows).toHaveCount(1)

    // The second run's message reads the same.
    await toast.getByRole('button', { name: 'Close toast' }).click()
    await expect(toast).toHaveCount(0)

    // The pages show the new text after leaving the Search view.
    await openPage(page, 'Replace Alpha')
    await expect(page.getByText('first zorbex', { exact: true })).toBeVisible()
    await expect(page.getByText('second needle', { exact: true })).toBeVisible()

    // A second run, taken back by its toast.
    await navigateToView(page, 'Search')
    expect(await stored(page, alpha)).toEqual(['first zorbex', 'second needle'])
    await previewReplace(page, 'zorbex', 'quivex')
    await expect(rows).toHaveCount(2)
    await confirmReplace(page, 'Replace in 2 blocks across 2 pages')
    await expect.poll(() => stored(page, alpha)).toEqual(['first quivex', 'second needle'])
    await expect(toast).toContainText('Replaced in 2 blocks across 2 pages')
    await expect(
      page.getByRole('heading', { name: 'Replaced in 2 blocks across 2 pages' }),
    ).toBeVisible()
    await toast.getByRole('button', { name: 'Undo' }).click()
    await expect.poll(() => stored(page, alpha)).toEqual(['first zorbex', 'second needle'])
    expect(await stored(page, beta)).toEqual(['third **zorbex**', `see [[${beta}|needle link]]`])
    await expect(rows).toHaveCount(2)

    await openPage(page, 'Replace Beta')
    await expect(page.getByText('third zorbex', { exact: true })).toBeVisible()
  })

  test('Ctrl+Z on a page opened after a run leaves the run alone', async ({ page }) => {
    await openSearchView(page)
    const alpha = await seedPage(page, 'Undo Alpha', ['one pinnacle', 'two pinnacle'])
    const beta = await seedPage(page, 'Undo Beta', ['three pinnacle'])
    await previewReplace(page, 'pinnacle', 'zorbex')
    await confirmReplace(page, 'Replace in 3 blocks across 2 pages')
    await expect.poll(() => stored(page, alpha)).toEqual(['one zorbex', 'two zorbex'])
    expect(await stored(page, beta)).toEqual(['three zorbex'])

    await openPage(page, 'Undo Alpha')
    await expect(page.getByText('one zorbex', { exact: true })).toBeVisible()
    await page.locator('body').press('Control+z')
    await expect(page.getByText('Nothing left to undo from this visit.')).toBeVisible()
    expect(await stored(page, alpha)).toEqual(['one zorbex', 'two zorbex'])
    expect(await stored(page, beta)).toEqual(['three zorbex'])
  })

  test('replaces a two-letter term, counted on every block before the run (#6752)', async ({
    page,
  }) => {
    await openSearchView(page)
    const gamma = await seedPage(page, 'Replace Gamma', ['Q7 plan', 'q7 and Q7', 'Q8 only'])

    await previewReplace(page, 'Q7', 'Q9')
    await expect(page.getByRole('option')).toHaveCount(2)
    await confirmReplace(page, 'Replace in 2 blocks across 1 page')
    const toast = page.locator('[data-sonner-toast][data-front="true"]')
    await expect(toast).toContainText('Replaced in 2 blocks across 1 page')
    await expect.poll(() => stored(page, gamma)).toEqual(['Q9 plan', 'Q9 and Q9', 'Q8 only'])

    await toast.getByRole('button', { name: 'Undo' }).click()
    await expect.poll(() => stored(page, gamma)).toEqual(['Q7 plan', 'q7 and Q7', 'Q8 only'])

    await openPage(page, 'Replace Gamma')
    await expect(page.getByText('q7 and Q7', { exact: true })).toBeVisible()
  })

  test('the keyboard reaches the preview: Ctrl+H, Space on a row, the page checkbox', async ({
    page,
  }) => {
    await openSearchView(page)
    const alpha = await seedPage(page, 'Replace Keys', ['first needle', 'second needle'])
    await submitSearch(page, 'needle')
    await expect(page.getByRole('option')).toHaveCount(2)

    await page.keyboard.press('Control+h')
    const run = page.getByTestId('search-replace-run')
    await expect(run).toHaveText('Replace in 2 blocks across 1 page')

    const listbox = page.getByTestId(`search-result-group-${alpha}`)
    await listbox.focus()
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Space')
    await expect(run).toHaveText('Replace in 1 block across 1 page')
    await expect(page.getByRole('option', { selected: true })).toHaveCount(1)

    const pageBox = page.getByRole('checkbox', { name: 'Replace in Replace Keys' })
    await pageBox.focus()
    await page.keyboard.press('Space')
    await expect(run).toHaveText('Replace in 2 blocks across 1 page')

    await page.keyboard.press('Control+h')
    await expect(page.getByTestId('search-replace-bar')).toHaveCount(0)
    await expect(page.getByRole('combobox', { name: 'Search blocks' })).toBeFocused()
    expect(await stored(page, alpha)).toEqual(['first needle', 'second needle'])
  })

  test('Ctrl+H puts the cursor in Replace with, once there is a text to replace', async ({
    page,
  }) => {
    const search = await openSearchView(page)
    await search.focus()
    await page.keyboard.press('Control+h')
    await expect(page.getByTestId('search-replace-bar')).toBeVisible()
    await page.keyboard.type('needle')
    await expect(search).toHaveValue('needle')
    // The row is open, so this goes to it.
    await page.keyboard.press('Control+h')
    await page.keyboard.type('zorbex')
    const replacement = page.getByRole('textbox', { name: 'Replace with' })
    await expect(replacement).toHaveValue('zorbex')
    await expect(search).toHaveValue('needle')

    // From the replacement it closes the row, and opens it again with the cursor in it.
    await page.keyboard.press('Control+h')
    await expect(page.getByTestId('search-replace-bar')).toHaveCount(0)
    await expect(search).toBeFocused()
    await page.keyboard.press('Control+h')
    await expect(replacement).toBeFocused()

    // A filter alone is no text to replace.
    await page.keyboard.press('Control+h')
    await search.fill('state:TODO')
    await page.keyboard.press('Control+h')
    await expect(page.getByTestId('search-replace-bar')).toBeVisible()
    await expect(search).toBeFocused()
  })

  // One list, one cursor: the Search results' list cursor.
  test('the cursor on a preview row is the list cursor, bar and ring', async ({ page }) => {
    await openSearchView(page)
    const alpha = await seedPage(page, 'Replace Cursor', ['first needle', 'second needle'])
    await previewReplace(page, 'needle', 'zorbex')
    const listbox = page.getByTestId(`search-result-group-${alpha}`)
    await expect(listbox.getByRole('option')).toHaveCount(2)
    await listbox.focus()
    await page.keyboard.press('ArrowDown')
    // `aria-selected` is a row's tick here; the cursor is the active descendant.
    const cursorId = await listbox.getAttribute('aria-activedescendant')
    const cursor = listbox.locator(`[id="${cursorId}"]`)
    await expect(cursor).toContainText('second')
    await expect
      .poll(() =>
        cursor.evaluate((el) => ({
          bar: getComputedStyle(el, '::before').width,
          ring: /0px 0px 0px 2px inset/.test(getComputedStyle(el).boxShadow),
        })),
      )
      .toEqual({ bar: '2px', ring: true })
  })
})
