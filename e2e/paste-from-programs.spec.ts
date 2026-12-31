// @real-backend
import { readFileSync } from 'node:fs'
import path from 'node:path'

import type { Page } from '@playwright/test'

import {
  blurEditors,
  expect,
  focusBlockById,
  ipc,
  pageTitle,
  passUndoGroupWindow,
  selectEditorRange,
  test,
  waitForBoot,
} from './helpers'
import {
  backendTexts,
  caret,
  openInPageMode,
  openPageByTitle,
  PAGE_EDITOR,
  seedPage,
} from './page-mode'

/**
 * What other programs put on the clipboard, pasted by the key in both editors and read back from
 * the backend (#8033). Their HTML is `src/editor/__tests__/clipboard-html/`.
 */

const program = (name: string): string =>
  readFileSync(
    path.join(import.meta.dirname, `../src/editor/__tests__/clipboard-html/${name}.html`),
    'utf8',
  )

/** A green square, 40 by 40. */
const PICTURE =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACgAAAAoCAIAAAADnC86AAAAMElEQVR42u3NQQkAAAgEsCtiD5OZ3xKCn8H+S0+9iFgsFovFYrFYLBaLxWKxWHxnASGb9P0CWsCZAAAAAElFTkSuQmCC'

/** Copy `text`, and `html` beside it when given, as another program does: byte for byte. */
async function copyFrom(page: Page, text: string, html?: string): Promise<void> {
  await page.evaluate(
    ({ plain, markup }) => {
      document.addEventListener(
        'copy',
        (e) => {
          e.preventDefault()
          e.stopImmediatePropagation()
          e.clipboardData?.setData('text/plain', plain)
          if (markup !== undefined) e.clipboardData?.setData('text/html', markup)
        },
        { capture: true, once: true },
      )
      // oxlint-disable-next-line typescript/no-deprecated -- the one way to put HTML on the clipboard as it is, unsanitized
      document.execCommand('copy')
    },
    { plain: text, markup: html },
  )
}

/** Put the caret after the words `before` of the editor `root`. */
async function caretAfter(page: Page, root: string, before: string): Promise<void> {
  await page.locator(root).evaluate((dom, words) => {
    const texts = document.createTreeWalker(dom, NodeFilter.SHOW_TEXT)
    while (texts.nextNode() && !texts.currentNode.textContent?.includes(words));
    const { editor } = dom as unknown as {
      editor: {
        view: { posAtDOM: (node: Node, offset: number) => number }
        commands: { setTextSelection: (at: number) => boolean }
      }
    }
    const at = (texts.currentNode.textContent as string).indexOf(words) + words.length
    editor.commands.setTextSelection(editor.view.posAtDOM(texts.currentNode, at))
  }, before)
}

/** A page of the one line `text`, open in `mode` with the caret after its words `before`. */
async function writeAfter(
  page: Page,
  mode: 'block' | 'page',
  text: string,
  before: string,
): Promise<string> {
  const title = `Pasted in ${mode} mode`
  const { pageId, ids } = await seedPage(page, title, [[0, text]])
  if (mode === 'page') {
    await openInPageMode(page, title, 1)
    await caret(page, 0, 0)
  } else {
    await openPageByTitle(page, title)
    await focusBlockById(page, ids[0] as string)
  }
  const root = mode === 'page' ? PAGE_EDITOR : '[data-testid="block-editor"] [contenteditable]'
  if (before !== '') await caretAfter(page, root, before)
  return pageId
}

const CODE = 'def add(a, b):\n    # sum\n    total = a + b\n\n    return total'
const FENCED = `\`\`\`\n${CODE}\n\`\`\``
const LINE = 'Buy  for the weekend'
const TABLE = '| Food | Day |\n| --- | --- |\n| Buy  now | Monday |'

