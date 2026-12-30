import type { Locator, Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import { runSlashCommand } from './domain'
import {
  activeDialog,
  activeMenu,
  activeRoleDialog,
  attachFile,
  caretSettled,
  emitMockEvent,
  expect,
  focusBlockById,
  ipc,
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
 * The caret stays where it was put, and opening a line moves nothing: what
 * happens around the line being written (another window, a dialog, a move, a new
 * kind, a scroll) leaves the caret between its letters, and the line looks the
 * same at rest and edited.
 */

const TITLE = 'Caret stays'
const HOME = 'https://example.com'

const editor = (page: Page): Locator => page.getByRole('textbox', { name: 'Block editor' })
const row = (page: Page, id: string | undefined): Locator =>
  page.locator(`[data-testid="block-static"][data-block-id="${id}"]`)

/** The box of the first `word` drawn in `within`. */
function boxOf(within: Locator, word: string) {
  return within.evaluate((root, wanted) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const at = (node.textContent ?? '').indexOf(wanted)
      if (at < 0) continue
      const range = document.createRange()
      range.setStart(node, at)
      range.setEnd(node, at + wanted.length)
      const { x, y, width, height } = range.getBoundingClientRect()
      return { x, y, width, height }
    }
    throw new Error(`no text node holds ${wanted}`)
  }, word)
}

/** What the evaluated functions read of an editor. */
interface EditorElement extends HTMLElement {
  editor: {
    state: {
      selection: {
        from: number
        to: number
        head: number
        $from: { start: () => number; nodeBefore: { type: { name: string } } | null }
      }
      doc: { textBetween: (from: number, to: number) => string }
    }
    view: { coordsAtPos: (pos: number) => { top: number; bottom: number } }
  }
}

/** The selected text, as ProseMirror holds it. */
const selected = (page: Page) =>
  editor(page).evaluate((el) => {
    const { doc, selection } = (el as EditorElement).editor.state
    return doc.textBetween(selection.from, selection.to)
  })

/** The text of the caret's line before it. */
const beforeCaret = (page: Page) =>
  page.evaluate(() => {
    const { doc, selection } = (document.activeElement as EditorElement).editor.state
    return doc.textBetween(selection.$from.start(), selection.from)
  })

/** How far the caret is from what covers it above, the pinned toolbar, and from the window's foot. */
const roomAroundCaret = (page: Page) =>
  page.evaluate(() => {
    const dom = document.activeElement as EditorElement
    const at = dom.editor.view.coordsAtPos(dom.editor.state.selection.head)
    const bar = document.querySelector('[data-testid="formatting-toolbar"]')
    return {
      above: at.top - (bar?.getBoundingClientRect().bottom ?? 0),
      below: window.innerHeight - at.bottom,
    }
  })

/** What the page sees of its window losing or regaining the focus: a headless browser keeps every page focused. */
const windowFocus = (page: Page, focused: boolean) =>
  page.evaluate((has) => {
    document.hasFocus = () => has
    const [own, bubbling] = has ? ['focus', 'focusin'] : ['blur', 'focusout']
    document.activeElement?.dispatchEvent(new FocusEvent(own as string))
    document.activeElement?.dispatchEvent(new FocusEvent(bubbling as string, { bubbles: true }))
    window.dispatchEvent(new FocusEvent(own as string))
  }, focused)

/** A picture of 300 by 200. */
async function png(page: Page): Promise<Buffer> {
  const base64 = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 300
    canvas.height = 200
    return canvas.toDataURL('image/png').split(',')[1] as string
  })
  return Buffer.from(base64, 'base64')
}

async function open(page: Page, texts: readonly string[]) {
  const seeded = await seedPage(
    page,
    TITLE,
    texts.map((text) => [0, text] as const),
  )
  await openPageByTitle(page, TITLE)
  return seeded
}

test.beforeEach(async ({ page }) => {
  await waitForBoot(page)
})

