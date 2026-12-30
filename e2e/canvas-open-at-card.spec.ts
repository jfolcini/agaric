// @real-backend
import type { Locator, Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  caretSettled,
  centerOf,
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
 * A canvas page opened at a card. A search result for a card's text opens the
 * canvas with that card selected and centred, though the board alone would open fitted; the card
 * menu's *Open in Blocks view* goes the other way, to the outline with the block's editor open.
 * A link in a card goes where a link goes: a `[[page]]` to its page, a `((block))` of the board
 * to its card, selected and centred. The real backend indexes the text, stores the layout, serves
 * both views and resolves the links.
 */

const SCOPE = { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL }
const BOARD = 'Open at card board'
// `quartzite` is in no seed block, so a search finds only this card.
const FAR = 'Far card quartzite'

/** Canvas page `title` with a card for each of `cards`, where its rect places it; their ids. */
async function seedCanvas(
  page: Page,
  title: string,
  cards: ReadonlyArray<readonly [content: string, rect: string]>,
): Promise<string[]> {
  const pageId = await ipc<string>(page, 'create_page_in_space', {
    parentId: null,
    content: title,
    spaceId: SEED_IDS.SPACE_PERSONAL,
  })
  await ipc(page, 'set_property', { blockId: pageId, key: 'canvas', value: { value_text: 'true' } })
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
  return ids
}

/** A canvas with Alpha at (0, 0) and Far at (4000, 3000), each 240 × 120; their ids. */
async function seedBoard(page: Page): Promise<{ alpha: string; far: string }> {
  const [alpha = '', far = ''] = await seedCanvas(page, BOARD, [
    ['Alpha card', '[0,0,240,120]'],
    [FAR, '[4000,3000,240,120]'],
  ])
  return { alpha, far }
}

const NESTED_BOARD = 'Nested cards board'
const LINK_BOARD = 'Linked cards board'
const LINK_TARGET = 'Canvas link target'

/**
 * A canvas whose Chips card, at (0, 0), links page `LINK_TARGET` and refers to its Linked card,
 * at (600, 400): near enough that the board opens with the cards' text drawn. The Linked card's id.
 */
async function seedLinkBoard(page: Page): Promise<string> {
  const target = await ipc<string>(page, 'create_page_in_space', {
    parentId: null,
    content: LINK_TARGET,
    spaceId: SEED_IDS.SPACE_PERSONAL,
  })
  const [chips = '', linked = ''] = await seedCanvas(page, LINK_BOARD, [
    ['Chips', '[0,0,240,120]'],
    ['Linked card', '[600,400,240,120]'],
  ])
  await ipc(page, 'edit_block', { blockId: chips, toText: `Chips [[${target}]] ((${linked}))` })
  await settleBackend(page)
  return linked
}

const viewport = (page: Page): Locator => page.getByTestId('canvas-viewport')
const card = (page: Page, content: string): Locator =>
  page.getByTestId('canvas-card').filter({ hasText: content })
const selectedCard = (page: Page): Locator => page.getByRole('treeitem', { selected: true })

/** How far `el`'s centre lies from the canvas viewport's, in screen pixels, each way. */
async function offCentre(page: Page, el: Locator): Promise<[dx: number, dy: number]> {
  const [a, b] = await Promise.all([el.boundingBox(), viewport(page).boundingBox()])
  if (a === null || b === null) throw new Error('no layout box')
  // `+ 0` turns the `-0` a hair left of or above the centre rounds to into the `0` toEqual wants.
  return [
    Math.round(a.x + a.width / 2 - (b.x + b.width / 2)) + 0,
    Math.round(a.y + a.height / 2 - (b.y + b.height / 2)) + 0,
  ]
}

test.describe('A canvas page opened at a card (#7214) @canvas @pages @search @editor', () => {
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

  test('a card with blocks nested under it says how many, and that opens the outline at it', async ({
    page,
  }) => {
    const { alpha } = await seedBoard(page)
    let parentId = alpha
    for (const content of ['Child', 'Grandchild']) {
      const { id } = await ipc<{ id: string }>(page, 'create_block', {
        blockType: 'content',
        content,
        parentId,
        index: null,
        scope: SCOPE,
        blockId: null,
      })
      parentId = id
    }
    await settleBackend(page)
    await openPage(page, BOARD)
    // Fitted, this board shows titles only; at 100 % on the card it is all there.
    await expect(viewport(page)).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(selectedCard(page)).toHaveAttribute('data-card-id', alpha)

    const nested = card(page, 'Alpha card').getByRole('button', { name: '+2 nested' })
    await expect(nested).toBeInViewport()
    await expect(page.getByTestId('canvas-card-nested')).toHaveCount(1)
    await nested.click()

    await expect(viewport(page)).toHaveCount(0)
    await expect(page.getByTestId('block-editor')).toHaveAttribute('data-block-id', alpha)
    await expect(page.getByText('Grandchild', { exact: true })).toBeVisible()
  })

  for (const edited of ['Alpha card', 'Beta card']) {
    test(`+1 nested on Beta, pressed while ${edited} is edited, saves that and opens the outline at Beta`, async ({
      page,
    }) => {
      const [, beta = ''] = await seedCanvas(page, NESTED_BOARD, [
        ['Alpha card', '[0,0,240,120]'],
        ['Beta card', '[400,0,240,120]'],
      ])
      await ipc(page, 'create_block', {
        blockType: 'content',
        content: 'Under beta',
        parentId: beta,
        index: null,
        scope: SCOPE,
        blockId: null,
      })
      await settleBackend(page)
      await openPage(page, NESTED_BOARD)

      await card(page, edited).dblclick()
      await expect(card(page, edited).locator('.ProseMirror')).toBeFocused()
      await caretSettled(page)
      await page.keyboard.press('End')
      await page.keyboard.type(' typed')
      await page.getByRole('button', { name: '+1 nested' }).click()

      await expect(viewport(page)).toHaveCount(0)
      await expect(page.getByTestId('block-editor')).toHaveAttribute('data-block-id', beta)
      await expect(page.locator('.page-editor')).toContainText(`${edited} typed`)
    })
  }

  test('a [[page]] link in a card opens its page, and a ((block)) ref selects and centres its card', async ({
    page,
  }) => {
    const linked = await seedLinkBoard(page)
    const linkedCard = page.locator(`[data-testid="canvas-card"][data-card-id="${linked}"]`)
    await openPage(page, LINK_BOARD)
    await expect(card(page, 'Chips').getByTestId('block-link-chip')).toHaveText(LINK_TARGET)

    await card(page, 'Chips').getByTestId('block-link-chip').click()
    await expect(page.locator('[aria-label="Page title"]')).toHaveText(LINK_TARGET)

    await page.getByRole('button', { name: 'Back', exact: true }).click()
    await expect(page.locator('[aria-label="Page title"]')).toHaveText(LINK_BOARD)
    // The canvas comes back as it was left: with the card whose link was followed selected.
    await expect(selectedCard(page)).toHaveCount(1)
    await expect(card(page, 'Chips')).toHaveAttribute('aria-selected', 'true')
    expect(await offCentre(page, linkedCard)).not.toEqual([0, 0])
    await card(page, 'Chips').getByTestId('block-ref-chip').click()
    await expect(selectedCard(page)).toHaveAttribute('data-card-id', linked)
    await expect.poll(() => offCentre(page, linkedCard)).toEqual([0, 0])
    await expect(page.locator('[aria-label="Page title"]')).toHaveText(LINK_BOARD)
  })

  test('a middle click, a Ctrl+click and a Shift+click on a link in a card open its page beside the canvas, which stays', async ({
    page,
  }) => {
    await seedLinkBoard(page)
    await openPage(page, LINK_BOARD)
    const chip = card(page, 'Chips').getByTestId('block-link-chip')
    await expect(chip).toHaveText(LINK_TARGET)
    const tabs = page.getByRole('tab', { name: LINK_TARGET })
    await expect(tabs).toHaveCount(0)

    await chip.click({ button: 'middle' })
    await expect(tabs).toHaveCount(1)
    await expect(viewport(page)).toBeVisible()

    // A pan that starts on the link carries it along under the pointer, which lets go of it there.
    const from = await centerOf(chip, 'link chip')
    await page.mouse.move(from.x, from.y)
    await page.mouse.down({ button: 'middle' })
    await page.mouse.move(from.x + 80, from.y + 60, { steps: 5 })
    await page.mouse.up({ button: 'middle' })
    await expect
      .poll(async () => Math.round((await centerOf(chip, 'link chip')).x - from.x))
      .toBe(80)
    await expect(tabs).toHaveCount(1)

    await chip.click({ modifiers: ['Control'] })
    await expect(tabs).toHaveCount(2)
    await expect(viewport(page)).toBeVisible()

    await chip.click({ modifiers: ['Shift'] })
    await expect(page.getByRole('complementary', { name: 'Side pane' })).toContainText(LINK_TARGET)
    await expect(viewport(page)).toBeVisible()
    await expect(tabs).toHaveCount(2)
  })
})
