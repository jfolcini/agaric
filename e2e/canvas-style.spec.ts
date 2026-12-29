// @real-backend
import type { Locator, Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  activePopover,
  axeViolations,
  expect,
  ipc,
  openPage,
  readClipboard,
  reopenPage,
  settleBackend,
  test,
  waitForBoot,
} from './helpers'

/**
 * The toolbar over the selected cards: their shape and colour, as one write and
 * one undo step however many are selected, and its `⋯` menu (*Edit text*, *Copy block link*,
 * *Delete*), which Shift+F10 opens. A shape and a colour are a card's
 * `canvas_shape` and `canvas_color`, which the real backend stores: the tests read them back
 * after leaving the page and returning.
 */

const SCOPE = { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL }
const BOARD = 'Styled canvas board'
const LONG = 'A card with text long enough to wrap onto several lines in a narrow shape'

type Seed = readonly [content: string, rect: string, props?: Readonly<Record<string, string>>]

/** By default Alpha at (0, 0) and Beta at (400, 0), each 240 × 120. */
async function seedBoard(
  page: Page,
  cards: readonly Seed[] = [
    ['Alpha card', '[0,0,240,120]'],
    ['Beta card', '[400,0,240,120]'],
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
  for (const [content, rect, props = {}] of cards) {
    const { id } = await ipc<{ id: string }>(page, 'create_block', {
      blockType: 'content',
      content,
      parentId: pageId,
      index: null,
      scope: SCOPE,
      blockId: null,
    })
    for (const [key, value] of Object.entries({ canvas_rect: rect, ...props })) {
      await ipc(page, 'set_property', { blockId: id, key, value: { value_text: value } })
    }
    ids.push(id)
  }
  await settleBackend(page)
  return ids
}

const viewport = (page: Page): Locator => page.getByTestId('canvas-viewport')
const cards = (page: Page): Locator => page.getByTestId('canvas-card')
const card = (page: Page, content: string): Locator => cards(page).filter({ hasText: content })
const toolbar = (page: Page): Locator => page.getByRole('toolbar', { name: 'Card style' })
const shapeOption = (page: Page, name: string): Locator =>
  toolbar(page).getByRole('radio', { name, exact: true })
const colorOption = (page: Page, name: string): Locator =>
  toolbar(page).getByRole('radio', { name, exact: true })
const moreActions = (page: Page): Locator =>
  toolbar(page).getByRole('button', { name: 'More actions', exact: true })
const menuRow = (page: Page, name: string): Locator =>
  activePopover(page).getByRole('button', { name, exact: true })
/** The open editor, which only the card being edited holds. */
const editor = (page: Page): Locator => cards(page).locator('.ProseMirror')

/** The value the backend holds under `key` for a block, or null with none. */
async function stored(page: Page, blockId: string, key: string): Promise<string | null> {
  const rows = await ipc<Record<string, Array<{ key: string; value_text: string | null }>>>(
    page,
    'get_batch_properties',
    { blockIds: [blockId] },
  )
  return rows[blockId]?.find((row) => row.key === key)?.value_text ?? null
}

async function box(el: Locator): Promise<{ x: number; y: number; width: number; height: number }> {
  const b = await el.boundingBox()
  if (b === null) throw new Error('no layout box')
  return b
}

test.describe('Canvas cards: shape and colour toolbar (#7214) @canvas @pages @editor', () => {
  test.beforeEach(async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await waitForBoot(page)
  })

  test('a card picked Ellipse and Blue is a blue ellipse after leaving the page and returning', async ({
    page,
  }) => {
    const [alpha = '', beta = ''] = await seedBoard(page)
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(2)
    await expect(toolbar(page)).toHaveCount(0)

    await card(page, 'Alpha card').click()
    await expect(toolbar(page)).toBeVisible()
    // It sits above the card, at its left edge, past the card's top dot (32 px out) and a gap
    // (8 px), so the dot is the card's to press.
    const topDot = page.locator(
      `[data-testid="canvas-connect-dot"][data-dot-for="${alpha}"][data-side="top"]`,
    )
    const dot = await box(topDot)
    expect(
      await topDot.evaluate(
        (el, [x, y]) => document.elementFromPoint(x ?? 0, y ?? 0) === el,
        [dot.x + dot.width / 2, dot.y + dot.height / 2],
      ),
    ).toBe(true)
    const [bar, alphaBox] = [await box(toolbar(page)), await box(card(page, 'Alpha card'))]
    expect(Math.abs(alphaBox.y - (bar.y + bar.height) - 40)).toBeLessThanOrEqual(1)
    expect(Math.abs(bar.x - alphaBox.x)).toBeLessThanOrEqual(1)
    await expect(shapeOption(page, 'Rectangle')).toHaveAttribute('aria-checked', 'true')
    await shapeOption(page, 'Ellipse').click()
    await expect(card(page, 'Alpha card')).toHaveAttribute('data-shape', 'ellipse')
    await colorOption(page, 'Blue').click()
    await expect(card(page, 'Alpha card')).toHaveAttribute('data-color', 'blue')
    await expect(card(page, 'Alpha card')).toHaveAccessibleDescription(
      'Ellipse, Blue, 0 connections',
    )
    await expect.poll(() => stored(page, alpha, 'canvas_color')).toBe('blue')

    await reopenPage(page, BOARD)
    await expect(cards(page)).toHaveCount(2)
    await expect(card(page, 'Alpha card')).toHaveAttribute('data-shape', 'ellipse')
    await expect(card(page, 'Alpha card')).toHaveAttribute('data-color', 'blue')
    await expect(card(page, 'Alpha card')).toHaveAccessibleDescription(
      'Ellipse, Blue, 0 connections',
    )
    expect(await stored(page, alpha, 'canvas_shape')).toBe('ellipse')
    // The card that was not selected is untouched.
    await expect(card(page, 'Beta card')).toHaveAttribute('data-shape', 'rectangle')
    await expect(card(page, 'Beta card')).not.toHaveAttribute('data-color')
    expect(await stored(page, beta, 'canvas_shape')).toBeNull()
  })

  test('two selected cards picked Diamond both change, and one Ctrl+Z puts both back', async ({
    page,
  }) => {
    const [alpha = '', beta = ''] = await seedBoard(page)
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(2)

    await card(page, 'Alpha card').click()
    await card(page, 'Beta card').click({ modifiers: ['Shift'] })
    await shapeOption(page, 'Diamond').click()
    await expect(card(page, 'Alpha card')).toHaveAttribute('data-shape', 'diamond')
    await expect(card(page, 'Beta card')).toHaveAttribute('data-shape', 'diamond')
    await expect.poll(() => stored(page, alpha, 'canvas_shape')).toBe('diamond')
    expect(await stored(page, beta, 'canvas_shape')).toBe('diamond')

    // A pick with the mouse leaves the canvas its keys.
    await expect(viewport(page)).toBeFocused()
    await page.keyboard.press('Control+z')
    await expect(card(page, 'Alpha card')).toHaveAttribute('data-shape', 'rectangle')
    await expect(card(page, 'Beta card')).toHaveAttribute('data-shape', 'rectangle')
    await expect.poll(() => stored(page, alpha, 'canvas_shape')).toBeNull()
    expect(await stored(page, beta, 'canvas_shape')).toBeNull()

    await reopenPage(page, BOARD)
    await expect(cards(page)).toHaveCount(2)
    await expect(card(page, 'Alpha card')).toHaveAttribute('data-shape', 'rectangle')
    await expect(card(page, 'Beta card')).toHaveAttribute('data-shape', 'rectangle')
  })

  test('after a colour picked with the mouse, Delete deletes the card', async ({ page }) => {
    await seedBoard(page)
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(2)

    await card(page, 'Alpha card').click()
    await colorOption(page, 'Blue').click()
    await expect(card(page, 'Alpha card')).toHaveAttribute('data-color', 'blue')
    await page.keyboard.press('Delete')

    await expect(cards(page)).toHaveText(['Beta card'])
  })

  test('No color removes the colour key', async ({ page }) => {
    const [alpha = ''] = await seedBoard(page, [
      ['Alpha card', '[0,0,240,120]', { canvas_color: 'rose' }],
    ])
    await openPage(page, BOARD)
    await expect(card(page, 'Alpha card')).toHaveAttribute('data-color', 'rose')

    await card(page, 'Alpha card').click()
    await expect(colorOption(page, 'Rose')).toHaveAttribute('aria-checked', 'true')
    await toolbar(page).getByRole('button', { name: 'No color', exact: true }).click()
    await expect(card(page, 'Alpha card')).not.toHaveAttribute('data-color')
    await expect.poll(() => stored(page, alpha, 'canvas_color')).toBeNull()

    await reopenPage(page, BOARD)
    await expect(cards(page)).toHaveCount(1)
    await expect(card(page, 'Alpha card')).not.toHaveAttribute('data-color')
    await expect(card(page, 'Alpha card')).toHaveAccessibleDescription(
      'Rectangle, no color, 0 connections',
    )
  })

  test('a diamond holds its text in its inscribed box, and grows taller than a rectangle for the same text', async ({
    page,
  }) => {
    await seedBoard(page, [
      [LONG, '[0,0,240,40]'],
      [LONG, '[400,0,240,40]', { canvas_shape: 'diamond' }],
    ])
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(2)
    const [rect, diamond] = [cards(page).nth(0), cards(page).nth(1)]
    await expect(diamond).toHaveAttribute('data-shape', 'diamond')

    // The diamond's box is twice the height of its text, the rectangle's just its text.
    await expect
      .poll(async () => {
        const [r, d] = [await box(rect), await box(diamond)]
        const [rt, dt] = [
          await box(rect.getByTestId('canvas-card-text')),
          await box(diamond.getByTestId('canvas-card-text')),
        ]
        const k = r.width / 240
        return {
          rectFitsText: Math.round(r.height / k) === Math.round(rt.height / k),
          diamondTaller: d.height > r.height,
          diamondIsTwiceItsText: Math.abs(d.height - 2 * dt.height) <= 2,
          // Inside the box with corners at the midpoints of the diamond's half-axes.
          inscribed:
            dt.x >= d.x + d.width / 4 - 1 &&
            dt.x + dt.width <= d.x + (3 * d.width) / 4 + 1 &&
            dt.y >= d.y + d.height / 4 - 1 &&
            dt.y + dt.height <= d.y + (3 * d.height) / 4 + 1,
        }
      })
      .toEqual({
        rectFitsText: true,
        diamondTaller: true,
        diamondIsTwiceItsText: true,
        inscribed: true,
      })
  })

  test('an ellipse resized to the height its text needs keeps its place after leaving and returning', async ({
    page,
  }) => {
    const [ellipse = ''] = await seedBoard(page, [
      [LONG, '[0,0,240,40]', { canvas_shape: 'ellipse' }],
      ['Beta card', '[400,0,240,120]'],
    ])
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(2)
    const placed = (el: Locator) => el.evaluate((node) => (node as HTMLElement).style.transform)
    await expect.poll(() => placed(card(page, LONG))).toBe('translate(0px, 0px)')

    // The text needs more than the rect's 40: the resize stops at the height the ellipse needs.
    await card(page, LONG).click()
    await page.keyboard.press('Alt+Shift+ArrowUp')
    await expect.poll(() => stored(page, ellipse, 'canvas_rect')).not.toBe('[0,0,240,40]')
    expect(await stored(page, ellipse, 'canvas_rect')).toMatch(/^\[0,0,240,\d+\]$/)

    await reopenPage(page, BOARD)
    await expect(cards(page)).toHaveCount(2)
    await expect.poll(() => placed(card(page, LONG))).toBe('translate(0px, 0px)')
  })

  test('Shift+F10 opens the menu, and Escape closes it and gives the canvas its keys', async ({
    page,
  }) => {
    await seedBoard(page)
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(2)

    await card(page, 'Alpha card').click()
    await expect(viewport(page)).toBeFocused()
    await page.keyboard.press('Shift+F10')
    await expect(menuRow(page, 'Edit text')).toBeVisible()
    await expect(menuRow(page, 'Edit text')).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(menuRow(page, 'Edit text')).toHaveCount(0)
    await expect(viewport(page)).toBeFocused()
    // The card is still selected: the canvas, not the menu, heard nothing of the Escape.
    await expect(card(page, 'Alpha card')).toHaveAttribute('data-selected', '')
  })

  test('Delete in the menu sends the card to the Trash', async ({ page }) => {
    await seedBoard(page)
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(2)

    await card(page, 'Alpha card').click()
    await moreActions(page).click()
    await menuRow(page, 'Delete').click()
    await expect(cards(page)).toHaveText(['Beta card'])
    await expect(toolbar(page)).toHaveCount(0)

    await reopenPage(page, BOARD)
    await expect(cards(page)).toHaveText(['Beta card'])
    const trashed = await ipc<{ items: Array<{ content: string | null }> }>(page, 'list_trash', {
      cursor: null,
      limit: 100,
      scope: SCOPE,
      includeEmpty: false,
    })
    expect(trashed.items.map((row) => row.content)).toEqual(['Alpha card'])
  })

  test('Copy block link puts the card’s reference on the clipboard', async ({ page }) => {
    const [alpha = ''] = await seedBoard(page)
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(2)

    await card(page, 'Alpha card').click()
    await moreActions(page).click()
    await menuRow(page, 'Copy block link').click()
    await expect.poll(() => readClipboard(page)).toBe(`((${alpha}))`)
    await expect(viewport(page)).toBeFocused()
  })

  test('Edit text opens the editor in the card', async ({ page }) => {
    await seedBoard(page)
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(2)

    await card(page, 'Beta card').click()
    await moreActions(page).click()
    await menuRow(page, 'Edit text').click()
    await expect(card(page, 'Beta card').locator('.ProseMirror')).toBeFocused()
    await expect(editor(page)).toHaveCount(1)
  })

  test('the toolbar hides while a card is dragged, while the canvas pans and while a card’s text is edited', async ({
    page,
  }) => {
    await seedBoard(page)
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(2)

    await card(page, 'Alpha card').click()
    await expect(toolbar(page)).toBeVisible()

    const from = await box(card(page, 'Alpha card'))
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
    await page.mouse.down()
    await page.mouse.move(from.x + from.width / 2 + 20, from.y + from.height / 2 + 20)
    await page.mouse.move(from.x + from.width / 2 + 40, from.y + from.height / 2 + 40)
    await expect(toolbar(page)).toBeHidden()
    await page.mouse.up()
    await expect(toolbar(page)).toBeVisible()

    // A middle-button drag pans: the toolbar hides until the button comes up.
    const corner = await box(viewport(page))
    await page.mouse.move(corner.x + 8, corner.y + corner.height - 8)
    await page.mouse.down({ button: 'middle' })
    await page.mouse.move(corner.x + 40, corner.y + corner.height - 40)
    await expect(toolbar(page)).toBeHidden()
    await page.mouse.up({ button: 'middle' })
    await expect(toolbar(page)).toBeVisible()

    await page.keyboard.press('Enter')
    await expect(editor(page)).toBeFocused()
    await expect(toolbar(page)).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(editor(page)).toHaveCount(0)
    await expect(toolbar(page)).toBeVisible()
  })

  test('a selected card’s ring keeps its screen width at any zoom', async ({ page }) => {
    await seedBoard(page)
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(2)
    await card(page, 'Alpha card').click()

    // The outline's width in world pixels, times the zoom (the card is 240 world pixels wide).
    // The browser snaps the world width to whole pixels, so 2 screen pixels comes out between 1
    // and 2; scaled with the card, two steps in would draw it near 3.
    const ringOnScreen = async () => {
      const alpha = card(page, 'Alpha card')
      const width = await alpha.evaluate((el) => parseFloat(getComputedStyle(el).outlineWidth))
      return width * ((await box(alpha)).width / 240)
    }
    const cardWidth = async () => (await box(card(page, 'Alpha card'))).width
    const before = await cardWidth()
    expect(await ringOnScreen()).toBeGreaterThanOrEqual(1)
    expect(await ringOnScreen()).toBeLessThanOrEqual(2)
    await page.keyboard.press('+')
    await page.keyboard.press('+')
    await expect.poll(async () => Math.round(((await cardWidth()) / before) * 100) / 100).toBe(1.69)
    await expect.poll(ringOnScreen).toBeGreaterThanOrEqual(1)
    expect(await ringOnScreen()).toBeLessThanOrEqual(2)
  })

  test('the canvas passes axe with the toolbar and with its menu open', async ({ page }) => {
    await seedBoard(page, [
      ['Alpha card', '[0,0,240,120]', { canvas_shape: 'diamond', canvas_color: 'amber' }],
      ['Beta card', '[400,0,240,120]', { canvas_shape: 'ellipse', canvas_color: 'blue' }],
    ])
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(2)

    await card(page, 'Alpha card').click()
    await expect(toolbar(page)).toBeVisible()
    expect(await axeViolations(page, '[data-testid="canvas-view"]')).toEqual([])

    await moreActions(page).click()
    await expect(menuRow(page, 'Delete')).toBeVisible()
    expect(await axeViolations(page, '[data-slot="popover-content"]')).toEqual([])
    expect(await axeViolations(page, '[data-testid="canvas-view"]')).toEqual([])
  })
})
