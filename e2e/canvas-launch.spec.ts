// @real-backend
import { devices, type Locator, type Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  axeViolations,
  expect,
  ipc,
  openPage,
  openPageMobile,
  reopenPage,
  seedSearchBlocks,
  settleBackend,
  test,
  waitForBoot,
} from './helpers'

/**
 * The page header menu's *Canvas* row turns a page into a canvas and back. Turning
 * it on writes the marker and lays the top-level blocks out in the canvas's grid, in one undo
 * step; turning it off removes only the marker, so the layout is kept for the next time. Ctrl+E
 * toggles between the canvas and the outline; a touch phone, which has no switch, goes between them
 * through *Page actions*. The real backend stores the marker and the rects,
 * so each test reads them back after leaving the page and returning.
 */

const SCOPE = { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL }
const BOARD = 'Launch canvas board'
const TEXTS = ['Alpha card', 'Beta card']

interface Board {
  pageId: string
  alpha: string
  beta: string
}

/** A plain page, not a canvas, holding the two blocks of `TEXTS`. */
async function seedPage(page: Page): Promise<Board> {
  const pageId = await ipc<string>(page, 'create_page_in_space', {
    parentId: null,
    content: BOARD,
    spaceId: SEED_IDS.SPACE_PERSONAL,
  })
  const ids: string[] = []
  for (const content of TEXTS) {
    const { id } = await ipc<{ id: string }>(page, 'create_block', {
      blockType: 'content',
      content,
      parentId: pageId,
      index: null,
      scope: SCOPE,
      blockId: null,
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
const outlineRows = (page: Page): Locator =>
  page.locator('.page-editor [data-testid="block-static"]')
const viewSwitch = (page: Page): Locator => page.getByRole('radiogroup', { name: 'Editing mode' })

/** Check or uncheck the header menu's Canvas row, from the state opposite to `on`. */
async function setCanvas(page: Page, on: boolean): Promise<void> {
  await page.getByRole('button', { name: 'Page actions', exact: true }).click()
  const row = page.getByRole('menuitemcheckbox', { name: 'Canvas' })
  await expect(row).toHaveAttribute('aria-checked', String(!on))
  await row.click()
}

/** The text properties the backend holds for a block, by key. */
async function stored(page: Page, blockId: string): Promise<Record<string, string | null>> {
  const rows = await ipc<Record<string, Array<{ key: string; value_text: string | null }>>>(
    page,
    'get_batch_properties',
    { blockIds: [blockId] },
  )
  return Object.fromEntries((rows[blockId] ?? []).map((row) => [row.key, row.value_text]))
}

const storedRect = async (page: Page, blockId: string): Promise<string | null> =>
  (await stored(page, blockId))['canvas_rect'] ?? null
const storedMarker = async (page: Page, pageId: string): Promise<string | null> =>
  (await stored(page, pageId))['canvas'] ?? null

/** Where the canvas draws a card, in world pixels. */
async function place(el: Locator): Promise<[x: number, y: number]> {
  const [x = Number.NaN, y = Number.NaN] = await el.evaluate((node) =>
    [...(node as HTMLElement).style.transform.matchAll(/-?\d+(?:\.\d+)?/g)].map(Number),
  )
  return [x, y]
}

/** How many of the cards drawn cover part of another. */
const overlaps = (page: Page): Promise<number> =>
  cards(page).evaluateAll((els) => {
    const boxes = els.map((el) => el.getBoundingClientRect())
    return boxes.filter((a, i) =>
      boxes
        .slice(i + 1)
        .some((b) => a.x < b.right && b.x < a.right && a.y < b.bottom && b.y < a.bottom),
    ).length
  })

/** Drag card `el` by (`dx`, `dy`) world pixels; it is 240 world pixels wide. */
async function dragBy(page: Page, el: Locator, dx: number, dy: number): Promise<void> {
  const box = await el.boundingBox()
  if (box === null) throw new Error('no layout box')
  const k = box.width / 240
  const from = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(from.x + (dx * k) / 2, from.y + (dy * k) / 2)
  await page.mouse.move(from.x + dx * k, from.y + dy * k)
  await page.mouse.up()
}

test.describe('Turning a page into a canvas (#7214) @canvas @pages @editor', () => {
  test.beforeEach(async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await waitForBoot(page)
  })

  test('turns a two-block page into two cards, the same blocks under Blocks, and a canvas again on return', async ({
    page,
  }) => {
    const { pageId, alpha, beta } = await seedPage(page)
    await openPage(page, BOARD)
    await expect(outlineRows(page)).toHaveText(TEXTS)
    await expect(viewport(page)).toHaveCount(0)

    await setCanvas(page, true)
    await expect(cards(page)).toHaveText(TEXTS)
    // The canvas's grid for unplaced cards: a row from the origin, 240 × 120 with a gap of 40.
    await expect.poll(() => place(card(page, 'Alpha card'))).toEqual([0, 0])
    await expect.poll(() => place(card(page, 'Beta card'))).toEqual([280, 0])
    expect(await storedMarker(page, pageId)).toBe('true')
    expect(await storedRect(page, alpha)).toBe('[0,0,240,120]')
    expect(await storedRect(page, beta)).toBe('[280,0,240,120]')
    expect(await axeViolations(page, '[data-testid="canvas-view"]')).toEqual([])

    await viewSwitch(page).getByRole('radio', { name: 'Blocks' }).click()
    await expect(viewport(page)).toHaveCount(0)
    await expect(outlineRows(page)).toHaveText(TEXTS)

    await reopenPage(page, BOARD)
    await expect(viewport(page)).toBeVisible()
    await expect(cards(page)).toHaveText(TEXTS)
    await expect(viewSwitch(page).getByRole('radio', { name: 'Canvas' })).toBeChecked()
  })

  test('lays the cards of long blocks out clear of each other, those that come later too', async ({
    page,
  }) => {
    const { pageId } = await seedPage(page)
    const add = (content: string): Promise<unknown> =>
      ipc(page, 'create_block', {
        blockType: 'content',
        content,
        parentId: pageId,
        index: null,
        scope: SCOPE,
        blockId: null,
      })
    const code = Array.from({ length: 12 }, (_, i) => `const x${i} = f(${i}) // a comment`)
    await add(Array.from({ length: 13 }, (_, i) => `Line ${i + 1}`).join('\n'))
    await add(['```js', ...code, '```'].join('\n'))
    await add('A paragraph of plain words that goes on for quite a while. '.repeat(6).trim())
    for (let i = 0; i < 5; i++) await add(`Short ${i}`)
    await settleBackend(page)
    await openPage(page, BOARD)
    await setCanvas(page, true)
    await expect(cards(page)).toHaveCount(10)

    expect(await overlaps(page)).toBe(0)

    // Written elsewhere, as on another device: they wait in a grid beside the placed cards.
    await add('Later and long\n'.repeat(12).trim())
    for (let i = 0; i < 5; i++) await add(`Later ${i}`)
    await settleBackend(page)
    await reopenPage(page, BOARD)
    await expect(cards(page)).toHaveCount(16)
    expect(await overlaps(page)).toBe(0)
  })

  test('at the largest text size, leaves room for words of which one fits a line', async ({
    page,
  }) => {
    await page.evaluate(() => localStorage.setItem('agaric-font-size', 'large'))
    await page.reload()
    await waitForBoot(page)
    const { pageId } = await seedPage(page)
    const contents = ['Donaudampfschiff '.repeat(12).trim(), ...Array<string>(5).fill('Short')]
    for (const content of contents) {
      await ipc(page, 'create_block', {
        blockType: 'content',
        content,
        parentId: pageId,
        index: null,
        scope: SCOPE,
        blockId: null,
      })
    }
    await settleBackend(page)
    await openPage(page, BOARD)
    await setCanvas(page, true)
    await expect(cards(page)).toHaveCount(8)
    expect(await overlaps(page)).toBe(0)
  })

  interface Tall {
    content: string
    task?: 'due' | 'all'
    nested?: true
  }

  const long = (letters: number): string =>
    'Plan the beds before the frost comes back and buy the seeds that sold out so early last year '
      .repeat(5)
      .slice(0, letters)

  test('leaves room for a heading, and for words that do not fit a line', async ({ page }) => {
    await expectRoomFor(page, [
      { content: `# ${long(100)}` },
      { content: `## ${long(100)}` },
      { content: `### ${long(140)}` },
      {
        content:
          'Donaudampfschifffahrtsgesellschaft und die Weihnachtsbaumverkaufsstelle in Oberammergau '.repeat(
            3,
          ),
      },
    ])
  })

  test('leaves room for a task’s marks and the count of its nested blocks', async ({ page }) => {
    await expectRoomFor(page, [
      { content: long(85), task: 'due', nested: true },
      {
        content: Array.from({ length: 12 }, (_, i) => `Line ${i}`).join('\n'),
        task: 'due',
        nested: true,
      },
      { content: long(350), task: 'all', nested: true },
    ])
  })

  /** Each block, on a page of its own above four short ones, ends before the card below it. */
  async function expectRoomFor(page: Page, tall: Tall[]): Promise<void> {
    const pages: string[] = []
    for (const i of tall.keys())
      pages.push(
        await ipc<string>(page, 'create_page_in_space', {
          parentId: null,
          content: `Tall ${i}`,
          spaceId: SEED_IDS.SPACE_PERSONAL,
        }),
      )
    const SHORT = Array.from({ length: 4 }, (_, k) => `Short ${k}`)
    const ids = await seedSearchBlocks(
      page,
      tall.flatMap(({ content, task }, i) => [
        {
          content,
          parentId: pages[i] ?? '',
          ...(task && { todo: 'TODO', due: '2020-01-02' }),
          ...(task === 'all' && { priority: '1', scheduled: '2020-01-01' }),
        },
        ...SHORT.map((text) => ({ content: text, parentId: pages[i] ?? '' })),
      ]),
    )
    await seedSearchBlocks(
      page,
      tall.flatMap(({ nested }, i) =>
        nested ? [{ content: 'Nested', parentId: ids[i * (1 + SHORT.length)] ?? '' }] : [],
      ),
    )

    for (const [i, { content }] of tall.entries()) {
      const title = `Tall ${i}`
      await openPage(page, title)
      await setCanvas(page, true)
      await expect(cards(page)).toHaveCount(5)
      await expect(card(page, 'Short 3').getByTestId('block-static')).toBeVisible()

      const [above, below] = await Promise.all([
        cards(page).first().boundingBox(),
        card(page, 'Short 3').boundingBox(),
      ])
      if (above === null || below === null) throw new Error('no layout box')
      expect(below.x).toBeCloseTo(above.x)
      expect(below.y, content).toBeGreaterThan(above.y + above.height)
    }
  }

  test('Ctrl+Z un-converts the page, which then opens as blocks', async ({ page }) => {
    const { pageId, alpha, beta } = await seedPage(page)
    await openPage(page, BOARD)
    await expect(outlineRows(page)).toHaveText(TEXTS)

    await setCanvas(page, true)
    await expect(cards(page)).toHaveText(TEXTS)
    await expect.poll(() => storedMarker(page, pageId)).toBe('true')

    await page.keyboard.press('Control+z')
    await expect(viewport(page)).toHaveCount(0)
    await expect(outlineRows(page)).toHaveText(TEXTS)
    // One step: the marker and the rects written with it are all gone.
    expect(await storedMarker(page, pageId)).toBeNull()
    expect(await storedRect(page, alpha)).toBeNull()
    expect(await storedRect(page, beta)).toBeNull()

    await reopenPage(page, BOARD)
    await expect(outlineRows(page)).toHaveText(TEXTS)
    await expect(viewport(page)).toHaveCount(0)
  })

  test('turned off and on again, the cards keep the places they had', async ({ page }) => {
    const { pageId, alpha, beta } = await seedPage(page)
    await openPage(page, BOARD)
    await setCanvas(page, true)
    await expect(cards(page)).toHaveText(TEXTS)

    // Short of the canvas's edge, where a card held pans it.
    await dragBy(page, card(page, 'Alpha card'), 0, 200)
    await expect.poll(() => storedRect(page, alpha)).toBe('[0,200,240,120]')

    await setCanvas(page, false)
    await expect(viewport(page)).toHaveCount(0)
    await expect(outlineRows(page)).toHaveText(TEXTS)
    expect(await storedMarker(page, pageId)).toBeNull()
    expect(await storedRect(page, alpha)).toBe('[0,200,240,120]')
    expect(await storedRect(page, beta)).toBe('[280,0,240,120]')

    await reopenPage(page, BOARD)
    await expect(outlineRows(page)).toHaveText(TEXTS)
    await expect(viewport(page)).toHaveCount(0)

    await setCanvas(page, true)
    await expect(cards(page)).toHaveText(TEXTS)
    await expect.poll(() => place(card(page, 'Alpha card'))).toEqual([0, 200])
    await expect.poll(() => place(card(page, 'Beta card'))).toEqual([280, 0])

    // Turning it off is one undo step too.
    await setCanvas(page, false)
    await expect(viewport(page)).toHaveCount(0)
    await page.keyboard.press('Control+z')
    await expect(cards(page)).toHaveText(TEXTS)
    await expect.poll(() => storedMarker(page, pageId)).toBe('true')
    await expect.poll(() => place(card(page, 'Alpha card'))).toEqual([0, 200])
  })

  test('Ctrl+E on a canvas page goes to the outline and back', async ({ page }) => {
    await seedPage(page)
    await openPage(page, BOARD)
    await setCanvas(page, true)
    await expect(cards(page)).toHaveText(TEXTS)

    await viewport(page).focus()
    await page.keyboard.press('Control+e')
    await expect(viewport(page)).toHaveCount(0)
    await expect(outlineRows(page)).toHaveText(TEXTS)
    // The device's usual outline mode, not Page.
    await expect(viewSwitch(page).getByRole('radio', { name: 'Blocks' })).toBeChecked()

    await page.keyboard.press('Control+e')
    await expect(cards(page)).toHaveText(TEXTS)
    await expect(viewSwitch(page).getByRole('radio', { name: 'Canvas' })).toBeChecked()
  })
})

test.describe('A canvas page on a touch phone (#7214) @canvas @pages @mobile', () => {
  const iPhone13 = devices['iPhone 13']
  test.use({
    viewport: iPhone13.viewport,
    hasTouch: iPhone13.hasTouch,
    isMobile: iPhone13.isMobile,
    deviceScaleFactor: iPhone13.deviceScaleFactor,
    userAgent: iPhone13.userAgent,
  })

  test.beforeEach(async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await waitForBoot(page)
  })

  test('Page actions shows the outline with Edit as blocks and the canvas again with View as canvas', async ({
    page,
  }) => {
    const { pageId } = await seedPage(page)
    await openPageMobile(page, BOARD)
    const pageAction = async (role: 'menuitem' | 'menuitemcheckbox', name: string) => {
      await page.getByRole('button', { name: 'Page actions', exact: true }).tap()
      await page.getByRole(role, { name, exact: true }).tap()
    }
    await expect(viewSwitch(page)).toHaveCount(0)

    await pageAction('menuitemcheckbox', 'Canvas')
    await expect(cards(page)).toHaveText(TEXTS)
    await expect.poll(() => storedMarker(page, pageId)).toBe('true')

    await pageAction('menuitem', 'Edit as blocks')
    await expect(viewport(page)).toHaveCount(0)
    await expect(outlineRows(page)).toHaveText(TEXTS)

    await pageAction('menuitem', 'View as canvas')
    await expect(viewport(page)).toBeVisible()
    await expect(cards(page)).toHaveText(TEXTS)
  })
})
