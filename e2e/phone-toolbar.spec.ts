/**
 * E2E — the bar above a phone's keyboard.
 *
 * At phone widths the formatting toolbar keeps only its highest-priority
 * buttons and folds the rest into More. The TODO toggle, the action of a task
 * list, stays on the bar at 412 and 360 px; on touch Undo and Redo give way to
 * it. A phone's keyboard has no Tab, so on touch the bar carries Indent and
 * Outdent, ranked just below TODO; with a fine pointer it does not.
 */

import { devices } from '@playwright/test'

import {
  activeSheet,
  expect,
  focusBlock,
  focusBlockById,
  ipc,
  openPage,
  openPageMobile,
  test,
  waitForBoot,
} from './helpers'
import { PAGE_EDITOR, seedPage } from './page-mode'

type Page = import('@playwright/test').Page

const toolbar = (page: Page) => page.getByTestId('formatting-toolbar')

const row = (page: Page, id: string | undefined) => page.locator(`li[data-block-id="${id}"]`)

/** Tap into a page-mode block's text, once ProseMirror has taken the focus and put its selection back. */
async function tapIntoPageBlock(page: Page, id: string | undefined): Promise<void> {
  await page.locator(`${PAGE_EDITOR} [data-page-block-id="${id}"] .page-block-content`).tap()
  await expect(page.locator(PAGE_EDITOR)).toBeFocused()
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 20)))
}

/** Leave the page and come back, which reads its tree again. */
async function reopen(page: Page, title: string): Promise<void> {
  await openPageMobile(page, 'Getting Started')
  await openPageMobile(page, title)
}

// New line stays on a phone's bar: its keyboard has no key for a line break.
const PHONES = [
  {
    name: 'Pixel 7',
    width: 412,
    onBar: ['Make this a task', 'Cycle priority', 'Indent', 'Outdent', 'New line'],
  },
  { name: 'Galaxy S8', width: 360, onBar: ['Make this a task', 'Indent', 'New line'] },
] as const

for (const { name, width, onBar } of PHONES) {
  const phone = devices[name]

  test.describe(`the phone toolbar at ${width} px @editor @mobile`, () => {
    test.use({
      viewport: phone.viewport,
      hasTouch: phone.hasTouch,
      isMobile: phone.isMobile,
      deviceScaleFactor: phone.deviceScaleFactor,
      userAgent: phone.userAgent,
    })

    test.beforeEach(async ({ page }) => {
      await waitForBoot(page)
      await expect(page.locator('[data-testid="block-static"]').first()).toBeVisible()
    })

    test(`${onBar.join(', ')} are on the bar, not behind More`, async ({ page }) => {
      expect(page.viewportSize()?.width).toBe(width)
      await focusBlock(page, 0)
      await expect(toolbar(page)).toHaveAttribute('data-pinned', 'true')
      // The overflow pass settles a frame after the bar mounts; More is shown once it has.
      await expect(toolbar(page).getByRole('button', { name: 'More', exact: true })).toBeVisible()
      for (const label of onBar) {
        await expect(toolbar(page).getByRole('button', { name: label, exact: true })).toBeVisible()
      }
    })
  })
}

