/**
 * The outline's spacing grid, as painted: what leads a line stands in cells
 * 1.5 text sizes wide. A text starts on its level's edge, or one cell on after
 * a checkbox, bullet or number; a child starts one cell in, under a task too;
 * with a mouse the chevron and the grip stand in the cells before the edge, a
 * tablet's chevron in the one beside it and a phone's at the row's end. Each
 * outline line runs through the centre of a cell in every row it passes, and
 * neither through a chevron or a grip nor inside a row's frame, which starts
 * just left of its outermost glyph and is even above and below the capitals.
 * Block mode and page mode alike, at every text size, against the mock backend.
 * Then `/todo`, Ctrl+Enter and the block menu each make a plain line a task.
 */

import type { Locator, Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  activeMenu,
  expect,
  expect44,
  focusBlockById,
  ipc,
  openPage,
  openPageMobile,
  test,
  typeSlashCommand,
  waitForBoot,
} from './helpers'
import { caret } from './page-mode'

const SCOPE = { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL }
const EDITOR = '[data-testid="page-mode-editor"]'

type Mark = 'TODO' | 'bullet' | 'ordered'
type Row = [depth: number, text: string, mark?: Mark]

/** Each text starts with a flat-topped capital, whose ink gives the capitals' height. */
const ROWS: readonly Row[] = [
  [0, 'Harvest plan'],
  [1, 'Hire the press', 'TODO'],
  [2, 'Haul the crates'],
  [2, 'Hose them down', 'TODO'],
  [1, 'Hoe', 'bullet'],
  [0, 'Hedge the path', 'TODO'],
  [1, 'Hazel'],
  [0, 'Hang the nets', 'bullet'],
  [1, 'Hooks', 'ordered'],
  [0, 'Hut'],
]
const depthOf = (i: number): number => ROWS[i]?.[0] ?? 0
const isParent = (i: number): boolean => i + 1 < ROWS.length && depthOf(i + 1) > depthOf(i)

async function seed(page: Page, title: string, rows: readonly Row[]): Promise<string[]> {
  const pageId = await ipc<string>(page, 'create_page_in_space', {
    parentId: null,
    content: title,
    spaceId: SCOPE.space_id,
  })
  const ids: string[] = []
  const atDepth: string[] = [pageId]
  for (const [depth, content, mark] of rows) {
    const { id } = await ipc<{ id: string }>(page, 'create_block', {
      blockType: 'content',
      content,
      parentId: atDepth[depth],
      index: null,
      scope: SCOPE,
    })
    if (mark === 'TODO') await ipc(page, 'set_todo_state', { blockId: id, state: mark })
    else if (mark !== undefined) {
      await ipc(page, 'set_property', {
        blockId: id,
        key: 'listStyle',
        value: { value_text: mark },
      })
    }
    atDepth[depth + 1] = id
    ids.push(id)
  }
  return ids
}

type Mode = 'Blocks' | 'Page'

async function setMode(page: Page, name: Mode): Promise<void> {
  await page.getByRole('radiogroup', { name: 'Editing mode' }).getByRole('radio', { name }).click()
  if (name === 'Page') await expect(page.locator(EDITOR)).toBeVisible()
  else await expect(page.getByTestId('block-tree')).toBeVisible()
}

const blockRow = (page: Page, id: string | undefined): Locator =>
  page.locator(`[data-testid="sortable-block"][data-block-id="${id}"]`)
const pageBlock = (page: Page, id: string | undefined): Locator =>
  page.locator(`${EDITOR} [data-page-block-id="${id}"]`)
const rowOf = (page: Page, mode: Mode, id: string | undefined): Locator =>
  mode === 'Blocks' ? blockRow(page, id) : pageBlock(page, id)

interface Box {
  left: number
  right: number
  top: number
  bottom: number
}
const middle = (box: Box | null | undefined): number =>
  box ? (box.left + box.right) / 2 : Number.NaN

