// @real-backend
import type { Page } from '@playwright/test'

import {
  expect,
  focusBlock,
  ipc,
  openPage,
  reopenPage,
  saveBlock,
  test,
  waitForBoot,
} from './helpers'

/**
 * E2E for the typed checkbox: typing `[/] ` at the start
 * of a block, or `- [-] ` before it, strips the marker and sets the block's
 * task state through `set_todo_state`, the way the Edit as Markdown buffer
 * reads the same text. What the browser proves that the vitest editor tests
 * cannot: the real keystroke path through TipTap's `handleTextInput`, with
 * BulletList's own `- ` rule and the picker plugins in the extension list, and
 * the state read back from the backend rather than from the editor.
 */

const PAGE = 'Getting Started'

/**
 * The task state the backend holds for `blockId`, or `missing` until the
 * block's create lands: a poll whose read throws fails at once.
 */
async function persistedState(page: Page, blockId: string): Promise<string | null> {
  try {
    return (await ipc<{ todo_state: string | null }>(page, 'get_block', { blockId })).todo_state
  } catch {
    return 'missing'
  }
}

/** Open a fresh EMPTY block after block 0 and return its live editor and id. */
async function freshBlock(page: Page) {
  const first = await focusBlock(page, 0)
  await first.press('End')
  await first.press('Enter')
  const editor = page.locator('[data-testid="block-editor"] [contenteditable="true"]')
  await expect(editor.locator('p.is-editor-empty')).toBeVisible()
  const blockId = await page
    .locator('[data-testid="block-editor"]')
    .first()
    .getAttribute('data-block-id')
  expect(blockId).not.toBeNull()
  return { editor, blockId: blockId as string }
}

test.describe('Typed checkboxes (#5160 D6) @editor', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await openPage(page, PAGE)
  })

  test('typing "[/] " at the start of a block makes it DOING', async ({ page }) => {
    const { editor, blockId } = await freshBlock(page)

    await editor.pressSequentially('[/] ')

    // The marker is consumed and the state persisted, before any text follows.
    await expect.poll(() => persistedState(page, blockId)).toBe('DOING')
    await expect(editor).not.toContainText('[/]')
    await editor.pressSequentially('wip')
    await expect(editor).toHaveText('wip')
  })

  test('typing "- [-] " makes the block CANCELLED', async ({ page }) => {
    const { editor, blockId } = await freshBlock(page)

    await editor.pressSequentially('- [-] ')

    await expect.poll(() => persistedState(page, blockId)).toBe('CANCELLED')
    await expect(editor).not.toContainText('[-]')
  })

  test('typing "- [ ] " at the start of a block with text keeps the text', async ({ page }) => {
    const { editor, blockId } = await freshBlock(page)
    await editor.pressSequentially('hello world')
    await expect(editor).toHaveText('hello world')
    await editor.evaluate((el) =>
      (
        el as HTMLElement & { editor: { commands: { focus: (at: 'start') => boolean } } }
      ).editor.commands.focus('start'),
    )

    await editor.pressSequentially('- [ ] ')

    await expect(editor).toHaveText('hello world')
    await expect.poll(() => persistedState(page, blockId)).toBe('TODO')
    await saveBlock(page, 'Escape')

    await reopenPage(page, PAGE)
    const row = page.locator(`[data-testid="sortable-block"][data-block-id="${blockId}"]`)
    await expect(row.getByTestId('task-checkbox-todo')).toBeVisible()
    await expect(row.getByTestId('block-static')).toHaveText('hello world')
  })
})
