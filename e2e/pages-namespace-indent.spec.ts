import { devices, type Locator, type Page } from '@playwright/test'

import { folderToggle, pageRow, selectPageByHold } from './domain'
import { createPageFromPagesView, expect, navigateToView, test, waitForBoot } from './helpers'

/**
 * Geometry guard for the rows of the `Pages` list.
 *
 * A folder that starts left or right of the top-level pages inverts the
 * hierarchy on screen: every page listed after it looks like one in it.
 * Reported against 0.10.0 on a vault where a top-level `Nico` page read as
 * `workstations/management/Nico`.
 *
 * jsdom has no layout engine, so this cannot live in a vitest file.
 */

const NAMESPACED_PAGE = 'work/project-a'

/** A seeded top-level page with no `/`, so it renders as a flat row. */
const FLAT_PAGE = 'Quick Notes'

async function openPagesView(page: Page): Promise<void> {
  await navigateToView(page, 'Pages')
  await expect(page.getByRole('grid')).toBeVisible()
}

/** Left edge of an element's border box, in viewport pixels. */
async function leftEdge(locator: Locator): Promise<number> {
  const box = await locator.boundingBox()
  if (box === null) throw new Error('element is not laid out')
  return box.x
}

test.describe('Pages view — namespace indentation @pages', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('a namespace root aligns with top-level pages and its children sit deeper', async ({
    page,
  }) => {
    await openPagesView(page)

    // Seed a namespace. The mock's seed pages are all flat, so without
    // this the tree half of the list never renders.
    await createPageFromPagesView(page, NAMESPACED_PAGE)
    // Creating a page navigates to its editor.
    await openPagesView(page)

    const flatRow = page.locator(`[data-page-item]:has-text("${FLAT_PAGE}")`)
    // Where a flat row's content begins: its button covers the row's padding too.
    const flatTitle = flatRow.locator('.page-browser-item-title')
    const namespaceRoot = folderToggle(page, 'work').locator('svg')
    const nestedTitle = pageRow(page, NAMESPACED_PAGE).locator('.page-browser-item-title')

    await expect(flatTitle).toBeVisible()
    await expect(namespaceRoot).toBeVisible()
    await expect(nestedTitle).toBeVisible()

    // A namespace root and a flat page are siblings at the top level, so
    // their content starts at the same x. Both sit at the row's padding;
    // the tolerance is for subpixel layout only.
    const rootLeft = await leftEdge(namespaceRoot)
    const flatTitleLeft = await leftEdge(flatTitle)
    expect(Math.abs(rootLeft - flatTitleLeft)).toBeLessThanOrEqual(1)

    // A page INSIDE the namespace is one level deeper than a top-level
    // page, and must read that way. This is the assertion the bug broke:
    // the nested title used to sit ~48px LEFT of the flat one.
    expect(await leftEdge(nestedTitle)).toBeGreaterThan(await leftEdge(flatTitle))
  })
})

const iPhone13 = devices['iPhone 13']

/** A step per folder (`rowInset`). */
const ONE_LEVEL_INSET_PX = 16

test.describe('Pages view — namespace indentation on a phone @pages @mobile', () => {
  test.use({
    viewport: iPhone13.viewport,
    hasTouch: iPhone13.hasTouch,
    isMobile: iPhone13.isMobile,
    deviceScaleFactor: iPhone13.deviceScaleFactor,
    userAgent: iPhone13.userAgent,
  })

  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  // The tree reserves no width for the flat row's controls: it once did, and
  // a namespaced page sat a third of the screen in from the pages around it.
  test('a namespaced page starts one level in from a top-level page', async ({ page }) => {
    await openPagesView(page)
    await createPageFromPagesView(page, NAMESPACED_PAGE)
    await openPagesView(page)

    const flatRow = page.locator(`[data-page-item]:has-text("${FLAT_PAGE}")`)
    const flatTitle = flatRow.locator('.page-browser-item-title')
    const namespaceRoot = folderToggle(page, 'work').locator('svg')
    const nestedTitle = pageRow(page, NAMESPACED_PAGE).locator('.page-browser-item-title')

    await expect(flatTitle).toBeVisible()
    await expect(namespaceRoot).toBeVisible()
    await expect(nestedTitle).toBeVisible()

    expect(
      Math.abs((await leftEdge(namespaceRoot)) - (await leftEdge(flatTitle))),
    ).toBeLessThanOrEqual(1)

    const nestedInset = (await leftEdge(nestedTitle)) - (await leftEdge(flatTitle))
    expect(nestedInset).toBe(ONE_LEVEL_INSET_PX)
  })

  // In selection mode the phone row shows its checkbox again, after the
  // title, so the title must not move.
  test('a namespace root stays aligned with top-level pages in selection mode', async ({
    page,
  }) => {
    await openPagesView(page)
    await createPageFromPagesView(page, NAMESPACED_PAGE)
    await openPagesView(page)

    const flatRow = page.locator(`[data-page-item]:has-text("${FLAT_PAGE}")`)
    const flatTitle = flatRow.locator('.page-browser-item-title')
    const namespaceRoot = folderToggle(page, 'work').locator('svg')
    await expect(flatTitle).toBeVisible()

    await selectPageByHold(page, FLAT_PAGE)
    await expect(flatRow.getByRole('checkbox')).toBeVisible()

    expect(
      Math.abs((await leftEdge(namespaceRoot)) - (await leftEdge(flatTitle))),
    ).toBeLessThanOrEqual(1)
  })
})
