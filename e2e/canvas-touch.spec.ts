import { devices, type Locator, type Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  axeViolations,
  centerOf,
  expect,
  expect44,
  fingerTap,
  holdStill,
  ipc,
  navigateMobile,
  openPage,
  openPageMobile,
  renderedFrame,
  reopenPage,
  test,
  TOUCH_HOLD_MS,
  waitForBoot,
  withTouch,
} from './helpers'

/**
 * A canvas under a finger. A tablet edits it: a tap selects a card, a drag moves
 * it, a drag on empty canvas pans, a hold then a drag draws a marquee, a hold on a card opens its
 * menu and a double tap its editor, or on empty canvas a new card. A phone views it: a drag pans wherever it starts, a tap
 * selects, a tap on a link follows it, and the selected card's toolbar offers only *Edit in Blocks
 * view*. Every touch is a real one, through Chromium's own input pipeline (`withTouch`). On the
 * mock: what differs here is the device, and the write a drag makes is the one
 * `canvas-move.spec.ts` shows on the real backend.
 */

const SCOPE = { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL }
const BOARD = 'Touch canvas board'
const iPhone13 = devices['iPhone 13']

interface Board {
  alpha: string
  beta: string
}

/** Alpha at (0, 0) above Beta at (0, 200), each 240 × 120: narrow enough to open at 100 % on a phone. */
async function seedBoard(page: Page): Promise<Board> {
  const pageId = await ipc<string>(page, 'create_page_in_space', {
    parentId: null,
    content: BOARD,
    spaceId: SEED_IDS.SPACE_PERSONAL,
  })
  await ipc(page, 'set_property', { blockId: pageId, key: 'canvas', value: { value_text: 'true' } })
  const ids: string[] = []
  for (const [content, rect] of [
    ['Alpha card', '[0,0,240,120]'],
    ['Beta card', '[0,200,240,120]'],
  ] as const) {
    const { id } = await ipc<{ id: string }>(page, 'create_block', {
      blockType: 'content',
      content,
      parentId: pageId,
      index: null,
      scope: SCOPE,
      blockId: null,
    })
    await ipc(page, 'set_property', {
      blockId: id,
      key: 'canvas_rect',
      value: { value_text: rect },
    })
    ids.push(id)
  }
  const [alpha = '', beta = ''] = ids
  return { alpha, beta }
}

const viewport = (page: Page): Locator => page.getByTestId('canvas-viewport')
const cards = (page: Page): Locator => page.getByTestId('canvas-card')
const card = (page: Page, content: string): Locator => cards(page).filter({ hasText: content })
const selectedCards = (page: Page): Locator => page.getByRole('treeitem', { selected: true })
const toolbar = (page: Page): Locator => page.getByTestId('canvas-toolbar')

/** Where the canvas draws a card, in world pixels. */
async function place(el: Locator): Promise<[x: number, y: number]> {
  const [x = Number.NaN, y = Number.NaN] = await el.evaluate((node) =>
    [...(node as HTMLElement).style.transform.matchAll(/-?\d+(?:\.\d+)?/g)].map(Number),
  )
  return [x, y]
}

/** Where a card is on screen, in whole pixels. */
async function onScreen(el: Locator): Promise<[x: number, y: number]> {
  const box = await el.boundingBox()
  if (box === null) throw new Error('no layout box')
  return [Math.round(box.x), Math.round(box.y)]
}

/** The `canvas_rect` the backend holds for a block. */
async function storedRect(page: Page, blockId: string): Promise<string | null> {
  const rows = await ipc<Record<string, Array<{ key: string; value_text: string | null }>>>(
    page,
    'get_batch_properties',
    { blockIds: [blockId] },
  )
  return rows[blockId]?.find((row) => row.key === 'canvas_rect')?.value_text ?? null
}

interface Point {
  x: number
  y: number
}

