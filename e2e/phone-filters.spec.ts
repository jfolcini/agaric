/**
 * A phone has one row of controls on Pages, Search and Graph (#7609): the
 * filters are in a sheet behind one button, which says how many are on. The
 * filters the user added also stand on one line under the row.
 */

import { devices, type Locator, type Page } from '@playwright/test'

import {
  addPagesFilterInSheet,
  chooseSelectOption,
  expect,
  navigateToView,
  openFiltersSheet,
  openMobileSidebar,
  seedSearchBlocks,
  test,
  waitForBoot,
} from './helpers'

const phone = devices['Pixel 7']
const touchPhone = {
  hasTouch: phone.hasTouch,
  isMobile: phone.isMobile,
  deviceScaleFactor: phone.deviceScaleFactor,
  userAgent: phone.userAgent,
}

const filtersButton = (page: Page) => page.getByTestId('filters-button')
/** The chips under the row of controls, not those in the sheet. */
const chipLine = (page: Page) => page.locator('#main-content [data-slot="filter-bar-line"]')
const pageRows = (page: Page) => page.locator('.page-browser-list [data-page-item]')

async function closeSheet(sheet: Locator): Promise<void> {
  await sheet.getByRole('button', { name: 'Close', exact: true }).tap()
  await expect(sheet).toBeHidden()
}

