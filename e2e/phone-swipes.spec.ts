/**
 * E2E — a finger on a phone moves or deletes nothing it did not mean to (#8015).
 *
 *   - A hold on a tall block opens its menu and leaves it in its place.
 *   - A sideways finger over a wide table or equation scrolls it, on a picture's grip resizes it,
 *     and in the picture viewer, on a caption or on the line being written stays there: none
 *     swipes the row.
 *   - Selecting a word opens no menu, in block mode and in page mode.
 *   - A dropped block is not opened for writing.
 *   - A held block reference keeps its sheet, and a picture's size bar takes a tap.
 *   - A sheet or the drawer goes with the finger that pulls it away.
 *   - A tap at any height under page mode's text puts the cursor at its end.
 *
 * The touches go through Chromium's own input pipeline (`withTouch`), so its scrolling, the
 * pointer events and the app's touch handlers all see one finger.
 */

import { devices, type Locator, type Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  activeMenu,
  activeSheet,
  attachFile,
  centerOf,
  childIds,
  dndClickGuardLifted,
  dragBlockTouch,
  expect,
  fingerTap,
  ipc,
  openMobileSidebar,
  openPageMobile,
  renderedFrame,
  test,
  TOUCH_HOLD_MS,
  waitForBoot,
  withTouch,
} from './helpers'
import { PAGE_EDITOR, seedPage } from './page-mode'

interface Point {
  x: number
  y: number
}

const pixel = devices['Pixel 7']

test.use({
  viewport: pixel.viewport,
  hasTouch: pixel.hasTouch,
  isMobile: pixel.isMobile,
  deviceScaleFactor: pixel.deviceScaleFactor,
  userAgent: pixel.userAgent,
})

const WIDE_TABLE = [
  `| ${Array.from({ length: 9 }, (_, i) => `Column ${i + 1}`).join(' | ')} |`,
  `|${' --- |'.repeat(9)}`,
  ...Array.from({ length: 5 }, (_, r) => `|${` row ${r + 1} |`.repeat(9)}`),
].join('\n')
const WIDE_EQUATION = `$$${Array.from({ length: 30 }, (_, i) => `x_{${i}}`).join(' + ')}$$`

