import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  expect,
  focusBlock,
  focusBlockById,
  ipc,
  openPage,
  reopenPage,
  saveBlock,
  selectEditorRange,
  test,
  waitForBoot,
} from './helpers'

/**
 * E2E for the selection BubbleMenu (finding f4).
 *
 * The only prior coverage was a unit test mocking TipTap's `BubbleMenu`. This
 * exercises the real drag-select → click-Bold flow end to end: a non-empty
 * TEXT selection makes `[data-testid="selection-bubble-menu"]` visible (its
 * `shouldShow` predicate, see src/components/editor-toolbar/SelectionBubbleMenu.tsx),
 * clicking the Bold mark toggle (`aria-label="Bold"`, from the `toolbar.bold`
 * i18n key → "Bold") applies the bold mark, and the saved static render
 * carries a `<strong>`.
 *
 * `selectEditorRange` is the proven proxy for a mouse drag-select used across
 * markdown-syntax.spec.ts — it sets a DOM Range and dispatches `selectionchange`
 * so ProseMirror (and therefore the BubbleMenu plugin) observes the selection.
 */

test.describe('Selection bubble menu (#924) @editor', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await openPage(page, 'Getting Started')
  })

  test('selecting a word shows the bubble menu and Bold applies the mark', async ({ page }) => {
    const editor = await focusBlock(page)

    // Clear and type fresh content.
    await page.keyboard.press('Control+a')
    await page.keyboard.type('hello world')

    await selectEditorRange(page, 0, 11)
    await expect(page.locator('[data-testid="selection-bubble-menu"]')).toContainText('2 words')

    // Select "world" — chars 6..11 ("hello " prefix is 6 chars).
    await selectEditorRange(page, 6, 11)

    // The bubble menu shows over a non-empty text selection.
    const bubble = page.locator('[data-testid="selection-bubble-menu"]')
    await expect(bubble).toBeVisible({ timeout: 5000 })

    // Click the Bold mark toggle inside the bubble. The button's accessible
    // name is the translated `toolbar.bold` label → "Bold".
    await bubble.getByRole('button', { name: 'Bold' }).click()

    // The selected word now carries the bold mark in the live editor.
    const boldEl = editor.locator('strong')
    await expect(boldEl).toBeVisible()
    await expect(boldEl).toHaveText('world')

    // Save and verify the bold survives into the static render. Re-focus the
    // editor first so the Enter keystroke reaches TipTap (the Bold click landed
    // on the bubble button, which sits outside the contenteditable).
    await editor.click()
    await saveBlock(page)
    const staticBlock = page
      .locator('[data-testid="sortable-block"]')
      .first()
      .locator('[data-testid="block-static"]')
    await expect(staticBlock.locator('strong')).toHaveText('world')
  })

  test('Bold marks the selected word of a bulleted block, past its list marker', async ({
    page,
  }) => {
    const blockId = await page
      .locator('[data-testid="block-static"]')
      .first()
      .getAttribute('data-block-id')
    if (blockId === null) throw new Error('the first block has no id')
    await ipc(page, 'set_property', {
      blockId,
      key: 'listStyle',
      value: {
        value_text: 'bullet',
        value_num: null,
        value_date: null,
        value_ref: null,
        value_bool: null,
      },
    })
    await reopenPage(page, 'Getting Started')

    const editor = await focusBlock(page)
    await expect(editor.locator('.list-marker')).toHaveCount(1)
    await page.keyboard.press('Control+a')
    await page.keyboard.type('hello world')
    await selectEditorRange(page, 6, 11)
    await page
      .locator('[data-testid="selection-bubble-menu"]')
      .getByRole('button', { name: 'Bold' })
      .click()
    await expect(editor.locator('strong')).toHaveText('world')

    await editor.click()
    await saveBlock(page)
    await reopenPage(page, 'Getting Started')
    expect((await ipc<{ content: string }>(page, 'get_block', { blockId })).content).toBe(
      'hello **world**',
    )
  })

  test('the link button opens empty over plain text after another link was opened', async ({
    page,
  }) => {
    await ipc(page, 'edit_block', {
      blockId: SEED_IDS.BLOCK_GS_1,
      toText: '[linked](https://example.com) plain',
    })
    await reopenPage(page, 'Getting Started')
    const editor = await focusBlockById(page, SEED_IDS.BLOCK_GS_1)
    const url = page.getByTestId('link-url-input')
    await selectEditorRange(page, 2, 2)
    await page.keyboard.press('ControlOrMeta+k')
    await expect(url).toHaveValue('https://example.com')
    // A click outside closes it, as Escape does, but forgets nothing.
    await editor.click()
    await expect(url).toHaveCount(0)

    await selectEditorRange(page, 7, 12)
    await page
      .getByTestId('selection-bubble-menu')
      .getByRole('button', { name: 'External link' })
      .click()

    await expect(page.getByTestId('link-label-input')).toHaveValue('plain')
    await expect(url).toHaveValue('')
  })

  test('bubble menu does NOT show when the selection is empty (caret only)', async ({ page }) => {
    await focusBlock(page)

    await page.keyboard.press('Control+a')
    await page.keyboard.type('hello world')

    // Collapse to a caret (no range). `shouldShow` requires a non-empty
    // selection, so the bubble stays hidden.
    await selectEditorRange(page, 5, 5)

    await expect(page.locator('[data-testid="selection-bubble-menu"]')).not.toBeVisible()
  })

  test('bubble menu does NOT show over a selected chip (atom node)', async ({ page }) => {
    // GS_2 contains a [[Quick Notes]] block-link chip. Focus it (editor mode)
    // and select EXACTLY the chip span via the DOM Selection API. ProseMirror
    // resolves a selection wrapping an atom inline node as a NodeSelection,
    // which the bubble's `shouldShow` excludes (mark toggles are meaningless
    // over a chip/atom — #924). This duck-types via the DOM rather than an
    // editor handle (no test-only editor global exists).
    const editor = await focusBlock(page, 1)
    const chip = editor.locator('[data-testid="block-link-chip"]')
    await expect(chip).toBeVisible()

    // Wrap the selection tightly around the chip node, then notify ProseMirror.
    const wrapped = await page.evaluate(() => {
      const el = document.querySelector(
        '[data-testid="block-editor"] [data-testid="block-link-chip"]',
      )
      if (!el) return false
      const range = document.createRange()
      range.selectNode(el)
      const selection = window.getSelection()
      selection?.removeAllRanges()
      selection?.addRange(range)
      document.dispatchEvent(new Event('selectionchange'))
      return true
    })
    expect(wrapped).toBe(true)

    // The bubble must never appear while a chip atom is the selection.
    await expect(page.locator('[data-testid="selection-bubble-menu"]')).not.toBeVisible()
  })
})
