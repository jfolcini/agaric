// @real-backend
import type { Locator, Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  activeMenu,
  answerHeld,
  blurEditors,
  caretSettled,
  expect,
  focusBlockById,
  holdAnswer,
  ipc,
  openPage,
  outlastUndoGroup,
  selectedCheckboxes,
  selectEditorRange,
  switchToSpace,
  test,
  waitForBoot,
} from './helpers'
import {
  backendBlocks,
  caret,
  openInPageMode,
  openPageByTitle,
  PAGE_EDITOR,
  seedPage,
  shownBlocks,
} from './page-mode'

/**
 * Where a paste lands, what it brings, and what a cut brings back (#7964 rows 6, 7, 8 and 11):
 * real keys on the browser's own clipboard, read back from the backend.
 */

const LIST_HTML =
  '<ul><li>Food<ol><li>Bread</li></ol></li><li>a <b>big</b> <a href="https://example.com/">tent</a> too</li></ul>'
const LIST_TEXT = 'Food\nBread\na big tent too'
const LIST = [
  [0, 'Food'],
  [1, 'Bread'],
  [0, 'a **big** [tent](https://example.com/) too'],
]

/** Put `text`, and `html` beside it when given, on the clipboard, as another app's copy does. */
async function copyElsewhere(page: Page, text: string, html?: string): Promise<void> {
  await page.evaluate(
    async ({ text: plain, html: markup }) => {
      const as = (type: string, value: string) => ({ [type]: new Blob([value], { type }) })
      await navigator.clipboard.write([
        new ClipboardItem({
          ...as('text/plain', plain),
          ...(markup !== undefined && as('text/html', markup)),
        }),
      ])
    },
    { text, html },
  )
}

/** The page's blocks as the backend holds them: depth and text. */
const stored = async (page: Page, pageId: string): Promise<Array<[number, string]>> =>
  (await backendBlocks(page, pageId)).map(({ depth, text }) => [depth, text])

const storedIds = async (page: Page, pageId: string): Promise<string[]> =>
  (await backendBlocks(page, pageId)).map(({ id }) => id)

/** Page mode shows, and the backend holds, exactly `blocks`: id, depth and text. */
async function expectInPageMode(
  page: Page,
  pageId: string,
  blocks: ReadonlyArray<readonly [string, number, string]>,
): Promise<void> {
  const held = async () => (await backendBlocks(page, pageId)).map((b) => [b.id, b.depth, b.text])
  await expect.poll(held).toEqual(blocks)
  await expect
    .poll(async () => (await shownBlocks(page)).map((b) => b.id))
    .toEqual(blocks.map(([id]) => id))
}

/** The page's block ids once page mode shows `count` blocks and the backend holds the same. */
async function settledIds(page: Page, pageId: string, count: number): Promise<string[]> {
  let ids: string[] = []
  await expect(async () => {
    ids = await storedIds(page, pageId)
    expect(ids).toHaveLength(count)
    expect((await shownBlocks(page)).map((b) => b.id)).toEqual(ids)
  }).toPass({ intervals: [100] })
  return ids
}

async function listStyle(page: Page, blockId: string): Promise<string | null> {
  const rows = await ipc<Array<{ key: string; value_text: string | null }>>(
    page,
    'get_properties',
    { blockId },
  )
  return rows.find(({ key }) => key === 'listStyle')?.value_text ?? null
}

const row = (page: Page, id: string): Locator =>
  page.locator(`[data-testid="sortable-block"][data-block-id="${id}"]`)

/** Select the block `id` alone, no block being edited. */
async function selectBlock(page: Page, id: string): Promise<void> {
  await focusBlockById(page, id)
  await page.keyboard.press('Escape')
  await expectSelected(page, [id])
}

/** Exactly the blocks `ids` are selected, in that order down the page. */
async function expectSelected(page: Page, ids: readonly string[]): Promise<void> {
  await expect
    .poll(() =>
      selectedCheckboxes(page).evaluateAll((boxes) =>
        boxes.map((box) => box.closest('[data-block-id]')?.getAttribute('data-block-id')),
      ),
    )
    .toEqual(ids)
}

/** Undo the page's last entry, no block being edited. */
async function undoOnPage(page: Page): Promise<void> {
  await blurEditors(page)
  await page.keyboard.press('Control+z')
}

test.beforeEach(async ({ page }) => {
  await waitForBoot(page)
})

