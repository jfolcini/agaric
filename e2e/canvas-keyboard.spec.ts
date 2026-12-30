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
 * The cards of a canvas page from the keyboard and a screen reader: Tab and
 * Shift+Tab select them in reading order, rows top to bottom and each row left to right, whatever
 * their order on the page, and past the last card Tab leaves the canvas. Each card is named by its
 * first line and says it is selected; a delete is announced, and the card is in the Trash after
 * leaving the page and returning. F6, or Alt+F10, takes the keyboard into the selection's toolbar.
 * Slice 11: the card menu's *Connect to…* and *Connections* connect two cards and select a
 * connector from the keyboard alone.
 */

const SCOPE = { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL }
const BOARD = 'Keyboard canvas board'

/**
 * In sibling order Gamma at (0, 300), Beta at (400, 0) and Alpha at (0, 0), each 240 × 120;
 * their ids by text.
 */
async function seedBoard(page: Page): Promise<Record<string, string>> {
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
  const ids: Record<string, string> = {}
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
    ids[content] = id
  }
  await settleBackend(page)
  return ids
}

/** The text property `key` the backend holds for a block. */
async function stored(page: Page, blockId: string, key: string): Promise<string | null> {
  const rows = await ipc<Record<string, Array<{ key: string; value_text: string | null }>>>(
    page,
    'get_batch_properties',
    { blockIds: [blockId] },
  )
  return rows[blockId]?.find((row) => row.key === key)?.value_text ?? null
}

const viewport = (page: Page): Locator => page.getByTestId('canvas-viewport')
const cards = (page: Page): Locator => page.getByRole('treeitem')
const selectedCard = (page: Page): Locator => page.getByRole('treeitem', { selected: true })

/** Open the page through `Ctrl+T`'s search, by its keys. */
async function openWithKeys(page: Page, title: string): Promise<void> {
  await page.keyboard.press('Control+t')
  await page.getByTestId('command-palette-input').fill(title)
  await expect(page.locator('[cmdk-item][data-value^="page:"][aria-selected="true"]')).toHaveText(
    new RegExp(title),
  )
  await page.keyboard.press('Enter')
}

