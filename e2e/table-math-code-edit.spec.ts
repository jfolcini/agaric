/**
 * Editing a table, an equation and code without losing what is there, in block
 * mode and in page mode: the click that opens a cell or an equation, the
 * keys in a cell, on an equation and in code, and cells pasted from a
 * spreadsheet. Each result is the stored block, read after leaving it.
 */

import { devices, type Locator, type Page } from '@playwright/test'

import {
  blurEditors,
  caretSettled,
  expect,
  ipc,
  openPageMobile,
  test,
  waitForBoot,
} from './helpers'
import { backendTexts, modeSwitch, openPageByTitle, PAGE_EDITOR, seedPage } from './page-mode'

type Mode = 'Blocks' | 'Page'
const MODES = ['Blocks', 'Page'] as const

const PEOPLE = '| Name | Phone |\n| --- | --- |\n| Ana |  |\n| Ben | 42 |'
const LINES = '$$\na = \\alpha\nx + 1\n$$'

const stored = async (page: Page, id: string): Promise<string> =>
  (await ipc<{ content: string | null }>(page, 'get_block', { blockId: id })).content ?? ''

/** A page of `content` between two lines, open in `mode`; the block's id and its row. */
async function open(
  page: Page,
  mode: Mode,
  content: string,
): Promise<{ id: string; row: Locator }> {
  const title = `Edit ${mode}`
  const { ids } = await seedPage(page, title, [
    [0, 'before'],
    [0, content],
    [0, 'after'],
  ])
  const id = ids[1] as string
  await openPageByTitle(page, title)
  if (mode === 'Page') await modeSwitch(page, 'Page').click()
  const row =
    mode === 'Page'
      ? page.locator(`${PAGE_EDITOR} [data-page-block-id="${id}"]`)
      : page.locator(`[data-testid="sortable-block"][data-block-id="${id}"]`)
  await expect(row).toBeVisible()
  return { id, row }
}

/** Close the LaTeX field with `key`; the editor takes the focus back a frame later. */
async function closeSource(page: Page, key: 'Enter' | 'Escape'): Promise<void> {
  await page.keyboard.press(key)
  await expect(page.getByTestId('math-source-input')).toHaveCount(0)
  await expect(page.locator('.ProseMirror-focused')).toBeVisible()
}

/** Click `target` and wait until the caret is the click's; a second click where the first opens the block. */
async function clickInto(page: Page, target: Locator): Promise<void> {
  await target.click()
  await expect(page.locator('.ProseMirror-focused')).toBeVisible()
  await caretSettled(page)
}

const cell = (row: Locator, text: string): Locator =>
  row.locator('td, th').filter({ hasText: new RegExp(`^${text}$`) })

/** Put `plain`, and `html` beside it, on the clipboard as another program does. */
async function copyElsewhere(page: Page, plain: string, html?: string): Promise<void> {
  await page.evaluate(
    async ({ text, markup }) => {
      const as = (type: string, value: string) => ({ [type]: new Blob([value], { type }) })
      await navigator.clipboard.write([
        new ClipboardItem({
          ...as('text/plain', text),
          ...(markup === undefined ? {} : as('text/html', markup)),
        }),
      ])
    },
    { text: plain, markup: html },
  )
}

