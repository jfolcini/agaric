import type { Locator, Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  axeViolations,
  expect,
  expect44,
  expectNoHorizontalOverflow,
  ipc,
  openPage,
  reopenPage,
  test,
  waitForBoot,
} from './helpers'

/**
 * #7214 slice 1a — a page whose `canvas` marker is set opens as a canvas: its top-level blocks
 * drawn as cards at their stored `canvas_rect`, or in the unplaced grid, with pan, zoom and fit,
 * and a Canvas | Blocks switch that lasts for the visit. No UI sets the marker yet, so each test
 * seeds it through the commands.
 */

const SCOPE = { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL }
const BOARD = 'Canvas board'
const EMPTY = 'Empty canvas board'
/** In sibling order: two placed far apart, then one with no rect. */
const CARD_TEXTS = ['Alpha card', 'Beta card', 'Gamma card']
const NESTED = 'Nested under alpha'

const text = (value: string) => ({ value_text: value })

async function seedCanvasPage(page: Page, title: string): Promise<string> {
  const pageId = await ipc<string>(page, 'create_page_in_space', {
    parentId: null,
    content: title,
    spaceId: SEED_IDS.SPACE_PERSONAL,
  })
  await ipc(page, 'set_property', { blockId: pageId, key: 'canvas', value: text('true') })
  return pageId
}