const middleY = (box: Box | null): number => (box ? (box.top + box.bottom) / 2 : Number.NaN)

/** The boxes that hold a row's glyphs, null for one it does not show, and its text's size. */
function boxes(row: Locator) {
  return row.evaluate((el) => {
    const plain = ({ left, right, top, bottom }: DOMRect) => ({ left, right, top, bottom })
    const own = (selector: string): Element | undefined =>
      [...el.querySelectorAll(selector)].find(
        (found) => found.closest('[data-page-block], [data-testid="sortable-block"]') === el,
      )
    const shown = (glyph: Element | null | undefined) =>
      glyph && getComputedStyle(glyph.closest('button') ?? glyph).opacity === '1'
        ? plain(glyph.getBoundingClientRect())
        : null
    const text = own('.page-block-content, .ProseMirror, [data-testid="block-static"]') as Element
    const walker = document.createTreeWalker(text, NodeFilter.SHOW_TEXT, {
      acceptNode: (node) =>
        node.textContent?.trim() && !node.parentElement?.closest('.list-marker')
          ? NodeFilter.FILTER_ACCEPT
          : NodeFilter.FILTER_SKIP,
    })
    const node = walker.nextNode() as Text
    const letter = document.createRange()
    letter.setStart(node, 0)
    letter.setEnd(node, 1)
    const grip = el.hasAttribute('data-page-grip-on')
      ? document.querySelector('[data-page-grip] svg')
      : own('[data-testid="drag-handle"] svg')
    const marker = own('.task-checkbox, .list-marker')
    return {
      size: Number.parseFloat(getComputedStyle(node.parentElement as Element).fontSize),
      row: plain(el.getBoundingClientRect()),
      frame: own('[data-testid="block-frame"]')?.getBoundingClientRect().toJSON() as
        | Box
        | undefined,
      letter: plain(letter.getBoundingClientRect()),
      mark: marker ? plain(marker.getBoundingClientRect()) : null,
      grip: shown(grip),
      chevron: shown(own('[data-testid="collapse-toggle"] svg')),
    }
  })
}

/**
 * What the screen shows now: the extent of the ink inside each box of `inks`, and
 * whether a line is painted at each point of `lines`, told from the ground beside it.
 */
async function painted(
  page: Page,
  inks: Record<string, Box | null>,
  lines: ReadonlyArray<{ x: number; y: number }>,
): Promise<{ ink: Record<string, Box | null>; line: boolean[] }> {
  const png = (await page.screenshot()).toString('base64')
  return page.evaluate(
    async ({ data, regions, points }) => {
      const bytes = Uint8Array.from(atob(data), (c) => c.codePointAt(0) ?? 0)
      const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }))
      const canvas = new OffscreenCanvas(image.width, image.height)
      const ctx = canvas.getContext('2d') as OffscreenCanvasRenderingContext2D
      ctx.drawImage(image, 0, 0)
      const scale = image.width / innerWidth
      const { data: px } = ctx.getImageData(0, 0, image.width, image.height)
      const apart = (x: number, y: number, x0: number, y0: number): number => {
        const [a, b] = [(y * image.width + x) * 4, (y0 * image.width + x0) * 4]
        return [0, 1, 2].reduce((sum, i) => sum + Math.abs((px[a + i] ?? 0) - (px[b + i] ?? 0)), 0)
      }
      const ink: Record<
        string,
        { left: number; right: number; top: number; bottom: number } | null
      > = {}
      for (const [name, box] of Object.entries(regions)) {
        ink[name] = null
        if (box === null) continue
        const [x0, x1] = [Math.floor(box.left * scale), Math.ceil(box.right * scale)]
        const [y0, y1] = [Math.floor(box.top * scale), Math.ceil(box.bottom * scale)]
        const xs: number[] = []
        const ys: number[] = []
        for (let y = y0; y < y1; y += 1) {
          for (let x = x0; x < x1; x += 1) {
            if (apart(x, y, x0, y0) > 60) {
              xs.push(x)
              ys.push(y)
            }
          }
        }
        if (xs.length === 0) continue
        ink[name] = {
          left: Math.min(...xs) / scale,
          right: (Math.max(...xs) + 1) / scale,
          top: Math.min(...ys) / scale,
          bottom: (Math.max(...ys) + 1) / scale,
        }
      }
      const line = points.map(({ x, y }) => {
        const [cx, cy] = [Math.round(x * scale), Math.round(y * scale)]
        // A hairline stands within a pixel of its centre; 7 px off is clear of every glyph.
        return [-1, 0, 1].some((dx) => apart(cx + dx, cy, cx - 7 * scale, cy) > 6)
      })
      return { ink, line }
    },
    { data: png, regions: inks, points: lines },
  )
}

