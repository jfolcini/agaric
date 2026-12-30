import { caretSettled, expect, focusBlock, test, waitForBoot } from './helpers'

/**
 * The journal left open on today is on the new today in the morning. Only
 * somebody who writes across midnight keeps the page until they pause.
 */

// Not UTC: the day is the reader's own.
test.use({ timezoneId: 'America/Los_Angeles', locale: 'en-US' })

test('left open overnight, the journal is on the new day and the first words land there @journal', async ({
  page,
}) => {
  await page.clock.install({ time: new Date('2026-12-31T18:00:00-08:00') })
  await waitForBoot(page)
  await focusBlock(page, 0)
  await page.keyboard.type('Answer Tom')
  await expect(page.getByTestId('date-display')).toHaveText('Dec 31', { useInnerText: true })

  await page.clock.fastForward('13:30:00')
  await expect(page.getByTestId('date-display')).toHaveText('Jan 1', { useInnerText: true })
  // The new day's own first block, not yesterday's still on its way out.
  const editor = page.locator('[data-testid="block-editor"] .ProseMirror')
  await expect(editor).toHaveText('')
  await expect(editor).toBeFocused()
  await caretSettled(page)
  await page.keyboard.type('Slept well')
  await expect(editor).toHaveText('Slept well')

  await page.getByRole('button', { name: 'Previous day' }).click()
  await expect(page.getByTestId('date-display')).toHaveText('Dec 31', { useInnerText: true })
  await expect(page.getByText('Answer Tom')).toBeVisible()
  await expect(page.getByText('Slept well')).toHaveCount(0)
})

test('somebody writing at midnight keeps the page until they pause @journal', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-31T23:59:30-08:00') })
  await waitForBoot(page)
  await focusBlock(page, 0)
  await page.keyboard.type('It is ')
  await page.clock.fastForward('00:40')
  await page.keyboard.type('nearly midnight')
  const editor = page.locator('[data-testid="block-editor"] .ProseMirror')
  await expect(editor).toHaveText('Morning standup notes go hereIt is nearly midnight')
  await expect(editor).toBeFocused()
  await expect(page.getByTestId('date-display')).toHaveText('Dec 31', { useInnerText: true })

  await page.clock.fastForward('01:05')
  await expect(page.getByTestId('date-display')).toHaveText('Jan 1', { useInnerText: true })
})
