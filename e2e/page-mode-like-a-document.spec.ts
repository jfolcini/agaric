// @real-backend
/**
 * Page mode writes and selects like a document (#8031): the keys around a divider, a table, an
 * equation, a quote and a line with sub-lines, a selection of several lines taken as a whole by
 * the task, priority and duplicate keys and by the grip, and where a press left of a line,
 * between two lines, or three presses on one put the caret and the selection. What a key or a
 * drop leaves is read back from the backend.
 */

import type { Page } from '@playwright/test'
import { devices } from '@playwright/test'

import { activeSheet, blurEditors, expect, ipc, openPageMobile, test, waitForBoot } from './helpers'
import {
  backendBlocks,
  backendTexts,
  caret,
  cursor,
  openInPageMode,
  openPageByTitle,
  PAGE_EDITOR,
  SCOPE,
  seedPage,
} from './page-mode'

const TABLE = '| A | B |\n| --- | --- |\n| 1 | 2 |'
const EQUATION = '$$\nx^2\n$$'

/** Where `text` is drawn in the editor. */
async function spot(page: Page, text: string, within = PAGE_EDITOR) {
  const box = await page.locator(within).evaluate((root, needle) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    while (walker.nextNode()) {
      const from = walker.currentNode.textContent?.indexOf(needle) ?? -1
      if (from < 0) continue
      const range = document.createRange()
      range.setStart(walker.currentNode, from)
      range.setEnd(walker.currentNode, from + needle.length)
      const { left, right, top, bottom } = range.getBoundingClientRect()
      return { left, right, top, bottom, x: (left + right) / 2, y: (top + bottom) / 2 }
    }
    return null
  }, text)
  if (box === null) throw new Error(`no text ${text}`)
  return box
}

async function press(page: Page, at: { x: number; y: number }, clickCount: number) {
  await page.mouse.move(at.x, at.y)
  await page.mouse.down({ clickCount })
  await page.mouse.up({ clickCount })
}

/** A page of `rows` in page mode, its blocks' ids in order. */
async function open(page: Page, title: string, rows: ReadonlyArray<readonly [number, string]>) {
  const seeded = await seedPage(page, title, rows)
  await openInPageMode(page, title, rows.length)
  return seeded
}

/** The todo state and priority of each of the page's blocks, in no order but by text. */
async function facts(page: Page, pageId: string) {
  const { blocks } = await ipc<{
    blocks: Array<{ content: string; todo_state: string | null; priority: string | null }>
  }>(page, 'load_page_subtree', { rootBlockId: pageId, scope: SCOPE })
  return Object.fromEntries(blocks.map((b) => [b.content, b.todo_state ?? b.priority]))
}

/** Set block `blockId`'s property `key` to the text `value`. */
const setText = (page: Page, blockId: string | undefined, key: string, value: string) =>
  ipc(page, 'set_property', {
    blockId,
    key,
    value: {
      value_text: value,
      value_num: null,
      value_date: null,
      value_ref: null,
      value_bool: null,
    },
  })

/** All that each of the page's blocks holds besides its id, in document order. */
async function held(page: Page, pageId: string) {
  const rows = await backendBlocks(page, pageId)
  return Promise.all(
    rows.map(async ({ id, depth }) => {
      const block = await ipc<Record<string, unknown>>(page, 'get_block', { blockId: id })
      const properties = await ipc<Array<{ key: string; value_text: string | null }>>(
        page,
        'get_properties',
        { blockId: id },
      )
      return [
        depth,
        block['content'],
        block['todo_state'],
        block['priority'],
        block['due_date'],
        properties
          .filter(({ key }) => ['shop', 'listStyle', 'phone'].includes(key))
          .map(({ key, value_text }) => `${key}: ${value_text}`),
      ]
    }),
  )
}