const PASTES: Array<{
  what: string
  into: string
  after: string
  text: string
  html?: string
  key?: string
  becomes: string[]
}> = [
  {
    what: 'two addresses on two lines',
    into: '',
    after: '',
    text: 'https://news.example/one\nhttps://news.example/two',
    becomes: ['https://news.example/one\nhttps://news.example/two'],
  },
  {
    what: 'an address with words after it',
    into: '',
    after: '',
    text: 'https://news.example/one look at this',
    becomes: ['https://news.example/one look at this'],
  },
  {
    what: 'an address with its line break',
    into: 'See ',
    after: 'See ',
    text: 'https://news.example/one\n',
    becomes: ['See https://news.example/one'],
  },
  {
    what: 'lines with Windows paths',
    into: '',
    after: '',
    text: 'C:\\.ssh\\.a\nD:\\.b',
    becomes: ['C:\\\\.ssh\\\\.a\nD:\\\\.b'],
  },
  ...['vscode', 'jetbrains'].map((name) => ({
    what: `code from ${name}`,
    into: '',
    after: '',
    text: CODE,
    html: program(name),
    becomes: [FENCED],
  })),
  ...['excel-cell', 'libreoffice-cell'].map((name) => ({
    what: `a cell from ${name}`,
    into: LINE,
    after: 'Buy ',
    text: 'Bread | rolls\r\n',
    html: program(name),
    becomes: ['Buy Bread | rolls for the weekend'],
  })),
  {
    what: 'a line of a terminal with its line break',
    into: 'Type  first',
    after: 'Type ',
    text: 'npm run dev\n',
    becomes: ['Type npm run dev first'],
  },
  {
    what: 'a line with its line break, as plain text',
    into: 'Type  first',
    after: 'Type ',
    text: 'npm run **dev**\r\n',
    key: 'Control+Shift+v',
    becomes: ['Type npm run \\*\\*dev\\*\\* first'],
  },
  {
    what: 'a mail with an emoji',
    into: '',
    after: '',
    text: 'Ship it 🚀 today',
    html: program('gmail'),
    becomes: ['Ship it 🚀 today'],
  },
  {
    what: 'a chat message with emoji and code',
    into: '',
    after: '',
    text: `Ship it :rocket: today :partyparrot:\n${CODE}`,
    html: program('slack'),
    becomes: ['Ship it 🚀 today :partyparrot:', FENCED],
  },
]

/** A row is one line of Markdown, so a cell's lines are joined by spaces. */
const CODE_IN_A_CELL = CODE.replaceAll('\n', ' ')
const ADDRESSES_IN_A_CELL = 'https://news.example/one https://news.example/two'

/** What goes into a table's cell, between `Buy ` and ` now`. */
const CELL_PASTES: Array<{ what: string; text: string; html?: string; becomes: string }> = [
  {
    what: 'a cell of a spreadsheet',
    text: 'Bread\r\n',
    html: program('excel-cell').replace(' | rolls', ''),
    becomes: 'Bread',
  },
  { what: 'a line with its line break', text: 'npm run dev\n', becomes: 'npm run dev' },
  {
    what: 'a mail with an emoji',
    text: 'Ship it 🚀 today',
    html: program('gmail'),
    becomes: 'Ship it 🚀 today',
  },
  {
    what: 'two addresses',
    text: 'https://news.example/one\nhttps://news.example/two',
    becomes: ADDRESSES_IN_A_CELL,
  },
  { what: 'code from vscode', text: CODE, html: program('vscode'), becomes: CODE_IN_A_CELL },
  {
    what: 'code from a web page',
    text: CODE,
    html: `<p>Then:</p><pre>${CODE}</pre>`,
    becomes: CODE_IN_A_CELL,
  },
  {
    what: 'a list from a web page',
    text: 'apples\npears',
    html: '<ul><li>apples</li><li>pears</li></ul>',
    becomes: 'apples pears',
  },
]

test.beforeEach(async ({ page }) => {
  await waitForBoot(page)
})