type Device = 'mouse' | 'phone' | 'tablet'

/** Where the grid puts things, from the column's edge and the text's size. */
function grid(edge: number, size: number, device: Device) {
  const cell = 1.5 * size
  /** The first box's centre: a finger's checkbox is an eighth larger. */
  const center = (device === 'mouse' ? 0.5 : 0.5625) * size
  return {
    cell,
    level: (depth: number) => edge + depth * cell,
    /** The centre of the cell `back` cells before the edge of `depth`. */
    middle: (depth: number, back = 0) => edge + (depth - back) * cell + center,
  }
}

/** Every row of `ROWS` at rest: its text, its mark, a finger's chevron, and the lines past it. */
async function expectRowsOnGrid(
  page: Page,
  mode: Mode,
  ids: readonly string[],
  device: Device,
  size: number,
): Promise<ReturnType<typeof grid> & { end: number | undefined }> {
  const plain = await boxes(rowOf(page, mode, ids.at(-1)))
  expect(plain.size, `${mode}: text size`).toBe(size)
  const at = grid(plain.letter.left, size, device)
  const ends: number[] = []
  for (const [i, [depth, text, mark]] of ROWS.entries()) {
    const what = `${mode}, "${text}"`
    const row = await boxes(rowOf(page, mode, ids[i]))
    expect(row.letter.left, `${what}: text`).toBeCloseTo(
      at.level(depth) + (mark === undefined ? 0 : at.cell),
      0,
    )
    const y = (row.letter.top + row.letter.bottom) / 2
    const levels = Array.from({ length: depth }, (_, level) => level)
    // A number's marker box holds its full stop too; its text's start says enough.
    const { ink, line } = await painted(
      page,
      { mark: mark === 'ordered' ? null : row.mark, chevron: row.chevron },
      levels.map((level) => ({ x: at.middle(level), y })),
    )
    if (mark !== undefined && mark !== 'ordered') {
      expect(Math.abs(middle(ink['mark']) - at.middle(depth)), `${what}: mark`).toBeLessThan(0.8)
    }
    const beside = device === 'tablet' && isParent(i)
    expect(line, `${what}: lines at rest`).toEqual(
      levels.map((level) => !(beside && level === depth - 1)),
    )
    if (device === 'mouse' || !isParent(i)) {
      expect(row.chevron, `${what}: no chevron at rest`).toBeNull()
    } else if (beside) {
      expect(
        Math.abs(middle(ink['chevron']) - at.middle(depth, 1)),
        `${what}: chevron`,
      ).toBeLessThan(0.8)
    } else ends.push(middle(ink['chevron']))
  }
  // A phone's stand under one another at the rows' ends, whatever their level.
  if (device === 'phone') {
    expect(ends).toHaveLength(ROWS.filter((_, i) => isParent(i)).length)
    for (const end of ends) expect(end).toBe(ends[0])
    expect(ends[0]).toBeGreaterThan((page.viewportSize()?.width ?? 0) - 60)
  }
  return { ...at, end: ends[0] }
}

