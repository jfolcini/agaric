import { expect, switchToSpace, test, waitForBoot } from './helpers'

/**
 * A journal page created in Stream mode reaches the rest of the journal: Day
 * mode shows that day's block, and the date picker dots it. Before the fix
 * Stream kept the new page to itself, so Day mode showed "Nothing written on" the
 * day and the picker had no dot until the page-dates cache's TTL ran out,
 * which the pinned clock never reaches.
 *
 * In `e2e/` because the page-dates cache and the journal's page map are
 * frontend state the mock lane runs for real.
 */

// A Wednesday; the seed has a journal page for today only.
const NOW = new Date('2026-10-14T10:00:00')
const YESTERDAY = '2026-10-13'

test('a page created in Stream shows in Day mode and in the date picker @pages @journal', async ({
  page,
}) => {
  await page.clock.setFixedTime(NOW)
  await waitForBoot(page)

  await page.getByRole('tab', { name: 'Continuous stream view' }).click()
  const streamDay = page.locator(
    `[data-testid="journal-stream"] section[id="journal-${YESTERDAY}"]`,
  )
  await streamDay.getByRole('button', { name: 'Add block', exact: true }).click()
  const editor = streamDay.getByRole('textbox', { name: 'Block editor' })
  await expect(editor).toBeFocused()
  await editor.pressSequentially('lichen tally', { delay: 10 })
  await expect(editor).toHaveText('lichen tally')
  await page.keyboard.press('Escape')
  await expect(streamDay.locator('[data-testid="block-static"]')).toHaveText(['lichen tally'])

  await page.getByRole('tab', { name: 'Daily view' }).click()
  await page.getByRole('button', { name: 'Previous day' }).click()
  const day = page.locator(`section[id="journal-${YESTERDAY}"]`)
  await expect(day.locator('[data-testid="block-static"]')).toHaveText(['lichen tally'])
  await expect(day.getByText('Nothing written on')).toHaveCount(0)

  await page.getByRole('button', { name: /Open calendar picker$/ }).click()
  const picker = page.getByRole('dialog', { name: 'Date picker' })
  await expect(picker).toHaveAttribute('aria-busy', 'false')
  const dots = picker
    .locator(`[role="gridcell"][data-day="${YESTERDAY}"]`)
    .getByTestId('calendar-dots')
  // The content dot has no semantic hook; `bg-primary` is its `DOT_MODIFIERS` colour.
  await expect(dots.locator('span.bg-primary')).toHaveCount(1)
})

test('Stream drops the last space’s days when the next space’s fail to load, and reads those on Retry @journal @spaces', async ({
  page,
}) => {
  await page.clock.setFixedTime(NOW)
  await waitForBoot(page)
  // Each space keeps its own journal view: only with Stream in both does it stay mounted.
  for (const space of ['Work', 'Personal']) {
    await switchToSpace(page, space)
    await page.getByRole('tab', { name: 'Continuous stream view' }).click()
  }
  const today = page.locator('[data-testid="journal-stream"] section[id="journal-2026-10-14"]')
  const personal = await today
    .locator('[data-testid="sortable-block"]')
    .first()
    .getAttribute('data-block-id')

  await page.evaluate(() => {
    ;(
      window as unknown as { __injectMockError: (cmd: string, message: string) => void }
    ).__injectMockError('list_journal_pages_in_range', 'database is locked')
  })
  await switchToSpace(page, 'Work')

  // Whether anything was written on those days is not known, so none stands there as empty.
  const stream = page.getByTestId('journal-stream')
  const card = stream.getByRole('alert')
  await expect(card).toHaveText(/^Failed to load/)
  await expect(stream.locator('section[id^="journal-"]')).toHaveCount(0)

  await page.evaluate(() =>
    (window as unknown as { __clearMockErrors: () => void }).__clearMockErrors(),
  )
  await card.getByRole('button', { name: 'Retry', exact: true }).click()
  await expect(today.getByRole('button', { name: 'Add block', exact: true })).toBeVisible()
  await expect(card).toHaveCount(0)
  await expect(today.locator(`[data-block-id="${personal}"]`)).toHaveCount(0)
})
