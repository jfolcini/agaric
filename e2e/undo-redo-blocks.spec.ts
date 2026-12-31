// @real-backend
import type { Page } from '@playwright/test'

import type { BlockRow } from '../src/lib/bindings'
import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  afterFrame,
  activeMenu,
  answerHeld,
  blurEditors,
  deleteBlockViaContextMenu,
  emitMockEvent,
  expect,
  focusBlock,
  focusBlockById,
  holdAnswer,
  ipc,
  navigateToView,
  openPage,
  outlastUndoGroup,
  reopenPage,
  saveBlock,
  settleBackend,
  test,
  waitForBoot,
  waitForStableBlockRows,
} from './helpers'
import { openPageByTitle, seedPage } from './page-mode'

// Block-level undo/redo tests mutate shared mock op-log state
// within a describe, so run them serially to avoid cross-test interference
// even under fullyParallel.
test.describe.configure({ mode: 'serial' })

/**
 * E2E tests for block-level undo/redo.
 *
 * Block-level undo (Ctrl+Z when NOT inside contentEditable) reverses
 * the page's last step through the op log via the useUndoShortcuts
 * hook. Each test reads the stored state back, from the backend and
 * after navigating away and back.
 *
 * Seed data: see `SEED_IDS` in `src/lib/tauri-mock/seed.ts`.
 */

const rows = (page: Page) => page.locator('[data-testid="sortable-block"]')
const row = (page: Page, blockId: string) =>
  page.locator(`[data-testid="sortable-block"][data-block-id="${blockId}"]`)

/** Block `blockId`'s stored text, or `null` once it is deleted (`get_block` refuses it). */
function storedText(page: Page, blockId: string): Promise<string | null> {
  return ipc<{ content: string }>(page, 'get_block', { blockId }).then(
    (block) => block.content,
    () => null,
  )
}

async function storedTodo(page: Page, blockId: string): Promise<string | null> {
  return (await ipc<{ todo_state: string | null }>(page, 'get_block', { blockId })).todo_state
}

/** Open Getting Started once its rows have rendered, so a count read of them is whole. */
async function openGettingStarted(page: Page): Promise<void> {
  await openPage(page, 'Getting Started')
  await waitForStableBlockRows(page)
}

/** Press a page undo or redo chord and wait for its toast. */
async function pageHistory(page: Page, chord: string, toast: string): Promise<void> {
  await page.keyboard.press(chord)
  await expect(page.getByLabel('Notifications F8').getByText(toast)).toBeVisible()
}

/**
 * Add a block at the end of the page and type `text` into it; resolves to its id. An empty block
 * is deleted once it loses focus, so the create alone leaves nothing to undo. The text is typed
 * once the create's undo step has closed, `UNDO_GROUP_WINDOW_MS` after it landed, so the create
 * and the text are a page step each.
 */
async function addTypedBlock(page: Page, text: string): Promise<string> {
  await page.getByRole('button', { name: 'Add block' }).click()
  const editor = page.locator('[data-testid="block-editor"] [contenteditable="true"]')
  await expect(editor).toBeFocused()
  const id = await editor.evaluate(
    (el) => el.closest('[data-testid="sortable-block"]')?.getAttribute('data-block-id') ?? '',
  )
  await expect.poll(() => storedText(page, id)).toBe('')
  await outlastUndoGroup(page)
  await page.keyboard.type(text)
  await blurEditors(page)
  await expect.poll(() => storedText(page, id)).toBe(text)
  return id
}

/** Set block `blockId` as a task from its block menu. */
async function setTodoFromMenu(page: Page, blockId: string): Promise<void> {
  await row(page, blockId).click({ button: 'right' })
  await activeMenu(page).getByRole('menuitem', { name: 'Set as TODO' }).click()
  await expect.poll(() => storedTodo(page, blockId)).toBe('TODO')
}