for (const [name, size] of [
  ['small', 14],
  ['medium', 16],
  ['large', 18],
] as const) {
  test.describe(`the outline's grid with a mouse, ${name} text @editor @pages`, () => {
    test.use({
      viewport: { width: 1280, height: 800 },
      deviceScaleFactor: 2,
      colorScheme: 'light',
    })

    test('text, marks, grip, chevron, lines and frame in both modes', async ({ page }) => {
      await page.addInitScript((s) => localStorage.setItem('agaric-font-size', s), name)
      await waitForBoot(page)
      await page.emulateMedia({ reducedMotion: 'reduce' })
      const ids = await seed(page, 'Grid', ROWS)
      await openPage(page, 'Grid')
      const lefts: number[][] = []
      for (const mode of ['Blocks', 'Page'] as const) {
        await setMode(page, mode)
        await page.mouse.move(1270, 790)
        const at = await expectRowsOnGrid(page, mode, ids, 'mouse', size)
        const texts: number[] = []
        lefts.push(texts)
        for (const [i, [depth, text]] of ROWS.entries()) {
          const what = `${mode}, the mouse on "${text}"`
          const row = rowOf(page, mode, ids[i])
          const { letter: rest } = await boxes(row)
          await row.hover()
          if (mode === 'Page') await expect(row).toHaveAttribute('data-page-grip-on', '')
          else await expect(row.getByTestId('drag-handle')).toHaveCSS('opacity', '1')
          const { letter, grip, chevron, frame } = await boxes(row)
          texts.push(letter.left)
          expect(letter.left, `${what}: moves no text`).toBe(rest.left)
          const cells = isParent(i) ? 2 : 1
          const levels = Array.from({ length: depth }, (_, level) => level)
          // Between two rows of the grip's dots, above the point of the chevron.
          const y = ((grip?.top ?? 0) + (grip?.bottom ?? 0)) / 2 - 0.13 * size
          const { ink, line } = await painted(page, { grip, chevron, letter }, [
            ...levels.map((level) => ({ x: at.middle(level), y })),
            ...levels.map((level) => ({ x: at.middle(level), y: (frame?.top ?? 0) + 2 })),
            ...levels.map((level) => ({ x: at.middle(level), y: (frame?.bottom ?? 0) - 2 })),
          ])
          expect(
            Math.abs(middle(ink['grip']) - at.middle(depth, cells)),
            `${what}: grip`,
          ).toBeLessThan(0.8)
          if (cells === 2) {
            expect(
              Math.abs(middle(ink['chevron']) - at.middle(depth, 1)),
              `${what}: chevron`,
            ).toBeLessThan(0.8)
          } else expect(chevron, `${what}: no chevron`).toBeNull()
          const clear = levels.map((level) => level < depth - cells)
          expect(line.slice(0, depth), `${what}: no line through a glyph`).toEqual(clear)
          if (mode === 'Page') continue
          expect(line.slice(depth), `${what}: no line in the fill`).toEqual([...clear, ...clear])
          if (frame === undefined) throw new Error('no frame')
          expect(frame.left, `${what}: fill just left of the grip`).toBeCloseTo(
            at.middle(depth, cells) - 0.75 * size,
            0,
          )
          const above = (ink['letter']?.top ?? Number.NaN) - frame.top
          const below = frame.bottom - (ink['letter']?.bottom ?? Number.NaN)
          expect(
            Math.abs(above - below),
            `${what}: fill ${above} above the capitals, ${below} below`,
          ).toBeLessThanOrEqual(1.5)
        }
      }
      for (const [i, x] of (lefts[0] ?? []).entries()) {
        expect(lefts[1]?.[i], `"${ROWS[i]?.[1]}" in page mode as in block mode`).toBeCloseTo(x, 0)
      }
    })

    test('the editing box starts where the fill does, with no line inside', async ({ page }) => {
      await page.addInitScript((s) => localStorage.setItem('agaric-font-size', s), name)
      await waitForBoot(page)
      const ids = await seed(page, 'Grid', ROWS)
      await openPage(page, 'Grid')
      const at = grid((await boxes(blockRow(page, ids.at(-1)))).letter.left, size, 'mouse')
      for (const i of [1, 2]) {
        const row = blockRow(page, ids[i])
        const { letter: rest } = await boxes(row)
        await focusBlockById(page, ids[i] as string)
        await page.mouse.move(1270, 790)
        const { frame, letter } = await boxes(row)
        if (frame === undefined) throw new Error('no frame')
        const [depth, text] = ROWS[i] as Row
        expect(letter.left, `"${text}": its text stays`).toBeCloseTo(rest.left, 0)
        expect(frame.left, `"${text}": box`).toBeCloseTo(
          at.middle(depth, isParent(i) ? 2 : 1) - 0.75 * size,
          0,
        )
        const inside = at.middle(depth - 1)
        const across = (within: number) =>
          [frame.top - 3, frame.top + within, frame.bottom - within].map((y) => ({ x: inside, y }))
        const { line } = await painted(page, {}, across(3))
        expect(line, `"${text}": the line stops at the box`).toEqual([true, false, false])
        await page.keyboard.press('Escape')
        await expect(page.locator('li:focus').filter({ has: row })).toBeVisible()
        // Inside the ring's own stroke.
        const { line: ringed } = await painted(page, {}, across(5))
        expect(ringed, `"${text}": and at the keyboard's ring`).toEqual([true, false, false])
      }
    })

    test('no line through a folded chevron, nor a grip beside a selection checkbox', async ({
      page,
    }) => {
      await page.addInitScript((s) => localStorage.setItem('agaric-font-size', s), name)
      await waitForBoot(page)
      await page.emulateMedia({ reducedMotion: 'reduce' })
      const ids = await seed(page, 'Grid', ROWS)
      await openPage(page, 'Grid')
      const at = grid((await boxes(blockRow(page, ids.at(-1)))).letter.left, size, 'mouse')
      const selected = blockRow(page, ids[2])
      await selected.getByTestId('block-static').click({ modifiers: ['Control'] })
      await selected.hover()
      await expect(selected.getByTestId('drag-handle')).toHaveCSS('opacity', '1')
      const { grip } = await boxes(selected)
      expect(Math.abs(middle(grip) - at.middle(0)), 'the grip, a cell further out').toBeLessThan(1)
      const beside = { x: at.middle(0), y: middleY(grip) - 0.13 * size }
      expect((await painted(page, {}, [beside])).line, 'no line through it').toEqual([false])
      await page.keyboard.press('Escape')
      await expect(page.getByTestId('batch-toolbar')).toHaveCount(0)

      const folded = blockRow(page, ids[1])
      await folded.hover()
      await folded.getByTestId('collapse-toggle').click()
      for (const mode of ['Blocks', 'Page'] as const) {
        await setMode(page, mode)
        await page.mouse.move(1270, 790)
        const { letter, chevron } = await boxes(rowOf(page, mode, ids[1]))
        expect(chevron, `${mode}: a folded chevron shows at rest`).not.toBeNull()
        // Just above the chevron's arms, and above the gap they stand in.
        const { line } = await painted(page, {}, [
          { x: at.middle(0), y: middleY(chevron) - 0.4 * size },
          { x: at.middle(0), y: letter.top - 4 },
        ])
        expect(line, `${mode}: the line breaks around it`).toEqual([false, true])
      }
    })
  })
}