test.describe('page mode’s keys around a divider, a table and an equation @editor @pages', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('Backspace under a divider selects it, and again deletes it; the task below stays a task', async ({
    page,
  }) => {
    const { pageId, ids } = await seedPage(page, 'Under a divider', [
      [0, 'top'],
      [0, '---'],
      [0, 'buy milk'],
    ])
    await ipc(page, 'set_todo_state', { blockId: ids[2], state: 'TODO' })
    await openInPageMode(page, 'Under a divider', 3)

    await caret(page, 2, 0)
    await page.keyboard.press('Backspace')
    await expect(page.locator(`${PAGE_EDITOR} hr.ProseMirror-selectednode`)).toHaveCount(1)
    await page.keyboard.press('Backspace')
    await expect(page.locator(`${PAGE_EDITOR} hr`)).toHaveCount(0)

    await expect.poll(() => backendTexts(page, pageId)).toEqual(['top', 'buy milk'])
    expect(await facts(page, pageId)).toEqual({ top: null, 'buy milk': 'TODO' })
  })

  test('Backspace under a table goes to the end of its last cell', async ({ page }) => {
    const { pageId } = await open(page, 'Under a table', [
      [0, TABLE],
      [0, 'below'],
    ])
    await caret(page, 1, 0)
    await page.keyboard.press('Backspace')
    await page.keyboard.type('!')
    await expect
      .poll(() => backendTexts(page, pageId))
      .toEqual(['| A | B |\n| --- | --- |\n| 1 | 2! |', 'below'])
  })

  test('Shift+Down and Shift+Up select a table on the way whole; /footnote writes its note under it', async ({
    page,
  }) => {
    const { pageId } = await open(page, 'Over a table', [
      [0, 'above'],
      [0, TABLE],
      [0, 'below'],
    ])
    const selected = () =>
      page.evaluate(() => getSelection()?.toString().replace(/\s+/g, ' ').trim())
    await caret(page, 0, 0)
    await page.keyboard.press('Shift+ArrowDown')
    await expect.poll(selected).toBe('above A B 1 2')
    await page.keyboard.press('Shift+ArrowUp')
    await expect.poll(selected).toBe('above')

    await caret(page, 0, 'end')
    await page.keyboard.type(' /footnote')
    await expect(page.getByRole('option', { name: /FOOTNOTE/ })).toBeVisible()
    await page.keyboard.press('Enter')
    await page.keyboard.type('source')
    await expect
      .poll(() => backendTexts(page, pageId))
      .toEqual(['above [^1]', TABLE, 'below', '[^1]: source'])
  })

  test('a divider the arrows select wears a ring; Enter opens a line under it, and a letter is written there', async ({
    page,
  }) => {
    const { pageId } = await open(page, 'Divider selected', [
      [0, 'top'],
      [0, '---'],
      [0, 'bottom'],
    ])
    const rule = page.locator(`${PAGE_EDITOR} hr`)
    await caret(page, 0, 'end')
    await page.keyboard.press('ArrowDown')
    await expect(rule).toHaveCSS('outline-style', 'solid')
    await expect(rule).toHaveCSS('outline-width', '3px')
    await page.keyboard.press('Enter')
    await page.keyboard.type('one')
    await expect.poll(() => backendTexts(page, pageId)).toEqual(['top', '---', 'one', 'bottom'])

    await caret(page, 0, 'end')
    await page.keyboard.press('ArrowDown')
    await page.keyboard.type('two')
    await expect
      .poll(() => backendTexts(page, pageId))
      .toEqual(['top', '---', 'two', 'one', 'bottom'])
  })

  test('a letter on a link chip the arrows select takes its place', async ({ page }) => {
    const { pageId: target } = await seedPage(page, 'Chip target', [[0, 'there']])
    const { pageId } = await open(page, 'Chip selected', [
      [0, `see [[${target}]] now`],
      [0, 'bottom'],
    ])
    await caret(page, 0, 4)
    await page.keyboard.press('ArrowRight')
    await page.keyboard.type('x')
    await expect.poll(() => backendTexts(page, pageId)).toEqual(['see x now', 'bottom'])
  })

  test('a selected equation wears a ring', async ({ page }) => {
    await open(page, 'Equation selected', [
      [0, 'top'],
      [0, EQUATION],
      [0, 'bottom'],
    ])
    await caret(page, 0, 'end')
    await page.keyboard.press('ArrowDown')
    await expect(page.locator(`${PAGE_EDITOR} .ProseMirror-selectednode`)).toHaveCSS(
      'outline-style',
      'solid',
    )
  })

  for (const [name, last] of [
    ['table', TABLE],
    ['divider', '---'],
    ['equation', EQUATION],
  ] as const) {
    test(`Down at a ${name} that ends the page writes on under it, and throws nothing`, async ({
      page,
    }) => {
      const errors: string[] = []
      page.on('pageerror', (error) => errors.push(error.message))
      const { pageId } = await open(page, `Last ${name}`, [
        [0, 'above'],
        [0, last],
      ])
      if (name === 'table') await press(page, await spot(page, '1'), 1)
      else {
        await caret(page, 0, 'end')
        await page.keyboard.press('ArrowDown')
      }
      await page.keyboard.press('ArrowDown')
      await page.keyboard.type('below')
      await expect.poll(() => backendTexts(page, pageId)).toEqual(['above', last, 'below'])
      expect(errors).toEqual([])
    })
  }

  test('a click between the text and the footer writes on under a table that ends the page', async ({
    page,
  }) => {
    const { pageId } = await open(page, 'Click under', [
      [0, 'above'],
      [0, TABLE],
    ])
    await caret(page, 0, 0)
    const text = await page.locator(PAGE_EDITOR).boundingBox()
    if (text === null) throw new Error('no box')
    await page.mouse.click(text.x + text.width / 2, text.y + text.height - 4)
    await page.keyboard.type('below')
    await expect.poll(() => backendTexts(page, pageId)).toEqual(['above', TABLE, 'below'])
  })
})

