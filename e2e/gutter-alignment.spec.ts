/**
 * A block's gutter controls (grip, chevron, task checkbox) centre on the first
 * line of its text, in page mode and in block mode, at every font-size setting,
 * on a task whose text is a page link (with the cursor in it, showing its
 * source, and without), a plain block with blocks under it, and headings.
 *
 * Block mode's row with the cursor in it is left out: its toolbar sits above
 * the text, inside the block's box, and the controls centre on the box.
 */

import type { Locator, Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import { expect, ipc, openPageMobile, test, waitForBoot } from './helpers'
import { seedPage } from './page-mode'

const SCOPE = { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL }
const EDITOR = '[data-testid="page-mode-editor"]'

interface Rows {
  focused: string
  unfocused: string
  plain: string
  heading: string
  h1: string
  h6: string
}

async function seed(page: Page, title: string): Promise<Rows> {
  const create = async (parentId: string, content: string): Promise<string> =>
    (
      await ipc<{ id: string }>(page, 'create_block', {
        blockType: 'content',
        content,
        parentId,
        index: null,
        scope: SCOPE,
      })
    ).id
  const target = await ipc<string>(page, 'create_page_in_space', {
    parentId: null,
    content: 'DX Instance runner',
    spaceId: SCOPE.space_id,
  })
  const pageId = await ipc<string>(page, 'create_page_in_space', {
    parentId: null,
    content: title,
    spaceId: SCOPE.space_id,
  })
  const focused = await create(pageId, `[[${target}]]`)
  const unfocused = await create(pageId, `[[${target}]]`)
  const plain = await create(pageId, 'Plain parent')
  await create(plain, 'child')
  const heading = await create(pageId, '## Heading parent')
  await create(heading, 'child')
  const h1 = await create(pageId, '# Heading one')
  await create(h1, 'child')
  const h6 = await create(pageId, '###### Heading six')
  await create(h6, 'child')
  for (const blockId of [focused, unfocused]) {
    await ipc(page, 'set_todo_state', { blockId, state: 'TODO' })
  }
  return { focused, unfocused, plain, heading, h1, h6 }
}

async function open(page: Page, title: string): Promise<void> {
  await page.keyboard.press('Control+k')
  await page.locator('[cmdk-input]').first().fill(title)
  await page.locator('[cmdk-item]').filter({ hasText: title }).first().waitFor()
  await page.keyboard.press('Enter')
  await expect(page.locator('[aria-label="Page title"]')).toHaveText(title)
}

/**
 * Each control's vertical centre minus the centre of the first line of `row`'s
 * text, in px. Page mode's one grip sits outside the row.
 */
function offsets(row: Locator, mode: 'block' | 'page'): Promise<Record<string, number>> {
  return row.evaluate((el, editingMode) => {
    const middle = (box: DOMRect): number => box.top + box.height / 2
    const text = el.querySelector('.page-block-content, .ProseMirror, [data-testid="block-static"]')
    if (text === null) throw new Error('no text')
    const walker = document.createTreeWalker(text, NodeFilter.SHOW_TEXT, {
      acceptNode: (node) =>
        node.textContent?.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP,
    })
    const first = walker.nextNode()
    if (first === null) throw new Error('no text node')
    const range = document.createRange()
    range.selectNodeContents(first)
    const line = range.getClientRects()[0]
    if (line === undefined) throw new Error('no line box')
    const own = (selector: string): Element | undefined =>
      [...el.querySelectorAll(selector)].find(
        (control) => control.closest('[data-page-block], [data-testid="sortable-block"]') === el,
      )
    const controls: Record<string, Element | null | undefined> = {
      grip:
        editingMode === 'page'
          ? document.querySelector('[data-page-grip] svg')
          : own('[data-testid="drag-handle"] svg'),
      chevron: own('[data-testid="collapse-toggle"] svg'),
      checkbox: own('.task-checkbox'),
    }
    const out: Record<string, number> = {}
    for (const [name, control] of Object.entries(controls)) {
      if (control) out[name] = middle(control.getBoundingClientRect()) - middle(line)
    }
    return out
  }, mode)
}

function expectCentred(found: Record<string, number>, expected: readonly string[]): void {
  expect(Object.keys(found).toSorted()).toEqual([...expected].toSorted())
  for (const [name, offset] of Object.entries(found)) {
    expect(Math.abs(offset), `${name} is ${offset}px off the first line`).toBeLessThanOrEqual(1)
  }
}

for (const size of ['small', 'medium', 'large'] as const) {
  test.describe(`gutter controls centre on the first line, ${size} text @editor @pages`, () => {
    test.beforeEach(async ({ page }) => {
      await page.addInitScript((s) => {
        localStorage.setItem('agaric-font-size', s)
        // The middle of its line is the middle of its letters.
        localStorage.setItem('agaric:note-font', 'inter')
      }, size)
      await waitForBoot(page)
    })

    test('in block mode', async ({ page }) => {
      const rows = await seed(page, `Gutter ${size}`)
      await open(page, `Gutter ${size}`)
      const row = (id: string) =>
        page.locator(`[data-testid="sortable-block"][data-block-id="${id}"]`)
      await expect(page.locator('[data-testid="sortable-block"]')).toHaveCount(10)
      const cases = [
        [rows.unfocused, ['grip', 'checkbox']],
        [rows.plain, ['grip', 'chevron']],
        [rows.heading, ['grip', 'chevron']],
        [rows.h1, ['grip', 'chevron']],
        [rows.h6, ['grip', 'chevron']],
      ] as const
      for (const [id, controls] of cases) {
        await row(id).hover()
        expectCentred(await offsets(row(id), 'block'), controls)
      }
    })

    test('in page mode, with the cursor in a link showing its source', async ({ page }) => {
      const rows = await seed(page, `Gutter page ${size}`)
      await open(page, `Gutter page ${size}`)
      await page
        .getByRole('radiogroup', { name: 'Editing mode' })
        .getByRole('radio', { name: 'Page' })
        .click()
      const row = (id: string) => page.locator(`${EDITOR} [data-page-block-id="${id}"]`)
      await expect(page.locator(`${EDITOR} [data-page-block]`)).toHaveCount(10)
      // Into the first block's link, which shows its source.
      await page.evaluate((selector) => {
        const { editor } = document.querySelector(selector) as HTMLElement & {
          editor: { commands: { setTextSelection: (pos: number) => boolean; focus: () => boolean } }
        }
        editor.commands.setTextSelection(3)
        editor.commands.focus()
      }, EDITOR)
      await expect(row(rows.focused)).toContainText('[[')
      const cases = [
        [rows.focused, ['grip', 'checkbox']],
        [rows.unfocused, ['grip', 'checkbox']],
        [rows.plain, ['grip', 'chevron']],
        [rows.heading, ['grip', 'chevron']],
        [rows.h1, ['grip', 'chevron']],
        [rows.h6, ['grip', 'chevron']],
      ] as const
      for (const [id, controls] of cases) {
        await row(id).hover()
        await expect(row(id)).toHaveAttribute('data-page-grip-on', '')
        expectCentred(await offsets(row(id), 'page'), controls)
      }
    })
  })
}

test.describe('marks stand on the capitals of the note typeface @editor @settings', () => {
  /** Each mark's middle minus the middle of the first line's capitals, in px. */
  const fromCapitals = (row: Locator): Promise<Record<string, number>> =>
    row.evaluate((el) => {
      const text = el.querySelector(
        '.page-block-content, [data-testid="block-static"]',
      ) as HTMLElement
      const inner = text.querySelector('p') ?? text
      const words = [...inner.childNodes].findLast((node) => node.textContent?.trim()) as Node
      const range = document.createRange()
      range.selectNodeContents(words)
      const pen = document.createElement('canvas').getContext('2d') as CanvasRenderingContext2D
      const { fontSize, fontFamily } = getComputedStyle(inner)
      pen.font = `${fontSize} ${fontFamily}`
      const letter = pen.measureText('H')
      const capitals =
        range.getBoundingClientRect().top +
        letter.fontBoundingBoxAscent -
        letter.actualBoundingBoxAscent / 2
      const middle = (mark: Element) => {
        const box = mark.getBoundingClientRect()
        return box.top + box.height / 2 - capitals
      }
      const out: Record<string, number> = {}
      for (const [name, control] of Object.entries({
        checkbox: el.querySelector('.task-checkbox'),
        chevron: el.querySelector('[data-testid="collapse-toggle"] svg'),
        // Page mode's one grip sits outside the row.
        grip:
          el.querySelector('[data-testid="drag-handle"] svg') ??
          document.querySelector('[data-page-grip] svg'),
      })) {
        if (control) out[name] = middle(control)
      }
      const marker = el.querySelector('.list-marker')
      if (marker) {
        const dot = getComputedStyle(marker, '::before')
        // `translate` keeps its percentage: `0px calc(-50% + 1.44px)`.
        const drop = Number.parseFloat(/([\d.]+)px\)$/.exec(dot.translate)?.[1] ?? '0')
        out['dot'] =
          marker.getBoundingClientRect().top + Number.parseFloat(dot.top) + drop - capitals
      }
      return out
    })

  for (const face of ['literata', 'inter'] as const) {
    test(`a bullet and a checkbox, in ${face}`, async ({ page }) => {
      await page.addInitScript((f) => localStorage.setItem('agaric:note-font', f), face)
      await waitForBoot(page)
      const title = `Marks ${face}`
      const { ids } = await seedPage(page, title, [
        [0, 'Hand in the report'],
        [0, 'Hand in the report'],
      ])
      const [task = '', item = ''] = ids
      await ipc(page, 'set_todo_state', { blockId: task, state: 'TODO' })
      await ipc(page, 'set_property', {
        blockId: item,
        key: 'listStyle',
        value: {
          value_text: 'bullet',
          value_num: null,
          value_date: null,
          value_ref: null,
          value_bool: null,
        },
      })
      await open(page, title)
      const row = (id: string) =>
        page.locator(`[data-testid="sortable-block"][data-block-id="${id}"]`)
      await expect(row(item).locator('.list-marker')).toHaveCount(1)
      const { checkbox = Number.NaN } = await fromCapitals(row(task))
      const { dot = Number.NaN } = await fromCapitals(row(item))
      // Without `--marker-drop` both are a pixel above them in Literata.
      expect(Math.abs(checkbox), `the checkbox is ${checkbox}px off`).toBeLessThan(0.75)
      expect(Math.abs(dot), `the bullet is ${dot}px off`).toBeLessThan(0.75)
    })
  }

  /** The page *Marks* in Literata, open: a task with a block under it. Answers the task's id. */
  async function openTask(page: Page, goTo: typeof open): Promise<string> {
    await page.addInitScript(() => localStorage.setItem('agaric:note-font', 'literata'))
    await waitForBoot(page)
    const { ids } = await seedPage(page, 'Marks', [
      [0, 'Hand in the report'],
      [1, 'By Friday'],
    ])
    const [task = ''] = ids
    await ipc(page, 'set_todo_state', { blockId: task, state: 'TODO' })
    await goTo(page, 'Marks')
    return task
  }

  function expectOnCapitals(found: Record<string, number>, marks: readonly string[]): void {
    expect(Object.keys(found).toSorted()).toEqual(marks)
    for (const [name, off] of Object.entries(found)) {
      expect(Math.abs(off), `the ${name} is ${off}px off`).toBeLessThan(0.75)
    }
  }

  test('a checkbox, a chevron and a grip in literata, in block mode and in page mode', async ({
    page,
  }) => {
    const task = await openTask(page, open)
    const row = page.locator(`[data-testid="sortable-block"][data-block-id="${task}"]`)
    await row.hover()
    expectOnCapitals(await fromCapitals(row), ['checkbox', 'chevron', 'grip'])

    await page
      .getByRole('radiogroup', { name: 'Editing mode' })
      .getByRole('radio', { name: 'Page' })
      .click()
    const block = page.locator(`${EDITOR} [data-page-block-id="${task}"]`)
    await block.hover()
    await expect(block).toHaveAttribute('data-page-grip-on', '')
    expectOnCapitals(await fromCapitals(block), ['checkbox', 'chevron', 'grip'])
  })

  test.describe('on a phone @mobile', () => {
    test.use({ viewport: { width: 412, height: 839 }, hasTouch: true, isMobile: true })

    test('a checkbox and a chevron in literata', async ({ page }) => {
      const task = await openTask(page, openPageMobile)
      const row = page.locator(`[data-testid="sortable-block"][data-block-id="${task}"]`)
      expectOnCapitals(await fromCapitals(row), ['checkbox', 'chevron'])
    })
  })

  test('a card’s checkbox in literata, on a canvas', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('agaric:note-font', 'literata'))
    await waitForBoot(page)
    const { pageId, ids } = await seedPage(page, 'Marks', [[0, 'Hand in the report']])
    const [task = ''] = ids
    await ipc(page, 'set_todo_state', { blockId: task, state: 'TODO' })
    await ipc(page, 'set_property', {
      blockId: pageId,
      key: 'canvas',
      value: { value_text: 'true' },
    })
    await open(page, 'Marks')
    const card = page.locator(`[data-testid="canvas-card"][data-card-id="${task}"]`)
    await expect(card.locator('.task-checkbox')).toBeVisible()
    expectOnCapitals(await fromCapitals(card), ['checkbox'])
  })
})
