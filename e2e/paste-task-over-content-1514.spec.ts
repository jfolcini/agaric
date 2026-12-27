import {
  expect,
  focusBlock,
  openPage,
  pasteText,
  selectEditorRange,
  test,
  waitForBoot,
} from './helpers'

/**
 * E2E for #1514: pasting a single GFM task line over a NON-EMPTY block must NOT
 * wipe the existing content.
 *
 * Before the fix, `TaskPaste.handlePaste` guarded only on `selection.empty` (a
 * collapsed cursor) and then unconditionally replaced the ENTIRE enclosing
 * paragraph via `replaceRangeWith` — so a caret sitting inside non-empty text
 * (which is still a collapsed/empty selection) discarded the existing text.
 *
 * The fix adds an emptiness guard: the plugin only takes over the block when the
 * caret is in a genuinely empty, non-task paragraph. A paste into non-empty
 * content falls through to ProseMirror's default paste, which inserts the raw
 * marker at the caret — the pre-existing text survives.
 *
 * What the browser proves that unit tests cannot: a real `paste` ClipboardEvent
 * dispatched onto the live contenteditable, with a real caret offset inside
 * typed text, does not clobber that text.
 */

const PAGE = 'Getting Started'

type Editor = import('@playwright/test').Locator

/** Open a fresh EMPTY block after block 0 and return its live editor locator. */
async function freshBlock(page: import('@playwright/test').Page): Promise<Editor> {
  const editor = await focusBlock(page, 0)
  await editor.press('End')
  await editor.press('Enter')
  const live = page.locator('[data-testid="block-editor"] [contenteditable="true"]')
  await expect(live.locator('p.is-editor-empty')).toBeVisible()
  return live
}

test.describe('Paste GFM task line over non-empty block (#1514) @editor', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('pasting "- [ ] todo" into typed text does NOT wipe the existing content', async ({
    page,
  }) => {
    await openPage(page, PAGE)
    const editor = await freshBlock(page)

    // Type real content into the block; the caret is now a collapsed cursor at
    // the end of non-empty text (the exact #1514 trigger).
    await editor.pressSequentially('keep this text')
    await expect(editor).toContainText('keep this text')

    await pasteText(editor, '- [ ] todo')

    // The text stays as it was, and the task is a block of its own below it (#7964).
    const rows = page.getByTestId('sortable-block')
    await expect(rows.filter({ hasText: 'todo' })).toHaveCount(1)
    await expect(rows.filter({ hasText: 'keep this text' })).toHaveText('keep this text')
    await expect(editor).toHaveText('todo')
  })

  test('pasting "- [x] done" mid-text preserves the surrounding content', async ({ page }) => {
    await openPage(page, PAGE)
    const editor = await freshBlock(page)

    await editor.pressSequentially('hello world')
    await expect(editor).toHaveText('hello world')

    // Caret after "hello", not by arrow keys: the editor reads a key-moved caret
    // on the next `selectionchange`, which the browser fires a moment later, so
    // a paste dispatched straight after the last press lands where it was before.
    await selectEditorRange(page, 'hello'.length, 'hello'.length)

    await pasteText(editor, '- [x] done')

    const rows = page.getByTestId('sortable-block')
    await expect(rows.filter({ hasText: 'done' })).toHaveCount(1)
    await expect(rows.filter({ hasText: 'hello world' })).toHaveText('hello world')
    await expect(editor).toHaveText('done')
  })

  test('pasting "- [ ] todo" into a FRESH empty block still creates a task (no regression)', async ({
    page,
  }) => {
    await openPage(page, PAGE)
    const editor = await freshBlock(page)

    await pasteText(editor, '- [ ] todo')

    // The empty-block case is unchanged: the block becomes a TODO task.
    await expect(editor.locator('p[data-todo-state="TODO"]')).toBeVisible()
    await expect(editor).toContainText('todo')
    await expect(editor).not.toContainText('- [ ]')
  })
})
