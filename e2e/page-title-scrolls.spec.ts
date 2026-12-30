import type { Locator, Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  activeMenu,
  expect,
  ipc,
  navigateToView,
  openPage,
  pageTitle,
  runAxe,
  test,
  waitForBoot,
} from './helpers'

/**
 * On the desktop an open page's title scrolls away with its text, and while it is away the top
 * bar has the page's name, its bookmark and its menu. The text itself never moves for that.
 */

const SCOPE = { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL }
const LONG = 'Notes on a very long walk along the river and back through the old town at night'

const main = (page: Page): Locator => page.locator('#main-content')
const bar = (page: Page): Locator => page.locator('[data-slot="app-header"]')
const name = (page: Page): Locator => page.getByTestId('page-bar-name')
const menuButton = (page: Page): Locator =>
  page.getByRole('button', { name: 'Page actions', exact: true })
const inBar = (page: Page): Locator =>
  bar(page).getByRole('button', { name: 'Page actions', exact: true })
const scrollTop = (page: Page): Promise<number> => main(page).evaluate((el) => el.scrollTop)

async function openLong(page: Page, title = 'Walks/River'): Promise<string> {
  await waitForBoot(page)
  const id = await ipc<string>(page, 'create_page_in_space', {
    parentId: null,
    content: title,
    spaceId: SEED_IDS.SPACE_PERSONAL,
  })
  for (let i = 0; i < 60; i++) {
    await ipc(page, 'create_block', {
      blockType: 'content',
      content: i === 20 ? '## Halfway' : `line ${i}`,
      parentId: id,
      index: null,
      scope: SCOPE,
    })
  }
  await openPage(page, 'Quick Notes')
  // Not from Pages, which folds a page with a `/` under its group.
  await page.keyboard.press('Control+k')
  await page.locator('[cmdk-input]').first().fill(title)
  await page.locator('[cmdk-item]').filter({ hasText: title }).first().click()
  // While it closes it still holds the wheel.
  await expect(page.locator('[cmdk-input]')).toHaveCount(0)
  await expect(pageTitle(page)).toHaveText(title)
  await expect(page.getByText('line 5', { exact: true })).toBeVisible()
  return id
}

/** The reader's own scroll, beside the text, once all of it has arrived. */
async function wheel(page: Page, dy: number): Promise<void> {
  const box = await main(page).boundingBox()
  if (!box) throw new Error('no scroller')
  await page.mouse.move(box.x + 16, box.y + box.height - 40)
  const scroller = await main(page).evaluateHandle((el, down) => {
    const room = down ? el.scrollHeight - el.clientHeight - el.scrollTop : el.scrollTop
    const arrived = new Promise<void>((done) => {
      if (room < 1) done()
      else el.addEventListener('scrollend', () => done(), { once: true })
    })
    return { arrived }
  }, dy > 0)
  await page.mouse.wheel(0, dy)
  await scroller.evaluate(({ arrived }) => arrived)
}

/** Where `text` would stand with nothing scrolled. */
const place = (text: Locator): Promise<number> =>
  text.evaluate((el) => {
    const top = document.getElementById('main-content')?.scrollTop ?? 0
    return Math.round((el.getBoundingClientRect().top + top) * 10) / 10
  })

/** How much stands above the text: from the top bar's foot to where the scroller shows. */
const aboveText = (page: Page): Promise<number> =>
  main(page).evaluate((el) => {
    const pane = el.parentElement as HTMLElement
    const foot = document.querySelector('[data-slot="app-header"]')?.getBoundingClientRect().bottom
    return pane.getBoundingClientRect().top - (foot ?? 0)
  })

