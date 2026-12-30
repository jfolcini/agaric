// @real-backend
import type { Locator, Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  axeViolations,
  caretSettled,
  expect,
  ipc,
  openPage,
  reopenPage,
  settleBackend,
  test,
  waitForBoot,
} from './helpers'

/**
 * #7214 slice 3b — a card is added on the canvas by a double-click on empty canvas, the *Add card*
 * button or `N`, the button and `N` at the first free spot from the middle of the view, and opens
 * for editing. A card left blank when its edit ends is removed, and the next Ctrl+Z is the action
 * before it; text typed in it stays, a typed list marker included. The card
 * is a block the real backend stores, with its `canvas_rect`: each test reads it back after leaving
 * the page and returning.
 */

const SCOPE = { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL }
const BOARD = 'Growing canvas board'
const EMPTY = 'Bare canvas board'

/** A canvas page holding `cards`, each its text and its `canvas_rect`; returns the page's id. */
async function seedCanvas(
  page: Page,
  title: string,
  cards: ReadonlyArray<readonly [content: string, rect: string]>,
): Promise<string> {
  const pageId = await ipc<string>(page, 'create_page_in_space', {
    parentId: null,
    content: title,
    spaceId: SEED_IDS.SPACE_PERSONAL,
  })
  await ipc(page, 'set_property', {
    blockId: pageId,
    key: 'canvas',
    value: { value_text: 'true' },
  })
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
  }
  await settleBackend(page)
  return pageId
}

/** Alpha at (0, 0) and Beta at (400, 0), each 240 × 120. */
const seedBoard = (page: Page): Promise<string> =>
  seedCanvas(page, BOARD, [
    ['Alpha card', '[0,0,240,120]'],
    ['Beta card', '[400,0,240,120]'],
  ])

const viewport = (page: Page): Locator => page.getByTestId('canvas-viewport')
const cards = (page: Page): Locator => page.getByTestId('canvas-card')
const card = (page: Page, content: string): Locator => cards(page).filter({ hasText: content })
/** The open editor, which only the card being edited holds. */
const editor = (page: Page): Locator => cards(page).locator('.ProseMirror')

/** The editor is open, focused, and done taking the focus (see `canvas-edit.spec.ts`). */
async function editing(page: Page): Promise<void> {
  await expect(editor(page)).toBeFocused()
  await caretSettled(page)
}

/** The blocks the backend holds for the page, in sibling order. */
async function storedRows(
  page: Page,
  pageId: string,
): Promise<Array<{ id: string; content: string | null }>> {
  const { blocks } = await ipc<{ blocks: Array<{ id: string; content: string | null }> }>(
    page,
    'load_page_subtree',
    { rootBlockId: pageId, scope: SCOPE },
  )
  return blocks
}

/** The text the backend holds for each block of the page, in sibling order. */
const storedBlocks = async (page: Page, pageId: string): Promise<Array<string | null>> =>
  (await storedRows(page, pageId)).map((block) => block.content)

/** Select Alpha and move it one step right: the action before a card is made. */
async function nudgeAlpha(page: Page): Promise<void> {
  await card(page, 'Alpha card').click()
  await page.keyboard.press('ArrowRight')
  await expect.poll(() => place(card(page, 'Alpha card'))).toEqual([10, 0])
}

/** Where the canvas draws a card, in world pixels. */
async function place(el: Locator): Promise<[x: number, y: number]> {
  const [x = Number.NaN, y = Number.NaN] = await el.evaluate((node) =>
    [...(node as HTMLElement).style.transform.matchAll(/-?\d+(?:\.\d+)?/g)].map(Number),
  )
  return [x, y]
}

const snap = (v: number): number => Math.round(v / 10) * 10

/**
 * A point of empty canvas `below` world pixels under Alpha's centre, on screen, and the world
 * place of a card centred on it. The board opens fitted, so the zoom is read from Alpha's width.
 */
async function belowAlpha(
  page: Page,
  below: number,
): Promise<{ x: number; y: number; at: [number, number] }> {
  const box = await card(page, 'Alpha card').boundingBox()
  if (box === null) throw new Error('no layout box')
  const k = box.width / 240
  return {
    x: box.x + box.width / 2,
    y: box.y + box.height / 2 + below * k,
    // Alpha's centre is world (120, 60); a new card is 240 × 120.
    at: [snap(120 - 120), snap(60 + below - 60)],
  }
}

