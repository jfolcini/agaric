/**
 * A zoom into a block is a navigation-history step: the header's Back
 * zooms out one level, Forward zooms back in, and the zoom stays with its tab,
 * through a tab switch and a closed tab reopened.
 */

import type { Page } from '@playwright/test'

import { expect, focusBlockById, openPage, openPageInNewTab, test, waitForBoot } from './helpers'

function blockRow(page: Page, blockId: string) {
  return page.locator(`[data-testid="sortable-block"][data-block-id="${blockId}"]`)
}

async function zoomInto(page: Page, blockId: string): Promise<void> {
  await page.keyboard.press('Escape')
  await blockRow(page, blockId).click({ button: 'right' })
  await page.getByRole('menu').getByRole('menuitem', { name: 'Zoom in' }).click()
}

function zoomTrail(page: Page) {
  return page.getByRole('navigation', { name: /zoom breadcrumbs/i })
}

async function expectZoomedInto(page: Page, blockId: string): Promise<void> {
  await expect(zoomTrail(page).locator('[aria-current="page"]')).toHaveAttribute(
    'data-zoom-crumb',
    blockId,
  )
}

test.describe('Zoom in the navigation history @editor @pages', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('Back zooms out one level, Forward zooms back in, and a reopened tab keeps its zoom', async ({
    page,
  }) => {
    const header = page.locator('header').first()
    const back = header.getByRole('button', { name: 'Back', exact: true })
    const forward = header.getByRole('button', { name: 'Forward', exact: true })
    const tabs = page.getByRole('tablist', { name: 'Editor tabs' }).getByRole('tab')

    await openPage(page, 'Getting Started')
    const ids = await page
      .locator('[data-testid="sortable-block"]')
      .evaluateAll((els) => els.map((el) => el.getAttribute('data-block-id') ?? ''))
    const [, parentId = '', childId = ''] = ids

    // The third block under the second, so the second has a child to zoom into.
    await focusBlockById(page, childId)
    await page.keyboard.press('Control+Shift+ArrowRight')
    await expect
      .poll(() => blockRow(page, childId).evaluate((el) => getComputedStyle(el).paddingLeft))
      .not.toBe('0px')

    await zoomInto(page, parentId)
    await expectZoomedInto(page, parentId)
    await zoomInto(page, childId)
    await expectZoomedInto(page, childId)

    await back.click()
    await expectZoomedInto(page, parentId)
    await back.click()
    await expect(zoomTrail(page)).toHaveCount(0)
    await expect(blockRow(page, ids[0] ?? '')).toBeVisible()
    await expect(page.locator('[aria-label="Page title"]')).toHaveText('Getting Started')

    await forward.click()
    await expectZoomedInto(page, parentId)

    // A second tab opens at the page root; the first keeps its zoom, also when
    // the second shows another page and switching back changes the page shown.
    await openPageInNewTab(page, 'Getting Started')
    await expect(tabs).toHaveCount(2)
    await expect(zoomTrail(page)).toHaveCount(0)
    await openPage(page, 'Quick Notes')
    await expect(page.locator('[aria-label="Page title"]')).toHaveText('Quick Notes')
    await tabs.nth(0).click()
    await expectZoomedInto(page, parentId)

    await page.keyboard.press('Control+w')
    await expect(tabs).toHaveCount(0)
    await expect(zoomTrail(page)).toHaveCount(0)
    await page.keyboard.press('Control+Shift+T')
    await expect(tabs).toHaveCount(2)
    await expectZoomedInto(page, parentId)
  })
})
