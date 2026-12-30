/**
 * How notes read (#7595): a heading stands further from the text above it than
 * from the text it introduces, by the same room in Blocks and in Page mode,
 * and the notes column holds about as many characters at each text size while
 * Settings keeps its width.
 */

import type { Locator, Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  centerOf,
  expect,
  navigateToView,
  openPage,
  renderedFrame,
  test,
  waitForBoot,
} from './helpers'
import { openInPageMode, openPageByTitle, seedPage } from './page-mode'

const TITLE = 'Room above headings'
const ROWS = [
  [0, '# Opening heading'],
  [0, 'first text'],
  [0, '## Second level'],
  [0, 'second text'],
  [0, '### Third level'],
  [0, 'third text'],
] as const

/** The lines of the page's texts, top to bottom: `[text, top, bottom]` in CSS px. */
function lines(page: Page, texts: string): Promise<Array<[string, number, number]>> {
  return page.locator(texts).evaluateAll((els) =>
    els.map((el) => {
      const text = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode()
      const range = document.createRange()
      range.selectNodeContents(text ?? el)
      const { top, bottom } = range.getBoundingClientRect()
      return [el.textContent ?? '', top, bottom]
    }),
  )
}

/** The room above and below the heading `text`, in CSS px. */
async function room(page: Page, texts: string, text: string): Promise<[number, number]> {
  const all = await lines(page, texts)
  const at = all.findIndex(([t]) => t === text)
  const [above, heading, below] = [all[at - 1], all[at], all[at + 1]]
  if (!above || !heading || !below) throw new Error(`${text}: no text on both sides`)
  return [heading[1] - above[2], below[1] - heading[2]]
}

const BLOCKS_TEXT = '[data-testid="block-static"]'
const PAGE_TEXT = '[data-testid="page-mode-editor"] .page-block-content'

async function box(locator: Locator) {
  const b = await locator.boundingBox()
  if (b === null) throw new Error('not laid out')
  return b
}

/** Until no row slides: a drag moves the rows it passes, and a drop puts them back. */
async function rowsStill(page: Page): Promise<void> {
  const tree = page.getByTestId('block-tree')
  await expect.poll(() => tree.evaluate((el) => el.getAnimations({ subtree: true }).length)).toBe(0)
}

/** Drag `source` by its handle to where the middle of `target` was, which slides away, and hold it. */
async function hold(page: Page, source: Locator, target: Locator): Promise<void> {
  await rowsStill(page)
  await source.hover()
  const from = await centerOf(source.getByTestId('drag-handle'), 'drag handle')
  const to = await centerOf(target, 'target')
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(from.x, to.y, { steps: 20 })
  await renderedFrame(page)
  await rowsStill(page)
}

const row = (page: Page, id: string | undefined): Locator =>
  page.locator(`[data-testid="sortable-block"][data-block-id="${id}"]`)

