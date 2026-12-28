import type { Locator, Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  activeMenu,
  centerOf,
  childIds,
  expect,
  focusBlockById,
  getInvokeCalls,
  installIpcRecorder,
  ipc,
  readClipboard,
  selectedCheckboxes,
  selectEditorRange,
  settleBackend,
  test,
  waitForBoot,
} from './helpers'
import { modeSwitch, openPageByTitle, PAGE_EDITOR, seedPage, type SeededPage } from './page-mode'

/**
 * Selecting and copying blocks, with real keys and a real mouse: the usual keys
 * with the caret in a block, Ctrl+A twice, a drag over several blocks, the two
 * forms a copy has for other apps, and the menu's and the bar's rows (#7964).
 * What a copy keeps for Agaric itself is the backend's to say
 * (`get_blocks_source`, `paste_blocks`).
 */

const TITLE = 'Copying blocks'
const ROWS = [
  [0, 'Groceries **today**'],
  [1, 'Milk'],
  [2, 'Oat'],
  [1, 'Bread'],
  [0, 'Second line'],
  [0, 'Third line'],
] as const

const EDITOR = '[data-testid="block-editor"] [contenteditable="true"]'

const row = (page: Page, id: string): Locator => page.locator(`li[data-block-id="${id}"]`)
const text = (page: Page, id: string): Locator => row(page, id).getByTestId('block-static')

/** The ids of the selected blocks, in the order shown. */
const selected = (page: Page): Promise<(string | null)[]> =>
  page
    .locator('li[data-block-id]')
    .filter({ has: selectedCheckboxes(page) })
    .evaluateAll((rows) => rows.map((el) => el.getAttribute('data-block-id')))

/** The last HTML a copy handed to the system's clipboard. */
async function copiedHtml(page: Page): Promise<string> {
  await expect
    .poll(async () => (await getInvokeCalls(page, 'plugin:clipboard-manager|write_html')).length)
    .toBeGreaterThan(0)
  return (await getInvokeCalls(page, 'plugin:clipboard-manager|write_html')).at(-1)?.[
    'html'
  ] as string
}

/** `html` as another app reads it: its markup, less the text it carries for Agaric. */
const markup = (html: string): string =>
  html.replace(/^<meta[^>]*>/, '').replace(/ data-agaric-blocks="[^"]*"/, '')

/** The Document text a copy carries for Agaric. */
function documentText(html: string): string {
  const encoded = /data-agaric-blocks="([^"]*)"/.exec(html)?.[1] ?? ''
  return Buffer.from(encoded, 'base64').toString('utf8')
}

const contentOf = async (page: Page, blockId: string): Promise<string | null> =>
  (await ipc<{ content: string | null }>(page, 'get_block', { blockId })).content

/** A point in the text of block `id`, `x` pixels into it. */
async function pointIn(page: Page, id: string, x = 20): Promise<{ x: number; y: number }> {
  const box = await text(page, id).boundingBox()
  if (box === null) throw new Error(`block ${id} is not on screen`)
  return { x: box.x + x, y: box.y + box.height / 2 }
}

/** The point before character `offset` of the text `root` shows. */
async function pointAt(root: Locator, offset: number): Promise<{ x: number; y: number }> {
  return root.first().evaluate((el, at) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    let left = at
    for (
      let node = walker.nextNode() as Text | null;
      node;
      node = walker.nextNode() as Text | null
    ) {
      if (left < node.length) {
        const range = document.createRange()
        range.setStart(node, left)
        range.setEnd(node, left + 1)
        const box = range.getBoundingClientRect()
        return { x: box.left + 1, y: box.top + box.height / 2 }
      }
      left -= node.length
    }
    throw new Error(`no character ${at}`)
  }, offset)
}

/** Press the mouse at `from`, move to `to`, and leave the button down. */
async function pressAndDrag(
  page: Page,
  from: { x: number; y: number },
  to: { x: number; y: number },
): Promise<void> {
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await dragTo(page, to)
}

/** What is highlighted, its white space made single. */
const highlighted = (page: Page): Promise<string> =>
  page.evaluate(() => (getSelection()?.toString() ?? '').replaceAll(/\s+/g, ' ').trim())

