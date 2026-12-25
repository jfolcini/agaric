import type { Locator, Page } from '@playwright/test'

import {
  expect,
  focusBlock,
  openPage,
  reopenPage,
  test,
  typeSlashCommand,
  waitForBoot,
  waitForStableBlockRows,
} from './helpers'

/**
 * `- milk` typed into a block makes it a bullet item, and an Enter typed right
 * after it continues the list, before the style write has come back as the
 * block's marker. Seed: "Getting Started" has 5 blocks.
 */

const SEED_ROWS = 5

const rows = (page: Page) => page.locator('[data-testid="sortable-block"]')
const marker = (row: Locator) => row.getByTestId('list-marker')

test('Enter typed right after "- milk" continues the bullet list @editor', async ({ page }) => {
  await waitForBoot(page)
  await openPage(page, 'Getting Started')
  await waitForStableBlockRows(page, SEED_ROWS)
  await focusBlock(page, SEED_ROWS - 1)
  await page.keyboard.press('Control+End')
  await page.keyboard.press('Enter')
  await waitForStableBlockRows(page, SEED_ROWS + 1)
  await expect(
    rows(page).nth(SEED_ROWS).getByRole('textbox', { name: 'Block editor' }),
  ).toBeFocused()

  await page.keyboard.type('- milk')
  await page.keyboard.press('Enter')
  await page.keyboard.type('eggs')
  await page.keyboard.press('Escape')
  await waitForStableBlockRows(page, SEED_ROWS + 2)

  await expect(rows(page).nth(SEED_ROWS + 1)).toContainText('eggs')
  await expect(marker(rows(page).nth(SEED_ROWS + 1))).toHaveText('•')

  await reopenPage(page, 'Getting Started')
  await waitForStableBlockRows(page, SEED_ROWS + 2)
  await expect(marker(rows(page).nth(SEED_ROWS))).toHaveText('•')
  await expect(marker(rows(page).nth(SEED_ROWS + 1))).toHaveText('•')
  await expect(rows(page).nth(SEED_ROWS + 1)).toContainText('eggs')
})

test('Enter typed right after a slash-command list style continues the list @editor', async ({
  page,
}) => {
  await waitForBoot(page)
  await openPage(page, 'Getting Started')
  await waitForStableBlockRows(page, SEED_ROWS)
  await focusBlock(page, SEED_ROWS - 1)
  await page.keyboard.press('Control+End')
  await page.keyboard.press('Enter')
  await waitForStableBlockRows(page, SEED_ROWS + 1)
  await expect(
    rows(page).nth(SEED_ROWS).getByRole('textbox', { name: 'Block editor' }),
  ).toBeFocused()

  await page.keyboard.type('milk')
  await typeSlashCommand(page, 'bullet')
  await page.keyboard.press('Enter')
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await page.keyboard.type('eggs')
  await page.keyboard.press('Escape')
  await waitForStableBlockRows(page, SEED_ROWS + 2)

  await reopenPage(page, 'Getting Started')
  await waitForStableBlockRows(page, SEED_ROWS + 2)
  await expect(marker(rows(page).nth(SEED_ROWS))).toHaveText('•')
  await expect(rows(page).nth(SEED_ROWS + 1)).toContainText('eggs')
  await expect(marker(rows(page).nth(SEED_ROWS + 1))).toHaveText('•')
})