test.describe('page mode’s Enter, Backspace and Delete between lines @editor @pages', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('Ctrl+Backspace and Shift+Backspace at a line’s start join it to the one above, and Ctrl+Delete at its end the next', async ({
    page,
  }) => {
    const { pageId } = await open(page, 'Joins', [
      [0, 'alpha'],
      [0, 'beta'],
      [0, 'gamma'],
      [0, 'delta'],
    ])
    await caret(page, 1, 0)
    await page.keyboard.press('Control+Backspace')
    await expect.poll(() => backendTexts(page, pageId)).toEqual(['alphabeta', 'gamma', 'delta'])
    await caret(page, 1, 0)
    await page.keyboard.press('Shift+Backspace')
    await expect.poll(() => backendTexts(page, pageId)).toEqual(['alphabetagamma', 'delta'])
    await caret(page, 0, 'end')
    await page.keyboard.press('Control+Delete')
    await expect.poll(() => backendTexts(page, pageId)).toEqual(['alphabetagammadelta'])
  })

  test('Enter at the end of a line with sub-lines makes the first of them', async ({ page }) => {
    const { pageId, ids } = await open(page, 'Parent Enter', [
      [0, 'parent'],
      [1, 'child'],
      [0, 'next'],
    ])
    await caret(page, 0, 'end')
    await page.keyboard.press('Enter')
    await page.keyboard.type('new')
    await expect
      .poll(async () => (await backendBlocks(page, pageId)).map(({ text, depth }) => [text, depth]))
      .toEqual([
        ['parent', 0],
        ['new', 1],
        ['child', 1],
        ['next', 0],
      ])
    expect((await backendBlocks(page, pageId))[2]?.id).toBe(ids[1])
  })

  for (const [name, text, leave] of [
    ['quote', '> said', 2],
    ['callout', '> [!INFO] said', 2],
    ['code block', '```js\nlet a\n```', 3],
  ] as const) {
    test(`Enter that leaves a ${name} opens a block of its own`, async ({ page }) => {
      const { pageId } = await open(page, `Leave ${name}`, [
        [0, 'top'],
        [1, text],
      ])
      if (name === 'code block') await caret(page, 1, 'end')
      else {
        const said = await spot(page, 'said')
        await press(page, { x: said.right - 1, y: said.y }, 1)
        await expect.poll(() => cursor(page)).toEqual({ index: 1, offset: 4 })
      }
      for (let i = 0; i < leave; i += 1) await page.keyboard.press('Enter')
      await page.keyboard.type('after')
      await expect
        .poll(async () =>
          (await backendBlocks(page, pageId)).map(({ text: t, depth }) => [t, depth]),
        )
        .toEqual([
          ['top', 0],
          [text, 1],
          ['after', 1],
        ])
    })
  }
})