for (const [width, height] of [
  [1024, 768],
  [1440, 900],
] as const) {
  test(`at ${width} × ${height} the title leaves, its name stands in the bar and leads back up @pages`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height })
    await openLong(page)
    const line = page.getByText('line 5', { exact: true })
    const before = await place(line)
    await expect(name(page)).toBeHidden()
    await expect(menuButton(page)).toHaveCount(1)
    await expect(inBar(page)).toHaveCount(0)

    await wheel(page, 150)
    await expect(pageTitle(page)).not.toBeInViewport()
    await expect(name(page)).toBeVisible()
    await expect(name(page)).toHaveText('River')
    await expect(name(page)).toHaveCSS('font-size', '14px')
    await expect(name(page)).toHaveCSS('font-weight', '500')
    await expect(inBar(page)).toBeVisible()
    await expect(menuButton(page)).toHaveCount(1)
    await expect(bar(page).getByRole('button', { name: 'Bookmark this page' })).toBeVisible()
    await expect(page.locator('h1')).toHaveCount(1)
    // The text begins right under the bar, and did not move for any of it.
    await expect.poll(() => aboveText(page)).toBe(0)
    expect(await place(line)).toBeCloseTo(before, 0)
    await runAxe(page)

    await name(page).hover()
    await expect(page.getByRole('tooltip')).toHaveText('Walks/River')
    await name(page).click()
    await expect.poll(() => scrollTop(page)).toBe(0)
    await expect(name(page)).toBeHidden()
    await expect(inBar(page)).toHaveCount(0)
    await expect(menuButton(page)).toHaveCount(1)
    expect(await place(line)).toBeCloseTo(before, 0)
  })
}

test('a title over several lines keeps its height while its buttons are away @pages', async ({
  page,
}) => {
  // The buttons share the title's last line or wrap under it, by the width.
  for (const width of [800, 1024, 1440]) {
    await page.setViewportSize({ width, height: 700 })
    if (width === 800) await openLong(page, LONG)
    await main(page).evaluate((el) => el.scrollTo(0, 0))
    await expect(inBar(page)).toHaveCount(0)
    const line = page.getByText('line 5', { exact: true })
    const before = await place(line)
    await wheel(page, 260)
    await expect(inBar(page)).toBeVisible()
    expect(await place(line), `at ${width}`).toBeCloseTo(before, 0)
    // The name gives way, the buttons do not.
    const room = await name(page).evaluate((el) => [
      el.scrollWidth - el.clientWidth,
      el.clientWidth,
    ])
    expect(room[0]).toBeGreaterThan(0)
    expect(room[1]).toBeLessThanOrEqual(400)
    const [left, right] = [await name(page).boundingBox(), await inBar(page).boundingBox()]
    // The bookmark stands between them, right after the name.
    expect((right?.x ?? 0) - (left?.x ?? 0) - (left?.width ?? 0)).toBeLessThan(60)
    for (const button of await bar(page).getByRole('button').all())
      expect((await button.boundingBox())?.width).toBeGreaterThanOrEqual(24)
  }
})

test('page mode and the Markdown buffer do the same @pages @editor @markdown', async ({ page }) => {
  await openLong(page)
  await page
    .getByRole('radiogroup', { name: 'Editing mode' })
    .getByRole('radio', { name: 'Page' })
    .click()
  await expect(page.getByTestId('page-mode-editor')).toBeVisible()
  await wheel(page, 200)
  await expect(name(page)).toBeVisible()
  await inBar(page).click()
  // The switch went with the title, so the menu has its row.
  await activeMenu(page).getByRole('menuitem', { name: 'Edit as blocks' }).click()
  await expect(page.getByTestId('page-mode-editor')).toHaveCount(0)

  await wheel(page, -2000)
  await expect(inBar(page)).toHaveCount(0)
  await menuButton(page).click()
  await activeMenu(page).getByRole('menuitem', { name: 'Edit as Markdown', exact: true }).click()
  await expect(page.getByRole('textbox', { name: 'Markdown source' })).toBeVisible()
  await wheel(page, 200)
  await expect(name(page)).toBeVisible()
  await expect(pageTitle(page)).not.toBeInViewport()
})

