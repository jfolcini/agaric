/**
 * E2E — a desktop in a narrow 1024 px window, sidebar expanded.
 *
 * At this width the content column is 200 px narrower than on a wider window,
 * so a row laid out for the wide column must wrap or shed a word rather than
 * squeeze.
 */

import { expect, navigateToView, openSettingsTab, test, waitForBoot } from './helpers'

test.use({ viewport: { width: 1024, height: 768 } })

test.beforeEach(async ({ page }) => {
  await waitForBoot(page)
})

test('Settings › Properties keeps the new property name readable @settings @editor', async ({
  page,
}) => {
  await navigateToView(page, 'Settings')
  await openSettingsTab(page, 'Properties')
  const name = page.getByRole('textbox', { name: 'Property key', exact: true })
  await name.fill('Estimate')

  // The text box has room for its placeholder, so a typed name shows whole.
  const room = await name.evaluate((el: HTMLInputElement) => {
    const style = getComputedStyle(el)
    const ctx = document.createElement('canvas').getContext('2d')
    if (ctx === null) throw new Error('no 2d canvas')
    ctx.font = style.font
    // From the border box: Chromium's clientWidth of an input already leaves out the padding.
    const inner =
      el.getBoundingClientRect().width -
      parseFloat(style.paddingLeft) -
      parseFloat(style.paddingRight) -
      parseFloat(style.borderLeftWidth) -
      parseFloat(style.borderRightWidth)
    return { inner, needed: ctx.measureText(el.placeholder).width }
  })
  expect(room.inner).toBeGreaterThanOrEqual(room.needed)
})

test('Settings › Properties keeps the select options box usable @settings @editor', async ({
  page,
}) => {
  await navigateToView(page, 'Settings')
  await openSettingsTab(page, 'Properties')
  await page.getByRole('combobox', { name: 'Type', exact: true }).click()
  await page.getByRole('option', { name: 'select', exact: true }).click()

  const box = await page.getByRole('textbox', { name: 'Options, comma-separated' }).boundingBox()
  // 12rem, the floor the row wraps at.
  expect(box?.width).toBeGreaterThanOrEqual(192)
})

test("Journal › Week's date chip shows its whole text beside an icon-only Go to… @journal", async ({
  page,
}) => {
  await page.getByRole('tab', { name: 'Weekly view' }).click()

  // The top bar's Go to… drops its words below 1280 px; the name stays.
  await expect(page.getByTestId('header-search-button')).toHaveAccessibleName('Go to…')

  const date = page.getByTestId('date-display')
  await expect(date).toBeVisible()
  const fit = await date.evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth }))
  expect(fit.scroll).toBeLessThanOrEqual(fit.client)
})

test('Pages keeps search, count, sort, Saved views and New page on one row @pages', async ({
  page,
}) => {
  await navigateToView(page, 'Pages')
  const header = page.locator('.page-browser-header')
  const controls = [
    header.getByRole('textbox', { name: 'Search pages...' }),
    header.getByTestId('page-browser-count'),
    header.getByRole('combobox', { name: 'Sort order' }),
    header.getByRole('button', { name: 'Saved views' }),
    header.getByRole('button', { name: 'New page', exact: true }),
  ]
  // It takes its room once the pages are counted.
  await expect(header.getByTestId('page-browser-count')).toHaveText(/\d/)
  const centre = (box: { y: number; height: number }) => box.y + box.height / 2
  let search: { x: number; y: number; width: number; height: number } | null = null
  let previousRight = -Infinity
  for (const control of controls) {
    const box = await control.boundingBox()
    if (box === null) throw new Error('a Pages header control is not laid out')
    search ??= box
    expect(Math.abs(centre(box) - centre(search))).toBeLessThan(2)
    expect(box.x).toBeGreaterThanOrEqual(previousRight)
    previousRight = box.x + box.width
  }
  // The search field gives way, down to the 12rem floor the row wraps at.
  expect(search?.width).toBeGreaterThanOrEqual(192)
})

test('Pages takes its one short row in half a screen beside the sidebar @pages', async ({
  page,
}) => {
  await page.setViewportSize({ width: 960, height: 768 })
  await navigateToView(page, 'Pages')
  const header = page.locator('.page-browser-header')
  const search = header.getByRole('textbox', { name: 'Search pages...' })
  const newPage = header.getByRole('button', { name: 'New page', exact: true })
  await expect(header.getByRole('button', { name: 'More Pages options' })).toBeVisible()
  await expect(header.getByRole('button', { name: 'Templates' })).toHaveCount(0)
  const [field, create, box] = await Promise.all(
    [search, newPage, header].map(async (part) => {
      const at = await part.boundingBox()
      if (at === null) throw new Error('a Pages header control is not laid out')
      return at
    }),
  )
  expect(create?.y).toBeCloseTo(field?.y ?? 0, 0)
  // One row of controls under the title, where the full header has three.
  expect(box?.height).toBeLessThan(110)

  // With the sidebar folded away there is room for all of it again.
  await page.keyboard.press('Control+b')
  await expect(header.getByTestId('page-browser-count')).toBeVisible()
  await expect(header.getByRole('button', { name: 'Templates' })).toBeVisible()
})
