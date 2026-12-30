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
 * A click on a connector selects it, and its toolbar sets its line, arrowheads and
 * colour, each one write to `canvas_edge_<target>` on the source card that keeps the members it
 * does not change; Delete removes it as one undo step. A press on a card's side dot over the
 * connector is still the dot's. Each test reads the stored value back after leaving the page and
 * returning.
 *
 * Slice 10 — a double-click on a connector opens its label field; Enter writes the label into the
 * same value, shown as a chip at the connector's midpoint.
 */

const SCOPE = { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL }
const BOARD = 'Styled connector board'

interface Board {
  alpha: string
  beta: string
  gamma: string
}

/**
 * Alpha at (0, 0), Beta at (400, 0) and Gamma at (0, 300), each 240 × 120, with a connector from
 * Alpha to Beta stored as `edge`.
 */
async function seedBoard(page: Page, edge = '{}'): Promise<Board> {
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
  const [alpha = '', beta = '', gamma = ''] = ids
  await ipc(page, 'set_canvas_properties', {
    writes: [{ blockId: alpha, key: `canvas_edge_${beta}`, value: edge }],
  })
  await settleBackend(page)
  return { alpha, beta, gamma }
}

const viewport = (page: Page): Locator => page.getByTestId('canvas-viewport')
const cards = (page: Page): Locator => page.getByTestId('canvas-card')
const card = (page: Page, content: string): Locator => cards(page).filter({ hasText: content })
const edges = (page: Page): Locator => page.getByTestId('canvas-edge')
const selectedEdges = (page: Page): Locator => edges(page).and(page.locator('[data-selected]'))
const toolbar = (page: Page): Locator => page.getByRole('toolbar', { name: 'Connector style' })
const choice = (page: Page, name: string): Locator =>
  toolbar(page).getByRole('radio', { name, exact: true })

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