for (const mode of MODES) {
  test.describe(`tables, equations and code in ${mode} mode @editor @pages`, () => {
    test.beforeEach(async ({ page }) => {
      await waitForBoot(page)
    })

    test('a click in an empty cell of a saved table fills that cell', async ({ page }) => {
      const { id, row } = await open(page, mode, PEOPLE)
      await clickInto(page, row.locator('td').nth(1))
      await page.keyboard.type('555')
      await blurEditors(page)
      await expect
        .poll(() => stored(page, id))
        .toBe('| Name | Phone |\n| --- | --- |\n| Ana | 555 |\n| Ben | 42 |')
    })

    const SHEET =
      '<meta charset="utf-8"><style>td{color:red}</style><table><tr><td>v1</td><td>v2</td></tr><tr><td>v3</td><td>v4</td></tr></table>'
    for (const [from, html] of [
      ['a spreadsheet', SHEET],
      ['tab-separated text', undefined],
    ] as const) {
      test(`cells pasted from ${from} fill the table and stay as typing goes on`, async ({
        page,
      }) => {
        const { id, row } = await open(page, mode, PEOPLE)
        await clickInto(page, cell(row, 'Ana'))
        await clickInto(page, cell(row, 'Ana'))
        await copyElsewhere(page, 'v1\tv2\nv3\tv4', html)
        await page.keyboard.press('Control+v')
        await expect(cell(row, 'v4')).toBeVisible()
        await page.keyboard.type('Z')
        await blurEditors(page)
        await expect
          .poll(() => stored(page, id))
          .toBe('| Name | Phone |\n| --- | --- |\n| v1 | v2 |\n| v3 | v4Z |')
      })
    }

    test('one click on an equation opens its LaTeX', async ({ page }) => {
      const { id, row } = await open(page, mode, '$$\nx + 1\n$$')
      await row.locator('.katex-display').click()
      const source = page.getByTestId('math-source-input')
      await expect(source).toBeFocused()
      await page.keyboard.press('End')
      await page.keyboard.type('0')
      await closeSource(page, 'Enter')
      await blurEditors(page)
      await expect.poll(() => stored(page, id)).toBe('$$\nx + 10\n$$')
    })

    for (const key of ['Enter', 'F2']) {
      test(`${key} opens a selected equation, and typing over it does nothing`, async ({
        page,
      }) => {
        const { id, row } = await open(page, mode, '$$\nx + 1\n$$')
        await row.locator('.katex-display').waitFor()
        const above = page.getByText('before', { exact: true })
        await clickInto(page, above)
        await page.keyboard.press('ArrowDown')
        await expect(row.locator('.ProseMirror-selectednode')).toBeVisible()
        await page.keyboard.type('a b')
        await page.keyboard.insertText('c')
        await expect(row.locator('.katex-display')).toBeVisible()
        await page.keyboard.press(key)
        await expect(page.getByTestId('math-source-input')).toBeFocused()
        await closeSource(page, 'Escape')
        await blurEditors(page)
        expect(await stored(page, id)).toBe('$$\nx + 1\n$$')
        await expect(row.locator('.katex-display')).toBeVisible()
      })
    }

    test('an equation of several lines keeps them, and Shift+Enter adds one', async ({ page }) => {
      const { id, row } = await open(page, mode, LINES)
      await row.locator('.katex-display').click()
      const source = page.getByTestId('math-source-input')
      await expect(source).toHaveValue('a = \\alpha\nx + 1')
      // The whole source shows.
      expect(await source.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThan(2)
      await page.keyboard.type('0')
      await page.keyboard.press('Shift+Enter')
      await page.keyboard.type('y')
      expect(await source.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThan(2)
      await closeSource(page, 'Enter')
      await blurEditors(page)
      await expect.poll(() => stored(page, id)).toBe('$$\na = \\alpha\nx + 10\ny\n$$')
    })

    test('Tab indents a line of code and Shift+Tab takes it back', async ({ page }) => {
      const { id, row } = await open(page, mode, '```js\nlet a = 1\n```')
      await clickInto(page, row.locator('pre'))
      await page.keyboard.press('Home')
      await page.keyboard.press('Tab')
      await page.keyboard.press('Tab')
      await page.keyboard.press('Shift+Tab')
      await page.keyboard.type('x')
      await blurEditors(page)
      await expect.poll(() => stored(page, id)).toBe('```js\n  xlet a = 1\n```')
      const { parent_id } = await ipc<{ parent_id: string }>(page, 'get_block', { blockId: id })
      const parent = await ipc<{ block_type: string }>(page, 'get_block', { blockId: parent_id })
      expect(parent.block_type).toBe('page')
    })

    test('Enter in code keeps the indent, and Down from its last line adds none', async ({
      page,
    }) => {
      const { id, row } = await open(page, mode, '```js\n  ab\n```')
      await clickInto(page, row.locator('pre'))
      await page.keyboard.press('End')
      await page.keyboard.press('Enter')
      await page.keyboard.type('c')
      await page.keyboard.press('ArrowDown')
      await page.keyboard.type('X')
      await blurEditors(page)
      await expect(page.getByText('after', { exact: false }).filter({ hasText: 'X' })).toBeVisible()
      await expect.poll(() => stored(page, id)).toBe('```js\n  ab\n  c\n```')
    })

    test('Shift+Tab with only the indent of a line of code selected takes it off', async ({
      page,
    }) => {
      const { id, row } = await open(page, mode, '```js\n  ab\n```')
      await clickInto(page, row.locator('pre'))
      await page.keyboard.press('Home')
      await page.keyboard.press('Shift+ArrowRight')
      await page.keyboard.press('Shift+ArrowRight')
      await page.keyboard.press('Shift+Tab')
      // Before the letter, which would replace spaces left selected.
      await expect.poll(() => row.locator('pre code').textContent()).toBe('ab')
      await expect(page.locator('.ProseMirror-focused')).toBeVisible()
      await page.keyboard.type('x')
      await blurEditors(page)
      await expect.poll(() => stored(page, id)).toBe('```js\nxab\n```')
    })

    test('Tab and Shift+Tab move every line of code that is selected, from its start', async ({
      page,
    }) => {
      const { id, row } = await open(page, mode, '```js\nabc\n\n  def\nghi\n```')
      const code = row.locator('pre code')
      await clickInto(page, row.locator('pre'))
      await code.click({ position: { x: 5, y: 5 } })
      await caretSettled(page)
      await page.keyboard.press('Home')
      await page.keyboard.press('ArrowRight')
      await page.keyboard.press('Shift+ArrowDown')
      await page.keyboard.press('Shift+ArrowDown')
      await page.keyboard.press('Shift+End')
      await page.keyboard.press('Tab')
      await expect.poll(() => code.textContent()).toBe('  abc\n  \n    def\nghi')
      await page.keyboard.press('Shift+Tab')
      await page.keyboard.press('Shift+Tab')
      await expect.poll(() => code.textContent()).toBe('abc\n\ndef\nghi')
      await page.keyboard.press('Tab')
      await blurEditors(page)
      await expect.poll(() => stored(page, id)).toBe('```js\n  abc\n  \n  def\nghi\n```')
    })

    for (const key of ['Enter', 'Shift+Enter']) {
      test(`${key} in a cell goes to the cell below, and in the last row adds a row`, async ({
        page,
      }) => {
        const { id, row } = await open(page, mode, PEOPLE)
        await clickInto(page, cell(row, 'Phone'))
        await clickInto(page, cell(row, 'Phone'))
        await page.keyboard.press(key)
        await page.keyboard.type('7')
        await page.keyboard.press(key)
        await page.keyboard.press(key)
        await page.keyboard.type('9')
        await expect(row.locator('tr')).toHaveCount(4)
        await blurEditors(page)
        await expect
          .poll(() => stored(page, id))
          .toBe('| Name | Phone |\n| --- | --- |\n| Ana | 7 |\n| Ben | 42 |\n|  | 9 |')
      })
    }

    test('after Tab, the up and down arrows stay in the column', async ({ page }) => {
      const { id, row } = await open(
        page,
        mode,
        '| h1 | h2 | h3 |\n| --- | --- | --- |\n| a | b | c |\n| d | e | f |',
      )
      await clickInto(page, cell(row, 'a'))
      await clickInto(page, cell(row, 'a'))
      await page.keyboard.press('Tab')
      await page.keyboard.press('ArrowDown')
      await page.keyboard.type('X')
      await page.keyboard.press('Shift+Tab')
      await page.keyboard.press('Tab')
      await page.keyboard.press('ArrowUp')
      await page.keyboard.type('Y')
      await blurEditors(page)
      await expect
        .poll(() => stored(page, id))
        .toBe('| h1 | h2 | h3 |\n| --- | --- | --- |\n| a | Yb | c |\n| d | Xe | f |')
    })

    test('Up leaves a table from any cell of its first row, Down from any of its last', async ({
      page,
    }) => {
      const { id, row } = await open(page, mode, PEOPLE)
      await clickInto(page, cell(row, 'Ben'))
      await clickInto(page, cell(row, 'Ben'))
      await page.keyboard.press('ArrowDown')
      await page.keyboard.press('End')
      await page.keyboard.type('Y')
      await expect(page.getByText('afterY', { exact: true })).toBeVisible()
      await clickInto(page, cell(row, 'Phone'))
      await clickInto(page, cell(row, 'Phone'))
      await page.keyboard.press('ArrowUp')
      await page.keyboard.press('End')
      await page.keyboard.type('X')
      await expect(page.getByText('beforeX', { exact: true })).toBeVisible()
      await blurEditors(page)
      expect(await stored(page, id)).toBe(PEOPLE)
    })

    test('the controls around a table cover none of its cells', async ({ page }) => {
      const { row } = await open(page, mode, PEOPLE)
      await clickInto(page, cell(row, 'Ana'))
      await clickInto(page, cell(row, 'Ana'))
      const controls = page.locator('[data-testid="table-handles"] button')
      await expect(controls).toHaveCount(4)
      const table = await row.locator('table').boundingBox()
      if (table === null) throw new Error('no table box')
      for (const control of await controls.all()) {
        const box = await control.boundingBox()
        if (box === null) throw new Error('no control box')
        const apart =
          box.x + box.width <= table.x ||
          box.x >= table.x + table.width ||
          box.y + box.height <= table.y ||
          box.y >= table.y + table.height
        expect(apart, (await control.getAttribute('aria-label')) ?? '').toBe(true)
      }
    })
  })
}

test.describe('equations and the keys between blocks @editor', () => {
  for (const [from, key, to] of [
    ['before', 'ArrowDown', 'after'],
    ['after', 'ArrowUp', 'before'],
  ] as const) {
    /** Press `key` in the block `from`, into the block of `content`, whose LaTeX stays closed. */
    const arrowInto = async (page: Page, content: string) => {
      await waitForBoot(page)
      const { id, row } = await open(page, 'Blocks', content)
      await row.locator('.katex').first().waitFor()
      await clickInto(page, page.getByText(from, { exact: true }))
      await page.keyboard.press('Home')
      await page.keyboard.press(key)
      await expect(row.locator('.ProseMirror-focused')).toBeVisible()
      await caretSettled(page)
      await expect(page.getByTestId('math-source-input')).toHaveCount(0)
      return { id, row }
    }

    test(`${key} goes through a line that starts with an equation`, async ({ page }) => {
      const content = '$x + y + z$ is it'
      const { id } = await arrowInto(page, content)
      await page.keyboard.press(key)
      await expect(page.locator('.ProseMirror-focused')).toHaveText(to)
      await blurEditors(page)
      expect(await stored(page, id)).toBe(content)
    })

    test(`${key} selects a display equation, leaves it closed, and goes on past it`, async ({
      page,
    }) => {
      const { row } = await arrowInto(page, '$$\nx + 1\n$$')
      await expect(row.locator('.ProseMirror-selectednode')).toBeVisible()
      await page.keyboard.press(key)
      await expect(page.locator('.ProseMirror-focused')).toHaveText(to)
      await page.keyboard.press(key === 'ArrowDown' ? 'ArrowUp' : 'ArrowDown')
      await expect(row.locator('.ProseMirror-selectednode')).toBeVisible()
      await page.keyboard.press(key === 'ArrowDown' ? 'ArrowRight' : 'ArrowLeft')
      await expect(page.locator('.ProseMirror-focused')).toHaveText(to)
    })
  }

  test('Enter closes its LaTeX, and pressed again starts the next block', async ({ page }) => {
    await waitForBoot(page)
    const { id, row } = await open(page, 'Blocks', '$$\na\n$$')
    await clickInto(page, page.getByText('before', { exact: true }))
    await page.keyboard.press('ArrowDown')
    await expect(row.locator('.ProseMirror-selectednode')).toBeVisible()
    await page.keyboard.press('Enter')
    const source = page.getByTestId('math-source-input')
    await expect(source).toBeFocused()
    await page.keyboard.type('b')
    await closeSource(page, 'Enter')
    await page.keyboard.press('Enter')
    await page.keyboard.type('between')
    await expect(page.getByText('between', { exact: true })).toBeVisible()
    await expect(source).toHaveCount(0)
    await blurEditors(page)
    await expect.poll(() => stored(page, id)).toBe('$$\nab\n$$')
  })
})

test('Down in a table or code that ends the page in Blocks mode writes on under it @editor', async ({
  page,
}) => {
  await waitForBoot(page)
  const { pageId, ids } = await seedPage(page, 'Ends in a table', [
    [0, 'before'],
    [0, PEOPLE],
  ])
  await openPageByTitle(page, 'Ends in a table')
  const row = page.locator(`[data-testid="sortable-block"][data-block-id="${ids[1]}"]`)
  await clickInto(page, cell(row, 'Ben'))
  await clickInto(page, cell(row, 'Ben'))
  await page.keyboard.press('ArrowDown')
  await page.keyboard.type('```js ')
  await page.keyboard.type('x')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.type('under')
  await blurEditors(page)
  await expect
    .poll(() => backendTexts(page, pageId))
    .toEqual(['before', PEOPLE, '```js\nx\n```', 'under'])
})

test.describe('code at rest @editor', () => {
  test('a long line of code wraps, so its end shows', async ({ page }) => {
    await waitForBoot(page)
    const { row } = await open(page, 'Blocks', `\`\`\`js\nlet a = '${'x'.repeat(300)}'\n\`\`\``)
    const cut = await row.evaluate((el) => {
      const range = document.createRange()
      range.selectNodeContents(el.querySelector('pre') as Node)
      return range.getBoundingClientRect().right - el.getBoundingClientRect().right
    })
    expect(cut).toBeLessThanOrEqual(0)
    // Copy takes its place beside the code, not over it.
    await row.hover()
    const copy = await row.getByRole('button', { name: 'Copy code', exact: true }).boundingBox()
    const textEnd = await row.evaluate((el) => {
      const range = document.createRange()
      range.selectNodeContents(el.querySelector('pre code') as Node)
      return Math.max(...Array.from(range.getClientRects(), (rect) => rect.right))
    })
    expect(copy?.x).toBeGreaterThanOrEqual(textEnd)
  })
})

const { defaultBrowserType: _, ...PIXEL_7 } = devices['Pixel 7']
for (const mode of MODES) {
  test.describe(`a table on a phone in ${mode} mode @editor @pages @mobile`, () => {
    test.use(PIXEL_7)

    test('nothing lies over the table, and a tap in the last row lands in its cell', async ({
      page,
    }) => {
      await waitForBoot(page)
      const { ids } = await seedPage(page, 'Phone table', [
        [0, PEOPLE],
        [0, 'after'],
      ])
      const id = ids[0] as string
      await openPageMobile(page, 'Phone table')
      if (mode === 'Page') {
        await page.getByRole('button', { name: 'Page actions', exact: true }).tap()
        await page.getByRole('menuitem', { name: 'Edit as page', exact: true }).tap()
      }
      const row = page.locator(
        mode === 'Page'
          ? `${PAGE_EDITOR} [data-page-block-id="${id}"]`
          : `[data-testid="sortable-block"][data-block-id="${id}"]`,
      )
      await cell(row, 'Ana').tap()
      await expect(page.locator('.ProseMirror-focused')).toBeVisible()
      await caretSettled(page)
      await expect(page.getByRole('button', { name: 'Table', exact: true })).toHaveCount(1)
      await expect(page.getByTestId('table-handles')).toHaveCount(0)
      await cell(row, 'Ben').tap()
      await caretSettled(page)
      await page.keyboard.type('Z')
      await expect(row.locator('tr')).toHaveCount(3)
      await expect(cell(row, 'BenZ|ZBen|BZen|BeZn')).toBeVisible()
    })
  })
}
