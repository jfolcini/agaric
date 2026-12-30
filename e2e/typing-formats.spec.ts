// @real-backend

import type { Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  activeSuggestionPopup,
  afterFrame,
  caretSettled,
  expect,
  focusBlock,
  ipc,
  selectEditorRange,
  settleBackend,
  test,
  waitForBoot,
} from './helpers'
import {
  backendTexts,
  caret,
  modeSwitch,
  openPageByTitle,
  PAGE_EDITOR,
  SCOPE,
  seedPage,
} from './page-mode'

/**
 * What is typed forms as it is typed and is stored as typed, in block mode and in page mode:
 * dividers, code, links, lists, equations and the kind of a block. Each test reads the stored
 * Markdown, then opens the page a second time and reads it again (#8020).
 */

const QUICK_NOTES = SEED_IDS.PAGE_QUICK_NOTES

type Mode = 'Blocks' | 'Page'
const MODES = ['Blocks', 'Page'] as const
/** Pauses as a person's typing does: the pickers and the debounced save run in between. */
const PACE = { delay: 25 }

const editorOf = (mode: Mode) =>
  mode === 'Page' ? PAGE_EDITOR : '[data-testid="block-editor"] [contenteditable="true"]'

/** A new page of `rows`, open in `mode` with the caret at the end of block `index`; its id. */
async function edit(page: Page, mode: Mode, rows: string[], index = 0): Promise<string> {
  const title = `Typing ${mode}`
  const { pageId } = await seedPage(
    page,
    title,
    rows.map((text) => [0, text] as const),
  )
  await openPageByTitle(page, title)
  if (mode === 'Page') {
    await modeSwitch(page, 'Page').click()
    await page.locator(PAGE_EDITOR).waitFor()
    await caret(page, index, 'end')
  } else {
    await focusBlock(page, index)
    await page.keyboard.press('End')
  }
  await caretSettled(page)
  return pageId
}

/** The same with an empty block to type in: the seeded text is taken out. */
async function editEmpty(page: Page, mode: Mode): Promise<string> {
  const pageId = await edit(page, mode, ['x'])
  await page.keyboard.press('Backspace')
  return pageId
}

/** Leave the text, then read what is stored, now and after the page was opened again. */
async function expectStored(page: Page, mode: Mode, pageId: string, texts: string[]) {
  await page.keyboard.press('Escape')
  await expect.poll(() => backendTexts(page, pageId)).toEqual(texts)
  await openPageByTitle(page, 'Getting Started')
  await openPageByTitle(page, `Typing ${mode}`)
  await expect(
    page.locator(mode === 'Page' ? PAGE_EDITOR : '[data-testid="block-static"]').first(),
  ).toBeVisible()
  await settleBackend(page)
  expect(await backendTexts(page, pageId)).toEqual(texts)
}

interface Row {
  text: string
  style: string | null
  todo: string | null
}

/** Each block's text, list style and task state, in document order. */
async function kinds(page: Page, pageId: string): Promise<Row[]> {
  const { blocks } = await ipc<{
    blocks: { id: string; content: string; position: number; todo_state: string | null }[]
  }>(page, 'load_page_subtree', { rootBlockId: pageId, scope: SCOPE })
  const props = await ipc<Record<string, { key: string; value_text: string | null }[]>>(
    page,
    'get_batch_properties',
    { blockIds: blocks.map((block) => block.id) },
  )
  return blocks
    .toSorted((a, b) => a.position - b.position)
    .map(({ id, content, todo_state }) => ({
      text: content,
      style: props[id]?.find(({ key }) => key === 'listStyle')?.value_text ?? null,
      todo: todo_state,
    }))
}

const bullet = (text: string): Row => ({ text, style: 'bullet', todo: null })
const ordered = (text: string): Row => ({ text, style: 'ordered', todo: null })
const plain = (text: string): Row => ({ text, style: null, todo: null })
const task = (text: string, todo = 'TODO'): Row => ({ text, style: null, todo })