test.describe('What other programs copy pastes as what it was (#8033) @editor @pages', () => {
  for (const mode of ['block', 'page'] as const) {
    for (const { what, into, after, text, html, key = 'Control+v', becomes } of PASTES) {
      test(`${what}, in ${mode} mode`, async ({ page }) => {
        const pageId = await writeAfter(page, mode, into, after)
        await copyFrom(page, text, html)
        await page.keyboard.press(key)
        await expect.poll(() => backendTexts(page, pageId)).toEqual(becomes)
        await blurEditors(page)
        await expect.poll(() => backendTexts(page, pageId)).toEqual(becomes)
        const addresses = becomes.join('\n').match(/https:\S+/g) ?? []
        await expect(page.locator('.external-link')).toHaveText(addresses)
      })
    }

    for (const { what, text, html, becomes } of CELL_PASTES) {
      test(`${what} in a table’s cell, in ${mode} mode`, async ({ page }) => {
        const pageId = await writeAfter(page, mode, TABLE, 'Buy ')
        const pasted = [TABLE.replace('Buy  now', `Buy ${becomes} now`).replace(/ +/g, ' ')]
        await copyFrom(page, text, html)
        await page.keyboard.press('Control+v')
        // Page mode leaves blank lines out.
        await expect
          .poll(async () =>
            (await backendTexts(page, pageId)).map((row) => row.replace(/ +/g, ' ')),
          )
          .toEqual(pasted)
      })
    }
  }

  for (const mode of ['block', 'page'] as const)
    test(`a cell that Excel copied with its picture is its text, in ${mode} mode`, async ({
      page,
    }) => {
      const pageId = await writeAfter(page, mode, LINE, 'Buy ')
      const editor = page.locator(
        mode === 'page' ? PAGE_EDITOR : '[data-testid="block-editor"] .ProseMirror',
      )
      await editor.evaluate(
        async (el, [html, picture]) => {
          const clipboardData = new DataTransfer()
          clipboardData.setData('text/plain', 'Bread | rolls\r\n')
          clipboardData.setData('text/html', html as string)
          const blob = await (await fetch(picture as string)).blob()
          clipboardData.items.add(new File([blob], 'image.png', { type: 'image/png' }))
          el.dispatchEvent(
            new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }),
          )
        },
        [program('excel-cell'), PICTURE],
      )
      await expect
        .poll(() => backendTexts(page, pageId))
        .toEqual(['Buy Bread | rolls for the weekend'])
      await expect(page.locator('main img')).toHaveCount(0)
    })

  test('cells and lines in a page’s title are one line of it', async ({ page }) => {
    const pageId = await writeAfter(page, 'block', 'text', '')
    await blurEditors(page)
    const title = pageTitle(page)
    await copyFrom(
      page,
      'Bread\t2\r\nMilk\t1\r\n',
      '<table><tr><td>Bread</td><td>2</td></tr></table>',
    )
    await title.click()
    await page.keyboard.press('End')
    await page.keyboard.press('Space')
    await page.keyboard.press('Control+v')
    await expect(title).toHaveText('Pasted in block mode Bread 2 Milk 1')
    await expect(title.locator('*')).toHaveCount(0)
    await title.blur()
    await expect
      .poll(
        async () =>
          (await ipc<{ content: string }>(page, 'get_block', { blockId: pageId })).content,
      )
      .toBe('Pasted in block mode Bread 2 Milk 1')
  })
})

for (const mode of ['block', 'page'] as const) {
  test(`in ${mode} mode, a paste of HTML stays when the page is left while the program still loads @editor`, async ({
    page,
  }) => {
    const { pageId: otherId } = await seedPage(page, 'Another page', [[0, 'elsewhere']])
    const pageId = await writeAfter(page, mode, 'Note: ', 'Note: ')
    // From here, no part of the program that is not there yet arrives.
    const held: Array<() => void> = []
    await page.route('**/*.js', async (route) => {
      await new Promise<void>((resolve) => held.push(resolve))
      await route.continue()
    })
    await copyFrom(page, 'big news', '<p><b>big</b> news</p>')

    await page.keyboard.press('Control+v')
    await openPageByTitle(page, 'Another page')
    for (const release of held) release()

    await expect.poll(() => backendTexts(page, pageId)).toEqual(['Note: **big** news'])
    expect(await backendTexts(page, otherId)).toEqual(['elsewhere'])
  })
}

/** Where `word` is shown in the page: its left edge, its middle and its line's height. */
const placeOf = (page: Page, word: string): Promise<{ left: number; middle: number; y: number }> =>
  page.locator('main').evaluate((main, text) => {
    const texts = document.createTreeWalker(main, NodeFilter.SHOW_TEXT)
    while (texts.nextNode() && !texts.currentNode.textContent?.includes(text));
    const at = texts.currentNode.textContent?.indexOf(text) ?? 0
    const range = document.createRange()
    range.setStart(texts.currentNode, at)
    range.setEnd(texts.currentNode, at + text.length)
    const { x, y, width, height } = range.getBoundingClientRect()
    return { left: x + 1, middle: x + width / 2, y: y + height / 2 }
  }, word)

/** Drag what is at `from` and let go before `word`. */
async function dragBefore(page: Page, from: { x: number; y: number }, word: string): Promise<void> {
  const to = await placeOf(page, word)
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(to.left, to.y, { steps: 5 })
  // The bar of the words dragged goes as the drag begins, and lies over the line below until then.
  await expect(page.locator('.selection-bubble-menu')).toBeHidden()
  await page.mouse.move(to.left, to.y + 1)
  await page.mouse.up()
}