test.describe('A paste lands where its content belongs (#7964) @editor', () => {
  for (const { where, at, above, below } of [
    { where: 'at the end of a line goes below it', at: 'Hello world'.length, above: 0, below: 1 },
    { where: 'at the start of a line goes above it', at: 0, above: 1, below: 0 },
    { where: 'inside a line goes below it, not into it', at: 5, above: 0, below: 1 },
  ]) {
    test(`a web page's list pasted ${where}, the caret at its end`, async ({ page }) => {
      const line: [number, string] = [0, 'Hello world']
      const { pageId, ids } = await seedPage(page, 'List pasted', [line, [0, 'next']])
      await openPage(page, 'List pasted')
      await focusBlockById(page, ids[0] as string)
      await selectEditorRange(page, at, at)
      await copyElsewhere(page, LIST_TEXT, LIST_HTML)

      await page.keyboard.press('Control+v')

      const pasted = [...(above ? LIST : []), line, ...(below ? LIST : []), [0, 'next']]
      await expect.poll(() => stored(page, pageId)).toEqual(pasted)
      const editor = page.locator('[data-testid="block-editor"] [contenteditable="true"]')
      await expect(editor).toContainText('a big tent too')
      await page.keyboard.type('!')
      await expect(editor).toContainText('a big tent too!')
      const [food, bread] = (await storedIds(page, pageId)).slice(below)
      expect(await listStyle(page, food as string)).toBe('bullet')
      expect(await listStyle(page, bread as string)).toBe('ordered')

      await blurEditors(page)
      await openPage(page, 'Getting Started')
      await openPage(page, 'List pasted')
      await expect(row(page, ids[0] as string)).toHaveText('Hello world')
    })
  }

  test('paragraphs pasted inside a line split it there, and one undo takes them back', async ({
    page,
  }) => {
    const { pageId, ids } = await seedPage(page, 'Paragraphs pasted', [[0, 'Hello world']])
    await openPage(page, 'Paragraphs pasted')
    await focusBlockById(page, ids[0] as string)
    await selectEditorRange(page, 'Hello '.length, 'Hello '.length)
    await copyElsewhere(page, 'one\ntwo', '<p>one</p><p><i>two</i> </p>')

    await page.keyboard.press('Control+v')

    await expect
      .poll(() => stored(page, pageId))
      .toEqual([
        [0, 'Hello one'],
        [0, '*two*world'],
      ])
    await undoOnPage(page)
    await expect.poll(() => stored(page, pageId)).toEqual([[0, 'Hello world']])
  })

  test('one list line is never glued into a line with its marker', async ({ page }) => {
    const { pageId, ids } = await seedPage(page, 'List lines pasted', [
      [0, 'shopping'],
      [0, 'call Ana'],
    ])
    await openPage(page, 'List lines pasted')
    await focusBlockById(page, ids[0] as string)
    await copyElsewhere(page, '3. milk')
    await page.keyboard.press('Control+v')
    await expect.poll(() => stored(page, pageId)).toHaveLength(3)
    await focusBlockById(page, ids[1] as string)
    await copyElsewhere(page, '- [ ] and Bo')
    await page.keyboard.press('Control+v')

    await expect
      .poll(() => stored(page, pageId))
      .toEqual([
        [0, 'shopping'],
        [0, 'milk'],
        [0, 'call Ana'],
        [0, 'and Bo'],
      ])
    const task = (await storedIds(page, pageId))[3] as string
    const { todo_state } = await ipc<{ todo_state: string }>(page, 'get_block', { blockId: task })
    expect(todo_state).toBe('TODO')
  })

  for (const mode of ['blocks', 'page'] as const) {
    test(`the same nested list again goes after the last one, not into it, in ${mode} mode`, async ({
      page,
    }) => {
      const title = `Pasted thrice in ${mode}`
      const { pageId, ids } = await seedPage(page, title, [[0, 'line']])
      if (mode === 'page') {
        await openInPageMode(page, title, 1)
        await caret(page, 0, 'end')
      } else {
        await openPage(page, title)
        await focusBlockById(page, ids[0] as string)
      }
      const list = [
        [0, 'Food'],
        [1, 'Bread'],
      ]
      await copyElsewhere(page, 'Food\nBread', '<ul><li>Food<ul><li>Bread</li></ul></li></ul>')

      const pasted: Array<(string | number)[]> = [[0, 'line']]
      for (let time = 0; time < 3; time += 1) {
        await page.keyboard.press('Control+v')
        pasted.push(...list)
        await expect.poll(() => stored(page, pageId)).toEqual(pasted)
        await page.keyboard.type('!')
        await page.keyboard.press('Backspace')
        await outlastUndoGroup()
      }
    })
  }

  for (const mode of ['blocks', 'page'] as const) {
    test(`what is typed right after a paste goes after it, in ${mode} mode`, async ({ page }) => {
      const title = `Typed on in ${mode}`
      const { pageId, ids } = await seedPage(page, title, [[0, 'line']])
      if (mode === 'page') {
        await openInPageMode(page, title, 1)
        await caret(page, 0, 'end')
      } else {
        await openPage(page, title)
        await focusBlockById(page, ids[0] as string)
      }
      await copyElsewhere(page, ' of text', '<p> of <b>text</b></p>')
      await page.keyboard.press('Control+v')
      await page.keyboard.type(', one')
      await expect
        .poll(() => stored(page, pageId))
        .toEqual([[0, expect.stringMatching(/^line ?of \*\*text(\*\*, one|, one\*\*)$/)]])

      // A page's name is looked up in the backend, by page mode too.
      await copyElsewhere(page, '- [[Food]]\n  - Bread')
      await holdAnswer(page, 'paste_blocks')
      await page.keyboard.press('Control+v')
      await expect.poll(async () => (await stored(page, pageId)).length).toBe(3)
      await page.keyboard.type(' and')
      await page.keyboard.press('Enter')
      await page.keyboard.type('more')
      await answerHeld(page)
      await expect
        .poll(async () => (await stored(page, pageId)).slice(2))
        .toEqual([
          [1, 'Bread and'],
          [1, 'more'],
        ])
    })
  }

  for (const mode of ['blocks', 'page'] as const) {
    for (const [then, act, [line, last, below]] of [
      [
        'an Enter and a double click',
        async (page: Page) => {
          await page.keyboard.press('Enter')
          await page.keyboard.type('def')
          await page.getByText('below', { exact: true }).dblclick({ position: { x: 10, y: 10 } })
          await caretSettled(page)
          await page.keyboard.type('new')
        },
        ['line', 'Breadabc def', 'new'],
      ],
      [
        'a click',
        (page: Page) => page.getByText('below', { exact: true }).click(),
        ['line', 'Breadabc', 'below'],
      ],
      [
        'a click in the same line',
        (page: Page) =>
          page.getByText('line', { exact: true }).click({ position: { x: 5, y: 10 } }),
        ['line', 'Breadabc', 'below'],
      ],
      [
        'an arrow',
        async (page: Page) => {
          await page.keyboard.press('ArrowDown')
          await caretSettled(page)
          await page.keyboard.press('End')
          await page.keyboard.type('X')
        },
        ['line', 'Breadabc', 'belowX'],
      ],
      [
        'a search',
        async (page: Page) => {
          await page.keyboard.press('Control+f')
          await page.getByRole('toolbar', { name: /find/i }).getByRole('textbox').fill('low')
        },
        ['lineabc', 'Bread', 'below'],
      ],
    ] as const) {
      test(`letters typed right after a paste outlive ${then}, in ${mode} mode`, async ({
        page,
      }) => {
        const title = `Typed and left by ${then} in ${mode}`
        const { pageId, ids } = await seedPage(page, title, [
          [0, 'line'],
          [0, 'below'],
        ])
        if (mode === 'page') {
          await openInPageMode(page, title, 2)
          await caret(page, 0, 'end')
        } else {
          await openPage(page, title)
          await focusBlockById(page, ids[0] as string)
        }
        await copyElsewhere(page, '- [[Food]]\n- Bread')
        await holdAnswer(page, 'paste_blocks')
        await page.keyboard.press('Control+v')
        await expect.poll(async () => (await stored(page, pageId)).length).toBe(4)
        await page.keyboard.type('abc')
        await act(page)
        await answerHeld(page)
        await expect
          .poll(async () => (await stored(page, pageId)).map(([, text]) => text))
          .toEqual([line, expect.stringContaining('[['), last, below])
      })
    }
  }

  for (const mode of ['blocks', 'page'] as const) {
    for (const leaves of [true, false]) {
      test(`letters typed right after a pasted divider go under it, ${leaves ? 'left' : 'stayed at'}, in ${mode} mode`, async ({
        page,
      }) => {
        const title = `Divider ${leaves ? 'left' : 'stayed at'} in ${mode}`
        const { pageId, ids } = await seedPage(page, title, [
          [0, 'line'],
          [0, 'below'],
        ])
        if (mode === 'page') {
          await openInPageMode(page, title, 2)
          await caret(page, 0, 'end')
        } else {
          await openPage(page, title)
          await focusBlockById(page, ids[0] as string)
        }
        const texts = async () => (await stored(page, pageId)).map(([, text]) => text)
        await copyElsewhere(page, '- one\n- ---')
        await holdAnswer(page, 'paste_blocks')
        await page.keyboard.press('Control+v')
        await expect.poll(async () => (await texts()).length).toBe(4)
        await page.keyboard.type('abc')
        if (leaves) await page.getByText('below', { exact: true }).click()
        await answerHeld(page)
        await expect(page.getByText('abc', { exact: true })).toBeVisible()
        await blurEditors(page)
        await expect
          .poll(async () => (await texts()).join('\n').split(/\n+/))
          .toEqual(['line', 'one', '---', 'abc', 'below'])
        if (mode === 'page' || !leaves) return
        // Written without an editor, and undone by itself.
        await page.keyboard.press('Control+z')
        await expect.poll(texts).toEqual(['line', 'one', '---', 'below'])
        await page.keyboard.press('Control+z')
        await expect.poll(texts).toEqual(['line', 'below'])
      })
    }
  }

  test('a paste and what is typed after it outlive the page closing before its save answered', async ({
    page,
  }) => {
    const { pageId } = await seedPage(page, 'Pasted and left', [
      [0, 'line'],
      [0, 'below'],
    ])
    await openInPageMode(page, 'Pasted and left', 2)
    await caret(page, 0, 'end')
    await copyElsewhere(page, '- [[Food]]\n- Bread')
    await holdAnswer(page, 'edit_block')
    await page.keyboard.type('Q')
    await page.keyboard.press('Control+v')
    await page.keyboard.type('abc')
    await openPage(page, 'Getting Started')
    await answerHeld(page)
    await expect
      .poll(async () => (await stored(page, pageId)).map(([, text]) => text))
      .toEqual(['lineQ', expect.stringContaining('[['), 'Breadabc', 'below'])
  })

  for (const mode of ['blocks', 'page'] as const) {
    test(`a list pasted again where its last block has moved goes below it, in ${mode} mode`, async ({
      page,
    }) => {
      const title = `Pasted, moved in ${mode}`
      const { pageId, ids } = await seedPage(page, title, [
        [0, 'line'],
        [0, 'mid'],
      ])
      if (mode === 'page') {
        await openInPageMode(page, title, 2)
        await caret(page, 0, 'end')
      } else {
        await openPage(page, title)
        await focusBlockById(page, ids[0] as string)
      }
      await copyElsewhere(page, 'Food\nBread', '<ul><li>Food<ul><li>Bread</li></ul></li></ul>')
      const food = [0, 'Food']
      await page.keyboard.press('Control+v')
      await expect
        .poll(() => stored(page, pageId))
        .toEqual([[0, 'line'], food, [1, 'Bread'], [0, 'mid']])

      // Stored before the page is read again, which is when the caret goes there.
      await expect(page.locator('[contenteditable="true"]:focus')).toContainText('Bread')
      await page.keyboard.press('Shift+Tab')
      await expect.poll(async () => (await stored(page, pageId))[2]).toEqual([0, 'Bread'])
      await page.keyboard.press('Control+Shift+ArrowDown')
      const moved = [[0, 'line'], food, [0, 'mid'], [0, 'Bread']]
      await expect.poll(() => stored(page, pageId)).toEqual(moved)
      await page.keyboard.press('Control+v')

      await expect.poll(() => stored(page, pageId)).toEqual([...moved, food, [1, 'Bread']])
    })
  }

  test('page mode lands a paste as the block editor does, and takes it back whole', async ({
    page,
  }) => {
    const { pageId } = await seedPage(page, 'Pasted in page mode', [
      [0, 'Hello world'],
      [0, 'next'],
    ])
    await openInPageMode(page, 'Pasted in page mode', 2)
    await caret(page, 0, 5)
    await copyElsewhere(page, LIST_TEXT, LIST_HTML)

    await page.keyboard.press('Control+v')

    await expect
      .poll(() => stored(page, pageId))
      .toEqual([[0, 'Hello world'], ...LIST, [0, 'next']])
    // Past the time in which an editor's own undo joins typing to what came before it.
    await outlastUndoGroup()
    await page.keyboard.type('!')
    await expect
      .poll(async () => (await stored(page, pageId))[3])
      .toEqual([0, 'a **big** [tent](https://example.com/) too!'])
    await page.keyboard.press('Control+z')
    await page.keyboard.press('Control+z')
    await expect
      .poll(() => stored(page, pageId))
      .toEqual([
        [0, 'Hello world'],
        [0, 'next'],
      ])
  })
})