test.describe('room above headings @editor @pages', () => {
  test.use({ viewport: { width: 1280, height: 900 } })

  test('a heading stands off the text above it, the same in both modes', async ({ page }) => {
    await waitForBoot(page)
    await seedPage(page, TITLE, ROWS)
    await openPageByTitle(page, TITLE)
    await expect(page.locator(BLOCKS_TEXT)).toHaveCount(ROWS.length)

    const blocks = {
      h2: await room(page, BLOCKS_TEXT, 'Second level'),
      h3: await room(page, BLOCKS_TEXT, 'Third level'),
    }
    expect(blocks.h2[0], 'above h2').toBeGreaterThanOrEqual(2 * blocks.h2[1])
    expect(blocks.h3[0], 'above h3').toBeGreaterThanOrEqual(2 * blocks.h3[1])

    await openInPageMode(page, TITLE, ROWS.length)
    const h2 = await room(page, PAGE_TEXT, 'Second level')
    const h3 = await room(page, PAGE_TEXT, 'Third level')
    expect(Math.abs(h2[0] - blocks.h2[0]), 'above h2 in Page mode').toBeLessThanOrEqual(1)
    expect(Math.abs(h3[0] - blocks.h3[0]), 'above h3 in Page mode').toBeLessThanOrEqual(1)
  })

  test('a page that starts with a heading starts at its top, in both modes', async ({ page }) => {
    await waitForBoot(page)
    const { ids } = await seedPage(page, TITLE, ROWS)
    await openPageByTitle(page, TITLE)
    const tree = await box(page.getByTestId('block-tree'))
    expect((await box(row(page, ids[0]))).y).toBe(tree.y)

    await openInPageMode(page, TITLE, ROWS.length)
    const editor = page.getByTestId('page-mode-editor')
    const padding = await editor.evaluate((el) =>
      Number.parseFloat(getComputedStyle(el).paddingTop),
    )
    const heading = await box(editor.locator('h1'))
    expect(heading.y - (await box(editor)).y).toBeCloseTo(padding, 0)
  })

  test("a nested heading's guide runs through the room above it, to its parent's", async ({
    page,
  }) => {
    await waitForBoot(page)
    const { ids } = await seedPage(page, TITLE, [
      [0, 'parent'],
      [1, 'child'],
      [1, '## Nested heading'],
    ])
    await openPageByTitle(page, TITLE)
    const above = await box(row(page, ids[1]).getByTestId('indent-guide'))
    const guide = await box(row(page, ids[2]).getByTestId('indent-guide'))
    expect(guide.y).toBeLessThanOrEqual(above.y + above.height)
  })

  test('a heading scrolled away keeps its height, room included', async ({ page }) => {
    await waitForBoot(page)
    const { ids } = await seedPage(page, TITLE, [
      ...ROWS,
      ...Array.from({ length: 60 }, (_, i) => [0, `filler ${i}`] as const),
    ])
    await openPageByTitle(page, TITLE)
    const item = (n: number) => page.locator(`li[data-block-id="${ids[n]}"]`)
    // From the row above the heading to the row below it, read at once: the page may still move.
    const pitch = () =>
      page.evaluate(
        ([above, below]) => {
          const top = (id: string) =>
            document.querySelector(`li[data-block-id="${id}"]`)?.getBoundingClientRect().top ??
            Number.NaN
          return top(below) - top(above)
        },
        [ids[1] as string, ids[3] as string] as const,
      )
    await expect(item(3)).toBeVisible()
    const shown = await pitch()
    await item(ids.length - 1).scrollIntoViewIfNeeded()
    await expect(item(2)).toHaveAttribute('data-placeholder', '')
    expect(await pitch()).toBe(shown)
  })

  test('a heading at the top of the screen is still there in Page mode, its room above it', async ({
    page,
  }) => {
    await waitForBoot(page)
    const rows = Array.from(
      { length: 40 },
      (_, i) => [0, i % 8 === 4 ? `## Head ${i}` : `row ${i}`] as const,
    )
    await seedPage(page, TITLE, [...rows])
    await openPageByTitle(page, TITLE)
    const heading = page.getByRole('heading', { name: 'Head 12', exact: true })
    await heading.waitFor()
    const pane = page.locator('#main-content')
    const top = async () => (await box(heading)).y - (await box(pane)).y
    // The heading's own text at the top, the room above it scrolled away.
    await pane.evaluate((el, y) => el.scrollBy(0, y), (await top()) - 6)
    // To the nearest whole pixel, which is what a scroller stops at.
    const before = await top()
    expect(Math.abs(before - 6)).toBeLessThan(1)

    await page.keyboard.press('Control+e')
    await expect(page.getByTestId('page-mode-editor')).toBeVisible()
    await expect(page.locator('[data-slot="mode-swap-outgoing"]')).toHaveCount(0)
    expect(Math.abs((await top()) - before)).toBeLessThanOrEqual(4)
  })

  test('a drop above and one below a heading show their line there, and land there', async ({
    page,
  }) => {
    await waitForBoot(page)
    const { ids } = await seedPage(page, TITLE, ROWS)
    await openPageByTitle(page, TITLE)
    const order = () =>
      page
        .getByTestId('sortable-block')
        .evaluateAll(
          (els, all) => els.map((el) => all.indexOf(el.getAttribute('data-block-id') ?? '')),
          ids,
        )
    const heading = row(page, ids[2])
    const line = page.locator('.drop-indicator')

    // Up from below it: the line shows above the heading.
    await hold(page, row(page, ids[5]), heading)
    const upper = await box(line)
    expect(upper.y).toBeGreaterThanOrEqual((await box(row(page, ids[1]))).y)
    expect(upper.y + upper.height).toBeLessThanOrEqual((await box(heading)).y)
    await page.mouse.up()
    await expect.poll(order).toEqual([0, 1, 5, 2, 3, 4])

    // Down from above it: the line shows below the heading.
    await hold(page, row(page, ids[1]), heading)
    const lower = await box(line)
    const at = await box(heading)
    expect(lower.y).toBeGreaterThanOrEqual(at.y + at.height)
    expect(lower.y + lower.height).toBeLessThanOrEqual((await box(row(page, ids[3]))).y)
    await page.mouse.up()
    await expect.poll(order).toEqual([0, 5, 2, 1, 3, 4])
  })
})