test.describe('The caret stays where it was put @editor @pages', () => {
  test('words copied in another window are pasted where the caret was', async ({ page }) => {
    const { pageId, ids } = await open(page, ['Hotel: ', 'Tail'])
    await focusBlockById(page, ids[0] as string)
    await page.keyboard.type('near ')
    await windowFocus(page, false)
    // What was written is saved before the other window has it all.
    await expect.poll(() => backendTexts(page, pageId)).toEqual(['Hotel: near ', 'Tail'])
    const other = await page.context().newPage()
    await other.setContent('<p>the quay</p>')
    await other.evaluate(() => getSelection()?.selectAllChildren(document.body))
    await other.keyboard.press('Control+c')
    await page.bringToFront()
    await windowFocus(page, true)
    await page.keyboard.press('Control+v')
    await expect(editor(page)).toHaveText('Hotel: near the quay')
  })

  for (const [name, keys, prefix] of [
    ['indented', 'Tab', ''],
    ['moved up', 'Control+Shift+ArrowUp', ''],
    ['made a heading', 'Control+Alt+2', '## '],
  ] as const) {
    test(`a line ${name} keeps the caret between its letters`, async ({ page }) => {
      const { ids } = await open(page, ['Alpha', 'Gamma delta'])
      await focusBlockById(page, ids[1] as string)
      await selectEditorRange(page, 6, 6)
      await page.keyboard.press(keys)
      await caretSettled(page)
      await page.keyboard.type('X')
      await expect(editor(page)).toHaveText(`${prefix}Gamma Xdelta`)
    })
  }

  test('*Turn into* keeps the words that are selected', async ({ page }) => {
    const { ids } = await open(page, ['alpha beta gamma', 'Tail'])
    await focusBlockById(page, ids[0] as string)
    await selectEditorRange(page, 6, 10)
    await page.keyboard.press('Control+Alt+1')
    await caretSettled(page)
    expect(await selected(page)).toBe('beta')
  })

  test('in Page mode *Turn into* keeps the caret and what is selected', async ({ page }) => {
    await seedPage(page, TITLE, [[0, 'alpha beta gamma']])
    await openInPageMode(page, TITLE, 1)
    await caret(page, 0, 6, { index: 0, offset: 10 })
    await page
      .getByTestId('formatting-toolbar')
      .getByRole('button', { name: 'Turn into', exact: true })
      .click()
    await activeMenu(page).getByRole('menuitemradio', { name: 'Quote', exact: true }).click()
    await expect(page.locator(`${PAGE_EDITOR} blockquote`)).toHaveText('alpha beta gamma')
    expect(await page.evaluate(() => String(getSelection()))).toBe('beta')
  })

  test('a click at any height of a row puts the caret under the pointer', async ({ page }) => {
    const { ids } = await open(page, ['one two three four five', 'Tail'])
    const line = row(page, ids[0])
    const height = await line.evaluate((el) => el.getBoundingClientRect().height)
    const landed: Record<string, string> = {}
    for (const state of ['closed', 'open']) {
      for (const y of [0, 2, 4, height / 2, height - 3, height - 1]) {
        if (state === 'closed') await page.keyboard.press('Escape')
        const within = state === 'closed' ? line : editor(page)
        const word = await boxOf(within, 'three')
        const top = (await within.boundingBox())?.y ?? 0
        await page.mouse.click(word.x, top + y)
        await expect(editor(page)).toBeFocused()
        await caretSettled(page)
        landed[`${state} ${y}`] = await beforeCaret(page)
        if (state === 'closed') await page.keyboard.press('Escape')
        // Elsewhere first, or ProseMirror takes the next press for a double click.
        else await page.mouse.click(word.x + 200, top + height / 2)
      }
      if (state === 'closed') await line.click()
    }
    expect(landed).toEqual(
      Object.fromEntries(Object.keys(landed).map((spot) => [spot, 'one two '])),
    )
  })

  test('in Page mode a click between two lines puts the caret under the pointer', async ({
    page,
  }) => {
    await seedPage(page, TITLE, [
      [0, 'one two three four'],
      [0, 'one two three four'],
    ])
    await openInPageMode(page, TITLE, 2)
    const lines = page.locator(`${PAGE_EDITOR} p`)
    const above = await boxOf(lines.nth(0), 'three')
    const below = await boxOf(lines.nth(1), 'three')
    expect(below.y - above.y - above.height).toBeGreaterThan(8)
    for (const y of [above.y - 4, above.y + above.height + 2, below.y - 2, below.y + 26]) {
      await page.mouse.click(above.x, y)
      await caretSettled(page)
      expect(await beforeCaret(page), `at ${y - above.y}`).toBe('one two ')
      // Elsewhere first, or ProseMirror takes the next press for a double click.
      await page.mouse.click(above.x + 200, below.y + below.height / 2)
    }
  })

  test('in Page mode a click just under a last table writes under it', async ({ page }) => {
    const { pageId } = await seedPage(page, TITLE, [[0, '| a | b |\n| --- | --- |\n| cc | dd |']])
    await openInPageMode(page, TITLE, 1)
    const table = await page.locator(`${PAGE_EDITOR} table`).boundingBox()
    const block = await page.locator(`${PAGE_EDITOR} [data-page-block]`).boundingBox()
    if (table === null || block === null) throw new Error('the table is not drawn')
    await page.mouse.click(table.x + 20, block.y + block.height + 1)
    await caretSettled(page)
    await page.keyboard.type('under')
    await expect
      .poll(() => backendTexts(page, pageId))
      .toEqual([expect.stringContaining('| cc | dd |'), 'under'])
  })

  test('a click between two paragraphs of a block goes to the nearer one', async ({ page }) => {
    const { ids } = await open(page, ['one two three four\n\none two three four'])
    await focusBlockById(page, ids[0] as string)
    const above = await boxOf(editor(page).locator('p').nth(0), 'three')
    const below = await boxOf(editor(page).locator('p').nth(1), 'three')
    const bottom = above.y + above.height
    for (const [share, line] of [
      [0.25, 0],
      [0.75, 1],
    ] as const) {
      await page.mouse.click(above.x, bottom + (below.y - bottom) * share)
      await caretSettled(page)
      await page.keyboard.type('X')
      await expect(editor(page).locator('p').nth(line)).toHaveText('one two Xthree four')
      await page.keyboard.press('Backspace')
      await page.mouse.click(above.x + 200, below.y + below.height / 2)
    }
  })

  test('a click on a blank line of a block puts the caret on it', async ({ page }) => {
    const { ids } = await open(page, ['', 'Tail'])
    await focusBlockById(page, ids[0] as string)
    await page.keyboard.type('alpha one')
    await page.keyboard.press('Shift+Enter')
    await page.keyboard.press('Shift+Enter')
    await page.keyboard.type('gamma')
    await page.keyboard.press('Shift+Enter')
    const at = await boxOf(editor(page), 'alpha one')
    const pitch = ((await boxOf(editor(page), 'gamma')).y - at.y) / 2
    const press = async (line: number) => {
      await page.mouse.click(at.x + 40, at.y + at.height / 2 + line * pitch)
      await expect(editor(page)).toBeFocused()
      await caretSettled(page)
    }
    await press(3)
    await page.keyboard.type('last')
    await press(1)
    await page.keyboard.type('second')
    // `innerText`, or the breaks would not show.
    const lines = { useInnerText: true }
    await expect(editor(page)).toHaveText('alpha one second gamma last', lines)
    await page.keyboard.press('Control+a')
    await page.keyboard.type('alpha one')
    await page.keyboard.press('Shift+Enter')
    await page.keyboard.press('Shift+Enter')
    await page.keyboard.type('gamma')
    await page.keyboard.press('Escape')
    await press(1)
    await page.keyboard.type('closed')
    await expect(editor(page)).toHaveText('alpha one closed gamma', lines)
  })

  test('a click under the words of a table cell stays in the cell', async ({ page }) => {
    const { ids } = await open(page, ['| a | b |\n| --- | --- |\n| cc | dd |\n| ee | ff |'])
    await row(page, ids[0]).getByText('cc').click()
    for (const [text, typed] of [
      ['dd', 'X'],
      ['cc', 'Y'],
    ] as const) {
      const cell = editor(page).locator('td', { hasText: text })
      const box = await cell.boundingBox()
      if (box === null) throw new Error('the cell is not drawn')
      const word = await boxOf(cell, text)
      await page.mouse.click(word.x + word.width + 1, box.y + box.height - 2)
      await caretSettled(page)
      await page.keyboard.type(typed)
      await expect(cell).toHaveText(text + typed)
    }
  })

  test('a click beside a picture in the text puts the caret beside it', async ({ page }) => {
    const { ids } = await seedPage(page, TITLE, [[0, 'words above']])
    const id = ids[0] as string
    const picture = await attachFile(page, id, 'lake.png', 'image/png', await png(page))
    await ipc(page, 'edit_block', {
      blockId: id,
      toText: `words above\n![lake](attachment:${picture.id})\nwords below`,
    })
    await openPageByTitle(page, TITLE)
    for (const within of [row(page, id), editor(page)]) {
      const image = within.getByRole('img', { name: 'lake' })
      await expect(image).toBeVisible()
      const box = await image.boundingBox()
      if (box === null) throw new Error('the picture is not drawn')
      await page.mouse.click(box.x + box.width + 30, box.y + box.height / 2)
      await caretSettled(page)
      const before = await editor(page).evaluate(
        (el) => (el as EditorElement).editor.state.selection.$from.nodeBefore?.type.name,
      )
      expect(before).toBe('image')
    }
  })

  test('the caret keeps clear of the toolbar on the way up and of the foot on the way down', async ({
    page,
  }) => {
    // Low, so that few lines are between the toolbar and the foot.
    await page.setViewportSize({ width: 1280, height: 400 })
    const { ids } = await open(
      page,
      Array.from({ length: 30 }, (_, i) => `Line ${i}`),
    )
    await focusBlockById(page, ids[5] as string)
    const seen = { above: Infinity, below: Infinity }
    for (const key of ['ArrowDown', 'ArrowUp']) {
      for (let i = 0; i < 20; i++) {
        await page.keyboard.press(key)
        await caretSettled(page)
        const room = await roomAroundCaret(page)
        seen.above = Math.min(seen.above, room.above)
        seen.below = Math.min(seen.below, room.below)
      }
    }
    expect(seen.above).toBeGreaterThanOrEqual(24)
    expect(seen.below).toBeGreaterThanOrEqual(24)
  })

  test('in Page mode the caret keeps clear of the toolbar and of the foot', async ({ page }) => {
    await seedPage(
      page,
      TITLE,
      Array.from({ length: 60 }, (_, i) => [0, `Line ${i}`] as const),
    )
    await openInPageMode(page, TITLE, 60)
    await caret(page, 5, 0)
    const seen = { above: Infinity, below: Infinity }
    for (const key of ['ArrowDown', 'ArrowUp']) {
      for (let i = 0; i < 40; i++) {
        await page.keyboard.press(key)
        await caretSettled(page)
        const room = await roomAroundCaret(page)
        seen.above = Math.min(seen.above, room.above)
        seen.below = Math.min(seen.below, room.below)
      }
    }
    expect(seen.above).toBeGreaterThanOrEqual(24)
    expect(seen.below).toBeGreaterThanOrEqual(24)
  })

  test('a link the arrow keys select is outlined', async ({ page }) => {
    const { ids } = await open(page, [`Ask [[${SEED_IDS.PAGE_GETTING_STARTED}]] today`])
    await focusBlockById(page, ids[0] as string)
    const chip = editor(page).locator('.block-link-chip')
    await expect(chip).toHaveCSS('outline-style', 'none')
    await selectEditorRange(page, 4, 4)
    await page.keyboard.press('ArrowRight')
    await expect(chip).toHaveClass(/ProseMirror-selectednode/)
    await expect(chip).toHaveCSS('outline-style', 'solid')
    await expect(chip).toHaveCSS('outline-width', '2px')
  })

  for (const [kind, text] of [
    ['a heading', '### sync feel instant'],
    ['bold text', 'the **sync feel instant** bit'],
    ['a highlight', 'the ==sync feel instant== bit'],
    ['plain text', 'the sync feel instant bit'],
  ] as const) {
    test(`a double click on a closed line takes the word under it in ${kind}`, async ({ page }) => {
      // A line for each spot: ProseMirror counts a press near the last one as its third.
      const spots = ['sync', 'feel', 'instant'].flatMap((word) =>
        [0.2, 0.5, 0.8].map((part) => ({ word, part })),
      )
      const { ids } = await open(
        page,
        spots.map(() => text),
      )
      const taken: string[] = []
      for (const [i, { word, part }] of spots.entries()) {
        const box = await boxOf(row(page, ids[i]), word)
        // The middle one in the padding above the letters.
        const at = [
          box.x + box.width * part,
          part === 0.5 ? box.y - 2 : box.y + box.height / 2,
        ] as const
        await page.mouse.click(...at)
        await expect(editor(page)).toBeFocused()
        await caretSettled(page)
        await page.mouse.down({ clickCount: 2 })
        await page.mouse.up({ clickCount: 2 })
        await caretSettled(page)
        taken.push(await selected(page))
        await page.keyboard.press('Escape')
      }
      expect(taken).toEqual(spots.map(({ word }) => word))
    })
  }

  for (const close of ['Escape', 'Control+Enter']) {
    test(`a thought captured mid-sentence leaves the caret in the line (${close})`, async ({
      page,
    }) => {
      const { ids } = await open(page, ['The boat', 'Tail'])
      await focusBlockById(page, ids[0] as string)
      await page.keyboard.type(' leaves')
      await emitMockEvent(page, 'deeplink:capture', { kind: 'prefill', text: '' })
      const field = page.getByTestId('quick-capture-textarea')
      await expect(field).toBeFocused()
      await page.keyboard.type('Buy rope')
      await page.keyboard.press(close)
      await expect(activeRoleDialog(page)).toHaveCount(0)
      await expect(editor(page)).toBeFocused()
      await page.keyboard.type(' at noon')
      await expect(editor(page)).toHaveText('The boat leaves at noon')
    })
  }

  for (const [where, from, to] of [
    ['next', 1, 'XGamma'],
    ['previous', 2, 'BetaX'],
  ] as const) {
    test(`after /move the caret is in the ${where} block`, async ({ page }) => {
      const { ids } = await open(page, ['Alpha', 'Beta', 'Gamma'])
      await focusBlockById(page, ids[from] as string)
      await runSlashCommand(page, 'move', 'MOVE')
      const dialog = activeDialog(page)
      await dialog.getByRole('combobox').fill('Quick Notes')
      await dialog.getByRole('option', { name: /^Quick Notes/ }).click()
      await expect(dialog).toHaveCount(0)
      await expect(page.locator('[data-testid="sortable-block"]')).toHaveCount(2)
      await expect(editor(page)).toBeFocused()
      await page.keyboard.type('X')
      await expect(editor(page)).toHaveText(to)
    })
  }
})