test.describe('A copy made in Agaric pastes as what it is (#7964) @editor @pages', () => {
  /** Put `source` on the clipboard as our copy does: blocks end their last line, a piece of a block's text does not. */
  async function copyOurs(page: Page, source: string, text: string): Promise<void> {
    const encoded = Buffer.from(source).toString('base64')
    await copyElsewhere(page, text, `<div data-agaric-blocks="${encoded}">${text}</div>`)
  }

  for (const mode of ['blocks', 'page'] as const) {
    test(`words into the line, blocks below it or splitting it, in ${mode} mode`, async ({
      page,
    }) => {
      const title = `Copies of ours in ${mode}`
      const linked = await seedPage(page, `Linked from ${mode}`, [[0, 'x']])
      const { pageId, ids } = await seedPage(page, title, [
        [0, 'Hello world'],
        [0, 'Hello world'],
        [0, 'Hello world'],
      ])
      if (mode === 'page') await openInPageMode(page, title, 3)
      else await openPage(page, title)
      const paste = async (index: number, block: number): Promise<void> => {
        if (mode === 'page') {
          await settledIds(page, pageId, block === 3 ? 4 : 3)
          await caret(page, block, 'Hello '.length)
        } else {
          await focusBlockById(page, ids[index] as string)
          await selectEditorRange(page, 'Hello '.length, 'Hello '.length)
        }
        await page.keyboard.press('Control+v')
      }

      await copyOurs(page, `**big** [[${linked.pageId}]] `, 'big Linked ')
      await paste(0, 0)
      const words = [0, `Hello **big** [[${linked.pageId}]] world`]
      await expect
        .poll(() => stored(page, pageId))
        .toEqual([words, [0, 'Hello world'], [0, 'Hello world']])

      await copyOurs(page, 'one\n\ntwo\n', 'one\ntwo')
      await paste(1, 1)
      const split = [
        [0, 'Hello one'],
        [0, 'twoworld'],
      ]
      await expect.poll(() => stored(page, pageId)).toEqual([words, ...split, [0, 'Hello world']])

      await copyOurs(page, 'whole\n', 'whole')
      await paste(2, 3)
      await expect
        .poll(() => stored(page, pageId))
        .toEqual([words, ...split, [0, 'Hello world'], [0, 'whole']])
    })

    test(`plain words keep their spaces and their line break, in ${mode} mode`, async ({
      page,
    }) => {
      const title = `Plain words of ours in ${mode}`
      const { pageId, ids } = await seedPage(page, title, [
        [0, 'Hello world'],
        [0, 'Hello world'],
      ])
      const paste = async (block: number, source: string): Promise<void> => {
        if (mode === 'page') await caret(page, block, 'Hello '.length)
        else {
          await focusBlockById(page, ids[block] as string)
          await selectEditorRange(page, 'Hello '.length, 'Hello '.length)
        }
        await copyOurs(page, source, source)
        await page.keyboard.press('Control+v')
      }
      if (mode === 'page') await openInPageMode(page, title, 2)
      else await openPage(page, title)

      await paste(0, 'big ')
      await paste(1, 'big\nred ')
      if (mode === 'blocks') await blurEditors(page)

      await expect
        .poll(() => stored(page, pageId))
        .toEqual([
          [0, 'Hello big world'],
          [0, 'Hello big\nred world'],
        ])
    })
  }
})

