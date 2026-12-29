// @real-backend
import { readFileSync } from 'node:fs'
import path from 'node:path'

import type { Page } from '@playwright/test'

import { blurEditors, expect, focusBlockById, test, waitForBoot } from './helpers'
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
        const pasted = [TABLE.replace('Buy  now', `Buy ${becomes} now`)]
        await copyFrom(page, text, html)
        await page.keyboard.press('Control+v')
        await expect.poll(() => backendTexts(page, pageId)).toEqual(pasted)
      })
    }
  }
})
