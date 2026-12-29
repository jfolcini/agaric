/**
 * The calendar's month and year pickers and its swipe, through the journal's
 * date picker (the shared `Calendar`, `src/components/ui/calendar.tsx`): the
 * month name and the year open a month grid and a year list (the dot legend
 * hides meanwhile), a pick shows that month, and a day picked there opens
 * Daily on it. On a phone a horizontal
 * swipe over the days pages the month, and the day under the finger is not
 * picked (picking one would close the sheet).
 */

import { devices, type Locator, type Page } from '@playwright/test'

import { centerOf, expect, test, waitForBoot, withTouch } from './helpers'

const iPhone13 = devices['iPhone 13']

function iso(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** The grid's accessible name for the month `offset` months from now, e.g. "March 2026". */
function monthLabel(offset: number): string {
  const now = new Date()
  return new Date(now.getFullYear(), now.getMonth() + offset, 1).toLocaleDateString('en-US', {
    month: 'long',
    year: 'numeric',
  })
}

async function openDatePicker(page: Page): Promise<Locator> {
  await page.getByRole('button', { name: /Open calendar picker$/ }).click()
  const picker = page.getByRole('dialog', { name: 'Date picker' })
  await expect(picker).toBeVisible()
  // A sheet measured mid-slide is not where it rests.
  await picker.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)))
  return picker
}

/** A one-finger horizontal drag of `dx` px across the middle of `grid`. */
async function swipe(page: Page, grid: Locator, dx: number): Promise<void> {
  const { x, y } = await centerOf(grid, 'calendar grid')
  const from = x - dx / 2
  await withTouch(page, async (touch) => {
    await touch.start(from, y)
    for (let step = 1; step <= 5; step++) await touch.move(from + (dx * step) / 5, y)
    await touch.end()
  })
}

test('the month name and the year open their pickers, and a day picked after opens Daily on it @journal', async ({
  page,
}) => {
  await waitForBoot(page)
  const thisYear = new Date().getFullYear()
  const target = new Date(thisYear - 3, 2, 15)
  const picker = await openDatePicker(page)
  const monthButton = picker.getByRole('button', { name: / · Choose month$/ })
  const yearButton = picker.getByRole('button', { name: / · Choose year$/ })
  const middle = async (button: Locator) => (await centerOf(button, 'calendar button')).y
  expect(await middle(monthButton)).toBe(
    await middle(picker.getByRole('button', { name: 'Go to the Next Month' })),
  )
  // The dot legend describes the days, so it is hidden while a picker shows.
  const legend = picker.getByTestId('calendar-legend')
  await expect(legend).toBeVisible()

  await monthButton.click()
  await expect(legend).toBeHidden()
  await picker
    .getByRole('group', { name: 'Choose month' })
    .getByRole('button', { name: 'Mar' })
    .click()
  await expect(monthButton).toHaveText('March')
  await expect(legend).toBeVisible()

  await yearButton.click()
  await expect(legend).toBeHidden()
  const years = picker.getByRole('group', { name: 'Choose year' }).getByRole('button')
  await expect(years).toHaveCount(101)
  await expect(years.first()).toHaveText(String(thisYear - 50))
  await expect(years.last()).toHaveText(String(thisYear + 50))
  // The list opens scrolled to the displayed year.
  await expect(years.filter({ hasText: String(thisYear) })).toBeInViewport()
  await years.filter({ hasText: String(thisYear - 3) }).click()
  await expect(yearButton).toHaveText(String(thisYear - 3))
  await expect(monthButton).toHaveText('March')
  await expect(legend).toBeVisible()

  await picker
    .locator(`[role="gridcell"][data-day="${iso(target)}"]`)
    .getByRole('button')
    .click()
  await expect(picker).toBeHidden()
  await expect(page.getByRole('tab', { name: 'Daily view' })).toHaveAttribute(
    'aria-selected',
    'true',
  )
  await expect(page.getByTestId('date-display')).toHaveText(
    target.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
    { useInnerText: true },
  )
})

test.describe('the date picker on a phone @journal @mobile', () => {
  test.use({
    viewport: iPhone13.viewport,
    hasTouch: iPhone13.hasTouch,
    isMobile: iPhone13.isMobile,
    deviceScaleFactor: iPhone13.deviceScaleFactor,
    userAgent: iPhone13.userAgent,
  })

  test('a horizontal swipe over the days pages the month and picks no day', async ({ page }) => {
    await waitForBoot(page)
    const picker = await openDatePicker(page)
    const grid = picker.getByRole('grid')
    await expect(grid).toHaveAccessibleName(monthLabel(0))

    await swipe(page, grid, -120)
    await expect(grid).toHaveAccessibleName(monthLabel(1))
    await swipe(page, grid, 120)
    await swipe(page, grid, 120)
    await expect(grid).toHaveAccessibleName(monthLabel(-1))
    await expect(picker).toBeVisible()
  })
})