test('a canvas keeps its title @pages @canvas', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 600 })
  await openLong(page)
  await menuButton(page).click()
  await activeMenu(page).getByRole('menuitemcheckbox', { name: 'Canvas' }).click()
  await expect(page.getByTestId('canvas-view')).toBeVisible()
  const title = await pageTitle(page).boundingBox()
  await wheel(page, 300)
  await page.keyboard.press('End')
  await expect.poll(() => scrollTop(page)).toBe(0)
  expect(await pageTitle(page).boundingBox()).toEqual(title)
  await expect(name(page)).toBeHidden()

  // As an outline it scrolls like any page, and the menu in the bar leads back to the canvas.
  await page.getByRole('radio', { name: 'Blocks' }).click()
  await expect(page.getByText('line 5', { exact: true })).toBeVisible()
  await wheel(page, 300)
  await inBar(page).click()
  await activeMenu(page).getByRole('menuitem', { name: 'View as canvas' }).click()
  await expect(page.getByTestId('canvas-view')).toBeVisible()
  await expect(pageTitle(page)).toBeInViewport()
})

test('the menu stays open and keeps its place while the wheel turns @pages', async ({ page }) => {
  await openLong(page)
  await wheel(page, 700)
  await inBar(page).click()
  await expect(activeMenu(page)).toBeVisible()
  // It opens over the text, not over the sidebar.
  const [menu, button] = [await activeMenu(page).boundingBox(), await inBar(page).boundingBox()]
  expect(Math.round(menu?.x ?? 0)).toBe(Math.round(button?.x ?? 0))
  await main(page).evaluate((el) => el.scrollTo(0, 0))
  await expect(pageTitle(page)).toBeInViewport()
  await expect(activeMenu(page)).toBeVisible()
  await expect(inBar(page)).toHaveCount(1)
  await main(page).click({ position: { x: 16, y: 400 } })
  await expect(activeMenu(page)).toHaveCount(0)
  await expect(inBar(page)).toHaveCount(0)

  await wheel(page, 700)
  await inBar(page).click()
  // The switch went with the title, so the menu has it.
  await expect(activeMenu(page).getByRole('menuitem', { name: /^Edit as page/ })).toBeVisible()
  await activeMenu(page).getByRole('menuitem', { name: 'Open outline' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Halfway' }).click()
  // By its text: the sheet hides the page behind it from the accessibility tree.
  const heading = main(page).getByText('Halfway', { exact: true })
  await expect.poll(async () => (await heading.boundingBox())?.y).toBeLessThan(160)
  await expect(heading).toBeInViewport()
})

test('the buttons stay under the keyboard, which the menu gives back @pages', async ({ page }) => {
  await openLong(page)
  await menuButton(page).focus()
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Tab')
  await expect(menuButton(page)).toBeFocused()
  await main(page).evaluate((el) => el.scrollTo(0, 300))
  await expect(name(page)).toBeVisible()
  await expect(menuButton(page)).toBeFocused()
  await expect(inBar(page)).toHaveCount(0)

  await page.keyboard.press('Enter')
  await expect(activeMenu(page)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(activeMenu(page)).toHaveCount(0)
  await expect(menuButton(page)).toBeFocused()

  await page.getByText('line 5', { exact: true }).click()
  await wheel(page, 300)
  await expect(inBar(page)).toBeVisible()
})

test('the name follows the title at once, and a page left scrolled comes back with it @pages', async ({
  page,
}) => {
  await openLong(page)
  await pageTitle(page).click()
  await page.keyboard.press('End')
  await page.keyboard.type(' bank')
  await main(page).evaluate((el) => el.scrollTo(0, 400))
  await expect(name(page)).toHaveText('River bank')

  await navigateToView(page, 'Tags')
  await expect(name(page)).toHaveCount(0)
  await page.getByRole('button', { name: 'Back', exact: true }).click()
  await expect(name(page)).toBeVisible()
  // It did not fade in: the reader has not scrolled this visit.
  await expect(name(page)).toHaveCSS('transition-duration', '0s')
  await wheel(page, 20)
  await expect(name(page)).toHaveCSS('transition-duration', '0.15s')
  // Nor does the name of the page that comes over this one.
  await page.keyboard.press('Control+k')
  await page.locator('[cmdk-input]').first().fill('Quick Notes')
  await page.locator('[cmdk-item]').filter({ hasText: 'Quick Notes' }).first().click()
  await expect(pageTitle(page)).toHaveText('Quick Notes')
  await expect(name(page)).toHaveCSS('transition-duration', '0s')
})

test('Find in page stands under the name and covers no button @pages', async ({ page }) => {
  await openLong(page)
  await wheel(page, 700)
  await expect(name(page)).toBeVisible()
  const before = await scrollTop(page)
  await page.keyboard.press('Control+f')
  const find = page.getByTestId('in-page-find-toolbar')
  const field = find.getByRole('textbox', { name: /find/i })
  await expect(field).toBeFocused()
  expect(await scrollTop(page)).toBe(before)
  await expect(name(page)).toBeVisible()
  await field.fill('line 50')
  await expect(page.getByText('line 50', { exact: true })).toBeInViewport()
  await field.press('Escape')
  await expect(name(page)).toBeVisible()

  // Under the formatting bar while a block is edited.
  await page.keyboard.press('Control+f')
  await page.getByText('line 50', { exact: true }).click()
  const formatting = page.getByRole('toolbar', { name: 'Formatting' })
  await formatting.getByRole('button').last().click({ trial: true })
  await expect
    .poll(async () => {
      const text = await formatting.boundingBox()
      const box = await find.boundingBox()
      return (box?.y ?? 0) - ((text?.y ?? 0) + (text?.height ?? 0))
    })
    .toBeGreaterThanOrEqual(0)

  for (const width of [768, 860, 900, 960, 1024]) {
    await page.setViewportSize({ width, height: 700 })
    const right = await find.evaluate((el) => el.getBoundingClientRect().right)
    expect(right, `at ${width}`).toBeLessThanOrEqual(width)
    await inBar(page).click({ trial: true })
    await find.getByRole('button', { name: 'Close', exact: true }).click({ trial: true })
  }
})

test('Add tag from the bar opens on the screen @pages', async ({ page }) => {
  await openLong(page)
  await wheel(page, 700)
  await inBar(page).click()
  await activeMenu(page).getByRole('menuitem', { name: 'Add tag' }).click()
  await expect(page.locator(':focus')).toBeInViewport()
  await page.keyboard.type('river-walks')
  await page.getByRole('button', { name: /river-walks/ }).click()
  await expect(main(page).getByText('river-walks', { exact: true })).toBeInViewport()
})

test('the formatting bar sticks right under the top bar @pages @editor', async ({ page }) => {
  await openLong(page)
  await wheel(page, 500)
  // The text is 1/64 px off until the row of recent pages is quite away, and Playwright does
  // not click what moves: it scrolls it elsewhere, so near the top that the bar does not stick.
  await expect.poll(() => aboveText(page)).toBe(0)
  await page.getByText('line 18', { exact: true }).click()
  const toolbar = page.locator('.formatting-toolbar')
  await expect(toolbar).toBeVisible()
  await expect
    .poll(async () => {
      const box = await toolbar.boundingBox()
      const over = await bar(page).boundingBox()
      return Math.round((box?.y ?? 0) - (over?.y ?? 0) - (over?.height ?? 0))
    })
    .toBe(0)
})

for (const gesture of ['wheel', 'key', 'press'] as const) {
  test(`the bar's name comes at once to a page that opens scrolled, and fades after the reader's ${gesture} @pages`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1024, height: 768 })
    await openLong(page)
    const faded = await name(page).evaluateHandle((el) => {
      const seen: string[] = []
      el.addEventListener('transitionrun', (e) => seen.push((e as TransitionEvent).propertyName))
      return seen
    })
    // As a page's kept place is put back: by no gesture.
    const scrollTo = (top: number) => main(page).evaluate((el, to) => el.scrollTo(0, to), top)
    await scrollTo(400)
    await expect(name(page)).toBeVisible()
    expect(await faded.jsonValue()).toEqual([])

    const box = await main(page).boundingBox()
    if (!box) throw new Error('no scroller')
    await page.mouse.move(box.x + 16, box.y + box.height - 40)
    if (gesture === 'wheel') await page.mouse.wheel(0, 20)
    else if (gesture === 'press') await page.mouse.click(box.x + 16, box.y + box.height - 40)
    else await main(page).press('Shift')
    await scrollTo(0)
    await expect(name(page)).toBeHidden()
    expect(await faded.jsonValue()).toContain('opacity')
  })
}