test.describe('page mode takes a selection of several lines as a whole @editor @pages', () => {
  const LINES = [
    [0, 'aaa'],
    [0, 'bbb'],
    [1, 'under'],
    [0, 'ccc'],
    [0, 'ddd'],
  ] as const

  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('Ctrl+Enter makes every selected line a task, and the priority keys set each one’s', async ({
    page,
  }) => {
    const { pageId } = await open(page, 'Keys on several', [
      [0, 'aaa'],
      [0, 'bbb'],
      [0, 'ccc'],
    ])
    await caret(page, 0, 1, { index: 1, offset: 2 })
    await page.keyboard.press('Control+Shift+1')
    await expect.poll(() => facts(page, pageId)).toEqual({ aaa: '1', bbb: '1', ccc: null })
    await page.keyboard.press('Control+Enter')
    await expect.poll(() => facts(page, pageId)).toEqual({ aaa: 'TODO', bbb: 'TODO', ccc: null })
  })

  test('the date button dates every selected line, one just typed too, and one undo takes them back', async ({
    page,
  }) => {
    const { pageId } = await open(page, 'Dates on several', [
      [0, 'aaa'],
      [0, 'ccc'],
    ])
    const dates = async () => {
      const { blocks } = await ipc<{ blocks: { content: string; due_date: string | null }[] }>(
        page,
        'load_page_subtree',
        { rootBlockId: pageId, scope: SCOPE },
      )
      return Object.fromEntries(
        blocks.filter((b) => b.content !== 'Dates on several').map((b) => [b.content, b.due_date]),
      )
    }
    await caret(page, 0, 'end')
    await page.keyboard.press('Enter')
    await page.keyboard.type('bbb')
    await page.keyboard.press('Shift+ArrowUp')
    await page.getByRole('button', { name: 'Date', exact: true }).click()
    await page
      .getByTestId('toolbar-date-menu')
      .getByRole('button', { name: 'Set due date' })
      .click()
    await page.getByRole('button', { name: 'Today', exact: true }).click()
    const today = await page.evaluate(() => new Date().toLocaleDateString('sv'))
    await expect.poll(dates).toEqual({ aaa: today, bbb: today, ccc: null })
    await blurEditors(page)
    await page.keyboard.press('Control+z')
    await expect.poll(dates).toEqual({ aaa: null, bbb: null, ccc: null })
  })

  test('the duplicate chord copies the selected lines after the last of them', async ({ page }) => {
    const { pageId } = await open(page, 'Duplicate several', LINES)
    await caret(page, 0, 1, { index: 1, offset: 2 })
    await page.keyboard.press('Control+Shift+j')
    await expect
      .poll(() => backendTexts(page, pageId))
      .toEqual(['aaa', 'bbb', 'under', 'aaa', 'bbb', 'under', 'ccc', 'ddd'])
  })

  for (const [lines, to, copies] of [
    ['one line', undefined, ['buy milk', 'whole']],
    ['several lines', { index: 2, offset: 2 }, ['buy milk', 'whole', 'call home']],
  ] as const) {
    test(`a copy of ${lines} has the task state, priority, date, list and properties, and one Ctrl+Z takes it back`, async ({
      page,
    }) => {
      const rows = [
        [0, 'buy milk'],
        [1, 'whole'],
        [0, 'call home'],
        [0, 'end'],
      ] as const
      const { pageId, ids } = await seedPage(page, 'Copy it all', rows)
      const [milk, whole, home] = ids
      await ipc(page, 'set_todo_state', { blockId: milk, state: 'DOING' })
      await ipc(page, 'set_priority', { blockId: milk, level: '2' })
      await ipc(page, 'set_due_date', { blockId: milk, date: '2026-05-04' })
      await setText(page, milk, 'shop', 'corner')
      await setText(page, whole, 'listStyle', 'bullet')
      await setText(page, home, 'phone', '555')
      const before = await held(page, pageId)
      await openInPageMode(page, 'Copy it all', 4)
      await caret(page, 0, 1, to)
      await page.keyboard.press('Control+Shift+j')

      await expect
        .poll(() => backendTexts(page, pageId))
        .toEqual([
          'buy milk',
          'whole',
          ...(to ? ['call home'] : []),
          ...copies,
          ...(to ? [] : ['call home']),
          'end',
        ])
      const after = await held(page, pageId)
      const added = after.slice(copies.length, 2 * copies.length)
      expect(added).toEqual(before.slice(0, copies.length))
      // The copy's own controls show, too.
      await expect(page.locator(`${PAGE_EDITOR} [data-testid="task-marker"]`)).toHaveCount(2)

      await page.keyboard.press('Control+z')
      // `held` asks for each line by itself, which fails for one that goes meanwhile.
      await expect.poll(() => backendTexts(page, pageId)).toEqual(rows.map(([, text]) => text))
      expect(await held(page, pageId)).toEqual(before)
    })
  }

  test('with the whole page selected, Ctrl+Enter and the duplicate chord leave the page as it is', async ({
    page,
  }) => {
    const { pageId } = await open(page, 'Keys on all', LINES)
    await caret(page, 0, 1)
    await page.keyboard.press('Control+a')
    await page.keyboard.press('Control+Enter')
    await page.keyboard.press('Control+Shift+j')
    // Saved after them, so they had their chance.
    await caret(page, 4, 3)
    await page.keyboard.type('!')
    await expect
      .poll(() => backendTexts(page, pageId))
      .toEqual(['aaa', 'bbb', 'under', 'ccc', 'ddd!'])
  })

  test('lines of two depths dragged straight down by the shallower stay at its depth', async ({
    page,
  }) => {
    const { pageId } = await open(page, 'Drag by the second', LINES)
    // `under` and `ccc`.
    await caret(page, 2, 0, { index: 3, offset: 3 })
    const over = await spot(page, 'ccc')
    await page.mouse.move(over.x, over.y, { steps: 4 })
    const grip = await page.locator('.page-grip').boundingBox()
    if (grip === null) throw new Error('no grip')
    const x = grip.x + grip.width / 2
    await page.mouse.move(x, grip.y + grip.height / 2, { steps: 4 })
    await page.mouse.down()
    await page.mouse.move(x, (await spot(page, 'ddd')).bottom + 2, { steps: 15 })
    await page.mouse.up()
    await expect
      .poll(async () => (await backendBlocks(page, pageId)).map(({ text, depth }) => [text, depth]))
      .toEqual([
        ['aaa', 0],
        ['bbb', 0],
        ['ddd', 0],
        ['under', 0],
        ['ccc', 0],
      ])
  })

  test('the grip of a selected line drags every selected line, which stay selected', async ({
    page,
  }) => {
    const { pageId } = await open(page, 'Drag several', LINES)
    await caret(page, 0, 0, { index: 1, offset: 3 })
    const over = await spot(page, 'aaa')
    await page.mouse.move(over.x, over.y, { steps: 4 })
    const grip = await page.locator('.page-grip').boundingBox()
    if (grip === null) throw new Error('no grip')
    const x = grip.x + grip.width / 2
    await page.mouse.move(x, grip.y + grip.height / 2, { steps: 4 })
    await page.mouse.down()
    await page.mouse.move(x, (await spot(page, 'ddd')).bottom + 2, { steps: 15 })
    await expect(page.locator(`${PAGE_EDITOR} .page-block-dragging`)).toHaveCount(3)
    await page.mouse.up()
    await expect
      .poll(async () => (await backendBlocks(page, pageId)).map(({ text, depth }) => [text, depth]))
      .toEqual([
        ['ccc', 0],
        ['ddd', 0],
        ['aaa', 0],
        ['bbb', 0],
        ['under', 1],
      ])
    expect(await page.evaluate(() => getSelection()?.toString().split(/\n+/))).toEqual([
      'aaa',
      'bbb',
    ])

    await openPageByTitle(page, 'Getting Started')
    await openInPageMode(page, 'Drag several', 5)
    expect(await backendTexts(page, pageId)).toEqual(['ccc', 'ddd', 'aaa', 'bbb', 'under'])
  })
})