test.describe('Canvas cards from the keyboard (#7214) @canvas @pages', () => {
  test.beforeEach(async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await waitForBoot(page)
  })

  for (const [how, open] of [
    ['from the list', openPage],
    ['with the keyboard alone', openWithKeys],
  ] as const) {
    test(`a canvas opened ${how} hears its keys at once, with no frame round it`, async ({
      page,
    }) => {
      await seedBoard(page)
      await open(page, BOARD)
      await expect(cards(page)).toHaveCount(3)
      await expect(viewport(page)).toBeFocused()
      await expect(viewport(page)).toHaveCSS('outline-style', 'none')

      await page.keyboard.press('n')
      await expect(cards(page)).toHaveCount(4)
      await expect(page.locator('[data-card-editor] .ProseMirror')).toBeFocused()
    })
  }

  test('a zoom button pressed with the mouse gives the canvas its keys back, and one pressed with a key keeps the focus', async ({
    page,
  }) => {
    await seedBoard(page)
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(3)
    await page.keyboard.press('Tab')
    await expect(selectedCard(page)).toHaveAccessibleName('Alpha card')

    const zoomIn = page.getByTestId('canvas-zoom-in')
    await zoomIn.click()
    await expect(viewport(page)).toBeFocused()
    await zoomIn.focus()
    await page.keyboard.press('Enter')
    await expect(zoomIn).toBeFocused()

    await zoomIn.click()
    await expect(viewport(page)).toBeFocused()
    await page.keyboard.press('Delete')
    await expect(cards(page)).toHaveCount(2)
  })

  test('the frame of the focused canvas shows while nothing is selected, and not round a selected card or connector', async ({
    page,
  }) => {
    const ids = await seedBoard(page)
    await ipc(page, 'set_canvas_properties', {
      writes: [{ blockId: ids['Alpha card'], key: `canvas_edge_${ids['Beta card']}`, value: '{}' }],
    })
    await settleBackend(page)
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(3)
    const frame = (style: string): Promise<void> =>
      expect(viewport(page)).toHaveCSS('outline-style', style)

    await page.keyboard.press('Tab')
    await expect(selectedCard(page)).toHaveAccessibleName('Alpha card')
    await frame('none')
    await page.keyboard.press('Escape')
    await expect(selectedCard(page)).toHaveCount(0)
    await frame('solid')

    await page.keyboard.press('Tab')
    await page.keyboard.press('Shift+F10')
    await page.getByRole('button', { name: 'Connections', exact: true }).click()
    await page.getByRole('button', { name: 'To Beta card', exact: true }).click()
    await expect(page.getByTestId('canvas-edge')).toHaveAttribute('data-selected', '')
    await expect(viewport(page)).toBeFocused()
    await frame('none')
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
      includeEmpty: false,
    })
    expect(trashed.items.map((row) => row.content)).toEqual(['Beta card'])
  })

  test('keyboard only: F6 on a Tab-selected card colours that card and no other', async ({
    page,
  }) => {
    const ids = await seedBoard(page)
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(3)
    await viewport(page).focus()
    await page.keyboard.press('Tab')
    await page.keyboard.press('Tab')
    await expect(selectedCard(page)).toHaveAccessibleName('Beta card')

    await page.keyboard.press('F6')
    const toolbar = page.getByRole('toolbar', { name: 'Card style' })
    await expect(toolbar.getByRole('radio', { name: 'Rectangle' })).toBeFocused()
    // On to the colours, whose first is Emerald; Blue is next.
    await page.keyboard.press('Tab')
    await page.keyboard.press('ArrowRight')
    await expect(toolbar.getByRole('radio', { name: 'Blue', exact: true })).toBeFocused()
    await page.keyboard.press('Space')
    await expect(page.getByRole('treeitem', { name: 'Beta card' })).toHaveAttribute(
      'data-color',
      'blue',
    )
    await page.keyboard.press('Escape')
    await expect(viewport(page)).toBeFocused()
    await expect(selectedCard(page)).toHaveAccessibleName('Beta card')

    await reopenPage(page, BOARD)
    await expect(cards(page)).toHaveCount(3)
    await expect(page.getByRole('treeitem', { name: 'Beta card' })).toHaveAttribute(
      'data-color',
      'blue',
    )
    for (const name of ['Alpha card', 'Gamma card']) {
      await expect(page.getByRole('treeitem', { name })).not.toHaveAttribute('data-color')
    }
    expect(
      await Promise.all(
        ['Alpha card', 'Beta card', 'Gamma card'].map((name) =>
          stored(page, ids[name] ?? '', 'canvas_color'),
        ),
      ),
    ).toEqual([null, 'blue', null])
  })

  test('keyboard only: Connect to… stores a connector, listed under Connections after leaving and returning; axe passes', async ({
    page,
  }) => {
    const ids = await seedBoard(page)
    const [alpha = '', beta = ''] = [ids['Alpha card'], ids['Beta card']]
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(3)
    await viewport(page).focus()
    await page.keyboard.press('Tab')
    await expect(selectedCard(page)).toHaveAccessibleName('Alpha card')

    await page.keyboard.press('Shift+F10')
    const menu = page.getByRole('dialog', { name: 'More actions' })
    await expect(menu.getByRole('button', { name: 'Edit text' })).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(menu.getByRole('button', { name: 'Insert emoji…' })).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(menu.getByRole('button', { name: 'Connect to…' })).toBeFocused()
    await page.keyboard.press('Enter')
    const search = menu.getByRole('combobox', { name: 'Search cards' })
    await expect(search).toBeFocused()
    await page.keyboard.type('Beta')
    await expect(menu.getByRole('option')).toHaveText(['Beta card'])
    await page.keyboard.press('Enter')

    await expect(menu).toHaveCount(0)
    await expect(viewport(page)).toBeFocused()
    await expect(selectedCard(page)).toHaveCount(0)
    const edge = page.getByTestId('canvas-edge')
    await expect(edge).toHaveCount(1)
    await expect(edge).toHaveAttribute('data-selected', '')
    await expect(edge).toHaveAttribute('data-edge-source', alpha)
    await expect(edge).toHaveAttribute('data-edge-target', beta)
    await expect(page.locator('#sr-announcer')).toHaveText(
      'Connector from Alpha card to Beta card added',
    )

    await reopenPage(page, BOARD)
    await expect(cards(page)).toHaveCount(3)
    expect(await stored(page, alpha, `canvas_edge_${beta}`)).toBe('{}')
    // The canvas comes back as it was left, with the connector selected.
    await expect(edge).toHaveAttribute('data-selected', '')
    await viewport(page).focus()
    await page.keyboard.press('Escape')
    await expect(edge).not.toHaveAttribute('data-selected')
    await page.keyboard.press('Tab')
    await expect(selectedCard(page)).toHaveAccessibleName('Alpha card')
    await page.keyboard.press('Shift+F10')
    await expect(menu.getByRole('button', { name: 'Edit text' })).toBeFocused()
    await page.keyboard.press('Tab')
    await page.keyboard.press('Tab')
    await page.keyboard.press('Tab')
    await expect(menu.getByRole('button', { name: 'Connections' })).toBeFocused()
    await page.keyboard.press('Enter')
    const row = menu.getByRole('list', { name: 'Connections' }).getByRole('button')
    await expect(row).toHaveText(['To Beta card'])
    await expect(row).toBeFocused()
    expect(await axeViolations(page, '[data-testid="canvas-view"]')).toEqual([])
    expect(await axeViolations(page, '[role="dialog"]')).toEqual([])

    await page.keyboard.press('Enter')
    await expect(menu).toHaveCount(0)
    await expect(viewport(page)).toBeFocused()
    await expect(page.getByTestId('canvas-edge')).toHaveAttribute('data-selected')
    await expect(page.locator('#sr-announcer')).toHaveText(
      'Connector from Alpha card to Beta card selected',
    )
    // The connector's toolbar is a key away.
    await page.keyboard.press('F6')
    await expect(
      page.getByRole('toolbar', { name: 'Connector style' }).getByRole('radio', { name: 'Solid' }),
    ).toBeFocused()
  })
})
