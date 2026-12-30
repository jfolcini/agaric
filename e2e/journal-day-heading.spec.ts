/**
 * The journal's titles (#7590): a day is its weekday over how far off it is and
 * its date, the week and the month are named by their range, and every title
 * stands at one height. Measured, because the row lives in the header outlet
 * and the Agenda's shares it with a filter bar.
 */

import type { Locator, Page } from '@playwright/test'

import { expect, expectViewLoaded, test, waitForBoot } from './helpers'

// A Wednesday.
const NOW = new Date('2026-11-25T10:00:00')

const title = (page: Page) => page.getByRole('heading', { level: 1 })
const dateLine = (page: Page) => page.locator('[data-slot="feature-page-header-subtitle"]')
const stepper = (page: Page) => page.getByRole('button', { name: /Open calendar picker$/ })

async function openMode(page: Page, tab: string): Promise<void> {
  await page.getByRole('tab', { name: tab }).click()
  await expect(page.getByRole('tab', { name: tab })).toHaveAttribute('aria-selected', 'true')
}

async function boxOf(locator: Locator) {
  const box = await locator.boundingBox()
  if (box === null) throw new Error(`not laid out: ${locator.toString()}`)
  return box
}

for (const [device, hasTouch] of [
  ['a desktop', false],
  ['a touch tablet', true],
] as const) {
  test.describe(`the journal’s title on ${device} @journal`, () => {
    test.use({ viewport: { width: 1100, height: 900 }, hasTouch })

    test.beforeEach(async ({ page }) => {
      await page.clock.install({ time: NOW })
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await waitForBoot(page)
    })

    test('the title keeps its height in every mode, and none says Journal', async ({ page }) => {
      await expectViewLoaded(page, 'Journal')
      const day = await boxOf(title(page))
      for (const [tab, text] of [
        ['Weekly view', 'November 23 – 29, 2026'],
        ['Monthly view', 'November 2026'],
        ['Agenda view', 'Agenda'],
      ] as const) {
        await openMode(page, tab)
        await expect(title(page)).toHaveText(text)
        const box = await boxOf(title(page))
        expect([box.y, box.height], tab).toEqual([day.y, day.height])
      }

      await openMode(page, 'Continuous stream view')
      await expect(title(page)).toHaveText('Stream')
      expect((await boxOf(title(page))).height).toBeLessThanOrEqual(1)
    })
  })
}

test.describe('the journal’s titles @journal', () => {
  test.use({ viewport: { width: 1440, height: 900 } })

  test.beforeEach(async ({ page }) => {
    await page.clock.install({ time: NOW })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await waitForBoot(page)
  })

  test('the day is its weekday, over how far off it is and its date', async ({ page }) => {
    const today = page.getByRole('button', { name: 'Go to today' })
    await expect(title(page)).toHaveText('Wednesday')
    await expect(title(page)).toHaveAccessibleName('Wednesday, November 25, 2026')
    await expect(title(page)).toHaveCSS('font-size', '30px')
    await expect(title(page)).toHaveCSS('line-height', '36px')
    await expect(dateLine(page)).toHaveText('Today · November 25, 2026')
    await expect(stepper(page)).toHaveText('Nov 25', { useInnerText: true })
    await expect(stepper(page)).toHaveAccessibleName('Wed, Nov 25, 2026 · Open calendar picker')
    await expect(today).toHaveAttribute('aria-current', 'date')

    const previous = page.getByRole('button', { name: 'Previous day' })
    const at = await boxOf(previous)
    await previous.click()
    await expect(title(page)).toHaveText('Tuesday')
    await expect(dateLine(page)).toHaveText('Yesterday · November 24, 2026')
    await expect(today).toBeVisible()
    await expect(today).not.toHaveAttribute('aria-current')
    // The buttons hold still under a pointer that steps on, a shorter date included.
    for (let i = 0; i < 16; i++) await previous.click()
    await expect(stepper(page)).toHaveText('Nov 8', { useInnerText: true })
    await expect(dateLine(page)).toHaveText('November 8, 2026')
    expect((await boxOf(previous)).x).toBe(at.x)
  })

  test('the title starts where the view under it does', async ({ page }) => {
    // The day's own, beside its tasks and over them, is in `journal-day-beside.spec.ts`.
    await openMode(page, 'Weekly view')
    expect((await boxOf(title(page))).x).toBe(
      (await boxOf(page.getByText('Mon, Nov 23, 2026', { exact: true }))).x,
    )
    await openMode(page, 'Monthly view')
    expect((await boxOf(title(page))).x).toBe((await boxOf(page.getByRole('grid'))).x)
  })

  test('no line runs under the title, and the Agenda keeps the one under its filters', async ({
    page,
  }) => {
    const row = page.getByTestId('view-header-outlet').locator('> :not([data-day-picture])')
    await expect(row).toHaveCSS('border-bottom-width', '0px')
    for (const tab of ['Weekly view', 'Monthly view']) {
      await openMode(page, tab)
      await expect(row).toHaveCSS('border-bottom-width', '0px')
    }
    await openMode(page, 'Agenda view')
    await expect(row).toHaveCSS('border-bottom-width', '1px')
  })

  test('in Week and Stream a rule left of its rows marks today', async ({ page }) => {
    for (const tab of ['Weekly view', 'Continuous stream view']) {
      await openMode(page, tab)
      const day = page.locator('#journal-2026-11-25')
      const rule = page.getByTestId('today-rule')
      await expect(rule).toHaveCount(1)
      await expect(day).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
      // In one look: the day still grows while its rows come in.
      const [ruleBox, dayBox] = await day.evaluate((el) => {
        const boxed = (e: Element | null) => e?.getBoundingClientRect().toJSON() as DOMRect
        return [boxed(el.querySelector('[data-testid="today-rule"]')), boxed(el)] as const
      })
      expect(ruleBox.width).toBe(2)
      expect([ruleBox.y, ruleBox.height], tab).toEqual([dayBox.y, dayBox.height])
      const grip = await boxOf(day.locator('.drag-handle').first())
      expect(ruleBox.x + ruleBox.width, `${tab}: clear of the grip`).toBeLessThanOrEqual(grip.x)
    }
  })
})