test.describe('Indent and Outdent on the phone toolbar @editor @mobile', () => {
  const phone = devices['Pixel 7']
  test.use({
    viewport: phone.viewport,
    hasTouch: phone.hasTouch,
    isMobile: phone.isMobile,
    deviceScaleFactor: phone.deviceScaleFactor,
    userAgent: phone.userAgent,
  })

  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('Indent makes the block a child of the one above, Outdent takes it back out', async ({
    page,
  }) => {
    const {
      ids: [first, second],
    } = await seedPage(page, 'Phone indent', [
      [0, 'first'],
      [0, 'second'],
    ])
    await openPageMobile(page, 'Phone indent')
    await expect(row(page, second)).toHaveAttribute('aria-level', '1')

    await focusBlockById(page, second as string)
    await toolbar(page).getByRole('button', { name: 'Indent', exact: true }).tap()
    await expect(row(page, second)).toHaveAttribute('aria-level', '2')

    await reopen(page, 'Phone indent')
    await expect(row(page, second)).toHaveAttribute('aria-level', '2')
    const indented = await ipc<{ parent_id: string | null }>(page, 'get_block', {
      blockId: second,
    })
    expect(indented.parent_id).toBe(first)

    await focusBlockById(page, second as string)
    await toolbar(page).getByRole('button', { name: 'Outdent', exact: true }).tap()
    await expect(row(page, second)).toHaveAttribute('aria-level', '1')

    await reopen(page, 'Phone indent')
    await expect(row(page, second)).toHaveAttribute('aria-level', '1')
  })

  /** Open the page and switch it to page mode, which it is remembered for. */
  async function openInPageMode(page: Page, title: string): Promise<void> {
    await openPageMobile(page, title)
    await page.getByRole('button', { name: 'Page actions', exact: true }).tap()
    await page.getByRole('menuitem', { name: 'Edit as page', exact: true }).tap()
  }

  test('in page mode, Indent moves the block the caret is in', async ({ page }) => {
    const {
      ids: [first, second],
    } = await seedPage(page, 'Phone page indent', [
      [0, 'first'],
      [0, 'second'],
    ])
    await openInPageMode(page, 'Phone page indent')
    const pageBlock = page.locator(`${PAGE_EDITOR} [data-page-block-id="${second}"]`)
    await expect(pageBlock).toHaveAttribute('data-depth', '0')

    await tapIntoPageBlock(page, second)
    await toolbar(page).getByRole('button', { name: 'Indent', exact: true }).tap()
    await expect(pageBlock).toHaveAttribute('data-depth', '1')

    await reopen(page, 'Phone page indent')
    await expect(pageBlock).toHaveAttribute('data-depth', '1')
    const indented = await ipc<{ parent_id: string | null }>(page, 'get_block', {
      blockId: second,
    })
    expect(indented.parent_id).toBe(first)
  })

  test('in page mode, Outdent moves the block the caret is in', async ({ page }) => {
    const { ids } = await seedPage(page, 'Phone page outdent', [
      [0, 'first'],
      [1, 'second'],
    ])
    const second = ids[1]
    await openInPageMode(page, 'Phone page outdent')
    const pageBlock = page.locator(`${PAGE_EDITOR} [data-page-block-id="${second}"]`)
    await expect(pageBlock).toHaveAttribute('data-depth', '1')

    // Page mode's bar also carries Block actions, which takes Outdent's slot: it is under More.
    await tapIntoPageBlock(page, second)
    await toolbar(page).getByRole('button', { name: 'More', exact: true }).tap()
    await page
      .getByTestId('toolbar-overflow-menu')
      .getByRole('button', { name: 'Outdent', exact: true })
      .tap()
    await expect(pageBlock).toHaveAttribute('data-depth', '0')

    await reopen(page, 'Phone page outdent')
    await expect(pageBlock).toHaveAttribute('data-depth', '0')
  })
})

test.describe('closing a toolbar menu on a phone @editor @mobile', () => {
  const phone = devices['Pixel 7']
  test.use({
    viewport: phone.viewport,
    hasTouch: phone.hasTouch,
    isMobile: phone.isMobile,
    deviceScaleFactor: phone.deviceScaleFactor,
    userAgent: phone.userAgent,
  })

  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  // The table grid opens over More's sheet, and one tap outside closes both.
  for (const path of [['More'], ['Turn into'], ['Format'], ['More', 'Insert table']]) {
    test(`${path.join(', ')}: what is typed after closing it goes on in the block`, async ({
      page,
    }) => {
      const {
        ids: [id],
      } = await seedPage(page, 'Phone menus', [[0, 'first']])
      await openPageMobile(page, 'Phone menus')
      const editor = await focusBlockById(page, id as string)
      await page.keyboard.press('Control+a')
      await page.keyboard.type('a')

      const menus = page.locator('[data-slot="sheet-content"], [data-slot="popover-content"]')
      for (const [i, name] of path.entries()) {
        const bar = i === 0 ? toolbar(page) : menus.last()
        await bar.getByRole('button', { name, exact: true }).tap()
        await expect(menus).toHaveCount(i + 1)
        // A menu still at the start of its fade does not hold the block open.
        await page.evaluate(() =>
          Promise.allSettled(document.getAnimations().map((a) => a.finished)),
        )
      }
      await page.touchscreen.tap(200, 20)
      await expect(menus).toHaveCount(0)
      await expect(editor).toBeFocused()
      await page.keyboard.type('b')
      await expect(editor).toHaveText('ab')
    })
  }
})

