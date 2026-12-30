import { devices } from '@playwright/test'

import {
  answerHeld,
  expect,
  holdAnswer,
  navigateToView,
  renderedFrame,
  test,
  waitForBoot,
} from './helpers'

/**
 * "Add block" pressed while the roving editor sits on a fresh empty block, by a
 * mouse and by a tap: the press adds a block, which takes the editor, and the
 * blur cleanup drops the abandoned empty one.
 *
 * In the mouse case, Enter creates a sibling and focuses it before the next
 * "Add block" press. The button keeps the editor focused through the press. A
 * tap needs that: its blur is not held until the release the way a mouse
 * press's is (`useEditorBlur`).
 * The mock answers synchronously, so the desktop test injects the backend's IPC
 * latency test-side and drives the click as mousedown / mouseup with a drawn
 * frame between them.
 */

const IPC_LATENCY_MS = 120

type LatencyWindow = Window & {
  __TAURI_INTERNALS__?: Record<string, unknown>
}

// Tall enough that the seeded day plus two new rows never scroll: with the page
// at its scroll limit, the shrinking row would pull the document up under the
// pointer and hide the shift this spec is about.
test.use({ viewport: { width: 1280, height: 1024 } })

test('adds a block when the button is clicked while an empty block is being edited @editor @journal @mobile', async ({
  page,
}) => {
  await waitForBoot(page)
  await navigateToView(page, 'Journal')
  await page.evaluate((ms) => {
    const w = window as LatencyWindow
    const internals = w.__TAURI_INTERNALS__
    if (!internals) throw new Error('no __TAURI_INTERNALS__ to inject IPC latency into')
    const original = internals['invoke'] as (cmd: string, args: unknown, opts?: unknown) => unknown
    const slow = new Set(['create_block', 'delete_block', 'edit_block', 'load_page_subtree'])
    internals['invoke'] = async (cmd: string, args: unknown, opts?: unknown) => {
      const result = await original(cmd, args, opts)
      if (slow.has(cmd)) {
        await new Promise((resolve) => setTimeout(resolve, ms))
      }
      return result
    }
  }, IPC_LATENCY_MS)

  const addBlock = page.getByRole('button', { name: /add block/i }).first()
  const editor = page.getByRole('textbox', { name: 'Block editor' })
  const rows = page.locator('[data-testid="sortable-block"]')
  await expect(rows.first()).toBeVisible()
  const seeded = await rows.count()

  await addBlock.click()
  await expect(editor).toBeVisible()
  await editor.pressSequentially('zap of ink', { delay: 10 })
  await page.keyboard.press('Enter')
  // The create resolves and focuses the new empty block: the window.
  await expect(
    page.locator('[data-testid="block-static"]', { hasText: 'zap of ink' }),
  ).toBeVisible()
  await expect(editor).toBeVisible()
  const emptyBlockId = await page
    .locator('[data-testid="block-editor"]')
    .getAttribute('data-block-id')

  const box = await addBlock.boundingBox()
  if (!box) throw new Error('Add block button has no box')
  expect(box.y + box.height).toBeLessThan(1024)
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  // A real click's press: a blur it causes reshapes the rows before the release.
  await renderedFrame(page)
  await page.mouse.up()

  // The click created a block, which took the editor; the abandoned empty
  // block was dropped by the blur cleanup.
  await expect(editor).toBeVisible()
  await expect
    .poll(() => page.locator('[data-testid="block-editor"]').getAttribute('data-block-id'))
    .not.toBe(emptyBlockId)
  await expect.poll(() => rows.count()).toBe(seeded + 2)

  // Durable: text committed into the block the click created outlives a view
  // round-trip (Enter commits it; Escape would discard it).
  await editor.pressSequentially('bun kit', { delay: 10 })
  await page.keyboard.press('Enter')
  const committed = page.locator('[data-testid="block-static"]', { hasText: 'bun kit' })
  await expect(committed).toBeVisible()
  await navigateToView(page, 'Pages')
  await navigateToView(page, 'Journal')
  await expect(committed).toBeVisible()
})

const iPhone13 = devices['iPhone 13']

