import { devices, type Locator, type Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import { createPageFromPagesView, expect, ipc, navigateToView, test, waitForBoot } from './helpers'

/**
 * Geometry guard for the list-row pattern (`listRowVariants`,
 * `src/components/ui/list-item.tsx`): on a phone, rows of a table-like
 * list sit flush, told apart by an inset divider rather than a gap or a
 * card per row, and each is at least a 44px touch target.
 *
 * jsdom has no layout engine, so this cannot live in a vitest file.
 */

const iPhone13 = devices['iPhone 13']

/** Below a pixel is subpixel layout, not a gap. */
const FLUSH_TOLERANCE_PX = 1
const TOUCH_TARGET_PX = 44

async function boxes(rows: Locator): Promise<{ top: number; bottom: number; height: number }[]> {
  return rows.evaluateAll((els) =>
    els.map((el) => {
      const r = el.getBoundingClientRect()
      return { top: r.top, bottom: r.bottom, height: r.height }
    }),
  )
}

async function expectFlushTouchRows(rows: Locator, atLeast: number): Promise<void> {
  await expect(rows.nth(atLeast - 1)).toBeVisible()
  const measured = (await boxes(rows)).toSorted((a, b) => a.top - b.top)
  expect(measured.length).toBeGreaterThanOrEqual(atLeast)
  for (const row of measured) expect(row.height).toBeGreaterThanOrEqual(TOUCH_TARGET_PX)
  for (let i = 1; i < measured.length; i++) {
    const gap = (measured[i]?.top ?? 0) - (measured[i - 1]?.bottom ?? 0)
    expect(Math.abs(gap)).toBeLessThanOrEqual(FLUSH_TOLERANCE_PX)
  }
}

async function openPagesView(page: Page): Promise<void> {
  await navigateToView(page, 'Pages')
  await expect(page.getByRole('grid')).toBeVisible()
}

test.describe('List rows on a phone @pages @mobile', () => {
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

  test('Pages rows sit flush and are touch-sized', async ({ page }) => {
    await openPagesView(page)
    await expectFlushTouchRows(page.locator('[data-page-item]'), 5)
  })

  test('History rows sit flush and are touch-sized', async ({ page }) => {
    // Two edits give the history list more than one row.
    await openPagesView(page)
    await createPageFromPagesView(page, 'Row one')
    await openPagesView(page)
    await createPageFromPagesView(page, 'Row two')
    await navigateToView(page, 'History')
    await expectFlushTouchRows(page.locator('[data-history-item]'), 3)
  })

  // Reset used to wrap onto a line of its own under the content, making every
  // row three lines tall; it now shares the meta line, the content under it.
  test('a History row keeps its Reset action on the meta line, above the content', async ({
    page,
  }) => {
    await ipc(page, 'edit_block', { blockId: SEED_IDS.BLOCK_GS_1, toText: 'Row one' })
    await navigateToView(page, 'History')
    const row = page.locator('[data-history-item]').filter({ hasText: 'Row one' }).first()
    const badge = row.getByTestId('history-type-badge')
    const reset = row.getByRole('button', { name: 'Go back to here' })
    const content = row.locator('.history-item-preview')
    const place = row.locator('.history-item-device-group')
    await expect(content).toBeVisible()
    await expect(place).toHaveText('· Getting Started')
    const [badgeBox, resetBox, contentBox, placeBox] = await Promise.all([
      badge.boundingBox(),
      reset.boundingBox(),
      content.boundingBox(),
      place.boundingBox(),
    ])
    if (!badgeBox || !resetBox || !contentBox || !placeBox) {
      throw new Error('row parts are not laid out')
    }
    // Reset sits on the badge's line, and the content takes a line of its own
    // below it, starting at the badge's left edge.
    expect(resetBox.y).toBeLessThan(contentBox.y)
    expect(contentBox.y).toBeGreaterThanOrEqual(badgeBox.y + badgeBox.height - 1)
    expect(Math.abs(contentBox.x - badgeBox.x)).toBeLessThanOrEqual(1)
    // Two lines, not three: the page's name trails the content line instead of
    // wrapping onto a line of its own under the badge.
    const placeCenter = placeBox.y + placeBox.height / 2
    expect(placeCenter).toBeGreaterThanOrEqual(contentBox.y)
    expect(placeCenter).toBeLessThanOrEqual(contentBox.y + contentBox.height)
    expect(
      Math.abs(resetBox.y + resetBox.height / 2 - (badgeBox.y + badgeBox.height / 2)),
    ).toBeLessThanOrEqual(resetBox.height / 2)
  })

  // A row without content showed the place of the change alone on a second line.
  test('a History row without content is one line, its page on the meta line', async ({ page }) => {
    await openPagesView(page)
    await createPageFromPagesView(page, 'Row one')
    await navigateToView(page, 'History')
    // The new page's first block is created empty.
    const row = page
      .locator('[data-history-item]')
      .filter({ hasNot: page.locator('.history-item-preview') })
      .first()
    const badge = row.getByTestId('history-type-badge')
    const place = row.locator('.history-item-device-group')
    await expect(place).toHaveText('· Row one')
    const [badgeBox, placeBox] = await Promise.all([badge.boundingBox(), place.boundingBox()])
    if (!badgeBox || !placeBox) throw new Error('row parts are not laid out')
    const middle = (box: { y: number; height: number }) => box.y + box.height / 2
    expect(Math.abs(middle(placeBox) - middle(badgeBox))).toBeLessThanOrEqual(1)
    expect(placeBox.x).toBeGreaterThan(badgeBox.x + badgeBox.width)
  })

  // The cursor's accent bar used to be an inset box-shadow, which the card's
  // rounded corner bent into a curve on an end row. The bar now runs the row's
  // full height, and the card squares that corner while the cursor sits in it.
  test("the cursor bar meets the card's corner square on its first row", async ({ page }) => {
    await openPagesView(page)
    await createPageFromPagesView(page, 'Row one')
    await navigateToView(page, 'History')
    const grid = page.getByRole('grid')
    await expect(grid.locator('[data-history-item]').nth(2)).toBeVisible()
    const card = page.locator('[data-slot="scroll-area"]').filter({ has: grid })
    await grid.focus()
    // At rest the cursor sits on the first row unpainted, so the corner stays round.
    await expect(card).toHaveCSS('border-top-left-radius', '6px')
    await page.keyboard.press('Home')
    const row = grid.locator('.list-cursor')
    await expect(row).toHaveCount(1)
    const m = await row.evaluate((el) => {
      const bar = getComputedStyle(el, '::before')
      const c = el.closest('[data-slot="scroll-area"]') as HTMLElement
      return {
        content: bar.content,
        width: bar.width,
        top: bar.top,
        bottom: bar.bottom,
        rowTop: el.getBoundingClientRect().top,
        cardTop: c.getBoundingClientRect().top + parseFloat(getComputedStyle(c).borderTopWidth),
      }
    })
    // The row sits in the card's corner, so the corner would clip the bar.
    expect(Math.abs(m.rowTop - m.cardTop)).toBeLessThanOrEqual(FLUSH_TOLERANCE_PX)
    expect([m.content, m.width, m.top, m.bottom]).toEqual(['""', '2px', '0px', '0px'])
    await expect(card).toHaveCSS('border-top-left-radius', '0px')
    await expect(card).toHaveCSS('border-top-right-radius', '6px')
    // Off the end row, the corner is round again.
    await page.keyboard.press('ArrowDown')
    await expect(card).toHaveCSS('border-top-left-radius', '6px')
  })

  // A landscape phone's height leaves the list no room; it has a floor.
  test('the History list does not collapse on a landscape phone', async ({ page }) => {
    await openPagesView(page)
    await createPageFromPagesView(page, 'Row one')
    await navigateToView(page, 'History')
    const grid = page.getByRole('grid')
    await expect(grid).toBeVisible()
    await page.setViewportSize({ width: 844, height: 390 })
    expect(await grid.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true)
    expect(await grid.evaluate((el) => el.clientHeight)).toBeGreaterThanOrEqual(3 * TOUCH_TARGET_PX)
  })

  test('Tags rows sit flush and are touch-sized', async ({ page }) => {
    await navigateToView(page, 'Tags')
    await expectFlushTouchRows(page.locator('[data-slot="list-item"]'), 3)
  })

  test('a Trash row keeps both its actions inside it at the largest text size of Android', async ({
    page,
  }) => {
    await ipc(page, 'delete_block', { blockId: SEED_IDS.BLOCK_GS_1 })
    await navigateToView(page, 'Trash')
    const row = page.getByTestId('trash-item')
    await expect(row).toHaveCount(1)
    // As the web view does it: the text of every element twice as large, and nothing else.
    await row.evaluate((el) => {
      const all = [...el.querySelectorAll<HTMLElement>('*')]
      const sizes = all.map((child) => parseFloat(getComputedStyle(child).fontSize))
      for (const [i, child] of all.entries()) child.style.fontSize = `${(sizes[i] ?? 0) * 2}px`
    })
    const [end, restore, purge] = await Promise.all(
      [row, page.getByTestId('trash-restore-btn'), page.getByTestId('trash-purge-btn')].map((el) =>
        el.evaluate((node) => node.getBoundingClientRect().right),
      ),
    )
    expect(restore).toBeLessThanOrEqual(end ?? 0)
    expect(purge).toBeLessThanOrEqual(end ?? 0)
  })

  test('a list is one card, and its last row draws no divider against it', async ({ page }) => {
    await navigateToView(page, 'Tags')
    const rows = page.locator('[data-slot="list-item"]')
    await expect(rows.nth(2)).toBeVisible()
    const card = page.locator('[data-slot="scroll-area"]').filter({ has: rows.first() })
    await expect(card).toHaveCSS('border-top-width', '1px')
    await expect(card).toHaveCSS('border-top-left-radius', '6px')
    const divider = (el: Element) => getComputedStyle(el, '::after').content
    expect(await rows.first().evaluate(divider)).not.toBe('none')
    expect(await rows.last().evaluate(divider)).toBe('none')
  })
})
