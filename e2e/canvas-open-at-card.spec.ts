import type { Locator, Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  expect,
  expectSearchListed,
  ipc,
  navigateToView,
  openPage,
  settleBackend,
  test,
  waitForBoot,
} from './helpers'

/**
 * #7214 slice 12 — a canvas page opened at a card. A search result for a card's text opens the
 * canvas with that card selected and centred, though the board alone would open fitted; the card
 * menu's *Open in Blocks view* goes the other way, to the outline with the block's editor open.
 * The real backend indexes the text, stores the layout and serves both views.
 */

const SCOPE = { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL }
const BOARD = 'Open at card board'
// `quartzite` is in no seed block, so a search finds only this card.
const FAR = 'Far card quartzite'

/** A canvas with Alpha at (0, 0) and Far at (4000, 3000), each 240 × 120; their ids. */
async function seedBoard(page: Page): Promise<{ alpha: string; far: string }> {
  const pageId = await ipc<string>(page, 'create_page_in_space', {
    parentId: null,
    content: BOARD,
    spaceId: SEED_IDS.SPACE_PERSONAL,
  })
  await ipc(page, 'set_property', { blockId: pageId, key: 'canvas', value: { value_text: 'true' } })
  const ids: string[] = []
  for (const [content, rect] of [
    ['Alpha card', '[0,0,240,120]'],
    [FAR, '[4000,3000,240,120]'],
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
  const [alpha = '', far = ''] = ids
  return { alpha, far }
}

const viewport = (page: Page): Locator => page.getByTestId('canvas-viewport')
const card = (page: Page, content: string): Locator =>
  page.getByTestId('canvas-card').filter({ hasText: content })
const selectedCard = (page: Page): Locator => page.getByRole('treeitem', { selected: true })

/** How far `el`'s centre lies from the canvas viewport's, in screen pixels, each way. */
async function offCentre(page: Page, el: Locator): Promise<[dx: number, dy: number]> {
  const [a, b] = await Promise.all([el.boundingBox(), viewport(page).boundingBox()])
  if (a === null || b === null) throw new Error('no layout box')
  return [
    Math.round(a.x + a.width / 2 - (b.x + b.width / 2)),
    Math.round(a.y + a.height / 2 - (b.y + b.height / 2)),
  ]
}

test.describe('A canvas page opened at a card (#7214) @canvas @pages @search', () => {
  test.beforeEach(async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await waitForBoot(page)
  })

  test('a search result for a card opens the canvas with the card selected and in view', async ({
    page,
  }) => {
    const { far } = await seedBoard(page)

    await navigateToView(page, 'Search')
    await expectSearchListed(page, 'quartzite', [far])
    await page.getByTestId(`search-result-row-${far}`).click()

    await expect(page.locator('[aria-label="Page title"]')).toHaveText(BOARD)
    await expect(selectedCard(page)).toHaveAccessibleName(FAR)
    await expect(selectedCard(page)).toHaveAttribute('data-card-id', far)
    await expect(viewport(page)).toBeFocused()
    // Centred, at 100 %: the board fitted would show both cards at under a tenth of that.
    await expect.poll(() => offCentre(page, card(page, FAR))).toEqual([0, 0])
    await expect(card(page, FAR)).toBeInViewport()
    expect((await card(page, FAR).boundingBox())?.width).toBe(240)
  })

  test('Open in Blocks view on a card shows the outline with that block’s editor open', async ({
    page,
  }) => {
    const { alpha } = await seedBoard(page)
    await openPage(page, BOARD)
    await expect(viewport(page)).toBeVisible()

    await card(page, 'Alpha card').click()
    await expect(selectedCard(page)).toHaveAccessibleName('Alpha card')
    await page.getByRole('button', { name: 'More actions', exact: true }).click()
    await page.getByRole('button', { name: 'Open in Blocks view', exact: true }).click()

    await expect(viewport(page)).toHaveCount(0)
    await expect(
      page.getByRole('radiogroup', { name: 'Editing mode' }).getByRole('radio', { name: 'Blocks' }),
    ).toBeChecked()
    await expect(page.getByTestId('block-editor')).toHaveAttribute('data-block-id', alpha)
    await expect(page.getByTestId('block-editor')).toBeInViewport()
  })
})
