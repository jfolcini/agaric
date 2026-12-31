/**
 * Gutter controls must work while a block's editor is open/focused.
 *
 * The gutter controls (task-state checkbox, collapse caret, priority badge,
 * etc.) live OUTSIDE the block's contenteditable. With the editor focused, a
 * plain click on one of them used to BLUR the ProseMirror editor first; the
 * block then flushed and re-rendered/re-mounted, and the pending `click` event
 * was swallowed — the control did nothing.
 *
 * The fix adds `onMouseDown={(e) => e.preventDefault()}` to each affected
 * gutter button (mirroring the Mermaid node-view toggle): preventing the
 * mousedown default retains editor focus, so no blur/flush happens and the
 * `onClick` fires while the caret stays in the block.
 *
 * This is a focus-INTERACTION regression that unit tests can miss (jsdom has no
 * real focus/blur/flush pipeline), so we drive it through the live editor:
 * focus a block (cursor inside, editor mounted) and then click its gutter
 * controls and assert the state actually changes.
 */

import { expect, focusBlock, openPage, test, waitForBoot } from './helpers'

test.describe('Gutter controls work with the editor open (#1498) @editor', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await openPage(page, 'Getting Started')
  })

  test('the gutter task-state checkbox ticks when clicked with the editor focused', async ({
    page,
  }) => {
    // Open the first block's editor — the cursor is now inside the
    // contenteditable. The gutter task-marker sits OUTSIDE it.
    const editor = await focusBlock(page)
    await expect(editor).toBeFocused()

    const firstBlock = page.locator('[data-testid="sortable-block"]').first()
    const taskMarker = firstBlock.locator('[data-testid="task-marker"]')

    // GS_1 has no task state, so no checkbox: Ctrl+Enter makes it a task,
    // the editor still open.
    await expect(taskMarker).toHaveCount(0)
    await page.keyboard.press('Control+Enter')
    await expect(firstBlock.locator('[data-testid="task-checkbox-todo"]')).toBeVisible()

    // THE BUG: with the editor focused, this click does NOTHING — the editor
    // blurs first, the block flushes/re-mounts, and the click is swallowed.
    // WITH THE FIX: mousedown is prevented, the editor keeps focus, the click
    // fires, and the task is DONE.
    await taskMarker.click()
    await expect(firstBlock.locator('[data-testid="task-checkbox-done"]')).toBeVisible()

    // The editor is still mounted after the click (no flush/remount): the caret
    // stays in the block. This is the other half of the focus-retention contract.
    await expect(editor).toBeVisible()

    // A second click with the editor STILL focused opens the task again,
    // proving the focus-retention holds across repeated gutter interactions.
    await taskMarker.click()
    await expect(firstBlock.locator('[data-testid="task-checkbox-todo"]')).toBeVisible()
    await expect(editor).toBeVisible()
  })

  test('a press on a chip let go beside it opens no editor', async ({ page }) => {
    const row = page.getByTestId('sortable-block').first()
    await focusBlock(page)
    await page.keyboard.press('Control+Shift+1')
    await page.keyboard.press('Escape')
    const chip = row.getByTestId('priority-badge')
    const metadata = row.locator('.block-metadata-row')
    const [from, room] = [await chip.boundingBox(), await metadata.boundingBox()]
    if (from === null || room === null) throw new Error('the chips have no layout box')
    const y = from.y + from.height / 2

    await page.mouse.move(from.x + from.width / 2, y)
    await page.mouse.down()
    await page.mouse.move(room.x + room.width - 20, y, { steps: 5 })
    await page.mouse.up()
    // A press there alone does open it.
    await expect(page.getByTestId('block-editor')).toHaveCount(0)
    await page.mouse.click(room.x + room.width - 20, y)
    await expect(page.getByTestId('block-editor')).toBeVisible()
  })

  test('the gutter priority badge cycles priority when clicked with the editor focused', async ({
    page,
  }) => {
    // Verify a SECOND gutter control behaves the same. Use the seeded "Projects"
    // page: PROJ_1 carries priority '1', so its priority badge renders at rest.
    await openPage(page, 'Projects')

    const proj1 = page.locator('[data-testid="sortable-block"]').first()
    const badge = proj1.locator('[data-testid="priority-badge"]')
    await expect(badge).toBeVisible()
    await expect(badge).toHaveText('P1')

    // Open PROJ_1's editor so the cursor is inside the contenteditable; the
    // priority badge sits OUTSIDE it.
    const editor = await focusBlock(page)
    await expect(editor).toBeFocused()

    // THE BUG: with the editor focused this click would be swallowed. WITH THE
    // FIX: the click cycles the priority P1 → P2 (cycle is [null, 1, 2, 3]) and
    // the editor keeps focus.
    await badge.click()
    await expect(badge).toHaveText('P2')
    await expect(editor).toBeVisible()
  })
})
