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
 * #7214 slice 8 — a card connected from another is added in one move: a click on the card's side
 * dot puts it at a free spot on that side, a drag from the dot onto empty canvas puts it at the
 * drop, and Alt with an arrow key is the click's keyboard twin. The card takes the shape, colour
 * and stored size of the card it came from and opens for editing; the card and its connector are
 * one Ctrl+Z, and a card left blank goes with its connector. Both are what the real backend stores:
 * each test reads them back after leaving the page and returning.
 */

const SCOPE = { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL }
const BOARD = 'Branching canvas board'

/** Alpha at (0, 0) and Beta at (700, 300), each 240 × 120: Alpha's four sides are clear. */
const BOARD_CARDS = [
  ['Alpha card', '[0,0,240,120]'],
  ['Beta card', '[700,300,240,120]'],
] as const

async function seedBoard(
  page: Page,
  cards: ReadonlyArray<readonly [content: string, rect: string]> = BOARD_CARDS,
): Promise<{ pageId: string; alpha: string }> {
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
  return { pageId, alpha: ids[0] ?? '' }
}

const viewport = (page: Page): Locator => page.getByTestId('canvas-viewport')
const cards = (page: Page): Locator => page.getByTestId('canvas-card')
const card = (page: Page, content: string): Locator => cards(page).filter({ hasText: content })
const editor = (page: Page): Locator => cards(page).locator('.ProseMirror')
const dot = (page: Page, cardId: string, side: string): Locator =>
  page.locator(`[data-testid="canvas-connect-dot"][data-dot-for="${cardId}"][data-side="${side}"]`)

/** The editor is open, focused, and done taking the focus (see `canvas-edit.spec.ts`). */
async function editing(page: Page): Promise<void> {
  await expect(editor(page)).toBeFocused()
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 20)))
}

/** Where the canvas draws a card, in world pixels. */
async function place(el: Locator): Promise<[x: number, y: number]> {
  const [x = Number.NaN, y = Number.NaN] = await el.evaluate((node) =>
    [...(node as HTMLElement).style.transform.matchAll(/-?\d+(?:\.\d+)?/g)].map(Number),
  )
  return [x, y]
}

/** The id of the card showing `content`. */
const idOf = async (page: Page, content: string): Promise<string> =>
  (await card(page, content).getAttribute('data-card-id')) ?? ''