test.describe('where a press puts page mode’s caret @editor @pages', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('a press just left of a line puts the caret at its start, and a drag from there selects', async ({
    page,
  }) => {
    await open(page, 'Margin', [
      [0, 'top line'],
      [0, 'second line'],
      [0, 'third line'],
    ])
    await caret(page, 0, 3)
    const second = await spot(page, 'second')
    await press(page, { x: second.left - 4, y: second.y }, 1)
    await expect.poll(() => cursor(page)).toEqual({ index: 1, offset: 0 })

    const third = await spot(page, 'third')
    await page.mouse.move(second.left - 4, second.y)
    await page.mouse.down()
    await page.mouse.move(third.right, third.y, { steps: 8 })
    await page.mouse.up()
    await expect
      .poll(() => page.evaluate(() => getSelection()?.toString().split(/\n+/)))
      .toEqual(['second line', 'third'])
  })

  test('a click in the gap between two lines goes to the nearer one, under the pointer', async ({
    page,
  }) => {
    await open(page, 'Gap', [
      [0, 'upper line of words'],
      [0, 'lower line of words'],
    ])
    const upper = await spot(page, 'words')
    const lower = await spot(page, 'lower line of words')
    await page.mouse.click(upper.left, upper.bottom + (lower.top - upper.bottom) / 4)
    await expect.poll(() => cursor(page)).toEqual({ index: 0, offset: 'upper line of '.length })
    await page.mouse.click(upper.left, lower.top - (lower.top - upper.bottom) / 4)
    await expect.poll(() => cursor(page)).toEqual({ index: 1, offset: 'lower line of '.length })
  })

  for (const [name, text, first, marker, left] of [
    ['heading', '## Old heading', 'Old', '##', '## New'],
    ['line with formatting', 'an **old** line', 'old', '**', 'New'],
  ] as const) {
    test(`a triple click on a ${name} takes its text alone`, async ({ page }) => {
      const { pageId } = await open(page, `Triple ${name}`, [
        [0, 'top'],
        [0, text],
        [0, 'Second paragraph'],
      ])
      await caret(page, 0, 0)
      const at = await spot(page, first)
      // At a hand's pace: the first press draws the markers, which moves the text.
      await press(page, at, 1)
      await expect(page.locator(PAGE_EDITOR)).toContainText(marker)
      for (const count of [2, 3]) await press(page, at, count)
      await page.keyboard.type('New')
      await expect.poll(() => backendTexts(page, pageId)).toEqual(['top', left, 'Second paragraph'])
    })
  }
})

