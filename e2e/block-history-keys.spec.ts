import type { Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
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
 * The block History sheet from the keyboard (`HistoryPanel`'s list handler):
 * ArrowDown / ArrowUp move the expanded row and Enter restores the expanded
 * row's text. The restore is a real `edit_block`, so it
 * survives a reopen. The mock refuses the expanded row's diff, which only
 * leaves the diff pane empty here.
 */

const GS_1 = SEED_IDS.BLOCK_GS_1

async function editBlock(page: Page, text: string) {
  await focusBlockById(page, GS_1)
  await replaceEditorText(page, text)
  await saveBlock(page, 'Escape')
  await expect(page.locator(`[data-block-id="${GS_1}"] [data-testid="block-static"]`)).toHaveText(
    text,
  )
}

test('block history: arrows move the expanded row and Enter restores it @editor @pages', async ({
  page,
}) => {
  await waitForBoot(page)
  await openPage(page, 'Getting Started')
  await editBlock(page, 'Alpha first edit')
  await editBlock(page, 'Alpha second edit')

  await focusBlockById(page, GS_1)
  await page.keyboard.press('Control+Shift+Y')
  const sheet = page.getByRole('dialog', { name: 'Block history' })
  const row = (i: number) => sheet.getByTestId(`block-history-row-${i}`)
  await expect(row(0)).toContainText('Alpha second edit')
  await expect(row(1)).toContainText('Alpha first edit')

  await row(0).focus()
  await page.keyboard.press('ArrowDown')
  await expect(row(0)).toHaveAttribute('aria-expanded', 'true')
  await expect(sheet.getByTestId('block-history-restore-0')).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(row(1)).toHaveAttribute('aria-expanded', 'true')
  await expect(row(0)).toHaveAttribute('aria-expanded', 'false')
  await page.keyboard.press('ArrowUp')
  await expect(row(0)).toHaveAttribute('aria-expanded', 'true')
  await expect(row(1)).toHaveAttribute('aria-expanded', 'false')
  await page.keyboard.press('ArrowDown')
  await expect(sheet.getByTestId('block-history-restore-1')).toBeFocused()

  await page.keyboard.press('Enter')
  await expect(page.getByText('Reverted successfully')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(sheet).toHaveCount(0)

  await reopenPage(page, 'Getting Started')
  await expect(page.locator(`[data-block-id="${GS_1}"] [data-testid="block-static"]`)).toHaveText(
    'Alpha first edit',
  )
})
