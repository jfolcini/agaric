/**
 * A list item's wrapped lines start under its text, not under its marker: a
 * bulleted or numbered block at rest, while edited, in page mode, in an embed
 * and in the *Edit as Markdown* preview, and a Markdown list inside one block,
 * left to right and right to left.
 */

import type { Locator, Page } from '@playwright/test'

import { expect, focusBlockById, ipc, saveBlock, test, waitForBoot } from './helpers'
import { modeSwitch, openInPageMode, openPageByTitle, PAGE_EDITOR, seedPage } from './page-mode'

const ENGLISH = 'A list item whose words run on '.repeat(12).trim()
const HEBREW = 'זהו פריט ברשימה שהמילים שלו נמשכות '.repeat(12).trim()

type Kind = 'bullet' | 'ordered' | null

/** One block per case: its Markdown, its list style, and the text whose lines are read. */
const CASES: ReadonlyArray<{ name: string; content: string; style: Kind; text: string }> = [
  { name: 'bulleted block', content: ENGLISH, style: 'bullet', text: ENGLISH },
  { name: 'numbered block', content: ENGLISH, style: 'ordered', text: ENGLISH },
  { name: 'bulleted block, right to left', content: HEBREW, style: 'bullet', text: HEBREW },
  { name: 'numbered block, right to left', content: HEBREW, style: 'ordered', text: HEBREW },
  { name: 'Markdown bullets', content: `- ${ENGLISH}\n- b`, style: null, text: ENGLISH },
  { name: 'Markdown numbers', content: `1. ${ENGLISH}\n2. b`, style: null, text: ENGLISH },
  { name: 'nested bullets', content: `- a\n  - ${ENGLISH}`, style: null, text: ENGLISH },
  { name: 'Markdown bullets, right to left', content: `- ${HEBREW}`, style: null, text: HEBREW },
  { name: 'Markdown numbers, right to left', content: `1. ${HEBREW}`, style: null, text: HEBREW },
]

async function setListStyle(page: Page, blockId: string, style: string): Promise<void> {
  await ipc(page, 'set_property', {
    blockId,
    key: 'listStyle',
    value: {
      value_text: style,
      value_num: null,
      value_date: null,
      value_ref: null,
      value_bool: null,
    },
  })
}

async function seedCases(page: Page, title: string): Promise<string[]> {
  const { ids } = await seedPage(
    page,
    title,
    CASES.map(({ content }) => [0, content] as const),
  )
  for (const [i, { style }] of CASES.entries()) {
    if (style !== null) await setListStyle(page, ids[i] as string, style)
  }
  return ids
}

/**
 * Where each line of `text` under `scope` starts, measured from the edge of the
 * box it is read from: the left one, or the right one for right-to-left text.
 */
async function lineStarts(scope: Locator, text: string): Promise<number[]> {
  await expect(scope).toContainText(text)
  return scope.evaluate(
    (root, { needle, rtl }) => {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
      let node = walker.nextNode()
      while (node !== null && !node.textContent?.includes(needle)) node = walker.nextNode()
      if (node === null) throw new Error('the text is in no single node')
      const range = document.createRange()
      range.selectNodeContents(node)
      const box = root.getBoundingClientRect()
      // The space a wrapped line ends in hangs past its edge, in a box of its own.
      return [...range.getClientRects()]
        .filter((line) => line.width > 5)
        .map((line) => Math.round(rtl ? box.right - line.right : line.left - box.left))
    },
    { needle: text, rtl: text === HEBREW },
  )
}

/** Every line of `text` starts where its first does, past the marker's room. */
async function expectHangs(scope: Locator, name: string, text: string): Promise<void> {
  const [first = 0, ...rest] = await lineStarts(scope, text)
  expect(first, `${name}: room for the marker`).toBeGreaterThan(15)
  expect(rest.length, `${name}: wraps`).toBeGreaterThan(0)
  expect(rest, name).toEqual(rest.map(() => first))
}

/** Where the digits of the marker under `scope` start and end, from the left edge of its box. */
const numberEdges = (scope: Locator) =>
  scope.evaluate((root) => {
    const range = document.createRange()
    range.selectNodeContents(root.querySelector('.list-marker')?.firstChild as Node)
    const { left } = root.getBoundingClientRect()
    const digits = range.getBoundingClientRect()
    return { start: Math.round(digits.left - left), end: Math.round(digits.right - left) }
  })

const row = (page: Page, id: string) =>
  page.locator(`[data-testid="sortable-block"][data-block-id="${id}"]`)

