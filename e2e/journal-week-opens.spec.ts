import type { Locator, Page } from '@playwright/test'

import { expect, navigateToView, test, waitForBoot } from './helpers'

/** Week as a list on Friday, Mar 13, 2026: today is below the first screen. */

const [MONDAY, FRIDAY] = ['2026-03-09', '2026-03-13']

const day = (page: Page, iso: string): Locator =>
  page.locator(`#journal-${iso}`).getByRole('heading', { level: 2 }).getByRole('button')

const openWeek = (page: Page): Promise<void> =>
  page.getByRole('tab', { name: 'Weekly view' }).click()

test.use({ viewport: { width: 1280, height: 400 } })
test.beforeEach(async ({ page }) => {
  await page.clock.install({ time: new Date('2026-03-13T12:00:00') })
  await waitForBoot(page)
})

test('Week opens on today, and is where it was left on the way back @journal', async ({ page }) => {
  await openWeek(page)
  await expect(day(page, FRIDAY)).toBeInViewport()

  await page.getByRole('tab', { name: 'Daily view' }).click()
  await page.getByRole('button', { name: 'Open calendar picker' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Go to week 11' }).click()
  await expect(day(page, FRIDAY)).toBeInViewport()

  await page.locator('#main-content').hover()
  // A wheel turned while the list still glides to Friday can stop short of the top; the next gets there.
  await expect(async () => {
    await page.mouse.wheel(0, -2000)
    expect(await page.locator('#main-content').evaluate((el) => el.scrollTop)).toBe(0)
  }).toPass()
  await expect(day(page, MONDAY)).toBeInViewport()
  await expect(day(page, FRIDAY)).not.toBeInViewport()
  await navigateToView(page, 'Pages')
  await page.locator('header').first().getByRole('button', { name: 'Back', exact: true }).click()
  await expect(day(page, MONDAY)).toBeInViewport()
  await expect(day(page, FRIDAY)).not.toBeInViewport()
})

test('Week in columns opens at its top, and Today goes back there @journal', async ({ page }) => {
  await page.setViewportSize({ width: 1680, height: 300 })
  await openWeek(page)
  await expect(page.locator('[data-week-columns]')).toBeVisible()
  const top = () => page.locator('#main-content').evaluate((el) => el.scrollTop)
  // Until the notes are in there is nothing to scroll.
  await expect
    .poll(() => page.locator('#main-content').evaluate((el) => el.scrollHeight - el.clientHeight))
    .toBeGreaterThan(100)
  await page.locator('[data-week-columns]').hover()
  await page.mouse.wheel(0, 400)
  await expect.poll(top).toBeGreaterThan(100)
  await page.getByRole('button', { name: 'Go to today' }).click()
  await expect.poll(top).toBe(0)

  await page.getByRole('tab', { name: 'Daily view' }).click()
  await openWeek(page)
  await expect(day(page, FRIDAY)).toBeInViewport()
  // A scroll to a day goes on for as long as what it asked for loads.
  await page.clock.runFor(4000)
  expect(await top()).toBe(0)
})
