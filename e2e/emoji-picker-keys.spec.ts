import type { Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  activeDialog,
  expect,
  focusBlockById,
  openPage,
  reopenPage,
  replaceEditorText,
  saveBlock,
  test,
  waitForBoot,
} from './helpers'

/**
 * The browse-grid emoji picker from the keyboard (`EmojiPicker`'s grid
 * handler): ArrowDown drops from the search box into the grid, arrows move the
 * active emoji a cell or a row, Home / End jump to the ends of the row, and
 * Enter inserts the active one. The inserted emoji survives a reopen.
 */

// SEED_IDS.BLOCK_GS_1 (src/lib/tauri-mock/seed.ts).
const GS_1 = SEED_IDS.BLOCK_GS_1

/** The `data-cell` (`<row>-<col>`) of the focused emoji. */
function focusedCell(page: Page): Promise<string | null> {
  return page.evaluate(() => document.activeElement?.getAttribute('data-cell') ?? null)
}

async function expectFocusedCell(page: Page, cell: string): Promise<void> {
  await expect.poll(() => focusedCell(page)).toBe(cell)
}

test('emoji grid: arrows, Home and End move the active emoji and Enter inserts it @editor', async ({
  page,
}) => {
  await waitForBoot(page)
  await openPage(page, 'Getting Started')
  const editor = await focusBlockById(page, GS_1)
  await replaceEditorText(page, 'Mood ')
  await page.keyboard.type('/emoji', { delay: 30 })
  await page.getByRole('option', { name: /^EMOJI — Insert emoji from picker/ }).click()

  const picker = activeDialog(page)
  const search = picker.getByRole('searchbox', { name: 'Search emoji', exact: true })
  await search.fill('heart')
  const grid = picker.getByRole('grid')
  const firstCell = grid.getByRole('gridcell').first()
  await expect(firstCell).toBeVisible()
  const row = (await firstCell.getAttribute('data-cell'))?.split('-')[0]
  expect(row).toBeDefined()
  const next = String(Number(row) + 1)
  const rowLength = await grid.locator(`[data-cell^="${row}-"]`).count()
  expect(rowLength).toBeGreaterThan(2)

  await search.press('ArrowDown')
  await expectFocusedCell(page, `${row}-0`)
  await page.keyboard.press('ArrowRight')
  await expectFocusedCell(page, `${row}-1`)
  await page.keyboard.press('End')
  await expectFocusedCell(page, `${row}-${rowLength - 1}`)
  await page.keyboard.press('Home')
  await expectFocusedCell(page, `${row}-0`)
  await page.keyboard.press('ArrowDown')
  await expectFocusedCell(page, `${next}-0`)
  await page.keyboard.press('ArrowUp')
  await expectFocusedCell(page, `${row}-0`)
  await page.keyboard.press('ArrowRight')
  await expectFocusedCell(page, `${row}-1`)

  const picked = (await grid.locator(`[data-cell="${row}-1"]`).textContent()) ?? ''
  expect(picked).not.toBe('')
  await page.keyboard.press('Enter')
  await expect(picker).toHaveCount(0)
  await expect(editor).toHaveText(`Mood ${picked}`)

  await saveBlock(page, 'Escape')
  await reopenPage(page, 'Getting Started')
  await expect(page.locator(`[data-testid="block-static"][data-block-id="${GS_1}"]`)).toHaveText(
    `Mood ${picked}`,
  )
})