/** Something to drag at the window's bottom left: outside the editor, it is another window to it. */
const addDragSource = (page: Page, html: string, text: string): Promise<void> =>
  page.evaluate(
    (forms) => {
      const source = Object.assign(document.createElement('div'), { draggable: true })
      source.style.cssText = 'position:fixed;inset:auto auto 0 0;width:40px;height:40px;z-index:99'
      source.addEventListener('dragstart', ({ dataTransfer }) => {
        for (const [type, data] of forms) dataTransfer?.setData(type as string, data as string)
      })
      document.body.append(source)
    },
    [
      ['text/html', html],
      ['text/plain', text],
    ],
  )

test.describe('Text dragged into a page is pasted where it is let go (#8047) @editor @pages', () => {
  for (const mode of ['block', 'page'] as const)
    test(`from another window, with its link, in ${mode} mode`, async ({ page }) => {
      const pageId = await writeAfter(page, mode, 'Read this today', 'Read ')
      if (mode === 'block') await blurEditors(page)
      await addDragSource(page, '<a href="https://a.example/">the news</a>', 'the news')
      const { height } = page.viewportSize() ?? { height: 0 }

      await dragBefore(page, { x: 20, y: height - 20 }, 'this')

      const link = '[the news](https://a.example/)'
      await expect.poll(() => backendTexts(page, pageId)).toEqual([`Read ${link}this today`])
      await page.keyboard.type(' and ')
      await expect.poll(() => backendTexts(page, pageId)).toEqual([`Read ${link} and this today`])
    })

  for (const [what, content] of [
    ['a divider', '---'],
    ['a formula', '$$\nx^2\n$$'],
  ] as const)
    test(`on ${what}, which stays`, async ({ page }) => {
      const { pageId, ids } = await seedPage(page, `Dropped on ${what}`, [
        [0, content],
        [0, 'after'],
      ])
      await openPageByTitle(page, `Dropped on ${what}`)
      await addDragSource(page, '', 'dropped\n\ntoo')

      await page
        .locator('[draggable="true"]:not(main *)')
        .last()
        .dragTo(page.locator(`[data-testid="block-static"][data-block-id="${ids[0]}"]`))
      await blurEditors(page)

      await expect
        .poll(() => backendTexts(page, pageId))
        .toEqual([content, 'dropped', 'too', 'after'])
    })

  test('on a line of a page whose editor is still loading', async ({ page }) => {
    let load = () => {}
    const held = new Promise<void>((resolve) => (load = resolve))
    await page.route(/\/RovingEditorHost\b.*\.(js|tsx)/, async (route) => {
      await held
      await route.continue()
    })
    await waitForBoot(page)
    const { pageId } = await seedPage(page, 'Dropped early', [[0, 'Read this today']])
    await openPageByTitle(page, 'Dropped early')
    await expect(page.getByTestId('block-static')).toHaveText('Read this today')
    await addDragSource(page, '', 'only ')
    const { height } = page.viewportSize() ?? { height: 0 }

    await dragBefore(page, { x: 20, y: height - 20 }, 'this')
    await dragBefore(page, { x: 20, y: height - 20 }, 'this')
    load()

    await expect.poll(() => backendTexts(page, pageId)).toEqual(['Read only only this today'])
  })

  test('a word dragged out of the line being written moves to the line at rest', async ({
    page,
  }) => {
    const { pageId, ids } = await seedPage(page, 'A word moved', [
      [0, 'buy bread today'],
      [0, 'and butter'],
    ])
    await openPageByTitle(page, 'A word moved')
    await focusBlockById(page, ids[0] as string)
    await selectEditorRange(page, 'buy '.length, 'buy bread '.length)
    const { middle, y } = await placeOf(page, 'bread')

    await dragBefore(page, { x: middle, y }, 'butter')

    await expect.poll(() => backendTexts(page, pageId)).toEqual(['buy today', 'and bread butter'])

    await page.keyboard.press('Control+z')
    await expect.poll(() => backendTexts(page, pageId)).toEqual(['buy bread today', 'and butter'])
    await page.keyboard.press('Control+y')
    await expect.poll(() => backendTexts(page, pageId)).toEqual(['buy today', 'and bread butter'])
  })

  test('a word dragged out of a line just typed in: one undo takes back the move alone', async ({
    page,
  }) => {
    const { pageId, ids } = await seedPage(page, 'A typed word moved', [
      [0, 'buy bread'],
      [0, 'and butter'],
    ])
    await openPageByTitle(page, 'A typed word moved')
    await focusBlockById(page, ids[0] as string)
    await page.keyboard.press('End')
    await page.keyboard.type(' today')
    await expect.poll(() => backendTexts(page, pageId)).toEqual(['buy bread today', 'and butter'])
    await passUndoGroupWindow()
    await selectEditorRange(page, 'buy '.length, 'buy bread '.length)
    const { middle, y } = await placeOf(page, 'bread')
    await dragBefore(page, { x: middle, y }, 'butter')
    await expect.poll(() => backendTexts(page, pageId)).toEqual(['buy today', 'and bread butter'])

    await page.keyboard.press('Control+z')
    await expect.poll(() => backendTexts(page, pageId)).toEqual(['buy bread today', 'and butter'])
    await page.keyboard.press('Control+z')
    await expect.poll(() => backendTexts(page, pageId)).toEqual(['buy bread', 'and butter'])
  })
})