test.describe('Page mode pastes what the block editor would @editor @pages @markdown', () => {
  /** Page mode shows, and the backend holds, `blocks`, after the page is left and opened again too. */
  async function expectKept(page: Page, title: string, pageId: string, blocks: unknown[]) {
    await expect.poll(() => stored(page, pageId)).toEqual(blocks)
    await openPageByTitle(page, 'Getting Started')
    await openPageByTitle(page, title)
    await expect(page.locator(`${PAGE_EDITOR} [data-page-block]`)).toHaveCount(blocks.length)
    expect(await stored(page, pageId)).toEqual(blocks)
  }

  test('plain nested blocks written as Edit as Markdown writes them are those blocks, nested as they were', async ({
    page,
  }) => {
    const outline: [number, string][] = [
      [0, 'Trip'],
      [1, 'Pack'],
      [2, 'Tent'],
    ]
    await seedPage(page, 'Plain outline', outline)
    const { pageId } = await seedPage(page, 'Outline pasted', [[0, 'line']])
    await openPage(page, 'Plain outline')
    await page.getByRole('button', { name: 'Page actions', exact: true }).click()
    await page.getByRole('menuitem', { name: 'Edit as Markdown', exact: true }).click()
    const buffer = page.getByTestId('page-source-editor')
    await expect(buffer).toBeFocused()
    await expect(buffer).toContainText('+ Tent')
    await page.keyboard.press('Control+a')
    await page.keyboard.press('Control+c')
    // As a text file gives them: the buffer's own copy holds HTML of its lines too.
    const text = await page.evaluate(() => navigator.clipboard.readText())
    await copyElsewhere(page, text)
    await page.keyboard.press('Escape')
    await expect(buffer).toBeHidden()
    await openInPageMode(page, 'Outline pasted', 1)
    await caret(page, 0, 'end')

    await page.keyboard.press('Control+v')

    const pasted = [[0, 'line'], ...outline]
    await expect.poll(() => stored(page, pageId)).toEqual(pasted)
    await outlastUndoGroup()
    await page.keyboard.press('Control+z')
    await expect.poll(() => stored(page, pageId)).toEqual([[0, 'line']])
    await page.keyboard.press('Control+Shift+z')
    await expectKept(page, 'Outline pasted', pageId, pasted)
  })

  test('copied blocks pasted into a list inside a block leave no empty line there', async ({
    page,
  }) => {
    const source = await seedPage(page, 'Blocks for a list', [
      [0, 'one'],
      [1, 'two'],
    ])
    const { pageId } = await seedPage(page, 'List in a block', [[0, '- item']])
    await openPage(page, 'Blocks for a list')
    await selectBlock(page, source.ids[0] as string)
    await page.keyboard.press('Control+c')
    await openInPageMode(page, 'List in a block', 1)
    await caret(page, 0, 2 + 'item'.length)

    await page.keyboard.press('Control+v')

    const pasted = [[0, '- item- one\n  \\  \\- two']]
    await expect.poll(() => stored(page, pageId)).toEqual(pasted)
    await outlastUndoGroup()
    await page.keyboard.press('Control+z')
    await expect.poll(() => stored(page, pageId)).toEqual([[0, '- item']])
    await page.keyboard.press('Control+Shift+z')
    await expectKept(page, 'List in a block', pageId, pasted)
  })
})