test.describe('A line looks the same at rest and edited @editor @pages @attachments', () => {
  test('its picture stays, and the line below does not move', async ({ page }) => {
    const { ids } = await seedPage(page, TITLE, [
      [0, 'The lake'],
      [0, 'Tail'],
    ])
    await attachFile(page, ids[0] as string, 'lake.png', 'image/png', await png(page))
    await openPageByTitle(page, TITLE)
    const picture = page.getByTestId('image-resize-wrapper').locator('img')
    await expect(picture).toBeVisible()
    await picture.evaluate((el) => el.setAttribute('data-same', ''))
    const before = await boxOf(row(page, ids[1]), 'Tail')
    await focusBlockById(page, ids[0] as string)
    await expect(picture).toBeVisible()
    await expect(picture).toHaveAttribute('data-same')
    expect(await boxOf(row(page, ids[1]), 'Tail')).toEqual(before)
  })

  test('a pasted picture is drawn once', async ({ page }) => {
    const { ids } = await open(page, ['The lake', 'Tail'])
    await focusBlockById(page, ids[0] as string)
    const bytes = await png(page)
    const most = await editor(page).evaluate(async (el, base64) => {
      const file = new File([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], 'lake.png', {
        type: 'image/png',
      })
      const data = new DataTransfer()
      data.items.add(file)
      el.dispatchEvent(
        new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
      )
      // Longer than the pause after which the text is saved, which used to end the second copy.
      let seen = 0
      const until = performance.now() + 2000
      while (performance.now() < until) {
        await new Promise(requestAnimationFrame)
        seen = Math.max(
          seen,
          document.querySelectorAll('[data-testid="sortable-block"] img[alt="lake.png"]').length,
        )
      }
      return seen
    }, bytes.toString('base64'))
    expect(most).toBe(1)
  })

  test('its lines break in the same places', async ({ page }) => {
    const words = [
      'It is a truth universally acknowledged, that a single man in possession of a good fortune, must be in want of a wife. However little known the feelings or views of such a man may be on his first entering a neighbourhood, this truth is so well fixed in the minds of the surrounding families, that he is considered as the rightful property of some one or other of their daughters.',
      'My dear Mr. Bennet, said his lady to him one day, have you heard that Netherfield Park is let at last? Mr. Bennet replied that he had not. But it is, returned she; for Mrs. Long has just been here, and she told me all about it. Mr. Bennet made no answer. Do not you want to know who has taken it? cried his wife impatiently.',
      'Different offices sniff at the first fluffy waffle of the official affair; the staff find the baffling traffic difficult, so fifty-five of them left for the cliff before the final flight, which was fine, and the rest finished the coffee in the office on the fifth floor.',
    ]
    const { ids } = await open(page, words)
    const ends = (within: Locator) =>
      within.evaluate((root) => {
        const out: string[] = []
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
        let last = Number.NEGATIVE_INFINITY
        for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
          const text = node.textContent ?? ''
          for (const { index } of text.matchAll(/\S+/g)) {
            const range = document.createRange()
            range.setStart(node, index)
            range.setEnd(node, index + 1)
            const { top } = range.getBoundingClientRect()
            if (top - last > 8) out.push(text.slice(index, index + 12))
            last = top
          }
        }
        return out
      })
    for (const id of ids) {
      const atRest = await ends(row(page, id))
      expect(atRest.length).toBeGreaterThan(1)
      await focusBlockById(page, id)
      expect(await ends(editor(page))).toEqual(atRest)
      await page.keyboard.press('Escape')
    }
  })

  for (const [name, text] of [
    ['an attachment', 'see [the map](attachment:0000ATTACHMENT) before noon'],
    ['a web link', `see [the map](${HOME}) before noon`],
    ['a link part bold', `see [the **old** map](${HOME}) before noon`],
    ['two links side by side', `see [one](${HOME}/1)[two](${HOME}/2) before noon`],
    ['a link in code', `see [\`map\`](${HOME}) before noon`],
  ] as const) {
    test(`the words after ${name} hold still`, async ({ page }) => {
      const { ids } = await open(page, [text, 'Tail'])
      const atRest = await boxOf(row(page, ids[0]), 'before noon')
      await focusBlockById(page, ids[0] as string)
      const edited = await boxOf(editor(page), 'before noon')
      expect(Math.abs(edited.x - atRest.x)).toBeLessThan(0.6)
      expect(Math.abs(edited.y - atRest.y)).toBeLessThan(0.6)
    })
  }

  test('the block whose menu is open is tinted', async ({ page }) => {
    const { ids } = await open(page, ['Alpha', 'Beta'])
    const frame = page.locator(`[data-testid="sortable-block"]`).nth(1).getByTestId('block-frame')
    await expect(frame).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    await row(page, ids[1]).click({ button: 'right' })
    await expect(activeMenu(page)).toBeVisible()
    await activeMenu(page).getByRole('menuitem').first().hover()
    await frame.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)))
    expect(await frame.evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe(
      'rgba(0, 0, 0, 0)',
    )
  })
})