test.describe('wrapped list lines hang under the text @editor @pages', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('block mode, at rest and while edited, with the marker where it was', async ({ page }) => {
    const ids = await seedCases(page, 'List hang')
    await openPageByTitle(page, 'List hang')
    for (const [i, { name, style, text }] of CASES.entries()) {
      const id = ids[i] as string
      const marker = row(page, id).locator('.list-marker')
      await expect(marker).toHaveCount(style === null ? 0 : 1)
      const atRest = page.locator(`[data-testid="block-static"][data-block-id="${id}"]`)
      await expectHangs(atRest, `${name}, at rest`, text)
      const starts = await lineStarts(atRest, text)
      const markerX = style === null ? null : (await marker.boundingBox())?.x

      await focusBlockById(page, id)
      const editor = row(page, id).getByTestId('block-editor').locator('.ProseMirror')
      await expect(marker).toHaveCount(style === null ? 0 : 1)
      await expectHangs(editor, `${name}, edited`, text)
      expect((await lineStarts(editor, text))[0], `${name}: focus moves no text`).toBe(starts[0])
      if (markerX !== null) expect((await marker.boundingBox())?.x).toBe(markerX)
      await saveBlock(page, 'Escape')
    }
  })

  test('page mode', async ({ page }) => {
    const ids = await seedCases(page, 'List hang page')
    await openInPageMode(page, 'List hang page', CASES.length)
    for (const [i, { name, style, text }] of CASES.entries()) {
      const block = page.locator(`${PAGE_EDITOR} [data-page-block-id="${ids[i]}"]`)
      await expect(block.locator(':scope > .list-marker')).toHaveCount(style === null ? 0 : 1)
      await expectHangs(block, name, text)
    }
  })

  test('an item numbered 10 hangs as one numbered 9 does', async ({ page }) => {
    const { ids } = await seedPage(
      page,
      'List hang ten',
      Array.from({ length: 10 }, () => [0, ENGLISH] as const),
    )
    for (const blockId of ids) await setListStyle(page, blockId, 'ordered')
    await page.setViewportSize({ width: 1280, height: 1600 })
    const expectTenth = async (mode: string, block: (id: string) => Locator) => {
      const [ninth, tenth] = [block(ids[8] as string), block(ids[9] as string)]
      await expect(tenth.locator('.list-marker')).toHaveText('10.')
      await expectHangs(tenth, `item 10, ${mode}`, ENGLISH)
      const starts = await lineStarts(ninth, ENGLISH)
      expect(await lineStarts(tenth, ENGLISH), mode).toEqual(starts)
      // The narrower number starts its cell of the outline's grid; the wider one keeps the
      // space before the text.
      expect((await numberEdges(ninth)).start, mode).toBe((starts[0] as number) - 24)
      expect((await numberEdges(tenth)).end, mode).toBe((starts[0] as number) - 8)
    }
    await openPageByTitle(page, 'List hang ten')
    const atRest = (id: string) =>
      page.locator(`[data-testid="block-static"][data-block-id="${id}"]`)
    await expectTenth('block mode', atRest)
    await focusBlockById(page, ids[9] as string)
    await expectTenth('edited', (id) =>
      id === ids[9] ? row(page, id).locator('.ProseMirror') : atRest(id),
    )
    await modeSwitch(page, 'Page').click()
    await expectTenth('page mode', (id) =>
      page.locator(`${PAGE_EDITOR} [data-page-block-id="${id}"]`),
    )
  })

  test('the Edit as Markdown preview', async ({ page }) => {
    await seedCases(page, 'List hang preview')
    await openPageByTitle(page, 'List hang preview')
    await page.getByRole('button', { name: 'Page actions', exact: true }).click()
    await page.getByRole('menuitem', { name: 'Edit as Markdown', exact: true }).click()
    await page.getByRole('tab', { name: 'Preview', exact: true }).click()
    const rows = page.getByTestId('page-source-preview-block')
    await expect(rows).toHaveCount(CASES.length)
    for (const [i, { name, text }] of CASES.entries()) {
      await expectHangs(rows.nth(i).locator('.block-static'), `${name}, previewed`, text)
    }
    // The marker leads its row where a plain block's text would.
    const bulleted = rows.first().locator('.block-static')
    const marker = bulleted.locator('.list-marker')
    expect((await marker.boundingBox())?.x).toBe((await bulleted.boundingBox())?.x)
  })

  test('embedded blocks, in block mode and page mode', async ({ page }) => {
    const ids = await seedCases(page, 'List hang source')
    // One of each kind of marker, few enough to be on screen together.
    const embedded = [1, 2, 6, 7]
    await seedPage(
      page,
      'List hang embeds',
      embedded.map((i) => [0, `{{embed ((${ids[i]}))}}`] as const),
    )
    await page.setViewportSize({ width: 1280, height: 1600 })
    const expectAll = async (mode: string, view: string) => {
      const embeds = page.locator(view).getByTestId('embed-tree')
      await expect(embeds).toHaveCount(embedded.length)
      for (const [at, i] of embedded.entries()) {
        const { name, style, text } = CASES[i] as (typeof CASES)[number]
        // The style comes after the words, and makes their room.
        await expect(embeds.nth(at).locator('.list-marker')).toHaveCount(style === null ? 0 : 1)
        const words = embeds.nth(at).locator('[dir="auto"]').first()
        await expectHangs(words, `${name}, embedded, ${mode}`, text)
      }
    }
    await openPageByTitle(page, 'List hang embeds')
    await expectAll('block mode', 'main')
    await modeSwitch(page, 'Page').click()
    await expectAll('page mode', PAGE_EDITOR)
  })
})
