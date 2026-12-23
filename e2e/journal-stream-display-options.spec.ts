import {
  expect,
  getInvokeCalls,
  installIpcRecorder,
  navigateToView,
  openSettingsTab,
  test,
  waitForBoot,
} from './helpers'

/**
 * Settings › General's two Stream switches: *Hide empty days in the stream* leaves only
 * today and the days that have a page, so the day after today is the last one
 * written; *day headers* opens each day with a title-sized date over a
 * separator.
 *
 * In `e2e/` because both are frontend preferences over the mock's journal
 * page map; the hidden stretch reaches back to the journal's start, which
 * only loads when the sentinel re-arms after each batch that adds no row, in
 * batches that double, so the walk asks nine times and not once a fortnight.
 */

// A Wednesday; the seed has a journal page for today only.
const NOW = new Date('2026-10-14T10:00:00')
const TODAY = '2026-10-14'
const WRITTEN = '2026-10-10'

test('Stream can hide empty days and set a header over a separator per day @journal @settings', async ({
  page,
}) => {
  await page.clock.setFixedTime(NOW)
  await waitForBoot(page)

  const stream = page.getByTestId('journal-stream')
  const days = stream.locator('section[id^="journal-"]')

  await page.getByRole('tab', { name: 'Continuous stream view' }).click()
  const written = stream.locator(`section[id="journal-${WRITTEN}"]`)
  await written.getByRole('button', { name: 'Add block', exact: true }).click()
  const editor = written.getByRole('textbox', { name: 'Block editor' })
  await expect(editor).toBeFocused()
  await editor.pressSequentially('spore print', { delay: 10 })
  await page.keyboard.press('Escape')
  await expect(written.locator('[data-testid="block-static"]')).toHaveText(['spore print'])
  await expect(stream.locator('section[id="journal-2026-10-12"]')).toBeVisible()
  await expect(page.getByTestId('day-header-separator')).toHaveCount(0)

  await navigateToView(page, 'Settings')
  await openSettingsTab(page, 'General')
  await page.getByRole('switch', { name: 'Hide empty days in the stream' }).click()
  await page.getByRole('switch', { name: 'Stream: day headers' }).click()

  await installIpcRecorder(page)
  await navigateToView(page, 'Journal')
  await page.getByRole('tab', { name: 'Continuous stream view' }).click()
  // Every older batch is empty, so the stream runs to the journal's start.
  await expect(page.getByTestId('stream-end')).toBeVisible()
  expect(await getInvokeCalls(page, 'list_journal_pages_in_range')).toHaveLength(9)
  await expect(days).toHaveCount(2)
  await expect(days.nth(0)).toHaveAttribute('id', `journal-${TODAY}`)
  await expect(days.nth(1)).toHaveAttribute('id', `journal-${WRITTEN}`)
  await expect(written.locator('[data-testid="block-static"]')).toHaveText(['spore print'])
  await expect(page.getByTestId('day-header-separator')).toHaveCount(2)
})
