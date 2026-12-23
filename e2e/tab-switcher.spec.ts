import type { Locator, Page } from '@playwright/test'

import { expect, openPage, test, waitForBoot } from './helpers'

/**
 * One caret left of the tab strip opens a switcher over every open tab, with
 * a filter input on top that narrows the list as you type. Tabs are
 * frontend state, so the mock-backed build can show any of it failing.
 */

function tabs(page: Page): Locator {
  return page.getByRole('tablist', { name: 'Editor tabs' }).getByRole('tab')
}

const caret = (page: Page) => page.getByRole('button', { name: 'Switch tab', exact: true })
const switcher = (page: Page) => page.getByRole('dialog', { name: 'Switch tab' })
const pageTitle = (page: Page) => page.locator('[aria-label="Page title"]')

async function openThreeTabs(page: Page) {
  await openPage(page, 'Getting Started')
  await page.keyboard.press('Control+t')
  await openPage(page, 'Quick Notes')
  await page.keyboard.press('Control+t')
  await openPage(page, 'Projects')
  await expect(tabs(page)).toHaveText(['Getting Started', 'Quick Notes', 'Projects'])
}

test.describe('tab switcher @pages', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('filters the open tabs as you type and Enter opens the match', async ({ page }) => {
    await openThreeTabs(page)
    await caret(page).click()

    const filter = switcher(page).getByRole('combobox')
    await expect(filter).toBeFocused()
    await expect(switcher(page).getByRole('option')).toHaveText([
      'Getting Started',
      'Quick Notes',
      'Active tabProjects',
    ])

    await page.keyboard.type('NOTES')
    await expect(switcher(page).getByRole('option')).toHaveText(['Quick Notes'])
    await page.screenshot({
      path: test.info().outputPath('tab-switcher-filtered.png'),
      animations: 'disabled',
    })

    await page.keyboard.press('Enter')
    await expect(switcher(page)).toHaveCount(0)
    await expect(pageTitle(page)).toHaveText('Quick Notes')
    await expect(tabs(page).nth(1)).toHaveAttribute('aria-selected', 'true')
  })

  test('a row closes its tab and Escape closes the switcher', async ({ page }) => {
    await openThreeTabs(page)
    await caret(page).click()

    await switcher(page)
      .getByRole('option', { name: 'Getting Started' })
      .locator('[data-tab-switcher-close]')
      .click()
    await expect(switcher(page).getByRole('option')).toHaveText([
      'Quick Notes',
      'Active tabProjects',
    ])
    await expect(tabs(page)).toHaveText(['Quick Notes', 'Projects'])

    await page.keyboard.press('Escape')
    await expect(switcher(page)).toHaveCount(0)
    await expect(pageTitle(page)).toHaveText('Projects')
  })
})

test.describe('a crowded tab strip @pages', () => {
  test.use({ viewport: { width: 1024, height: 768 } })

  test('scrolls to the tab a shortcut or the switcher activates, and the page stays put', async ({
    page,
  }) => {
    await waitForBoot(page)
    await openPage(page, 'Getting Started')
    await page
      .locator('[data-slot="sidebar"]')
      .getByRole('button', { name: 'Pages', exact: true })
      .click()
    const row = page.locator('.page-browser-item', { hasText: 'Quick Notes' })
    for (let opened = 2; opened <= 11; opened++) {
      await row.click({ button: 'middle' })
      await expect(tabs(page)).toHaveCount(opened)
    }
    await expect(tabs(page).last()).not.toBeInViewport()

    // Ctrl+9 is the last tab.
    await page.keyboard.press('Control+9')
    await expect(tabs(page).last()).toHaveAttribute('aria-selected', 'true')
    await expect(tabs(page).last()).toBeInViewport({ ratio: 0.9 })
    await expect(tabs(page).first()).not.toBeInViewport()

    await page.keyboard.press('Control+1')
    await expect(tabs(page).first()).toHaveAttribute('aria-selected', 'true')
    await expect(tabs(page).first()).toBeInViewport({ ratio: 0.9 })

    await caret(page).click()
    await switcher(page).getByRole('option').last().click()
    await expect(tabs(page).last()).toHaveAttribute('aria-selected', 'true')
    await expect(tabs(page).last()).toBeInViewport({ ratio: 0.9 })
    // Its list scrolls too.
    await expect(switcher(page)).toHaveCount(0)

    // Only the strip moved, and only along itself.
    const moved = await page.evaluate(() =>
      [document.scrollingElement, ...document.querySelectorAll('*')].flatMap((el) =>
        el instanceof Element && (el.scrollTop > 0 || el.scrollLeft > 0)
          ? [{ holdsTheTabs: el.querySelector('[role="tablist"]') !== null, top: el.scrollTop }]
          : [],
      ),
    )
    expect(moved).toEqual([{ holdsTheTabs: true, top: 0 }])
  })
})