async function centre(el: Locator): Promise<{ x: number; y: number }> {
  const box = await el.boundingBox()
  if (box === null) throw new Error('no layout box')
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

/** 3 px below the middle of the one connector drawn, which runs across. */
async function nearConnector(page: Page): Promise<{ x: number; y: number }> {
  // The path's own geometry: Playwright's box of an SVG shape pads it for a stroke's miter.
  const { x, y } = await edges(page)
    .locator('[data-part="line"]')
    .evaluate((el) => {
      const r = el.getBoundingClientRect()
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
    })
  return { x, y: y + 3 }
}

async function clickConnector(page: Page): Promise<void> {
  const { x, y } = await nearConnector(page)
  await page.mouse.click(x, y)
}

async function openBoard(page: Page): Promise<void> {
  await openPage(page, BOARD)
  await expect(cards(page)).toHaveCount(3)
  await expect(edges(page)).toHaveCount(1)
}

test.describe('Canvas connectors: select and style (#7214) @canvas @pages @editor', () => {
  test.beforeEach(async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await waitForBoot(page)
  })

  test('a selected connector set to Dashed and both arrowheads is drawn so after leaving the page and returning', async ({
    page,
  }) => {
    const { alpha, beta } = await seedBoard(page)
    await openBoard(page)
    const written = await propertyWrites(page, alpha)

    await clickConnector(page)
    await expect(selectedEdges(page)).toHaveCount(1)
    await choice(page, 'Dashed').click()
    await expect.poll(() => propertyWrites(page, alpha)).toBe(written + 1)
    await choice(page, 'Arrows at both ends').click()
    await expect
      .poll(() => storedEdges(page, alpha))
      .toEqual({ [`canvas_edge_${beta}`]: '{"line":"dashed","ends":"both"}' })
    // One write a pick.
    expect(await propertyWrites(page, alpha)).toBe(written + 2)

    await reopenPage(page, BOARD)
    await expect(cards(page)).toHaveCount(3)
    await expect(edges(page)).toHaveAttribute('data-line', 'dashed')
    await expect(edges(page)).toHaveAttribute('data-ends', 'both')
    await expect(edges(page).locator('[data-part="line"]')).toHaveAttribute(
      'stroke-dasharray',
      '8 6',
    )
    const heads = await edges(page).locator('[data-part="heads"]').getAttribute('d')
    expect(heads?.match(/M/g)).toHaveLength(2)
  })

  test('a right click selects a connector, and opens a card’s menu where it was pressed', async ({
    page,
  }) => {
    await seedBoard(page)
    await openBoard(page)
    const { x, y } = await nearConnector(page)
    await page.mouse.click(x, y, { button: 'right' })
    await expect(selectedEdges(page)).toHaveCount(1)
    await expect(toolbar(page)).toBeVisible()

    const at = await centre(cards(page).filter({ hasText: 'Alpha card' }))
    await page.mouse.click(at.x, at.y, { button: 'right' })
    const menu = page.getByRole('dialog', { name: 'More actions' })
    await expect(menu).toBeVisible()
    await expect
      .poll(async () => Math.round((await menu.boundingBox())?.x ?? 0))
      .toBe(Math.round(at.x))
  })

  test('Delete removes the selected connector and only it, and Ctrl+Z brings it back', async ({
    page,
  }) => {
    const { alpha, beta } = await seedBoard(page)
    await openBoard(page)

    await clickConnector(page)
    await expect(toolbar(page)).toBeVisible()
    await expect(viewport(page)).toBeFocused()
    await page.keyboard.press('Delete')
    await expect(edges(page)).toHaveCount(0)
    await expect.poll(() => storedEdges(page, alpha)).toEqual({})
    await expect(cards(page)).toHaveCount(3)

    await page.keyboard.press('Control+z')
    await expect(edges(page)).toHaveCount(1)
    await expect.poll(() => storedEdges(page, alpha)).toEqual({ [`canvas_edge_${beta}`]: '{}' })

    await reopenPage(page, BOARD)
    await expect(cards(page)).toHaveCount(3)
    await expect(edges(page)).toHaveCount(1)
  })

  test('the toolbar’s Delete connector removes it, and Ctrl+Z brings it back', async ({ page }) => {
    const { alpha, beta } = await seedBoard(page)
    await openBoard(page)

    await clickConnector(page)
    await toolbar(page).getByRole('button', { name: 'Delete connector' }).click()
    await expect(edges(page)).toHaveCount(0)
    await expect(toolbar(page)).toBeHidden()
    await expect(viewport(page)).toBeFocused()
    await expect.poll(() => storedEdges(page, alpha)).toEqual({})
    await expect(cards(page)).toHaveCount(3)

    await page.keyboard.press('Control+z')
    await expect(edges(page)).toHaveCount(1)
    await expect.poll(() => storedEdges(page, alpha)).toEqual({ [`canvas_edge_${beta}`]: '{}' })

    await reopenPage(page, BOARD)
    await expect(edges(page)).toHaveCount(1)
  })

  test('a drag from a side dot lying over a connector draws a connector and selects the new one, not the one under the dot: Delete takes it', async ({
    page,
  }) => {
    const { alpha, beta, gamma } = await seedBoard(page)
    await openBoard(page)
    await card(page, 'Alpha card').click()

    // Alpha's right dot sits on the first pixels of Alpha → Beta.
    const dot = page.locator(
      `[data-testid="canvas-connect-dot"][data-dot-for="${alpha}"][data-side="right"]`,
    )
    const at = await centre(dot)
    await page.mouse.move(at.x, at.y)
    await page.mouse.down()
    const to = await centre(card(page, 'Gamma card'))
    await page.mouse.move(to.x, to.y, { steps: 4 })
    await page.mouse.up()

    await expect
      .poll(() => storedEdges(page, alpha))
      .toEqual({ [`canvas_edge_${beta}`]: '{}', [`canvas_edge_${gamma}`]: '{}' })
    await expect(selectedEdges(page)).toHaveCount(1)
    await expect(selectedEdges(page)).toHaveAttribute('data-edge-target', gamma)

    await page.keyboard.press('Delete')
    await expect.poll(() => storedEdges(page, alpha)).toEqual({ [`canvas_edge_${beta}`]: '{}' })
    await expect(cards(page)).toHaveCount(3)

    await reopenPage(page, BOARD)
    await expect(edges(page)).toHaveCount(1)
  })

  test('a pick keeps the members of the stored value this build does not know', async ({
    page,
  }) => {
    const { alpha, beta } = await seedBoard(page, '{"wobble":3,"color":"rose"}')
    await openBoard(page)

    await clickConnector(page)
    await choice(page, 'Dotted').click()
    await expect
      .poll(() => storedEdges(page, alpha))
      .toEqual({ [`canvas_edge_${beta}`]: '{"wobble":3,"color":"rose","line":"dotted"}' })
    await toolbar(page).getByRole('button', { name: 'No color', exact: true }).click()
    await expect
      .poll(() => storedEdges(page, alpha))
      .toEqual({ [`canvas_edge_${beta}`]: '{"wobble":3,"line":"dotted"}' })

    await reopenPage(page, BOARD)
    await expect(edges(page)).toHaveAttribute('data-line', 'dotted')
    expect(await storedEdges(page, alpha)).toEqual({
      [`canvas_edge_${beta}`]: '{"wobble":3,"line":"dotted"}',
    })
  })

  test('with a connector selected, a click on either card’s title selects that card and writes nothing', async ({
    page,
  }) => {
    const { alpha, beta } = await seedBoard(page)
    await openBoard(page)
    const written = await propertyWrites(page, alpha)

    for (const name of ['Beta card', 'Alpha card']) {
      await clickConnector(page)
      await expect(toolbar(page)).toBeVisible()
      // Where the pointer lands, not Playwright's check that nothing covers the title.
      const title = await centre(card(page, name).getByText(name, { exact: true }))
      await page.mouse.click(title.x, title.y)
      await expect(card(page, name)).toHaveAttribute('data-selected', '')
      await expect(selectedEdges(page)).toHaveCount(0)
    }

    expect(await storedEdges(page, alpha)).toEqual({ [`canvas_edge_${beta}`]: '{}' })
    expect(await propertyWrites(page, alpha)).toBe(written)
  })

  test('the canvas with a connector selected and its toolbar shown passes axe', async ({
    page,
  }) => {
    await seedBoard(page)
    await openBoard(page)
    await clickConnector(page)
    await expect(toolbar(page)).toBeVisible()

    expect(await axeViolations(page, '[data-testid="canvas-view"]')).toEqual([])
  })
})

