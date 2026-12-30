/**
 * Clicking into a block moves none of its text: a code block's lines,
 * and the page links and tags of a paragraph, whether they touch or have words
 * between them. Page mode draws them at the same places.
 */

import type { Locator, Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import { expect, focusBlockById, ipc, saveBlock, test, waitForBoot } from './helpers'
import { modeSwitch, openPageByTitle, PAGE_EDITOR, seedPage } from './page-mode'

const LINK = `[[${SEED_IDS.PAGE_QUICK_NOTES}]]`
const OTHER = `[[${SEED_IDS.PAGE_GETTING_STARTED}]]`
const TAG = `#[${SEED_IDS.TAG_WORK}]`
const CHIPS = '.block-link-chip, .tag-ref-chip'

const row = (page: Page, id: string) =>
  page.locator(`[data-testid="sortable-block"][data-block-id="${id}"]`)
const editorOf = (page: Page, id: string) =>
  row(page, id).getByTestId('block-editor').locator('.ProseMirror')

/** The left edge of each chip under `scope`, from the left edge of the text's column. */
function chipXs(scope: Locator): Promise<number[]> {
  return scope.evaluate((root, chips) => {
    const text = document.createTreeWalker(root, NodeFilter.SHOW_TEXT).nextNode()
    const line = document.createRange()
    line.selectNodeContents(text as Node)
    const start = line.getBoundingClientRect().left
    return [...root.querySelectorAll(chips)].map(
      (chip) => Math.round((chip.getBoundingClientRect().left - start) * 10) / 10,
    )
  }, CHIPS)
}

/** The gap, in px, between the first two chips under `scope`. */
function gapBetween(scope: Locator): Promise<number> {
  return scope.evaluate((root, chips) => {
    const [a, b] = [...root.querySelectorAll(chips)].map((chip) => chip.getBoundingClientRect())
    return (b?.left ?? 0) - (a?.right ?? 0)
  }, CHIPS)
}

test.describe('focus moves no text sideways @editor @pages', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('links and tags keep their places, touching or apart', async ({ page }) => {
    const cases = [
      ['touching links', `see ${LINK}${OTHER} then`],
      ['a space between', `see ${LINK} ${OTHER} then`],
      ['words between', `see ${LINK} and ${OTHER} then`],
      ['a touching link and tag', `see ${LINK}${TAG} then`],
      ['three in a row', `see ${TAG}${LINK}${OTHER} then`],
    ] as const
    const { ids } = await seedPage(
      page,
      'Chips on focus',
      cases.map(([, content]) => [0, content] as const),
    )
    await openPageByTitle(page, 'Chips on focus')
    const atRest: number[][] = []
    for (const [i, [name]] of cases.entries()) {
      const id = ids[i] as string
      const text = page.locator(`[data-testid="block-static"][data-block-id="${id}"]`)
      await expect(text.locator(CHIPS)).toHaveCount(i === 4 ? 3 : 2)
      const before = await chipXs(text)
      atRest.push(before)
      if (i === 0) expect(await gapBetween(text), 'touching chips read as two').toBeGreaterThan(3)
      await focusBlockById(page, id)
      await expect(editorOf(page, id).locator(CHIPS)).toHaveCount(i === 4 ? 3 : 2)
      expect(await chipXs(editorOf(page, id)), name).toEqual(before)
      await saveBlock(page, 'Escape')
    }
    await modeSwitch(page, 'Page').click()
    for (const [i, [name]] of cases.entries()) {
      const block = page.locator(`${PAGE_EDITOR} [data-page-block-id="${ids[i]}"]`)
      await expect(block.locator(CHIPS)).toHaveCount(i === 4 ? 3 : 2)
      expect(await chipXs(block.locator('.page-block-content')), `${name}, page mode`).toEqual(
        atRest[i],
      )
    }
  })

  test('an embed’s row keeps its text where it is once unlocked, each line under the first', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 700, height: 800 })
    const long = 'Walk the harbour at low tide and note each mooring that has moved. '
      .repeat(4)
      .trim()
    const { pageId, ids } = await seedPage(page, 'Survey', [
      [0, long],
      [0, `In a list: ${long}`],
      [0, 'שלום עולם'],
    ])
    await ipc(page, 'set_property', {
      blockId: ids[1],
      key: 'listStyle',
      value: {
        value_text: 'bullet',
        value_num: null,
        value_date: null,
        value_ref: null,
        value_bool: null,
      },
    })
    await seedPage(page, 'Embeds it', [[0, `{{embed [[${pageId}]]}}`]])
    await openPageByTitle(page, 'Embeds it')
    const embed = page.getByTestId('embed-container')
    const embedded = (id: string) => embed.locator(`[data-embed-block-id="${id}"]`)
    /** Where the row's mark and each line of its text stand, from the row's corner, and the row's height. */
    const places = (id: string) =>
      embedded(id).evaluate((el) => {
        const box = el.getBoundingClientRect()
        const mark = el.querySelector('.embed-row-marker, .list-marker')?.getBoundingClientRect()
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
        while (walker.nextNode() && walker.currentNode.parentElement?.closest('.list-marker'));
        const range = document.createRange()
        range.selectNodeContents(walker.currentNode)
        // By line: the editor has a box of its own for the space a line ends with.
        const starts: Record<number, number> = {}
        for (const { top, left } of range.getClientRects()) {
          const line = Math.round(top - box.top)
          starts[line] = Math.min(starts[line] ?? Infinity, Math.round(left - box.left))
        }
        return {
          starts,
          height: Math.round(box.height),
          mark: mark && [Math.round(mark.left - box.left), Math.round(mark.top - box.top)],
        }
      })
    await expect(embedded(ids[1] as string).locator('.list-marker')).toBeVisible()
    const locked = await Promise.all(ids.map(places))
    for (const { starts } of locked.slice(0, 2)) {
      expect(Object.keys(starts).length).toBeGreaterThan(1)
      expect(new Set(Object.values(starts)).size, 'each line under the first').toBe(1)
    }
    await embed.getByRole('button', { name: 'Edit this embed in place' }).click()
    for (const [i, id] of ids.entries()) {
      if (i > 0)
        await embedded(id)
          .getByText(i === 1 ? 'In a list' : 'שלום')
          .click()
      await expect(embedded(id).locator('.ProseMirror')).toBeVisible()
      expect(locked[i]?.mark).toBeDefined()
      expect(await places(id)).toEqual(locked[i])
    }
  })

  test('a code block keeps its text and its box, and the block after it its place', async ({
    page,
  }) => {
    const { ids } = await seedPage(page, 'Code on focus', [
      [0, '```js\nconst answer = 42\nreturn answer\n```'],
      [0, 'after'],
    ])
    await openPageByTitle(page, 'Code on focus')
    const id = ids[0] as string
    /** Where the code's first word starts, its box's height, and where the next block's text starts. */
    const place = (scope: Locator) =>
      scope.locator('pre').evaluate((pre) => {
        const box = pre.getBoundingClientRect()
        const word = (pre.querySelector('.hljs-keyword') as Element).getBoundingClientRect()
        return { x: word.left, y: word.top, below: word.top - box.top, height: box.height }
      })
    const next = page.getByText('after', { exact: true })
    const nextTop = async () => (await next.boundingBox())?.y
    const text = page.locator(`[data-testid="block-static"][data-block-id="${id}"]`)
    // The highlighter colours the code after the first paint.
    await expect(text.locator('.hljs-keyword').first()).toBeVisible()
    const before = [await place(text), await nextTop()]
    await focusBlockById(page, id)
    await expect(editorOf(page, id).locator('.hljs-keyword').first()).toBeVisible()
    expect([await place(editorOf(page, id)), await nextTop()]).toEqual(before)
  })

  test('a click on a line in page mode leaves the diagram that starts the page drawn', async ({
    page,
  }) => {
    await seedPage(page, 'Diagram first', [
      [0, '```mermaid\ngraph TD\n  A --> B\n```'],
      [0, 'after'],
    ])
    await openPageByTitle(page, 'Diagram first')
    await modeSwitch(page, 'Page').click()
    const diagram = page.getByTestId('mermaid-rendered')
    await expect(diagram.locator('svg').first()).toBeVisible()
    await page.locator(PAGE_EDITOR).getByText('after', { exact: true }).click()
    await expect(page.locator(PAGE_EDITOR)).toBeFocused()
    await expect(diagram).toBeVisible()

    await diagram.locator('svg').first().click()
    const show = page.getByTestId('mermaid-toggle-source')
    await expect(show).toHaveText('Show diagram')
    // The fence's label would be drawn over it.
    const label = await show.evaluate((button) => {
      const host = button.closest('.md-reveal-block-syntax')
      return host === null ? 'no syntax shown' : getComputedStyle(host, '::before').content
    })
    expect(label).toBe('none')
  })
})