test.describe('on touch @editor @journal @mobile', () => {
  test.use({
    viewport: iPhone13.viewport,
    userAgent: iPhone13.userAgent,
    isMobile: true,
    hasTouch: true,
  })

  // A tap's blur runs before its click, not held as a mouse press's is; the
  // button keeps the empty block focused through the tap.
  test('a tap on Add block while an empty block is being edited adds a block, which takes the editor', async ({
    page,
  }) => {
    await waitForBoot(page)
    const addBlock = page.getByRole('button', { name: /add block/i }).first()
    const editor = page.getByRole('textbox', { name: 'Block editor' })
    const editorRow = page.locator('[data-testid="block-editor"]')

    await addBlock.tap()
    await expect(editor).toBeVisible()
    await editor.pressSequentially('zap of ink', { delay: 10 })
    await page.keyboard.press('Enter')
    await expect(
      page.locator('[data-testid="block-static"]', { hasText: 'zap of ink' }),
    ).toBeVisible()
    await expect(editor).toBeVisible()
    const emptyBlockId = await editorRow.getAttribute('data-block-id')
    if (emptyBlockId === null) throw new Error('the empty block has no id')

    await addBlock.tap()

    await expect(editorRow).toHaveCount(1)
    await expect(editorRow).not.toHaveAttribute('data-block-id', emptyBlockId)
    await editor.pressSequentially('bun kit', { delay: 10 })
    await page.keyboard.press('Enter')
    const committed = page.locator('[data-testid="block-static"]', { hasText: 'bun kit' })
    await expect(committed).toBeVisible()
    await navigateToView(page, 'Pages')
    await navigateToView(page, 'Journal')
    await expect(committed).toBeVisible()
  })
})

// The day is on screen as soon as its page is written, before the press hears of it.
test('a line being written keeps the caret when the press on Add your first block hears of the day after it @editor @journal', async ({
  page,
}) => {
  await waitForBoot(page)
  await navigateToView(page, 'Journal')
  await page.getByRole('button', { name: 'Next day' }).click()
  await holdAnswer(page, 'create_page_in_space')
  await page.getByRole('button', { name: 'Add your first block' }).click()
  await expect(page.getByRole('textbox', { name: 'Block editor' })).toBeFocused()
  await page.keyboard.type('first')
  await page.keyboard.press('Enter')
  await page.keyboard.type('second')

  await answerHeld(page)
  // At a typist's pace: the answer is worked through between two letters.
  await page.keyboard.type(' line of the day', { delay: 50 })
  await page.keyboard.press('Escape')

  await navigateToView(page, 'Pages')
  await navigateToView(page, 'Journal')
  await expect(page.getByTestId('sortable-block')).toHaveText(['first', 'second line of the day'])
})

test('a press on Add block adds a line below the one Enter made, before the first press is answered @editor @journal', async ({
  page,
}) => {
  await waitForBoot(page)
  await navigateToView(page, 'Journal')
  await holdAnswer(page, 'create_block')
  const addBlock = page.getByRole('button', { name: /add block/i }).first()
  const editor = page.getByRole('textbox', { name: 'Block editor' })
  const editorRow = page.getByTestId('block-editor')

  await addBlock.click()
  await expect(editor).toBeFocused()
  await page.keyboard.type('zap of ink')
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('block-static').getByText('zap of ink')).toBeVisible()
  await expect(editor).toHaveText('')
  const byEnter = await editorRow.getAttribute('data-block-id')
  if (byEnter === null) throw new Error('the line Enter made has no id')

  await addBlock.click()
  await expect(editorRow).not.toHaveAttribute('data-block-id', byEnter)
  await page.keyboard.type('bun kit')
  await answerHeld(page)
  await page.keyboard.press('Escape')
  const lines = page.getByTestId('sortable-block')
  await expect(lines.nth(-2)).toHaveText('zap of ink')

  await navigateToView(page, 'Pages')
  await navigateToView(page, 'Journal')
  await expect(lines.nth(-2)).toHaveText('zap of ink')
  await expect(lines.last()).toHaveText('bun kit')
})

test('a press on Add block adds a line below the one Enter made, before the press that made the day is answered @editor @journal', async ({
  page,
}) => {
  await waitForBoot(page)
  await navigateToView(page, 'Journal')
  await page.getByRole('button', { name: 'Next day' }).click()
  await holdAnswer(page, 'create_page_in_space')
  await page.getByRole('button', { name: 'Add your first block' }).click()
  await expect(page.getByRole('textbox', { name: 'Block editor' })).toBeFocused()
  await page.keyboard.type('first')
  await page.keyboard.press('Enter')
  const lines = page.getByTestId('sortable-block')
  await expect(lines).toHaveCount(2)
  const editorRow = page.getByTestId('block-editor')
  const byEnter = await lines.last().getAttribute('data-block-id')
  if (byEnter === null) throw new Error('the line Enter made has no id')
  await expect(editorRow).toHaveAttribute('data-block-id', byEnter)

  await page.getByRole('button', { name: /add block/i }).click()
  await expect(editorRow).not.toHaveAttribute('data-block-id', byEnter)
  await page.keyboard.type('second')
  await answerHeld(page)
  await page.keyboard.press('Escape')
  await expect(lines).toHaveText(['first', 'second'])

  await navigateToView(page, 'Pages')
  await navigateToView(page, 'Journal')
  await expect(lines).toHaveText(['first', 'second'])
})