test.describe('Canvas cards: create (#7214) @canvas @pages @editor', () => {
  test.beforeEach(async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await waitForBoot(page)
  })

  test('a double-click on empty canvas adds a card there, and its text is there after leaving the page and returning', async ({
    page,
  }) => {
    const pageId = await seedBoard(page)
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(2)

    const spot = await belowAlpha(page, 250)
    await page.mouse.dblclick(spot.x, spot.y)
    await editing(page)
    await expect(cards(page)).toHaveCount(3)
    await page.keyboard.type('Hello')
    await page.keyboard.press('Escape')

    await expect(editor(page)).toHaveCount(0)
    await expect(card(page, 'Hello')).toHaveAttribute('data-selected', '')
    await expect
      .poll(() => storedBlocks(page, pageId))
      .toEqual(['Alpha card', 'Beta card', 'Hello'])

    await reopenPage(page, BOARD)
    await expect(cards(page)).toHaveCount(3)
    await expect(card(page, 'Hello')).toHaveCount(1)
    await expect.poll(() => place(card(page, 'Hello'))).toEqual(spot.at)
  })

  test('a card left blank goes when its edit ends, and the next Ctrl+Z undoes the action before it', async ({
    page,
  }) => {
    const pageId = await seedBoard(page)
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(2)
    await nudgeAlpha(page)

    const spot = await belowAlpha(page, 250)
    await page.mouse.dblclick(spot.x, spot.y)
    await editing(page)
    await expect(cards(page)).toHaveCount(3)
    await page.keyboard.press('Escape')

    await expect(cards(page)).toHaveCount(2)
    await expect.poll(() => storedBlocks(page, pageId)).toEqual(['Alpha card', 'Beta card'])
    await expect(viewport(page)).toBeFocused()
    await page.keyboard.press('Control+z')
    await expect.poll(() => place(card(page, 'Alpha card'))).toEqual([0, 0])
    await expect(cards(page)).toHaveCount(2)

    await reopenPage(page, BOARD)
    await expect(cards(page)).toHaveCount(2)
    await expect.poll(() => place(card(page, 'Alpha card'))).toEqual([0, 0])
  })

  test('a card left blank goes, and Ctrl+Z undoes a write from elsewhere made before it', async ({
    page,
  }) => {
    const pageId = await seedBoard(page)
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(2)
    // A write of this visit the page has no undo entry for.
    const beta = (await storedRows(page, pageId))[1]?.id as string
    await ipc(page, 'set_property', {
      blockId: beta,
      key: 'canvas_rect',
      value: { value_text: '[400,200,240,120]' },
    })
    await settleBackend(page)

    await viewport(page).press('n')
    await editing(page)
    await expect(cards(page)).toHaveCount(3)
    await page.keyboard.press('Escape')
    await expect(cards(page)).toHaveCount(2)
    await expect(viewport(page)).toBeFocused()
    await page.keyboard.press('Control+z')

    await expect(page.getByText('Undid property change')).toBeVisible()
    await expect(cards(page)).toHaveCount(2)
    await reopenPage(page, BOARD)
    await expect(cards(page)).toHaveCount(2)
    await expect.poll(() => place(card(page, 'Beta card'))).toEqual([400, 0])
    await expect.poll(() => storedBlocks(page, pageId)).toEqual(['Alpha card', 'Beta card'])
  })

  test('a card left blank after leaving the page and returning goes, and Ctrl+Z leaves the earlier nudge alone', async ({
    page,
  }) => {
    const pageId = await seedBoard(page)
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(2)
    await nudgeAlpha(page)
    await settleBackend(page)
    await reopenPage(page, BOARD)
    await expect.poll(() => place(card(page, 'Alpha card'))).toEqual([10, 0])

    await viewport(page).press('n')
    await editing(page)
    await expect.poll(() => storedBlocks(page, pageId)).toHaveLength(3)
    await page.keyboard.press('Escape')
    await expect(cards(page)).toHaveCount(2)
    await expect.poll(() => storedBlocks(page, pageId)).toHaveLength(2)
    await expect(viewport(page)).toBeFocused()
    await page.keyboard.press('Control+z')

    await expect(page.getByText('Nothing left to undo from this visit.')).toBeVisible()
    await expect(cards(page)).toHaveCount(2)
    await reopenPage(page, BOARD)
    await expect(cards(page)).toHaveCount(2)
    await expect.poll(() => place(card(page, 'Alpha card'))).toEqual([10, 0])
    await expect.poll(() => storedBlocks(page, pageId)).toEqual(['Alpha card', 'Beta card'])
  })

  test('a card whose saved text is erased goes, and Ctrl+Z undoes the action before it', async ({
    page,
  }) => {
    const pageId = await seedBoard(page)
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(2)
    await nudgeAlpha(page)

    const spot = await belowAlpha(page, 250)
    await page.mouse.dblclick(spot.x, spot.y)
    await editing(page)
    await page.keyboard.type('Hel')
    await expect.poll(() => storedBlocks(page, pageId)).toEqual(['Alpha card', 'Beta card', 'Hel'])
    for (let i = 0; i < 3; i++) await page.keyboard.press('Backspace')
    await page.keyboard.press('Escape')
    await expect(cards(page)).toHaveCount(2)
    await expect.poll(() => storedBlocks(page, pageId)).toEqual(['Alpha card', 'Beta card'])

    await expect(viewport(page)).toBeFocused()
    await page.keyboard.press('Control+z')
    await expect.poll(() => place(card(page, 'Alpha card'))).toEqual([0, 0])
    await expect(page.getByText('Undid move: “Alpha card”')).toBeVisible()
    await expect(page.getByText('Undid delete')).toHaveCount(0)
    await expect(cards(page)).toHaveCount(2)
    await reopenPage(page, BOARD)
    await expect(cards(page)).toHaveCount(2)
    await expect.poll(() => storedBlocks(page, pageId)).toEqual(['Alpha card', 'Beta card'])
  })

  test('two cards made at once: the blank one goes, and each Ctrl+Z after is one step back', async ({
    page,
  }) => {
    const pageId = await seedBoard(page)
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(2)
    await nudgeAlpha(page)

    // Two creates: the editor opens in the first and moves to the second, leaving the first blank.
    await page.getByRole('button', { name: 'Add card' }).dblclick()
    await editing(page)
    await expect.poll(() => storedBlocks(page, pageId)).toHaveLength(3)
    await page.keyboard.type('Second')
    await page.keyboard.press('Escape')
    await expect
      .poll(() => storedBlocks(page, pageId))
      .toEqual(['Alpha card', 'Beta card', 'Second'])

    await expect(viewport(page)).toBeFocused()
    await page.keyboard.press('Control+z')
    await expect.poll(() => storedBlocks(page, pageId)).toEqual(['Alpha card', 'Beta card'])
    await page.keyboard.press('Control+z')
    await expect.poll(() => place(card(page, 'Alpha card'))).toEqual([0, 0])
    await expect(page.getByText('Undid move: “Alpha card”')).toBeVisible()
    await expect(page.getByText(/Undo failed/)).toHaveCount(0)
    await expect(cards(page)).toHaveCount(2)
  })

  test('one Ctrl+Z takes a new card and its text away', async ({ page }) => {
    const pageId = await seedBoard(page)
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(2)

    const spot = await belowAlpha(page, 250)
    await page.mouse.dblclick(spot.x, spot.y)
    await editing(page)
    await page.keyboard.type('Hel')
    // Typing that pauses is saved before the edit ends (`useDebouncedContentCommit`).
    await expect.poll(() => storedBlocks(page, pageId)).toEqual(['Alpha card', 'Beta card', 'Hel'])
    await page.keyboard.type('lo')
    await page.keyboard.press('Escape')
    await expect
      .poll(() => storedBlocks(page, pageId))
      .toEqual(['Alpha card', 'Beta card', 'Hello'])

    await expect(viewport(page)).toBeFocused()
    await page.keyboard.press('Control+z')
    await expect(cards(page)).toHaveCount(2)
    await expect.poll(() => storedBlocks(page, pageId)).toEqual(['Alpha card', 'Beta card'])
  })

  for (const [how, add] of [
    ['N', (page: Page) => viewport(page).press('n')],
    ['Add card', (page: Page) => page.getByRole('button', { name: 'Add card' }).click()],
  ] as const) {
    test(`${how} adds a card at the first free spot from the middle of the view`, async ({
      page,
    }) => {
      const pageId = await seedBoard(page)
      await openPage(page, BOARD)
      await expect(cards(page)).toHaveCount(2)
      await viewport(page).focus()

      await add(page)
      await editing(page)
      await page.keyboard.type(`Made by ${how}`)
      await page.keyboard.press('Escape')

      // The board's middle, world (320, 60), less half a card, is Alpha's and Beta's; the next
      // spot tried, one step down, is free.
      await expect.poll(() => place(card(page, `Made by ${how}`))).toEqual([200, 200])
      await reopenPage(page, BOARD)
      await expect(card(page, `Made by ${how}`)).toHaveCount(1)
      await expect
        .poll(() => storedBlocks(page, pageId))
        .toEqual(['Alpha card', 'Beta card', `Made by ${how}`])
    })
  }

  test('a typed list marker stays text of the card', async ({ page }) => {
    const pageId = await seedBoard(page)
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(2)
    const spot = await belowAlpha(page, 250)

    await page.mouse.dblclick(spot.x, spot.y)
    await editing(page)
    await page.keyboard.type('- x')
    await expect(editor(page)).toHaveText('- x')
    await page.keyboard.press('Escape')
    await expect(editor(page)).toHaveCount(0)
    await expect
      .poll(() => storedBlocks(page, pageId))
      .toEqual(['Alpha card', 'Beta card', '\\- x'])

    await reopenPage(page, BOARD)
    await expect(cards(page)).toHaveCount(3)
    await expect(cards(page).nth(2)).toHaveText('- x')
  })

  test('the empty canvas offers Add card and passes axe', async ({ page }) => {
    const pageId = await seedCanvas(page, EMPTY, [])
    await openPage(page, EMPTY)
    const empty = page.getByRole('heading', { name: 'No cards yet' })
    await expect(empty).toBeVisible()
    await expect(page.getByText('Double-click anywhere to add a card.')).toBeVisible()
    expect(await axeViolations(page, '[data-testid="canvas-view"]')).toEqual([])

    await page
      .locator('[data-slot="empty-state-action"]')
      .getByRole('button', { name: 'Add card' })
      .click()
    await editing(page)
    await page.keyboard.type('First')
    await page.keyboard.press('Escape')

    await expect(empty).toHaveCount(0)
    await expect.poll(() => storedBlocks(page, pageId)).toEqual(['First'])
    expect(await axeViolations(page, '[data-testid="canvas-view"]')).toEqual([])
  })
})