for (const [device, viewport, name, size] of [
  ['phone', { width: 360, height: 800 }, 'medium', 16],
  ['phone', { width: 360, height: 800 }, 'large', 18],
  ['tablet', { width: 820, height: 1180 }, 'medium', 16],
] as const) {
  test.describe(`the outline's grid with a finger, ${device}, ${name} text @editor @pages @mobile`, () => {
    test.use({
      viewport,
      hasTouch: true,
      isMobile: true,
      deviceScaleFactor: 2,
      colorScheme: 'light',
    })

    test('text, marks, chevrons and lines in both modes, each target 44 px', async ({ page }) => {
      await page.addInitScript((s) => localStorage.setItem('agaric-font-size', s), name)
      await waitForBoot(page)
      const ids = await seed(page, 'Grid', ROWS)
      await (device === 'phone' ? openPageMobile(page, 'Grid') : openPage(page, 'Grid'))
      const ends: Array<number | undefined> = []
      for (const mode of ['Blocks', 'Page'] as const) {
        if (device === 'tablet') await setMode(page, mode)
        else if (mode === 'Page') {
          await page.getByRole('button', { name: 'Page actions', exact: true }).tap()
          await page.getByRole('menuitem', { name: 'Edit as page', exact: true }).tap()
          await expect(page.locator(EDITOR)).toBeVisible()
        }
        await expect(rowOf(page, mode, ids.at(-1))).toBeVisible()
        ends.push((await expectRowsOnGrid(page, mode, ids, device, size)).end)
        await expect(page.getByTestId('drag-handle')).toHaveCount(0)
        if (device === 'phone') {
          await expect44(
            rowOf(page, mode, ids[1]).getByTestId('collapse-toggle').first(),
            `${mode}: a nested parent's chevron`,
          )
        }
      }
      expect(ends[1], "page mode's chevrons under block mode's").toBe(ends[0])
    })
  })
}

