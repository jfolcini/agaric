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
  settleBackend,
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
const TIERED = 'Tiered canvas board'
const WIDE = 'Wide canvas board'
const OVERLAP = 'Canvas overlap board'
const TALL = 'Tall canvas board'
const TASKS = 'Task canvas board'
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

/** How many of the drawn cards lie wholly inside the canvas viewport. */
async function cardsInView(page: Page): Promise<number> {
  const view = await box(viewport(page))
  // One read of every card: a card culled between two reads would leave a locator waiting.
  const drawn = await cards(page).evaluateAll((els) =>
    els.map((el) => el.getBoundingClientRect().toJSON() as DOMRect),
  )
  return drawn.filter(
    (c) =>
      c.x >= view.x &&
      c.y >= view.y &&
      c.x + c.width <= view.x + view.width &&
      c.y + c.height <= view.y + view.height,
  ).length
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
    // The page's title starts where the canvas does, not at the reading width in the middle.
    const title = await box(page.locator('.page-header'))
    expect(Math.round(title.x)).toBe(Math.round((await box(viewport(page))).x))
    // The board opens fitted.
    await expect.poll(() => cardsInView(page)).toBe(3)

    // A card sits where its rect says, at the camera's scale (Alpha is 240 px wide), and the
    // unplaced one right of them all. At 100 % they are too far apart to be drawn together.
    await expect
      .poll(async () => {
        const alpha = await box(card(page, 'Alpha card'))
        const beta = await box(card(page, 'Beta card'))
        const gamma = await box(card(page, 'Gamma card'))
        const k = alpha.width / 240
        return {
          dx: Math.round((beta.x - alpha.x) / k),
          dy: Math.round((beta.y - alpha.y) / k),
          gammaRightOfBeta: gamma.x >= beta.x + beta.width,
          gammaTop: Math.round((gamma.y - alpha.y) / k),
        }
      })
      .toEqual({ dx: 2000, dy: 1400, gammaRightOfBeta: true, gammaTop: 0 })

    // 100% keeps the board's middle in the middle: the cards, 2,000 px apart, are all outside.
    await page.getByTestId('canvas-zoom-actual').click()
    await expect.poll(() => cardsInView(page)).toBe(0)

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
    await page.mouse.wheel(0, -5)
    await expect.poll(async () => (await box(alpha)).width / panned.width).toBeCloseTo(2 ** 0.1, 2)
    // One notch of a mouse wheel is a single step of 100: it zooms by a fifth, not to the end.
    await page.mouse.wheel(0, -100)
    await page.keyboard.up('Control')
    await expect.poll(async () => (await box(alpha)).width / panned.width).toBeCloseTo(2 ** 0.35, 2)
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

  test('zoomed far out, a card shows only its first line, and its content returns zoomed in', async ({
    page,
  }) => {
    const pageId = await seedCanvasPage(page, TIERED)
    const alpha = await seedBlock(page, pageId, 'Alpha card\n**Bold detail**')
    const beta = await seedBlock(page, pageId, 'Beta card')
    for (const [id, rect] of [
      [alpha, '[0,0,240,120]'],
      [beta, '[400,0,240,120]'],
    ] as const) {
      await ipc(page, 'set_property', { blockId: id, key: 'canvas_rect', value: text(rect) })
    }
    await openPage(page, TIERED)
    const first = card(page, 'Alpha card')
    const detail = first.locator('strong')
    /** The camera's zoom, read from the drawn width of a 240 px card. */
    const zoom = async () => Math.round(((await box(first)).width / 240) * 100) / 100

    // A board narrower than the viewport opens at 100 %: fitting it never enlarges it.
    await expect.poll(zoom).toBe(1)
    await expect(page.getByTestId('canvas-zoom-actual')).toBeDisabled()
    await expect(page.getByTestId('canvas-zoom-actual')).toHaveText('100%')
    await expect(detail).toHaveText('Bold detail')
    expect(await axeViolations(page, '[data-testid="canvas-view"]')).toEqual([])

    await viewport(page).focus()

    // Each step is ×1.3: four steps out land at 35 %, under the far tier's 45 %.
    for (let i = 0; i < 4; i++) await page.keyboard.press('-')
    await expect.poll(zoom).toBe(0.35)
    await expect(page.getByTestId('canvas-zoom-actual')).toHaveText('35%')
    await expect(first).toHaveText('Alpha card')
    await expect(detail).toHaveCount(0)

    // One step in, 46 %, stays titles-only: the tier leaves only past 50 %.
    await page.keyboard.press('+')
    await expect.poll(zoom).toBe(0.46)
    await expect(first).toHaveText('Alpha card')
    await expect(detail).toHaveCount(0)
    // The title is enlarged against the zoom: 14 px on screen.
    const onScreenFontPx = async () =>
      Math.round(
        parseFloat(
          await first
            .getByTestId('canvas-card-title')
            .evaluate((el) => getComputedStyle(el).fontSize),
        ) * 0.4551,
      )
    await expect.poll(onScreenFontPx).toBe(14)

    await page.keyboard.press('+')
    await expect.poll(zoom).toBe(0.59)
    await expect(detail).toHaveText('Bold detail')
  })

  test('a selected card shows over the one it overlaps, and under the labels', async ({ page }) => {
    const pageId = await seedCanvasPage(page, OVERLAP)
    const under = await seedBlock(page, pageId, 'Under card')
    const over = await seedBlock(page, pageId, 'Over card')
    for (const [blockId, key, value] of [
      [under, 'canvas_rect', '[0,0,240,120]'],
      [over, 'canvas_rect', '[120,60,240,120]'],
      [under, `canvas_edge_${over}`, '{"label":"causes"}'],
    ] as const) {
      await ipc(page, 'set_property', { blockId, key, value: text(value) })
    }
    await openPage(page, OVERLAP)
    await expect(cards(page)).toHaveCount(2)
    /** The card on top where the two overlap, clear of the label. */
    const onTop = async () => {
      const { x, y } = await box(card(page, 'Over card'))
      return await page.evaluate(
        ([atX, atY]) =>
          document.elementFromPoint(atX, atY)?.closest('[data-testid="canvas-card"]')?.textContent,
        [x + 10, y + 10] as const,
      )
    }
    expect(await onTop()).toBe('Over card')

    await card(page, 'Under card').click({ position: { x: 40, y: 30 } })

    await expect.poll(onTop).toBe('Under card')
    const label = page.getByTestId('canvas-edge-label')
    const { x, y, width, height } = await box(label)
    const seen = await page.evaluate(
      ([atX, atY]) => document.elementFromPoint(atX, atY)?.textContent,
      [x + width / 2, y + height / 2] as const,
    )
    expect(seen).toBe('causes')
  })

  test('a card far outside the viewport is not drawn, and Fit draws it again', async ({ page }) => {
    const pageId = await seedCanvasPage(page, WIDE)
    // The board's middle is the middle card's, so 100 % centres on it.
    for (const [content, rect] of [
      ['Left card', '[-6000,0,240,120]'],
      ['Middle card', '[0,0,240,120]'],
      ['Right card', '[6000,0,240,120]'],
    ] as const) {
      const id = await seedBlock(page, pageId, content)
      await ipc(page, 'set_property', { blockId: id, key: 'canvas_rect', value: text(rect) })
    }
    await openPage(page, WIDE)
    await expect(cards(page)).toHaveText(['Left card', 'Middle card', 'Right card'])

    await page.getByTestId('canvas-zoom-actual').click()
    await expect(cards(page)).toHaveText(['Middle card'])

    await page.getByTestId('canvas-zoom-reset').click()
    await expect(cards(page)).toHaveText(['Left card', 'Middle card', 'Right card'])

    // Ctrl + wheel from 100 % to 12.5 % within one frame: the cards it brings in are drawn in the
    // frame it lands in, not the one after.
    await page.getByTestId('canvas-zoom-actual').click()
    await expect(cards(page)).toHaveText(['Middle card'])
    const drawnNextFrame = await viewport(page).evaluate(
      (el) =>
        new Promise<number>((resolve) => {
          const r = el.getBoundingClientRect()
          // Twelve steps, each by the most one wheel event zooms, a quarter of a halving: ÷8.
          for (let i = 0; i < 12; i++) {
            el.dispatchEvent(
              new WheelEvent('wheel', {
                bubbles: true,
                cancelable: true,
                ctrlKey: true,
                deltaY: 12.5,
                clientX: r.x + r.width / 2,
                clientY: r.y + r.height / 2,
              }),
            )
          }
          // Runs after the camera's frame callback, in the same frame, before it paints.
          requestAnimationFrame(() =>
            resolve(document.querySelectorAll('[data-testid="canvas-card"]').length),
          )
        }),
    )
    expect(drawnNextFrame).toBe(3)
  })

  test('the board opens with text that runs past its card’s rect in view, and a card added then moves no camera', async ({
    page,
  }) => {
    const pageId = await seedCanvasPage(page, TALL)
    const lines = Array.from({ length: 30 }, (_, i) => `Line ${i + 1}`)
    const id = await seedBlock(page, pageId, lines.join('\n'))
    await ipc(page, 'set_property', {
      blockId: id,
      key: 'canvas_rect',
      value: text('[0,0,240,120]'),
    })
    await openPage(page, TALL)
    const last = cards(page).getByText('Line 30', { exact: true })
    // Not 1: the board is scaled to fractions of a pixel.
    await expect(last).toBeInViewport({ ratio: 0.99 })

    // The one fit is the opening's: a card added later moves nothing.
    const world = page.getByTestId('canvas-world')
    const camera = await world.evaluate((el) => el.style.transform)
    const view = await box(viewport(page))
    await page.mouse.dblclick(view.x + 120, view.y + 120)
    await expect(cards(page)).toHaveCount(2)
    await expect(cards(page).locator('.ProseMirror')).toBeFocused()
    await page.keyboard.type('New card')
    await expect(cards(page).filter({ hasText: 'New card' })).toBeVisible()
    expect(await world.evaluate((el) => el.style.transform)).toBe(camera)
  })

  test('a card whose text runs past its rect stays drawn while its text is in view', async ({
    page,
  }) => {
    const pageId = await seedCanvasPage(page, TALL)
    const lines = Array.from({ length: 150 }, (_, i) => `Line ${i + 1}`)
    const id = await seedBlock(page, pageId, lines.join('\n'))
    await ipc(page, 'set_property', {
      blockId: id,
      key: 'canvas_rect',
      value: text('[0,0,240,120]'),
    })
    await openPage(page, TALL)
    const tall = cards(page)
    await expect(tall).toHaveCount(1)
    const view = await box(viewport(page))
    // At 100 % on the card's middle: the rect is far above the viewport.
    await page.getByTestId('canvas-zoom-actual').click()
    await expect(tall.getByText('Line 75', { exact: true })).toBeInViewport()
    const world = page.getByTestId('canvas-world')
    const before = await world.getAttribute('style')

    await page.mouse.move(view.x + view.width / 2, view.y + view.height / 2)
    await page.mouse.wheel(0, -100)
    await expect.poll(() => world.getAttribute('style')).not.toBe(before)
    // The camera hands the pan to the store a frame later.
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    )
    await expect(tall).toHaveCount(1)
    await expect(tall.getByText('Line 70', { exact: true })).toBeInViewport()
  })

  test('a card shows its task: the checkbox, a finished one struck through, its priority and dates; axe passes on every tint', async ({
    page,
  }) => {
    const pageId = await seedCanvasPage(page, TASKS)
    const seedTask = async (content: string, x: number, state: string, color?: string) => {
      const blockId = await seedBlock(page, pageId, content)
      await ipc(page, 'set_property', {
        blockId,
        key: 'canvas_rect',
        value: text(`[${x},0,240,120]`),
      })
      if (color !== undefined) {
        await ipc(page, 'set_property', { blockId, key: 'canvas_color', value: text(color) })
      }
      await ipc(page, 'set_todo_state', { blockId, state })
      await ipc(page, 'set_priority', { blockId, level: '2' })
      await ipc(page, 'set_due_date', { blockId, date: '2020-01-02' })
      await seedBlock(page, blockId, 'Nested')
    }
    await seedTask('Open task', 0, 'TODO')
    await seedTask('Finished task', 280, 'DONE')
    await seedTask('Finished in rose', 560, 'DONE', 'rose')
    await settleBackend(page)
    await openPage(page, TASKS)
    await expect(cards(page)).toHaveCount(3)

    const open = card(page, 'Open task')
    await expect(open.getByTestId('task-checkbox-todo')).toBeVisible()
    await expect(open.getByTestId('priority-badge')).toHaveText('P2')
    await expect(open.locator('.due-date-chip')).toBeVisible()
    await expect(open.locator('.line-through')).toHaveCount(0)
    const finished = card(page, 'Finished task')
    await expect(finished.getByTestId('task-checkbox-done')).toBeVisible()
    await expect(finished.locator('.line-through')).toHaveText('Finished task')
    expect(await axeViolations(page, '[data-testid="canvas-view"]')).toEqual([])

    // Zoomed out to titles the state still shows.
    for (let i = 0; i < 5; i++) await page.keyboard.press('-')
    await expect(finished.getByTestId('canvas-card-title')).toBeVisible()
    await expect(finished.getByTestId('task-checkbox-done')).toBeVisible()
    await expect(open.getByTestId('priority-badge')).toHaveCount(0)
    expect(await axeViolations(page, '[data-testid="canvas-view"]')).toEqual([])
  })

  test('a canvas opened from the palette over another takes the keys', async ({ page }) => {
    await seedBoard(page)
    await seedBlock(page, await seedCanvasPage(page, TALL), 'Lone card')
    await openPage(page, BOARD)
    await expect(viewport(page)).toBeFocused()

    await page.keyboard.press('Control+k')
    await page.getByRole('dialog').getByRole('combobox').fill(TALL)
    await expect(page.getByRole('option', { name: TALL }).first()).toHaveAttribute(
      'aria-selected',
      'true',
    )
    await page.keyboard.press('Enter')
    await expect(cards(page)).toHaveText(['Lone card'])
    await expect(viewport(page)).toBeFocused()
  })

  test('the populated canvas passes axe', async ({ page }) => {
    await seedBoard(page)
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(3)

    // Fitted, this board is in the far tier; the tiered board's test scans the near tier.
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
