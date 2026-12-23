/**
 * The tab bar and the recent pages strip
 * scroll sideways only when they overflow, so while they fit they keep no
 * empty native scrollbar under them, and Agenda's list keeps its own beside
 * the card, in the page's margin. The app turns the native bars back
 * on (index.css), so the browser's must stay visible here.
 */
import type { Locator } from '@playwright/test'

import { expect, navigateToView, openPageInNewTab, test, waitForBoot } from './helpers'

// Merged into the config's launch options, which carry a cloud session's Chromium path.
test.use({
  launchOptions: [
    async ({ launchOptions }, use) => {
      await use({ ...launchOptions, ignoreDefaultArgs: ['--hide-scrollbars'] })
    },
    { scope: 'worker' },
  ],
})

/** The scroll viewport around `content`: its horizontal scrollbar's box, and its overflow. */
function bars(content: Locator) {
  return content.evaluate((el) => {
    const viewport = el.closest<HTMLElement>('[data-slot="scroll-area-viewport"]')
    if (!viewport) throw new Error('no scroll viewport')
    return {
      barHeight: viewport.offsetHeight - viewport.clientHeight,
      overflowX: viewport.scrollWidth - viewport.clientWidth,
    }
  })
}

test('the tab bar and the recents strip keep no scrollbar while they fit @pages', async ({
  page,
}) => {
  await waitForBoot(page)
  // Two pages, so the recents strip holds the one not on screen.
  for (const title of ['Projects', 'Getting Started']) {
    await navigateToView(page, 'Pages')
    await page.getByText(title, { exact: true }).click()
    await expect(page.locator('[aria-label="Page title"]')).toHaveText(title)
  }
  // The strip is up while there is one tab, and gone once the tab bar shows.
  const recents = await bars(
    page.getByTestId('quick-access-bar').locator('[data-slot="scroll-area-viewport"]'),
  )
  await openPageInNewTab(page, 'Quick Notes')
  await expect(page.getByRole('tab')).toHaveCount(2)

  const tabs = await bars(page.getByRole('tablist'))

  const fits = { barHeight: 0, overflowX: 0 }
  expect({ tabs, recents }).toEqual({ tabs: fits, recents: fits })
})

test("Agenda's card ends where the View button does, its scrollbar past it @journal", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await waitForBoot(page)
  await navigateToView(page, 'Agenda')
  const right = (el: Element) => el.getBoundingClientRect().right
  const card = page.getByRole('list').filter({ has: page.getByTestId('agenda-results-item') })
  const view = page.getByRole('button', { name: 'View', exact: true })
  await expect(card).toBeVisible()
  expect(await card.evaluate(right)).toBe(await view.evaluate(right))

  // The scroller ends with the card, so a focused row draws its ring inside itself.
  await card.getByRole('button', { name: 'Move to today' }).focus()
  await page.keyboard.press('Tab')
  const row = card.getByTestId('agenda-results-item').first()
  await expect(row).toBeFocused()
  await expect(row).toHaveCSS('outline-offset', '-3px')
})
