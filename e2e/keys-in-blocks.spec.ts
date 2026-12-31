// @real-backend

import type { Page } from '@playwright/test'

import {
  activeSuggestionPopup,
  answerHeld,
  caretSettled,
  expect,
  focusBlockById,
  holdAnswer,
  ipc,
  openPage,
  openPageInNewTab,
  outlastUndoGroup,
  settleBackend,
  test,
  waitForBoot,
} from './helpers'
import {
  backendBlocks,
  caret,
  modeSwitch,
  openPageByTitle,
  PAGE_EDITOR,
  SCOPE,
  seedPage,
} from './page-mode'

/**
 * Enter, Backspace, Delete, the arrows and word selection do in blocks what they do in any
 * editor, and no key loses a word, a sub-item, a task or a date. Each test reads what is stored
 * (#8029).
 */

type Mode = 'Blocks' | 'Page'
type Row = readonly [depth: number, text: string]
const MODES = ['Blocks', 'Page'] as const
const TITLE = 'Keys in blocks'

const editor = (page: Page) => page.locator('[data-testid="block-editor"] [contenteditable="true"]')

/** A new page of `rows`, open in `mode`; the page's id and its blocks'. */
async function open(page: Page, mode: Mode, rows: readonly Row[]) {
  const seeded = await seedPage(page, TITLE, rows)
  await show(page, mode)
  return seeded
}

async function show(page: Page, mode: Mode): Promise<void> {
  await settleBackend(page)
  await openPageByTitle(page, TITLE)
  if (mode === 'Blocks') return
  await modeSwitch(page, 'Page').click()
  await page.locator(PAGE_EDITOR).waitFor()
}

/** Edit block `index` of `ids` with the caret `at` that many characters, or with `to` that range selected. */
async function edit(
  page: Page,
  mode: Mode,
  ids: string[],
  index: number,
  at: number | 'end',
  to?: number,
): Promise<void> {
  if (mode === 'Page') {
    await caret(page, index, at, to === undefined ? undefined : { index, offset: to })
    return
  }
  if ((await editor(page).count()) === 0 || (await editing(page)) !== ids[index]) {
    await focusBlockById(page, ids[index] as string)
  }
  await editor(page).evaluate(
    (el, { from, until }) => {
      const { editor: tiptap } = el as HTMLElement & {
        editor: {
          state: { doc: { content: { size: number } } }
          commands: { setTextSelection: (at: { from: number; to: number }) => boolean }
        }
      }
      const pos = (offset: number | 'end') =>
        offset === 'end' ? tiptap.state.doc.content.size - 1 : offset + 1
      tiptap.commands.setTextSelection({ from: pos(from), to: pos(until ?? from) })
    },
    { from: at, until: to },
  )
}

/** Every answer of the backend to `command` comes `ms` later. */
async function slow(page: Page, command: string, ms: number): Promise<void> {
  await page.evaluate(
    ([slowed, wait]) => {
      const tauri = (
        window as unknown as {
          __TAURI_INTERNALS__: { invoke: (...args: unknown[]) => Promise<unknown> }
        }
      ).__TAURI_INTERNALS__
      const { invoke } = tauri
      tauri.invoke = async (...args) => {
        const answer = await invoke(...args)
        if (args[0] === slowed) await new Promise((done) => setTimeout(done, wait))
        return answer
      }
    },
    [command, ms] as const,
  )
}

/** The id of the block being edited in block mode. */
const editing = (page: Page) =>
  page
    .locator('[data-block-id]', { has: editor(page) })
    .last()
    .getAttribute('data-block-id')

/** What is stored, a line per block: `>` per level, the text, and its task state. */
async function stored(page: Page, pageId: string): Promise<string[]> {
  const blocks = await backendBlocks(page, pageId)
  const { blocks: rows } = await ipc<{ blocks: { id: string; todo_state: string | null }[] }>(
    page,
    'load_page_subtree',
    { rootBlockId: pageId, scope: SCOPE },
  )
  const task = new Map(rows.map((row) => [row.id, row.todo_state]))
  return blocks.map(({ id, depth, text }) => {
    const state = task.get(id)
    return `${'>'.repeat(depth)}${text}${state ? ` {${state}}` : ''}`
  })
}

const expectStored = (page: Page, pageId: string, lines: string[]) =>
  expect.poll(() => stored(page, pageId)).toEqual(lines)

const setTask = (page: Page, blockId: string, state = 'TODO') =>
  ipc(page, 'set_todo_state', { blockId, state })

async function rowOf(page: Page, pageId: string, blockId: string) {
  const { blocks } = await ipc<{
    blocks: { id: string; content: string; due_date: string | null; priority: string | null }[]
  }>(page, 'load_page_subtree', { rootBlockId: pageId, scope: SCOPE })
  return blocks.find(({ id }) => id === blockId)
}

const selected = (page: Page) => page.evaluate(() => String(document.getSelection()))

test.beforeEach(async ({ page }) => {
  await waitForBoot(page)
})

