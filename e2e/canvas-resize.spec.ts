// @real-backend
import type { Locator, Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  axeViolations,
  expect,
  ipc,
  openPage,
  reopenPage,
  settleBackend,
  test,
  waitForBoot,
} from './helpers'

/**
 * A single selected card is resized by its handles or by Alt+Shift and the arrow
 * keys, as one write and one undo step, never below its minimum or the height its text needs. A
 * card's size is its `canvas_rect`, which the real backend stores: each test reads it back after
 * leaving the page and returning.
 */

const SCOPE = { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL }
const BOARD = 'Resizable canvas board'
/** `MIN_CARD` in `sessions.ts`. */
const MIN_W = 80
const MIN_H = 40

/** Alpha at (0, 0), Beta at (400, 0) and Gamma at (0, 300), each 240 × 120, unless `cards` says. */
async function seedBoard(
  page: Page,
  cards: ReadonlyArray<readonly [content: string, rect: string]> = [
    ['Alpha card', '[0,0,240,120]'],
    ['Beta card', '[400,0,240,120]'],
    ['Gamma card', '[0,300,240,120]'],
  ],
): Promise<string[]> {
  const pageId = await ipc<string>(page, 'create_page_in_space', {
    parentId: null,
    content: BOARD,
    spaceId: SEED_IDS.SPACE_PERSONAL,
  })
  await ipc(page, 'set_property', {
    blockId: pageId,
    key: 'canvas',
    value: { value_text: 'true' },
  })
  const ids: string[] = []
  for (const [content, rect] of cards) {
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
  await settleBackend(page)
  return ids
}

const cards = (page: Page): Locator => page.getByTestId('canvas-card')
const card = (page: Page, content: string): Locator => cards(page).filter({ hasText: content })
const handles = (page: Page): Locator => page.getByTestId('canvas-resize-handle')
const handle = (page: Page, name: string): Locator =>
  handles(page).and(page.locator(`[data-handle="${name}"]`))

/** Where the canvas draws a card and how large its rect is, in world pixels. */
async function box(el: Locator): Promise<[x: number, y: number, w: number, h: number]> {
  return el.evaluate((node) => {
    const { style } = node as HTMLElement
    const [x = Number.NaN, y = Number.NaN] = [...style.transform.matchAll(/-?\d+(?:\.\d+)?/g)].map(
      Number,
    )
    return [x, y, Number.parseFloat(style.width), Number.parseFloat(style.minHeight)]
  })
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

/** How many times the backend has written a block's properties. */
async function propertyWrites(page: Page, blockId: string): Promise<number> {
  const history = await ipc<{ items: unknown[] }>(page, 'get_block_history', {
    blockId,
    opTypeFilter: 'set_property',
    cursor: null,
    limit: 100,
  })
  return history.items.length
}

/**
 * Drag handle `name` of the selected card `of` by (`dx`, `dy`) world pixels and let go. The board
 * opens fitted, so the camera's zoom is read from the card, whose rect is `w` world pixels wide.
 */
async function dragHandle(
  page: Page,
  of: Locator,
  name: string,
  dx: number,
  dy: number,
): Promise<void> {
  const [, , w] = await box(of)
  const cardBox = await of.boundingBox()
  const handleBox = await handle(page, name).boundingBox()
  if (cardBox === null || handleBox === null) throw new Error('no layout box')
  const k = cardBox.width / w
  const from = { x: handleBox.x + handleBox.width / 2, y: handleBox.y + handleBox.height / 2 }
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(from.x + (dx * k) / 2, from.y + (dy * k) / 2)
  await page.mouse.move(from.x + dx * k, from.y + dy * k)
  await page.mouse.up()
}

test.describe('Canvas cards: resize (#7214) @canvas @pages @editor', () => {
  test.beforeEach(async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await waitForBoot(page)
  })

  test('a corner drag resizes the card on the grid, and it keeps its size after leaving the page and returning', async ({
    page,
  }) => {
    const [alpha = '', beta = ''] = await seedBoard(page)
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(3)
    await card(page, 'Alpha card').click()
    await expect(handles(page)).toHaveCount(8)
    const written = await propertyWrites(page, alpha)

    await dragHandle(page, card(page, 'Alpha card'), 'se', 103, 58)
    // (343, 178) snaps to the 10 px grid; the top-left corner holds.
    await expect.poll(() => box(card(page, 'Alpha card'))).toEqual([0, 0, 340, 180])
    await expect(card(page, 'Alpha card')).toHaveAttribute('data-selected', '')

    await reopenPage(page, BOARD)
    await expect(cards(page)).toHaveCount(3)
    await expect.poll(() => box(card(page, 'Alpha card'))).toEqual([0, 0, 340, 180])
    expect(await storedRect(page, alpha)).toBe('[0,0,340,180]')
    // One gesture, one write; the card that was not resized has none.
    expect(await propertyWrites(page, alpha)).toBe(written + 1)
    expect(await storedRect(page, beta)).toBe('[400,0,240,120]')
  })

  test('Ctrl+Z puts a resized card back at its size', async ({ page }) => {
    const [alpha = ''] = await seedBoard(page)
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(3)
    await card(page, 'Alpha card').click()

    await dragHandle(page, card(page, 'Alpha card'), 'se', 100, 60)
    await expect.poll(() => storedRect(page, alpha)).toBe('[0,0,340,180]')

    await expect(page.getByTestId('canvas-viewport')).toBeFocused()
    await page.keyboard.press('Control+z')
    await expect.poll(() => box(card(page, 'Alpha card'))).toEqual([0, 0, 240, 120])

    await reopenPage(page, BOARD)
    await expect.poll(() => box(card(page, 'Alpha card'))).toEqual([0, 0, 240, 120])
    expect(await storedRect(page, alpha)).toBe('[0,0,240,120]')
  })

  test('Alt+Shift+Arrow resizes the selected card a grid step, a held key as one write', async ({
    page,
  }) => {
    const [, , gamma = ''] = await seedBoard(page)
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(3)
    await card(page, 'Gamma card').click()

    await page.keyboard.press('Alt+Shift+ArrowRight')
    await expect.poll(() => storedRect(page, gamma)).toBe('[0,300,250,120]')
    const written = await propertyWrites(page, gamma)

    // Three key-downs with no key-up between them: the key held and repeating.
    await page.keyboard.down('Alt')
    await page.keyboard.down('Shift')
    for (let i = 0; i < 3; i++) await page.keyboard.down('ArrowDown')
    await page.keyboard.up('ArrowDown')
    await page.keyboard.up('Shift')
    await page.keyboard.up('Alt')
    await expect.poll(() => box(card(page, 'Gamma card'))).toEqual([0, 300, 250, 150])
    await expect.poll(() => storedRect(page, gamma)).toBe('[0,300,250,150]')
    expect(await propertyWrites(page, gamma)).toBe(written + 1)

    await reopenPage(page, BOARD)
    await expect.poll(() => box(card(page, 'Gamma card'))).toEqual([0, 300, 250, 150])
  })

  test('a resize past the minimum width stops there, holding the opposite edge', async ({
    page,
  }) => {
    const [alpha = ''] = await seedBoard(page)
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(3)
    await card(page, 'Alpha card').click()

    await dragHandle(page, card(page, 'Alpha card'), 'w', 400, 0)
    await expect.poll(() => storedRect(page, alpha)).toBe(`[${240 - MIN_W},0,${MIN_W},120]`)

    await reopenPage(page, BOARD)
    await expect.poll(() => box(card(page, 'Alpha card'))).toEqual([240 - MIN_W, 0, MIN_W, 120])
  })

  test('a card shrunk from its top stops at the height its text needs, its bottom held', async ({
    page,
  }) => {
    const text = 'Tall card with enough words in it to wrap onto several lines at this width'
    const [tall = ''] = await seedBoard(page, [[text, '[0,0,240,300]']])
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(1)
    const el = card(page, 'Tall card')
    await el.click()
    // The text box and the card's border, as laid out: what the text needs.
    const need = await el.evaluate((node) => {
      const cardEl = node as HTMLElement
      const textBox = cardEl.firstElementChild as HTMLElement
      return textBox.offsetHeight + cardEl.offsetHeight - cardEl.clientHeight
    })
    // Several lines: taller than the minimum, so the text is what stops the drag.
    expect(need).toBeGreaterThan(MIN_H)

    await dragHandle(page, el, 'n', 0, 400)
    await expect.poll(() => storedRect(page, tall)).toBe(`[0,${300 - need},240,${need}]`)
    // The card is drawn exactly as tall as its rect: the text fits and is not cut.
    expect(await el.evaluate((node) => (node as HTMLElement).offsetHeight)).toBe(need)

    await reopenPage(page, BOARD)
    await expect.poll(() => box(card(page, 'Tall card'))).toEqual([0, 300 - need, 240, need])
  })

  test('a card narrowed until its text outgrows it keeps its height, its handles on the drawn edge, and widened back is as it was', async ({
    page,
  }) => {
    const text = 'Narrow card holding a sentence long enough to wrap'
    const [narrow = ''] = await seedBoard(page, [[text, '[0,0,240,100]']])
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(1)
    const el = card(page, 'Narrow card')
    await el.click()
    const drawnHeight = () => el.evaluate((node) => (node as HTMLElement).offsetHeight)
    await expect.poll(drawnHeight).toBe(100)

    // Eight steps narrower: the text wraps onto more lines and the card is drawn taller than its
    // rect, which keeps the height the user gave it.
    await page.keyboard.down('Alt')
    await page.keyboard.down('Shift')
    for (let i = 0; i < 8; i++) await page.keyboard.down('ArrowLeft')
    await page.keyboard.up('ArrowLeft')
    await expect.poll(() => storedRect(page, narrow)).toBe('[0,0,160,100]')
    await expect.poll(drawnHeight).toBeGreaterThan(100)
    // The bottom handle sits on the bottom edge as drawn, not the rect's.
    const centreY = async (target: Locator) => {
      const b = await target.boundingBox()
      if (b === null) throw new Error('no layout box')
      return Math.round(b.y + b.height / 2)
    }
    const bottom = async () => {
      const b = await el.boundingBox()
      if (b === null) throw new Error('no layout box')
      return Math.round(b.y + b.height)
    }
    // The handles follow the measured height, which lands a frame after the layout.
    const drawnBottom = await bottom()
    await expect.poll(() => centreY(handle(page, 's'))).toBe(drawnBottom)

    for (let i = 0; i < 8; i++) await page.keyboard.down('ArrowRight')
    await page.keyboard.up('ArrowRight')
    await page.keyboard.up('Shift')
    await page.keyboard.up('Alt')
    await expect.poll(() => storedRect(page, narrow)).toBe('[0,0,240,100]')
    await expect.poll(drawnHeight).toBe(100)

    await reopenPage(page, BOARD)
    await expect.poll(() => box(card(page, 'Narrow card'))).toEqual([0, 0, 240, 100])
  })

  test('the handles keep their screen size at any zoom, and step aside while the camera moves and zoomed far out', async ({
    page,
  }) => {
    await seedBoard(page)
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(3)
    await card(page, 'Alpha card').click()
    const width = async () => Math.round((await handle(page, 'se').boundingBox())?.width ?? 0)
    await expect.poll(width).toBe(10)

    // A middle-button drag on empty canvas pans: the handles hide until the button comes up.
    const corner = await page.getByTestId('canvas-viewport').boundingBox()
    if (corner === null) throw new Error('no layout box')
    await page.mouse.move(corner.x + 8, corner.y + 8)
    await page.mouse.down({ button: 'middle' })
    await page.mouse.move(corner.x + 40, corner.y + 40)
    await expect(handle(page, 'se')).toBeHidden()
    await page.mouse.up({ button: 'middle' })
    await expect(handle(page, 'se')).toBeVisible()

    // Each step is ×1.3: two in draw the card 1.69 times as large, and the handles no larger.
    const cardWidth = async () => (await card(page, 'Alpha card').boundingBox())?.width ?? 0
    const before = await cardWidth()
    await page.keyboard.press('+')
    await page.keyboard.press('+')
    await expect.poll(async () => Math.round(((await cardWidth()) / before) * 100) / 100).toBe(1.69)
    await expect.poll(width).toBe(10)

    // The board opened at 100 % or less: six steps out from there are under the far tier's 45 %,
    // where a card shows only its title.
    for (let i = 0; i < 6; i++) await page.keyboard.press('-')
    await expect(card(page, 'Alpha card').getByTestId('canvas-card-title')).toBeVisible()
    await expect(handles(page)).toHaveCount(0)
  })

  test('the canvas with a card’s handles shown passes axe', async ({ page }) => {
    await seedBoard(page)
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(3)
    await card(page, 'Alpha card').click()
    await expect(handles(page)).toHaveCount(8)
    await expect(handle(page, 'se')).toBeVisible()

    expect(await axeViolations(page, '[data-testid="canvas-view"]')).toEqual([])
  })
})