test.describe('paragraphs and tasks in page mode @editor @pages', () => {
  for (const [name, content] of [
    ['a block', 'One said.\n\nTwo said.'],
    ['a quote', '> One said.\n>\n> Two said.'],
    ['a callout', '> [!NOTE] One said.\n>\n> Two said.'],
  ] as const) {
    test(`the paragraphs of ${name} stand half a line apart, and stay there as it is clicked`, async ({
      page,
    }) => {
      const { ids } = await seedPage(page, 'Doc paragraphs', [[0, content]])
      await openPageByTitle(page, 'Doc paragraphs')
      const row = `.sortable-block[data-block-id="${ids[0]}"]`
      const rest = `${row} .block-static`
      const [one, two] = [await spot(page, 'One said.', rest), await spot(page, 'Two said.', rest)]
      const size = await page
        .locator(rest)
        .evaluate((el) => Number.parseFloat(getComputedStyle(el).fontSize))
      expect(two.y - one.y).toBeCloseTo(size * 2, 0)

      await page.mouse.click(two.x, two.y)
      const editing = `${row} .ProseMirror`
      await expect(page.locator(editing)).toBeFocused()
      const oneNow = await spot(page, 'One said.', editing)
      const twoNow = await spot(page, 'Two said.', editing)
      expect(twoNow.y - oneNow.y).toBeCloseTo(two.y - one.y, 0)
      expect(oneNow.x).toBeCloseTo(one.x, 0)
    })
  }

  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('tasks stand as close as list items, but for one with a date under it', async ({ page }) => {
    const { ids } = await seedPage(page, 'Checklist', [
      [0, 'one'],
      [0, 'two'],
      [0, 'three'],
      [0, 'plain'],
      [0, 'end'],
    ])
    for (const id of ids.slice(0, 3)) {
      await ipc(page, 'set_todo_state', { blockId: id, state: 'TODO' })
    }
    await ipc(page, 'set_due_date', { blockId: ids[1], date: '2027-01-15' })
    await openInPageMode(page, 'Checklist', 5)
    await expect(page.locator(`${PAGE_EDITOR} .due-date-chip`)).toHaveCount(1)
    const gaps = await page.locator(`${PAGE_EDITOR} [data-page-block]`).evaluateAll((els) =>
      els.map((el) => {
        const { marginTop, fontSize } = getComputedStyle(el)
        return Number.parseFloat(marginTop) / Number.parseFloat(fontSize)
      }),
    )
    expect(gaps).toEqual([0, 0.25, 0.75, 0.75, 0.75])
  })
})