test.describe('the toolbar with a fine pointer @editor', () => {
  test('carries no Indent or Outdent button, on the bar or behind More', async ({ page }) => {
    await waitForBoot(page)
    await openPage(page, 'Getting Started')
    await focusBlock(page, 0)
    await expect(toolbar(page)).toBeVisible()
    await expect(toolbar(page)).not.toHaveAttribute('data-pinned', 'true')
    // The off-screen sentinel mirrors every item the bar has, shown or folded into More.
    const items = toolbar(page).locator('[data-toolbar-item-key]')
    await expect(
      items.filter({ has: page.locator('[aria-label="Make this a task"]') }),
    ).toHaveCount(1)
    for (const label of ['Indent', 'Outdent']) {
      await expect(items.filter({ has: page.locator(`[aria-label="${label}"]`) })).toHaveCount(0)
    }
  })
})

test.describe('the toolbar groups with a fine pointer @editor', () => {
  test('a visible rule stands between each group', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await waitForBoot(page)
    await openPage(page, 'Getting Started')
    await focusBlock(page, 0)
    const rules = toolbar(page).locator(':scope > span > [data-slot="separator"]')
    await expect(rules).toHaveCount(2)
    for (const rule of await rules.all()) {
      const box = await rule.boundingBox()
      expect(box?.width).toBeGreaterThanOrEqual(1)
      expect(box?.height).toBeGreaterThan(0)
    }
  })
})

test.describe('the Date menu on a phone @editor @mobile', () => {
  // On its side the bar has room for the Date button; upright it folds into More.
  // `screen` too: the phone layout reads the screen's height (`usePhoneLayout`).
  const phone = devices['Pixel 7 landscape']
  test.use({
    viewport: phone.viewport,
    screen: phone.viewport,
    hasTouch: phone.hasTouch,
    isMobile: phone.isMobile,
    deviceScaleFactor: phone.deviceScaleFactor,
    userAgent: phone.userAgent,
  })

  test.beforeEach(async ({ page }) => {
    await page.clock.install({ time: new Date('2026-03-11T12:00:00') })
    await waitForBoot(page)
  })

  test('opens as a sheet, and the due date set from it persists', async ({ page }) => {
    const {
      ids: [id],
    } = await seedPage(page, 'Phone date menu', [[0, 'a task']])
    await openPageMobile(page, 'Phone date menu')
    await focusBlockById(page, id as string)
    await toolbar(page).getByRole('button', { name: 'Date', exact: true }).tap()
    const menu = activeSheet(page)
    await expect(menu).toBeVisible()
    for (const label of ['Insert date', 'Set due date', 'Set scheduled date']) {
      await expect(menu.getByRole('button', { name: label, exact: true })).toBeVisible()
    }
    await menu.getByRole('button', { name: 'Set due date', exact: true }).tap()

    const picker = page.getByTestId('date-picker-popup')
    await expect(picker).toBeVisible()
    await picker.locator('[role="gridcell"][data-day="2026-03-20"]').getByRole('button').tap()
    await expect(picker).toBeHidden()

    const chip = row(page, id).getByRole('button', { name: /Due .*March 20/ })
    await expect(chip).toBeVisible()
    await expect(
      page.locator('[data-testid="block-editor"] [contenteditable="true"]'),
    ).toBeFocused()
    await reopen(page, 'Phone date menu')
    await expect(chip).toBeVisible()
  })
})