test.describe('Lines copied from Edit as Markdown paste as blocks @editor @pages @markdown', () => {
  const SOURCE: [number, string][] = [
    [0, '# Head'],
    [0, 'some **bold** text'],
    [0, 'Trip'],
    [1, 'Pack'],
  ]

  for (const mode of ['blocks', 'page'] as const) {
    test(`and front matter alone as its lines, in ${mode} mode`, async ({ page }) => {
      const from = `Buffer copied for ${mode}`
      const title = `Buffer pasted in ${mode}`
      await seedPage(page, from, SOURCE)
      const { pageId, ids } = await seedPage(page, title, [
        [0, 'line'],
        [0, 'see '],
      ])
      const goTo = async (block: number, blocks: number): Promise<void> => {
        if (mode === 'page') {
          await settledIds(page, pageId, blocks)
          await caret(page, block, 'end')
        } else {
          await focusBlockById(page, (await storedIds(page, pageId))[block] as string)
          await page.keyboard.press('End')
        }
      }
      await openPage(page, from)
      await page.getByRole('button', { name: 'Page actions', exact: true }).click()
      await page.getByRole('menuitem', { name: 'Edit as Markdown', exact: true }).click()
      const buffer = page.getByTestId('page-source-editor')
      await expect(buffer).toBeFocused()
      await expect(buffer).toContainText('Pack')
      await page.keyboard.press('Control+a')
      await page.keyboard.press('Control+c')
      await page.keyboard.press('Escape')
      await expect(buffer).toBeHidden()
      if (mode === 'page') await openInPageMode(page, title, ids.length)
      else await openPage(page, title)

      await goTo(0, 2)
      await page.keyboard.press('Control+v')
      const pasted = [[0, 'line'], ...SOURCE, [0, 'see ']]
      await expect.poll(() => stored(page, pageId)).toEqual(pasted)

      await goTo(5, 6)
      await copyElsewhere(page, '---\ntitle: x\n---\n')
      await page.keyboard.press('Control+v')
      if (mode === 'blocks') await blurEditors(page)
      const lines =
        mode === 'page'
          ? [
              [0, 'see ---'],
              [0, 'title: x'],
              [0, '\\---'],
            ]
          : [[0, 'see ---\ntitle: x\n\\---']]
      const kept = [[0, 'line'], ...SOURCE, ...lines]
      await expect.poll(() => stored(page, pageId)).toEqual(kept)

      await openPageByTitle(page, 'Getting Started')
      await openPageByTitle(page, title)
      const shown =
        mode === 'page' ? `${PAGE_EDITOR} [data-page-block]` : '[data-testid="sortable-block"]'
      await expect(page.locator(shown)).toHaveCount(kept.length)
      expect(await stored(page, pageId)).toEqual(kept)
    })
  }
})

test.describe('A paste on a selected block (#7964) @editor', () => {
  test("keeps a web page's formatting and nesting, selects what it brought, and pastes again after it", async ({
    page,
  }) => {
    const { pageId, ids } = await seedPage(page, 'Pasted on a block', [
      [0, 'first'],
      [1, 'under it'],
      [0, 'last'],
    ])
    await openPage(page, 'Pasted on a block')
    await selectBlock(page, ids[0] as string)
    await copyElsewhere(page, LIST_TEXT, LIST_HTML)

    await page.keyboard.press('Control+v')

    const once = [[0, 'first'], [1, 'under it'], ...LIST]
    await expect.poll(() => stored(page, pageId)).toEqual([...once, [0, 'last']])
    await expectSelected(page, (await storedIds(page, pageId)).slice(2, 5))

    await page.keyboard.press('Control+v')

    await expect.poll(() => stored(page, pageId)).toEqual([...once, ...LIST, [0, 'last']])
    const all = await storedIds(page, pageId)
    await expectSelected(page, all.slice(5, 8))
    await expect(row(page, all[7] as string)).toBeInViewport()
  })

  test('with nothing selected, goes to the end of the page, and one undo takes it back', async ({
    page,
  }) => {
    const { pageId, ids } = await seedPage(page, 'Pasted on a page', [[0, 'first']])
    await openPage(page, 'Pasted on a page')
    await focusBlockById(page, ids[0] as string)
    await blurEditors(page)
    await copyElsewhere(page, LIST_TEXT, LIST_HTML)

    await page.keyboard.press('Control+v')

    await expect.poll(() => stored(page, pageId)).toEqual([[0, 'first'], ...LIST])
    await expectSelected(page, (await storedIds(page, pageId)).slice(1))
    await page.getByRole('button', { name: 'Undo' }).last().click()
    await expect.poll(() => stored(page, pageId)).toEqual([[0, 'first']])
  })

  test("puts a file's front matter alone below it, as blocks", async ({ page }) => {
    const { pageId, ids } = await seedPage(page, 'Front matter on a block', [[0, 'first']])
    await openPage(page, 'Front matter on a block')
    await selectBlock(page, ids[0] as string)
    await copyElsewhere(page, '---\ntitle: x\n---\n')

    await page.keyboard.press('Control+v')

    await expect
      .poll(() => stored(page, pageId))
      .toEqual([
        [0, 'first'],
        [0, '---'],
        [0, 'title: x'],
        [0, '---'],
      ])
  })
})