/** Every connector the canvas draws, as `source>target`. */
async function drawnEdges(page: Page): Promise<string[]> {
  return page
    .getByTestId('canvas-edge')
    .evaluateAll((els) =>
      els.map(
        (el) => `${el.getAttribute('data-edge-source')}>${el.getAttribute('data-edge-target')}`,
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

/** The `canvas_*` text property `key` the backend holds for a block, or null. */
async function stored(page: Page, blockId: string, key: string): Promise<string | null> {
  const rows = await ipc<Record<string, Array<{ key: string; value_text: string | null }>>>(
    page,
    'get_batch_properties',
    { blockIds: [blockId] },
  )
  return rows[blockId]?.find((row) => row.key === key)?.value_text ?? null
}

/** The text the backend holds for each block of the page, in sibling order. */
async function storedBlocks(page: Page, pageId: string): Promise<Array<string | null>> {
  const { blocks } = await ipc<{ blocks: Array<{ content: string | null }> }>(
    page,
    'load_page_subtree',
    { rootBlockId: pageId, scope: SCOPE },
  )
  return blocks.map((block) => block.content)
}

/** Select Alpha and click its `side` dot. */
async function clickAlphaDot(page: Page, alpha: string, side: string): Promise<void> {
  await card(page, 'Alpha card').click()
  await dot(page, alpha, side).click()
}

/** Type `text` into the new card and leave it; resolves its id once the backend holds the text. */
async function fill(page: Page, pageId: string, text: string): Promise<string> {
  await editing(page)
  await page.keyboard.type(text)
  await page.keyboard.press('Escape')
  await expect(editor(page)).toHaveCount(0)
  await expect.poll(() => storedBlocks(page, pageId)).toEqual(['Alpha card', 'Beta card', text])
  return idOf(page, text)
}

/** The new card's place and its one connector, from Alpha, there after leaving and returning. */
async function expectConnected(
  page: Page,
  alpha: string,
  text: string,
  at: [number, number],
): Promise<void> {
  const id = await idOf(page, text)
  await expect.poll(() => drawnEdges(page)).toEqual([`${alpha}>${id}`])
  await reopenPage(page, BOARD)
  await expect(cards(page)).toHaveCount(3)
  await expect.poll(() => place(card(page, text))).toEqual(at)
  await expect.poll(() => drawnEdges(page)).toEqual([`${alpha}>${id}`])
  expect(await storedEdges(page, alpha)).toEqual({ [`canvas_edge_${id}`]: '{}' })
  expect(await storedEdges(page, id)).toEqual({})
}

test.describe('Canvas cards: quick-create connected cards (#7214) @canvas @pages @editor', () => {
  test.beforeEach(async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await waitForBoot(page)
  })

  test('a click on a selected card’s right dot adds a card right of it, connected from it, there after leaving the page and returning', async ({
    page,
  }) => {
    const { pageId, alpha } = await seedBoard(page)
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(2)

    await clickAlphaDot(page, alpha, 'right')
    await fill(page, pageId, 'Next')
    await expect(card(page, 'Next')).toHaveAttribute('data-selected', '')

    // One gap right of Alpha, level with it.
    await expectConnected(page, alpha, 'Next', [320, 0])
    expect(await axeViolations(page, '[data-testid="canvas-view"]')).toEqual([])
  })

  test('a drag from a dot onto empty canvas adds a connected card centred on the drop', async ({
    page,
  }) => {
    const { pageId, alpha } = await seedBoard(page)
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(2)
    const box = await card(page, 'Alpha card').boundingBox()
    if (box === null) throw new Error('no layout box')
    // The board opens fitted: the zoom is Alpha's drawn width over its world width.
    const k = box.width / 240

    await card(page, 'Alpha card').hover()
    const from = await dot(page, alpha, 'bottom').boundingBox()
    if (from === null) throw new Error('no dot box')
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
    await page.mouse.down()
    // World (120, 360), 300 px under Alpha's centre: empty canvas.
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + 300 * k, { steps: 6 })
    await page.mouse.up()
    await fill(page, pageId, 'Dropped')

    await expectConnected(page, alpha, 'Dropped', [0, 300])
  })

  test('Alt+ArrowDown on a selected card adds a connected card below it', async ({ page }) => {
    const { pageId, alpha } = await seedBoard(page)
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(2)

    await card(page, 'Alpha card').click()
    await expect(viewport(page)).toBeFocused()
    await page.keyboard.press('Alt+ArrowDown')
    await fill(page, pageId, 'Below')

    await expect.poll(() => place(card(page, 'Alpha card'))).toEqual([0, 0])
    await expectConnected(page, alpha, 'Below', [0, 200])
  })

  test('a quick-created card left blank goes with its connector, and the next Ctrl+Z undoes the action before it', async ({
    page,
  }) => {
    const { pageId, alpha } = await seedBoard(page)
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(2)
    await card(page, 'Alpha card').click()
    await page.keyboard.press('ArrowRight')
    await expect.poll(() => place(card(page, 'Alpha card'))).toEqual([10, 0])

    await dot(page, alpha, 'right').click()
    await editing(page)
    await expect(cards(page)).toHaveCount(3)
    await expect.poll(async () => (await drawnEdges(page)).length).toBe(1)
    await page.keyboard.press('Escape')

    await expect(cards(page)).toHaveCount(2)
    await expect(page.getByTestId('canvas-edge')).toHaveCount(0)
    await expect.poll(() => storedBlocks(page, pageId)).toEqual(['Alpha card', 'Beta card'])
    await expect.poll(() => storedEdges(page, alpha)).toEqual({})
    await expect(viewport(page)).toBeFocused()
    await page.keyboard.press('Control+z')
    await expect.poll(() => place(card(page, 'Alpha card'))).toEqual([0, 0])

    await reopenPage(page, BOARD)
    await expect(cards(page)).toHaveCount(2)
    await expect(page.getByTestId('canvas-edge')).toHaveCount(0)
    await expect.poll(() => place(card(page, 'Alpha card'))).toEqual([0, 0])
    expect(await storedEdges(page, alpha)).toEqual({})
  })

  test('one Ctrl+Z takes a quick-created card, its text and its connector away', async ({
    page,
  }) => {
    const { pageId, alpha } = await seedBoard(page)
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(2)

    await clickAlphaDot(page, alpha, 'right')
    await editing(page)
    await page.keyboard.type('Nex')
    // Typing that pauses is saved before the edit ends (`useDebouncedContentCommit`).
    await expect.poll(() => storedBlocks(page, pageId)).toEqual(['Alpha card', 'Beta card', 'Nex'])
    await page.keyboard.type('t')
    await page.keyboard.press('Escape')
    await expect.poll(() => storedBlocks(page, pageId)).toEqual(['Alpha card', 'Beta card', 'Next'])
    await expect.poll(async () => Object.keys(await storedEdges(page, alpha))).toHaveLength(1)

    await expect(viewport(page)).toBeFocused()
    await page.keyboard.press('Control+z')
    await expect(cards(page)).toHaveCount(2)
    await expect(page.getByTestId('canvas-edge')).toHaveCount(0)
    await expect.poll(() => storedBlocks(page, pageId)).toEqual(['Alpha card', 'Beta card'])
    await expect.poll(() => storedEdges(page, alpha)).toEqual({})

    await reopenPage(page, BOARD)
    await expect(cards(page)).toHaveCount(2)
    await expect(page.getByTestId('canvas-edge')).toHaveCount(0)
  })

  test('a card made from a blue ellipse is a blue ellipse of its stored size, there after leaving the page and returning', async ({
    page,
  }) => {
    // Alpha's text makes it drawn taller than the 160 px it stores; a blank copy stays 160.
    const long = Array.from({ length: 8 }, (_, i) => `word${i} of a long card`).join(' ')
    const { pageId, alpha } = await seedBoard(page, [
      [`Alpha card ${long}`, '[0,0,300,160]'],
      ['Beta card', '[900,600,240,120]'],
    ])
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(2)
    await card(page, 'Alpha card').click()
    const toolbar = page.getByRole('toolbar', { name: 'Card style' })
    await toolbar.getByRole('radio', { name: 'Ellipse', exact: true }).click()
    await toolbar.getByRole('radio', { name: 'Blue', exact: true }).click()
    await expect.poll(() => stored(page, alpha, 'canvas_color')).toBe('blue')

    await dot(page, alpha, 'right').click()
    await editing(page)
    await page.keyboard.type('Copy')
    await page.keyboard.press('Escape')
    await expect.poll(async () => (await storedBlocks(page, pageId))[2]).toBe('Copy')
    const copy = await idOf(page, 'Copy')

    await reopenPage(page, BOARD)
    await expect(cards(page)).toHaveCount(3)
    await expect(card(page, 'Copy')).toHaveAttribute('data-shape', 'ellipse')
    await expect(card(page, 'Copy')).toHaveAttribute('data-color', 'blue')
    expect(await stored(page, copy, 'canvas_shape')).toBe('ellipse')
    expect(await stored(page, copy, 'canvas_color')).toBe('blue')
    // One gap right of Alpha, at its stored size, not its drawn one.
    expect(await stored(page, copy, 'canvas_rect')).toMatch(/^\[380,-?\d+,300,160\]$/)
    const [source, made] = await Promise.all([
      card(page, 'Alpha card').boundingBox(),
      card(page, 'Copy').boundingBox(),
    ])
    expect((made?.height ?? 0) + 20).toBeLessThan(source?.height ?? 0)
    await expect.poll(() => drawnEdges(page)).toEqual([`${alpha}>${copy}`])

    // Below Alpha, the gap is measured from the bottom Alpha is drawn at, not the one it stores.
    const drawnH = await card(page, 'Alpha card').evaluate((node) =>
      Number.parseFloat((node as HTMLElement).style.minHeight),
    )
    expect(drawnH).toBeGreaterThan(160 + 10)
    await card(page, 'Alpha card').click()
    await page.keyboard.press('Alt+ArrowDown')
    await editing(page)
    await page.keyboard.type('Under')
    await page.keyboard.press('Escape')
    await expect.poll(async () => (await storedBlocks(page, pageId))[3]).toBe('Under')
    const under = await idOf(page, 'Under')
    const snap = (v: number): number => Math.round(v / 10) * 10
    expect(await stored(page, under, 'canvas_rect')).toBe(`[0,${snap(drawnH + 80)},300,160]`)
  })
})