const pixel = devices['Pixel 7']

test.describe('page mode by touch @editor @pages @mobile', () => {
  test.use({
    viewport: pixel.viewport,
    hasTouch: true,
    isMobile: true,
    userAgent: pixel.userAgent,
  })
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  async function openAsPage(page: Page, title: string): Promise<void> {
    await openPageMobile(page, title)
    await page.getByRole('button', { name: 'Page actions', exact: true }).tap()
    await page.getByRole('menuitem', { name: 'Edit as page', exact: true }).tap()
    await expect(page.locator(`${PAGE_EDITOR} [data-page-block]`).first()).toBeVisible()
  }

  test('Block actions closed by a tap beside it leaves the page where it was', async ({ page }) => {
    await seedPage(
      page,
      'Touch place',
      Array.from({ length: 60 }, (_, i) => [0, `Line ${i} of a long note`] as const),
    )
    await openAsPage(page, 'Touch place')
    const main = page.locator('#main-content')
    await main.evaluate((el) => el.scrollTo(0, 900))
    await page.getByText('Line 25 of a long note', { exact: true }).tap()
    const toolbar = page.getByTestId('formatting-toolbar')
    const actions = toolbar.getByRole('button', { name: 'Block actions', exact: true })
    await expect(actions).toBeVisible()
    const before = await main.evaluate((el) => el.scrollTop)
    expect(before).toBeGreaterThan(0)

    await actions.tap()
    await expect(activeSheet(page)).toBeVisible()
    await page.touchscreen.tap(200, 6)
    await expect(activeSheet(page)).toHaveCount(0)
    expect(await main.evaluate((el) => el.scrollTop)).toBe(before)
  })

  test('a property shows without a pointer to bring it', async ({ page }) => {
    const { ids } = await seedPage(page, 'Touch chips', [
      [0, 'with an effort'],
      [0, 'other'],
    ])
    await ipc(page, 'set_property', { blockId: ids[0], key: 'effort', value: { value_text: '1d' } })
    await openAsPage(page, 'Touch chips')
    await expect(page.locator(`${PAGE_EDITOR} .property-chip`)).toHaveCSS('opacity', '1')
  })
})
