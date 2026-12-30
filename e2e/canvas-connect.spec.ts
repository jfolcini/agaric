// @real-backend
import type { Locator, Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  axeViolations,
  expect,
  ipc,
  openPage,
  outlastUndoGroup,
  reopenPage,
  settleBackend,
  test,
  waitForBoot,
} from './helpers'

/**
 * A card's side dots draw connectors: dragging one onto another card stores
 * `canvas_edge_<target>` on the source, drawn as a curve with an arrow at the target. One runs
 * each way at most, so a drop on a card already connected selects that connector; a cancelled
 * drag or a drop on the source writes nothing (a drop on empty canvas adds a card:
 * `canvas-quick-create.spec.ts`), and a connector whose target is not a card of the canvas is not
 * drawn. The connector is a property the real backend stores: each test reads it back after
 * leaving the page and returning.
 */

const SCOPE = { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL }
const BOARD = 'Connected canvas board'

interface Board {
  pageId: string
  alpha: string
  beta: string
  gamma: string
}

async function createBlock(page: Page, parentId: string, content: string): Promise<string> {
  const { id } = await ipc<{ id: string }>(page, 'create_block', {
    blockType: 'content',
    content,
    parentId,
    index: null,
    scope: SCOPE,
    blockId: null,
  })
  return id
}

/** Alpha at (0, 0), Beta at (400, 0) and Gamma at (0, 300), each 240 × 120, with no connector. */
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
    const id = await createBlock(page, pageId, content)
    await ipc(page, 'set_property', {
      blockId: id,
      key: 'canvas_rect',
      value: { value_text: rect },
    })
    ids.push(id)
  }
  await settleBackend(page)
  const [alpha = '', beta = '', gamma = ''] = ids
  return { pageId, alpha, beta, gamma }
}

const viewport = (page: Page): Locator => page.getByTestId('canvas-viewport')
const cards = (page: Page): Locator => page.getByTestId('canvas-card')
const card = (page: Page, content: string): Locator => cards(page).filter({ hasText: content })
const edges = (page: Page): Locator => page.getByTestId('canvas-edge')
const dot = (page: Page, cardId: string, side: string): Locator =>
  page.locator(`[data-testid="canvas-connect-dot"][data-dot-for="${cardId}"][data-side="${side}"]`)

/** Every connector the canvas draws, as `source>target:ends`. */
async function drawnEdges(page: Page): Promise<string[]> {
  return edges(page).evaluateAll((els) =>
    els.map(
      (el) =>
        `${el.getAttribute('data-edge-source')}>${el.getAttribute('data-edge-target')}:${el.getAttribute('data-ends')}`,
    ),
  )
}