for (const [size, notes] of [
  ['small', 574],
  ['medium', 656],
  ['large', 738],
] as const) {
  test(`at ${size} the notes column is ${notes} px, and Settings 736 px @editor @pages @settings`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.addInitScript((s) => localStorage.setItem('agaric-font-size', s), size)
    await waitForBoot(page)
    await openPage(page, 'Getting Started')
    expect((await box(page.locator('.page-editor'))).width).toBe(notes)
    expect((await box(page.locator('.page-header:visible'))).width).toBe(notes)

    await navigateToView(page, 'Settings')
    const panel = page.locator('[role="tabpanel"][data-testid^="settings-panel-"]')
    await expect(panel).toBeVisible()
    expect((await box(panel)).width).toBe(736)
  })
}

for (const size of ['small', 'medium', 'large'] as const) {
  test(`at ${size} the bar of selected blocks keeps its buttons on one line @editor`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.addInitScript((s) => localStorage.setItem('agaric-font-size', s), size)
    await waitForBoot(page)
    await openPage(page, 'Getting Started')
    for (const n of [0, 1]) {
      await page
        .getByTestId('block-static')
        .nth(n)
        .click({ modifiers: ['Control'], position: { x: 6, y: 6 } })
    }
    const buttons = page.getByTestId('batch-toolbar').getByRole('button')
    await expect(buttons).toHaveCount(9)
    const middles = await buttons.evaluateAll((els) =>
      els.map((el) => {
        const { top, bottom } = el.getBoundingClientRect()
        return Math.round((top + bottom) / 2)
      }),
    )
    expect(new Set(middles).size).toBe(1)
  })
}

for (const font of ['default', 'literata', 'hyperlegible']) {
  test(`in ${font} a row with inline code, a tag, a block reference or a formula is as tall as a plain one @editor @pages`, async ({
    page,
  }) => {
    await page.addInitScript((f) => localStorage.setItem('agaric:note-font', f), font)
    await waitForBoot(page)
    await seedPage(page, TITLE, [
      [0, 'plain text'],
      [0, 'some `code` here'],
      [0, `tagged #[${SEED_IDS.TAG_WORK}] here`],
      [0, `see ((${SEED_IDS.BLOCK_GS_1})) here`],
      [0, 'a formula $x + y$ here'],
    ])
    await openPageByTitle(page, TITLE)
    const rows = page.locator(BLOCKS_TEXT)
    await expect(rows).toHaveCount(5)
    await expect(rows.nth(2).locator('.tag-ref-chip')).toHaveText('work')
    await expect(rows.nth(3).locator('.block-ref-chip')).toContainText('Welcome')
    await expect(rows.nth(4).locator('.katex')).toBeVisible()
    const heights = await rows.evaluateAll((els) =>
      els.map((el) => el.getBoundingClientRect().height),
    )
    expect(heights).toEqual([32, 32, 32, 32, 32])
  })
}

test('tags on two lines of text keep apart @editor @pages', async ({ page }) => {
  await waitForBoot(page)
  await seedPage(page, TITLE, [[0, `#[${SEED_IDS.TAG_WORK}] `.repeat(30).trim()]])
  await openPageByTitle(page, TITLE)
  const chips = page.locator(BLOCKS_TEXT).locator('.tag-ref-chip')
  await expect(chips).toHaveCount(30)
  const [first, last] = [await box(chips.first()), await box(chips.last())]
  const lineHeight = await page
    .locator(BLOCKS_TEXT)
    .evaluate((el) => Number.parseFloat(getComputedStyle(el).lineHeight))
  expect(last.y - first.y).toBeGreaterThanOrEqual(lineHeight)
  expect(lineHeight - first.height).toBeGreaterThan(0.5)
})