test.describe('Cut and paste moves the blocks (#7964) @editor @pages @spaces', () => {
  /** `Move source` holds a TODO `task` with a child, and `other`; `Move target` a link to the task, and `line`. */
  async function seedMove(page: Page) {
    const source = await seedPage(page, 'Move source', [
      [0, 'task'],
      [1, 'its child'],
      [0, 'other'],
    ])
    const [task, child, other] = source.ids as [string, string, string]
    await ipc(page, 'set_todo_state', { blockId: task, state: 'TODO' })
    const target = await seedPage(page, 'Move target', [
      [0, `see ((${task}))`],
      [0, 'line'],
    ])
    const [link, line] = target.ids as [string, string]
    return { source, target, task, child, other, link, line }
  }

  /** Cut `ids` of the open page with the mouse and the keyboard. */
  async function cutBlocks(page: Page, ids: readonly string[]): Promise<void> {
    await selectBlock(page, ids[0] as string)
    for (const id of ids.slice(1)) {
      await row(page, id)
        .locator('[data-testid="block-static"]')
        .click({ modifiers: ['Control'], position: { x: 6, y: 6 } })
    }
    await page.keyboard.press('Control+x')
    for (const id of ids) await expect(row(page, id)).toHaveCount(0)
  }

  for (const by of ['the key', 'the menu']) {
    test(`of a selected block by ${by} leaves a neighbour selected, so a paste puts it back`, async ({
      page,
    }) => {
      const { pageId, ids } = await seedPage(page, 'Cut one', [
        [0, 'alpha'],
        [0, 'beta'],
        [0, 'gamma'],
      ])
      const [alpha, beta, gamma] = ids as [string, string, string]
      await openPage(page, 'Cut one')
      const cut = async (id: string) => {
        await selectBlock(page, id)
        if (by === 'the key') await page.keyboard.press('Control+x')
        else {
          await row(page, id).getByTestId('block-static').click({ button: 'right' })
          await activeMenu(page).getByRole('menuitem', { name: /^Cut/ }).click()
        }
        await expect(row(page, id)).toHaveCount(0)
      }

      await cut(beta)
      await expectSelected(page, [alpha])
      await page.keyboard.press('Control+v')
      await expectSelected(page, [beta])
      expect(await storedIds(page, pageId)).toEqual([alpha, beta, gamma])

      // With none above it, the one below.
      await cut(alpha)
      await expectSelected(page, [beta])
      await page.keyboard.press('Control+v')
      await expectSelected(page, [alpha])
      expect(await storedIds(page, pageId)).toEqual([beta, alpha, gamma])

      await openPage(page, 'Cut one')
      expect(await storedIds(page, pageId)).toEqual([beta, alpha, gamma])
    })
  }

  test('to another page: the same blocks, their state and the links to them; a second paste copies', async ({
    page,
  }) => {
    const { target, task, child, other, link, line } = await seedMove(page)
    await openPage(page, 'Move source')
    await cutBlocks(page, [task, other])
    await openPage(page, 'Move target')
    await expect(row(page, link)).toHaveText('see task (deleted)')
    await focusBlockById(page, line)

    await page.keyboard.press('Control+v')

    await expect
      .poll(() => storedIds(page, target.pageId))
      .toEqual([link, line, task, child, other])
    const { todo_state } = await ipc<{ todo_state: string }>(page, 'get_block', { blockId: task })
    expect(todo_state).toBe('TODO')
    await expect(row(page, link)).toHaveText('see task')
    await outlastUndoGroup()

    await page.keyboard.press('Control+v')

    await expect.poll(() => storedIds(page, target.pageId)).toHaveLength(8)
    expect((await stored(page, target.pageId)).slice(2)).toEqual([
      [0, 'task'],
      [1, 'its child'],
      [0, 'other'],
      [0, 'task'],
      [1, 'its child'],
      [0, 'other'],
    ])
    await undoOnPage(page)
    await expect
      .poll(() => storedIds(page, target.pageId))
      .toEqual([link, line, task, child, other])
    await undoOnPage(page)
    await expect.poll(() => storedIds(page, target.pageId)).toEqual([link, line])
  })

  test('to another space, below a selected block', async ({ page }) => {
    const { task, child } = await seedMove(page)
    const workPage = await ipc<string>(page, 'create_page_in_space', {
      parentId: null,
      content: 'Move to work',
      spaceId: SEED_IDS.SPACE_WORK,
    })
    const scope = { kind: 'active', space_id: SEED_IDS.SPACE_WORK }
    const line = await ipc<{ id: string }>(page, 'create_block', {
      blockType: 'content',
      content: 'at work',
      parentId: workPage,
      index: null,
      scope,
    })
    await openPage(page, 'Move source')
    await cutBlocks(page, [task])
    await switchToSpace(page, 'Work')
    await openPage(page, 'Move to work')
    await selectBlock(page, line.id)

    await page.keyboard.press('Control+v')

    await expectSelected(page, [task, child])
    const { blocks } = await ipc<{ blocks: Array<{ id: string }> }>(page, 'load_page_subtree', {
      rootBlockId: workPage,
      scope,
    })
    expect(blocks.map(({ id }) => id).toSorted()).toEqual([line.id, task, child].toSorted())
  })

  for (const { where, at, order } of [
    { where: 'the end of a line, below it', at: 'end', order: ['other', 'task', 'child', 'last'] },
    { where: 'the middle of a line, below it', at: 3, order: ['other', 'task', 'child', 'last'] },
    { where: 'the start of a line, above it', at: 0, order: ['task', 'child', 'other', 'last'] },
  ] as const) {
    const open = async (page: Page) => {
      const title = `Moved to ${where}`
      const { pageId, ids } = await seedPage(page, title, [
        [0, 'a **task**'],
        [1, 'its child'],
        [0, 'other'],
        [0, 'last'],
      ])
      const [task, child, other, last] = ids as [string, string, string, string]
      const block = {
        task: [task, 0, 'a **task**'],
        child: [child, 1, 'its child'],
        other: [other, 0, 'other'],
        last: [last, 0, 'last'],
      } as const
      const before = [block.task, block.child, block.other, block.last]
      await openInPageMode(page, title, 4)
      await caret(page, 0, 0, { index: 1, offset: 'end' })
      return { pageId, block, before }
    }

    test(`within a page in page mode, a cut to ${where}`, async ({ page }) => {
      const { pageId, block, before } = await open(page)
      await page.keyboard.press('Control+x')
      await expectInPageMode(page, pageId, [block.other, block.last])
      await caret(page, 0, at)
      await page.keyboard.press('Control+v')
      const after = order.map((name) => block[name])
      await expectInPageMode(page, pageId, after)

      await page.keyboard.press('Control+z')
      await expectInPageMode(page, pageId, [block.other, block.last])
      await page.keyboard.press('Control+z')
      await expectInPageMode(page, pageId, before)
    })

    test(`within a page in page mode, a copy to ${where}, as new blocks`, async ({ page }) => {
      const { pageId, block, before } = await open(page)
      await page.keyboard.press('Control+c')
      await caret(page, 2, at)
      await page.keyboard.press('Control+v')
      const [first, second, third, fourth, fifth, sixth] = await settledIds(page, pageId, 6)
      const copy = [
        [at === 0 ? third : fourth, 0, 'a **task**'],
        [at === 0 ? fourth : fifth, 1, 'its child'],
      ] as [string, number, string][]
      const beside = at === 0 ? [...copy, block.other] : [block.other, ...copy]
      await expectInPageMode(page, pageId, [block.task, block.child, ...beside, block.last])
      expect([first, second, sixth]).toEqual([block.task[0], block.child[0], block.last[0]])

      await page.keyboard.press('Control+z')
      await expectInPageMode(page, pageId, before)
    })
  }

  test('into page mode: one undo takes the paste back and leaves what was typed', async ({
    page,
  }) => {
    const { source, target, task, child, other, link, line } = await seedMove(page)
    await openPage(page, 'Move source')
    await cutBlocks(page, [task])
    await openInPageMode(page, 'Move target', 2)
    await caret(page, 1, 'end')
    await page.keyboard.type(' typed')

    await page.keyboard.press('Control+v')

    const see = [link, 0, `see ((${task}))`] as const
    const typed = [line, 0, 'line typed'] as const
    const moved = [
      [task, 0, 'task'],
      [child, 1, 'its child'],
    ] as const
    await expectInPageMode(page, target.pageId, [see, typed, ...moved])
    await outlastUndoGroup()
    await page.keyboard.press('Control+z')
    await expectInPageMode(page, target.pageId, [see, typed])
    await page.keyboard.press('Control+Shift+z')
    await expectInPageMode(page, target.pageId, [see, typed, ...moved])
    await page.keyboard.press('Control+z')
    await page.keyboard.press('Control+z')
    await expectInPageMode(page, target.pageId, [see, [line, 0, 'line']])
    expect(await storedIds(page, source.pageId)).toEqual([other])
  })

  test('into page mode: over several blocks, and into a new empty one', async ({ page }) => {
    const { target, task, child, link, line } = await seedMove(page)
    await openPage(page, 'Move source')
    await cutBlocks(page, [task])
    await openInPageMode(page, 'Move target', 2)
    await caret(page, 0, 0, { index: 1, offset: 'end' })

    await page.keyboard.press('Control+v')

    const moved = [
      [task, 0, 'task'],
      [child, 1, 'its child'],
    ] as const
    await expectInPageMode(page, target.pageId, moved)
    await page.keyboard.press('Control+z')
    const before = [
      [link, 0, `see ((${task}))`],
      [line, 0, 'line'],
    ] as const
    await expectInPageMode(page, target.pageId, before)

    await caret(page, 1, 'end')
    await page.keyboard.press('Enter')
    await page.keyboard.press('Control+v')
    await expectInPageMode(page, target.pageId, [...before, ...moved])
  })

  test('again in the page it was cut from, a copy with its task, date and list style', async ({
    page,
  }) => {
    const { pageId, ids } = await seedPage(page, 'Cut with all it holds', [
      [0, 'task'],
      [0, 'end'],
    ])
    const [task, end] = ids as [string, string]
    await ipc(page, 'set_todo_state', { blockId: task, state: 'TODO' })
    await ipc(page, 'set_due_date', { blockId: task, date: '2027-01-05' })
    await openInPageMode(page, 'Cut with all it holds', 2)
    await caret(page, 0, 0)
    await page.keyboard.press('Control+x')
    await expectInPageMode(page, pageId, [[end, 0, 'end']])
    await caret(page, 0, 'end')

    await page.keyboard.press('Control+v')
    expect(await settledIds(page, pageId, 2)).toEqual([end, task])
    await page.keyboard.press('Control+v')

    const [, , copy] = await settledIds(page, pageId, 3)
    const held = await ipc<{ todo_state: string; due_date: string }>(page, 'get_block', {
      blockId: copy,
    })
    expect([held.todo_state, held.due_date]).toEqual(['TODO', '2027-01-05'])
  })

  test('from the menu in page mode: one undo takes it back', async ({ page }) => {
    const { pageId, ids } = await seedPage(page, 'Pasted from the menu', [
      [0, 'one'],
      [0, 'two'],
      [0, 'three'],
    ])
    const [one, two, three] = ids as [string, string, string]
    await openInPageMode(page, 'Pasted from the menu', 3)
    const menuPaste = async (): Promise<void> => {
      await page.locator(`${PAGE_EDITOR} [data-page-block]`).first().click({ button: 'right' })
      await page.getByRole('menuitem', { name: /^Paste/ }).click()
    }
    const left = [
      [one, 0, 'one'],
      [three, 0, 'three'],
    ] as const
    await caret(page, 1, 0)
    await page.keyboard.press('Control+x')
    await expectInPageMode(page, pageId, left)

    await menuPaste()
    await expectInPageMode(page, pageId, [left[0], [two, 0, 'two'], left[1]])
    await outlastUndoGroup()
    await page.keyboard.press('Control+z')
    await expectInPageMode(page, pageId, left)

    await copyElsewhere(page, LIST_TEXT, LIST_HTML)
    await menuPaste()
    await expect.poll(() => stored(page, pageId)).toEqual([[0, 'one'], ...LIST, [0, 'three']])
    await outlastUndoGroup()
    await page.keyboard.press('Control+z')
    await expectInPageMode(page, pageId, left)
  })

  test('into page mode: the undo leaves what another device wrote meanwhile', async ({ page }) => {
    const { target, task, link, line } = await seedMove(page)
    await openPage(page, 'Move source')
    await cutBlocks(page, [task])
    await openInPageMode(page, 'Move target', 2)
    await ipc(page, 'edit_block', { blockId: link, toText: 'from the other device' })
    await caret(page, 1, 'end')

    await page.keyboard.press('Control+v')
    await settledIds(page, target.pageId, 4)
    await outlastUndoGroup()
    await page.keyboard.press('Control+z')

    await expectInPageMode(page, target.pageId, [
      [link, 0, 'from the other device'],
      [line, 0, 'line'],
    ])
  })

  test('from page mode, then again as copies, and into the block editor, formatted and nested', async ({
    page,
  }) => {
    const { pageId } = await seedPage(page, 'Tree source', [
      [0, 'par **bold**'],
      [1, 'kid'],
      [2, 'grand'],
    ])
    const tree = [
      [0, 'par **bold**'],
      [1, 'kid'],
      [2, 'grand'],
    ]
    const there = await seedPage(page, 'Tree target', [[0, 'line']])
    const blocks = await seedPage(page, 'Tree in blocks', [[0, 'line']])
    await openInPageMode(page, 'Tree source', 3)
    await caret(page, 0, 0, { index: 2, offset: 'end' })
    await page.keyboard.press('Control+x')
    await expect.poll(() => stored(page, pageId)).toEqual([])
    await openInPageMode(page, 'Tree target', 1)
    await caret(page, 0, 'end')

    await page.keyboard.press('Control+v')
    await settledIds(page, there.pageId, 4)
    await page.keyboard.press('Control+v')

    await expect.poll(() => stored(page, there.pageId)).toEqual([[0, 'line'], ...tree, ...tree])

    await openPage(page, 'Tree in blocks')
    await focusBlockById(page, blocks.ids[0] as string)
    await page.keyboard.press('Control+v')
    await expect.poll(() => stored(page, blocks.pageId)).toEqual([[0, 'line'], ...tree])
  })
})

