// @real-backend
import type { Locator, Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  activeMenu,
  answerHeld,
  attachFile,
  centerOf,
  childIds,
  expect,
  focusBlockById,
  getInvokeCalls,
  holdAnswer,
  holdEditor,
  installIpcRecorder,
  ipc,
  navigateToView,
  outlastUndoGroup,
  readClipboard,
  saveBlock,
  selectedCheckboxes,
  selectEditorRange,
  settleBackend,
  test,
  waitForBoot,
} from './helpers'
import {
  backendBlocks,
  modeSwitch,
  openPageByTitle,
  PAGE_EDITOR,
  seedPage,
  type SeededPage,
} from './page-mode'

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

/** The bytes of a 160 by 80 PNG. */
async function pngOf(page: Page): Promise<number[]> {
  const drawn = await page.evaluate(() => {
    const canvas = Object.assign(document.createElement('canvas'), { width: 160, height: 80 })
    canvas.getContext('2d')?.fillRect(0, 0, 160, 80)
    return canvas.toDataURL('image/png').split(',')[1] as string
  })
  return [...Buffer.from(drawn, 'base64')]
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

  test('a highlight dragged into the sidebar stays in the notes, at the pointer’s height', async ({
    page,
  }) => {
    const [first, milk, oat] = seeded.ids as [string, string, string]
    const beside = async (id: string) => ({ x: 60, y: (await pointIn(page, id)).y })
    // From a block being edited too, where the app draws the highlight itself.
    for (const edited of [false, true]) {
      if (edited) await focusBlockById(page, oat)
      const from = await pointAt(edited ? row(page, oat).locator(EDITOR) : text(page, oat), 2)
      await pressAndDrag(page, from, await beside(milk))
      await expect.poll(() => highlighted(page)).toBe('Milk Oa')
      await dragTo(page, { x: 60, y: 10 })
      await expect.poll(() => highlighted(page)).toBe('Groceries today Milk Oa')
      await dragTo(page, await beside(first))
      await expect.poll(() => highlighted(page)).toBe('Groceries today Milk Oa')
      await page.mouse.up()
      await expect.poll(() => highlighted(page)).toBe('Groceries today Milk Oa')

      // The drag is over: the next press does not bring its highlight back.
      await page.keyboard.press('Escape')
      await page.mouse.move(from.x, from.y)
      await page.mouse.down()
      await page.evaluate(async () => {
        for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame)
      })
      expect(await highlighted(page)).toBe('')
      await page.mouse.up()
      await expect(row(page, oat).locator(EDITOR)).toBeFocused()
      await page.keyboard.press('Escape')
    }
  })

  test('on a scrolled page that highlight stays in the notes, and follows the scroll', async ({
    page,
  }) => {
    const title = 'A page longer than the window'
    const lines = Array.from({ length: 60 }, (_, i) => [0, `Line ${i}.`] as const)
    const { ids } = await seedPage(page, title, lines)
    await openPageByTitle(page, title)
    const middle = ids[30] as string
    for (const edited of [false, true]) {
      await row(page, middle).evaluate((el) => el.scrollIntoView({ block: 'center' }))
      if (edited) await focusBlockById(page, middle)
      const from = await pointAt(edited ? row(page, middle).locator(EDITOR) : text(page, middle), 4)
      await pressAndDrag(page, from, { x: from.x - 20, y: from.y })
      await dragTo(page, { x: 60, y: 10 })
      // The rows it is in, not its words: those of the rows out of sight are left out of a selection's string.
      const ends = () =>
        page.evaluate(() => {
          const { anchorNode, focusNode } = getSelection() as Selection
          return [anchorNode, focusNode].map((node) => {
            const at = node instanceof Element ? node : node?.parentElement
            return at?.closest('li[data-block-id]')?.getAttribute('data-block-id')
          })
        })
      // The browser scrolls the page by itself from here, up to its first line.
      const seen: Awaited<ReturnType<typeof ends>>[] = []
      await expect
        .poll(async () => {
          seen.push(await ends())
          return seen.at(-1)
        })
        .toEqual([middle, ids[0]])
      for (const [, end] of seen) expect(ids).toContain(end)
      await page.mouse.up()
      await page.keyboard.press('Escape')
    }
  })

  test('a highlight over blocks: Escape or a click drops it', async ({ page }) => {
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

    // Held on the second press, a drag goes on by whole words.
    await page.mouse.click(middle.x, middle.y)
    await expect(row(page, second).locator(EDITOR)).toBeFocused()
    await page.mouse.down({ clickCount: 2 })
    await dragTo(page, await pointAt(row(page, second).locator(EDITOR), 9))
    await page.mouse.up({ clickCount: 2 })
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
    await expect(page.locator('[role="menu"]')).toHaveCount(0)

    await ipc(page, 'plugin:clipboard-manager|write_text', { text: '' })
    await page.mouse.click(word.x, word.y, { button: 'right' })
    // Once a menu is gone the app looks a task later where the focus went: late on a busy machine.
    await page.evaluate(() => {
      const later = window.setTimeout.bind(window)
      Object.assign(window, { setTimeout: (run: () => void, ms = 500) => later(run, ms) })
    })
    await activeMenu(page).getByRole('menuitem', { name: /^Cut/ }).click()
    await expect.poll(() => readClipboard(page)).toBe('Secondne')
    await expect(page.locator(EDITOR)).toBeFocused()
    await page.keyboard.type('new')
    await expect(page.locator(EDITOR)).toHaveText('new')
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

  test('that drag highlights too where its first move is already on the next block', async ({
    page,
  }) => {
    const [, , , , second, third] = seeded.ids as [string, string, string, string, string, string]
    // From the words, and from past the end of the line.
    for (const [fromTheEnd, taken] of [
      [false, 'line Third'],
      [true, 'Third'],
    ] as const) {
      const editor = await focusBlockById(page, second)
      const from = await pointAt(editor, 7)
      const line = await editor.boundingBox()
      if (line === null) throw new Error('the editor is not on screen')
      if (fromTheEnd) from.x = line.x + line.width - 10
      await page.mouse.move(from.x, from.y)
      await page.mouse.down()
      // One move, as a browser gives it after a slow moment, and then on.
      const first = await pointAt(text(page, third), 2)
      await page.mouse.move(first.x, first.y)
      await dragTo(page, await pointAt(text(page, third), 5))
      await expect.poll(() => highlighted(page)).toBe(taken)
      await page.mouse.up()
      await expect(page.locator(EDITOR)).toHaveCount(0)
      expect(await highlighted(page)).toBe(taken)
      await page.keyboard.press('Escape')
    }
  })

  test('text highlighted in the editor before the press is dragged, however far the first move goes', async ({
    page,
  }) => {
    const [, , , , second, third] = seeded.ids as [string, string, string, string, string, string]
    const editor = await focusBlockById(page, second)
    await page.keyboard.press('End')
    for (let i = 0; i < 4; i++) await page.keyboard.press('Shift+ArrowLeft')
    await expect.poll(() => highlighted(page)).toBe('line')

    // Just past the last letter, where the browser still drags the highlight.
    const last = await pointAt(editor, 10)
    const start = await pointAt(editor, 0)
    await pressAndDrag(page, { x: last.x + 12, y: last.y }, start)
    await page.mouse.up()
    await expect(editor).toHaveText('lineSecond ')
    await expect.poll(() => highlighted(page)).toBe('line')

    // Back to the end, by way of another block in one move.
    const again = await pointAt(editor, 1)
    const box = await editor.boundingBox()
    if (box === null) throw new Error('the editor is not on screen')
    await page.mouse.move(again.x, again.y)
    await page.mouse.down()
    const first = await pointAt(text(page, third), 2)
    await page.mouse.move(first.x, first.y)
    await dragTo(page, { x: box.x + box.width - 10, y: again.y })
    await page.mouse.up()
    await expect(editor).toHaveText('Second line')

    // After a second click nothing is dragged, and the drag goes on out of the block.
    const word = await pointAt(editor, 9)
    await page.mouse.dblclick(word.x, word.y, { delay: 60 })
    await expect.poll(() => highlighted(page)).toBe('line')
    await page.mouse.down({ clickCount: 3 })
    await dragTo(page, await pointAt(text(page, third), 5))
    await page.mouse.up({ clickCount: 3 })
    await expect.poll(() => highlighted(page)).toBe('ne Third')
  })

  test('a linked picture is still dragged while another block is edited', async ({ page }) => {
    const [first, , , , second, third] = seeded.ids as [
      string,
      string,
      string,
      string,
      string,
      string,
    ]
    const picture = await attachFile(page, second, 'shot.png', 'image/png', await pngOf(page))
    await ipc(page, 'edit_block', {
      blockId: second,
      toText: `[![shot](attachment:${picture.id})](https://a.example/) and more`,
    })
    await openPageByTitle(page, 'Quick Notes')
    await openPageByTitle(page, TITLE)
    const drawn = row(page, second).locator('img').first()
    await expect.poll(async () => (await drawn.boundingBox())?.height).toBe(80)
    await focusBlockById(page, third)
    await page.evaluate(() => {
      window.addEventListener('dragstart', (event) => {
        const of = (event.target as Element).nodeName
        document.body.dataset['dragged'] = event.defaultPrevented ? `not ${of}` : of
      })
    })
    const on = await centerOf(drawn, 'the picture')
    await page.mouse.move(on.x, on.y)
    await page.mouse.down()
    // One move to another block: the app has its highlight drawn when the browser asks.
    const over = await pointIn(page, first)
    await page.mouse.move(over.x, over.y)
    await page.mouse.up()
    await expect(page.locator('body')).toHaveAttribute('data-dragged', 'IMG')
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

  test('a drag from just above the first block or below the last selects, and Escape ends it', async ({
    page,
  }) => {
    const [first, last] = [seeded.ids[0] as string, seeded.ids.at(-1) as string]
    const list = await page.locator('ul.block-tree').first().boundingBox()
    if (list === null) throw new Error('the tree is not on screen')
    const x = (await pointIn(page, first)).x
    for (const [y, end] of [
      [list.y - 20, first],
      [list.y + list.height + 5, last],
    ] as const) {
      await page.mouse.move(x, y)
      await page.mouse.down()
      await dragTo(page, await pointIn(page, end))
      await expect.poll(() => selected(page)).toEqual([end])
      await page.keyboard.press('Escape')
      await expect.poll(() => selected(page)).toEqual([])
      await dragTo(page, await pointIn(page, seeded.ids[2] as string))
      await page.mouse.up()
      // Neither the moves after the key nor the release select or edit.
      expect(await selected(page)).toEqual([])
      await expect(page.locator(EDITOR)).toHaveCount(0)
    }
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
    // A menu closes once its copy is done, and would take the next one with it.
    const closed = () => expect(activeMenu(page)).toHaveCount(0)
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
    await closed()

    // Plain text is what a paste of it brings, though the same words were just copied with formatting.
    await text(page, first).click({ button: 'right' })
    await activeMenu(page)
      .getByRole('menuitem', { name: /^Copy(?! (as|link))/ })
      .click()
    await closed()
    await text(page, first).click({ button: 'right' })
    await activeMenu(page)
      .getByRole('menuitem', { name: /^Copy as/ })
      .click()
    await activeMenu(page).getByRole('menuitem', { name: 'Plain text', exact: true }).click()
    await closed()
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

test.describe('Removing a highlight over blocks (#7964) @editor @markdown', () => {
  type Line = readonly [depth: number, text: string]

  test.beforeEach(async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    await waitForBoot(page)
  })

  async function open(page: Page, lines: readonly Line[]): Promise<SeededPage> {
    const seeded = await seedPage(page, TITLE, lines)
    await openPageByTitle(page, TITLE)
    await expect(row(page, seeded.ids[0] as string)).toBeVisible()
    return seeded
  }

  /** Highlight from character `from` of one block's text to character `to` of another's. */
  async function highlight(
    page: Page,
    [first, from]: readonly [string, number],
    [last, to]: readonly [string, number],
  ): Promise<void> {
    // Rows still moving after the last change would take the drag to another line.
    await settleBackend(page)
    // A code block's text starts after its scroll area's.
    const words = (id: string) => row(page, id).locator('code').or(text(page, id)).last()
    await pressAndDrag(page, await pointAt(words(first), from), await pointAt(words(last), to))
    await page.mouse.up()
    await expect(page.locator(EDITOR)).toHaveCount(0)
    await expect.poll(() => highlighted(page)).not.toBe('')
  }

  /** Compose `word` as an input method does, letter by letter; '' gives it up. */
  async function compose(page: Page, word: string): Promise<void> {
    const cdp = await page.context().newCDPSession(page)
    const letters = word === '' ? ['n'] : Array.from(word, (_, i) => word.slice(0, i + 1))
    await cdp.send('Input.dispatchKeyEvent', {
      type: 'rawKeyDown',
      key: 'Process',
      windowsVirtualKeyCode: 229,
    })
    for (const shown of letters)
      await cdp.send('Input.imeSetComposition', {
        text: shown,
        selectionStart: shown.length,
        selectionEnd: shown.length,
      })
    await cdp.send('Input.insertText', { text: word })
    await cdp.detach()
  }

  /**
   * Put `word` in as WebKitGTK does, which shows nothing of it until it is whole: with no
   * `compositionstart`, and after a delete no handler can cancel. It sends nothing for a word given
   * up; '' is here because an empty word must not remove the highlight.
   */
  async function composeUnseen(page: Page, word: string): Promise<void> {
    await page.evaluate((data) => {
      const host = document.activeElement as HTMLElement
      const input = (inputType: string, init: InputEventInit) =>
        host.dispatchEvent(
          new InputEvent('beforeinput', { inputType, bubbles: true, isComposing: true, ...init }),
        )
      input('deleteCompositionText', { cancelable: false })
      // It deletes, and then asks for the word, only where the text may be edited.
      if (host.isContentEditable) {
        getSelection()?.deleteFromDocument()
        input('insertFromComposition', { cancelable: true, data })
      }
      host.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data }))
    }, word)
  }

  async function paste(page: Page, words: string): Promise<void> {
    await page.evaluate((plain) => navigator.clipboard.writeText(plain), words)
    await page.keyboard.press('Control+v')
  }

  const stored = async (page: Page, pageId: string) =>
    (await backendBlocks(page, pageId)).map((b) => [b.id, b.depth, b.text])

  /** The page holds `lines`, now and once it was left and opened again. */
  async function expectPage(
    page: Page,
    pageId: string,
    lines: readonly (readonly [string | undefined, number, string])[],
  ): Promise<void> {
    await expect.poll(() => stored(page, pageId)).toEqual(lines)
    await settleBackend(page)
    await openPageByTitle(page, 'Quick Notes')
    await openPageByTitle(page, TITLE)
    await expect(page.locator('li[data-block-id]')).toHaveCount(lines.length)
    expect(await stored(page, pageId)).toEqual(lines)
  }

  /** Press `key`, an undo or a redo; once it is done the caret is back, and only then the next is taken. */
  async function step(page: Page, key: string, landed: () => Promise<void>): Promise<void> {
    await page.keyboard.press(key)
    await landed()
    await expect(page.locator(EDITOR)).toBeFocused()
  }

  for (const key of ['Delete', 'Backspace', 'Control+x']) {
    test(`${key} joins two blocks with their formatting, link and tag, and the caret is at the join`, async ({
      page,
    }) => {
      const seeded = await open(page, [
        [0, 'Buy **fresh milk** today'],
        [0, `Then ask [[${SEED_IDS.PAGE_QUICK_NOTES}]] on #[${SEED_IDS.TAG_WORK}] soon`],
      ])
      const [first, last] = seeded.ids as [string, string]
      await installIpcRecorder(page)
      await highlight(page, [first, 6], [last, 5])
      await page.keyboard.press(key)
      await expect(row(page, first).locator(EDITOR)).toBeFocused()
      await page.keyboard.type('-')

      if (key === 'Control+x') expect(await readClipboard(page)).toBe('esh milk today\n\nThen\n')
      await expectPage(page, seeded.pageId, [
        [
          first,
          0,
          `Buy **fr**-ask [[${SEED_IDS.PAGE_QUICK_NOTES}]] on #[${SEED_IDS.TAG_WORK}] soon`,
        ],
      ])
    })
  }

  for (const [key, line] of [
    ['Delete', 'Buy **fr**-ask'],
    ['X', 'Buy **frX**-ask'],
    ['Control+v', 'Buy **frfrom before**-ask'],
    ['Control+x', 'Buy **fr**-ask'],
    ['Control+c', null],
  ] as const) {
    test(`${key} pressed before the editor has loaded is done once it has`, async ({ page }) => {
      const load = await holdEditor(page)
      const seeded = await open(page, [
        [0, 'Buy **fresh milk** today'],
        [0, 'Then ask'],
      ])
      const [first, last] = seeded.ids as [string, string]
      await ipc(page, 'plugin:clipboard-manager|write_text', { text: 'from before' })
      await highlight(page, [first, 6], [last, 5])
      await page.keyboard.press(key)
      load()

      if (line !== null) {
        await expect(row(page, first).locator(EDITOR)).toBeFocused()
        await page.keyboard.type('-')
        await expectPage(page, seeded.pageId, [[first, 0, line]])
      }
      if (key === 'Control+x' || key === 'Control+c')
        await expect.poll(() => readClipboard(page)).toBe('esh milk today\n\nThen\n')
    })
  }

  const NESTED = [
    [0, 'alpha one'],
    [1, 'beta two'],
    [2, 'gamma three'],
    [1, 'delta four'],
    [2, 'epsilon five'],
    [0, 'zeta six'],
    [1, 'eta seven'],
  ] as const

  for (const upward of [false, true]) {
    test(`the blocks between go and the children of the last stay, drawn ${upward ? 'up' : 'down'}; one undo and one redo`, async ({
      page,
    }) => {
      const seeded = await open(page, NESTED)
      const before = NESTED.map(([depth, line], i) => [seeded.ids[i], depth, line] as const)
      const [alpha, , , delta, epsilon, zeta, eta] = seeded.ids
      const after = [
        [alpha, 0, 'alpha ta four'],
        [epsilon, 1, 'epsilon five'],
        [zeta, 0, 'zeta six'],
        [eta, 1, 'eta seven'],
      ] as const
      const ends = [
        [alpha as string, 6],
        [delta as string, 3],
      ] as const
      await outlastUndoGroup(page)
      await highlight(page, ends[upward ? 1 : 0], ends[upward ? 0 : 1])
      await page.keyboard.press('Delete')
      await expect.poll(() => stored(page, seeded.pageId)).toEqual(after)
      await settleBackend(page)

      await step(page, 'Control+z', () =>
        expect.poll(() => stored(page, seeded.pageId)).toEqual(before),
      )
      await step(page, 'Control+Shift+z', () =>
        expect.poll(() => stored(page, seeded.pageId)).toEqual(after),
      )
      await expectPage(page, seeded.pageId, after)
    })
  }

  test('a highlight from a deeper block to a shallower one keeps the children of the last', async ({
    page,
  }) => {
    const seeded = await open(page, NESTED)
    const [alpha, beta, gamma, , , zeta, eta] = seeded.ids as string[]
    await highlight(page, [gamma as string, 6], [zeta as string, 5])
    await page.keyboard.press('Backspace')
    await expectPage(page, seeded.pageId, [
      [alpha, 0, 'alpha one'],
      [beta, 1, 'beta two'],
      [gamma, 2, 'gamma six'],
      [eta, 1, 'eta seven'],
    ])
  })

  test('what a fold in between hides stays, moved up one level', async ({ page }) => {
    const seeded = await open(page, NESTED)
    const [alpha, beta, gamma, delta, epsilon, zeta, eta] = seeded.ids as string[]
    await row(page, beta as string).hover()
    await row(page, beta as string)
      .getByTestId('collapse-toggle')
      .click()
    await expect(row(page, gamma as string)).toHaveCount(0)
    await highlight(page, [alpha as string, 6], [delta as string, 6])
    await page.keyboard.press('Delete')
    await expectPage(page, seeded.pageId, [
      [alpha, 0, 'alpha four'],
      [gamma, 1, 'gamma three'],
      [epsilon, 1, 'epsilon five'],
      [zeta, 0, 'zeta six'],
      [eta, 1, 'eta seven'],
    ])
  })

  test('an end in a code block is only trimmed', async ({ page }) => {
    const seeded = await open(page, [
      [0, 'above the code'],
      [0, 'between'],
      [0, '```js\nlet a = 1\nlet b = 2\n```'],
      [0, 'between too'],
      [0, 'below'],
    ])
    const [above, , code, , below] = seeded.ids as string[]
    await highlight(page, [above as string, 6], [code as string, 10])
    await page.keyboard.press('Delete')
    await expect
      .poll(() => stored(page, seeded.pageId))
      .toEqual([
        [above, 0, 'above '],
        [code, 0, '```js\nlet b = 2\n```'],
        [seeded.ids[3], 0, 'between too'],
        [below, 0, 'below'],
      ])
    await page.keyboard.press('Escape')
    await highlight(page, [code as string, 5], [below as string, 3])
    await page.keyboard.press('Delete')
    await expectPage(page, seeded.pageId, [
      [above, 0, 'above '],
      [code, 0, '```js\nlet b\n```'],
      [below, 0, 'ow'],
    ])
  })

  test('an embed the highlight ends in stays as it is, and one inside it goes', async ({
    page,
  }) => {
    const source = await seedPage(page, 'Embedded', [[0, 'words from elsewhere']])
    const embed = `{{embed ((${source.ids[0]}))}}`
    const seeded = await open(page, [
      [0, 'first line'],
      [0, embed],
      [0, 'second line'],
      [0, embed],
    ])
    const [first, inside, , touched] = seeded.ids as string[]
    const words = row(page, touched as string)
      .locator('.embed-row-text')
      .first()
    await expect(words).toContainText('words from')
    await expect(row(page, inside as string)).toContainText('words from')
    // Words inside an embed are read-only here.
    await pressAndDrag(page, await pointAt(words, 0), await pointAt(words, 5))
    await page.mouse.up()
    await expect.poll(() => highlighted(page)).toBe('words')
    for (const key of ['Delete', 'Backspace', 'Control+x']) await page.keyboard.press(key)
    await settleBackend(page)
    expect(await contentOf(page, source.ids[0] as string)).toBe('words from elsewhere')
    expect((await stored(page, seeded.pageId)).length).toBe(4)

    await pressAndDrag(page, await pointAt(text(page, first as string), 6), await pointAt(words, 5))
    await page.mouse.up()
    await expect.poll(() => highlighted(page)).toContain('second line')
    await page.keyboard.press('Delete')
    await expectPage(page, seeded.pageId, [
      [first, 0, 'first '],
      [touched, 0, embed],
    ])
    expect(await contentOf(page, source.ids[0] as string)).toBe('words from elsewhere')
  })

  /**
   * A first line over a picture alone in its text, one words follow, a divider, a picture of a
   * block without text and one of a block with some.
   */
  async function openPictures(page: Page) {
    const seeded = await seedPage(page, TITLE, [
      [0, 'first line'],
      [0, ''],
      [0, 'and words'],
      [0, '---'],
      [0, ''],
      [0, 'text over a picture'],
    ])
    const [first, inText, leading, divider, alone, below] = seeded.ids as [
      string,
      string,
      string,
      string,
      string,
      string,
    ]
    const png = await pngOf(page)
    const shot = await attachFile(page, inText, 'shot.png', 'image/png', png)
    const picture = `![shot](attachment:${shot.id})`
    await ipc(page, 'edit_block', { blockId: inText, toText: picture })
    await ipc(page, 'edit_block', { blockId: leading, toText: `${picture} and words` })
    await attachFile(page, alone, 'alone.png', 'image/png', png)
    await attachFile(page, below, 'below.png', 'image/png', png)
    await openPageByTitle(page, TITLE)
    // A picture still loading has no height, and would move what is under it once it has.
    const drawnAll = () =>
      expect
        .poll(() =>
          page
            .getByTestId('block-tree')
            .locator('img')
            .evaluateAll((all) => all.map((img) => img.getBoundingClientRect().height)),
        )
        .toEqual([80, 80, 80, 80])
    await drawnAll()
    const before = await stored(page, seeded.pageId)
    const remove = async (from: number, to: { x: number; y: number }) => {
      await outlastUndoGroup(page)
      await pressAndDrag(page, await pointAt(text(page, first), from), to)
      await page.mouse.up()
      await expect.poll(() => highlighted(page)).toContain('line')
      await page.keyboard.press('Delete')
    }
    const pictures = [
      row(page, inText).locator('img'),
      row(page, leading).locator('img'),
      row(page, divider).locator('hr'),
      row(page, alone).locator('img'),
    ] as const
    /** A highlight to the left part of number `i` leaves it and what is under it; one undo. */
    const stopBefore = async (i: 0 | 1 | 2 | 3) => {
      const { x, y } = await centerOf(pictures[i], `picture ${i}`)
      // The left part of a picture: from its middle on, a highlight takes it.
      await remove(6, { x: x - 40, y })
      await expect
        .poll(() => stored(page, seeded.pageId))
        .toEqual([[first, 0, 'first '], ...before.slice(1 + i)])
      await settleBackend(page)
      await step(page, 'Control+z', () =>
        expect.poll(() => stored(page, seeded.pageId)).toEqual(before),
      )
      await page.keyboard.press('Escape')
      await drawnAll()
    }
    return { seeded, first, below, remove, stopBefore }
  }

  test('a picture in a block’s text the highlight stops before stays', async ({ page }) => {
    const { stopBefore } = await openPictures(page)
    await stopBefore(0)
    await stopBefore(1)
  })

  test('a divider, and the picture of a block without text, the highlight stops before stay', async ({
    page,
  }) => {
    const { stopBefore } = await openPictures(page)
    await stopBefore(2)
    await stopBefore(3)
  })

  test('lines do not join where a picture under the last would go with its block', async ({
    page,
  }) => {
    const { seeded, first, below, remove } = await openPictures(page)
    await remove(6, await pointAt(text(page, below), 4))
    await expectPage(page, seeded.pageId, [
      [first, 0, 'first '],
      [below, 0, ' over a picture'],
    ])
    await expect(row(page, below).locator('img')).toBeVisible()
  })

  test('from inside an embed the line under it is trimmed, and the caret is there', async ({
    page,
  }) => {
    const source = await seedPage(page, 'Embedded', [[0, 'words from elsewhere']])
    const embed = `{{embed ((${source.ids[0]}))}}`
    const seeded = await open(page, [
      [0, 'top'],
      [0, embed],
      [0, 'last line'],
    ])
    const [top, inside, last] = seeded.ids as [string, string, string]
    const words = row(page, inside).locator('.embed-row-text').first()
    await expect(words).toContainText('words from')
    await pressAndDrag(page, await pointAt(words, 6), await pointAt(text(page, last), 5))
    await page.mouse.up()
    await expect.poll(() => highlighted(page)).toContain('last')
    await page.keyboard.press('Delete')
    await expect(row(page, last).locator(EDITOR)).toBeFocused()
    await page.keyboard.type('new ')
    await expectPage(page, seeded.pageId, [
      [top, 0, 'top'],
      [inside, 0, embed],
      [last, 0, 'new line'],
    ])
  })

  test.describe('what replaces it', () => {
    const LINES: readonly Line[] = [
      [0, 'alpha one'],
      [1, 'beta two'],
      [0, 'gamma three'],
      [1, 'delta four'],
    ]

    /** `LINES` with "one … gamma" highlighted, and what the page holds before. */
    async function over(page: Page) {
      const seeded = await open(page, LINES)
      const [first, , last, under] = seeded.ids as [string, string, string, string]
      await outlastUndoGroup(page)
      await highlight(page, [first, 6], [last, 5])
      const before = LINES.map(([depth, line], i) => [seeded.ids[i], depth, line] as const)
      const after = (line: string) => [[first, 0, line] as const, [under, 1, 'delta four'] as const]
      return { ...seeded, first, before, after }
    }

    for (const [what, type, put] of [
      ['a letter', (page: Page) => page.keyboard.press('X'), 'X'],
      ['a word composed with an input method', (page: Page) => compose(page, 'にほん'), 'にほん'],
      ['a word composed unseen', (page: Page) => composeUnseen(page, 'にほん'), 'にほん'],
      [
        'a pasted line',
        (page: Page) => paste(page, 'now [here](https://e.com/)'),
        'now [here](https://e.com/)',
      ],
    ] as const) {
      test(`${what} goes where it began, and one Ctrl+Z brings the text back`, async ({ page }) => {
        const { pageId, first, before, after } = await over(page)
        await type(page)
        await expect(row(page, first).locator(EDITOR)).toBeFocused()
        await expect.poll(() => stored(page, pageId)).toEqual(after(`alpha ${put} three`))
        await page.keyboard.press('Control+z')
        await expect.poll(() => stored(page, pageId)).toEqual(before)
        await expect(row(page, first)).toContainText('alpha one')
        await settleBackend(page)
        await page.keyboard.press('Control+Shift+z')
        await expect.poll(() => stored(page, pageId)).toEqual(after(`alpha ${put} three`))
        await expect(row(page, first).locator(EDITOR)).toBeFocused()
        await settleBackend(page)
        await page.keyboard.type('!')
        await expectPage(page, pageId, after(`alpha ${put} three!`))
      })
    }

    test('Ctrl+Z before the save of a paste has answered brings the text back too', async ({
      page,
    }) => {
      const { pageId, before, after } = await over(page)
      await holdAnswer(page, 'edit_block', 'alpha now three')
      await paste(page, 'now')
      await expect.poll(() => stored(page, pageId)).toEqual(after('alpha now three'))
      await page.keyboard.press('Control+z')
      await answerHeld(page)
      await expectPage(page, pageId, before)
    })

    test('a pasted #name is a tag once the block is left', async ({ page }) => {
      const { pageId } = await over(page)
      await paste(page, 'see #project now')
      await expect
        .poll(() => stored(page, pageId))
        .toContainEqual([expect.any(String), 0, 'alpha see #project now three'])
      await settleBackend(page)
      // The paste ended the redo, so this leaves the text as it is.
      await page.keyboard.press('Control+Shift+z')
      await settleBackend(page)
      await saveBlock(page, 'Escape')
      await expect
        .poll(async () => (await stored(page, pageId))[0]?.[2])
        .toMatch(/^alpha see #\[\w{26}\] now three$/)
    })

    test('one Ctrl+Z takes back a pasted #name', async ({ page }) => {
      const { pageId, before, after } = await over(page)
      await paste(page, 'see #project')
      await expect.poll(() => stored(page, pageId)).toEqual(after('alpha see #project three'))
      await settleBackend(page)
      await page.keyboard.press('Control+z')
      await expectPage(page, pageId, before)
    })

    test('a word typed fast is all there', async ({ page }) => {
      const { pageId, after } = await over(page)
      await page.keyboard.type('some *new* words, ')
      await expectPage(page, pageId, after('alpha some *new* words,  three'))
    })

    for (const [what, start, line] of [
      ['a cut', (page: Page) => page.keyboard.press('Control+x'), 'alpha new words three'],
      ['a paste', (page: Page) => paste(page, 'pasted, '), 'alpha pasted, new words three'],
    ] as const) {
      test(`words typed right after ${what} are all there, behind it`, async ({ page }) => {
        const { pageId, after } = await over(page)
        await start(page)
        await page.keyboard.type('new words')
        await expectPage(page, pageId, after(line))
      })
    }

    test('several pasted lines are blocks, and one Ctrl+Z brings the text back', async ({
      page,
    }) => {
      const { pageId, before } = await over(page)
      await paste(page, 'one\n\ntwo')
      const lines = async () => (await stored(page, pageId)).map(([, depth, line]) => [depth, line])
      await expect.poll(lines).toEqual([
        [0, 'alpha one'],
        [1, 'delta four'],
        [0, 'two three'],
      ])
      await settleBackend(page)
      await page.keyboard.press('Control+z')
      await expect.poll(() => stored(page, pageId)).toEqual(before)
    })

    test('a shortcut, a key that types nothing and a composition given up change nothing', async ({
      page,
    }) => {
      const { pageId, before } = await over(page)
      const words = await highlighted(page)
      await compose(page, '')
      // The app waits a task for a next syllable before it gives the highlight back.
      await expect.poll(() => highlighted(page)).toBe(words)
      await composeUnseen(page, '')
      expect(await highlighted(page)).toBe(words)
      for (const key of ['Shift', 'Control+Shift+k', 'Alt+x'])
        await test.step(key, async () => {
          await page.keyboard.press(key)
          expect(await highlighted(page)).toBe(words)
        })
      await settleBackend(page)
      expect(await stored(page, pageId)).toEqual(before)
      await page.keyboard.press('X')
      await expect(page.locator(EDITOR)).toHaveText('alpha X three')
    })

    test('a key for a menu, a dialog or a button leaves the highlight alone', async ({ page }) => {
      const { pageId, before } = await over(page)
      await page.getByRole('button', { name: 'Page actions' }).click()
      await expect(page.getByRole('menu')).toBeVisible()
      await page.keyboard.press('e')
      await page.keyboard.press('Backspace')
      await paste(page, 'pasted')
      await page.getByRole('menuitem', { name: 'Move to Trash' }).click()
      const dialog = page.getByRole('alertdialog')
      await expect(dialog).toBeVisible()
      await page.keyboard.press('x')
      await page.keyboard.press('Backspace')
      await page.keyboard.press('Escape')
      await expect(dialog).toHaveCount(0)
      const bookmark = page.getByRole('button', { name: 'Bookmark this page' })
      await bookmark.click()
      const marked = page.getByRole('button', { name: 'Remove this page from bookmarks' })
      await expect(marked).toBeFocused()
      await page.keyboard.press('Space')
      await expect(bookmark).toBeVisible()
      await settleBackend(page)
      expect(await stored(page, pageId)).toEqual(before)
    })

    test('an input method writes over it after a word given up, and syllable after syllable', async ({
      page,
    }) => {
      const { pageId, after } = await over(page)
      await compose(page, '')
      // Korean ends one and starts the next in one key, which Chrome's interface does not send so.
      await page.evaluate(() => {
        const host = document.activeElement as HTMLElement
        // WebKit sends the key that starts a word before it, with its letter.
        host.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'ㅎ',
            // oxlint-disable-next-line typescript/no-deprecated -- the code under test reads keyCode 229, WebKit's only mark
            keyCode: 229,
            bubbles: true,
            cancelable: true,
          }),
        )
        for (const syllable of ['한', '글']) {
          host.dispatchEvent(new CompositionEvent('compositionstart'))
          host.querySelector('.fixed')?.append(syllable)
          host.dispatchEvent(new CompositionEvent('compositionend', { data: syllable }))
        }
      })
      await expectPage(page, pageId, after('alpha 한글 three'))
    })

    for (const [what, press] of [
      ['another block', (page: Page) => page.getByText('delta four').click()],
      [
        'a button',
        (page: Page) => page.getByRole('button', { name: 'Bookmark this page' }).click(),
      ],
    ] as const) {
      test(`a word still being composed is kept by a press on ${what}`, async ({ page }) => {
        const { pageId, ids, first, after } = await over(page)
        await page.keyboard.press('Control+c')
        // The same words again: that is a new highlight to write over.
        await highlight(page, [first, 6], [ids[2] as string, 5])
        const cdp = await page.context().newCDPSession(page)
        await cdp.send('Input.imeSetComposition', {
          text: 'にほん',
          selectionStart: 3,
          selectionEnd: 3,
        })
        await press(page)
        await expectPage(page, pageId, after('alpha にほん three'))
      })
    }

    test('a letter over a whole code block stays in it', async ({ page }) => {
      const seeded = await open(page, [
        [0, '```js\ncode\n```'],
        [0, 'after it'],
      ])
      const [code, last] = seeded.ids as [string, string]
      await highlight(page, [code, 0], [last, 5])
      await page.keyboard.press('X')
      await expectPage(page, seeded.pageId, [
        [code, 0, '```js\nX\n```'],
        [last, 0, ' it'],
      ])
    })
  })

  test.describe('over two days of the journal', () => {
    interface Day {
      pageId: string
      ids: string[]
    }

    /** Two days that follow each other, holding `upper` and `lower`, in the week view. */
    async function twoDays(
      page: Page,
      upper: readonly Line[],
      lower: readonly Line[],
    ): Promise<{ upper: Day; lower: Day; both: () => Promise<unknown[]> }> {
      // Mount every day's tree at once instead of on scroll (DaySection).
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await page.getByRole('tab', { name: 'Weekly view' }).click()
      const sections = page.locator('section[id^="journal-2"]')
      await expect(sections).toHaveCount(7)
      const days = await sections.evaluateAll((els) =>
        els
          .filter((el) => el.textContent?.includes('Nothing written on'))
          .map((el) => el.id.replace('journal-', '')),
      )
      const consecutive = days.findIndex(
        (day, i) => Date.parse(days[i + 1] ?? '') - Date.parse(day) === 86_400_000,
      )
      const [one, two] = days.slice(consecutive) as [string, string]
      const seeded = {
        upper: (await seedPage(page, one, upper)) as Day,
        lower: (await seedPage(page, two, lower)) as Day,
      }
      await openWeek(page)
      // Both days clear of the page's header, and of the bottom edge, where a drag scrolls.
      await page.setViewportSize({ width: 1280, height: 1000 })
      await page
        .locator(`li[data-block-id="${seeded.upper.ids[0]}"]`)
        .evaluate((el) => el.scrollIntoView({ block: 'center' }))
      await outlastUndoGroup(page)
      const both = async () => [
        ...(await stored(page, seeded.upper.pageId)),
        ...(await stored(page, seeded.lower.pageId)),
      ]
      return { ...seeded, both }
    }

    async function openWeek(page: Page): Promise<void> {
      await navigateToView(page, 'Pages')
      await navigateToView(page, 'Journal')
      await page.getByRole('tab', { name: 'Weekly view' }).click()
    }

    const LOWER = [
      [0, 'lower goes'],
      [0, 'lower keeps this'],
      [1, 'and its child'],
    ] as const

    /** `LOWER` highlighted up to its "keeps this", from right after the last letter of the day before. */
    async function touching(page: Page) {
      const days = await twoDays(page, [[0, 'upper stays']], LOWER)
      const lastLetter = await pointAt(text(page, days.upper.ids[0] as string), 10)
      const to = await pointAt(text(page, days.lower.ids[1] as string), 6)
      await pressAndDrag(page, { ...lastLetter, x: lastLetter.x + 40 }, to)
      await page.mouse.up()
      await expect.poll(() => highlighted(page)).toContain('lower goes')
      return days
    }

    test('a paste over one that only touches the first day, before the editors have loaded, is kept in the second', async ({
      page,
    }) => {
      const load = await holdEditor(page)
      const { upper, lower, both } = await touching(page)
      await paste(page, 'pasted, ')
      load()
      await expect(page.locator(EDITOR)).toBeFocused()
      await page.keyboard.type('X')
      await expect.poll(both).toEqual([
        [upper.ids[0], 0, 'upper stays'],
        [lower.ids[0], 0, 'pasted, Xkeeps this'],
        [lower.ids[2], 1, 'and its child'],
      ])
    })

    test('one that only touches the first day leaves the caret at the join in the second', async ({
      page,
    }) => {
      const { upper, lower, both } = await touching(page)
      await page.keyboard.press('Delete')
      await expect(page.locator(EDITOR)).toBeFocused()
      await page.keyboard.type('X')
      await expect.poll(both).toEqual([
        [upper.ids[0], 0, 'upper stays'],
        [lower.ids[0], 0, 'Xkeeps this'],
        [lower.ids[2], 1, 'and its child'],
      ])
    })

    /** The end of `upper` and the start of `lower` highlighted, `remove` to take them out. */
    async function twoDaysToJoin(page: Page) {
      const { upper, lower, both } = await twoDays(
        page,
        [
          [0, 'upper keeps this'],
          [0, 'upper goes'],
        ],
        LOWER,
      )
      const before = await both()
      const remove = async () => {
        await highlight(page, [upper.ids[0] as string, 6], [lower.ids[1] as string, 6])
        await page.keyboard.press('Delete')
        await expect.poll(both).toEqual(after)
        await settleBackend(page)
      }
      const after = [
        [upper.ids[0], 0, 'upper '],
        [lower.ids[1], 0, 'keeps this'],
        [lower.ids[2], 1, 'and its child'],
      ]
      return { upper, lower, both, before, after, remove }
    }

    test('each keeps its own rest, and an undo and a redo in the first take both along', async ({
      page,
    }) => {
      const { both, before, after, remove } = await twoDaysToJoin(page)
      await remove()
      await step(page, 'Control+z', () => expect.poll(both).toEqual(before))
      await step(page, 'Control+Shift+z', () => expect.poll(both).toEqual(after))
      await step(page, 'Control+z', () => expect.poll(both).toEqual(before))
    })

    test('an undo in the second brings both back', async ({ page }) => {
      const { lower, both, before, remove } = await twoDaysToJoin(page)
      await remove()
      await focusBlockById(page, lower.ids[1] as string)
      await step(page, 'Control+z', () => expect.poll(both).toEqual(before))
    })

    test('both gone, they stay so when the week is opened again', async ({ page }) => {
      const { upper, lower, both, after, remove } = await twoDaysToJoin(page)
      await remove()
      await openWeek(page)
      await expect(text(page, lower.ids[1] as string)).toHaveText('keeps this')
      await expect(row(page, upper.ids[1] as string)).toHaveCount(0)
      expect(await both()).toEqual(after)
    })

    test('a letter goes where it began in the first, and one undo brings both back', async ({
      page,
    }) => {
      const { upper, lower, both } = await twoDays(page, [[0, 'upper keeps this']], LOWER)
      const [first, last] = [upper.ids[0] as string, lower.ids[1] as string]
      const before = await both()
      await highlight(page, [first, 6], [last, 6])
      await page.keyboard.press('X')
      await expect.poll(both).toEqual([
        [first, 0, 'upper X'],
        [last, 0, 'keeps this'],
        [lower.ids[2], 1, 'and its child'],
      ])
      await settleBackend(page)
      await step(page, 'Control+z', () => expect.poll(both).toEqual(before))
    })

    test('a cut of blocks selected over them selects the block above the first, for the paste', async ({
      page,
    }) => {
      const { upper, lower, both } = await twoDays(
        page,
        [
          [0, 'upper stays'],
          [0, 'upper goes'],
        ],
        [[0, 'lower goes']],
      )
      const [stays, goes] = upper.ids as [string, string]
      for (const id of [goes, lower.ids[0] as string])
        await text(page, id).click({ modifiers: ['Control'], position: { x: 3, y: 6 } })
      await page.keyboard.press('Control+x')
      await expect.poll(both).toEqual([[stays, 0, 'upper stays']])
      await expect.poll(() => selected(page)).toEqual([stays])
      await page.keyboard.press('Control+v')
      await expect.poll(both).toEqual([
        [stays, 0, 'upper stays'],
        [goes, 0, 'upper goes'],
        [lower.ids[0], 0, 'lower goes'],
      ])
    })

    test('an undo or a redo in one day leaves what was written since in the other', async ({
      page,
    }) => {
      const { upper, lower, both } = await twoDays(page, [[0, 'upper keeps this']], LOWER)
      const [first, last] = [upper.ids[0] as string, lower.ids[1] as string]
      const before = await both()
      const lines = (one: string, two: string) => [
        [first, 0, one],
        [last, 0, two],
        [lower.ids[2], 1, 'and its child'],
      ]
      await highlight(page, [first, 6], [last, 6])
      await page.keyboard.press('Delete')
      await expect.poll(both).toEqual(lines('upper ', 'keeps this'))
      await settleBackend(page)
      await outlastUndoGroup(page)
      await holdAnswer(page, 'edit_block', 'upper NEW')
      await page.keyboard.type('NEW')
      await focusBlockById(page, last)
      await expect.poll(both).toEqual(lines('upper NEW', 'keeps this'))
      await page.keyboard.press('Control+z')
      await answerHeld(page)
      await expect(page.getByText('Undo the newer change on the other page first')).toBeVisible()
      expect(await both()).toEqual(lines('upper NEW', 'keeps this'))

      await focusBlockById(page, first)
      await step(page, 'Control+z', () => expect.poll(both).toEqual(lines('upper ', 'keeps this')))
      await step(page, 'Control+z', () => expect.poll(both).toEqual(before))
      await focusBlockById(page, last)
      await page.keyboard.press('End')
      await holdAnswer(page, 'edit_block', 'lower keeps this LATER')
      await page.keyboard.type(' LATER')
      await focusBlockById(page, first)
      const later = before.with(2, [last, 0, 'lower keeps this LATER'])
      await expect.poll(both).toEqual(later)
      await page.keyboard.press('Control+Shift+z')
      await answerHeld(page)
      await settleBackend(page)
      expect(await both()).toEqual(later)
    })

    test('a day left empty has no caret, and one undo still brings both back', async ({ page }) => {
      const { upper, lower, both } = await twoDays(page, [[0, 'upper goes']], LOWER)
      const before = await both()
      await highlight(page, [upper.ids[0] as string, 0], [lower.ids[1] as string, 6])
      await page.keyboard.press('Delete')
      await expect.poll(both).toEqual([
        [lower.ids[1], 0, 'keeps this'],
        [lower.ids[2], 1, 'and its child'],
      ])
      await settleBackend(page)
      await page.keyboard.press('Control+z')
      await expect.poll(both).toEqual(before)
      await openWeek(page)
      await expect(text(page, upper.ids[0] as string)).toHaveText('upper goes')
    })
  })

  test('Ctrl+X held down takes the highlight and leaves the lines after it', async ({ page }) => {
    const seeded = await open(page, [
      [0, 'first line'],
      [0, 'second line'],
      [0, 'third line'],
    ])
    const [first, second, third] = seeded.ids as [string, string, string]
    await highlight(page, [first, 6], [second, 7])
    await page.keyboard.down('Control')
    await page.keyboard.down('x')
    await expect(page.locator(EDITOR)).toHaveText('first line')
    // Down again without an up between is the key's repeat.
    for (let i = 0; i < 5; i++) await page.keyboard.down('x')
    await page.keyboard.up('x')
    await page.keyboard.up('Control')
    await expectPage(page, seeded.pageId, [
      [first, 0, 'first line'],
      [third, 0, 'third line'],
    ])
    expect(await readClipboard(page)).toContain('second')
  })

  test('Ctrl+X removes nothing when the clipboard takes no copy, and says so', async ({ page }) => {
    const seeded = await open(page, [
      [0, 'first line'],
      [0, 'second line'],
    ])
    const [first, second] = seeded.ids as [string, string]
    await page.evaluate(() => {
      const refuse = () => Promise.reject(new Error('no clipboard'))
      const { __TAURI_INTERNALS__: internals } = window as unknown as {
        __TAURI_INTERNALS__: { invoke: (cmd: string, ...rest: unknown[]) => Promise<unknown> }
      }
      const { invoke } = internals
      internals.invoke = (cmd, ...rest) =>
        cmd.startsWith('plugin:clipboard-manager|write') ? refuse() : invoke(cmd, ...rest)
      navigator.clipboard.write = refuse
      navigator.clipboard.writeText = refuse
    })
    await highlight(page, [first, 6], [second, 7])
    await page.keyboard.press('Control+x')
    await expect(page.getByText('Could not access clipboard')).toBeVisible()
    expect(await highlighted(page)).toBe('line second')
    await expectPage(page, seeded.pageId, [
      [first, 0, 'first line'],
      [second, 0, 'second line'],
    ])
  })

  test.describe('over more blocks than typing gathers in one undo', () => {
    // The first and last stay, joined: a delete each for the 201 between, and
    // `MAX_COALESCED_UNDO_REFS` is 200.
    const LINES = Array.from({ length: 205 }, (_, i) => [0, `Line ${i}`] as const)
    const LAST = LINES.length - 2

    /** The page of `LINES`, highlighted from inside its second to inside its last but one. */
    async function openHighlighted(page: Page) {
      const seeded = await open(page, LINES)
      const from = await pointAt(text(page, seeded.ids[1] as string), 2)
      await page.mouse.move(from.x, from.y)
      await page.mouse.down()
      await page.mouse.move(from.x, from.y + 40, { steps: 3 })
      const last = text(page, seeded.ids[LAST] as string)
      await expect(async () => {
        await page.mouse.wheel(0, 8000)
        await expect(last).toBeInViewport({ timeout: 200 })
      }).toPass({ timeout: 30_000 })
      await dragTo(page, await pointAt(last, 4))
      await page.mouse.up()
      return seeded
    }

    test('one undo brings back a cut', async ({ page }) => {
      const seeded = await openHighlighted(page)
      await outlastUndoGroup(page)
      await page.keyboard.press('Control+x')
      await expect.poll(async () => (await stored(page, seeded.pageId)).length).toBe(3)
      await settleBackend(page)
      await page.keyboard.press('Control+z')
      await expect
        .poll(() => stored(page, seeded.pageId))
        .toEqual(LINES.map(([depth, line], i) => [seeded.ids[i], depth, line]))
    })

    test('a paste pressed right after the cut puts back what it took, in one undo step', async ({
      page,
    }) => {
      const seeded = await openHighlighted(page)
      await ipc(page, 'plugin:clipboard-manager|write_text', { text: 'from before' })
      // The system can take longer over the copy than the next key does.
      const copied = await page.evaluateHandle(() => {
        const { __TAURI_INTERNALS__: internals } = window as unknown as {
          __TAURI_INTERNALS__: { invoke: (cmd: string, ...rest: unknown[]) => Promise<unknown> }
        }
        const { invoke } = internals
        let release = () => {}
        const held = new Promise<void>((resolve) => (release = resolve))
        internals.invoke = async (cmd, ...rest) => {
          if (cmd === 'plugin:clipboard-manager|write_html') await held
          return invoke(cmd, ...rest)
        }
        return release
      })
      await page.keyboard.press('Control+x')
      await page.keyboard.press('Control+v')
      await copied.evaluate((release) => release())
      const texts = async () => (await stored(page, seeded.pageId)).map(([, , line]) => line)
      // It reads the same before the cut too: only the ids tell.
      const old = new Set(seeded.ids)
      const copies = async () =>
        (await stored(page, seeded.pageId)).filter(([id]) => !old.has(id as string)).length
      await expect.poll(copies).toBe(LINES.length - 3)
      expect(await texts()).toEqual(LINES.map(([, line]) => line))
      await settleBackend(page)

      await page.keyboard.press('Control+z')
      await expect.poll(async () => (await texts()).length).toBe(3)
    })
  })

  test('a cut and the paste right after it are two undo steps', async ({ page }) => {
    const lines = ['zero', 'one', 'two', 'three', 'four'].map((line) => [0, line] as const)
    const seeded = await open(page, lines)
    const before = lines.map(([depth, line], i) => [seeded.ids[i], depth, line])
    await highlight(page, [seeded.ids[1] as string, 2], [seeded.ids[3] as string, 4])
    await outlastUndoGroup(page)
    await page.keyboard.press('Control+x')
    await page.keyboard.press('Control+v')
    const rows = () => stored(page, seeded.pageId)
    // It reads the same before the cut too: only the ids tell.
    const last = seeded.ids[3] as string
    await expect.poll(async () => (await rows()).filter(([id]) => id === last).length).toBe(0)
    await expect
      .poll(async () => (await rows()).map(([, , line]) => line))
      .toEqual(lines.map(([, line]) => line))
    await settleBackend(page)

    // The caret is in the last block pasted, and a press there is dropped until the undo before
    // it has reloaded the page and says so. No caret comes back: the undo took its block.
    await page.keyboard.press('Control+z')
    await expect.poll(async () => (await rows()).length).toBe(3)
    await expect(page.getByLabel('Notifications F8').getByText(/^Undid/)).toBeVisible()
    await page.keyboard.press('Control+z')
    await expect.poll(rows).toEqual(before)
  })
})
