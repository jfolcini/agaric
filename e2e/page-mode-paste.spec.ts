// @real-backend
/**
 * Pastes page mode takes from outside the app, against the mock backend, each read back
 * from it: HTML from a web page with its unsafe link taken off and the Markdown it shows kept as
 * text, a task line into an empty block and into text, a URL over selected text, and a picture whose
 * upload ends after the person went on to the title. Markdown text,
 * list items and names of pages are in `page-mode-input.spec.ts` and
 * `page-mode-paste-names-6033.spec.ts`.
 */

import type { Page } from '@playwright/test'

import {
  answerHeld,
  expect,
  holdAnswer,
  ipc,
  pageTitle,
  pasteFile,
  test,
  waitForBoot,
} from './helpers'
import {
  PAGE_EDITOR,
  backendBlocks,
  backendTexts,
  caret,
  openInPageMode,
  openPageByTitle,
  seedPage,
} from './page-mode'

// A 1x1 transparent PNG.
const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='

/** Paste from outside the app: a clipboard holding `plain`, and `html` beside it when given. */
async function pasteFromOutside(page: Page, plain: string, html?: string): Promise<void> {
  await page.locator(PAGE_EDITOR).evaluate(
    (dom, { plain: text, html: markup }) => {
      const data = new DataTransfer()
      if (markup !== undefined) data.setData('text/html', markup)
      data.setData('text/plain', text)
      dom.dispatchEvent(
        new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
      )
    },
    { plain, html },
  )
}

/** The page's blocks as stored: text and task state. */
async function storedTasks(page: Page, pageId: string): Promise<Array<[string, string | null]>> {
  const rows: Array<[string, string | null]> = []
  for (const { id } of await backendBlocks(page, pageId)) {
    const row = await ipc<{ content: string; todo_state: string | null }>(page, 'get_block', {
      blockId: id,
    })
    rows.push([row.content, row.todo_state])
  }
  return rows
}