/** Put a finger down at `from`, hold it for `holdMs`, carry it to `to` and lift. */
async function fingerDrag(page: Page, from: Point, to: Point, holdMs = 0): Promise<void> {
  await withTouch(page, async (touch) => {
    await touch.start(from.x, from.y)
    if (holdMs > 0) await holdStill(page, holdMs)
    const steps = 8
    for (let i = 1; i <= steps; i++) {
      await touch.move(
        from.x + ((to.x - from.x) * i) / steps,
        from.y + ((to.y - from.y) * i) / steps,
      )
    }
    await renderedFrame(page)
    await touch.end()
  })
}

const by = (p: Point, dx: number, dy: number): Point => ({ x: p.x + dx, y: p.y + dy })

test.describe('Canvas on a tablet: a finger edits (#7214) @canvas @pages @mobile @editor', () => {
  // A tablet's width: the sidebar `openPage` goes through is there, and the pointer is coarse.
  test.use({ viewport: { width: 1024, height: 768 }, hasTouch: true })

  test.beforeEach(async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await waitForBoot(page)
  })

  test('a tap selects a card, and a drag moves it to where it still is after leaving the page and returning', async ({
    page,
  }) => {
    const { alpha, beta } = await seedBoard(page)
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(2)

    await fingerTap(page, card(page, 'Beta card'))
    await expect(selectedCards(page)).toHaveAccessibleName('Beta card')
    await expect(toolbar(page)).toBeVisible()
    expect(await axeViolations(page, '[data-testid="canvas-view"]')).toEqual([])

    const betaAt = await onScreen(card(page, 'Beta card'))
    const from = await centerOf(card(page, 'Alpha card'), 'Alpha')
    await fingerDrag(page, from, by(from, 303, -96))

    // (303, -96) snaps to the 10 px grid; the dragged card is the selection.
    await expect.poll(() => place(card(page, 'Alpha card'))).toEqual([300, -100])
    await expect(selectedCards(page)).toHaveAccessibleName('Alpha card')
    // The camera stayed: the finger was the card's.
    expect(await onScreen(card(page, 'Beta card'))).toEqual(betaAt)
    await expect.poll(() => storedRect(page, alpha)).toBe('[300,-100,240,120]')
    expect(await storedRect(page, beta)).toBe('[0,200,240,120]')

    await reopenPage(page, BOARD)
    await expect(cards(page)).toHaveCount(2)
    expect(await place(card(page, 'Alpha card'))).toEqual([300, -100])
  })

  test('a tap on +1 nested opens the outline at the card’s block', async ({ page }) => {
    const { alpha } = await seedBoard(page)
    await ipc(page, 'create_block', {
      blockType: 'content',
      content: 'Under alpha',
      parentId: alpha,
      index: null,
      scope: SCOPE,
      blockId: null,
    })
    await openPage(page, BOARD)

    await fingerTap(page, page.getByRole('button', { name: '+1 nested' }))

    await expect(viewport(page)).toHaveCount(0)
    await expect(page.getByText('Under alpha', { exact: true })).toBeVisible()
  })

  test('a drag on empty canvas pans, and a tap there clears the selection', async ({ page }) => {
    const { alpha } = await seedBoard(page)
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(2)
    await fingerTap(page, card(page, 'Alpha card'))
    await expect(selectedCards(page)).toHaveCount(1)

    const [x, y] = await onScreen(card(page, 'Alpha card'))
    const empty = by(await centerOf(card(page, 'Alpha card'), 'Alpha'), 300, 0)
    await fingerDrag(page, empty, by(empty, 80, 50))

    await expect.poll(() => onScreen(card(page, 'Alpha card'))).toEqual([x + 80, y + 50])
    expect(await place(card(page, 'Alpha card'))).toEqual([0, 0])
    expect(await storedRect(page, alpha)).toBe('[0,0,240,120]')
    await expect(selectedCards(page)).toHaveCount(1)

    await page.touchscreen.tap(empty.x, empty.y)
    await expect(selectedCards(page)).toHaveCount(0)
  })

  test('a hold then a drag draws a marquee, which selects the cards it touches and pans nothing', async ({
    page,
  }) => {
    await seedBoard(page)
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(2)
    const alphaAt = await onScreen(card(page, 'Alpha card'))
    const [a, b] = [
      await centerOf(card(page, 'Alpha card'), 'Alpha'),
      await centerOf(card(page, 'Beta card'), 'Beta'),
    ]

    // From left of and above Alpha to the middle of Beta.
    await fingerDrag(page, by(a, -200, -100), b, TOUCH_HOLD_MS)

    await expect(selectedCards(page)).toHaveCount(2)
    expect(await onScreen(card(page, 'Alpha card'))).toEqual(alphaAt)
    await expect(page.getByTestId('canvas-marquee')).toBeHidden()
  })

  test('a hold on a card opens its menu, which stays open to be used, and a double tap its editor', async ({
    page,
  }) => {
    const { alpha, beta } = await seedBoard(page)
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(2)

    const at = await centerOf(card(page, 'Alpha card'), 'Alpha')
    await fingerDrag(page, at, at, TOUCH_HOLD_MS)
    await expect(selectedCards(page)).toHaveAccessibleName('Alpha card')
    // The mouse events a browser sends after a tap would close it as it opened.
    await page.getByRole('button', { name: 'Edit text', exact: true }).tap()
    await expect(card(page, 'Alpha card')).toHaveAttribute('data-editing', '')
    await page.keyboard.press('Escape')
    await expect(card(page, 'Alpha card')).not.toHaveAttribute('data-editing')
    expect(await storedRect(page, alpha)).toBe('[0,0,240,120]')

    const second = await centerOf(card(page, 'Beta card'), 'Beta')
    await page.touchscreen.tap(second.x, second.y)
    await page.touchscreen.tap(second.x, second.y)
    await expect(card(page, 'Beta card')).toHaveAttribute('data-editing', '')
    await expect(page.getByTestId('block-editor')).toHaveAttribute('data-block-id', beta)
  })

  test('a double tap on empty canvas adds a card, which keeps the caret', async ({ page }) => {
    await seedBoard(page)
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(2)

    const { x, y } = await centerOf(viewport(page), 'canvas')
    await page.touchscreen.tap(x, y + 200)
    await page.touchscreen.tap(x, y + 200)
    // The mouse events a browser sends after a tap would take the focus, and a blank card with it.
    await expect(page.getByTestId('block-editor')).toBeVisible()
    await page.keyboard.type('Gamma card')
    await page.keyboard.press('Escape')

    await expect(cards(page)).toHaveCount(3)
    await expect(card(page, 'Gamma card')).toBeVisible()
  })

  for (const [what, text] of [
    ['a card', 'Beta card'],
    ['the caret in a card taller than what is left', `Beta card${'\nline'.repeat(24)}`],
  ] as const) {
    test(`${what} being edited stays in sight above the formatting bar as the keyboard comes up`, async ({
      page,
    }) => {
      const { beta } = await seedBoard(page)
      await ipc(page, 'edit_block', { blockId: beta, toText: text })
      await openPage(page, BOARD)
      await expect(cards(page)).toHaveCount(2)
      const edited = card(page, 'Beta card')
      const at = await edited.boundingBox()
      if (at === null) throw new Error('no layout box')
      // On its first line: the middle of the tall card is behind the canvas's foot.
      for (let i = 0; i < 2; i++) await page.touchscreen.tap(at.x + 40, at.y + 20)
      await expect(edited.locator('.ProseMirror')).toBeFocused()

      await page.keyboard.press('Control+End')
      await expect(page.getByTestId('formatting-toolbar')).toBeInViewport()

      // Android lowers the window's foot to the keyboard's top. At this height the canvas ends
      // under the bar.
      await page.setViewportSize({ width: 1024, height: 520 })
      const sight = (): Promise<{ top: number; bottom: number; bar: number; canvas: number }> =>
        page.evaluate((whole) => {
          const box = (selector: string): DOMRect =>
            (document.querySelector(selector) as Element).getBoundingClientRect()
          const caret = (getSelection() as Selection).getRangeAt(0).getBoundingClientRect()
          const { top, bottom } = whole ? box('[data-editing]') : caret
          return {
            top,
            bottom,
            bar: box('[data-testid="formatting-toolbar"]').top,
            canvas: box('[data-testid="canvas-viewport"]').top,
          }
        }, what === 'a card')
      await expect
        .poll(async () => {
          const { top, bottom, bar: foot, canvas } = await sight()
          return bottom > top && top >= canvas && bottom <= foot
        })
        .toBe(true)
    })
  }

  test('a selected card’s handles and dots each keep a 44 px area of their own, and Add card is offered', async ({
    page,
  }) => {
    await seedBoard(page)
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(2)
    await fingerTap(page, card(page, 'Alpha card'))
    await expect(selectedCards(page)).toHaveCount(1)

    for (const handle of ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']) {
      await expect44(page.locator(`[data-handle="${handle}"]`), `handle ${handle}`)
    }
    for (const side of ['top', 'right', 'bottom', 'left']) {
      await expect44(page.locator(`[data-dot-for][data-side="${side}"]`), `dot ${side}`)
    }
    await expect(page.getByRole('button', { name: 'Add card', exact: true })).toBeVisible()
  })

  test('a drag on a handle resizes the card, its handles in sight under the finger, and one on a side dot connects it', async ({
    page,
  }) => {
    const { alpha, beta } = await seedBoard(page)
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(2)
    await fingerTap(page, card(page, 'Alpha card'))
    await expect(selectedCards(page)).toHaveCount(1)

    const east = page.locator('[data-handle="e"]')
    const from = await centerOf(east, 'east handle')
    await withTouch(page, async (touch) => {
      await touch.start(from.x, from.y)
      for (let i = 1; i <= 6; i++) await touch.move(from.x + i * 10, from.y)
      // A camera that took this finger too would hide them, as it does while it moves.
      await expect(east).toBeVisible()
      await renderedFrame(page)
      await touch.end()
    })
    await expect.poll(() => storedRect(page, alpha)).toBe('[0,0,300,120]')
    expect(await place(card(page, 'Alpha card'))).toEqual([0, 0])

    const dot = page.locator(`[data-dot-for="${alpha}"][data-side="bottom"]`)
    await fingerDrag(
      page,
      await centerOf(dot, 'bottom dot'),
      await centerOf(card(page, 'Beta card'), 'Beta'),
    )
    await expect(page.getByTestId('canvas-edge')).toHaveAttribute('data-edge-target', beta)
  })
})