test.describe("a phone's filters @mobile @pages @search @graph", () => {
  test.use({ ...touchPhone, viewport: { width: 412, height: 915 } })

  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('Pages: the first page is high on the screen, and the sheet switches the journal pages', async ({
    page,
  }) => {
    await navigateToView(page, 'Pages')
    await expect(pageRows(page)).toHaveCount(5)
    expect((await pageRows(page).first().boundingBox())?.y).toBeLessThanOrEqual(140)
    await expect(filtersButton(page)).toHaveAccessibleName('Filters, 1 active')
    await expect(filtersButton(page)).toHaveText('1')
    // The filter that is on from the start is no chip: the user did not add it.
    await expect(chipLine(page)).toHaveCount(0)

    const sheet = await openFiltersSheet(page)
    await sheet.getByRole('switch', { name: 'Exclude journal pages', exact: true }).tap()
    await closeSheet(sheet)
    await expect(pageRows(page)).toHaveCount(6)

    // Still off after the view was left.
    await navigateToView(page, 'Search')
    await navigateToView(page, 'Pages')
    await expect(pageRows(page)).toHaveCount(6)
    await expect(filtersButton(page)).toHaveAccessibleName('Filters')
    await expect(filtersButton(page)).toHaveText('')

    await openFiltersSheet(page)
    await sheet.getByRole('switch', { name: 'Exclude journal pages', exact: true }).tap()
    await closeSheet(sheet)
    await expect(pageRows(page)).toHaveCount(5)
  })

  test('Pages and Search on its side: the row of controls is all there is', async ({ page }) => {
    const outlet = page.getByTestId('view-header-outlet')
    await navigateToView(page, 'Pages')
    await expect(filtersButton(page)).toBeVisible()
    const upright = (await outlet.boundingBox())?.height
    await page.setViewportSize({ width: 915, height: 412 })
    await expect.poll(async () => (await outlet.boundingBox())?.height).toBe(upright)
    // The bar above it names the view, whose own title gives way.
    await expect(page.getByTestId('header-label')).toHaveText('Pages')
    await expect(page.getByTestId('header-label')).toBeVisible()
    await navigateToView(page, 'Search')
    await expect(page.getByPlaceholder('Search blocks...')).toBeVisible()
    expect((await outlet.boundingBox())?.height).toBe(upright)
  })

  test('Pages: added filters count and stand on one line under the row, which takes them away', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 700 })
    await navigateToView(page, 'Pages')
    const sheet = await openFiltersSheet(page)
    await addPagesFilterInSheet(page, sheet, 'Orphan')
    await addPagesFilterInSheet(page, sheet, 'Stub')
    await addPagesFilterInSheet(page, sheet, 'No inbound links')
    await closeSheet(sheet)
    await expect(filtersButton(page)).toHaveAccessibleName('Filters, 4 active')
    // The button is as wide as its number asks.
    const right = (el: Element) => el.getBoundingClientRect().right
    const button = await filtersButton(page).evaluate(right)
    expect(await filtersButton(page).getByText('4').evaluate(right)).toBeLessThan(button)

    const chips = chipLine(page).locator('[data-slot="filter-pill"]')
    await expect(chips).toHaveText(['Orphan', 'Stub', 'No inbound links'])
    // One line, wider than the screen, that scrolls by itself.
    const tops = await chips.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().top))
    expect(new Set(tops).size).toBe(1)
    const viewport = chipLine(page).locator('[data-slot="scroll-area-viewport"]')
    const room = await viewport.evaluate((el) => el.scrollWidth - el.clientWidth)
    expect(room).toBeGreaterThan(0)
    await viewport.evaluate((el) => el.scrollTo(el.scrollWidth, 0))
    await expect(chips.last()).toBeInViewport({ ratio: 1 })

    // The chip taken away is the one tapped, not the one before it in the whole list.
    await chips.last().getByRole('button').tap()
    await expect(chips).toHaveText(['Orphan', 'Stub'])
    await expect(filtersButton(page)).toHaveAccessibleName('Filters, 3 active')

    await openFiltersSheet(page)
    await sheet.getByRole('button', { name: 'Clear all', exact: true }).tap()
    await closeSheet(sheet)
    await expect(chipLine(page)).toHaveCount(0)
    await expect(pageRows(page)).toHaveCount(6)
  })

  test('Search: a filter and a match switch from the sheet narrow the results and count', async ({
    page,
  }) => {
    await seedSearchBlocks(page, [
      { content: 'Zebra crossing', todo: 'TODO' },
      { content: 'zebra stripes', todo: 'TODO' },
      { content: 'zebra herd' },
    ])
    // Search's row of controls is no higher than that of Pages.
    const outlet = page.getByTestId('view-header-outlet')
    await navigateToView(page, 'Pages')
    await expect(filtersButton(page)).toBeVisible()
    const height = (await outlet.boundingBox())?.height
    await navigateToView(page, 'Search')
    await page.getByPlaceholder('Search blocks...').fill('zebra')
    expect((await outlet.boundingBox())?.height).toBe(height)
    const results = page.locator('#main-content [role="option"]')
    await expect(results).toHaveCount(3)
    await expect(filtersButton(page)).toHaveAccessibleName('Filters')

    const sheet = await openFiltersSheet(page)
    await sheet.getByRole('button', { name: 'Add filter', exact: true }).tap()
    const menu = page.getByRole('dialog', { name: 'Add filter', exact: true })
    await menu.getByRole('button', { name: /^State/ }).tap()
    await menu.getByRole('button', { name: /^(Add|Apply)/ }).tap()
    await expect(menu).toBeHidden()
    await expect(sheet.locator('[data-slot="filter-pill"]')).toHaveText('state:TODO')
    await sheet.getByRole('switch', { name: 'Case-sensitive', exact: true }).tap()
    await closeSheet(sheet)

    await expect(chipLine(page).locator('[data-slot="filter-pill"]')).toHaveText('state:TODO')
    await expect(filtersButton(page)).toHaveAccessibleName('Filters, 2 active')
    // The line of chips has no box of its own.
    await expect(page.getByTestId('filter-chip-bar')).toHaveCSS('border-top-width', '0px')
    await expect(results).toHaveCount(1)
    await expect(results).toContainText('zebra stripes')

    // Clear all takes away what the button counts.
    await openFiltersSheet(page)
    await sheet.getByRole('button', { name: 'Clear all', exact: true }).tap()
    await closeSheet(sheet)
    await expect(filtersButton(page)).toHaveAccessibleName('Filters')
    await expect(results).toHaveCount(3)
  })

  test('Graph: the sheet has the journal switch, and an added filter is a chip', async ({
    page,
  }) => {
    await navigateToView(page, 'Graph')
    const nodes = page.locator('[data-testid="graph-svg"] g.node')
    await expect(nodes).toHaveCount(5)
    await expect(filtersButton(page)).toHaveAccessibleName('Filters, 1 active')
    await expect(chipLine(page)).toHaveCount(0)

    const sheet = await openFiltersSheet(page)
    await sheet.getByRole('switch', { name: 'Exclude journal pages', exact: true }).tap()
    await expect(nodes).toHaveCount(6)
    await sheet.getByRole('button', { name: 'Add filter', exact: true }).tap()
    await chooseSelectOption(page, 'Select a dimension', 'Has backlinks')
    await page.getByRole('button', { name: 'Apply', exact: true }).tap()
    await expect(sheet.getByTestId('graph-filter-count')).toBeVisible()
    await closeSheet(sheet)
    await expect(nodes).toHaveCount(2)

    // Both are kept with the graph's filters.
    await navigateToView(page, 'Pages')
    await navigateToView(page, 'Graph')
    await expect(nodes).toHaveCount(2)
    await expect(filtersButton(page)).toHaveAccessibleName('Filters, 1 active')
    const chip = chipLine(page).locator('[data-slot="filter-pill"]')
    await expect(chip).toHaveText('Has backlinks: Yes')
    await chip.getByRole('button').tap()
    await expect(nodes).toHaveCount(6)
  })
})