test('the pictures Word leaves out of a paste below a selected line are told of @editor', async ({
  page,
}) => {
  const { pageId, ids } = await seedPage(page, 'From Word', [[0, 'the line']])
  await openPageByTitle(page, 'From Word')
  await focusBlockById(page, ids[0] as string)
  await copyFrom(
    page,
    'Bread\r\n',
    '<p class=MsoNormal>Bread<img width=40 height=40 src="file:///C:/Temp/image001.png"></p>',
  )
  // The first Escape leaves the text with its line selected.
  await page.keyboard.press('Escape')
  await page.keyboard.press('Control+v')

  await expect.poll(() => backendTexts(page, pageId)).toEqual(['the line', 'Bread'])
  await expect(page.getByText('The pictures in this text could not be pasted.')).toBeVisible()
})

for (const mode of ['block', 'page'] as const)
  test(`lines pasted into an empty task are a task each, in ${mode} mode @editor @pages`, async ({
    page,
  }) => {
    const title = `Shopping in ${mode} mode`
    const { pageId, ids } = await seedPage(page, title, [[0, '']])
    await ipc(page, 'set_todo_state', { blockId: ids[0], state: 'TODO' })
    if (mode === 'page') {
      await openInPageMode(page, title, 1)
      await caret(page, 0, 0)
    } else {
      await openPageByTitle(page, title)
      await focusBlockById(page, ids[0] as string)
    }
    await copyFrom(page, 'milk\neggs\nbread')

    await page.keyboard.press('Control+v')
    // Page mode makes a line its task once the caret leaves it, which is in the last.
    const last = expect.stringContaining('bread')
    await expect.poll(() => backendTexts(page, pageId)).toEqual(['milk', 'eggs', last])
    if (mode === 'page') await caret(page, 0, 0)

    await expect.poll(() => backendTexts(page, pageId)).toEqual(['milk', 'eggs', 'bread'])
    await expect(page.locator('main [data-testid^="task-checkbox"]')).toHaveCount(3)
  })

test('a picture dropped on a line at rest is attached to it and shows under it @attachments @editor', async ({
  page,
}) => {
  const { ids } = await seedPage(page, 'Dropped on', [
    [0, 'the line'],
    [0, 'the other'],
  ])
  await openPageByTitle(page, 'Dropped on')
  await focusBlockById(page, ids[1] as string)
  const line = page.locator(`[data-testid="block-static"][data-block-id="${ids[0]}"]`)

  const drag = (type: string) =>
    line.evaluate(
      async (el, [name, picture]) => {
        const dataTransfer = new DataTransfer()
        const blob = await (await fetch(picture as string)).blob()
        dataTransfer.items.add(new File([blob], 'leaf.png', { type: 'image/png' }))
        el.dispatchEvent(
          new DragEvent(name as string, { dataTransfer, bubbles: true, cancelable: true }),
        )
      },
      [type, PICTURE],
    )
  await drag('dragover')
  const ring = page.locator('.ring-2', { has: line })
  await expect(ring).toBeVisible()
  await drag('drop')

  await expect(ring).toHaveCount(0)
  await expect(page.getByRole('img', { name: 'leaf.png' })).toBeVisible()
  const rows = await ipc<Array<{ filename: string }>>(page, 'list_attachments', { blockId: ids[0] })
  expect(rows.map((row) => row.filename)).toEqual(['leaf.png'])
})