for (const mode of MODES) {
  test.describe(`${mode} mode: the keys of any editor @editor @pages`, () => {
    test('Enter at the start of a line makes room above it and leaves the line whole', async ({
      page,
    }) => {
      const { pageId, ids } = await open(page, mode, [
        [0, 'Trip to Rome'],
        [1, 'Hotel'],
        [0, '## Plans'],
        [1, 'Museum'],
      ])
      await edit(page, mode, ids, 0, 0)
      await page.keyboard.press('Enter')
      await page.keyboard.type('A ')
      await page.keyboard.press('Home')
      await page.keyboard.press('ArrowUp')
      await caretSettled(page)
      await page.keyboard.type('Travel')
      await edit(page, mode, ids, mode === 'Page' ? 3 : 2, 0)
      await page.keyboard.press('Enter')
      await page.keyboard.type('B ')
      await page.keyboard.press('Home')
      await page.keyboard.press('ArrowUp')
      await caretSettled(page)
      await page.keyboard.type('Later')
      await page.keyboard.press('Escape')
      await expectStored(page, pageId, [
        'Travel',
        'A Trip to Rome',
        '>Hotel',
        'Later',
        '## B Plans',
        '>Museum',
      ])
      const after = await backendBlocks(page, pageId)
      expect(after.find(({ id }) => id === ids[0])?.text).toBe('A Trip to Rome')
      expect(after.find(({ id }) => id === ids[2])?.text).toBe('## B Plans')
    })

    test('Enter at the start of a task keeps its date and its state', async ({ page }) => {
      const { pageId, ids } = await seedPage(page, TITLE, [[0, 'Pay rent']])
      const [taskId = ''] = ids
      await setTask(page, taskId, 'DOING')
      await ipc(page, 'set_due_date', { blockId: taskId, date: '2026-12-31' })
      await show(page, mode)
      await edit(page, mode, ids, 0, 0)
      await page.keyboard.press('Enter')
      await expectStored(page, pageId, [' {TODO}', 'Pay rent {DOING}'])
      expect(await rowOf(page, pageId, taskId)).toMatchObject({
        content: 'Pay rent',
        due_date: '2026-12-31',
      })
    })

    test('Backspace takes back an Enter at the start: the line keeps its date and its links', async ({
      page,
    }) => {
      const { pageId, ids } = await seedPage(page, TITLE, [[0, 'Pay rent']])
      const link = `see ((${ids[0]}))`
      await ipc(page, 'create_block', {
        blockType: 'content',
        content: link,
        parentId: pageId,
        index: null,
        scope: SCOPE,
      })
      await ipc(page, 'set_due_date', { blockId: ids[0], date: '2027-01-15' })
      await show(page, mode)
      await edit(page, mode, ids, 0, 0)
      await page.keyboard.press('Enter')
      await page.keyboard.press('Backspace')
      await page.keyboard.type('Re')

      await expectStored(page, pageId, ['RePay rent', link])
      expect(await rowOf(page, pageId, ids[0] as string)).toMatchObject({ due_date: '2027-01-15' })
    })

    test('Backspace under an empty line takes that line away: the one below keeps its date, its links and its sub-lines', async ({
      page,
    }) => {
      const { pageId, ids } = await seedPage(page, TITLE, [
        [0, 'above'],
        [0, ''],
        [0, 'Pay rent'],
        [1, 'by card'],
        [0, ''],
        [1, 'Call the yard'],
        [2, 'at noon'],
        [1, 'and the harbour'],
      ])
      const [, , rent = '', , , yard = ''] = ids
      await ipc(page, 'create_block', {
        blockType: 'content',
        content: `see ((${rent}))`,
        parentId: pageId,
        index: null,
        scope: SCOPE,
      })
      for (const blockId of [rent, yard]) {
        await ipc(page, 'set_due_date', { blockId, date: '2027-01-15' })
      }
      await show(page, mode)
      await edit(page, mode, ids, 5, 0)
      await page.keyboard.press('Backspace')
      const joined = ['Call the yard', '>at noon', '>and the harbour', `see ((${rent}))`]
      const before = ['above', '', 'Pay rent', '>by card']
      await expectStored(page, pageId, [...before, ...joined])
      await edit(page, mode, ids, 2, 0)
      await page.keyboard.press('Backspace')
      await page.keyboard.type('Re')
      await page.keyboard.press('Escape')
      await expectStored(page, pageId, ['above', 'RePay rent', '>by card', ...joined])
      for (const id of [rent, yard]) {
        expect(await rowOf(page, pageId, id)).toMatchObject({ due_date: '2027-01-15' })
      }
    })

    for (const key of ['Backspace', 'Delete']) {
      /** Press `key` where it joins line `index` to the empty one above it. */
      const joinUp = async (page: Page, ids: string[], index: number) => {
        await (key === 'Backspace'
          ? edit(page, mode, ids, index, 0)
          : edit(page, mode, ids, index - 1, 'end'))
        await page.keyboard.press(key)
      }

      test(`${key} between an empty line and the next goes to the empty one where each carries something`, async ({
        page,
      }) => {
        const { pageId, ids } = await seedPage(page, TITLE, [
          [0, ''],
          [0, 'Call the yard'],
        ])
        const [linked = '', yard = ''] = ids
        const link = `see ((${linked}))`
        await ipc(page, 'create_block', {
          blockType: 'content',
          content: link,
          parentId: pageId,
          index: null,
          scope: SCOPE,
        })
        await ipc(page, 'set_due_date', { blockId: yard, date: '2027-01-15' })
        await show(page, mode)
        await joinUp(page, ids, 1)
        // Block mode asks what each carries before the caret goes.
        if (mode === 'Blocks') await expect.poll(() => editing(page)).toBe(linked)
        await page.keyboard.type('Then')
        await page.keyboard.press('Escape')
        await expectStored(page, pageId, ['Then', 'Call the yard', link])
        expect(await rowOf(page, pageId, linked)).toMatchObject({ content: 'Then' })
        expect(await rowOf(page, pageId, yard)).toMatchObject({ due_date: '2027-01-15' })
      })

      test(`${key} between a dated empty line and the next puts the text in the dated one`, async ({
        page,
      }) => {
        const { pageId, ids } = await seedPage(page, TITLE, [
          [0, ''],
          [0, 'Pay rent'],
          [1, 'by card'],
        ])
        const dated = ids[0] as string
        await ipc(page, 'set_due_date', { blockId: dated, date: '2027-01-15' })
        await show(page, mode)
        await joinUp(page, ids, 1)
        await expectStored(page, pageId, ['Pay rent', '>by card'])
        const due = { due_date: '2027-01-15' }
        expect(await rowOf(page, pageId, dated)).toMatchObject({ content: 'Pay rent', ...due })
        await page.keyboard.press('Control+z')
        await expectStored(page, pageId, ['', 'Pay rent', '>by card'])
        expect(await rowOf(page, pageId, dated)).toMatchObject({ content: '', ...due })
      })

      test(`${key} between a heading, a quote or spaces with no text and a dated line keeps the date`, async ({
        page,
      }) => {
        const { pageId, ids } = await seedPage(page, TITLE, [
          [0, 'top'],
          [0, '## '],
          [0, 'Pay rent'],
          [0, '> '],
          [0, 'Call the yard'],
          [0, '  '],
          [0, 'Buy paint'],
        ])
        for (const index of [2, 4, 6])
          await ipc(page, 'set_due_date', { blockId: ids[index], date: '2027-01-15' })
        await show(page, mode)
        for (const index of [6, 4, 2]) {
          await joinUp(page, ids, index)
          await expect.poll(async () => (await stored(page, pageId)).length).toBe(3 + index / 2)
        }
        await page.keyboard.press('Escape')
        await expectStored(page, pageId, ['top', 'Pay rent', 'Call the yard', 'Buy paint'])
        for (const index of [2, 4, 6])
          expect(await rowOf(page, pageId, ids[index] as string)).toMatchObject({
            due_date: '2027-01-15',
          })
      })

      test(`${key} between an empty heading or callout and a plain line puts the text in it`, async ({
        page,
      }) => {
        const { pageId, ids } = await seedPage(page, TITLE, [
          [0, '## '],
          [0, 'Rent'],
          [0, '> [!warning] '],
          [0, 'Late fees'],
        ])
        await show(page, mode)
        await joinUp(page, ids, 3)
        await joinUp(page, ids, 1)
        await expect.poll(async () => (await stored(page, pageId)).length).toBe(2)
        const [heading, callout] = await stored(page, pageId)
        expect(heading).toBe('## Rent')
        expect(callout).toMatch(/^> \[!warning\]\s+Late fees$/i)
      })

      test(`${key} puts a plain line in an empty heading, quote or callout, which keeps what it has`, async ({
        page,
      }) => {
        const { pageId, ids } = await seedPage(page, TITLE, [
          [0, '## '],
          [0, 'Rent'],
          [0, '> '],
          [0, 'Dues'],
          [0, '> [!warning] '],
          [0, 'Late fees'],
          [0, '## '],
          [0, 'Repairs'],
        ])
        const due = { due_date: '2027-01-15' }
        for (const index of [0, 2, 4])
          await ipc(page, 'set_due_date', { blockId: ids[index], date: due.due_date })
        await setTask(page, ids[6] as string)
        await show(page, mode)
        for (const index of [7, 5, 3, 1]) {
          await joinUp(page, ids, index)
          await expect
            .poll(async () => (await stored(page, pageId)).length)
            .toBe(4 + (index - 1) / 2)
        }
        await page.keyboard.type('+')
        await page.keyboard.press('Escape')
        await expect.poll(async () => (await stored(page, pageId))[0]).toBe('## +Rent')
        const [, quote, callout, task] = await stored(page, pageId)
        expect(quote).toBe('> Dues')
        expect(callout).toMatch(/^> \[!warning\]\s+Late fees$/i)
        expect(task).toBe('## Repairs {TODO}')
        for (const index of [0, 2, 4])
          expect(await rowOf(page, pageId, ids[index] as string)).toMatchObject(due)
      })

      test(`one Ctrl+Z after ${key} took an empty line away brings it back`, async ({ page }) => {
        const { pageId, ids } = await seedPage(page, TITLE, [
          [0, ''],
          [1, 'Pay rent'],
          [2, 'by card'],
          [2, 'in full'],
        ])
        const rent = ids[1] as string
        await ipc(page, 'set_due_date', { blockId: rent, date: '2027-01-15' })
        await show(page, mode)
        await joinUp(page, ids, 1)
        await expectStored(page, pageId, ['Pay rent', '>by card', '>in full'])
        expect(await rowOf(page, pageId, rent)).toMatchObject({ due_date: '2027-01-15' })
        await page.keyboard.press('Control+z')
        await expectStored(page, pageId, ['', '>Pay rent', '>>by card', '>>in full'])
        expect(await rowOf(page, pageId, rent)).toMatchObject({ due_date: '2027-01-15' })
      })
    }

    for (const [what, blank] of [
      ['task', ''],
      ['heading', '## '],
    ] as const) {
      test(`Delete on an empty ${what} takes it away and leaves a divider or a done task as it is`, async ({
        page,
      }) => {
        const { pageId, ids } = await seedPage(page, TITLE, [
          [0, blank],
          [0, '---'],
          [0, blank],
          [0, 'paid'],
        ])
        const [first, , second, paid] = ids as [string, string, string, string]
        if (what === 'task') for (const id of [first, second]) await setTask(page, id)
        await setTask(page, paid, 'DONE')
        await show(page, mode)
        for (const [index, left] of [
          [2, 3],
          [0, 2],
        ] as const) {
          await edit(page, mode, ids, index, 0)
          await page.keyboard.press('Delete')
          await expect.poll(async () => (await stored(page, pageId)).length).toBe(left)
        }
        await page.keyboard.press('Escape')
        await expectStored(page, pageId, ['---', 'paid {DONE}'])
      })
    }

    if (mode === 'Page') {
      test('Delete in an empty callout keeps the date below, and in a folded empty line first takes the checkbox off', async ({
        page,
      }) => {
        const { pageId, ids } = await seedPage(page, TITLE, [
          [0, '> [!warning] '],
          [0, 'Late fees'],
          [0, ''],
          [1, 'hidden'],
          [0, 'paid'],
        ])
        await ipc(page, 'set_due_date', { blockId: ids[1], date: '2027-01-15' })
        await setTask(page, ids[4] as string, 'DONE')
        await show(page, mode)
        await edit(page, mode, ids, 0, 'end')
        await page.keyboard.press('Delete')
        await expect.poll(async () => (await stored(page, pageId)).length).toBe(4)
        const [first] = await backendBlocks(page, pageId)
        expect(await rowOf(page, pageId, first?.id as string)).toMatchObject({
          due_date: '2027-01-15',
        })

        const fold = page.locator(`[data-page-block-id="${ids[2]}"]`)
        await fold.hover()
        await fold.getByTestId('collapse-toggle').click()
        await expect(page.getByText('hidden')).toBeHidden()
        await caret(page, 1, 0)
        await page.keyboard.press('Delete')
        await page.keyboard.press('Escape')
        await expect
          .poll(async () => (await stored(page, pageId)).slice(1))
          .toEqual(['', '>hidden', 'paid'])
      })
    }

    test('Backspace in the lower of two empty lines keeps the one with a date', async ({
      page,
    }) => {
      const { pageId, ids } = await seedPage(page, TITLE, [
        [0, 'one'],
        [0, ''],
        [0, ''],
        [0, 'two'],
      ])
      const dated = ids[2] as string
      await ipc(page, 'set_due_date', { blockId: dated, date: '2027-01-15' })
      await show(page, mode)
      await edit(page, mode, ids, 2, 0)
      await page.keyboard.press('Backspace')
      await page.keyboard.type('Pay')
      await page.keyboard.press('Escape')
      await expectStored(page, pageId, ['one', 'Pay', 'two'])
      expect(await rowOf(page, pageId, dated)).toMatchObject({ due_date: '2027-01-15' })
    })

    test('Enter after a list with no result starts the next line and keeps the words', async ({
      page,
    }) => {
      const { pageId, ids } = await open(page, mode, [[0, 'first']])
      await edit(page, mode, ids, 0, 'end')
      await page.keyboard.press('Enter')
      await page.keyboard.type('see /zzqq', { delay: 25 })
      await expect(activeSuggestionPopup(page)).toContainText('No results')
      await page.keyboard.press('Enter')
      await page.keyboard.type('next thing', { delay: 25 })
      await page.keyboard.press('Escape')
      await expectStored(page, pageId, ['first', 'see /zzqq', 'next thing'])
    })

    test('Enter replaces the selected words', async ({ page }) => {
      const { pageId, ids } = await open(page, mode, [[0, 'one two three']])
      await edit(page, mode, ids, 0, 4, 7)
      await page.keyboard.press('Enter')
      await page.keyboard.type('X')
      await page.keyboard.press('Escape')
      await expectStored(page, pageId, ['one ', 'X three'])
    })

    test('Ctrl+Shift+arrow selects a word and the line stays where it is', async ({ page }) => {
      const { pageId, ids } = await open(page, mode, [
        [0, 'above'],
        [0, 'one two three'],
      ])
      await edit(page, mode, ids, 1, 'end')
      await page.keyboard.press('Control+Shift+ArrowLeft')
      await expect.poll(() => selected(page)).toBe('three')
      await page.keyboard.press('Control+Shift+ArrowLeft')
      await expect.poll(() => selected(page)).toBe('two three')
      await page.keyboard.press('Control+Shift+ArrowRight')
      await expect.poll(async () => (await selected(page)).trim()).toBe('three')
      await expectStored(page, pageId, ['above', 'one two three'])
    })

    test('Backspace at the start of a task takes the checkbox off, then joins', async ({
      page,
    }) => {
      const { pageId, ids } = await seedPage(page, TITLE, [
        [0, 'Call the yard'],
        [0, 'Pay the dues'],
      ])
      const taskId = ids[1] as string
      await setTask(page, taskId)
      await ipc(page, 'set_priority', { blockId: taskId, level: '1' })
      await ipc(page, 'set_due_date', { blockId: taskId, date: '2026-12-31' })
      await show(page, mode)
      await edit(page, mode, ids, 1, 0)
      await page.keyboard.press('Backspace')
      await expectStored(page, pageId, ['Call the yard', 'Pay the dues'])
      expect(await rowOf(page, pageId, taskId)).toMatchObject({
        due_date: '2026-12-31',
        priority: '1',
      })
      await page.keyboard.press('Backspace')
      await page.keyboard.type('|')
      await page.keyboard.press('Escape')
      await expectStored(page, pageId, ['Call the yard|Pay the dues'])
    })

    test('Delete at the end of a line joins the next one, a task after its checkbox', async ({
      page,
    }) => {
      const { pageId, ids } = await seedPage(page, TITLE, [
        [0, 'Call the '],
        [0, 'harbour'],
        [1, 'at noon'],
        [0, 'Pay the dues'],
      ])
      await setTask(page, ids[3] as string)
      await show(page, mode)
      await edit(page, mode, ids, 0, 'end')
      await page.keyboard.press('Delete')
      await page.keyboard.type('|')
      await page.keyboard.press('Escape')
      await expectStored(page, pageId, ['Call the |harbour', '>at noon', 'Pay the dues {TODO}'])
      await edit(page, mode, [ids[0] as string, ids[2] as string], 1, 'end')
      await page.keyboard.press('Delete')
      await expectStored(page, pageId, ['Call the |harbour', '>at noon', 'Pay the dues'])
      await page.keyboard.press('Delete')
      await page.keyboard.press('Escape')
      await expectStored(page, pageId, ['Call the |harbour', '>at noonPay the dues'])
    })

    for (const key of ['Delete', 'Backspace']) {
      test(`${key} that joins a line with sub-lines to a folded one unfolds it, so they stay in view`, async ({
        page,
      }) => {
        const { pageId, ids } = await open(page, mode, [
          [0, 'Call the '],
          [1, 'at noon'],
          [0, 'harbour'],
          [1, 'about the boat'],
        ])
        const row = mode === 'Page' ? 'data-page-block-id' : 'data-block-id'
        const folded = page.locator(`[${row}="${ids[0]}"]`).first()
        await folded.hover()
        await folded.getByTestId('collapse-toggle').click()
        await expect(page.getByText('at noon')).toBeHidden()
        await edit(page, mode, ids, key === 'Delete' ? 0 : 2, key === 'Delete' ? 'end' : 0)
        await page.keyboard.press(key)
        await expectStored(page, pageId, ['Call the harbour', '>at noon', '>about the boat'])
        await expect(page.getByText('about the boat')).toBeVisible()
        await expect(page.getByText('at noon')).toBeVisible()
      })
    }

    test('Delete that joins a section to a folded heading unfolds it, so the section stays in view', async ({
      page,
    }) => {
      const { pageId, ids } = await open(page, mode, [
        [0, '# Harbour'],
        [0, 'the boat'],
        [0, '# Dues'],
        [0, 'paid in May'],
      ])
      const row = mode === 'Page' ? 'data-page-block-id' : 'data-block-id'
      const folded = page.locator(`[${row}="${ids[0]}"]`).first()
      await folded.hover()
      await folded.getByTestId('collapse-toggle').click()
      await expect(page.getByText('the boat')).toBeHidden()
      await edit(page, mode, ids, 0, 'end')
      await page.keyboard.press('Delete')
      await expect
        .poll(async () => stored(page, pageId))
        .toEqual(['# HarbourDues', 'the boat', 'paid in May'])
      await expect(page.getByText('paid in May')).toBeVisible()
    })

    test('Enter on an empty indented line moves it out a level at a time', async ({ page }) => {
      const { pageId, ids } = await open(page, mode, [
        [0, 'Groceries'],
        [1, 'Dairy'],
        [2, 'Milk'],
      ])
      await edit(page, mode, ids, 2, 'end')
      for (let press = 0; press < 3; press += 1) await page.keyboard.press('Enter')
      await page.keyboard.type('Next topic')
      await page.keyboard.press('Escape')
      await expectStored(page, pageId, ['Groceries', '>Dairy', '>>Milk', 'Next topic'])
    })

    test('Ctrl+Tab goes to the next tab from inside the text', async ({ page }) => {
      await seedPage(page, 'Another page', [[0, 'elsewhere']])
      const { pageId, ids } = await open(page, mode, [
        [0, 'above'],
        [0, 'below'],
      ])
      const tabs = page.getByRole('tablist', { name: 'Editor tabs' }).getByRole('tab')
      await openPageInNewTab(page, 'Another page')
      await expect(tabs).toHaveCount(2)
      await tabs.nth(0).click()
      await expect(tabs.nth(0)).toHaveAttribute('aria-selected', 'true')
      if (mode === 'Page') await page.locator(PAGE_EDITOR).waitFor()
      await edit(page, mode, ids, 1, 'end')
      await page.keyboard.press('Control+Tab')
      await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true')
      await expectStored(page, pageId, ['above', 'below'])
    })
  })
}