async function dragTo(page: Page, to: { x: number; y: number }): Promise<void> {
  await page.mouse.move(to.x, to.y, { steps: 6 })
}

test.describe('Selecting and copying blocks (#7964) @editor @markdown', () => {
  let seeded: SeededPage

  test.beforeEach(async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    await waitForBoot(page)
    seeded = await seedPage(page, TITLE, ROWS)
    await openPageByTitle(page, TITLE)
    await expect(text(page, seeded.ids[5] as string)).toBeVisible()
    await installIpcRecorder(page)
  })

  test('Ctrl+C with only the caret in a block copies it with everything under it', async ({
    page,
  }) => {
    await focusBlockById(page, seeded.ids[0] as string)
    await page.keyboard.press('Control+c')

    await expect
      .poll(() => readClipboard(page))
      .toBe('- Groceries today\n  - Milk\n    - Oat\n  - Bread\n')
    // The caret stays: a copy changes nothing.
    await expect(page.locator(EDITOR)).toBeFocused()
  })

  test('Ctrl+C copies what is typed but not saved yet, and what a fold hides', async ({ page }) => {
    const parent = seeded.ids[0] as string
    await row(page, parent).hover()
    await row(page, parent).getByTestId('collapse-toggle').click()
    await expect(row(page, seeded.ids[1] as string)).toHaveCount(0)
    await focusBlockById(page, parent)
    await page.keyboard.press('End')
    await page.keyboard.type(' again')
    await page.keyboard.press('Control+c')

    await expect
      .poll(() => readClipboard(page))
      .toBe('- Groceries today again\n  - Milk\n    - Oat\n  - Bread\n')
  })

  test('Ctrl+X with only the caret in a block cuts it, and the caret goes to the block before', async ({
    page,
  }) => {
    const [, , , , second, third] = seeded.ids as [string, string, string, string, string, string]
    await focusBlockById(page, second)
    await page.keyboard.press('Control+x')

    await expect.poll(() => childIds(page, seeded.pageId)).toEqual([seeded.ids[0], third])
    expect(await readClipboard(page)).toBe('Second line\n')
    await expect(page.locator(EDITOR)).toHaveText('Bread')
    await expect(page.locator(EDITOR)).toBeFocused()
    await page.keyboard.type('!')
    await expect(page.locator(EDITOR)).toHaveText('Bread!')
  })

  test('with text selected the keys act on the text, and an empty block leaves the clipboard', async ({
    page,
  }) => {
    const [first, , , , second] = seeded.ids as [string, string, string, string, string]
    const editor = await focusBlockById(page, second)
    await selectEditorRange(page, 0, 6)
    await page.keyboard.press('Control+x')
    await expect(editor).toHaveText(' line')
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('Second')
    expect(await getInvokeCalls(page, 'plugin:clipboard-manager|write_html')).toEqual([])

    await ipc(page, 'plugin:clipboard-manager|write_text', { text: 'kept' })
    await page.keyboard.press('Control+a')
    await page.keyboard.press('Delete')
    await expect(editor).toHaveText('')
    await page.keyboard.press('Control+c')
    await page.keyboard.press('Control+x')
    await settleBackend(page)
    expect(await readClipboard(page)).toBe('kept')
    await expect(editor).toBeFocused()
    await expect(row(page, first)).toBeVisible()
  })

  test('text copied inside a block is clean HTML for other apps', async ({ page }) => {
    await focusBlockById(page, seeded.ids[0] as string)
    await page.keyboard.press('Control+a')
    await page.keyboard.press('Control+c')

    const html = await page.evaluate(async () => {
      const [item] = await navigator.clipboard.read()
      return (await item?.getType('text/html'))?.text() ?? ''
    })
    expect(markup(html)).toContain('Groceries <strong>today</strong>')
    expect(html).not.toMatch(/ (class|style|id)=/)
    expect(documentText(html)).toBe('Groceries **today**')
  })

  test('page mode: the keys copy and cut the block the caret is in, with what is under it', async ({
    page,
  }) => {
    await modeSwitch(page, 'Page').click()
    const block = (id: string) => page.locator(`${PAGE_EDITOR} [data-page-block-id="${id}"]`)
    const [, milk, , bread] = seeded.ids as [string, string, string, string]
    await block(milk).click()
    await page.keyboard.press('Control+c')
    await expect.poll(() => readClipboard(page)).toBe('- Milk\n  - Oat\n')

    await page.keyboard.press('Control+x')
    await expect(block(milk)).toHaveCount(0)
    await expect.poll(() => childIds(page, seeded.ids[0] as string)).toEqual([bread])
    await page.keyboard.type('!')
    await expect(block(seeded.ids[0] as string)).toHaveText(/!/)
  })

  test('page mode: a selection over blocks copies as a clean list', async ({ page }) => {
    await modeSwitch(page, 'Page').click()
    await page.locator(`${PAGE_EDITOR} [data-page-block-id="${seeded.ids[0]}"]`).click()
    await page.keyboard.press('Control+a')
    await page.keyboard.press('Control+c')
    const html = await copiedHtml(page)
    expect(markup(html)).toContain('<li>Milk<ul><li>Oat</li></ul></li><li>Bread</li>')
    expect(html).not.toMatch(/ (class|style|id)=/)
  })

  test('page mode: a drag from mid-line to mid-line copies just its words, both ways', async ({
    page,
  }) => {
    await modeSwitch(page, 'Page').click()
    const line = (id: string) =>
      page.locator(`${PAGE_EDITOR} [data-page-block-id="${id}"]`).locator('p')
    const from = await pointAt(line(seeded.ids[0] as string), 4)
    const to = await pointAt(line(seeded.ids[3] as string), 2)
    for (const [start, end] of [
      [from, to],
      [to, from],
    ] as const) {
      await page.evaluate(() => navigator.clipboard.writeText(''))
      await pressAndDrag(page, start, end)
      await page.mouse.up()
      await expect.poll(() => highlighted(page)).toContain('eries today')
      await page.keyboard.press('Control+c')
      await expect
        .poll(() => page.evaluate(() => navigator.clipboard.readText()))
        .toBe('- eries today\n  - Milk\n    - Oat\n  - Br\n')
    }
  })

  test('Ctrl+A takes the text of the block, then every block', async ({ page }) => {
    await focusBlockById(page, seeded.ids[4] as string)
    await page.keyboard.press('Control+a')
    await expect(page.locator(EDITOR)).toBeFocused()
    await expect.poll(() => page.evaluate(() => getSelection()?.toString())).toBe('Second line')
    await expect(selectedCheckboxes(page)).toHaveCount(0)

    await page.keyboard.press('Control+a')
    await expect(page.locator(EDITOR)).toHaveCount(0)
    await expect(selectedCheckboxes(page)).toHaveCount(ROWS.length)
  })

  test('Ctrl+A in an empty block takes every block at once', async ({ page }) => {
    const editor = await focusBlockById(page, seeded.ids[5] as string)
    await page.keyboard.press('End')
    await page.keyboard.press('Enter')
    await expect(editor.locator('p.is-editor-empty')).toBeVisible()
    await page.keyboard.press('Control+a')
    await expect(page.locator(EDITOR)).toHaveCount(0)
    await expect.poll(async () => (await selected(page)).length).toBeGreaterThanOrEqual(ROWS.length)
  })

  test('a drag over the text of several blocks highlights its words, both ways, and copies just them', async ({
    page,
  }) => {
    const [first, milk, , bread] = seeded.ids as [string, string, string, string]
    const from = await pointAt(text(page, first), 4)
    const to = await pointAt(text(page, bread), 2)
    for (const [start, end] of [
      [from, to],
      [to, from],
    ] as const) {
      await ipc(page, 'plugin:clipboard-manager|write_text', { text: '' })
      await pressAndDrag(page, start, end)
      await expect.poll(() => highlighted(page)).toBe('eries today Milk Oat Br')
      // Live: it follows the pointer back, and on again.
      await dragTo(page, await pointAt(text(page, milk), 2))
      await expect
        .poll(() => highlighted(page))
        .toBe(start === from ? 'eries today Mi' : 'lk Oat Br')
      await dragTo(page, end)
      await page.mouse.up()

      await expect.poll(() => highlighted(page)).toBe('eries today Milk Oat Br')
      await expect(selectedCheckboxes(page)).toHaveCount(0)
      await expect(page.locator(EDITOR)).toHaveCount(0)
      await page.keyboard.press('Control+c')
      await expect
        .poll(() => readClipboard(page))
        .toBe('- eries today\n  - Milk\n    - Oat\n  - Br\n')
      const html = await copiedHtml(page)
      expect(markup(html)).toBe(
        '<div><ul><li>eries <strong>today</strong><ul><li>Milk<ul><li>Oat</li></ul></li>' +
          '<li>Br</li></ul></li></ul></div>',
      )
      expect(documentText(html)).toContain('eries **today**')
    }
  })

  test('a highlight over blocks: no key deletes under it, and Escape or a click drops it', async ({
    page,
  }) => {
    const [first, , , , second, third] = seeded.ids as [
      string,
      string,
      string,
      string,
      string,
      string,
    ]
    const drag = async () => {
      await pressAndDrag(
        page,
        await pointAt(text(page, second), 7),
        await pointAt(text(page, third), 5),
      )
      await page.mouse.up()
      await expect.poll(() => highlighted(page)).toBe('line Third')
    }
    await drag()
    for (const key of ['Delete', 'Backspace', 'Control+x']) await page.keyboard.press(key)
    await settleBackend(page)
    expect(await childIds(page, seeded.pageId)).toEqual([first, second, third])
    expect(await contentOf(page, second)).toBe('Second line')
    await expect.poll(() => highlighted(page)).toBe('line Third')

    // The web view's own menu, which has a Copy; ours would act on whole blocks.
    const on = await pointAt(text(page, second), 9)
    await page.mouse.click(on.x, on.y, { button: 'right' })
    await expect(page.getByRole('menuitem')).toHaveCount(0)
    await expect.poll(() => highlighted(page)).toBe('line Third')

    await page.keyboard.press('Escape')
    await expect.poll(() => highlighted(page)).toBe('')
    await expect(page.locator(EDITOR)).toHaveCount(0)

    // A click on the highlight itself or beside it: only a caret.
    for (const id of [second, first]) {
      await drag()
      const at = await pointAt(text(page, id), 8)
      await page.mouse.click(at.x, at.y)
      await expect(row(page, id).locator(EDITOR)).toBeFocused()
      expect(await highlighted(page)).toBe('')
      await page.keyboard.press('Escape')
      await page.keyboard.press('Escape')
      await expect(page.locator(EDITOR)).toHaveCount(0)
    }
  })

  test('words highlighted in a block that is not edited stay highlighted, and the keys act on them', async ({
    page,
  }) => {
    const second = seeded.ids[4] as string
    const middle = await pointAt(text(page, second), 2)
    const leave = async () => {
      await page.keyboard.press('Escape')
      await expect(page.locator(EDITOR)).toHaveCount(0)
      await page.keyboard.press('Escape')
      await ipc(page, 'plugin:clipboard-manager|write_text', { text: '' })
    }
    const copies = async (words: string) => {
      await expect(page.locator(EDITOR)).toBeFocused()
      await expect.poll(() => highlighted(page)).toBe(words)
      await page.keyboard.press('Control+c')
      await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(words)
    }
    // At a hand's pace: the first click opens the editor, and the next press lands in it.
    await page.mouse.dblclick(middle.x, middle.y, { delay: 60 })
    await copies('Second')
    await leave()

    await page.mouse.click(middle.x, middle.y, { clickCount: 3, delay: 60 })
    await copies('Second line')
    await leave()

    // Let go in the margin, on either side, as a quick drag to the line's end is.
    const list = await page.getByTestId('block-tree').first().boundingBox()
    if (list === null) throw new Error('the tree is not on screen')
    const end = await pointAt(text(page, second), 9)
    for (const [x, words] of [
      [list.x - 6, 'Second li'],
      [list.x + list.width - 10, 'ne'],
    ] as const) {
      await pressAndDrag(page, end, { x, y: end.y })
      await page.mouse.up()
      await copies(words)
      await leave()
    }

    await pressAndDrag(page, end, middle)
    await page.mouse.up()
    await copies('cond li')
    await page.keyboard.press('Control+b')
    await page.keyboard.press('Escape')
    await expect.poll(() => contentOf(page, second)).toBe('Se**cond li**ne')
  })

  test('Ctrl+X and the menu take the highlighted words, never their block', async ({ page }) => {
    const [first, , , , second, third] = seeded.ids as [
      string,
      string,
      string,
      string,
      string,
      string,
    ]
    const cuts = async (left: string) => {
      await page.keyboard.press('Escape')
      await expect.poll(() => contentOf(page, second)).toBe(left)
      expect(await childIds(page, seeded.pageId)).toEqual([first, second, third])
    }
    await pressAndDrag(
      page,
      await pointAt(text(page, second), 6),
      await pointAt(text(page, second), 9),
    )
    await page.mouse.up()
    await expect(page.locator(EDITOR)).toBeFocused()
    await page.keyboard.press('Control+x')
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(' li')
    await cuts('Secondne')

    const word = await pointAt(text(page, second), 2)
    await page.mouse.dblclick(word.x, word.y, { delay: 60 })
    await expect.poll(() => highlighted(page)).toBe('Secondne')
    await page.mouse.click(word.x, word.y, { button: 'right' })
    await activeMenu(page)
      .getByRole('menuitem', { name: /^Copy(?! (as|link))/ })
      .click()
    await expect.poll(() => readClipboard(page)).toBe('Secondne')

    await ipc(page, 'plugin:clipboard-manager|write_text', { text: '' })
    await page.mouse.click(word.x, word.y, { button: 'right' })
    await activeMenu(page).getByRole('menuitem', { name: /^Cut/ }).click()
    await expect.poll(() => readClipboard(page)).toBe('Secondne')
    await expect(page.locator(EDITOR)).toBeFocused()
    await page.keyboard.type('new')
    await cuts('new')
  })

  test('a drag out of the block being edited goes on over the next blocks', async ({ page }) => {
    const [, , , , second, third] = seeded.ids as [string, string, string, string, string, string]
    const editor = await focusBlockById(page, second)
    await page.keyboard.press('End')
    await page.keyboard.type(' typed')
    await pressAndDrag(page, await pointAt(editor, 7), await pointAt(editor, 9))
    await expect.poll(() => highlighted(page)).toBe('li')
    await dragTo(page, await pointAt(text(page, third), 5))
    await expect.poll(() => highlighted(page)).toBe('line typed Third')
    await page.mouse.up()
    await expect(page.locator(EDITOR)).toHaveCount(0)
    await expect.poll(() => highlighted(page)).toBe('line typed Third')
    await page.keyboard.press('Control+c')
    await expect.poll(() => readClipboard(page)).toBe('line typed\n\nThird\n')
    await expect.poll(() => contentOf(page, second)).toBe('Second line typed')
  })

  test('a drag over blocks works while another block is edited', async ({ page }) => {
    const [first, , , bread, second, third] = seeded.ids as [
      string,
      string,
      string,
      string,
      string,
      string,
    ]
    await focusBlockById(page, third)
    await pressAndDrag(
      page,
      await pointAt(text(page, bread), 2),
      await pointAt(text(page, second), 6),
    )
    await page.mouse.up()
    await expect.poll(() => highlighted(page)).toBe('ead Second')
    await expect(page.locator(EDITOR)).toHaveCount(0)

    await focusBlockById(page, third)
    await pressAndDrag(
      page,
      await pointAt(text(page, first), 0),
      await pointAt(text(page, first), 9),
    )
    await page.mouse.up()
    await expect(row(page, first).locator(EDITOR)).toBeFocused()
    await expect.poll(() => highlighted(page)).toBe('Groceries')
  })

  test('a drag over words in an embed highlights them, and copies them as they read', async ({
    page,
  }) => {
    const [, milk, , , second] = seeded.ids as [string, string, string, string, string]
    await ipc(page, 'edit_block', { blockId: second, toText: `{{embed ((${milk}))}}` })
    await openPageByTitle(page, 'Quick Notes')
    await openPageByTitle(page, TITLE)
    const words = row(page, second).locator('.embed-row-text').first()
    await expect(words).toContainText('Milk')
    await pressAndDrag(page, await pointAt(words, 0), await pointAt(words, 3))
    await page.mouse.up()
    await expect.poll(() => highlighted(page)).toBe('Mil')
    await expect(selectedCheckboxes(page)).toHaveCount(0)
    await page.keyboard.press('Control+c')
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('Mil')
    expect(
      await page.evaluate(async () => (await navigator.clipboard.read()).flatMap((i) => i.types)),
    ).toEqual(['text/plain'])
  })

  test('a drag from beside the text selects blocks from the start, live, and copies them nested', async ({
    page,
  }) => {
    const [first, milk, oat, bread, second] = seeded.ids as [string, string, string, string, string]
    const list = await page.getByTestId('block-tree').first().boundingBox()
    if (list === null) throw new Error('the tree is not on screen')
    const at = await pointIn(page, first)
    await page.mouse.move(list.x - 6, at.y)
    await page.mouse.down()
    await page.mouse.move(list.x - 6, at.y + 6, { steps: 3 })
    await expect.poll(() => selected(page)).toEqual([first])
    await dragTo(page, await pointIn(page, second))
    await expect.poll(() => selected(page)).toEqual([first, milk, oat, bread, second])
    await dragTo(page, await pointIn(page, bread))
    await expect.poll(() => selected(page)).toEqual([first, milk, oat, bread])
    await page.mouse.up()

    await expect.poll(() => selected(page)).toEqual([first, milk, oat, bread])
    expect(await highlighted(page)).toBe('')
    await page.keyboard.press('Control+c')
    expect(markup(await copiedHtml(page))).toBe(
      '<div><ul><li>Groceries <strong>today</strong><ul><li>Milk<ul><li>Oat</li></ul></li>' +
        '<li>Bread</li></ul></li></ul></div>',
    )

    // The next click is the user's, however short.
    const next = await pointIn(page, first)
    await page.mouse.click(next.x, next.y)
    await expect(row(page, first).locator(EDITOR)).toBeFocused()
    await expect(selectedCheckboxes(page)).toHaveCount(0)
  })

  test('a drag to the edge scrolls on and takes the words it reaches', async ({ page }) => {
    const long = await seedPage(
      page,
      'A long page',
      Array.from({ length: 60 }, (_, i) => [0, `Line ${i}`] as const),
    )
    await openPageByTitle(page, 'A long page')
    const from = await pointAt(text(page, long.ids[1] as string), 2)
    const pane = await page.locator('#main-content').boundingBox()
    if (pane === null) throw new Error('no pane')
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    await dragTo(page, { x: from.x, y: pane.y + pane.height - 8 })
    await expect(row(page, long.ids[45] as string).getByTestId('block-static')).toBeInViewport({
      timeout: 15_000,
    })
    await page.mouse.up()
    await expect(selectedCheckboxes(page)).toHaveCount(0)
    await page.keyboard.press('Control+c')
    await expect.poll(() => readClipboard(page)).toMatch(/^ne 1\n\nLine 2\n[\s\S]*Line 40\n/)
  })

  test('a copy has a formatted form and a plain one, and pastes back with all it had', async ({
    page,
  }) => {
    const [first, milk, , bread, second, third] = seeded.ids as [
      string,
      string,
      string,
      string,
      string,
      string,
    ]
    await ipc(page, 'set_todo_state', { blockId: milk, state: 'TODO' })
    await ipc(page, 'set_priority', { blockId: milk, level: '1' })
    await ipc(page, 'set_due_date', { blockId: milk, date: '2027-01-15' })
    await ipc(page, 'edit_block', { blockId: second, toText: '1 < 2 & `code`' })
    await ipc(page, 'edit_block', {
      blockId: third,
      toText: `[site](https://example.com) and [[${SEED_IDS.PAGE_QUICK_NOTES}]]`,
    })
    await openPageByTitle(page, 'Quick Notes')
    await openPageByTitle(page, TITLE)
    for (const id of [first, second, third])
      await text(page, id).click({ modifiers: ['Control'], position: { x: 3, y: 6 } })
    await page.keyboard.press('Control+c')

    const html = await copiedHtml(page)
    expect(markup(html)).toBe(
      '<div><ul><li>Groceries <strong>today</strong><ul>' +
        '<li><input type="checkbox" disabled> Milk ⏫ 📅 2027-01-15<ul><li>Oat</li></ul></li>' +
        '<li>Bread</li></ul></li></ul>' +
        '<p>1 &lt; 2 &amp; <code>code</code></p>' +
        '<p><a href="https://example.com">site</a> and Quick Notes</p></div>',
    )
    expect(await readClipboard(page)).toBe(
      '- Groceries today\n  - [ ] Milk ⏫ 📅 2027-01-15\n    - Oat\n  - Bread\n\n' +
        '1 < 2 & code\n\nsite and Quick Notes\n',
    )

    await page.keyboard.press('Control+v')
    await expect.poll(async () => (await childIds(page, seeded.pageId)).length).toBe(6)
    const pasted = (await childIds(page, seeded.pageId)).slice(3)
    expect(await contentOf(page, pasted[0] as string)).toBe('Groceries **today**')
    expect(await contentOf(page, pasted[2] as string)).toBe(await contentOf(page, third))
    const [milkCopy, breadCopy] = await childIds(page, pasted[0] as string)
    expect(breadCopy).not.toBe(bread)
    expect(await ipc(page, 'get_block', { blockId: milkCopy })).toMatchObject({
      content: 'Milk',
      todo_state: 'TODO',
      priority: '1',
      due_date: '2027-01-15',
    })
  })

  test('the block menu starts with Cut, Copy, Paste and Copy link', async ({ page }) => {
    const [first, , , , second, third] = seeded.ids as [
      string,
      string,
      string,
      string,
      string,
      string,
    ]
    await text(page, first).click({ button: 'right' })
    const menu = activeMenu(page)
    await expect(menu.getByRole('menuitem')).not.toHaveCount(0)
    const names = await menu
      .getByRole('menuitem')
      .evaluateAll((items) => items.slice(0, 4).map((el) => el.textContent))
    expect(names.map((name) => name?.replace(/Ctrl.*/, ''))).toEqual([
      'Cut',
      'Copy',
      'Paste',
      'Copy link',
    ])
    await menu.getByRole('menuitem', { name: /^Copy as/ }).click()
    for (const name of ['Block reference', 'Plain text', 'Markdown'])
      await expect(menu.getByRole('menuitem', { name, exact: true })).toBeVisible()
    await menu.getByRole('menuitem', { name: 'Markdown', exact: true }).click()
    await expect
      .poll(() => readClipboard(page))
      .toBe('- Groceries **today**\n  - Milk\n    - Oat\n  - Bread\n')

    // Plain text is what a paste of it brings, though the same words were just copied with formatting.
    await text(page, first).click({ button: 'right' })
    await activeMenu(page)
      .getByRole('menuitem', { name: /^Copy(?! (as|link))/ })
      .click()
    await text(page, first).click({ button: 'right' })
    await activeMenu(page)
      .getByRole('menuitem', { name: /^Copy as/ })
      .click()
    await activeMenu(page).getByRole('menuitem', { name: 'Plain text', exact: true }).click()
    await text(page, third).click({ button: 'right' })
    await activeMenu(page)
      .getByRole('menuitem', { name: /^Paste/ })
      .click()
    await expect.poll(async () => (await childIds(page, seeded.pageId)).length).toBe(4)
    const plain = (await childIds(page, seeded.pageId)).at(-1) as string
    expect(await contentOf(page, plain)).toBe('Groceries today')
    await ipc(page, 'delete_block', { blockId: plain })

    await text(page, second).click({ button: 'right' })
    await activeMenu(page).getByRole('menuitem', { name: /^Cut/ }).click()
    await expect.poll(() => childIds(page, seeded.pageId)).toEqual([first, third])
    await text(page, third).click({ button: 'right' })
    await activeMenu(page)
      .getByRole('menuitem', { name: /^Paste/ })
      .click()
    await expect.poll(async () => (await childIds(page, seeded.pageId)).length).toBe(3)
    const last = (await childIds(page, seeded.pageId)).at(-1) as string
    expect(await contentOf(page, last)).toBe('Second line')
  })

  test('page mode: the menu cuts a block with what is under it, and pastes it after another', async ({
    page,
  }) => {
    await modeSwitch(page, 'Page').click()
    const block = (id: string) => page.locator(`${PAGE_EDITOR} [data-page-block-id="${id}"]`)
    const [first, milk, , bread, second] = seeded.ids as [string, string, string, string, string]
    await block(milk).click({ button: 'right' })
    await activeMenu(page).getByRole('menuitem', { name: /^Cut/ }).click()
    await expect.poll(() => childIds(page, first)).toEqual([bread])

    await block(second).click({ button: 'right' })
    await activeMenu(page)
      .getByRole('menuitem', { name: /^Paste/ })
      .click()
    await expect.poll(async () => (await childIds(page, seeded.pageId)).length).toBe(4)
    const pasted = (await childIds(page, seeded.pageId))[2] as string
    expect(await contentOf(page, pasted)).toBe('Milk')
    const [under] = await childIds(page, pasted)
    expect(await contentOf(page, under as string)).toBe('Oat')
  })

  test('the bar of a selection copies and cuts it', async ({ page }) => {
    const [first, , , , second, third] = seeded.ids as [
      string,
      string,
      string,
      string,
      string,
      string,
    ]
    for (const id of [second, third])
      await text(page, id).click({ modifiers: ['Control'], position: { x: 3, y: 6 } })
    const bar = page.getByTestId('batch-toolbar')
    await bar.getByRole('button', { name: 'Copy', exact: true }).click()
    await expect.poll(() => readClipboard(page)).toBe('Second line\n\nThird line\n')
    await expect.poll(() => selected(page)).toEqual([second, third])
    await bar.getByRole('button', { name: 'Cut', exact: true }).click()
    await expect.poll(() => childIds(page, seeded.pageId)).toEqual([first])
  })

  test('the handle, a link and a checkbox keep their own press', async ({ page }) => {
    const [, milk, , , second, third] = seeded.ids as [
      string,
      string,
      string,
      string,
      string,
      string,
    ]
    await ipc(page, 'set_todo_state', { blockId: milk, state: 'TODO' })
    await openPageByTitle(page, 'Quick Notes')
    await openPageByTitle(page, TITLE)
    await row(page, milk).getByTestId('task-marker').click()
    await expect
      .poll(
        async () =>
          (await ipc<{ todo_state: string }>(page, 'get_block', { blockId: milk })).todo_state,
      )
      .toBe('DONE')

    // A link's own drag takes the press over, and a click on a page link opens the page.
    await ipc(page, 'edit_block', {
      blockId: second,
      toText: `[[${SEED_IDS.PAGE_QUICK_NOTES}]] and more`,
    })
    await openPageByTitle(page, 'Quick Notes')
    await openPageByTitle(page, TITLE)
    const link = text(page, second).getByTestId('block-link-chip')
    await link.click()
    await expect(page.getByTestId('block-tree').first()).not.toContainText('and more')
    await openPageByTitle(page, TITLE)

    await row(page, third).hover()
    const handle = await centerOf(row(page, third).getByTestId('drag-handle'), 'the handle')
    const over = await pointIn(page, second)
    await page.mouse.move(handle.x, handle.y)
    await page.mouse.down()
    await dragTo(page, { x: handle.x, y: over.y - 4 })
    expect(await selected(page)).toEqual([])
    await page.keyboard.press('Escape')
    await page.mouse.up()
  })
})
