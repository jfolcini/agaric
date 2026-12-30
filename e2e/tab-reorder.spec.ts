import type { Locator, Page } from '@playwright/test'

import {
  dndClickGuardLifted,
  expect,
  navigateToView,
  openPage,
  pageTitle,
  test,
  waitForBoot,
} from './helpers'

/**
 * The tab strip: a middle click on a tab or a click on its x closes it,
 * and a tab moves by drag or by Space, arrows, Space. The order is the tabs
 * store's, kept in `agaric:tabs` like the tabs themselves.
 */

function tabs(page: Page): Locator {
  return page.getByRole('tablist', { name: 'Editor tabs' }).getByRole('tab')
}

/** Getting Started in front, Quick Notes and Projects in background tabs behind it. */
async function openThreeTabs(page: Page): Promise<void> {
  await openPage(page, 'Getting Started')
  await navigateToView(page, 'Pages')
  for (const title of ['Quick Notes', 'Projects']) {
    await page.locator('.page-browser-item', { hasText: title }).click({ button: 'middle' })
  }
  await tabs(page).first().click()
  await expect(tabs(page)).toHaveText(['Getting Started', 'Quick Notes', 'Projects'])
  await expect(page.locator('[aria-label="Page title"]')).toHaveText('Getting Started')
}

/** A mouse drag along the strip, from the middle of `source` to the middle of `target`. */
async function dragAlongStrip(page: Page, source: Locator, target: Locator): Promise<void> {
  const from = await source.boundingBox()
  const to = await target.boundingBox()
  if (!from || !to) throw new Error('dragAlongStrip: a tab has no layout box')
  const [dragged, over] = [await source.textContent(), await target.textContent()]
  const y = from.y + from.height / 2
  await page.mouse.move(from.x + from.width / 2, y)
  await page.mouse.down()
  await page.mouse.move(to.x + to.width / 2, y, { steps: 20 })
  // Release once dnd-kit has settled on the target tab.
  await expect(
    page.getByRole('status').filter({ hasText: `${dragged} moved over ${over}.` }),
  ).toBeAttached()
  await page.mouse.up()
  await dndClickGuardLifted(page)
}

