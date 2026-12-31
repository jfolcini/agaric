import {
  answerHeld,
  expect,
  focusBlock,
  focusBlockById,
  holdAnswer,
  test,
  typeSlashCommand,
  waitForBoot,
} from './helpers'
import { backendTexts, openPageByTitle, seedPage } from './page-mode'

/**
 * A date page created from a block's `/date` picker reaches the open journal:
 * navigating to that day shows its page, not "Nothing written on". The journal's
 * mounted page map re-fetches only on an invalidation, a range change or a
 * remount, so without one the day stayed empty for as long as the journal
 * stayed on that month.
 *
 * In `e2e/` because the page-dates cache and the journal's page map are
 * frontend state the mock lane runs for real.
 */

// A Wednesday; the seed has a journal page for today only.
const NOW = new Date('2026-10-14T10:00:00')
const TARGET = '2026-10-16'

test('a date page created from the block date picker shows in Day mode @editor @pages @journal', async ({
  page,
}) => {
  await page.clock.setFixedTime(NOW)
  await waitForBoot(page)
  await page.getByRole('tab', { name: 'Daily view' }).click()

  await focusBlock(page)
  await typeSlashCommand(page, 'date')
  await page.keyboard.press('Enter')
  const popup = page.getByTestId('date-picker-popup')
  await expect(popup).toBeVisible()
  await holdAnswer(page, 'create_page_in_space')
  await popup.locator(`[role="gridcell"][data-day="${TARGET}"] button`).click()
  await expect(popup).toBeHidden()
  // Left before the page is made, the block still gets the link.
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('block-editor')).toHaveCount(0)
  await answerHeld(page)
  const link = page.getByTestId('block-static').getByTestId('block-link-chip')
  await expect(link.filter({ hasText: TARGET })).toBeVisible()

  await page.getByRole('button', { name: 'Next day' }).click()
  await page.getByRole('button', { name: 'Next day' }).click()
  const day = page.locator(`section[id="journal-${TARGET}"]`)
  await expect(day.getByTestId('block-tree')).toBeVisible()
  await expect(day.getByText('Nothing written on')).toHaveCount(0)
})

test('a date picked in a table’s cell stays in it when the table is left before its page is made @editor @pages', async ({
  page,
}) => {
  await page.clock.setFixedTime(NOW)
  await waitForBoot(page)
  const { pageId, ids } = await seedPage(page, 'Trips', [
    // As another program writes a table.
    [0, '|Trip|Day|\n| :---- | ----- |\n| Porto | on time |\n| Lyon | later |'],
  ])
  await openPageByTitle(page, 'Trips')
  await focusBlockById(page, ids[0] as string)
  await page.getByTestId('block-editor').getByText('Porto').click()
  await page.keyboard.press('End')
  await page.keyboard.type(' ')
  await typeSlashCommand(page, 'date')
  await page.keyboard.press('Enter')
  const popup = page.getByTestId('date-picker-popup')
  await expect(popup).toBeVisible()
  await holdAnswer(page, 'create_page_in_space')
  await popup.locator(`[role="gridcell"][data-day="${TARGET}"] button`).click()
  await expect(popup).toBeHidden()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('block-editor')).toHaveCount(0)
  await answerHeld(page)

  await expect(page.getByRole('cell').filter({ hasText: 'Porto' })).toHaveText(`Porto ${TARGET}`)
  const [text] = await backendTexts(page, pageId)
  expect(text).toMatch(
    /^\| Trip \| Day \|\n\| :--- \| --- \|\n\| Porto +\[\[\w{26}\]\] \| on time \|\n\| Lyon \| later \|$/,
  )
})