test.describe('Block-level undo/redo @editor', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('undo reverses block creation', async ({ page }) => {
    await openGettingStarted(page)
    const countBefore = await rows(page).count()
    const id = await addTypedBlock(page, 'added then undone')
    await expect(rows(page)).toHaveCount(countBefore + 1)

    // The first press takes back the text, the second the block.
    await pageHistory(page, 'Control+z', 'Undid edit')
    await expect.poll(() => storedText(page, id)).toBe('')
    await pageHistory(page, 'Control+z', 'Undid new block')
    await expect.poll(() => storedText(page, id)).toBeNull()

    await reopenPage(page, 'Getting Started')
    await expect(rows(page)).toHaveCount(countBefore)
  })

  test('Ctrl+Z as a blank line just left is tidied away takes it back without an error', async ({
    page,
  }) => {
    const { ids } = await seedPage(page, 'Left blank', [[0, 'one']])
    await openPageByTitle(page, 'Left blank')
    await focusBlockById(page, ids[0] as string)
    await page.keyboard.press('End')
    await page.keyboard.press('Enter')
    await expect(rows(page)).toHaveCount(2)
    const blank = (await rows(page).nth(1).getAttribute('data-block-id')) ?? ''
    await expect.poll(() => storedText(page, blank)).toBe('')

    // The tidying waits to hear that nothing links to the line, and the page to hear of the undo:
    // the line is shown while the backend has already taken it back. The tidying then asks for a
    // delete of a line that is gone, whose refusal the console gate would report.
    await holdAnswer(page, 'get_backlinks')
    await holdAnswer(page, 'undo_op')
    await saveBlock(page, 'Escape')
    await page.keyboard.press('Control+z')
    await expect.poll(() => storedText(page, blank)).toBeNull()
    await expect(rows(page)).toHaveCount(2)
    await answerHeld(page)

    await expect(page.getByLabel('Notifications F8').getByText('Undid')).toBeVisible()
    await expect(rows(page)).toHaveCount(1)

    await page.keyboard.press('Control+y')
    await expect(rows(page)).toHaveCount(2)
    expect(await storedText(page, blank)).toBe('')
  })

  test('Ctrl+Z after a blank line was tidied away takes back the change before the line', async ({
    page,
  }) => {
    const { ids } = await seedPage(page, 'Tidied blank', [[0, 'one']])
    const id = ids[0] as string
    await openPageByTitle(page, 'Tidied blank')
    await focusBlockById(page, id)
    await page.keyboard.press('End')
    await page.keyboard.type(' two')
    await page.keyboard.press('Enter')
    await expect(rows(page)).toHaveCount(2)
    const blank = (await rows(page).nth(1).getAttribute('data-block-id')) ?? ''
    await page.keyboard.press('Tab')
    await expect
      .poll(async () => (await ipc<BlockRow>(page, 'get_block', { blockId: blank })).parent_id)
      .toBe(id)
    await page.keyboard.press('Escape')
    await expect(rows(page)).toHaveCount(1)
    await expect.poll(() => storedText(page, blank)).toBeNull()

    await pageHistory(page, 'Control+z', 'Undid edit')
    await expect.poll(() => storedText(page, id)).toBe('one')

    await openGettingStarted(page)
    await openPageByTitle(page, 'Tidied blank')
    await expect(rows(page)).toHaveCount(1)
    await expect(row(page, id)).toHaveText(/one$/)
  })

  test('undo and redo of an edit keep what another device wrote in the line', async ({
    page,
    bridge,
  }) => {
    if (bridge === null) throw new Error('this test runs on the real backend')
    const { pageId, ids } = await seedPage(page, 'Shopping', [[0, 'milk']])
    const id = ids[0] as string
    await openPageByTitle(page, 'Shopping')
    await focusBlockById(page, id)
    await page.keyboard.press('Home')
    await page.keyboard.type('bread, ')
    await blurEditors(page)
    await expect.poll(() => storedText(page, id)).toBe('bread, milk')
    // What a sync lands: the text in the block, an op of the other device's, and its event.
    await ipc(page, 'edit_block', { blockId: id, toText: 'bread, milk and eggs', baseText: null })
    await bridge.asAnotherDevices(id)
    await emitMockEvent(page, 'sync:complete', {
      type: 'complete',
      remote_device_id: 'device-b',
      ops_received: 1,
      ops_sent: 0,
      changed_blocks: [id],
      changed_page_ids: [pageId],
    })
    await expect(row(page, id)).toContainText('bread, milk and eggs')

    await pageHistory(page, 'Control+z', 'Undid edit')
    await expect.poll(() => storedText(page, id)).toBe('milk and eggs')
    await expect(row(page, id)).toHaveText(/^\W*milk and eggs/)
    await pageHistory(page, 'Control+Shift+z', 'Redid edit')
    await expect.poll(() => storedText(page, id)).toBe('bread, milk and eggs')

    await openGettingStarted(page)
    await openPageByTitle(page, 'Shopping')
    await expect(row(page, id)).toContainText('bread, milk and eggs')
  })

  test('undo reverses block deletion', async ({ page }) => {
    await openGettingStarted(page)

    const countBefore = await page.locator('[data-testid="sortable-block"]').count()
    expect(countBefore).toBeGreaterThan(0)

    // Delete the first block via the context menu
    const firstBlock = page.locator('[data-testid="sortable-block"]').first()
    await deleteBlockViaContextMenu(page, firstBlock)

    // Verify block was deleted
    await expect(page.locator('[data-testid="sortable-block"]')).toHaveCount(countBefore - 1)

    // Escape and blur out of any contentEditable
    await blurEditors(page)

    // Press Ctrl+Z — triggers block-level undo
    await page.keyboard.press('Control+z')
    await expect(page.getByLabel('Notifications F8').getByText(/Und(one|id)/)).toBeVisible()

    // Navigate away and back to re-fetch from the backend
    await reopenPage(page, 'Getting Started')

    // Block count should be restored
    await expect(page.locator('[data-testid="sortable-block"]')).toHaveCount(countBefore)
  })

  test('redo re-applies after undo', async ({ page }) => {
    await openGettingStarted(page)
    const countBefore = await rows(page).count()
    const id = await addTypedBlock(page, 'added, undone and redone')
    await pageHistory(page, 'Control+z', 'Undid edit')
    await pageHistory(page, 'Control+z', 'Undid new block')
    await expect.poll(() => storedText(page, id)).toBeNull()

    await pageHistory(page, 'Control+y', 'Redid new block')
    await expect.poll(() => storedText(page, id)).toBe('')
    await pageHistory(page, 'Control+y', 'Redid edit')
    await expect.poll(() => storedText(page, id)).toBe('added, undone and redone')

    await reopenPage(page, 'Getting Started')
    await expect(rows(page)).toHaveCount(countBefore + 1)
    await expect(rows(page).last()).toHaveText('added, undone and redone')
  })

  // Leaving the page ends the visit, and Ctrl+Z takes back nothing from before the next one.
  test('Ctrl+Z after reopening the page leaves the earlier visit alone and offers history', async ({
    page,
  }) => {
    // Each press replaces the message, and the last one is still there while it slides out.
    const nothingLeft = page
      .locator('[data-sonner-toast][data-removed="false"]')
      .filter({ hasText: 'Nothing left to undo from this visit.' })
    await openGettingStarted(page)
    const typed = await addTypedBlock(page, 'typed on the first visit')
    await deleteBlockViaContextMenu(page, row(page, SEED_IDS.BLOCK_GS_1))
    await expect.poll(() => storedText(page, SEED_IDS.BLOCK_GS_1)).toBeNull()
    // A step belongs to the visit its answer finds.
    await settleBackend(page)

    await reopenPage(page, 'Getting Started')
    await waitForStableBlockRows(page)
    await setTodoFromMenu(page, SEED_IDS.BLOCK_GS_2)
    await blurEditors(page)

    await page.keyboard.press('Control+z')
    await expect.poll(() => storedTodo(page, SEED_IDS.BLOCK_GS_2)).toBeNull()
    await page.keyboard.press('Control+z')
    await expect(nothingLeft).toBeVisible()
    await page.keyboard.press('Control+z')
    await settleBackend(page)
    await afterFrame(page)
    await expect(nothingLeft).toHaveCount(1)

    expect(await storedText(page, typed)).toBe('typed on the first visit')
    expect(await storedText(page, SEED_IDS.BLOCK_GS_1)).toBeNull()

    await nothingLeft.getByRole('button', { name: 'Open history' }).click()
    await expect(page.getByTestId('header-label')).toHaveText('History')
    await expect(page.getByText('Changes to Getting Started')).toBeVisible()
    await expect(
      page.locator('[data-history-item]').filter({ hasText: 'typed on the first visit' }),
    ).toHaveCount(1)

    await openPage(page, 'Getting Started')
    await expect(row(page, typed)).toHaveText('typed on the first visit')
    await expect(row(page, SEED_IDS.BLOCK_GS_1)).toHaveCount(0)
  })

  test('the undo message names the block, its Redo and Undo go back and forth, and it leaves with the page', async ({
    page,
  }) => {
    await openGettingStarted(page)
    const id = await addTypedBlock(page, 'a line to delete')
    await outlastUndoGroup(page)
    await deleteBlockViaContextMenu(page, row(page, id))
    await expect.poll(() => storedText(page, id)).toBeNull()
    await blurEditors(page)
    const messages = page
      .locator('[data-sonner-toast]')
      .filter({ hasText: /Undid|Redid|Nothing left/ })

    await pageHistory(page, 'Control+z', 'Undid delete: “a line to delete”')
    await expect.poll(() => storedText(page, id)).toBe('a line to delete')
    await messages.getByRole('button', { name: 'Redo', exact: true }).click()
    await expect(messages).toHaveText([/Redid delete: “a line to delete”/])
    await expect.poll(() => storedText(page, id)).toBeNull()
    await messages.getByRole('button', { name: 'Undo', exact: true }).click()
    await expect(messages).toHaveText([/Undid delete: “a line to delete”/])
    await expect.poll(() => storedText(page, id)).toBe('a line to delete')

    // Sooner than the five seconds the message stays.
    await navigateToView(page, 'Tags')
    await expect(messages).toHaveCount(0, { timeout: 2_000 })
    await openPage(page, 'Getting Started')
    await expect(row(page, id)).toHaveText('a line to delete')
  })

  // Pressing the button takes the focus from the block, which saves what was typed in it.
  test('the message’s Undo leaves text typed since alone and says so', async ({ page }) => {
    await openGettingStarted(page)
    const { BLOCK_GS_1: deleted, BLOCK_GS_3: typedIn } = SEED_IDS
    const before = await storedText(page, typedIn)
    await deleteBlockViaContextMenu(page, row(page, deleted))
    await expect.poll(() => storedText(page, deleted)).toBeNull()
    await blurEditors(page)
    await page.keyboard.press('Control+z')
    await expect.poll(() => storedText(page, deleted)).not.toBeNull()
    await page.keyboard.press('Control+y')
    const toasts = page.locator('[data-sonner-toast]')
    const redid = toasts.filter({ hasText: 'Redid delete' })
    await expect(redid).toBeVisible()

    await focusBlockById(page, typedIn)
    await page.keyboard.press('End')
    await page.keyboard.type(' typed since')
    await redid.getByRole('button', { name: 'Undo', exact: true }).click()

    await expect(toasts.filter({ hasText: 'The page has changed since' })).toBeVisible()
    await expect.poll(() => storedText(page, typedIn)).toBe(`${before} typed since`)
    expect(await storedText(page, deleted)).toBeNull()
    await reopenPage(page, 'Getting Started')
    await expect(row(page, typedIn)).toContainText('typed since')
  })

  // The block menu's "Set as TODO" is one `set_todo_state`, which the page's undo reverses
  // through the op log. Each state is read back from the backend and again after a reopen.
  test('Ctrl+Z clears the task state the block menu set, durably', async ({ page }) => {
    await openGettingStarted(page)
    const gs3 = SEED_IDS.BLOCK_GS_3
    const marker = row(page, gs3).getByTestId('task-marker')
    await setTodoFromMenu(page, gs3)
    await expect(marker).toBeVisible()

    await pageHistory(page, 'Control+z', 'Undid task state change')
    await expect.poll(() => storedTodo(page, gs3)).toBeNull()
    await expect(marker).toHaveCount(0)

    await reopenPage(page, 'Getting Started')
    await expect(row(page, gs3)).toBeVisible()
    await expect(marker).toHaveCount(0)
    expect(await storedTodo(page, gs3)).toBeNull()
  })

  test('Ctrl+Y sets back the task state Ctrl+Z cleared, durably', async ({ page }) => {
    await openGettingStarted(page)
    const gs3 = SEED_IDS.BLOCK_GS_3
    const marker = row(page, gs3).getByTestId('task-marker')
    await setTodoFromMenu(page, gs3)
    await pageHistory(page, 'Control+z', 'Undid task state change')
    await expect.poll(() => storedTodo(page, gs3)).toBeNull()

    await pageHistory(page, 'Control+y', 'Redid task state change')
    await expect.poll(() => storedTodo(page, gs3)).toBe('TODO')
    await expect(marker).toBeVisible()

    await reopenPage(page, 'Getting Started')
    await expect(marker).toBeVisible()
    expect(await storedTodo(page, gs3)).toBe('TODO')
  })

  // Presses that land while the previous undo is in flight run after it, in press order.
  // Dispatched in one task, as a key repeat lands, so each one finds the one before in flight.
  test('three Ctrl+Z presses without waiting undo three steps, durably', async ({ page }) => {
    await openGettingStarted(page)
    const countBefore = await rows(page).count()
    const gs3 = SEED_IDS.BLOCK_GS_3
    await setTodoFromMenu(page, gs3)
    await outlastUndoGroup(page)
    const id = await addTypedBlock(page, 'three steps back')

    await page.evaluate(() => {
      for (let i = 0; i < 3; i++) {
        document.body.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'z',
            ctrlKey: true,
            bubbles: true,
            cancelable: true,
          }),
        )
      }
    })

    await expect.poll(() => storedTodo(page, gs3)).toBeNull()
    await expect.poll(() => storedText(page, id)).toBeNull()
    await reopenPage(page, 'Getting Started')
    await expect(rows(page)).toHaveCount(countBefore)
    await expect(row(page, gs3).getByTestId('task-marker')).toHaveCount(0)
    expect(await storedTodo(page, gs3)).toBeNull()
    expect(await storedText(page, id)).toBeNull()
  })

  // ===========================================================================
  // Structural undo/redo.
  //
  // The three tests above cover block CREATE / DELETE only — flat-list ops
  // whose visible effect is a count change. They also lean on the
  // navigate-away-and-back `reopenPage` re-fetch to observe the post-undo
  // state.
  //
  // These tests cover the STRUCTURAL ops (indent / dedent / move) and, per
  // the finding, assert the block returns to its original depth/order
  // *IN PLACE* — without reopening — which is what exercises the
  // `refreshAfterUndoRedo` reload path in `useUndoShortcuts`: after Ctrl+Z
  // the hook calls `pageBlockRegistry.get(pageId).load()`, re-projecting the
  // current tree into the live store so the DOM updates without a view swap.
  //
  // Indent / dedent / move all emit a `move_block` op (the indent shortcut
  // re-parents the block under its previous sibling), so the undo path is the
  // same `move_block` reversal for all three. We assert on the structural
  // signal (paddingLeft for depth, `data-block-id` order for moves) rather
  // than the toast: the toast text is now per-op-type ("Undid move"), so the
  // structural signal is the more direct assertion of what actually changed.
  //
  // Redo uses Ctrl+Shift+Z (one of the two `redoLastUndoneOp` bindings, the
  // other being Ctrl+Y used by the create test above) to cover that chord too.
  // ===========================================================================

  test('undo/redo an indent reverts depth in place (no reopen)', async ({ page }) => {
    await openPage(page, 'Getting Started')

    // GS_3 (index 2) is plain text — avoids the link chips in GS_2.
    const targetBlock = page.locator('[data-testid="sortable-block"]').nth(2)
    const basePadding = Number.parseInt(
      await targetBlock.evaluate((el) => window.getComputedStyle(el).paddingLeft),
      10,
    )

    // Indent GS_3 under GS_2 via the documented Tab shortcut.
    await focusBlock(page, 2)
    await page.keyboard.press('Tab')

    // Confirm the indent applied (paddingLeft grew).
    await expect
      .poll(async () =>
        Number.parseInt(
          await targetBlock.evaluate((el) => window.getComputedStyle(el).paddingLeft),
          10,
        ),
      )
      .toBeGreaterThan(basePadding)
    const indentedPadding = Number.parseInt(
      await targetBlock.evaluate((el) => window.getComputedStyle(el).paddingLeft),
      10,
    )

    // Escape out of the editor so Ctrl+Z hits useUndoShortcuts (not ProseMirror).
    await blurEditors(page)

    // Ctrl+Z — block-level undo. Reverses the move_block op AND, crucially,
    // calls refreshAfterUndoRedo → the store reloads and the depth reverts
    // IN PLACE with no navigation.
    await page.keyboard.press('Control+z')
    await expect(page.getByLabel('Notifications F8').getByText(/Und(one|id)/)).toBeVisible()

    // WITHOUT reopening: the block must be back at its original depth.
    await expect
      .poll(async () =>
        Number.parseInt(
          await targetBlock.evaluate((el) => window.getComputedStyle(el).paddingLeft),
          10,
        ),
      )
      .toBe(basePadding)

    // Ctrl+Shift+Z — redo re-applies the indent, again in place.
    await page.keyboard.press('Control+Shift+z')
    await expect(page.getByLabel('Notifications F8').getByText(/Red(one|id)/)).toBeVisible()
    await expect
      .poll(async () =>
        Number.parseInt(
          await targetBlock.evaluate((el) => window.getComputedStyle(el).paddingLeft),
          10,
        ),
      )
      .toBe(indentedPadding)
  })

  // Undoing a dedent must re-nest the block to its prior depth IN PLACE
  // (no reopen). The indent here is only scaffolding to create a depth to dedent
  // FROM; it must NOT be part of the same undo group as the dedent, or the single
  // Ctrl+Z reverts BOTH (indent + dedent are both `move_block` by the same device,
  // and undo batches same-device ops within UNDO_GROUP_WINDOW_MS=500ms — see
  // undo.ts / undo_page_group). The earlier "depth stays 0" trace failure was
  // exactly that group: undo reverted the dedent AND the scaffolding indent, so
  // the block landed back at root. Waiting past the 500ms window puts the dedent
  // in its own undo group, so Ctrl+Z reverts only the dedent.
  test('undo a dedent restores the nested depth in place (no reopen)', async ({ page }) => {
    await openPage(page, 'Getting Started')

    const targetBlock = page.locator('[data-testid="sortable-block"]').nth(2)
    const basePadding = Number.parseInt(
      await targetBlock.evaluate((el) => window.getComputedStyle(el).paddingLeft),
      10,
    )

    // First indent GS_3 so there is a depth to dedent FROM (editor stays open).
    await focusBlock(page, 2)
    await page.keyboard.press('Tab')
    await expect
      .poll(async () =>
        Number.parseInt(
          await targetBlock.evaluate((el) => window.getComputedStyle(el).paddingLeft),
          10,
        ),
      )
      .toBeGreaterThan(basePadding)
    const indentedPadding = Number.parseInt(
      await targetBlock.evaluate((el) => window.getComputedStyle(el).paddingLeft),
      10,
    )

    // Let the undo-group window lapse after the indent has landed (the padding
    // above is optimistic), so the scaffolding indent and the dedent below are
    // SEPARATE undo groups — otherwise one Ctrl+Z reverts both.
    await expect
      .poll(
        async () =>
          (
            await ipc<{ parent_id: string | null }>(page, 'get_block', {
              blockId: SEED_IDS.BLOCK_GS_3,
            })
          ).parent_id,
      )
      .toBe(SEED_IDS.BLOCK_GS_2)
    await outlastUndoGroup(page)

    // Dedent it back to root (Shift+Tab); editor is still open.
    await page.keyboard.press('Shift+Tab')
    await expect
      .poll(async () =>
        Number.parseInt(
          await targetBlock.evaluate((el) => window.getComputedStyle(el).paddingLeft),
          10,
        ),
      )
      .toBe(basePadding)

    // Escape and undo the dedent — depth must return to the INDENTED value in
    // place (the dedent was the last op; its reversal re-nests the block).
    await blurEditors(page)
    await page.keyboard.press('Control+z')
    await expect(page.getByLabel('Notifications F8').getByText(/Und(one|id)/)).toBeVisible()

    await expect
      .poll(async () =>
        Number.parseInt(
          await targetBlock.evaluate((el) => window.getComputedStyle(el).paddingLeft),
          10,
        ),
      )
      .toBe(indentedPadding)
  })

  // A single keyboard move (Ctrl+Shift+ArrowUp) is its own undo group, so
  // Ctrl+Z reverts exactly that move in place (no reopen). Confirmed green e2e
  // after the tauri-mock move undo/redo re-slot+renumber fix (undo-move.test.ts).
  test('undo/redo a move reverts block order in place (no reopen)', async ({ page }) => {
    // Quick Notes has exactly 2 blocks — the simplest, most reliable move case.
    await openPage(page, 'Quick Notes')

    const blocks = page.locator('[data-testid="sortable-block"]')
    const originalFirstId = (await blocks.nth(0).getAttribute('data-block-id')) ?? ''
    const originalSecondId = (await blocks.nth(1).getAttribute('data-block-id')) ?? ''
    expect(originalFirstId).not.toBe('')
    expect(originalSecondId).not.toBe('')

    // Move the second block up (Ctrl+Shift+ArrowUp) so the order swaps.
    await focusBlock(page, 1)
    await page.keyboard.press('Control+Shift+ArrowUp')

    // Escape so the move settles and the next Ctrl+Z hits useUndoShortcuts.
    await blurEditors(page)

    // The previously-second block is now first.
    await expect(blocks.nth(0)).toHaveAttribute('data-block-id', originalSecondId, {
      timeout: 5000,
    })

    // Ctrl+Z — undo the move. Order must revert IN PLACE (no reopen): the
    // original first block is first again.
    await page.keyboard.press('Control+z')
    await expect(page.getByLabel('Notifications F8').getByText(/Und(one|id)/)).toBeVisible()
    await expect(blocks.nth(0)).toHaveAttribute('data-block-id', originalFirstId, {
      timeout: 5000,
    })

    // Ctrl+Shift+Z — redo re-applies the move, again in place.
    await page.keyboard.press('Control+Shift+z')
    await expect(page.getByLabel('Notifications F8').getByText(/Red(one|id)/)).toBeVisible()
    await expect(blocks.nth(0)).toHaveAttribute('data-block-id', originalSecondId, {
      timeout: 5000,
    })
  })
})
