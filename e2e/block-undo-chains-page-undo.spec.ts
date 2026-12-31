// @real-backend
import type { Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import { pickDate, runSlashCommand } from './domain'
import {
  answerHeld,
  expect,
  focusBlockById,
  holdAnswer,
  ipc,
  openPage,
  outlastUndoGroup,
  passUndoGroupWindow,
  replaceEditorText,
  saveBlock,
  selectEditorRange,
  test,
  waitForBoot,
  waitForStableBlockRows,
} from './helpers'

/**
 * Ctrl+Z (Ctrl+Y / Ctrl+Shift+Z) inside a block whose editor history is
 * empty runs the page's undo (redo) and keeps editing, instead of doing nothing.
 */

const GS_2 = SEED_IDS.BLOCK_GS_2
const GS_3 = SEED_IDS.BLOCK_GS_3
const GS_1 = SEED_IDS.BLOCK_GS_1
const GS_3_TEXT = 'Create new blocks by pressing Enter at the end of any block.'

const rows = (page: Page) => page.locator('[data-testid="sortable-block"]')
const editor = (page: Page) => page.locator('[data-testid="block-editor"] [contenteditable="true"]')
const stored = async (page: Page, blockId: string) =>
  (await ipc<{ content: string }>(page, 'get_block', { blockId })).content
const editingId = (page: Page) =>
  page
    .locator('[data-testid="sortable-block"]:has([data-testid="block-editor"])')
    .getAttribute('data-block-id')
const row = (page: Page, blockId: string) =>
  page.locator(`[data-testid="sortable-block"][data-block-id="${blockId}"]`)

/** The press left the caret in an editor on `blockId`. */
async function expectEditing(page: Page, blockId: string): Promise<void> {
  await expect(editor(page)).toBeFocused()
  expect(await editingId(page)).toBe(blockId)
}

/** Text the editor history does not record, as a text-rewriting slash command makes. */
async function insertOutsideHistory(page: Page): Promise<void> {
  await editor(page).evaluate((el) => {
    const { view } = (
      el as HTMLElement & {
        editor: {
          view: {
            state: {
              tr: {
                insertText: (
                  t: string,
                  at: number,
                ) => { setMeta: (key: string, value: boolean) => unknown }
              }
            }
            dispatch: (tr: unknown) => void
          }
        }
      }
    ).editor
    view.dispatch(view.state.tr.insertText('unsaved ', 1).setMeta('addToHistory', false))
  })
}

test.describe('Ctrl+Z in a block with no editor history runs the page undo @editor', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await openPage(page, 'Getting Started')
    // The tests count the rows; on the real backend they render after the title.
    await waitForStableBlockRows(page)
  })

  test('after Enter, the new block is taken back and the caret returns to its source', async ({
    page,
  }) => {
    const before = await rows(page).count()
    await focusBlockById(page, GS_3)
    await page.keyboard.press('End')
    await page.keyboard.press('Enter')
    await expect(rows(page)).toHaveCount(before + 1)
    const created = await editingId(page)
    expect(created).not.toBe(GS_3)

    await page.keyboard.press('Control+z')
    await expect(rows(page)).toHaveCount(before)
    await expectEditing(page, GS_3)

    await page.keyboard.press('Control+y')
    await expect(rows(page)).toHaveCount(before + 1)
    await expect(editor(page)).toBeFocused()
  })

  test('after Escape and a click back into the block, its edit is undone in place', async ({
    page,
  }) => {
    await focusBlockById(page, GS_3)
    await replaceEditorText(page, 'changed')
    await saveBlock(page, 'Escape')
    await expect.poll(() => stored(page, GS_3)).toBe('changed')
    await focusBlockById(page, GS_3)

    await page.keyboard.press('Control+z')
    await expect(editor(page)).toHaveText(GS_3_TEXT)
    await expect.poll(() => stored(page, GS_3)).toBe(GS_3_TEXT)
    await expectEditing(page, GS_3)

    await page.keyboard.press('Control+Shift+z')
    await expect(editor(page)).toHaveText('changed')
    await expect.poll(() => stored(page, GS_3)).toBe('changed')
    await expectEditing(page, GS_3)
  })

  test('a second press while the first still runs takes one more step', async ({ page }) => {
    const gs1 = await stored(page, GS_1)
    for (const id of [GS_1, GS_3]) {
      await focusBlockById(page, id)
      await replaceEditorText(page, 'changed')
      await saveBlock(page, 'Escape')
      await expect.poll(() => stored(page, id)).toBe('changed')
      await passUndoGroupWindow()
    }
    await focusBlockById(page, GS_3)
    await holdAnswer(page, 'undo_op')

    await page.keyboard.press('Control+z')
    await expect.poll(() => stored(page, GS_3)).toBe(GS_3_TEXT)
    await page.keyboard.press('Control+z')
    await answerHeld(page)
    await expect.poll(() => stored(page, GS_1)).toBe(gs1)
    await expectEditing(page, GS_3)

    await holdAnswer(page, 'redo_page_op')
    await page.keyboard.press('Control+y')
    await expect.poll(() => stored(page, GS_1)).toBe('changed')
    await page.keyboard.press('Control+y')
    await answerHeld(page)
    await expect.poll(() => stored(page, GS_3)).toBe('changed')
    await expectEditing(page, GS_3)
  })

  test('after moving to another block, the edit left behind is undone', async ({ page }) => {
    await focusBlockById(page, GS_3)
    await replaceEditorText(page, 'changed')
    await focusBlockById(page, GS_1)
    await expect.poll(() => stored(page, GS_3)).toBe('changed')

    await page.keyboard.press('Control+z')
    await expect(row(page, GS_3)).toHaveText(GS_3_TEXT)
    await expect.poll(() => stored(page, GS_3)).toBe(GS_3_TEXT)
    await expectEditing(page, GS_1)

    await page.keyboard.press('Control+y')
    await expect(row(page, GS_3)).toHaveText('changed')
    await expectEditing(page, GS_1)
  })

  test('after a Backspace merge, both blocks come back', async ({ page }) => {
    const before = await rows(page).count()
    const gs2 = await stored(page, GS_2)
    await focusBlockById(page, GS_3)
    await selectEditorRange(page, 0, 0)
    await page.keyboard.press('Backspace')
    await expect(rows(page)).toHaveCount(before - 1)

    await page.keyboard.press('Control+z')
    await expect(rows(page)).toHaveCount(before)
    await expect.poll(() => stored(page, GS_2)).toBe(gs2)
    await expect(row(page, GS_3)).toHaveText(GS_3_TEXT)
    await expectEditing(page, GS_2)

    await page.keyboard.press('Control+Shift+z')
    await expect(rows(page)).toHaveCount(before - 1)
    await expect(editor(page)).toBeFocused()
  })

  test('pressed before a Backspace merge has answered, it takes the merge back and a redo repeats it', async ({
    page,
  }) => {
    const before = await rows(page).count()
    await focusBlockById(page, GS_3)
    await selectEditorRange(page, 0, 0)
    await holdAnswer(page, 'merge_blocks')
    await page.keyboard.press('Backspace')
    await expect(rows(page)).toHaveCount(before - 1)

    await page.keyboard.press('Control+z')
    // An undo that did not wait lands first, and the merge's entry then clears its redo.
    await passUndoGroupWindow()
    await answerHeld(page)
    await expect(rows(page)).toHaveCount(before)
    await expectEditing(page, GS_2)

    await page.keyboard.press('Control+Shift+z')
    await expect(rows(page)).toHaveCount(before - 1)
  })

  test('after /h2, the heading is undone first and then the text typed before it', async ({
    page,
  }) => {
    await focusBlockById(page, GS_3)
    await page.keyboard.press('End')
    await page.keyboard.type(' typed')
    // The typing is an edit of its own, saved first.
    await holdAnswer(page, 'edit_block', '## ')
    await runSlashCommand(page, 'h2', 'Heading 2 — Medium heading')
    await expect.poll(() => stored(page, GS_3)).toMatch(/^## .* typed\s*$/)
    const heading = await stored(page, GS_3)

    // Stored, but its command has not answered yet.
    await page.keyboard.press('Control+z')
    // However late the answer: the command is one step, the typing before it another.
    await passUndoGroupWindow()
    await answerHeld(page)
    await expect.poll(() => stored(page, GS_3)).toBe(heading.slice('## '.length))
    await expectEditing(page, GS_3)

    await page.keyboard.press('Control+z')
    await expect.poll(() => stored(page, GS_3)).toBe(GS_3_TEXT)
    await expect(editor(page)).toHaveText(GS_3_TEXT)
    await expectEditing(page, GS_3)

    await page.keyboard.press('Control+y')
    await expect.poll(() => stored(page, GS_3)).toBe(heading.slice('## '.length))
    await expectEditing(page, GS_3)
    await page.keyboard.press('Control+y')
    await expect.poll(() => stored(page, GS_3)).toBe(heading)
    await expectEditing(page, GS_3)
  })

  const dateColumn = (column: 'due_date' | 'scheduled_date') => async (page: Page) =>
    (await ipc<Record<typeof column, string | null>>(page, 'get_block', { blockId: GS_3 }))[column]
  for (const { command, query, option, read } of [
    {
      command: 'due',
      query: 'due',
      option: 'DUE — Set due date on block',
      read: dateColumn('due_date'),
    },
    {
      command: 'schedule',
      query: 'schedule',
      option: 'SCHEDULED — Set scheduled date on block',
      read: dateColumn('scheduled_date'),
    },
    {
      command: 'repeat-until',
      query: 'repeat',
      option: 'REPEAT UNTIL — Stop repeating after a date',
      read: async (page: Page) => {
        const args = { blockId: GS_3, key: 'repeat-until' }
        return (
          (await ipc<{ value_date: string } | null>(page, 'get_property', args))?.value_date ?? null
        )
      },
    },
  ]) {
    test(`after /${command}, the date is undone first and then the text typed before it`, async ({
      page,
    }) => {
      const date = () => read(page)
      await focusBlockById(page, GS_3)
      await page.keyboard.press('End')
      await page.keyboard.type(' typed')
      await runSlashCommand(page, query, option)
      // The date is looked for in the picker, longer than an undo group lasts.
      await passUndoGroupWindow()
      await pickDate(page, await page.evaluate(() => new Date().toLocaleDateString('sv')))
      await expect.poll(date).not.toBeNull()
      const typed = await stored(page, GS_3)
      expect(typed).toMatch(/ typed\s*$/)

      await editor(page).focus()
      await page.keyboard.press('Control+z')
      await expect.poll(date).toBeNull()
      expect(await stored(page, GS_3)).toBe(typed)
      await expect(editor(page)).not.toContainText(`/${query}`)
      await page.keyboard.press('Control+z')
      await expect.poll(() => stored(page, GS_3)).toBe(GS_3_TEXT)
      await expect(editor(page)).toHaveText(GS_3_TEXT)
    })
  }

  test('after /p1, the priority is undone first and then the text typed before it', async ({
    page,
  }) => {
    const priority = async () =>
      (await ipc<{ priority: string | null }>(page, 'get_block', { blockId: GS_3 })).priority
    await focusBlockById(page, GS_3)
    await page.keyboard.press('End')
    await page.keyboard.type(' typed')
    await holdAnswer(page, 'set_property')
    await runSlashCommand(page, 'p1', 'PRIORITY 1')
    await expect.poll(priority).toBe('1')
    const typed = await stored(page, GS_3)
    expect(typed).toMatch(/ typed\s*$/)

    // Stored, but its command has not answered yet.
    await page.keyboard.press('Control+z')
    await passUndoGroupWindow()
    await answerHeld(page)
    await expect.poll(priority).toBeNull()
    expect(await stored(page, GS_3)).toBe(typed)
    await expect(editor(page)).not.toContainText('/p1')
    await expectEditing(page, GS_3)

    await page.keyboard.press('Control+z')
    await expect.poll(() => stored(page, GS_3)).toBe(GS_3_TEXT)
    await expect(editor(page)).toHaveText(GS_3_TEXT)
    await expectEditing(page, GS_3)
    await page.keyboard.press('Control+y')
    await expect.poll(() => stored(page, GS_3)).toBe(typed)
    await expectEditing(page, GS_3)
    await page.keyboard.press('Control+y')
    await expect.poll(priority).toBe('1')
  })

  test('the caret goes to the end of the text an undo or a redo changed', async ({ page }) => {
    await focusBlockById(page, GS_3)
    const word = GS_3_TEXT.indexOf('new')
    await selectEditorRange(page, word, word + 3)
    await page.keyboard.type('blank')
    await saveBlock(page, 'Escape')
    await focusBlockById(page, GS_3)
    await page.keyboard.press('End')

    await page.keyboard.press('Control+z')
    await expectEditing(page, GS_3)
    await expect(editor(page)).toHaveText(GS_3_TEXT)
    await page.keyboard.type('!')
    await expect(editor(page)).toHaveText(GS_3_TEXT.replace('new', 'new!'))
  })

  test('a change off the screen is scrolled to, one on it is not', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 360 })
    await focusBlockById(page, GS_1)
    await replaceEditorText(page, 'changed')
    await saveBlock(page, 'Escape')
    await expect.poll(() => stored(page, GS_1)).toBe('changed')
    await page.mouse.move(640, 200)
    await page.mouse.wheel(0, 3000)
    await expect(row(page, GS_1)).not.toBeInViewport()

    await page.keyboard.press('Control+z')
    await expect(row(page, GS_1)).toBeInViewport()
    await expect(row(page, GS_1)).not.toHaveText('changed')

    const box = await row(page, GS_1).boundingBox()
    await page.mouse.wheel(0, 40)
    await expect.poll(async () => (await row(page, GS_1).boundingBox())?.y).not.toBe(box?.y)
    const moved = await row(page, GS_1).boundingBox()
    await page.keyboard.press('Control+y')
    await expect(row(page, GS_1)).toHaveText('changed')
    expect((await row(page, GS_1).boundingBox())?.y).toBe(moved?.y)
  })

  test('unsaved text outside the editor history is flushed before the page undo', async ({
    page,
  }) => {
    await focusBlockById(page, GS_3)
    await insertOutsideHistory(page)
    await expect(editor(page)).toHaveText(`unsaved ${GS_3_TEXT}`)

    await page.keyboard.press('Control+z')
    await expect(editor(page)).toHaveText(GS_3_TEXT)
    await expect.poll(() => stored(page, GS_3)).toBe(GS_3_TEXT)
    await expectEditing(page, GS_3)

    // The redo brings the flushed text back: it was saved, not dropped.
    await page.keyboard.press('Control+y')
    await expect(editor(page)).toHaveText(`unsaved ${GS_3_TEXT}`)
    await expect.poll(() => stored(page, GS_3)).toBe(`unsaved ${GS_3_TEXT}`)
  })

  test('typing in the block is still undone by the editor, one run at a time', async ({ page }) => {
    await focusBlockById(page, GS_3)
    await page.keyboard.press('End')
    await page.keyboard.type(' one')
    // A second run of typing elsewhere is a second step of the editor history.
    await selectEditorRange(page, 0, 0)
    await page.keyboard.type('two ')
    await expect(editor(page)).toHaveText(`two ${GS_3_TEXT} one`)

    await page.keyboard.press('Control+z')
    await expect(editor(page)).toHaveText(`${GS_3_TEXT} one`)
    await expectEditing(page, GS_3)
    await page.keyboard.press('Control+Shift+z')
    await expect(editor(page)).toHaveText(`two ${GS_3_TEXT} one`)
    await expectEditing(page, GS_3)
  })

  test('a key repeat while the flush is in flight is not a second page undo', async ({ page }) => {
    await focusBlockById(page, GS_1)
    await replaceEditorText(page, 'earlier edit')
    await saveBlock(page, 'Escape')
    await expect.poll(() => stored(page, GS_1)).toBe('earlier edit')
    // Past the undo store's grouping window, so the edit is a step of its own.
    await outlastUndoGroup(page)
    await focusBlockById(page, GS_3)
    await insertOutsideHistory(page)

    // The repeat lands once the editor is gone, on the page.
    await editor(page).evaluate(async (el) => {
      const press = (target: Element, repeat = false) =>
        target.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'z',
            ctrlKey: true,
            repeat,
            bubbles: true,
            cancelable: true,
          }),
        )
      press(el)
      await Promise.resolve()
      press(document.activeElement ?? document.body, true)
    })

    await expect.poll(() => stored(page, GS_3)).toBe(GS_3_TEXT)
    await expectEditing(page, GS_3)
    expect(await stored(page, GS_1)).toBe('earlier edit')
  })

  test('typing already saved is one page step after the editor takes it back', async ({ page }) => {
    await focusBlockById(page, GS_3)
    await page.keyboard.press('End')
    await page.keyboard.type(' typed')
    await expect.poll(() => stored(page, GS_3)).toBe(`${GS_3_TEXT} typed`)

    await page.keyboard.press('Control+z')
    await expect(editor(page)).toHaveText(GS_3_TEXT)
    await page.keyboard.press('Control+z')
    await expect(page.getByLabel('Notifications F8').getByText(/Und(one|id)/)).toBeVisible()
    await expect(editor(page)).toHaveText(GS_3_TEXT)
    await expect.poll(() => stored(page, GS_3)).toBe(GS_3_TEXT)
    await expectEditing(page, GS_3)
  })
})