test.describe('Canvas on a phone: a finger views (#7214) @canvas @pages @mobile @editor', () => {
  test.use({
    viewport: iPhone13.viewport,
    hasTouch: iPhone13.hasTouch,
    isMobile: iPhone13.isMobile,
    deviceScaleFactor: iPhone13.deviceScaleFactor,
    userAgent: iPhone13.userAgent,
  })

  test.beforeEach(async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await waitForBoot(page)
  })

  test('a drag that starts on a card pans the canvas and moves no card', async ({ page }) => {
    const { alpha } = await seedBoard(page)
    await openPageMobile(page, BOARD)
    await expect(cards(page)).toHaveCount(2)
    const [alphaAt, betaAt] = [
      await onScreen(card(page, 'Alpha card')),
      await onScreen(card(page, 'Beta card')),
    ]

    const from = await centerOf(card(page, 'Alpha card'), 'Alpha')
    await fingerDrag(page, from, by(from, 40, 90))

    await expect
      .poll(() => onScreen(card(page, 'Alpha card')))
      .toEqual([alphaAt[0] + 40, alphaAt[1] + 90])
    expect(await onScreen(card(page, 'Beta card'))).toEqual([betaAt[0] + 40, betaAt[1] + 90])
    expect(await place(card(page, 'Alpha card'))).toEqual([0, 0])
    expect(await storedRect(page, alpha)).toBe('[0,0,240,120]')
    await expect(selectedCards(page)).toHaveCount(0)

    await navigateMobile(page, 'Tags')
    await expect(viewport(page)).toHaveCount(0)
    await openPageMobile(page, BOARD)
    await expect(cards(page)).toHaveCount(2)
    expect(await place(card(page, 'Alpha card'))).toEqual([0, 0])
  })

  test('a tap on +1 nested opens the outline at the card’s block', async ({ page }) => {
    const { alpha } = await seedBoard(page)
    await ipc(page, 'create_block', {
      blockType: 'content',
      content: 'Under alpha',
      parentId: alpha,
      index: null,
      scope: SCOPE,
      blockId: null,
    })
    await openPageMobile(page, BOARD)

    await fingerTap(page, page.getByRole('button', { name: '+1 nested' }))

    await expect(viewport(page)).toHaveCount(0)
    await expect(page.getByText('Under alpha', { exact: true })).toBeVisible()
  })

  test('a tap on a link in a card opens the linked page', async ({ page }) => {
    const { alpha } = await seedBoard(page)
    const target = await ipc<string>(page, 'create_page_in_space', {
      parentId: null,
      content: 'Touch link target',
      spaceId: SEED_IDS.SPACE_PERSONAL,
    })
    await ipc(page, 'edit_block', { blockId: alpha, toText: `Alpha card [[${target}]]` })
    await openPageMobile(page, BOARD)
    const link = card(page, 'Alpha card').getByTestId('block-link-chip')
    await expect(link).toHaveText('Touch link target')

    await fingerTap(page, link)

    await expect(viewport(page)).toHaveCount(0)
    await expect(page.locator('[aria-label="Page title"]')).toHaveText('Touch link target')
  })

  test('a tapped card’s toolbar offers only Edit in Blocks view, which opens the outline at its block', async ({
    page,
  }) => {
    const { alpha } = await seedBoard(page)
    await openPageMobile(page, BOARD)
    await expect(cards(page)).toHaveCount(2)

    await fingerTap(page, card(page, 'Alpha card'))
    await expect(selectedCards(page)).toHaveAccessibleName('Alpha card')
    await expect(toolbar(page).getByRole('button')).toHaveText(['Edit in Blocks view'])
    await expect(page.getByTestId('canvas-resize-handle')).toHaveCount(0)
    await expect(page.getByTestId('canvas-connect-dot')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Add card', exact: true })).toHaveCount(0)
    expect(await axeViolations(page, '[data-testid="canvas-view"]')).toEqual([])

    // A hold and a double tap are a tablet's: here they open nothing.
    const at = await centerOf(card(page, 'Beta card'), 'Beta')
    await fingerDrag(page, at, at, TOUCH_HOLD_MS)
    await page.touchscreen.tap(at.x, at.y)
    await page.touchscreen.tap(at.x, at.y)
    await expect(selectedCards(page)).toHaveAccessibleName('Beta card')
    await expect(toolbar(page).getByRole('button')).toHaveText(['Edit in Blocks view'])
    await expect(card(page, 'Beta card')).not.toHaveAttribute('data-editing')

    await fingerTap(page, card(page, 'Alpha card'))
    await toolbar(page).getByRole('button', { name: 'Edit in Blocks view', exact: true }).tap()

    await expect(viewport(page)).toHaveCount(0)
    await expect(page.getByTestId('block-editor')).toHaveAttribute('data-block-id', alpha)
    await expect(page.getByTestId('block-editor')).toBeInViewport()
  })
})
