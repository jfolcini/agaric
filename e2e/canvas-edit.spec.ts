// @real-backend
import type { Locator, Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  activeSuggestionPopup,
  axeViolations,
  caretSettled,
  expect,
  holdFrames,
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

/** Alpha at (0, 0) and Beta at (400, 0), each 240 × 120; `first` is Alpha's text. */
async function seedBoard(page: Page, first = 'Alpha card'): Promise<Board> {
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
    [first, '[0,0,240,120]'],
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
  // With Ctrl held a wheel step scales by 2 ^ (-deltaY / 50), and by a quarter of that power at most.
  const steps = Math.ceil(Math.abs(Math.log2(target / from)) * 4)
  for (let i = 0; i < steps; i++) {
    await page.mouse.wheel(0, (-50 * Math.log2(target / from)) / steps)
  }
  await page.keyboard.up('Control')
  await expect.poll(() => zoom(page)).toBeCloseTo(target, 1)
}

/**
 * The editor is open, focused, and done taking the focus. ProseMirror writes its own selection
 * back over the DOM's on a 20 ms timer after a focus: a click or a caret key sent before that
 * timer has run is undone by it.
 */
async function editing(page: Page): Promise<void> {
  await expect(editor(page)).toBeFocused()
  await caretSettled(page)
}

/** Where `within`, the open editor unless given, draws the gap before character `offset` of its text, on screen. */
function textPoint(
  page: Page,
  offset: number,
  within: Locator = editor(page),
): Promise<{ x: number; y: number; top: number; bottom: number }> {
  return within.evaluate((dom, at) => {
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
    throw new Error(`the text is shorter than ${at}`)
  }, offset)
}

/** Whether the caret's line lies inside the viewport. */
const caretInView = (page: Page): Promise<boolean> =>
  viewport(page).evaluate((el) => {
    const { focusNode: node, focusOffset } = getSelection() as Selection
    // On an empty line the caret has no box, and its line break has.
    const br = node instanceof Element ? node.childNodes[focusOffset] : null
    const line = br instanceof Element ? br : (getSelection() as Selection).getRangeAt(0)
    const { top, bottom } = line.getBoundingClientRect()
    const view = el.getBoundingClientRect()
    return bottom > top && top >= view.top && bottom <= view.bottom
  })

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
    await editing(page)
    await expect(card(page, 'Alpha card')).toHaveAttribute('data-editing', '')
    await expect(editor(page)).toHaveCount(1)
    expect(await axeViolations(page, '[data-testid="canvas-view"]')).toEqual([])

    // A card has no commands or properties to offer: `/` and `::` open no empty list over it.
    await page.keyboard.type(' /t ::p', { delay: 30 })
    await expect(editor(page)).toHaveText('Alpha card /t ::p')
    await expect(page.getByTestId('suggestion-popup')).toHaveCount(0)
    for (const _ of ' /t ::p') await page.keyboard.press('Backspace')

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
    await editing(page)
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

  test('text typed after leaving a list in a card stays in that card’s one block', async ({
    page,
  }) => {
    await waitForBoot(page)
    const { pageId } = await seedBoard(page, '- one\n- two')
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(2)
    const list = cards(page).filter({ has: page.locator('li') })
    await expect(list.locator('li')).toHaveText(['one', 'two'])

    // The key opens the editor with its caret at the end of the text, in the last item.
    await list.click()
    await page.keyboard.press('Enter')
    await editing(page)
    // Enter adds an item, and on that empty item leaves the list for a paragraph after it.
    await page.keyboard.press('Enter')
    await page.keyboard.press('Enter')
    await page.keyboard.type('after')
    await expect(editor(page).locator('li')).toHaveText(['one', 'two'])
    await expect(editor(page).locator('> p')).toHaveText('after')

    // Empty canvas, below the cards.
    const box = await viewport(page).boundingBox()
    if (box === null) throw new Error('no layout box')
    await page.mouse.click(box.x + box.width / 2, box.y + box.height - 30)
    await expect(editor(page)).toHaveCount(0)
    await expect
      .poll(() => storedBlocks(page, pageId))
      .toEqual(['- one\n- two\nafter', 'Beta card'])

    await reopenPage(page, BOARD)
    await expect(cards(page)).toHaveCount(2)
    await expect(list.locator('li')).toHaveText(['one', 'two'])
    await expect(list).toContainText('after')

    // Opened and left untouched, it is still that one block.
    await list.click()
    await page.keyboard.press('Enter')
    await editing(page)
    await page.keyboard.press('Escape')
    await expect(editor(page)).toHaveCount(0)
    await settleBackend(page)
    expect(await storedBlocks(page, pageId)).toEqual(['- one\n- two\nafter', 'Beta card'])
  })

  test('a paste of several lines stays in the card, as lines of its one block', async ({
    page,
  }) => {
    await waitForBoot(page)
    const { pageId } = await seedBoard(page)
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(2)

    await card(page, 'Alpha card').dblclick()
    await editing(page)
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
      name: /^(Turn into|Make this a task|Cycle priority|Date|Properties|Insert query|Emoji)$/,
    })

    await card(page, 'Alpha card').dblclick()
    await editing(page)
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
    await editing(page)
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

  test('keys typed right after the double-click that opens a card go to its text', async ({
    page,
  }) => {
    await waitForBoot(page)
    await seedBoard(page)
    await openPage(page, BOARD)
    // A first edit loads the editor.
    await card(page, 'Beta card').dblclick()
    await editing(page)
    await page.keyboard.press('Escape')
    await expect(editor(page)).toHaveCount(0)

    const drawFrames = await holdFrames(page)
    await card(page, 'Alpha card').dblclick()
    await page.keyboard.press('End')
    await page.keyboard.type(' typed')
    await expect(editor(page)).toHaveText('Alpha card typed')
    await drawFrames()
    await expect(editor(page)).toHaveText('Alpha card typed')
  })

  test('a double-click opens the editor with its caret where it landed', async ({ page }) => {
    await waitForBoot(page)
    const { pageId } = await seedBoard(page)
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(2)

    // Between "Alpha" and " card", on the card's text as drawn.
    const between = await textPoint(page, 5, card(page, 'Alpha card'))
    await page.mouse.dblclick(between.x, between.y)
    await editing(page)
    await page.keyboard.type('X')
    await page.keyboard.press('Escape')

    await expect.poll(() => storedBlocks(page, pageId)).toEqual(['AlphaX card', 'Beta card'])
  })

  test('around the text of the card being edited: a press keeps the editor, and its resize handles are over the card', async ({
    page,
  }) => {
    await waitForBoot(page)
    const { pageId } = await seedBoard(page)
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(2)
    const alpha = card(page, 'Alpha card')

    await alpha.dblclick()
    await editing(page)
    await page.keyboard.press('Control+Home')
    const box = await alpha.boundingBox()
    if (box === null) throw new Error('no layout box')
    // Under the one line of text, and then on the card's padding beside it.
    await page.mouse.click(box.x + box.width / 2, box.y + box.height - 20)
    await expect(editor(page)).toBeFocused()
    await page.keyboard.type('X')
    await page.keyboard.press('Control+Home')
    await page.mouse.click(box.x + 3, box.y + 20)
    await expect(editor(page)).toBeFocused()
    await page.keyboard.type('Y')
    await expect(editor(page)).toHaveText('Alpha cardXY')

    // The half of each handle that lies on the card takes the pointer too.
    const covered = await page.getByTestId('canvas-handles').evaluate((root) => {
      const centre = (r: DOMRect) => [r.x + r.width / 2, r.y + r.height / 2] as const
      const [cx, cy] = centre(root.getBoundingClientRect())
      return [...root.children]
        .filter((handle) => {
          const [x, y] = centre(handle.getBoundingClientRect())
          const inward = document.elementFromPoint(
            x + 2 * Math.sign(cx - x),
            y + 2 * Math.sign(cy - y),
          )
          return inward !== handle
        })
        .map((handle) => handle.getAttribute('data-handle'))
    })
    expect(covered).toEqual([])

    await page.keyboard.press('Escape')
    await expect.poll(() => storedBlocks(page, pageId)).toEqual(['Alpha cardXY', 'Beta card'])
  })

  test('zoomed out to titles while its text is edited, the card keeps its editor', async ({
    page,
  }) => {
    await waitForBoot(page)
    const { pageId } = await seedBoard(page)
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(2)

    await card(page, 'Alpha card').click()
    await page.keyboard.press('Enter')
    await editing(page)
    await zoomTo(page, 0.3)

    // The other card is a title now.
    await expect(page.getByTestId('canvas-card-title')).toHaveText(['Beta card'])
    await expect(editor(page)).toBeFocused()
    await page.keyboard.type(' typed')
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('canvas-card-title')).toHaveText([
      'Alpha card typed',
      'Beta card',
    ])
    await expect.poll(() => storedBlocks(page, pageId)).toEqual(['Alpha card typed', 'Beta card'])
  })

  test('opening the editor brings the card as drawn into view: the end of text taller than its rect, the top of a card taller than the viewport', async ({
    page,
  }) => {
    await waitForBoot(page)
    const lines = Array.from({ length: 12 }, (_, at) => `line ${at + 1}`).join('\n')
    const { beta } = await seedBoard(page, lines)
    await ipc(page, 'set_property', {
      blockId: beta,
      key: 'canvas_rect',
      value: { value_text: '[400,0,240,1200]' },
    })
    await settleBackend(page)
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(2)
    await zoomTo(page, 1)
    const within = await viewport(page).evaluate((el) => {
      const box = el.getBoundingClientRect()
      const top = box.top + el.clientTop
      return { top, bottom: top + el.clientHeight, x: box.left + box.width / 2 }
    })
    const boxOf = async (of: Locator) => {
      const box = await of.boundingBox()
      if (box === null) throw new Error('no layout box')
      return box
    }
    /** Pan until `of`'s top is `y` on screen, as the wheel does. */
    const panTopTo = async (of: Locator, y: number) => {
      await page.mouse.move(within.x, (within.top + within.bottom) / 2)
      await page.mouse.wheel(0, (await boxOf(of)).y - y)
      await expect.poll(async () => Math.round((await boxOf(of)).y)).toBe(Math.round(y))
    }

    // Alpha's rect is a margin and more inside the viewport, its last lines below the edge.
    const alpha = card(page, 'line 1')
    await expect.poll(async () => (await boxOf(alpha)).height).toBeGreaterThan(200)
    await panTopTo(alpha, within.bottom - 150)
    const drawn = await boxOf(alpha)
    await page.mouse.click(drawn.x + 20, drawn.y + 20)
    await page.keyboard.press('F2')
    await editing(page)
    // Its drawn bottom is the margin above the viewport's.
    expect((await boxOf(alpha)).y).toBeCloseTo(within.bottom - 16 - drawn.height, 0)
    await page.keyboard.press('Escape')
    await expect(editor(page)).toHaveCount(0)

    // Beta starts in view and ends far below it: its top goes to the margin, not its bottom.
    const betaCard = card(page, 'Beta card')
    await panTopTo(betaCard, within.top + 100)
    const tall = await boxOf(betaCard)
    expect(tall.height).toBeGreaterThan(within.bottom - within.top)
    await page.mouse.click(tall.x + 20, within.top + 200)
    await page.keyboard.press('F2')
    await editing(page)
    expect((await boxOf(betaCard)).y).toBeCloseTo(within.top + 16, 0)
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
      await editing(page)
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

  test('a card grows past the viewport’s edge as it is typed in, and the camera follows its caret', async ({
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
    await editing(page)
    const before = await alpha.boundingBox()
    const edge = await viewport(page).boundingBox()
    if (before === null || edge === null) throw new Error('no layout box')

    for (let line = 0; line < 40; line++) await page.keyboard.press('Enter')
    await page.keyboard.type('last line')

    await expect
      .poll(async () => (await alpha.boundingBox())?.height ?? 0)
      .toBeGreaterThan(edge.height)
    await expect.poll(() => caretInView(page)).toBe(true)
    expect((await alpha.boundingBox())?.x).toBe(before.x)
    // Only the camera moved: the editor asked for its caret to be scrolled into view.
    expect(await viewport(page).evaluate((el) => [el.scrollLeft, el.scrollTop])).toEqual([0, 0])

    // On an empty line too, where the caret has no box of its own.
    await page.keyboard.press('Enter')
    await page.keyboard.press('Enter')
    await expect.poll(() => caretInView(page)).toBe(true)

    // Text that ends in view leaves the camera where it is.
    const camera = await world.evaluate((el) => el.style.transform)
    await page.keyboard.press('Control+Home')
    await page.keyboard.press('Control+End')
    await page.keyboard.press('Backspace')
    await expect.poll(() => caretInView(page)).toBe(true)
    expect(await world.evaluate((el) => el.style.transform)).toBe(camera)
  })

  test('the camera follows the caret in a card taller than the view, and typing brings a card panned away back', async ({
    page,
  }) => {
    await waitForBoot(page)
    await seedBoard(page, Array.from({ length: 60 }, (_, at) => `line ${at + 1}`).join('\n'))
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(2)
    await page.getByTestId('canvas-zoom-actual').click()

    const view = await viewport(page).boundingBox()
    const tall = await card(page, 'line 1').boundingBox()
    if (view === null || tall === null) throw new Error('no layout box')
    await page.mouse.click(tall.x + 20, view.y + view.height / 2)
    await page.keyboard.press('F2')
    await editing(page)
    await expect.poll(() => caretInView(page)).toBe(true)

    await page.keyboard.press('Control+Home')
    await expect.poll(() => caretInView(page)).toBe(true)
    await page.keyboard.press('Control+End')
    await expect.poll(() => caretInView(page)).toBe(true)

    // Letters that leave the card as tall as it was.
    await page.mouse.move(view.x + view.width - 40, view.y + view.height / 2)
    await page.mouse.wheel(0, -900)
    await expect.poll(() => caretInView(page)).toBe(false)
    await page.keyboard.type('x')
    await expect.poll(() => caretInView(page)).toBe(true)
  })

  // Ctrl+E from the canvas goes to the outline in the device's editing mode, after the card's save
  // has landed: page mode reads the page once, as it opens.
  for (const [mode, view, outline] of [
    ['page', 'Page', '[data-testid="page-mode-editor"]'],
    ['blocks', 'Blocks', '.page-editor [data-testid="block-static"]'],
  ] as const) {
    test(`Ctrl+E from an open card editor with ${view} as the editing mode goes to ${view}, showing what was just typed`, async ({
      page,
    }) => {
      await page.addInitScript((m) => localStorage.setItem('agaric-edit-mode', m), mode)
      await waitForBoot(page)
      const { pageId } = await seedBoard(page)
      await openPage(page, BOARD)
      await expect(cards(page)).toHaveCount(2)

      await card(page, 'Alpha card').click()
      await page.keyboard.press('Enter')
      await editing(page)
      await page.keyboard.type(' typed')
      await page.keyboard.press('Control+e')

      await expect(page.getByTestId('canvas-view')).toHaveCount(0)
      await expect(
        page.getByRole('radiogroup', { name: 'Editing mode' }).getByRole('radio', { name: view }),
      ).toBeChecked()
      await expect(page.locator(outline).first()).toContainText('Alpha card typed')
      await expect.poll(() => storedBlocks(page, pageId)).toEqual(['Alpha card typed', 'Beta card'])
    })
  }

  test('the page mode shortcut on a page too long for page mode shows the outline with what was just typed', async ({
    page,
  }) => {
    // The e2e build's own cap: two cards are over it, as a page past `PAGE_MODE_BLOCK_CAP` is over the app's.
    await page.addInitScript(() => Object.assign(window, { __pageModeBlockCap: 1 }))
    await waitForBoot(page)
    const { pageId } = await seedBoard(page)
    await openPage(page, BOARD)
    await expect(cards(page)).toHaveCount(2)

    await card(page, 'Alpha card').click()
    await page.keyboard.press('Enter')
    await editing(page)
    await page.keyboard.type(' typed')
    await page.keyboard.press('Control+e')

    await expect(page.getByTestId('canvas-view')).toHaveCount(0)
    await expect(page.getByText('Alpha card typed', { exact: true })).toBeVisible()
    await expect.poll(() => storedBlocks(page, pageId)).toEqual(['Alpha card typed', 'Beta card'])
  })
})
