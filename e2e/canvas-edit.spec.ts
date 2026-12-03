import type { Locator, Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  activeSuggestionPopup,
  axeViolations,
  expect,
  ipc,
  openPage,
  pasteText,
  reopenPage,
  settleBackend,
  test,
  waitForBoot,
} from './helpers'

/**
 * #7214 slice 3a — a card's text is edited on the canvas, in the one roving editor: Enter, F2 or a
 * double-click opens it in the card, Escape or a click outside saves and leaves the card selected,
 * and Enter in it breaks the line, the card staying one block. The text is the block's content,
 * which the real backend stores: each test reads it back, and the first after leaving the page and
 * returning.
 */

const SCOPE = { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL }
const BOARD = 'Editable canvas board'

interface Board {
  pageId: string
  alpha: string
  beta: string
}

/** Alpha at (0, 0) and Beta at (400, 0), each 240 × 120. */
async function seedBoard(page: Page): Promise<Board> {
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
  const [alpha = '', beta = ''] = ids
  return { pageId, alpha, beta }
}

const viewport = (page: Page): Locator => page.getByTestId('canvas-viewport')
const cards = (page: Page): Locator => page.getByTestId('canvas-card')
const card = (page: Page, content: string): Locator => cards(page).filter({ hasText: content })
/** The open editor, which only the card being edited holds. */
const editor = (page: Page): Locator => cards(page).locator('.ProseMirror')

/** The text the backend holds for each block of the page, in sibling order. */
async function storedBlocks(page: Page, pageId: string): Promise<Array<string | null>> {
  const { blocks } = await ipc<{ blocks: Array<{ content: string | null }> }>(
    page,
    'load_page_subtree',
    { rootBlockId: pageId, scope: SCOPE },
  )
  return blocks.map((block) => block.content)
}

/** The camera's zoom, read from the world's transform. */
const zoom = (page: Page): Promise<number> =>
  page
    .getByTestId('canvas-world')
    .evaluate((world) => Number(/scale\(([\d.]+)\)/.exec(world.style.transform)?.[1]))

/** Zoom to about `target` at the middle of the viewport, as Ctrl + wheel does. */
async function zoomTo(page: Page, target: number): Promise<void> {
  const box = await viewport(page).boundingBox()
  if (box === null) throw new Error('no layout box')
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  const from = await zoom(page)
  await page.keyboard.down('Control')
  // d3-zoom scales by 2 ^ (-deltaY / 50) with Ctrl held.
  await page.mouse.wheel(0, -50 * Math.log2(target / from))
  await page.keyboard.up('Control')
  await expect.poll(() => zoom(page)).toBeCloseTo(target, 1)
}

/** Where the open editor draws the gap before character `offset` of its text, on screen. */
function textPoint(
  page: Page,
  offset: number,
): Promise<{ x: number; y: number; top: number; bottom: number }> {
  return editor(page).evaluate((dom, at) => {
    const walker = document.createTreeWalker(dom, NodeFilter.SHOW_TEXT)
    let left = at
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const text = node as Text
      if (left < text.length) {
        const range = document.createRange()
        range.setStart(text, left)
        range.setEnd(text, left + 1)
        const rect = range.getBoundingClientRect()
        return {
          x: rect.left,
          y: rect.top + rect.height / 2,
          top: rect.top,
          bottom: rect.bottom,
        }
      }
      left -= text.length
    }
    throw new Error(`the editor's text is shorter than ${at}`)
  }, offset)
}

