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
 * #7214 slice 4 — the cards of a canvas page from the keyboard and a screen reader: Tab and
 * Shift+Tab select them in reading order, rows top to bottom and each row left to right, whatever
 * their order on the page, and past the last card Tab leaves the canvas. Each card is named by its
 * first line and says it is selected; a delete is announced, and the card is in the Trash after
 * leaving the page and returning.
 */

const SCOPE = { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL }
const BOARD = 'Keyboard canvas board'

/** In sibling order Gamma at (0, 300), Beta at (400, 0) and Alpha at (0, 0), each 240 × 120. */
async function seedBoard(page: Page): Promise<void> {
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
  for (const [content, rect] of [
    ['Gamma card', '[0,300,240,120]'],
    ['Beta card', '[400,0,240,120]'],
    ['Alpha card', '[0,0,240,120]'],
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
  }
  await settleBackend(page)
}

const viewport = (page: Page): Locator => page.getByTestId('canvas-viewport')
const cards = (page: Page): Locator => page.getByRole('treeitem')
const selectedCard = (page: Page): Locator => page.getByRole('treeitem', { selected: true })

test.describe('Canvas cards from the keyboard (#7214) @canvas @pages', () => {
  test.beforeEach(async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await waitForBoot(page)
  })

  test('Tab and Shift+Tab select the cards in reading order, and leave the canvas past either end', async ({
    page,
  }) => {
    await seedBoard(page)
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(3)
    await viewport(page).focus()

    for (const name of ['Alpha card', 'Beta card', 'Gamma card']) {
      await page.keyboard.press('Tab')
      await expect(selectedCard(page)).toHaveAccessibleName(name)
      await expect(viewport(page)).toBeFocused()
    }
    // No keyboard trap: past the last card Tab is the browser's.
    await page.keyboard.press('Tab')
    await expect(viewport(page)).not.toBeFocused()
    await expect(selectedCard(page)).toHaveAccessibleName('Gamma card')

    await viewport(page).focus()
    for (const name of ['Beta card', 'Alpha card']) {
      await page.keyboard.press('Shift+Tab')
      await expect(selectedCard(page)).toHaveAccessibleName(name)
    }

    await page.keyboard.press('Shift+Tab')
    await expect(viewport(page)).not.toBeFocused()
    await expect(selectedCard(page)).toHaveAccessibleName('Alpha card')
  })

  test('Delete on a card Tab selected sends it to the Trash and says so; axe passes', async ({
    page,
  }) => {
    await seedBoard(page)
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(3)
    await viewport(page).focus()
    await page.keyboard.press('Tab')
    await page.keyboard.press('Tab')
    await expect(selectedCard(page)).toHaveAccessibleName('Beta card')
    expect(await axeViolations(page, '[data-testid="canvas-view"]')).toEqual([])

    await page.keyboard.press('Delete')
    await expect(cards(page)).toHaveCount(2)
    await expect(page.locator('#sr-announcer')).toHaveText('1 card deleted')

    await reopenPage(page, BOARD)
    await expect(cards(page)).toHaveCount(2)
    await expect(page.getByRole('treeitem', { name: 'Beta card' })).toHaveCount(0)
    const trashed = await ipc<{ items: Array<{ content: string | null }> }>(page, 'list_trash', {
      cursor: null,
      limit: 100,
      scope: SCOPE,
    })
    expect(trashed.items.map((row) => row.content)).toEqual(['Beta card'])
  })
})
