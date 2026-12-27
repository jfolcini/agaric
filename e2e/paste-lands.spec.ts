import type { Locator, Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  blurEditors,
  expect,
  focusBlockById,
  ipc,
  openPage,
  outlastUndoGroup,
  selectedCheckboxes,
  selectEditorRange,
  switchToSpace,
  test,
  waitForBoot,
} from './helpers'
import { backendBlocks, caret, openInPageMode, PAGE_EDITOR, seedPage } from './page-mode'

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

test.beforeEach(async ({ context, page }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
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
        [0, '_two_world'],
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

  test('from page mode: to another page, and within one', async ({ page }) => {
    const { source, target, task, child, other, link, line } = await seedMove(page)
    await openInPageMode(page, 'Move source', 3)
    await caret(page, 0, 0, { index: 1, offset: 'end' })
    await page.keyboard.press('Control+x')
    await expect.poll(() => storedIds(page, source.pageId)).not.toContain(task)
    await openInPageMode(page, 'Move target', 2)
    await caret(page, 1, 'end')

    await page.keyboard.press('Control+v')

    await expect.poll(() => storedIds(page, target.pageId)).toEqual([link, line, task, child])
    await expect(page.locator(`${PAGE_EDITOR} [data-page-block]`)).toHaveCount(4)
    expect((await storedIds(page, source.pageId)).at(-1)).toBe(other)

    await caret(page, 2, 0, { index: 3, offset: 'end' })
    await page.keyboard.press('Control+x')
    await expect.poll(() => storedIds(page, target.pageId)).not.toContain(task)
    await caret(page, 0, 0)
    await page.keyboard.press('Control+v')

    await expect
      .poll(() => storedIds(page, target.pageId))
      .toEqual(expect.arrayContaining([task, child]))
  })
})