test.describe('Canvas connectors: labels (#7214) @canvas @pages', () => {
  test.beforeEach(async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await waitForBoot(page)
  })

  test('a connector double-clicked and labelled “causes” shows the label after leaving the page and returning', async ({
    page,
  }) => {
    const { alpha, beta } = await seedBoard(page, '{"line":"dashed"}')
    await openBoard(page)

    const { x, y } = await nearConnector(page)
    await page.mouse.dblclick(x, y)
    const field = page.getByRole('textbox', { name: 'Connector label' })
    await expect(field).toBeFocused()
    await field.fill('causes')
    await page.keyboard.press('Enter')
    await expect(viewport(page)).toBeFocused()
    await expect
      .poll(() => storedEdges(page, alpha))
      .toEqual({ [`canvas_edge_${beta}`]: '{"line":"dashed","label":"causes"}' })
    await expect(cards(page)).toHaveCount(3)

    await reopenPage(page, BOARD)
    await expect(edges(page)).toHaveCount(1)
    await expect(page.getByTestId('canvas-edge-label')).toHaveText('causes')
  })

  test('the toolbar’s colour swatch and Label set the connector, and No color clears it, after leaving the page and returning', async ({
    page,
  }) => {
    const { alpha, beta } = await seedBoard(page)
    await openBoard(page)
    const key = `canvas_edge_${beta}`

    await clickConnector(page)
    await choice(page, 'Blue').click()
    await expect.poll(() => storedEdges(page, alpha)).toEqual({ [key]: '{"color":"blue"}' })
    await expect(choice(page, 'Blue')).toHaveAttribute('aria-checked', 'true')

    await toolbar(page).getByRole('button', { name: 'Label', exact: true }).click()
    const field = page.getByRole('textbox', { name: 'Connector label' })
    await expect(field).toBeFocused()
    await field.fill('feeds')
    await page.keyboard.press('Enter')
    await expect
      .poll(() => storedEdges(page, alpha))
      .toEqual({ [key]: '{"color":"blue","label":"feeds"}' })

    await reopenPage(page, BOARD)
    await expect(edges(page)).toHaveCount(1)
    await expect(edges(page)).toHaveAttribute('style', /var\(--accent-blue\)/)
    await expect(page.getByTestId('canvas-edge-label')).toHaveText('feeds')

    await clickConnector(page)
    await toolbar(page).getByRole('button', { name: 'No color', exact: true }).click()
    await expect.poll(() => storedEdges(page, alpha)).toEqual({ [key]: '{"label":"feeds"}' })

    await reopenPage(page, BOARD)
    await expect(edges(page)).toHaveCount(1)
    await expect(edges(page)).not.toHaveAttribute('style', /accent/)
    await expect(page.getByTestId('canvas-edge-label')).toHaveText('feeds')
  })
})