test.describe('Tab strip: middle click and reorder (#5691) @pages', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await openThreeTabs(page)
  })

  test('a middle click closes the tab and leaves the page on screen', async ({ page }) => {
    await tabs(page).nth(1).click({ button: 'middle' })

    await expect(tabs(page)).toHaveText(['Getting Started', 'Projects'])
    await expect(tabs(page).first()).toHaveAttribute('aria-selected', 'true')
    await expect(page.locator('[aria-label="Page title"]')).toHaveText('Getting Started')
  })

  // The x is an aria-hidden span inside the tab (a nested button is not
  // allowed); Ctrl+W and the middle click are its accessible routes.
  test('a click on a tab’s x closes it without switching to it', async ({ page }) => {
    await tabs(page).nth(1).locator('[data-tab-close]').click()

    await expect(tabs(page)).toHaveText(['Getting Started', 'Projects'])
    await expect(tabs(page).first()).toHaveAttribute('aria-selected', 'true')
    await expect(pageTitle(page)).toHaveText('Getting Started')
  })

  test('a second click in the same place closes the next tab', async ({ page }) => {
    const width = async (tab: Locator) => (await tab.boundingBox())?.width ?? 0
    const [wide, narrow] = [await width(tabs(page).nth(1)), await width(tabs(page).nth(2))]
    expect(narrow).toBeLessThan(wide)
    const x = await tabs(page).nth(1).locator('[data-tab-close]').boundingBox()
    if (!x) throw new Error('the x has no layout box')
    await page.mouse.click(x.x + x.width / 2, x.y + x.height / 2)
    await expect(tabs(page)).toHaveText(['Getting Started', 'Projects'])

    // Its own width again once the pointer has left the strip.
    await page.mouse.move(x.x, x.y + 300)
    await expect.poll(() => width(tabs(page).nth(1))).toBe(narrow)
    await page.keyboard.press('Control+Shift+T')
    await expect(tabs(page)).toHaveText(['Getting Started', 'Quick Notes', 'Projects'])

    await page.mouse.move(x.x + x.width / 2, x.y + x.height / 2)
    for (const _ of [1, 2]) {
      await page.mouse.down()
      await page.mouse.up()
    }
    await expect(page.getByRole('tablist', { name: 'Editor tabs' })).toHaveCount(0)
    await expect(pageTitle(page)).toHaveText('Getting Started')

    // The strip went from under the pointer, and the width with it.
    await page.keyboard.press('Control+Shift+T')
    await expect(tabs(page)).toHaveText(['Getting Started', 'Projects'])
    expect(await width(tabs(page).nth(1))).toBeLessThan((narrow + wide) / 2)
  })

  test('so it does in a strip scrolled to its end', async ({ page }) => {
    await page.setViewportSize({ width: 800, height: 700 })
    await navigateToView(page, 'Pages')
    const rows = page.locator('.page-browser-item')
    for (const title of ['Meetings', 'Quick Notes', 'Projects', 'Quick Notes']) {
      await rows.filter({ hasText: title }).first().click({ button: 'middle' })
    }
    await expect(tabs(page)).toHaveCount(7)
    await tabs(page).last().click()
    const scrolled = () =>
      page
        .locator('[data-slot="tab-bar"] [data-slot="scroll-area-viewport"]')
        .evaluate((el) => el.scrollLeft)
    expect(await scrolled()).toBeGreaterThan(0)

    const x = await tabs(page).nth(4).locator('[data-tab-close]').boundingBox()
    if (!x) throw new Error('the x has no layout box')
    for (const left of [6, 5]) {
      await page.mouse.click(x.x + x.width / 2, x.y + x.height / 2)
      await expect(tabs(page)).toHaveCount(left)
    }
    await expect(tabs(page).last()).toHaveAttribute('aria-selected', 'true')
  })

  test('a right click offers to close the other tabs, and each can be reopened in its place', async ({
    page,
  }) => {
    await tabs(page).nth(1).click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Close tabs to the right' }).click()
    await expect(tabs(page)).toHaveText(['Getting Started', 'Quick Notes'])
    await tabs(page).nth(1).click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Close other tabs' }).click()
    await expect(pageTitle(page)).toHaveText('Quick Notes')
    await expect(page.getByRole('menu')).toHaveCount(0)

    for (const _ of [1, 2]) await page.keyboard.press('Control+Shift+T')
    await expect(tabs(page)).toHaveText(['Getting Started', 'Quick Notes', 'Projects'])
  })

  test('a drag moves a tab, and the order holds across views and a reload', async ({ page }) => {
    await dragAlongStrip(page, tabs(page).nth(0), tabs(page).nth(2))

    await expect(tabs(page)).toHaveText(['Quick Notes', 'Projects', 'Getting Started'])
    // A drag is not a click: the active tab and its page stay.
    await expect(tabs(page).nth(2)).toHaveAttribute('aria-selected', 'true')
    await expect(page.locator('[aria-label="Page title"]')).toHaveText('Getting Started')

    await navigateToView(page, 'Journal')
    await expect(page.getByTestId('journal-header')).toBeVisible()
    await tabs(page).nth(0).click()
    await expect(page.locator('[aria-label="Page title"]')).toHaveText('Quick Notes')
    await expect(tabs(page)).toHaveText(['Quick Notes', 'Projects', 'Getting Started'])

    await page.reload()
    await expect(tabs(page)).toHaveText(['Quick Notes', 'Projects', 'Getting Started'])
  })

  test('Space, arrows, Space moves the focused tab and keeps it active', async ({ page }) => {
    const active = tabs(page).first()
    await active.focus()
    await expect(active).toBeFocused()

    // Each arrow moves from where the last one left the tab, once its move is announced.
    const announced = (text: string) => page.getByRole('status').filter({ hasText: text })
    await page.keyboard.press('Space')
    // dnd-kit's keyboard sensor starts listening on a timer the Space sets; an
    // arrow sent at machine speed beats it. A timer set after the Space runs after it.
    await page.evaluate(() => new Promise((resolve) => setTimeout(resolve)))
    await page.keyboard.press('ArrowRight')
    await expect(announced('Getting Started moved over Quick Notes.')).toBeAttached()
    await page.keyboard.press('ArrowRight')
    await expect(announced('Getting Started moved over Projects.')).toBeAttached()
    await page.keyboard.press('Space')
    await expect(announced('Getting Started dropped over Projects.')).toBeAttached()

    await expect(tabs(page)).toHaveText(['Quick Notes', 'Projects', 'Getting Started'])
    await expect(tabs(page).nth(2)).toHaveAttribute('aria-selected', 'true')
    await expect(tabs(page).nth(2)).toBeFocused()
    await expect(page.locator('[aria-label="Page title"]')).toHaveText('Getting Started')
  })
})