async function seedBlock(page: Page, parentId: string, content: string): Promise<string> {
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

/** The board: Alpha at (0, 0), Beta at (2000, 1400), Gamma unplaced, and a block nested in Alpha. */
async function seedBoard(page: Page): Promise<void> {
  const pageId = await seedCanvasPage(page, BOARD)
  const [alpha, beta] = [
    await seedBlock(page, pageId, 'Alpha card'),
    await seedBlock(page, pageId, 'Beta card'),
  ]
  await seedBlock(page, pageId, 'Gamma card')
  await seedBlock(page, alpha, NESTED)
  await ipc(page, 'set_property', {
    blockId: alpha,
    key: 'canvas_rect',
    value: text('[0,0,240,120]'),
  })
  await ipc(page, 'set_property', {
    blockId: beta,
    key: 'canvas_rect',
    value: text('[2000,1400,240,120]'),
  })
}

const viewport = (page: Page): Locator => page.getByTestId('canvas-viewport')
const cards = (page: Page): Locator => page.getByTestId('canvas-card')
const card = (page: Page, content: string): Locator => cards(page).filter({ hasText: content })

async function box(el: Locator): Promise<{ x: number; y: number; width: number; height: number }> {
  const b = await el.boundingBox()
  if (b === null) throw new Error('no layout box')
  return b
}

/** How many of the cards lie wholly inside the canvas viewport. */
async function cardsInView(page: Page): Promise<number> {
  const view = await box(viewport(page))
  let inside = 0
  for (const content of CARD_TEXTS) {
    const c = await box(card(page, content))
    if (
      c.x >= view.x &&
      c.y >= view.y &&
      c.x + c.width <= view.x + view.width &&
      c.y + c.height <= view.y + view.height
    ) {
      inside += 1
    }
  }
  return inside
}

test.describe('Canvas page (#7214) @canvas @pages', () => {
  test.beforeEach(async ({ page }) => {
    // Camera moves jump, so a position read never lands mid-animation.
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await waitForBoot(page)
  })

  test('draws the top-level blocks as cards where they were placed, and Fit shows them all', async ({
    page,
  }) => {
    await seedBoard(page)
    await openPage(page, BOARD)

    await expect(viewport(page)).toBeVisible()
    // Sibling order, and the nested block is not a card.
    await expect(cards(page)).toHaveText(CARD_TEXTS)
    await expect(viewport(page).getByText(NESTED)).toHaveCount(0)
    // The board opens fitted.
    await expect.poll(() => cardsInView(page)).toBe(3)

    // At 100 % a card sits where its rect says, and the unplaced one right of them all.
    await page.getByTestId('canvas-zoom-actual').click()
    await expect
      .poll(async () => {
        const alpha = await box(card(page, 'Alpha card'))
        const beta = await box(card(page, 'Beta card'))
        const gamma = await box(card(page, 'Gamma card'))
        return {
          dx: Math.round(beta.x - alpha.x),
          dy: Math.round(beta.y - alpha.y),
          width: Math.round(alpha.width),
          gammaRightOfBeta: gamma.x >= beta.x + beta.width,
          gammaTop: Math.round(gamma.y - alpha.y),
        }
      })
      .toEqual({ dx: 2000, dy: 1400, width: 240, gammaRightOfBeta: true, gammaTop: 0 })
    // 100% keeps the board's middle in the middle: the cards, 2,000 px apart, are all outside.
    expect(await cardsInView(page)).toBe(0)

    await page.getByTestId('canvas-zoom-reset').click()
    await expect.poll(() => cardsInView(page)).toBe(3)

    await expectNoHorizontalOverflow(page)
  })

  test('the keyboard zooms and fits while the canvas has focus', async ({ page }) => {
    await seedBoard(page)
    await openPage(page, BOARD)
    await expect.poll(() => cardsInView(page)).toBe(3)

    await viewport(page).focus()
    await page.keyboard.press('0')
    await expect.poll(() => cardsInView(page)).toBe(0)
    await page.keyboard.press('1')
    await expect.poll(() => cardsInView(page)).toBe(3)
  })

  test('the wheel pans and Ctrl + wheel zooms', async ({ page }) => {
    await seedBoard(page)
    await openPage(page, BOARD)
    await expect.poll(() => cardsInView(page)).toBe(3)
    const alpha = card(page, 'Alpha card')
    const view = await box(viewport(page))
    await page.mouse.move(view.x + view.width / 2, view.y + view.height / 2)

    const before = await box(alpha)
    await page.mouse.wheel(30, 40)
    await expect
      .poll(async () => {
        const now = await box(alpha)
        return [Math.round(now.x - before.x), Math.round(now.y - before.y)]
      })
      .toEqual([-30, -40])

    const panned = await box(alpha)
    await page.keyboard.down('Control')
    await page.mouse.wheel(0, -200)
    await page.keyboard.up('Control')
    await expect.poll(async () => (await box(alpha)).width).toBeGreaterThan(panned.width)
  })

  test('a canvas page with no blocks shows the empty state', async ({ page }) => {
    const pageId = await seedCanvasPage(page, EMPTY)
    await openPage(page, EMPTY)

    await expect(page.getByRole('heading', { name: 'No cards yet' })).toBeVisible()
    await expect(cards(page)).toHaveCount(0)
    // Opening a canvas writes nothing: the outline's empty first block is not made here.
    const subtree = await ipc<{ blocks: unknown[] }>(page, 'load_page_subtree', {
      rootBlockId: pageId,
      scope: SCOPE,
    })
    expect(subtree.blocks).toHaveLength(0)
  })

  test('Blocks shows the same blocks as an outline, and the page opens as a canvas again', async ({
    page,
  }) => {
    await seedBoard(page)
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(3)
    const view = page.getByRole('radiogroup', { name: 'Editing mode' })
    await expect(view.getByRole('radio', { name: 'Canvas' })).toBeChecked()

    await view.getByRole('radio', { name: 'Blocks' }).click()
    await expect(viewport(page)).toHaveCount(0)
    const rows = page.locator('.page-editor [data-testid="block-static"]')
    await expect(rows).toHaveText([
      CARD_TEXTS[0] ?? '',
      NESTED,
      CARD_TEXTS[1] ?? '',
      CARD_TEXTS[2] ?? '',
    ])

    // Back to the canvas within the visit.
    await view.getByRole('radio', { name: 'Canvas' }).click()
    await expect(cards(page)).toHaveText(CARD_TEXTS)

    // The outline was this visit's choice only.
    await view.getByRole('radio', { name: 'Blocks' }).click()
    await expect(viewport(page)).toHaveCount(0)
    await reopenPage(page, BOARD)
    await expect(viewport(page)).toBeVisible()
    await expect(cards(page)).toHaveText(CARD_TEXTS)
  })

  test('the populated canvas passes axe', async ({ page }) => {
    await seedBoard(page)
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(3)

    expect(await axeViolations(page, '[data-testid="canvas-view"]')).toEqual([])
  })
})

test.describe('Canvas page on a touch screen (#7214) @canvas @pages @mobile', () => {
  // A tablet's width: the sidebar `openPage` goes through is there, and the pointer is coarse.
  test.use({ viewport: { width: 1024, height: 768 }, hasTouch: true })

  test('each camera button keeps a 44 px tap area of its own', async ({ page }) => {
    await waitForBoot(page)
    await seedBoard(page)
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(3)

    for (const button of ['in', 'out', 'reset', 'actual']) {
      await expect44(page.getByTestId(`canvas-zoom-${button}`), `zoom ${button}`)
    }
  })
})