test('a heading key keeps the selection over a quote and a list @editor @pages', async ({
  page,
}) => {
  const { pageId } = await open(page, 'Page', [
    [0, 'my intro'],
    [0, '> quoted words'],
    [0, '- one\n- two'],
    [0, 'last'],
  ])
  await caret(page, 0, 3, { index: 2, offset: 'end' })
  const words = (await selected(page)).replaceAll(/\s+/g, ' ')
  expect(words).toBe('intro quoted words one two')
  await page.keyboard.press('Control+Alt+2')
  await expect.poll(async () => (await stored(page, pageId))[1]).toBe('## quoted words')
  expect((await selected(page)).replaceAll(/\s+/g, ' ')).toBe(words)
})

test.describe('The keys of any editor, in blocks alone @editor @pages', () => {
  test('words typed on a new line are stored when the block is left at once', async ({ page }) => {
    const { pageId, ids } = await open(page, 'Blocks', [[0, 'first']])
    await edit(page, 'Blocks', ids, 0, 'end')
    await page.keyboard.press('Enter')
    // Two paragraphs in one block, as a paste into a list or an Enter inside it leaves them.
    await editor(page).evaluate((el) => {
      const { commands } = (
        el as HTMLElement & { editor: { commands: { insertContent: (c: unknown) => boolean } } }
      ).editor
      commands.insertContent([
        { type: 'paragraph', content: [{ type: 'text', text: 'done' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'next thing' }] },
      ])
    })
    await page.keyboard.press('Escape')
    await expectStored(page, pageId, ['first', 'done', 'next thing'])
  })

  test('Backspace takes back an Enter at the start of a dated task', async ({ page }) => {
    const { pageId, ids } = await seedPage(page, TITLE, [[0, 'Pay rent']])
    await setTask(page, ids[0] as string)
    await ipc(page, 'set_due_date', { blockId: ids[0], date: '2027-01-15' })
    await show(page, 'Blocks')
    await edit(page, 'Blocks', ids, 0, 0)
    await page.keyboard.press('Enter')
    await expectStored(page, pageId, [' {TODO}', 'Pay rent {TODO}'])
    // The first takes the line's checkbox off, the second the empty task above, whose checkbox it gets.
    await page.keyboard.press('Backspace')
    await expectStored(page, pageId, [' {TODO}', 'Pay rent'])
    await outlastUndoGroup(page)
    await page.keyboard.press('Backspace')

    await expectStored(page, pageId, ['Pay rent {TODO}'])
    expect(await rowOf(page, pageId, ids[0] as string)).toMatchObject({ due_date: '2027-01-15' })
    await page.keyboard.press('Control+z')
    await expectStored(page, pageId, [' {TODO}', 'Pay rent'])
  })

  for (const key of ['Tab', 'ArrowUp']) {
    test(`${key} at once after a taken back Enter loses nothing`, async ({ page }) => {
      const { pageId, ids } = await open(page, 'Blocks', [
        [0, 'Alpha'],
        [0, 'Beta'],
        [1, 'kid'],
      ])
      await edit(page, 'Blocks', ids, 1, 0)
      await page.keyboard.press('Enter')
      await page.keyboard.press('Backspace')
      await page.keyboard.press(key)
      if (key === 'Tab') {
        await expectStored(page, pageId, ['Alpha', '>Beta', '>>kid'])
        return
      }
      await page.keyboard.type('word')
      await page.keyboard.press('Escape')
      await settleBackend(page)
      // The arrow reaches the empty line or, once that is gone, Alpha.
      const text = await stored(page, pageId)
      expect(text.join(' ')).toMatch(/^(Alpha word|wordAlpha|Alphaword) Beta >kid$/)
    })
  }

  test('one Ctrl+Z after a taken back Enter gives the numbered line back and takes the number off', async ({
    page,
  }) => {
    const { pageId, ids } = await seedPage(page, TITLE, [[0, 'Beta']])
    const style = async (id: string) =>
      (await ipc<{ key: string }[]>(page, 'get_properties', { blockId: id })).some(
        ({ key }) => key === 'listStyle',
      )
    await ipc(page, 'set_property', {
      blockId: ids[0],
      key: 'listStyle',
      value: {
        value_text: 'ordered',
        value_num: null,
        value_date: null,
        value_ref: null,
        value_bool: null,
      },
    })
    await show(page, 'Blocks')
    await edit(page, 'Blocks', ids, 0, 0)
    await page.keyboard.press('Enter')
    await expectStored(page, pageId, ['', 'Beta'])
    await page.keyboard.press('Backspace')
    await expect.poll(() => style(ids[0] as string)).toBe(false)
    await outlastUndoGroup(page)
    await page.keyboard.press('Backspace')
    await expectStored(page, pageId, ['Beta'])
    await expect.poll(() => style(ids[0] as string)).toBe(true)
    await page.keyboard.press('Control+z')
    await expectStored(page, pageId, ['', 'Beta'])
    await expect.poll(() => style(ids[0] as string)).toBe(false)
  })

  test('Enter before a typed property shows what is stored of the line', async ({ page }) => {
    const { pageId, ids } = await open(page, 'Blocks', [[0, 'red']])
    await edit(page, 'Blocks', ids, 0, 0)
    await page.keyboard.type('color:: ')
    await page.keyboard.press('Home')
    await page.keyboard.press('Enter')
    await expect(editor(page)).toHaveText('')
    await page.keyboard.type('!')
    await expectStored(page, pageId, ['', '!'])
  })

  test('zooming into an empty line leaves a line to write on', async ({ page }) => {
    const { pageId, ids } = await open(page, 'Blocks', [[0, 'Alpha']])
    await edit(page, 'Blocks', ids, 0, 'end')
    await page.keyboard.press('Enter')
    await page.keyboard.press('Alt+.')
    await expect(page.locator('[data-zoom-crumb]').first()).toBeVisible()
    await settleBackend(page)
    await expect(editor(page)).toBeFocused()
    await page.keyboard.type('hello words')
    await expectStored(page, pageId, ['Alpha', '', '>hello words'])
    // The same from the line the zoom made.
    await page.keyboard.press('Enter')
    await page.keyboard.press('Alt+.')
    await settleBackend(page)
    await expect(editor(page)).toBeFocused()
    await page.keyboard.type('and more')
    await expectStored(page, pageId, ['Alpha', '', '>hello words', '>', '>>and more'])
  })

  test('the arrows step from the end of a line to the start of the next and back', async ({
    page,
  }) => {
    const { pageId, ids } = await open(page, 'Blocks', [
      [0, 'one'],
      [0, 'two'],
    ])
    await edit(page, 'Blocks', ids, 0, 'end')
    await page.keyboard.press('ArrowRight')
    await expect.poll(() => editing(page)).toBe(ids[1])
    await caretSettled(page)
    await page.keyboard.type('+')
    await expect(editor(page)).toHaveText('+two')
    await edit(page, 'Blocks', ids, 1, 0)
    await page.keyboard.press('ArrowLeft')
    await expect.poll(() => editing(page)).toBe(ids[0])
    await caretSettled(page)
    await page.keyboard.type('+')
    await page.keyboard.press('Escape')
    await expectStored(page, pageId, ['one+', '+two'])
  })

  test('Delete on an empty line takes the line away and keeps the next as it is', async ({
    page,
  }) => {
    const { pageId, ids } = await seedPage(page, TITLE, [
      [0, 'gone'],
      [0, 'Pay the dues'],
      [1, 'by card'],
    ])
    await setTask(page, ids[1] as string)
    await show(page, 'Blocks')
    await edit(page, 'Blocks', ids, 0, 0, 4)
    await page.keyboard.press('Delete')
    await page.keyboard.press('Delete')
    await page.keyboard.type('+')
    await page.keyboard.press('Escape')
    await expectStored(page, pageId, ['+Pay the dues {TODO}', '>by card'])
  })

  test('letters typed before Backspace has joined a line into a dated heading stay in order', async ({
    page,
  }) => {
    const { pageId, ids } = await seedPage(page, TITLE, [
      [0, '## '],
      [0, 'list'],
    ])
    await ipc(page, 'set_due_date', { blockId: ids[0], date: '2027-01-15' })
    await show(page, 'Blocks')
    await edit(page, 'Blocks', ids, 1, 0)
    await holdAnswer(page, 'get_properties')
    await page.keyboard.press('Backspace')
    await page.keyboard.type('Read')
    await answerHeld(page)
    await expect.poll(() => editing(page)).toBe(ids[0])
    await page.keyboard.type('ing ')
    await page.keyboard.press('Escape')
    await expectStored(page, pageId, ['## Reading list'])
  })

  test('Backspace and Delete pressed fast over empty lines each take one, and the word lands after', async ({
    page,
  }) => {
    const { pageId, ids } = await open(page, 'Blocks', [
      [0, 'one'],
      [0, ''],
      [0, ''],
      [0, ''],
      [0, 'two'],
      [0, ''],
      [0, ''],
      [0, 'three'],
    ])
    await edit(page, 'Blocks', ids, 3, 0)
    for (let i = 0; i < 3; i += 1) await page.keyboard.press('Backspace')
    await page.keyboard.type('X')
    await expectStored(page, pageId, ['oneX', 'two', '', '', 'three'])
    await edit(page, 'Blocks', ids, 5, 0)
    await holdAnswer(page, 'get_properties')
    await page.keyboard.press('Delete')
    await page.keyboard.press('Delete')
    await page.keyboard.type('Y')
    await answerHeld(page)
    await expect(editor(page)).toHaveText('Ythree')
    await page.keyboard.press('Escape')
    await expectStored(page, pageId, ['oneX', 'two', 'Ythree'])
  })

  test('Delete pressed fast over empty tasks takes each, and the word lands after', async ({
    page,
  }) => {
    const { pageId, ids } = await seedPage(page, TITLE, [
      [0, 'one'],
      [0, ''],
      [0, ''],
      [0, ''],
      [0, 'two'],
    ])
    for (const index of [1, 2]) await setTask(page, ids[index] as string)
    await show(page, 'Blocks')
    await edit(page, 'Blocks', ids, 1, 0)
    await slow(page, 'get_properties', 60)
    for (let i = 0; i < 3; i += 1) await page.keyboard.press('Delete')
    await page.keyboard.type('X')
    await expect(editor(page)).toHaveText('Xtwo')
    await page.keyboard.press('Escape')
    await expect.poll(async () => (await stored(page, pageId)).length).toBe(2)
  })

  test('what is typed right after Delete in an empty task is all there, in order, and kept by Escape', async ({
    page,
  }) => {
    const { pageId, ids } = await seedPage(page, TITLE, [
      [0, ''],
      [0, 'two'],
      [0, ''],
      [1, 'four'],
    ])
    await setTask(page, ids[0] as string)
    await show(page, 'Blocks')
    for (const command of ['get_properties', 'delete_block', 'set_todo_state', 'move_blocks_batch'])
      await slow(page, command, 60)
    await edit(page, 'Blocks', ids, 2, 0)
    await page.keyboard.press('Delete')
    await page.keyboard.type('Re', { delay: 20 })
    await page.keyboard.press('Escape')
    await expectStored(page, pageId, [' {TODO}', 'two', 'Refour'])
    await edit(page, 'Blocks', ids, 0, 0)
    await page.keyboard.press('Delete')
    await page.keyboard.type('abcdefghijklmnopqrst', { delay: 15 })
    await page.keyboard.press('Escape')
    await expectStored(page, pageId, ['abcdefghijklmnopqrsttwo {TODO}', 'Refour'])
  })

  test('a word typed after Delete in an empty line over a heading, and left, is a line of its own', async ({
    page,
  }) => {
    const { pageId, ids } = await open(page, 'Blocks', [
      [0, ''],
      [0, '## Rent'],
    ])
    await edit(page, 'Blocks', ids, 0, 0)
    await holdAnswer(page, 'get_properties')
    await page.keyboard.press('Delete')
    await page.keyboard.type('Pay')
    await page.keyboard.press('Escape')
    await answerHeld(page)
    await expectStored(page, pageId, ['Pay', '## Rent'])
  })

  test('Delete joins nothing before a divider, code or a folded line', async ({ page }) => {
    const rows: Row[] = [
      [0, 'a'],
      [0, '---'],
      [0, 'b'],
      [0, '```\ncode\n```'],
      [0, 'c'],
      [0, 'folded'],
      [1, 'hidden'],
    ]
    const { pageId, ids } = await open(page, 'Blocks', rows)
    const texts = rows.map(([depth, text]) => '>'.repeat(depth) + text)
    await edit(page, 'Blocks', ids, 5, 'end')
    await page.keyboard.press('Control+.')
    await page.keyboard.press('Escape')
    for (const index of [0, 2, 4]) {
      await edit(page, 'Blocks', ids, index, 'end')
      await page.keyboard.press('Delete')
      await page.keyboard.type('|')
      await page.keyboard.press('Escape')
      texts[index] += '|'
      await expectStored(page, pageId, texts)
    }
  })

  test('one Ctrl+Z takes back a Delete that joined two lines', async ({ page }) => {
    const { pageId, ids } = await open(page, 'Blocks', [
      [0, 'one'],
      [0, 'two'],
      [1, 'under two'],
    ])
    await outlastUndoGroup(page)
    await edit(page, 'Blocks', ids, 0, 'end')
    await page.keyboard.press('Delete')
    await expectStored(page, pageId, ['onetwo', '>under two'])
    await page.keyboard.press('Control+z')
    await expectStored(page, pageId, ['one', 'two', '>under two'])
  })

  test('one Ctrl+Z takes back an Enter at the start of a line', async ({ page }) => {
    const { pageId, ids } = await open(page, 'Blocks', [[0, 'one']])
    await edit(page, 'Blocks', ids, 0, 'end')
    await page.keyboard.type(' two')
    await expectStored(page, pageId, ['one two'])
    await outlastUndoGroup(page)
    await edit(page, 'Blocks', ids, 0, 0)
    await page.keyboard.press('Enter')
    await expectStored(page, pageId, ['', 'one two'])
    await page.keyboard.press('Control+z')
    await expectStored(page, pageId, ['one two'])
  })

  for (const [way, leave] of [
    [
      'Escape',
      async (page: Page) => {
        await page.keyboard.press('Escape')
        await page.keyboard.press('Escape')
      },
    ],
    ['Home', (page: Page) => page.locator('[data-zoom-crumb="home"]').click()],
    ['another page', (page: Page) => openPage(page, 'Getting Started')],
  ] as const) {
    test(`a look inside a line with nothing under it, left by ${way}, writes nothing`, async ({
      page,
    }) => {
      const { pageId, ids } = await open(page, 'Blocks', [
        [0, 'one'],
        [0, 'two'],
      ])
      await edit(page, 'Blocks', ids, 0, 'end')
      await page.keyboard.press('Alt+.')
      await expect(page.locator('[data-zoom-crumb]').first()).toBeVisible()
      await expect.poll(async () => (await stored(page, pageId)).length).toBe(3)
      // Or one undo takes the line's making and its going together.
      await outlastUndoGroup(page)
      await leave(page)
      await expect(page.locator('[data-zoom-crumb]')).toHaveCount(0)
      await expectStored(page, pageId, ['one', 'two'])
      await page.keyboard.press('Control+z')
      await settleBackend(page)
      await expectStored(page, pageId, ['one', 'two'])
    })
  }

  for (const [way, leave] of [
    ['Home', (page: Page) => page.getByRole('button', { name: 'Exit zoom' }).first().click()],
    ['another page', (page: Page) => openPage(page, 'Getting Started')],
  ] as const) {
    test(`a look inside a new empty line, left by ${way}, leaves no line behind`, async ({
      page,
    }) => {
      const { pageId, ids } = await open(page, 'Blocks', [
        [0, 'one'],
        [0, 'two'],
      ])
      await edit(page, 'Blocks', ids, 0, 'end')
      await page.keyboard.press('Enter')
      await page.keyboard.press('Alt+.')
      await expect(page.locator('[data-zoom-crumb]').first()).toBeVisible()
      await expectStored(page, pageId, ['one', '', '>', 'two'])
      await leave(page)
      await expectStored(page, pageId, ['one', 'two'])
    })
  }

  test('the line a look inside made is off the page before the backend has answered', async ({
    page,
  }) => {
    const { pageId, ids } = await open(page, 'Blocks', [
      [0, 'one'],
      [0, 'two'],
    ])
    await edit(page, 'Blocks', ids, 0, 'end')
    await page.keyboard.press('Alt+.')
    await expect(page.locator('[data-zoom-crumb]').first()).toBeVisible()
    await expect(page.locator('.ProseMirror-focused')).toBeVisible()
    const lines = page.getByTestId('sortable-block')
    await expect(lines).toHaveCount(1)
    await holdAnswer(page, 'undo_ops')
    await page.getByRole('button', { name: 'Exit zoom' }).first().click()
    await expect(lines).toHaveText(['one', 'two'])
    await answerHeld(page)
    await expectStored(page, pageId, ['one', 'two'])
  })

  test('words erased from the first line of a look inside a line come back with one Ctrl+Z', async ({
    page,
  }) => {
    const { pageId, ids } = await open(page, 'Blocks', [
      [0, 'one'],
      [0, 'two'],
    ])
    await edit(page, 'Blocks', ids, 0, 'end')
    await page.keyboard.press('Alt+.')
    await expect(page.locator('[data-zoom-crumb]').first()).toBeVisible()
    await expect.poll(async () => (await stored(page, pageId)).length).toBe(3)
    await page.keyboard.type('words')
    await page.keyboard.press('Enter')
    await page.keyboard.type('more')
    await expectStored(page, pageId, ['one', '>words', '>more', 'two'])
    await outlastUndoGroup(page)
    await page.keyboard.press('ArrowUp')
    await expect(page.locator('.ProseMirror-focused')).toHaveText('words')
    await caretSettled(page)
    await page.keyboard.press('Control+a')
    await page.keyboard.press('Backspace')
    await page.getByRole('button', { name: 'Exit zoom' }).first().click()
    await expectStored(page, pageId, ['one', '>more', 'two'])
    await page.keyboard.press('Control+z')
    await expectStored(page, pageId, ['one', '>words', '>more', 'two'])
  })

  test('keys pressed right after a Backspace all act', async ({ page }) => {
    const { pageId, ids } = await open(page, 'Blocks', [
      [0, 'one'],
      [0, ''],
      [0, ''],
      [0, 'two'],
      [0, 'three'],
    ])
    const press = (...keys: string[]) => Promise.all(keys.map((key) => page.keyboard.press(key)))
    // Two empty lines go, then the line joins, then parts again.
    await edit(page, 'Blocks', ids, 3, 0)
    await press('Backspace', 'Backspace')
    await expectStored(page, pageId, ['one', 'two', 'three'])
    await press('Backspace', 'Enter')
    await expectStored(page, pageId, ['one', 'two', 'three'])
    await page.keyboard.type('+')
    await page.keyboard.press('Escape')
    await expectStored(page, pageId, ['one', '+two', 'three'])
  })

  for (const key of ['Backspace', 'Delete']) {
    test(`${key} right after an Enter that parts several paragraphs takes no line away`, async ({
      page,
    }) => {
      const { pageId, ids } = await open(page, 'Blocks', [
        [0, 'intro\n- a'],
        [0, 'below'],
      ])
      await edit(page, 'Blocks', ids, 0, 'end')
      await page.keyboard.press('Enter')
      await page.keyboard.press('Enter')
      await page.keyboard.type('after')
      await Promise.all([page.keyboard.press('Enter'), page.keyboard.press(key)])
      await page.keyboard.press('Escape')
      await expectStored(page, pageId, ['intro', '- a', 'after', 'below'])
    })
  }

  test('Backspace joins a line at the end of several paragraphs', async ({ page }) => {
    const { pageId, ids } = await open(page, 'Blocks', [
      [0, 'first\n\nlast'],
      [0, 'two'],
    ])
    await edit(page, 'Blocks', ids, 1, 0)
    await page.keyboard.press('Backspace')
    await page.keyboard.type('|')
    await page.keyboard.press('Escape')
    await expectStored(page, pageId, ['first\n\nlast|two'])
  })

  test('zooming in and out keeps the caret in the text', async ({ page }) => {
    const { pageId, ids } = await open(page, 'Blocks', [
      [0, 'Packing'],
      [1, 'socks'],
      [1, 'maps'],
    ])
    await edit(page, 'Blocks', ids, 0, 'end')
    await page.keyboard.press('Alt+.')
    await expect(page.locator('[data-zoom-crumb]').first()).toBeVisible()
    await expect(editor(page)).toBeFocused()
    await caretSettled(page)
    await page.keyboard.type('+')
    await expect(editor(page)).toHaveText('+socks')
    // Out of the block, out of its selection, out of the zoom.
    for (let press = 0; press < 3; press += 1) await page.keyboard.press('Escape')
    await expect(page.locator('[data-zoom-crumb]')).toHaveCount(0)
    await expect.poll(() => editing(page)).toBe(ids[0])
    await expect(editor(page)).toBeFocused()
    await expectStored(page, pageId, ['Packing', '>+socks', '>maps'])
  })
})