/** The `canvas_edge_*` values the backend holds for a block, by key. */
async function storedEdges(page: Page, blockId: string): Promise<Record<string, string | null>> {
  const rows = await ipc<Record<string, Array<{ key: string; value_text: string | null }>>>(
    page,
    'get_batch_properties',
    { blockIds: [blockId] },
  )
  return Object.fromEntries(
    (rows[blockId] ?? [])
      .filter((row) => row.key.startsWith('canvas_edge_'))
      .map((row) => [row.key, row.value_text]),
  )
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

async function layoutBox(el: Locator): Promise<{ x: number; y: number; w: number; h: number }> {
  const box = await el.boundingBox()
  if (box === null) throw new Error('no layout box')
  return { x: box.x, y: box.y, w: box.width, h: box.height }
}

async function centre(el: Locator): Promise<{ x: number; y: number }> {
  const b = await layoutBox(el)
  return { x: b.x + b.w / 2, y: b.y + b.h / 2 }
}

/** The screen gap between two boxes: 0 where they touch or overlap. */
function gap(
  a: { x: number; y: number; w: number; h: number },
  b: { x: number; y: number; w: number; h: number },
): number {
  const dx = Math.max(0, a.x - (b.x + b.w), b.x - (a.x + a.w))
  const dy = Math.max(0, a.y - (b.y + b.h), b.y - (a.y + a.h))
  return Math.hypot(dx, dy)
}

/** Hover the source card, then press its `side` dot, the button still down. */
async function pressDot(page: Page, from: Locator, fromId: string, side: string): Promise<void> {
  const start = await centre(from)
  await page.mouse.move(start.x, start.y)
  const at = await centre(dot(page, fromId, side))
  await page.mouse.move(at.x, at.y)
  await page.mouse.down()
}

/** Drag from the source card's `side` dot to (`x`, `y`) on screen, the button still down. */
async function dragDotTo(
  page: Page,
  from: Locator,
  fromId: string,
  side: string,
  to: { x: number; y: number },
): Promise<void> {
  await pressDot(page, from, fromId, side)
  await page.mouse.move(to.x, to.y, { steps: 4 })
}

/** Drag from Alpha's right dot onto Beta and let go. */
async function connectAlphaToBeta(page: Page, { alpha }: Board): Promise<void> {
  await dragDotTo(
    page,
    card(page, 'Alpha card'),
    alpha,
    'right',
    await centre(card(page, 'Beta card')),
  )
  await page.mouse.up()
}

test.describe('Canvas connectors: draw (#7214) @canvas @pages @editor', () => {
  test.beforeEach(async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await waitForBoot(page)
  })

  test('a drag from a card’s dot onto another card draws one connector with an arrow at the target, there after leaving the page and returning', async ({
    page,
  }) => {
    const board = await seedBoard(page)
    const { alpha, beta } = board
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(3)
    const written = await propertyWrites(page, alpha)

    await connectAlphaToBeta(page, board)
    await expect.poll(() => drawnEdges(page)).toEqual([`${alpha}>${beta}:end`])

    await reopenPage(page, BOARD)
    await expect(cards(page)).toHaveCount(3)
    await expect.poll(() => drawnEdges(page)).toEqual([`${alpha}>${beta}:end`])
    expect(await storedEdges(page, alpha)).toEqual({ [`canvas_edge_${beta}`]: '{}' })
    expect(await storedEdges(page, beta)).toEqual({})
    // One gesture, one write.
    expect(await propertyWrites(page, alpha)).toBe(written + 1)
    // The arrow's tip touches Beta, the card it points at, and not Alpha.
    const heads = edges(page).locator('[data-part="heads"]')
    expect(gap(await layoutBox(heads), await layoutBox(card(page, 'Beta card')))).toBe(0)
    expect(gap(await layoutBox(heads), await layoutBox(card(page, 'Alpha card')))).toBeGreaterThan(
      100,
    )
  })

  test('deleting the target hides the connector, and Ctrl+Z brings back the card and the connector', async ({
    page,
  }) => {
    const board = await seedBoard(page)
    const { alpha, beta } = board
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(3)
    await connectAlphaToBeta(page, board)
    await expect.poll(() => drawnEdges(page)).toEqual([`${alpha}>${beta}:end`])
    await expect.poll(() => storedEdges(page, alpha)).toEqual({ [`canvas_edge_${beta}`]: '{}' })
    // The delete is an undo step of its own, not one with the connect.
    await outlastUndoGroup(page)

    await card(page, 'Beta card').click()
    await page.keyboard.press('Delete')
    await expect(cards(page)).toHaveText(['Alpha card', 'Gamma card'])
    await expect(edges(page)).toHaveCount(0)
    // Deleting a card writes nothing to the cards that point at it.
    expect(await storedEdges(page, alpha)).toEqual({ [`canvas_edge_${beta}`]: '{}' })

    await expect(viewport(page)).toBeFocused()
    await page.keyboard.press('Control+z')
    await expect(cards(page)).toHaveCount(3)
    await expect.poll(() => drawnEdges(page)).toEqual([`${alpha}>${beta}:end`])

    await reopenPage(page, BOARD)
    await expect(cards(page)).toHaveCount(3)
    await expect.poll(() => drawnEdges(page)).toEqual([`${alpha}>${beta}:end`])
  })

  test('a drop onto a target already connected selects that connector and writes nothing, and the way back is a connector of its own', async ({
    page,
  }) => {
    const board = await seedBoard(page)
    const { alpha, beta } = board
    // Styled, so a drop that wrote a fresh connector would show in the stored value.
    await ipc(page, 'set_canvas_properties', {
      writes: [{ blockId: alpha, key: `canvas_edge_${beta}`, value: '{"line":"dashed"}' }],
    })
    await settleBackend(page)
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(3)
    await expect.poll(() => drawnEdges(page)).toEqual([`${alpha}>${beta}:end`])
    const written = await propertyWrites(page, alpha)

    await connectAlphaToBeta(page, board)
    await expect(page.getByTestId('canvas-connect-preview')).toBeHidden()
    await expect.poll(() => drawnEdges(page)).toEqual([`${alpha}>${beta}:end`])
    await expect(edges(page)).toHaveAttribute('data-selected', '')

    await dragDotTo(
      page,
      card(page, 'Beta card'),
      beta,
      'left',
      await centre(card(page, 'Alpha card')),
    )
    await page.mouse.up()
    await expect.poll(() => storedEdges(page, beta)).toEqual({ [`canvas_edge_${alpha}`]: '{}' })

    await reopenPage(page, BOARD)
    await expect
      .poll(async () => (await drawnEdges(page)).toSorted())
      .toEqual([`${alpha}>${beta}:end`, `${beta}>${alpha}:end`].toSorted())
    expect(await storedEdges(page, alpha)).toEqual({
      [`canvas_edge_${beta}`]: '{"line":"dashed"}',
    })
    expect(await propertyWrites(page, alpha)).toBe(written)
  })

  test('Ctrl+Z after a connect removes the connector, gone after leaving the page and returning', async ({
    page,
  }) => {
    const board = await seedBoard(page)
    const { alpha, beta } = board
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(3)
    await connectAlphaToBeta(page, board)
    await expect.poll(() => storedEdges(page, alpha)).toEqual({ [`canvas_edge_${beta}`]: '{}' })

    await expect(viewport(page)).toBeFocused()
    await page.keyboard.press('Control+z')
    await expect(edges(page)).toHaveCount(0)
    await expect.poll(() => storedEdges(page, alpha)).toEqual({})

    await reopenPage(page, BOARD)
    await expect(cards(page)).toHaveCount(3)
    await expect(edges(page)).toHaveCount(0)
  })

  test('moving a card rewrites only its rect, not its connectors, live or dangling', async ({
    page,
  }) => {
    const { pageId, alpha, beta } = await seedBoard(page)
    const trashed = await createBlock(page, pageId, 'Trashed card')
    await ipc(page, 'delete_block', { blockId: trashed })
    // Spaced and with a member this build does not know: a rewrite would normalise them.
    const live = '{ "line": "dashed", "wobble": 3 }'
    const dangling = '{ "ends": "both" }'
    await ipc(page, 'set_canvas_properties', {
      writes: [
        { blockId: alpha, key: `canvas_edge_${beta}`, value: live },
        { blockId: alpha, key: `canvas_edge_${trashed}`, value: dangling },
      ],
    })
    await settleBackend(page)
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(3)
    await expect.poll(() => drawnEdges(page)).toEqual([`${alpha}>${beta}:end`])
    const written = await propertyWrites(page, alpha)

    const from = await centre(card(page, 'Alpha card'))
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    await page.mouse.move(from.x, from.y + 60, { steps: 4 })
    await page.mouse.up()
    await expect.poll(() => propertyWrites(page, alpha)).toBe(written + 1)

    await reopenPage(page, BOARD)
    await expect(cards(page)).toHaveCount(3)
    expect(await storedEdges(page, alpha)).toEqual({
      [`canvas_edge_${beta}`]: live,
      [`canvas_edge_${trashed}`]: dangling,
    })
    expect(await propertyWrites(page, alpha)).toBe(written + 1)
  })

  test('a connector from a card its text makes taller than its rect starts at the card’s drawn bottom, near and zoomed far out', async ({
    page,
  }) => {
    const { pageId } = await seedBoard(page)
    const long = Array.from({ length: 12 }, (_, i) => `word${i} of a long card`).join(' ')
    const tall = await createBlock(page, pageId, `Tall card ${long}`)
    const low = await createBlock(page, pageId, 'Low card')
    await ipc(page, 'set_canvas_properties', {
      writes: [
        { blockId: tall, key: 'canvas_rect', value: '[800,0,240,120]' },
        { blockId: low, key: 'canvas_rect', value: '[800,600,240,120]' },
        { blockId: tall, key: `canvas_edge_${low}`, value: '{}' },
      ],
    })
    await settleBackend(page)
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(5)
    const line = edges(page).locator('[data-part="line"]')
    const tallCard = card(page, 'Tall card')
    const bottom = async (el: Locator): Promise<number> => {
      const b = await layoutBox(el)
      return b.y + b.h
    }
    // The path's geometry: Playwright's box of an SVG shape pads it for a stroke's miter.
    const lineTop = (): Promise<number> => line.evaluate((el) => el.getBoundingClientRect().top)
    // Near, the card grows to show its text, well past its rect.
    await expect(tallCard.getByTestId('canvas-card-title')).toHaveCount(0)
    const rectBottom = (await layoutBox(tallCard)).y + 120 * ((await layoutBox(tallCard)).w / 240)
    expect(await bottom(tallCard)).toBeGreaterThan(rectBottom + 50)
    await expect
      .poll(async () => (await lineTop()) - (await bottom(tallCard)))
      .toBeGreaterThanOrEqual(-0.5)

    // Far, the card shows a title only, and keeps the height its connector is drawn to.
    await viewport(page).focus()
    for (let i = 0; i < 6; i++) await page.keyboard.press('-')
    await expect(tallCard.getByTestId('canvas-card-title')).toBeVisible()
    await expect
      .poll(async () => Math.abs((await lineTop()) - (await bottom(tallCard))))
      .toBeLessThanOrEqual(0.5)
  })

  test('Esc mid-connect, or a drop on the source, writes nothing', async ({ page }) => {
    const board = await seedBoard(page)
    const { alpha } = board
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(3)
    const written = await propertyWrites(page, alpha)

    await dragDotTo(
      page,
      card(page, 'Alpha card'),
      alpha,
      'right',
      await centre(card(page, 'Beta card')),
    )
    // Over Beta the preview snaps to it and Beta is marked as the target, dashed, unlike the
    // selection's solid ring.
    await expect(page.getByTestId('canvas-connect-target')).toBeVisible()
    await expect(page.getByTestId('canvas-connect-target')).toHaveCSS('outline-style', 'dashed')
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('canvas-connect-preview')).toBeHidden()
    await page.mouse.up()

    // On Alpha, off the line straight up from its bottom dot, so the preview has a width.
    const source = await layoutBox(card(page, 'Alpha card'))
    await dragDotTo(page, card(page, 'Alpha card'), alpha, 'bottom', {
      x: source.x + source.w / 4,
      y: source.y + source.h / 2,
    })
    await expect(page.getByTestId('canvas-connect-preview')).toBeVisible()
    await expect(page.getByTestId('canvas-connect-target')).toBeHidden()
    await page.mouse.up()
    await expect(edges(page)).toHaveCount(0)

    await reopenPage(page, BOARD)
    await expect(cards(page)).toHaveCount(3)
    await expect(edges(page)).toHaveCount(0)
    expect(await storedEdges(page, alpha)).toEqual({})
    expect(await propertyWrites(page, alpha)).toBe(written)
  })

  test('a connector follows its target while the target is dragged', async ({ page }) => {
    const board = await seedBoard(page)
    const { alpha, beta } = board
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(3)
    await connectAlphaToBeta(page, board)
    await expect.poll(() => drawnEdges(page)).toEqual([`${alpha}>${beta}:end`])
    const heads = edges(page).locator('[data-part="heads"]')
    const before = await layoutBox(heads)

    // Beta dragged down, the button still down: the arrow moves with it.
    const from = await centre(card(page, 'Beta card'))
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    await page.mouse.move(from.x, from.y + 100, { steps: 4 })
    await expect.poll(async () => (await layoutBox(heads)).y).toBeGreaterThan(before.y + 50)
    expect(gap(await layoutBox(heads), await layoutBox(card(page, 'Beta card')))).toBe(0)
    await page.mouse.up()
  })

  test('a connector whose target is nested under a card or in the Trash is not drawn', async ({
    page,
  }) => {
    const { pageId, alpha, beta, gamma } = await seedBoard(page)
    const nested = await createBlock(page, beta, 'Nested under Beta')
    const trashed = await createBlock(page, pageId, 'Trashed card')
    await ipc(page, 'delete_block', { blockId: trashed })
    await ipc(page, 'set_canvas_properties', {
      writes: [nested, trashed, gamma].map((target) => ({
        blockId: alpha,
        key: `canvas_edge_${target}`,
        value: '{}',
      })),
    })
    await settleBackend(page)

    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(3)
    // Alpha → Gamma, whose target is a card, is the one drawn.
    await expect.poll(() => drawnEdges(page)).toEqual([`${alpha}>${gamma}:end`])
  })

  test('the dots sit outside the card, clear of its resize handles, and the pointer can reach them', async ({
    page,
  }) => {
    const { alpha } = await seedBoard(page)
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(3)
    await card(page, 'Alpha card').click()
    await expect(page.getByTestId('canvas-resize-handle')).toHaveCount(8)
    const dots = page.locator(`[data-testid="canvas-connect-dot"][data-dot-for="${alpha}"]`)
    await expect(dots).toHaveCount(4)

    const cardBox = await layoutBox(card(page, 'Alpha card'))
    const handleBoxes = await Promise.all(
      (await page.getByTestId('canvas-resize-handle').all()).map(layoutBox),
    )
    for (const d of await dots.all()) {
      const dotBox = await layoutBox(d)
      expect(gap(dotBox, cardBox)).toBeGreaterThan(0)
      expect(Math.min(...handleBoxes.map((h) => gap(dotBox, h)))).toBeGreaterThanOrEqual(8)
    }

    // Unselected and hovered, Beta shows its dots; moving onto one keeps them.
    await viewport(page).click({ position: { x: 8, y: 8 } })
    const beta = await centre(card(page, 'Beta card'))
    await page.mouse.move(beta.x, beta.y)
    const betaDots = page.getByTestId('canvas-connect-dot')
    await expect(betaDots).toHaveCount(4)
    const right = await centre(betaDots.and(page.locator('[data-side="right"]')))
    await page.mouse.move(right.x, right.y, { steps: 6 })
    await expect(betaDots).toHaveCount(4)
  })

  test('the canvas with a connector and a card’s dots shown passes axe', async ({ page }) => {
    const board = await seedBoard(page)
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(3)
    await connectAlphaToBeta(page, board)
    await expect(edges(page)).toHaveCount(1)
    await card(page, 'Gamma card').click()
    await expect(page.getByTestId('canvas-connect-dot').first()).toBeVisible()

    expect(await axeViolations(page, '[data-testid="canvas-view"]')).toEqual([])
  })
})