test.describe('page mode takes pastes from outside (#5691) @editor @pages', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('a picture stored late goes in the text, and the keys stay in the title', async ({
    page,
  }) => {
    await seedPage(page, 'Late picture', [[0, 'alpha']])
    await openInPageMode(page, 'Late picture', 1)
    await caret(page, 0, 'end')
    await holdAnswer(page, 'add_attachment_with_bytes')
    const editor = page.locator(PAGE_EDITOR)
    await pasteFile(editor, { name: 'late.png', type: 'image/png', base64: PNG_BASE64 })

    await pageTitle(page).click()
    await page.keyboard.press('End')
    await page.keyboard.type(' of')
    await answerHeld(page)
    await expect(editor.getByRole('img', { name: 'late.png' })).toBeVisible()
    await page.keyboard.type(' the lake')
    await expect(pageTitle(page)).toHaveText('Late picture of the lake')
  })

  test('what is typed while two dropped files are stored is saved', async ({ page }) => {
    const { pageId, ids } = await seedPage(page, 'Two files', [
      [0, 'alpha'],
      [0, 'beta'],
    ])
    await openInPageMode(page, 'Two files', 2)
    await holdAnswer(page, 'add_attachment_with_bytes')
    await page.locator(`${PAGE_EDITOR} [data-page-block-id="${ids[1]}"] p`).evaluate((el) => {
      const dataTransfer = new DataTransfer()
      for (const name of ['one.txt', 'two.txt']) {
        dataTransfer.items.add(new File([name], name, { type: 'text/plain' }))
      }
      const { left: clientX, top: clientY } = el.getBoundingClientRect()
      const init = { bubbles: true, cancelable: true, dataTransfer, clientX, clientY }
      el.dispatchEvent(new DragEvent('dragover', init))
      el.dispatchEvent(new DragEvent('drop', init))
    })
    const files = async () =>
      (await ipc<{ filename: string }[]>(page, 'list_attachments', { blockId: ids[1] })).map(
        ({ filename }) => filename,
      )
    await expect.poll(files).toEqual(['one.txt'])

    await caret(page, 0, 'end')
    await page.keyboard.type(' typed')
    // Longer than the pause a save waits for: it is queued behind the files.
    await page.waitForTimeout(1500)
    await answerHeld(page)
    await expect.poll(async () => (await files()).length).toBe(2)
    await expect.poll(() => backendTexts(page, pageId)).toEqual(['alpha typed', 'beta'])
  })

  test('HTML from a web page becomes a heading block and a paragraph block with its marks, and they stay', async ({
    page,
  }) => {
    const { pageId } = await seedPage(page, 'HTML pasted', [
      [0, 'alpha'],
      [0, ''],
    ])
    await openInPageMode(page, 'HTML pasted', 2)
    await caret(page, 1, 'end')

    await pasteFromOutside(
      page,
      'My Heading\nA paragraph with bold text and a link.',
      '<h2>My Heading</h2>' +
        '<p>A paragraph with <b>bold</b> text and a <a href="https://example.com">link</a>.</p>',
    )

    const stored = [
      'alpha',
      '## My Heading',
      'A paragraph with **bold** text and a [link](https://example.com).',
    ]
    await expect.poll(() => backendTexts(page, pageId)).toEqual(stored)
    const blocks = page.locator(`${PAGE_EDITOR} [data-page-block]`)
    await expect(blocks.nth(1).locator('h2')).toHaveText('My Heading')

    await openPageByTitle(page, 'Getting Started')
    await openInPageMode(page, 'HTML pasted', 3)
    expect(await backendTexts(page, pageId)).toEqual(stored)
    await expect(blocks.nth(2).locator('strong')).toHaveText('bold')
    await expect(blocks.nth(2).locator('a')).toHaveText('link')
  })

  test('a javascript: link pasted as HTML keeps its text and makes no link', async ({ page }) => {
    const { pageId } = await seedPage(page, 'Unsafe link pasted', [
      [0, 'alpha'],
      [0, ''],
    ])
    await openInPageMode(page, 'Unsafe link pasted', 2)
    await caret(page, 1, 'end')

    await pasteFromOutside(
      page,
      'danger click me end',
      '<p>danger <a href="javascript:alert(1)">click me</a> end</p>',
    )

    await expect.poll(() => backendTexts(page, pageId)).toEqual(['alpha', 'danger click me end'])
    await expect(page.locator(`${PAGE_EDITOR} a`)).toHaveCount(0)
  })

  test('Markdown shown in HTML from a web page stays text, and its bare URL is a link', async ({
    page,
  }) => {
    const { pageId } = await seedPage(page, 'Markdown in HTML', [
      [0, 'alpha'],
      [0, ''],
    ])
    await openInPageMode(page, 'Markdown in HTML', 2)
    await caret(page, 1, 'end')

    await pasteFromOutside(
      page,
      '**not bold** see https://example.com',
      '<p>**not bold** see https://example.com</p>',
    )

    await expect
      .poll(() => backendTexts(page, pageId))
      .toEqual(['alpha', '\\*\\*not bold\\*\\* see https://example.com'])
    await expect(page.locator(`${PAGE_EDITOR} strong`)).toHaveCount(0)
    await expect(page.locator(`${PAGE_EDITOR} a`)).toHaveText('https://example.com')
  })

  test('a task line pasted into an empty block is the block’s task once left, and into text it is a task below', async ({
    page,
  }) => {
    const { pageId } = await seedPage(page, 'Task lines pasted', [
      [0, ''],
      [0, ''],
      [0, 'hello world'],
      [0, 'last'],
    ])
    await openInPageMode(page, 'Task lines pasted', 4)

    await caret(page, 0, 'end')
    await pasteFromOutside(page, '- [ ] open task')
    await caret(page, 1, 'end')
    await pasteFromOutside(page, '- [x] finished task')
    await caret(page, 2, 'hello'.length)
    await pasteFromOutside(page, '- [x] done')
    await caret(page, 4, 'end')

    const stored: Array<[string, string | null]> = [
      ['open task', 'TODO'],
      ['finished task', 'DONE'],
      ['hello world', null],
      ['done', 'DONE'],
      ['last', null],
    ]
    await expect.poll(() => storedTasks(page, pageId)).toEqual(stored)

    await openPageByTitle(page, 'Getting Started')
    await openInPageMode(page, 'Task lines pasted', 5)
    expect(await storedTasks(page, pageId)).toEqual(stored)
    await expect(page.locator(`${PAGE_EDITOR} [data-testid^="task-checkbox"]`)).toHaveCount(3)
  })

  test('a URL pasted over selected text links that text, stored as a Markdown link', async ({
    page,
  }) => {
    const { pageId, ids } = await seedPage(page, 'URL pasted', [
      [0, 'see the docs'],
      [0, 'next'],
    ])
    await openInPageMode(page, 'URL pasted', 2)

    await caret(page, 0, 'see the '.length, { index: 0, offset: 'end' })
    await pasteFromOutside(page, 'https://example.com/docs')
    await expect(page.locator(`[data-page-block-id="${ids[0]}"] a`)).toHaveText('docs')
    await page.keyboard.press('Escape')

    await expect
      .poll(() => backendTexts(page, pageId))
      .toEqual(['see the [docs](https://example.com/docs)', 'next'])
  })
})