/** A blue picture of 1200 × 800. */
const pictureOf = (width: number, height: number) => [
  ...new TextEncoder().encode(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="${width}" height="${height}" fill="#48c"/></svg>`,
  ),
]

const rowOf = (page: Page, id: string | undefined) =>
  page.locator(`[data-testid="sortable-block"][data-block-id="${id}"]`)
const blockEditor = (page: Page) =>
  page.locator('[data-testid="block-editor"] [contenteditable="true"]')

/** A page of `texts`, open on the phone; its id and its blocks'. */
async function openPageOf(page: Page, title: string, texts: readonly string[]) {
  const seeded = await seedPage(
    page,
    title,
    texts.map((text) => [0, text] as const),
  )
  await openPageMobile(page, title)
  await expect(rowOf(page, seeded.ids[0])).toBeVisible()
  return seeded
}

/** One finger from `from` to `to`, a frame between its steps; it rests there until `end`. */
async function slide(page: Page, from: Point, to: Point, beforeEnd?: () => Promise<void>) {
  await withTouch(page, async (touch) => {
    const step = (i: number) =>
      touch.move(from.x + ((to.x - from.x) * i) / 12, from.y + ((to.y - from.y) * i) / 12)
    // Out of a tap's reach with the landing: a finger still in it after 400 ms is a hold.
    await Promise.all([touch.start(from.x, from.y), step(3)])
    for (let i = 4; i <= 12; i++) {
      await renderedFrame(page)
      await step(i)
    }
    await renderedFrame(page)
    await beforeEnd?.()
    await touch.end()
  })
  await renderedFrame(page)
}

/** Hold a finger still on `at` past the row's delay, then lift it. */
async function hold(page: Page, at: Point): Promise<void> {
  await withTouch(page, async (touch) => {
    await touch.start(at.x, at.y)
    // The hold is the gesture: the timers need it to pass in real time.
    await page.waitForTimeout(TOUCH_HOLD_MS)
    await touch.end()
  })
  await dndClickGuardLifted(page)
}

/** The middle of `word` as `locator` shows it. */
function middleOf(locator: Locator, word: string): Promise<Point> {
  return locator.evaluate((el, w) => {
    const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    for (let node = walk.nextNode() as Text | null; node; node = walk.nextNode() as Text | null) {
      const at = node.data.indexOf(w)
      if (at < 0) continue
      const range = document.createRange()
      range.setStart(node, at)
      range.setEnd(node, at + w.length)
      const box = range.getBoundingClientRect()
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    }
    throw new Error(`no "${w}" in it`)
  }, word)
}

async function openPicture(page: Page, picture = pictureOf(1200, 800)): Promise<string> {
  const block = SEED_IDS.BLOCK_GS_1
  await attachFile(page, block, 'wide.svg', 'image/svg+xml', picture)
  await openPageMobile(page, 'Getting Started')
  // The mouse that opened the page would hover the picture: a phone has none.
  await page.mouse.move(0, 0)
  await expect(page.getByTestId('image-resize-wrapper').locator('img')).toBeVisible()
  return block
}

const imageWidth = async (page: Page, blockId: string) =>
  (
    await ipc<Array<{ key: string; value_text: string | null }>>(page, 'get_properties', {
      blockId,
    })
  ).find((property) => property.key === 'image_width')?.value_text

test.beforeEach(async ({ page }) => {
  await waitForBoot(page)
})

test.describe('a finger on a block row @editor @mobile', () => {
  test('a hold on a tall block opens its menu and leaves it in its place', async ({ page }) => {
    const { pageId, ids } = await openPageOf(page, 'Tall', ['A short line', WIDE_TABLE, 'After'])
    const { y, height } = (await rowOf(page, ids[1]).boundingBox()) as DOMRect
    await hold(page, { x: 120, y: y + height / 2 })
    await expect(activeMenu(page)).toBeVisible()
    expect(await childIds(page, pageId)).toEqual(ids)
  })

  for (const [name, text, scroller] of [
    ['table', WIDE_TABLE, 'table'],
    ['equation', WIDE_EQUATION, '.katex-display'],
  ] as const) {
    test(`a sideways finger over a wide ${name} scrolls it and keeps the block`, async ({
      page,
    }) => {
      const { pageId, ids } = await openPageOf(page, 'Wide', [text, 'After'])
      const content = rowOf(page, ids[0]).locator(scroller).first()
      await expect(content).toBeVisible()
      const left = () => content.evaluate((el) => el.getBoundingClientRect().left)
      const before = await left()
      const { y, height } = (await content.boundingBox()) as DOMRect
      await slide(page, { x: 330, y: y + height / 2 }, { x: 60, y: y + height / 2 })
      expect(await childIds(page, pageId)).toEqual(ids)
      await expect(page.getByText('Block deleted')).toHaveCount(0)
      expect(await left()).toBeLessThan(before - 100)
    })
  }

  test('a finger sliding over the line being written deletes nothing', async ({ page }) => {
    const { pageId, ids } = await openPageOf(page, 'Writing', ['One', 'Bread for the whole party'])
    const at = await middleOf(rowOf(page, ids[1]), 'Bread')
    await page.touchscreen.tap(at.x, at.y)
    await expect(blockEditor(page)).toBeFocused()
    await slide(page, { x: 350, y: at.y }, { x: 90, y: at.y })
    await expect(page.getByText('Block deleted')).toHaveCount(0)
    expect(await childIds(page, pageId)).toEqual(ids)
    await expect(blockEditor(page)).toBeFocused()
  })

  test('a double tap on a word in the open block selects it and opens no menu', async ({
    page,
  }) => {
    const { ids } = await openPageOf(page, 'Words', ['Bread for the party'])
    const row = rowOf(page, ids[0])
    const first = await middleOf(row, 'Bread')
    await page.touchscreen.tap(first.x, first.y)
    await expect(blockEditor(page)).toBeFocused()
    const { x, y } = await middleOf(row, 'party')
    await withTouch(page, async (touch) => {
      for (let i = 0; i < 2; i++) {
        await touch.start(x, y)
        await touch.end()
      }
    })
    await expect.poll(() => page.evaluate(() => String(getSelection()))).toBe('party')
    await renderedFrame(page)
    await expect(activeMenu(page)).toHaveCount(0)
    await expect(blockEditor(page)).toBeFocused()
  })

  test('a dropped block is in view and not open for writing', async ({ page }) => {
    const { pageId, ids } = await openPageOf(page, 'Order', ['One', 'Two', 'Three', 'Four'])
    await dragBlockTouch(page, rowOf(page, ids[0]), rowOf(page, ids[2]))
    await expect.poll(() => childIds(page, pageId)).toEqual([ids[1], ids[2], ids[0], ids[3]])
    await dndClickGuardLifted(page)
    await renderedFrame(page)
    await expect(blockEditor(page)).toHaveCount(0)
    await expect(rowOf(page, ids[0])).toBeInViewport()
  })

  test('holding a block reference keeps its sheet until it is closed', async ({ page }) => {
    const { ids } = await openPageOf(page, 'Target', ['The text it points at'])
    await openPageOf(page, 'Source', [`See ((${ids[0]}))`])
    const chip = page.locator('[data-type="block-ref"]').first()
    await hold(page, await centerOf(chip, 'chip'))
    await expect(activeSheet(page)).toBeVisible()
    // Past the grace a pointer that left the chip is given.
    await page.waitForTimeout(400)
    await expect(activeSheet(page)).toBeVisible()
  })
})

test.describe('a finger on a picture @attachments @editor @mobile', () => {
  test('its corner resizes it and keeps the block', async ({ page }) => {
    const block = await openPicture(page)
    const grip = await centerOf(page.getByTestId('image-resize-handle'), 'grip')
    await slide(page, grip, { x: grip.x - 240, y: grip.y })
    await expect.poll(() => imageWidth(page, block)).toMatch(/^(25|50)$/)
    await expect(page.getByText('Block deleted')).toHaveCount(0)
    expect(await childIds(page, SEED_IDS.PAGE_GETTING_STARTED)).toContain(block)
  })

  test('a swipe or a hold in the viewer leaves the block behind it alone', async ({ page }) => {
    const block = await openPicture(page)
    const before = await childIds(page, SEED_IDS.PAGE_GETTING_STARTED)
    await fingerTap(page, page.getByRole('button', { name: /Open image wide\.svg/ }))
    const picture = page.getByTestId('lightbox-image')
    await expect(picture).toBeVisible()
    const { x, y } = await centerOf(picture, 'picture')
    await slide(page, { x: x + 130, y }, { x: x - 130, y })
    await expect(page.getByText('Block deleted')).toHaveCount(0)
    await hold(page, { x, y })
    await expect(activeMenu(page)).toHaveCount(0)
    await expect(picture).toBeVisible()
    expect(await childIds(page, SEED_IDS.PAGE_GETTING_STARTED)).toEqual(before)
    expect(before).toContain(block)
  })

  test('a finger sliding or held on its caption leaves the block alone', async ({ page }) => {
    const block = await openPicture(page)
    const caption = page.getByTestId('image-caption-input')
    await fingerTap(page, caption)
    await expect(caption).toBeFocused()
    const { x, y } = await centerOf(caption, 'caption')
    await slide(page, { x: x + 130, y }, { x: x - 130, y })
    expect(await childIds(page, SEED_IDS.PAGE_GETTING_STARTED)).toContain(block)
    await expect(page.getByText('Block deleted')).toHaveCount(0)
    await hold(page, { x, y })
    await expect(activeMenu(page)).toHaveCount(0)
    await expect(caption).toBeFocused()
  })

  test('the arrows open the size bar, a tap on it resizes, and they close it', async ({ page }) => {
    const block = await openPicture(page)
    const arrows = page
      .getByTestId('image-resize-wrapper')
      .getByRole('button', { name: 'Toggle resize toolbar' })
    const bar = page.getByTestId('image-resize-toolbar')
    await expect(bar).toHaveCount(0)
    await fingerTap(page, arrows)
    await expect(bar).toBeVisible()
    await fingerTap(page, page.getByTestId('image-resize-50'))
    await expect.poll(() => imageWidth(page, block)).toBe('50')
    await expect(bar).toBeVisible()
    await expect(blockEditor(page)).toHaveCount(0)
    await fingerTap(page, arrows)
    await expect(bar).toHaveCount(0)
  })

  const [FIRST, SECOND, THIRD] = [SEED_IDS.BLOCK_GS_1, SEED_IDS.BLOCK_GS_2, SEED_IDS.BLOCK_GS_3]
  const ROWS = {
    'a row': [],
    'a row with rows under it': [[SECOND, FIRST]],
    'a row two levels in': [
      [SECOND, THIRD],
      [FIRST, SECOND],
    ],
  } as const
  for (const [row, align, width] of [
    ['a row', 'left', 412],
    ['a row', 'right', 360],
    ['a row with rows under it', 'right', 412],
    ['a row with rows under it', 'center', 360],
    ['a row two levels in', 'left', 412],
    ['a row two levels in', 'left', 360],
  ] as const) {
    test(`a small picture on the ${align} of ${row} has its size bar whole on a ${width} px screen`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 839 })
      for (const [blockId, newParentId] of ROWS[row]) {
        await ipc(page, 'move_block', { blockId, newParentId, newIndex: 0 })
      }
      await ipc(page, 'set_property', {
        blockId: FIRST,
        key: 'image_alignment',
        value: { value_text: align },
      })
      await openPicture(page, pictureOf(60, 60))
      await fingerTap(page, page.getByRole('button', { name: 'Toggle resize toolbar' }))
      await expect(page.getByTestId('image-resize-toolbar')).toBeInViewport({ ratio: 1 })
    })
  }

  test('a picture narrower than its caption holds the arrows in its corner', async ({ page }) => {
    await openPicture(page, pictureOf(60, 60))
    const wrapper = page.getByTestId('image-resize-wrapper')
    const right = (locator: Locator) => locator.evaluate((el) => el.getBoundingClientRect().right)
    const arrows = await right(wrapper.getByRole('button', { name: 'Toggle resize toolbar' }))
    expect(arrows).toBeLessThan(await right(wrapper.locator('img')))
  })
})

/** Where the sheet's top-left corner is, drawn as the finger holds it. */
const corner = (sheet: Locator) =>
  sheet.evaluate((el) => {
    const { x, y } = el.getBoundingClientRect()
    return { x: Math.round(x), y: Math.round(y) }
  })

test.describe('a finger pulling a sheet away @mobile @pages', () => {
  // Its slide in and out would be measured with the pull.
  test.use({ contextOptions: { reducedMotion: 'reduce' } })

  async function openPageMenu(page: Page): Promise<Locator> {
    await openPageMobile(page, 'Getting Started')
    await fingerTap(page, page.getByRole('button', { name: 'Page actions', exact: true }))
    const sheet = activeSheet(page)
    await expect(sheet).toBeVisible()
    return sheet
  }

  test('a pull from its rows moves it with the finger, and far enough closes it', async ({
    page,
  }) => {
    const sheet = await openPageMenu(page)
    const at = await corner(sheet)
    const from = { x: 200, y: at.y + 60 }
    await slide(page, from, { x: 200, y: from.y + 60 }, async () => {
      // Resting there it is no flick.
      await page.waitForTimeout(150)
      expect((await corner(sheet)).y).toBe(at.y + 60)
    })
    await expect.poll(() => corner(sheet)).toEqual(at)

    await slide(page, from, { x: 200, y: from.y + 420 })
    await expect(sheet).toHaveCount(0)

    // And the next one opens in its place.
    await fingerTap(page, page.getByRole('button', { name: 'Page actions', exact: true }))
    await expect.poll(() => corner(activeSheet(page))).toEqual(at)
  })

  test('a finger on rows scrolled down scrolls them, and the sheet stays', async ({ page }) => {
    await page.setViewportSize({ width: 412, height: 480 })
    const sheet = await openPageMenu(page)
    const at = await corner(sheet)
    const rows = sheet.locator('[data-slot="scroll-area-viewport"]')
    const scrolled = () => rows.evaluate((el) => el.scrollTop)
    await slide(page, { x: 200, y: 400 }, { x: 200, y: 200 })
    await expect.poll(scrolled).toBeGreaterThan(100)
    const before = await scrolled()
    await slide(page, { x: 200, y: 200 }, { x: 200, y: 260 })
    await expect.poll(scrolled).toBeLessThan(before)
    expect(await corner(sheet)).toEqual(at)
    await expect(sheet).toBeVisible()
  })

  test('a pull to the left puts the drawer away', async ({ page }) => {
    const drawer = await openMobileSidebar(page)
    const at = await corner(drawer)
    await slide(page, { x: 250, y: 400 }, { x: 190, y: 400 }, async () => {
      await page.waitForTimeout(150)
      expect((await corner(drawer)).x).toBe(at.x - 60)
    })
    await expect.poll(() => corner(drawer)).toEqual(at)
    await slide(page, { x: 250, y: 400 }, { x: 60, y: 400 })
    await expect(drawer).toHaveCount(0)
  })
})

test.describe('a finger in page mode @editor @pages @mobile', () => {
  /** Open the page of `count` blocks named `title` in page mode. */
  async function openAsPage(page: Page, title: string, count: number) {
    await openPageMobile(page, title)
    await fingerTap(page, page.getByRole('button', { name: 'Page actions', exact: true }))
    await fingerTap(page, page.getByRole('menuitem', { name: 'Edit as page', exact: true }))
    await expect(page.locator(`${PAGE_EDITOR} [data-page-block]`)).toHaveCount(count)
    await expect(activeSheet(page)).toHaveCount(0)
  }

  /** Emulated touch makes no long press: the `contextmenu` Android's sends, and whether the app took it. */
  const longPressMenu = (target: Locator, at: Point) =>
    target.evaluate(
      (el, { x, y }) =>
        !el.dispatchEvent(
          new PointerEvent('contextmenu', {
            bubbles: true,
            cancelable: true,
            clientX: x,
            clientY: y,
            pointerType: 'touch',
          }),
        ),
      at,
    )

  test('a hold on a word is the system’s, which selects it; on a link it opens the menu', async ({
    page,
  }) => {
    await openPageOf(page, 'Hold', ['alpha beta', 'see [the site](https://example.com) now'])
    await openAsPage(page, 'Hold', 2)
    const word = page.locator(`${PAGE_EDITOR} p`).first()
    expect(await longPressMenu(word, await middleOf(word, 'beta'))).toBe(false)
    await expect(activeMenu(page)).toHaveCount(0)
    const link = page.locator(`${PAGE_EDITOR} .external-link`)
    expect(await longPressMenu(link, await centerOf(link, 'link'))).toBe(true)
    await expect(activeMenu(page)).toBeVisible()
  })

  test('a tap in a field a block opened stays in the field', async ({ page }) => {
    const { ids } = await openPageOf(page, 'Field', ['first line', 'last line'])
    await ipc(page, 'set_property', {
      blockId: ids[0],
      key: 'shelf',
      value: {
        value_text: 'top row',
        value_num: null,
        value_date: null,
        value_ref: null,
        value_bool: null,
      },
    })
    await openAsPage(page, 'Field', 2)
    await fingerTap(page, page.locator(`${PAGE_EDITOR} p`).first())
    await fingerTap(
      page,
      page.locator(`${PAGE_EDITOR} [data-testid="property-chip"]`).getByText('top row'),
    )
    const field = page.locator('input:focus')
    await expect(field).toHaveValue('top row')
    await fingerTap(page, field)
    await renderedFrame(page)
    await expect(page.locator(PAGE_EDITOR)).not.toBeFocused()
    await expect(field).toHaveValue('top row')
  })

  test('a tap at any height under the text puts the cursor at its end', async ({ page }) => {
    await openPageOf(page, 'Below', ['first line', 'last line'])
    await openAsPage(page, 'Below', 2)
    const editor = page.locator(PAGE_EDITOR)
    const end = await page.locator(`${PAGE_EDITOR} [data-page-block]`).last().boundingBox()
    const frame = await page.locator('.page-mode-frame').boundingBox()
    if (!end || !frame) throw new Error('the last block or the frame has no box')
    // Down to the frame's end: a tap further down starts a new line (`WriteBelow`).
    const room = frame.y + frame.height - (end.y + end.height)
    expect(room).toBeGreaterThan(40)
    for (const part of [0.1, 0.4, 0.7, 0.98]) {
      await page.touchscreen.tap(200, end.y + end.height + room * part)
      await expect(editor).toBeFocused()
      await expect
        .poll(() =>
          page.evaluate(() => {
            const { focusNode, focusOffset } = getSelection() as Selection
            return [focusNode?.textContent, focusOffset]
          }),
        )
        .toEqual(['last line', 'last line'.length])
      await editor.evaluate((el) => (el as HTMLElement).blur())
      await expect(editor).not.toBeFocused()
      await renderedFrame(page)
    }
  })
})