test.describe('gutter layout: setting a task @editor @pages', () => {
  test.use({ viewport: { width: 1280, height: 800 } })

  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  const todo = async (page: Page, id: string | undefined) =>
    (await ipc<{ todo_state: string | null }>(page, 'get_block', { blockId: id })).todo_state

  test('block mode: /todo, Ctrl+Enter and the context menu each make a plain line a task', async ({
    page,
  }) => {
    const ids = await seed(page, 'Tasks blocks', [
      [0, 'one'],
      [0, 'two'],
      [0, 'three'],
    ])
    await openPage(page, 'Tasks blocks')

    await blockRow(page, ids[2]).getByTestId('block-static').click({ button: 'right' })
    await activeMenu(page).getByRole('menuitem', { name: 'Set as TODO' }).click()
    await expect.poll(() => todo(page, ids[2])).toBe('TODO')
    await expect(blockRow(page, ids[2]).getByTestId('task-checkbox-todo')).toBeVisible()

    await focusBlockById(page, ids[0] as string)
    await typeSlashCommand(page, 'todo')
    await page.keyboard.press('Enter')
    await expect.poll(() => todo(page, ids[0])).toBe('TODO')

    await focusBlockById(page, ids[1] as string)
    await page.keyboard.press('Control+Enter')
    await expect.poll(() => todo(page, ids[1])).toBe('TODO')
  })

  test('page mode: /todo, Ctrl+Enter and the block menu each make a plain line a task', async ({
    page,
  }) => {
    const ids = await seed(page, 'Tasks page', [
      [0, 'one'],
      [0, 'two'],
      [0, 'three'],
    ])
    await openPage(page, 'Tasks page')
    await setMode(page, 'Page')

    await caret(page, 0, 'end')
    await page.keyboard.type(' /todo')
    await expect(page.locator('#suggestion-todo')).toHaveAttribute('aria-selected', 'true')
    await page.keyboard.press('Enter')
    await expect.poll(() => todo(page, ids[0])).toBe('TODO')

    await caret(page, 1, 'end')
    await page.keyboard.press('Control+Enter')
    await expect.poll(() => todo(page, ids[1])).toBe('TODO')

    await pageBlock(page, ids[2]).locator('.page-block-content').click({ button: 'right' })
    await page
      .getByRole('menu', { name: 'Block actions' })
      .getByRole('menuitem', { name: 'Set as TODO' })
      .click()
    await expect.poll(() => todo(page, ids[2])).toBe('TODO')
    await expect(pageBlock(page, ids[2]).getByTestId('task-checkbox-todo')).toBeVisible()
  })
})