const GRAPH = { en: 'Graph', de: 'Graph', es: 'Grafo', fr: 'Graphe', pt: 'Grafo' }

for (const [language, graph] of Object.entries(GRAPH)) {
  test.describe(`the row of controls at 320 px in ${language} @mobile @pages @search @graph`, () => {
    test.use({ ...touchPhone, viewport: { width: 320, height: 700 } })

    test('is one row inside the screen', async ({ page }) => {
      await page.addInitScript((l) => localStorage.setItem('agaric-language', l), language)
      await waitForBoot(page)
      // Views by their place: the names are the language's.
      const cells = page.getByTestId('phone-nav-bar').getByRole('button')
      const row = filtersButton(page).locator('..')
      const misfits = (controls: Locator) => () =>
        controls.evaluate((el) => {
          const boxes = [...el.querySelectorAll('input, button')]
            .map((e) => e.getBoundingClientRect())
            .filter((r) => r.width > 1)
          const middle = (r: DOMRect) => r.top + r.height / 2
          const out: string[] = []
          for (const [i, r] of boxes.entries()) {
            if (r.left < 0 || r.right > innerWidth) out.push(`control ${i} leaves the screen`)
            if (Math.abs(middle(r) - middle(boxes[0] ?? r)) > 2) out.push(`control ${i} is below`)
          }
          return out
        })
      await cells.nth(3).tap()
      await expect(row.getByRole('textbox')).toBeVisible()
      await expect.poll(misfits(row), 'Pages').toEqual([])
      // With its clear button the field still shows some of what is typed.
      await row.getByRole('textbox').fill('Meetings')
      const room = await row.getByRole('textbox').evaluate((el) => {
        const { paddingLeft, paddingRight } = getComputedStyle(el)
        return (
          el.getBoundingClientRect().width -
          Number.parseFloat(paddingLeft) -
          Number.parseFloat(paddingRight)
        )
      })
      expect(room).toBeGreaterThanOrEqual(36)
      // Typing hides the bottom bar.
      await row.getByRole('textbox').blur()
      await cells.nth(4).tap()
      await page.getByTestId('palette-escalation-footer').tap()
      await expect(row.getByRole('combobox')).toBeVisible()
      await expect.poll(misfits(row), 'Search').toEqual([])
      const drawer = await openMobileSidebar(page)
      await drawer.getByRole('button', { name: graph, exact: true }).tap()
      await expect(page.getByTestId('local-graph-control')).toBeVisible()
      await expect.poll(misfits(page.getByTestId('graph-tag-filter')), 'Graph').toEqual([])
    })
  })
}
