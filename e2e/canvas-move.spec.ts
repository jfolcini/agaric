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
 * #7214 slice 2b — the cards of a canvas page are selected, moved and deleted: a drag or the
 * arrow keys move the selection as one write and one undo step, Esc mid-drag puts it back, and
 * Delete sends the selected cards to the Trash. Where a card sits is its `canvas_rect`, which the
 * real backend stores: each test reads it back after leaving the page and returning.
 */

const SCOPE = { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL }
const BOARD = 'Movable canvas board'

interface Board {
  alpha: string
  beta: string
  gamma: string
}

/** Alpha at (0, 0), Beta at (400, 0) and Gamma at (0, 300), each 240 × 120. */
async function seedBoard(page: Page): Promise<Board> {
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
  for (const [content, rect] of [
    ['Alpha card', '[0,0,240,120]'],
    ['Beta card', '[400,0,240,120]'],
    ['Gamma card', '[0,300,240,120]'],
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
  await settleBackend(page)
  const [alpha = '', beta = '', gamma = ''] = ids
  return { alpha, beta, gamma }
}

const viewport = (page: Page): Locator => page.getByTestId('canvas-viewport')
const cards = (page: Page): Locator => page.getByTestId('canvas-card')
const card = (page: Page, content: string): Locator => cards(page).filter({ hasText: content })

/** Where the canvas draws a card, in world pixels. */
async function place(el: Locator): Promise<[x: number, y: number]> {
  const [x = Number.NaN, y = Number.NaN] = await el.evaluate((node) =>
    [...(node as HTMLElement).style.transform.matchAll(/-?\d+(?:\.\d+)?/g)].map(Number),
  )
  return [x, y]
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

async function centre(el: Locator): Promise<{ x: number; y: number }> {
  const box = await el.boundingBox()
  if (box === null) throw new Error('no layout box')
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

/**
 * Press on card `el` and drag it by (`dx`, `dy`) world pixels, the button still down. The board
 * opens fitted, so the camera's zoom is read from the card: it is 240 world pixels wide.
 */
async function dragBy(page: Page, el: Locator, dx: number, dy: number): Promise<void> {
  const box = await el.boundingBox()
  if (box === null) throw new Error('no layout box')
  const k = box.width / 240
  const from = await centre(el)
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(from.x + (dx * k) / 2, from.y + (dy * k) / 2)
  await page.mouse.move(from.x + dx * k, from.y + dy * k)
}

test.describe('Canvas cards: select, move, delete (#7214) @canvas @pages @editor', () => {
  test.beforeEach(async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await waitForBoot(page)
  })

  test('a dragged card lands on the grid and is there after leaving the page and returning', async ({
    page,
  }) => {
    const { alpha, beta } = await seedBoard(page)
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(3)
    const written = await propertyWrites(page, alpha)

    await dragBy(page, card(page, 'Alpha card'), 203, 96)
    await page.mouse.up()
    // (203, 96) snaps to the 10 px grid.
    await expect.poll(() => place(card(page, 'Alpha card'))).toEqual([200, 100])
    await expect(card(page, 'Alpha card')).toHaveAttribute('data-selected', '')

    await reopenPage(page, BOARD)
    await expect(cards(page)).toHaveCount(3)
    await expect.poll(() => place(card(page, 'Alpha card'))).toEqual([200, 100])
    expect(await storedRect(page, alpha)).toBe('[200,100,240,120]')
    // One gesture, one write; the card that was not dragged has none.
    expect(await propertyWrites(page, alpha)).toBe(written + 1)
    expect(await storedRect(page, beta)).toBe('[400,0,240,120]')
  })

  test('Ctrl+Z puts a dragged card back', async ({ page }) => {
    const { alpha } = await seedBoard(page)
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(3)

    await dragBy(page, card(page, 'Alpha card'), 200, 100)
    await page.mouse.up()
    await expect.poll(() => place(card(page, 'Alpha card'))).toEqual([200, 100])
    await expect.poll(() => storedRect(page, alpha)).toBe('[200,100,240,120]')

    await expect(viewport(page)).toBeFocused()
    await page.keyboard.press('Control+z')
    await expect.poll(() => place(card(page, 'Alpha card'))).toEqual([0, 0])

    await reopenPage(page, BOARD)
    await expect.poll(() => place(card(page, 'Alpha card'))).toEqual([0, 0])
    expect(await storedRect(page, alpha)).toBe('[0,0,240,120]')
  })

  test('dragging one of two selected cards moves both, as one undo step', async ({ page }) => {
    const { alpha, beta } = await seedBoard(page)
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(3)

    await card(page, 'Alpha card').click()
    await card(page, 'Beta card').click({ modifiers: ['Shift'] })
    await expect(cards(page).and(page.locator('[data-selected]'))).toHaveText([
      'Alpha card',
      'Beta card',
    ])

    await dragBy(page, card(page, 'Beta card'), 50, 150)
    await page.mouse.up()
    await expect.poll(() => place(card(page, 'Beta card'))).toEqual([450, 150])
    await expect.poll(() => place(card(page, 'Alpha card'))).toEqual([50, 150])
    await expect.poll(() => storedRect(page, alpha)).toBe('[50,150,240,120]')
    expect(await storedRect(page, beta)).toBe('[450,150,240,120]')

    await page.keyboard.press('Control+z')
    await expect.poll(() => place(card(page, 'Alpha card'))).toEqual([0, 0])
    await expect.poll(() => place(card(page, 'Beta card'))).toEqual([400, 0])
  })

  test('Esc mid-drag puts the card back and writes nothing', async ({ page }) => {
    const { alpha } = await seedBoard(page)
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(3)
    const written = await propertyWrites(page, alpha)

    await dragBy(page, card(page, 'Alpha card'), 200, 100)
    // The card follows the pointer before the button comes up.
    await expect.poll(() => place(card(page, 'Alpha card'))).toEqual([200, 100])
    await page.keyboard.press('Escape')
    await expect.poll(() => place(card(page, 'Alpha card'))).toEqual([0, 0])
    await page.mouse.up()
    await expect.poll(() => place(card(page, 'Alpha card'))).toEqual([0, 0])

    await reopenPage(page, BOARD)
    await expect.poll(() => place(card(page, 'Alpha card'))).toEqual([0, 0])
    expect(await storedRect(page, alpha)).toBe('[0,0,240,120]')
    expect(await propertyWrites(page, alpha)).toBe(written)
  })

  test('the arrow keys nudge the selected card, a held key as one undo step', async ({ page }) => {
    const { gamma } = await seedBoard(page)
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(3)

    await card(page, 'Gamma card').click()
    await page.keyboard.press('Shift+ArrowRight')
    await expect.poll(() => place(card(page, 'Gamma card'))).toEqual([50, 300])
    await expect.poll(() => storedRect(page, gamma)).toBe('[50,300,240,120]')
    const written = await propertyWrites(page, gamma)

    // Three key-downs with no key-up between them: the key held and repeating.
    for (let i = 0; i < 3; i++) await page.keyboard.down('ArrowDown')
    await page.keyboard.up('ArrowDown')
    await expect.poll(() => place(card(page, 'Gamma card'))).toEqual([50, 330])
    await expect.poll(() => storedRect(page, gamma)).toBe('[50,330,240,120]')
    expect(await propertyWrites(page, gamma)).toBe(written + 1)

    await reopenPage(page, BOARD)
    await expect.poll(() => place(card(page, 'Gamma card'))).toEqual([50, 330])
  })

  test('a held arrow key is undone by one Ctrl+Z', async ({ page }) => {
    const { gamma } = await seedBoard(page)
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(3)

    await card(page, 'Gamma card').click()
    for (let i = 0; i < 3; i++) await page.keyboard.down('ArrowDown')
    await page.keyboard.up('ArrowDown')
    await expect.poll(() => storedRect(page, gamma)).toBe('[0,330,240,120]')

    await page.keyboard.press('Control+z')
    await expect.poll(() => place(card(page, 'Gamma card'))).toEqual([0, 300])
    await expect.poll(() => storedRect(page, gamma)).toBe('[0,300,240,120]')
  })

  test('a marquee selects the cards it touches, and Delete sends them to the Trash', async ({
    page,
  }) => {
    await seedBoard(page)
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(3)

    // From above and left of Alpha to the middle of Beta: Gamma, below, is not touched.
    const from = await centre(card(page, 'Alpha card'))
    const to = await centre(card(page, 'Beta card'))
    await page.mouse.move(from.x - 160, from.y - 100)
    await page.mouse.down()
    await page.mouse.move(to.x - 100, to.y)
    await page.mouse.move(to.x, to.y)
    await expect(page.getByTestId('canvas-marquee')).toBeVisible()
    await page.mouse.up()
    await expect(page.getByTestId('canvas-marquee')).toBeHidden()
    await expect(cards(page).and(page.locator('[data-selected]'))).toHaveText([
      'Alpha card',
      'Beta card',
    ])

    await page.keyboard.press('Delete')
    await expect(cards(page)).toHaveText(['Gamma card'])
    await expect(page.locator('[data-selected]')).toHaveCount(0)

    await reopenPage(page, BOARD)
    await expect(cards(page)).toHaveText(['Gamma card'])
    const trashed = await ipc<{ items: Array<{ content: string | null }> }>(page, 'list_trash', {
      cursor: null,
      limit: 100,
      scope: SCOPE,
      includeEmpty: false,
    })
    const contents = trashed.items.map((row) => row.content)
    expect(contents).toHaveLength(2)
    expect(contents).toEqual(expect.arrayContaining(['Alpha card', 'Beta card']))
  })

  test('Ctrl+A selects every card, a click on empty canvas none, and Ctrl+click toggles one', async ({
    page,
  }) => {
    await seedBoard(page)
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(3)
    const selected = cards(page).and(page.locator('[data-selected]'))

    await viewport(page).focus()
    await page.keyboard.press('Control+a')
    await expect(selected).toHaveText(['Alpha card', 'Beta card', 'Gamma card'])

    await card(page, 'Beta card').click({ modifiers: ['Control'] })
    await expect(selected).toHaveText(['Alpha card', 'Gamma card'])

    await page.keyboard.press('Escape')
    await expect(selected).toHaveCount(0)

    await card(page, 'Gamma card').click()
    await expect(selected).toHaveText(['Gamma card'])
    // The fitted board leaves a margin: the viewport's corner is empty canvas.
    await viewport(page).click({ position: { x: 8, y: 8 } })
    await expect(selected).toHaveCount(0)
  })

  test('the canvas with a card selected passes axe', async ({ page }) => {
    await seedBoard(page)
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(3)
    await card(page, 'Alpha card').click()
    await expect(card(page, 'Alpha card')).toHaveAttribute('data-selected', '')

    expect(await axeViolations(page, '[data-testid="canvas-view"]')).toEqual([])
  })
})