/** Make a copy of blocks slow, as a big one is: the backend's answer takes longer than the next key. */
async function slowCopies(page: Page): Promise<void> {
  await page.evaluate(() => {
    const internals = (
      window as unknown as {
        __TAURI_INTERNALS__: { invoke: (cmd: string, ...rest: unknown[]) => Promise<unknown> }
      }
    ).__TAURI_INTERNALS__
    const { invoke } = internals
    internals.invoke = async (cmd, ...rest) => {
      if (cmd === 'get_blocks_source') await new Promise((resolve) => setTimeout(resolve, 400))
      return invoke(cmd, ...rest)
    }
  })
}

test.describe('A paste pressed before the copy is done waits for it (#7964) @editor @pages', () => {
  // Cut and pasted below `alpha`, `beta` is no longer under it, so the page shows that it moved.
  const LINES: Array<[number, string]> = [
    [0, 'alpha'],
    [1, 'beta'],
    [0, 'gamma'],
  ]

  test('in page mode, after a cut', async ({ page }) => {
    const { pageId, ids } = await seedPage(page, 'Fast keys', LINES)
    const [alpha, beta, gamma] = ids as [string, string, string]
    await openInPageMode(page, 'Fast keys', 3)
    await copyElsewhere(page, 'from before')
    await slowCopies(page)

    await caret(page, 1, 0)
    await page.keyboard.press('Control+x')
    await page.keyboard.press('Control+v')

    await expectInPageMode(page, pageId, [
      [alpha, 0, 'alpha'],
      [beta, 0, 'beta'],
      [gamma, 0, 'gamma'],
    ])
  })

  test('on a selected block, after a copy', async ({ page }) => {
    const { pageId, ids } = await seedPage(page, 'Fast keys', LINES)
    await openPage(page, 'Fast keys')
    await selectBlock(page, ids[1] as string)
    await copyElsewhere(page, 'from before')
    await slowCopies(page)

    await page.keyboard.press('Control+c')
    await page.keyboard.press('Control+v')

    await expect.poll(() => stored(page, pageId)).toEqual([LINES[0], LINES[1], LINES[1], LINES[2]])
  })

  test('on a selected block, after a cut', async ({ page }) => {
    const { pageId, ids } = await seedPage(page, 'Fast keys', LINES)
    await openPage(page, 'Fast keys')
    await selectBlock(page, ids[1] as string)
    await copyElsewhere(page, 'from before')
    await slowCopies(page)

    await page.keyboard.press('Control+x')
    await page.keyboard.press('Control+v')

    await expect
      .poll(() => stored(page, pageId))
      .toEqual([
        [0, 'alpha'],
        [0, 'beta'],
        [0, 'gamma'],
      ])
    expect(await storedIds(page, pageId)).toEqual(ids)
  })

  test('with the caret in a block, after a cut', async ({ page }) => {
    const { pageId, ids } = await seedPage(page, 'Fast keys', LINES)
    await openPage(page, 'Fast keys')
    await focusBlockById(page, ids[1] as string)
    await copyElsewhere(page, 'from before')
    await slowCopies(page)

    await page.keyboard.press('Control+x')
    await page.keyboard.press('Control+v')

    await expect
      .poll(() => stored(page, pageId))
      .toEqual([
        [0, 'alpha'],
        [0, 'beta'],
        [0, 'gamma'],
      ])
    expect(await storedIds(page, pageId)).toEqual(ids)
  })
})