test.describe('Canvas cards: edit text (#7214) @canvas @pages @editor', () => {
  test.beforeEach(async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
  })

  test('text typed in a card is there after Escape and after leaving the page and returning', async ({
    page,
  }) => {
    await waitForBoot(page)
    const { pageId, alpha } = await seedBoard(page)
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(2)

    await card(page, 'Alpha card').click()
    await page.keyboard.press('Enter')
    await expect(editor(page)).toBeFocused()
    await expect(card(page, 'Alpha card')).toHaveAttribute('data-editing', '')
    await expect(editor(page)).toHaveCount(1)
    expect(await axeViolations(page, '[data-testid="canvas-view"]')).toEqual([])

    await page.keyboard.type(' edited')
    await page.keyboard.press('Escape')

    await expect(editor(page)).toHaveCount(0)
    await expect(viewport(page)).toBeFocused()
    await expect(card(page, 'Alpha card edited')).toHaveAttribute('data-selected', '')
    await expect.poll(() => storedBlocks(page, pageId)).toEqual(['Alpha card edited', 'Beta card'])

    await reopenPage(page, BOARD)
    await expect(cards(page)).toHaveCount(2)
    await expect(card(page, 'Alpha card edited')).toBeVisible()
    expect((await ipc<{ content: string }>(page, 'get_block', { blockId: alpha })).content).toBe(
      'Alpha card edited',
    )
  })

  test('Enter breaks the line, and after a click outside the card is still one block', async ({
    page,
  }) => {
    await waitForBoot(page)
    const { pageId } = await seedBoard(page)
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(2)

    await card(page, 'Beta card').dblclick()
    await expect(editor(page)).toBeFocused()
    await page.keyboard.press('Enter')
    await page.keyboard.type('second line')

    // Empty canvas, below the cards.
    const box = await viewport(page).boundingBox()
    if (box === null) throw new Error('no layout box')
    await page.mouse.click(box.x + box.width / 2, box.y + box.height - 30)

    await expect(editor(page)).toHaveCount(0)
    await expect(card(page, 'Beta card')).toHaveAttribute('data-selected', '')
    await expect
      .poll(() => storedBlocks(page, pageId))
      .toEqual(['Alpha card', 'Beta card\nsecond line'])

    await reopenPage(page, BOARD)
    await expect(cards(page)).toHaveCount(2)
    await expect(card(page, 'Beta card')).toContainText('second line')
  })

  test('a paste of several lines stays in the card, as lines of its one block', async ({
    page,
  }) => {
    await waitForBoot(page)
    const { pageId } = await seedBoard(page)
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(2)

    await card(page, 'Alpha card').dblclick()
    await expect(editor(page)).toBeFocused()
    await pasteText(editor(page), 'first\nsecond\nthird')
    await expect(editor(page)).toContainText('third')
    // The caret is after the pasted text.
    await page.keyboard.type('!')
    await page.keyboard.press('Escape')
    await expect(editor(page)).toHaveCount(0)

    await reopenPage(page, BOARD)
    await expect(cards(page)).toHaveCount(2)
    await expect(card(page, 'Alpha card')).toContainText('third!')
    expect(await storedBlocks(page, pageId)).toEqual([
      'Alpha cardfirst\nsecond\nthird!',
      'Beta card',
    ])
  })

  test('the toolbar of a card being edited holds no button that acts on a block', async ({
    page,
  }) => {
    await waitForBoot(page)
    await seedBoard(page)
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(2)
    // Turn into, the Task group, Insert query and Emoji: commands only an outline answers.
    const forBlocks = page.getByRole('button', {
      name: /^(Turn into|Toggle TODO state|Cycle priority|Date|Properties|Insert query|Emoji)$/,
    })

    await card(page, 'Alpha card').dblclick()
    await expect(editor(page)).toBeFocused()
    const bar = page.getByTestId('formatting-toolbar')
    await expect(bar.getByRole('button', { name: 'Format' })).toBeVisible()
    await expect(bar.getByRole('button', { name: 'Undo' })).toBeVisible()
    await expect(forBlocks).toHaveCount(0)

    await bar.getByRole('button', { name: 'More' }).click()
    await expect(page.getByRole('button', { name: 'Insert table' })).toBeVisible()
    await expect(forBlocks).toHaveCount(0)
  })

  test('in the editor Tab and Backspace at the start change no block, and a drag selects text', async ({
    page,
  }) => {
    await waitForBoot(page)
    const { pageId, beta } = await seedBoard(page)
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(2)
    const at = await card(page, 'Beta card').boundingBox()

    await card(page, 'Beta card').dblclick()
    await expect(editor(page)).toBeFocused()
    await page.keyboard.press('Control+Home')
    await page.keyboard.press('Backspace')
    await page.keyboard.press('Tab')
    // The editor still has the keys, its caret where Control+Home put it.
    await page.keyboard.type('X')
    await expect(editor(page)).toBeFocused()
    await expect(editor(page)).toHaveText('XBeta card')

    // From before "Beta" to after it: the card stays where it is.
    const [from, to] = [await textPoint(page, 1), await textPoint(page, 5)]
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    await page.mouse.move((from.x + to.x) / 2, from.y)
    await page.mouse.move(to.x, to.y)
    await page.mouse.up()
    expect(await page.evaluate(() => window.getSelection()?.toString())).toBe('Beta')
    expect(await card(page, 'XBeta card').boundingBox()).toEqual(at)
    await expect(editor(page)).toBeFocused()

    await page.keyboard.press('Escape')
    await expect(editor(page)).toHaveCount(0)
    await expect.poll(() => storedBlocks(page, pageId)).toEqual(['Alpha card', 'XBeta card'])
    const { parent_id } = await ipc<{ parent_id: string }>(page, 'get_block', { blockId: beta })
    expect(parent_id).toBe(pageId)
  })

  for (const target of [0.75, 1.5]) {
    test(`at ${target * 100} % a click puts the caret where it lands, and the [[ picker opens beside it and links a page`, async ({
      page,
    }) => {
      await waitForBoot(page)
      const { pageId } = await seedBoard(page)
      await openPage(page, BOARD)
      await expect(cards(page)).toHaveCount(2)
      await zoomTo(page, target)

      await card(page, 'Alpha card').click()
      await page.keyboard.press('F2')
      await expect(editor(page)).toBeFocused()
      // Opening the editor leaves the zoom alone.
      expect(await zoom(page)).toBeCloseTo(target, 1)

      // Between "Alpha" and " card".
      const between = await textPoint(page, 5)
      await page.mouse.click(between.x, between.y)
      await page.keyboard.type('X')
      await expect(editor(page)).toHaveText('AlphaX card')

      await page.keyboard.press('End')
      await page.keyboard.type(' [[')
      const popup = activeSuggestionPopup(page)
      await expect(popup).toBeVisible()
      // The trigger is the text's thirteenth character: the popup starts at its left edge, just
      // under its line or, with no room there, just over it.
      const trigger = await textPoint(page, 12)
      const shown = await popup.boundingBox()
      if (shown === null) throw new Error('no layout box')
      expect(Math.abs(shown.x - trigger.x)).toBeLessThan(2)
      const gap = Math.max(shown.y - trigger.bottom, trigger.top - (shown.y + shown.height))
      expect(gap).toBeGreaterThanOrEqual(0)
      expect(gap).toBeLessThan(12)

      // The picker searches the pages, and what it picks is saved as a link to the page.
      await page.keyboard.type('Quick')
      await popup.getByRole('option', { name: 'Quick Notes' }).click()
      await expect(popup).toBeHidden()
      await page.keyboard.press('Escape')
      await expect(editor(page)).toHaveCount(0)
      await expect
        .poll(async () => (await storedBlocks(page, pageId))[0])
        .toMatch(new RegExp(`^AlphaX card \\[\\[${SEED_IDS.PAGE_QUICK_NOTES}\\]\\] ?$`))
      await expect(card(page, 'AlphaX card')).toContainText('Quick Notes')
    })
  }

  test('a card grows as it is typed in, past the viewport’s edge, and nothing but the camera moves the world', async ({
    page,
  }) => {
    await waitForBoot(page)
    await seedBoard(page)
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(2)
    const alpha = card(page, 'Alpha card')
    const world = page.getByTestId('canvas-world')

    await alpha.click()
    await page.keyboard.press('Enter')
    await expect(editor(page)).toBeFocused()
    const before = await alpha.boundingBox()
    const camera = await world.evaluate((el) => el.style.transform)
    const edge = await viewport(page).boundingBox()
    if (before === null || edge === null) throw new Error('no layout box')

    for (let line = 0; line < 40; line++) await page.keyboard.press('Enter')
    await page.keyboard.type('last line')

    // The caret is below the viewport now: the editor asked for it to be scrolled into view.
    await expect
      .poll(async () => (await alpha.boundingBox())?.height ?? 0)
      .toBeGreaterThan(edge.height)
    const after = await alpha.boundingBox()
    expect(after?.y).toBe(before.y)
    expect(after?.x).toBe(before.x)
    expect(await viewport(page).evaluate((el) => [el.scrollLeft, el.scrollTop])).toEqual([0, 0])
    expect(await world.evaluate((el) => el.style.transform)).toBe(camera)
  })

  test('switching to Blocks from an open card editor saves what was just typed', async ({
    page,
  }) => {
    // The page mode shortcut switches a page set to open in page mode to Blocks.
    await page.addInitScript(() => localStorage.setItem('agaric-edit-mode', 'page'))
    await waitForBoot(page)
    const { pageId } = await seedBoard(page)
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(2)

    await card(page, 'Alpha card').click()
    await page.keyboard.press('Enter')
    await expect(editor(page)).toBeFocused()
    await page.keyboard.type(' typed')
    await page.keyboard.press('Control+e')

    await expect(page.getByTestId('canvas-view')).toHaveCount(0)
    await expect(page.getByText('Alpha card typed', { exact: true })).toBeVisible()
    await expect.poll(() => storedBlocks(page, pageId)).toEqual(['Alpha card typed', 'Beta card'])
  })
})
