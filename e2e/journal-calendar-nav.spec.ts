import type { Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import { expect, ipc, navigateToView, setMockLatency, test, waitForBoot } from './helpers'

/**
 * The journal's ways to another date: the date picker's standalone icon in
 * Stream and Agenda, its Previous Month chevron and week numbers, and a week
 * day's Due and references counts, which open that day on the panel they count.
 * All of it is journal-store navigation over rows the mock serves as the
 * backend does, so the mock lane shows it failing.
 */

// A Wednesday. The seed dates its tasks from today: "Ship v2.0 release" is due tomorrow.
const NOW = new Date('2026-10-14T10:00:00')

const picker = (page: Page) => page.getByRole('dialog', { name: 'Date picker' })
const pickerDay = (page: Page, iso: string) =>
  picker(page).locator(`[role="gridcell"][data-day="${iso}"]`).getByRole('button')
const dateDisplay = (page: Page) => page.getByTestId('date-display')

async function expectMode(page: Page, tab: string): Promise<void> {
  await expect(page.getByRole('tab', { name: tab })).toHaveAttribute('aria-selected', 'true')
}

async function pickDay(page: Page, iso: string): Promise<void> {
  await pickerDay(page, iso).click()
  await expect(picker(page)).toHaveCount(0)
}

test.describe('journal date navigation @journal', () => {
  test.beforeEach(async ({ page }) => {
    await page.clock.install({ time: NOW })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await waitForBoot(page)
  })

  test('Stream and Agenda open the date picker from their calendar icon, and a day picked there opens Daily on it', async ({
    page,
  }) => {
    for (const [tab, iso, shown] of [
      ['Continuous stream view', '2026-10-20', 'Oct 20'],
      ['Agenda view', '2026-10-06', 'Oct 6'],
    ] as const) {
      await page.getByRole('tab', { name: tab }).click()
      await expect(dateDisplay(page)).toHaveCount(0)
      await page.getByRole('button', { name: 'Open calendar picker', exact: true }).click()
      await expect(picker(page)).toBeVisible()
      await pickDay(page, iso)
      await expectMode(page, 'Daily view')
      await expect(dateDisplay(page)).toHaveText(shown, { useInnerText: true })
    }
  })

  test('the date picker opens on the day it is on, the arrow keys walk the days, and Enter opens one', async ({
    page,
  }) => {
    await page.getByRole('button', { name: /Open calendar picker$/ }).click()
    await expect(pickerDay(page, '2026-10-14')).toBeFocused()
    await page.keyboard.press('ArrowLeft')
    await expect(pickerDay(page, '2026-10-13')).toBeFocused()
    await page.keyboard.press('ArrowUp')
    await page.keyboard.press('ArrowUp')
    await expect(pickerDay(page, '2026-09-29')).toBeFocused()
    await expect(picker(page).getByRole('grid')).toHaveAccessibleName('September 2026')
    await page.keyboard.press('Enter')
    await expect(picker(page)).toHaveCount(0)
    await expect(dateDisplay(page)).toHaveText('Sep 29', { useInnerText: true })
  })

  test('the day already chosen opens too: today, from Stream', async ({ page }) => {
    await page.getByRole('tab', { name: 'Continuous stream view' }).click()
    await page.getByRole('button', { name: 'Open calendar picker', exact: true }).click()
    await pickDay(page, '2026-10-14')
    await expectMode(page, 'Daily view')
    await expect(dateDisplay(page)).toHaveText('Oct 14', { useInnerText: true })
  })

  test('Previous Month shows the month before, and its week number opens Weekly on that week', async ({
    page,
  }) => {
    await page.getByRole('button', { name: /Open calendar picker$/ }).click()
    const grid = picker(page).getByRole('grid')
    await expect(grid).toHaveAccessibleName('October 2026')
    await picker(page).getByRole('button', { name: 'Go to the Previous Month' }).click()
    await expect(grid).toHaveAccessibleName('September 2026')

    await grid
      .getByRole('row')
      .filter({ has: page.locator('[data-day="2026-09-16"]') })
      .getByRole('button', { name: /^Go to week \d+$/ })
      .click()
    await expect(picker(page)).toHaveCount(0)
    await expectMode(page, 'Weekly view')
    await expect(dateDisplay(page)).toHaveText('Sep 14–20', { useInnerText: true })
    await expect(page.locator('section[id="journal-2026-09-14"]')).toBeVisible()
  })

  test('a week day’s references count opens Daily on that day, scrolled down to its references', async ({
    page,
  }) => {
    await ipc(page, 'create_block', {
      blockType: 'content',
      content: `Retro notes from [[${SEED_IDS.PAGE_DAILY}]]`,
      parentId: SEED_IDS.PAGE_PROJECTS,
      index: null,
      scope: { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL },
    })
    await navigateToView(page, 'Pages')
    await navigateToView(page, 'Journal')
    await page.getByRole('tab', { name: 'Weekly view' }).click()
    // The day's tasks, above its references, are read after the jump.
    await setMockLatency(page, 200)
    await page
      .locator('section[id="journal-2026-10-14"]')
      .getByRole('button', { name: '1 reference, click to view' })
      .click()
    await expectMode(page, 'Daily view')
    await expect(dateDisplay(page)).toHaveText('Oct 14', { useInnerText: true })
    const references = page.locator('#journal-references-panel')
    await expect(references.getByText('Retro notes from')).toBeVisible()
    // Today's Daily view opens at its top, and the Due panel above the references fits there.
    const scroller = page.locator('[data-slot="main-content"] > [data-slot="scroll-area-viewport"]')
    await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBeGreaterThan(0)
    // Only the viewport scrolls: the box around it moved the whole view up (#7590).
    expect(await scroller.evaluate((el) => el.parentElement?.scrollTop)).toBe(0)
    await expect(references).toBeInViewport()
  })
})
