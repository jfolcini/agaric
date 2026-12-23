import { devices, type Locator, type Page } from '@playwright/test'

import { pageRow, pickInPageMenu, selectPageByHold } from './domain'
import {
  activeAlertDialog,
  createPageFromPagesView,
  expect,
  navigateToView,
  switchToSpace,
  test,
  waitForBoot,
} from './helpers'

/**
 * Pages list controls the batch and filter specs leave out: the empty space's
 * Create your first page, the arrow of a page with pages under it, and on a
 * phone the hold that selects and the ⋮ menu's Tags
 * row. Each is one view's state over IPC calls the mock models.
 */

const iPhone13 = devices['iPhone 13']

const grid = (page: Page): Locator => page.getByRole('grid')

const selectionToolbar = (page: Page, count: number): Locator =>
  page.getByRole('toolbar', { name: `${count} selected`, exact: true })

async function openPagesView(page: Page): Promise<void> {
  await navigateToView(page, 'Pages')
  await expect(grid(page)).toBeVisible()
}

test.describe('Pages list controls @pages', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('Create your first page in an empty space creates a page the list then shows', async ({
    page,
  }) => {
    await switchToSpace(page, 'Work')
    await navigateToView(page, 'Pages')
    await page.getByRole('button', { name: 'Create your first page', exact: true }).click()
    const input = page
      .getByTestId('new-page-dialog')
      .getByRole('textbox', { name: 'New page title' })
    await expect(input).toBeFocused()
    await input.fill('First work page')
    await input.press('Enter')
    await expect(page.locator('[aria-label="Page title"]')).toHaveText('First work page')

    await navigateToView(page, 'Journal')
    await openPagesView(page)
    await expect(grid(page).locator('[data-page-item] .page-browser-item-title')).toHaveText([
      'First work page',
    ])
  })

  test('a page with pages under it folds them, and Delete on one of them trashes that page', async ({
    page,
  }) => {
    await openPagesView(page)
    await createPageFromPagesView(page, 'Area/One')
    await openPagesView(page)
    await createPageFromPagesView(page, 'Area')
    await openPagesView(page)

    const child = pageRow(page, 'Area/One')
    const toggle = pageRow(page, 'Area').getByRole('button', { name: 'Pages in Area', exact: true })
    await expect(child).toBeVisible()
    await toggle.click()
    await expect(child).toHaveCount(0)
    await toggle.click()
    await expect(child).toBeVisible()

    await pickInPageMenu(page, 'Area/One', 'Delete')
    const confirm = activeAlertDialog(page)
    await confirm.getByRole('button', { name: 'Move to Trash', exact: true }).click()
    await expect(confirm).toHaveCount(0)
    await expect(child).toHaveCount(0)

    await navigateToView(page, 'Trash')
    await expect(page.getByTestId('trash-item').filter({ hasText: 'Area/One' })).toHaveCount(1)
    await openPagesView(page)
    await expect(page.locator('[data-page-title="Area"]')).toBeVisible()
    await expect(child).toHaveCount(0)
  })
})

test.describe('a page row takes a click over its full height @pages', () => {
  for (const [edge, title, at] of [
    ['top', 'Meetings', 2],
    ['foot', 'Meetings', -2],
    ['top', 'Area/One', 2],
    ['foot', 'Area/One', -2],
  ] as const) {
    test(`${title}, at its ${edge}`, async ({ page }) => {
      await waitForBoot(page)
      await openPagesView(page)
      await createPageFromPagesView(page, 'Area/One')
      await openPagesView(page)
      const row = pageRow(page, title)
      const name = row.locator('.page-browser-item-title')
      const box = await row.boundingBox()
      const text = await name.boundingBox()
      if (box === null || text === null) throw new Error(`${title} has no box`)
      await page.mouse.click(text.x + 10, at > 0 ? box.y + at : box.y + box.height + at)
      await expect(page.locator('[aria-label="Page title"]')).toHaveText(title)
    })
  }
})

test.describe('Pages list controls on a phone @pages @mobile', () => {
  test.use({
    viewport: iPhone13.viewport,
    hasTouch: iPhone13.hasTouch,
    isMobile: iPhone13.isMobile,
    deviceScaleFactor: iPhone13.deviceScaleFactor,
    userAgent: iPhone13.userAgent,
  })

  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await openPagesView(page)
  })

  test('Select in a held row’s menu starts multi-select, and taps then toggle rows instead of opening them', async ({
    page,
  }) => {
    const meetings = pageRow(page, 'Meetings')
    const projects = pageRow(page, 'Projects')
    await selectPageByHold(page, 'Meetings')
    await expect(meetings).toHaveAttribute('data-selected', 'true')
    await expect(selectionToolbar(page, 1)).toBeInViewport({ ratio: 1 })

    await projects.locator('.page-browser-item').tap()
    await expect(selectionToolbar(page, 2)).toBeVisible()
    await expect(projects).toHaveAttribute('data-selected', 'true')

    await meetings.locator('.page-browser-item').tap()
    await expect(selectionToolbar(page, 1)).toBeVisible()
    await expect(meetings).toHaveAttribute('data-selected', 'false')
    await expect(page.locator('[aria-label="Page title"]')).toHaveCount(0)
  })

  test.describe('on a short screen', () => {
    test.use({ viewport: { width: 390, height: 419 } })

    test('the last row scrolls clear of the bar of actions', async ({ page }) => {
      const bar = selectionToolbar(page, 1)
      await selectPageByHold(page, 'Meetings')
      await expect(bar).toBeVisible()

      await page.locator('#main-content').evaluate((el) => el.scrollTo(0, el.scrollHeight))
      const boxes = {
        last: await pageRow(page, 'Quick Notes').boundingBox(),
        bar: await bar.boundingBox(),
      }
      if (boxes.last === null || boxes.bar === null)
        throw new Error(`no box: ${JSON.stringify(boxes)}`)
      expect(boxes.last.y + boxes.last.height).toBeLessThanOrEqual(boxes.bar.y)
      expect(boxes.bar.y + boxes.bar.height).toBe(419)
    })
  })

  test('the ⋮ menu’s Templates row opens the Templates view', async ({ page }) => {
    await page.getByRole('button', { name: 'More Pages options', exact: true }).click()
    await page
      .getByTestId('saved-views-menu')
      .getByRole('button', { name: 'Templates', exact: true })
      .click()
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Templates')
    await expect(page.getByText('Meeting Notes Template', { exact: true })).toBeVisible()
  })
})
