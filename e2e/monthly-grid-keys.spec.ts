import { expect, test, waitForBoot } from './helpers'

/**
 * The Journal's Month grid from the keyboard (`MonthlyView`'s roving tab
 * stop): arrows step a day or a week, Home / End jump to the ends of the week
 * row, and Enter opens the focused day. The days used (10, 11, 17, 18) sit in
 * rows the current month fills on its own, whatever the week start.
 */

const now = new Date()

function iso(day: number): string {
  const m = String(now.getMonth() + 1).padStart(2, '0')
  return `${now.getFullYear()}-${m}-${String(day).padStart(2, '0')}`
}

test('Month grid: arrows, Home and End move between days and Enter opens the day @journal', async ({
  page,
}) => {
  await waitForBoot(page)
  await page.getByRole('tab', { name: 'Monthly view' }).click()

  const grid = page.getByRole('grid', { name: 'Monthly calendar' })
  const cellSelector = (day: number) => `[role="gridcell"][data-date="${iso(day)}"]`
  const cell = (day: number) => grid.locator(cellSelector(day))

  await cell(10).focus()
  await expect(cell(10)).toBeFocused()

  await page.keyboard.press('ArrowRight')
  await expect(cell(11)).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(cell(18)).toBeFocused()
  await page.keyboard.press('ArrowLeft')
  await expect(cell(17)).toBeFocused()
  await page.keyboard.press('ArrowUp')
  await expect(cell(10)).toBeFocused()

  const row = grid.getByRole('row').filter({ has: page.locator(cellSelector(10)) })
  await page.keyboard.press('Home')
  await expect(row.getByRole('gridcell').first()).toBeFocused()
  await page.keyboard.press('End')
  await expect(row.getByRole('gridcell').last()).toBeFocused()

  // From the 10th, down a week and right a day to the 18th, which Enter opens.
  await cell(10).focus()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowRight')
  await expect(cell(18)).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('tab', { name: 'Daily view' })).toHaveAttribute(
    'aria-selected',
    'true',
  )
  const day = new Date(now.getFullYear(), now.getMonth(), 18)
  await expect(page.getByTestId('date-display')).toHaveText(
    day.toLocaleDateString('en-US', {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    }),
  )
})