/** `text` as a phone keyboard sends a word: composed letter by letter, then committed. */
async function compose(page: Page, text: string): Promise<void> {
  const cdp = await page.context().newCDPSession(page)
  for (let n = 1; n <= text.length; n += 1) {
    await cdp.send('Input.imeSetComposition', {
      text: text.slice(0, n),
      selectionStart: n,
      selectionEnd: n,
    })
  }
  await cdp.send('Input.insertText', { text })
  await cdp.detach()
  await afterFrame(page)
}

/** The toolbar's Turn into menu, on `row`, then on its callout `variant`. */
async function turnInto(page: Page, row: string, variant?: string): Promise<void> {
  const bar = page.getByRole('toolbar', { name: 'Formatting' })
  await bar.getByRole('button', { name: 'Turn into', exact: true }).click()
  await page
    .getByRole('menuitemradio', { name: row })
    .or(page.getByRole('menuitem', { name: row }))
    .first()
    .click()
  if (variant !== undefined) await page.getByTestId(variant).click()
}

for (const mode of MODES) {
  test.describe(`${mode} mode: what is typed forms and is kept @editor @pages`, () => {
    test.beforeEach(async ({ page }) => {
      await waitForBoot(page)
    })

    test('a typed --- is a divider and writing goes on below it', async ({ page }) => {
      const pageId = await editEmpty(page, mode)
      await page.keyboard.type('---', PACE)
      await page.keyboard.type('after', PACE)
      await page.keyboard.press('Enter')
      await page.keyboard.type('more', PACE)
      await expectStored(page, mode, pageId, ['---', 'after', 'more'])
    })

    test('Enter right after a typed --- goes on below it too', async ({ page }) => {
      const pageId = await editEmpty(page, mode)
      await page.keyboard.type('---', PACE)
      await page.keyboard.press('Enter')
      await page.keyboard.type('after', PACE)
      await expectStored(page, mode, pageId, ['---', 'after'])
    })

    test('/divider keeps the words of its line', async ({ page }) => {
      const pageId = await edit(page, mode, ['words here', 'next'])
      await page.keyboard.type(' /divider', PACE)
      await activeSuggestionPopup(page)
        .getByText(/divider/i)
        .first()
        .waitFor()
      await page.keyboard.press('Enter')
      await expect(page.locator('hr')).toHaveCount(1)
      await afterFrame(page)
      await page.keyboard.type('after', PACE)
      await expectStored(page, mode, pageId, ['words here ', '---', 'after', 'next'])
    })

    test('Turn into > Divider keeps the words of its line', async ({ page }) => {
      const pageId = await edit(page, mode, ['words here'])
      await turnInto(page, 'Divider')
      await expect(page.locator('hr')).toHaveCount(1)
      await afterFrame(page)
      await page.keyboard.type('after', PACE)
      await expectStored(page, mode, pageId, ['words here', '---', 'after'])
    })

    test('/divider on an empty line is that line', async ({ page }) => {
      const pageId = await editEmpty(page, mode)
      await page.keyboard.type('/divider', PACE)
      await activeSuggestionPopup(page)
        .getByText(/divider/i)
        .first()
        .waitFor()
      await page.keyboard.press('Enter')
      await expect(page.locator('hr')).toHaveCount(1)
      await afterFrame(page)
      await page.keyboard.type('after', PACE)
      await expectStored(page, mode, pageId, ['---', 'after'])
    })

    for (const [signs, lines] of [
      ['stars and lines', ['`__init__` runs', '`a*b*c` too', 'the `~~x~~` and `==y==`']],
      ['paths', ['`src/**/*.ts` and `$HOME/$USER` go']],
      ['brackets', ['`if [[ -f x ]]; then` or `![a](http://b.example/c.png)`']],
    ] as const) {
      test(`code typed between backticks keeps every sign: ${signs}`, async ({ page }) => {
        const pageId = await editEmpty(page, mode)
        for (const line of [...lines, 'then **bold** and __strong__']) {
          await page.keyboard.type(line, PACE)
          await page.keyboard.press('Enter')
        }
        await page.keyboard.type('end', PACE)
        await expectStored(page, mode, pageId, [...lines, 'then **bold** and **strong**', 'end'])
      })
    }

    for (const [from, to] of [
      ['> A quote', '## A quote'],
      ['> [!TIP] A tip', '## A tip'],
      ['- An item', '## An item'],
    ] as const) {
      test(`the heading key on "${from}" leaves no old sign`, async ({ page }) => {
        const pageId = await edit(page, mode, [from])
        await page.keyboard.press('Control+Alt+2')
        await expect(page.locator(`${editorOf(mode)} h2`)).toBeVisible()
        await expectStored(page, mode, pageId, [to])
      })
    }

    test('the callout menu wraps every line', async ({ page }) => {
      const pageId = await edit(page, mode, ['first line\nsecond line'])
      await turnInto(page, 'Callout', 'callout-type-tip')
      await expect(page.locator('[data-callout-type="tip"], .callout-tip').first()).toBeVisible()
      await page.keyboard.press('Escape')
      await expect
        .poll(async () => (await backendTexts(page, pageId))[0])
        .toBe('> [!TIP] first line\n> second line')
    })

    test('code made a callout is plain lines in it', async ({ page }) => {
      const pageId = await edit(page, mode, ['```js\nlet a\nlet b\n```'])
      await turnInto(page, 'Callout', 'callout-type-tip')
      await expectStored(page, mode, pageId, ['> [!TIP] let a\n> let b'])
    })

    test('a quote made code is code, not a quote around it', async ({ page }) => {
      const pageId = await edit(page, mode, ['> [run](https://example.com) **it**'])
      await page.keyboard.type(' /code', PACE)
      await activeSuggestionPopup(page)
        .getByText(/code block/i)
        .first()
        .click()
      await expect(page.locator(`${editorOf(mode)} pre`)).toBeVisible()
      await expectStored(page, mode, pageId, ['```\n[run](https://example.com) **it** \n```'])
    })

    test('a line made code keeps its page link and its marks', async ({ page }) => {
      const pageId = await edit(page, mode, [`see [[${QUICK_NOTES}]] and **it**`])
      await page.keyboard.type(' /code', PACE)
      await activeSuggestionPopup(page)
        .getByText(/code block/i)
        .first()
        .click()
      await expect(page.locator(`${editorOf(mode)} pre`)).toBeVisible()
      await expectStored(page, mode, pageId, [`\`\`\`\nsee [[${QUICK_NOTES}]] and **it** \n\`\`\``])
    })

    test('a quote made code from its menu has no backslashes', async ({ page }) => {
      const pageId = await edit(page, mode, ['> arr\\[0\\] and \\*x\\*'])
      await page.keyboard.press('Escape')
      await page.getByText('arr[0]').first().click({ button: 'right' })
      await page.getByRole('menuitem', { name: /Turn into/ }).click()
      await page.getByRole('menuitem', { name: /^Code block/ }).click()
      await expectStored(page, mode, pageId, ['```\narr[0] and *x*\n```'])
    })

    test('editing a line keeps the bold around its code', async ({ page }) => {
      const pageId = await edit(page, mode, ['Run **the `npm ci` step** first'])
      await page.keyboard.type('!', PACE)
      await expectStored(page, mode, pageId, ['Run **the `npm ci` step** first!'])
    })

    test('Enter or a space in an address leaves no part of it at the old one', async ({ page }) => {
      const pageId = await edit(page, mode, ['https://example.com/a/start'])
      for (let n = 0; n < 5; n += 1) await page.keyboard.press('ArrowLeft')
      await page.keyboard.press('Enter')
      await page.keyboard.type('x', PACE)
      await expectStored(page, mode, pageId, ['https://example.com/a/', 'xstart'])
      if (mode === 'Page') await caret(page, 0, 'end')
      else await focusBlock(page, 0)
      await page.keyboard.press('End')
      for (let n = 0; n < 2; n += 1) await page.keyboard.press('ArrowLeft')
      await page.keyboard.press('Space')
      await expectStored(page, mode, pageId, ['https://example.com/ a/', 'xstart'])
    })

    test('editing a line keeps the address of a link on code', async ({ page }) => {
      const pageId = await edit(page, mode, ['Run [`npm ci`](https://docs.npmjs.com/cli) first'])
      await page.keyboard.type('!', PACE)
      await expectStored(page, mode, pageId, ['Run [`npm ci`](https://docs.npmjs.com/cli) first!'])
    })

    test('a list marker is a list item at once', async ({ page }) => {
      const pageId = await editEmpty(page, mode)
      await page.keyboard.type('- ', PACE)
      await expect(page.locator(`${editorOf(mode)} .list-marker`).first()).toBeVisible()
      await compose(page, 'milk')
      await page.keyboard.press('Enter')
      await compose(page, 'eggs')
      await page.keyboard.press('Enter')
      await page.keyboard.type('[bread]', PACE)
      await page.keyboard.press('Escape')
      await expect
        .poll(() => kinds(page, pageId))
        .toEqual([bullet('milk'), bullet('eggs'), bullet('\\[bread\\]')])
    })

    test('a list marker whose space comes with the next words is a list item', async ({ page }) => {
      const pageId = await editEmpty(page, mode)
      await page.keyboard.type('1.', PACE)
      await compose(page, ' two eggs')
      await page.keyboard.press('Enter')
      await compose(page, 'milk')
      await page.keyboard.press('Escape')
      await expect.poll(() => kinds(page, pageId)).toEqual([ordered('two eggs'), ordered('milk')])
    })

    test('a number typed in front of a line numbers it', async ({ page }) => {
      const pageId = await edit(page, mode, ['one', 'two'])
      await page.keyboard.press('Home')
      await caretSettled(page)
      await page.keyboard.type('1. ', PACE)
      await page.keyboard.press('Escape')
      await expect.poll(() => kinds(page, pageId)).toEqual([ordered('one'), plain('two')])
    })

    test('a list item that starts with a link is an item', async ({ page }) => {
      const pageId = await editEmpty(page, mode)
      await page.keyboard.type('- [docs](https://example.com)', PACE)
      await page.keyboard.press('Escape')
      await expect.poll(() => kinds(page, pageId)).toEqual([bullet('[docs](https://example.com)')])
    })

    test('a sign that opens a list reads on in a heading, a quote and an item', async ({
      page,
    }) => {
      await editEmpty(page, mode)
      for (const [start, element] of [
        ['## ', 'h2'],
        ['> ', 'blockquote'],
        ['- ', 'p'],
      ]) {
        await page.keyboard.type(`${start}:smi`, PACE)
        const line = page.locator(`${editorOf(mode)} ${element}`).last()
        await expect(line).toContainText(':smi')
        await expect(page.locator('[data-testid="suggestion-list"]')).toBeVisible()
        await page.keyboard.press('Escape')
        await page.keyboard.press('Control+a')
        await page.keyboard.press('Backspace')
        await page.keyboard.press('Backspace')
      }
    })

    test('Ctrl+Z after a list marker takes the bullet off', async ({ page }) => {
      const pageId = await editEmpty(page, mode)
      await page.keyboard.type('- ', PACE)
      await expect.poll(() => kinds(page, pageId)).toEqual([bullet('')])
      await page.keyboard.press('Control+z')
      await expect(page.locator(editorOf(mode)).first()).toContainText('-')
      await page.keyboard.type('m', PACE)
      await page.keyboard.press('Escape')
      await expect.poll(() => kinds(page, pageId)).toEqual([plain('\\- m')])
    })

    test('Ctrl+Shift+8 and Ctrl+Shift+7 make the line a bullet and a number', async ({ page }) => {
      const pageId = await edit(page, mode, ['milk'])
      // The key sends `*` with Shift on this layout.
      await page.keyboard.press('Control+Shift+Digit8')
      await expect.poll(() => kinds(page, pageId)).toEqual([bullet('milk')])
      await page.keyboard.press('Control+Shift+Digit7')
      await expect.poll(() => kinds(page, pageId)).toEqual([ordered('milk')])
    })

    test('***bold italic*** typed is both, and one Ctrl+Z gives the signs back', async ({
      page,
    }) => {
      const pageId = await editEmpty(page, mode)
      await page.keyboard.type('**now *here*** and ***both***', PACE)
      const both = page.locator(`${editorOf(mode)} strong`, { hasText: 'both' })
      await expect(both).toHaveCount(1)
      await page.keyboard.press('Control+z')
      await expect(both).toHaveCount(0)
      await expect(page.locator(editorOf(mode)).first()).toContainText('***both***')
      await page.keyboard.press('Control+y')
      await expectStored(page, mode, pageId, ['**now *here*** and ***both***'])
    })

    test('a sign typed over a selected word formats it, and [[ looks its page up', async ({
      page,
    }) => {
      const pageId = await edit(page, mode, ['buy milk now'])
      for (const key of ['ArrowLeft', 'Shift+ArrowLeft']) {
        for (let n = 0; n < 4; n += 1) await page.keyboard.press(key)
      }
      await page.keyboard.type('[[', PACE)
      await expect(activeSuggestionPopup(page).getByText('milk').first()).toBeVisible()
      await page.keyboard.press('Escape')
      // One undo gives the word back, still selected.
      await page.keyboard.press('Control+z')
      await page.keyboard.type('**', PACE)
      await expectStored(page, mode, pageId, ['buy **milk** now'])
    })

    test('Ctrl+B makes the word at the caret bold, Ctrl+\\ plain, and Ctrl+Alt+0 the line text', async ({
      page,
    }) => {
      const pageId = await edit(page, mode, ['## buy *milk* now'])
      for (let n = 0; n < 6; n += 1) await page.keyboard.press('ArrowLeft')
      await page.keyboard.press('Control+b')
      await page.keyboard.type('l', PACE)
      await expect.poll(() => backendTexts(page, pageId)).toEqual(['## buy ***millk*** now'])
      await page.keyboard.press('Control+Backslash')
      await page.keyboard.press('Control+Alt+Digit0')
      await expectStored(page, mode, pageId, ['buy millk now'])
    })

    test('[] is a task and 1) a number', async ({ page }) => {
      const pageId = await editEmpty(page, mode)
      await page.keyboard.type('[] call', PACE)
      await page.keyboard.press('Enter')
      await page.keyboard.press('Backspace')
      await page.keyboard.type('1) write', PACE)
      await page.keyboard.press('Escape')
      await expect.poll(() => kinds(page, pageId)).toEqual([task('call'), ordered('write')])
    })

    // Page mode reads the sign when the block is left, so there an undo before that finds no task.
    if (mode === 'Blocks') {
      test('Ctrl+Z after [] gives the sign back and no task', async ({ page }) => {
        const pageId = await editEmpty(page, mode)
        await page.keyboard.type('[] ', PACE)
        await expect.poll(() => kinds(page, pageId)).toEqual([task('')])
        await page.keyboard.press('Control+z')
        await expect(page.locator(editorOf(mode)).first()).toContainText('[]')
        await page.keyboard.type('is empty', PACE)
        await page.keyboard.press('Escape')
        await expect.poll(() => kinds(page, pageId)).toEqual([plain('\\[\\] is empty')])
      })

      test('Ctrl+Z after [] on a bullet gives the bullet back', async ({ page }) => {
        const pageId = await editEmpty(page, mode)
        await page.keyboard.type('- milk', PACE)
        await page.keyboard.press('Home')
        await expect.poll(() => kinds(page, pageId)).toEqual([bullet('milk')])
        await page.keyboard.type('[] ', PACE)
        await expect.poll(() => kinds(page, pageId)).toEqual([task('milk')])
        await page.keyboard.press('Control+z')
        await page.keyboard.press('Escape')
        await expect.poll(() => kinds(page, pageId)).toEqual([bullet('\\[\\] milk')])
      })
    }

    test('- [ ] is a task and Enter goes on with a task', async ({ page }) => {
      const pageId = await editEmpty(page, mode)
      await page.keyboard.type('- [ ] call', PACE)
      await page.keyboard.press('Enter')
      await page.keyboard.type('write', PACE)
      await page.keyboard.press('Escape')
      await expect.poll(() => kinds(page, pageId)).toEqual([task('call'), task('write')])
    })

    for (const [follows, lines] of [
      ['a sign', ['See https://example.com. Then', '(https://example.org/a?b=c), and']],
      ['a new line or nothing', ['at https://example.net', 'last https://example.edu']],
    ] as const) {
      test(`a typed address is a link whatever follows it: ${follows}`, async ({ page }) => {
        const pageId = await editEmpty(page, mode)
        await page.keyboard.type(lines[0], PACE)
        await page.keyboard.press('Enter')
        await page.keyboard.type(lines[1], PACE)
        await expectStored(page, mode, pageId, [...lines])
      })
    }

    test('an address corrected before and after its line is left opens what it says', async ({
      page,
    }) => {
      const pageId = await editEmpty(page, mode)
      await page.keyboard.type('see https://ab23.local', PACE)
      for (let n = 0; n < 8; n += 1) await page.keyboard.press('ArrowLeft')
      await page.keyboard.type('1', PACE)
      await expectStored(page, mode, pageId, ['see https://ab123.local'])
      if (mode === 'Page') await caret(page, 0, 'end')
      else {
        await focusBlock(page, 0)
        await page.keyboard.press('End')
      }
      await page.keyboard.type('/plan', PACE)
      await compose(page, ' and')
      await compose(page, ' more')
      await expectStored(page, mode, pageId, ['see https://ab123.local/plan and more'])
      if (mode === 'Page') await caret(page, 0, 'end')
      else await focusBlock(page, 0)
      await page.keyboard.press('Home')
      for (let n = 0; n < 'see https://ab123.local/plan'.length; n += 1) {
        await page.keyboard.press('ArrowRight')
      }
      await compose(page, ' then')
      await expectStored(page, mode, pageId, ['see https://ab123.local/plan then and more'])
    })

    test('the words composed after an address stay out of its link', async ({ page }) => {
      const pageId = await editEmpty(page, mode)
      await page.keyboard.type('see https://example.com/a.', PACE)
      await compose(page, ' Then')
      await compose(page, ' more')
      await page.keyboard.press('Enter')
      await page.keyboard.type('at https://example.com/b', PACE)
      await compose(page, ' then')
      await expectStored(page, mode, pageId, [
        'see https://example.com/a. Then more',
        'at https://example.com/b then',
      ])
    })

    test('the words composed after a link stay out of it', async ({ page }) => {
      const pageId = await edit(page, mode, ['see [docs](https://example.com)'])
      await compose(page, ' and')
      await compose(page, ' more')
      await expectStored(page, mode, pageId, ['see [docs](https://example.com) and more'])
    })

    test('a task whose space comes with the next word is a task', async ({ page }) => {
      const pageId = await editEmpty(page, mode)
      await page.keyboard.type('- [ ]', PACE)
      await compose(page, ' call')
      await page.keyboard.press('Enter')
      await compose(page, 'write')
      await page.keyboard.press('Escape')
      await expect.poll(() => kinds(page, pageId)).toEqual([task('call'), task('write')])
    })

    for (const [typed, fence] of [
      ['```', '```'],
      ['```js', '```js'],
    ] as const) {
      test(`${typed} and Enter starts a code block`, async ({ page }) => {
        const pageId = await editEmpty(page, mode)
        await page.keyboard.type(typed, PACE)
        await page.keyboard.press('Enter')
        await expect(page.locator(`${editorOf(mode)} pre`)).toBeVisible()
        await page.keyboard.type('let a', PACE)
        await page.keyboard.press('Enter')
        await page.keyboard.type('let b', PACE)
        await expectStored(page, mode, pageId, [`${fence}\nlet a\nlet b\n\`\`\``])
      })
    }

    test('$$x^2$$ is a display equation', async ({ page }) => {
      const pageId = await editEmpty(page, mode)
      await page.keyboard.type('$$x^2$$', PACE)
      await expect(page.getByTestId('math-block-node-view')).toBeVisible()
      await page.keyboard.press('Escape')
      await expect.poll(() => backendTexts(page, pageId)).toEqual(['$$\nx^2\n$$'])
    })

    test('no list opens in a code block, and Enter keeps the code', async ({ page }) => {
      const pageId = await edit(page, mode, ['```\nx\n```'])
      const code = ['', 'cd /home', 'if [[ -f x ]]; then', 'std::co', 'npm i @wo', ':smi', '{{em']
      for (const line of code) {
        await page.keyboard.type(line, PACE)
        await afterFrame(page)
        await expect(activeSuggestionPopup(page)).toHaveCount(0)
        await page.keyboard.press('Enter')
      }
      await page.keyboard.type('done', PACE)
      await expectStored(page, mode, pageId, [`\`\`\`\nx${code.join('\n')}\ndone\n\`\`\``])
    })

    test('no list opens in code still being typed', async ({ page }) => {
      const pageId = await editEmpty(page, mode)
      await page.keyboard.type('run `ls /tmp', PACE)
      await afterFrame(page)
      await expect(activeSuggestionPopup(page)).toHaveCount(0)
      await page.keyboard.type('` now', PACE)
      await expectStored(page, mode, pageId, ['run `ls /tmp` now'])
    })

    test('a web address on selected words keeps their bold and page links', async ({ page }) => {
      const other = await seedPage(page, 'Harbour survey', [[0, 'h']])
      const text = `Read **the big** plan and [[${other.pageId}]] today`
      const pageId = await edit(page, mode, [text])
      if (mode === 'Page') await caret(page, 0, 5, { index: 0, offset: 'end' })
      else await selectEditorRange(page, 5, 999)
      await page.keyboard.press('Control+k')
      await page.getByTestId('link-url-input').fill('https://example.com')
      await expect(page.getByTestId('link-label-input')).toHaveCount(0)
      await page.keyboard.press('Enter')
      await page.keyboard.press('Escape')
      const address = '](https://example.com)'
      await expect
        .poll(() => backendTexts(page, pageId))
        .toEqual([`Read [**the big** plan and ${address}[[${other.pageId}]][ today${address}`])
    })
  })
}

for (const [typed, row] of [
  ['- item', bullet('item')],
  ['1. item', ordered('item')],
  ['[ ] item', task('item')],
] as const) {
  test(`"${typed}" typed in an open embed is kept as one @editor @pages`, async ({ page }) => {
    await waitForBoot(page)
    const { pageId } = await seedPage(page, 'Source', [[0, 'x']])
    await seedPage(page, 'Host', [[0, `{{embed [[${pageId}]]}}`]])
    await openPageByTitle(page, 'Host')
    const embed = page.getByTestId('embed-container')
    await embed.getByRole('button', { name: 'Edit this embed in place' }).click()
    await expect(page.locator(editorOf('Blocks'))).toBeFocused()
    await page.keyboard.press('End')
    await caretSettled(page)
    await page.keyboard.press('Backspace')
    await page.keyboard.type(typed, PACE)
    if (row.style !== null) await expect(embed.locator('.list-marker')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect.poll(() => kinds(page, pageId)).toEqual([row])
    await expect(embed.locator('.list-marker')).toHaveCount(row.style === null ? 0 : 1)
  })
}
