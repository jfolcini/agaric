import type { Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  expect,
  focusBlockById,
  ipc,
  openPage,
  reopenPage,
  saveBlock,
  test,
  waitForBoot,
} from './helpers'

/**
 * Keys inside the editor's node views, in block mode:
 *
 * - the image resize handle (`ImageResizeHandle`): ArrowLeft / ArrowDown
 *   shrink by 10 px, Shift + an arrow moves 50 px, Home returns to the natural
 *   size; `image-resize.spec.ts` presses only ArrowRight.
 * - the math source field (`MathNodeView`): Enter and Escape close it and hand
 *   the caret back to the block, keeping what was typed.
 *
 * Each checks the stored Markdown, then the render after a reopen.
 */

// SEED_IDS.BLOCK_GS_1 (src/lib/tauri-mock/seed.ts).
const GS_1 = SEED_IDS.BLOCK_GS_1
// Same-origin, so it loads, and 100×100, so the widths below are exact.
const IMG_URL = '/agaric.svg'

async function storedContent(page: Page): Promise<string> {
  return (await ipc<{ content: string }>(page, 'get_block', { blockId: GS_1 })).content
}

async function clearAndType(page: Page, text: string) {
  const editor = await focusBlockById(page, GS_1)
  await page.keyboard.press('Control+a')
  await page.keyboard.press('Delete')
  await editor.pressSequentially(text)
  return editor
}

test.describe('node view keys @editor @attachments', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await openPage(page, 'Getting Started')
  })

  test('image resize handle: arrows, Shift + arrow and Home set the stored width', async ({
    page,
  }) => {
    await clearAndType(page, `pic ![a cat](${IMG_URL}) done`)
    const img = page.getByTestId('image-node-view').locator('img[alt="a cat"]')
    await expect(img).toHaveCSS('width', '100px')
    const handle = page.getByRole('slider', { name: 'Resize image a cat' })

    await handle.focus()
    const steps: Array<[string, string]> = [
      ['ArrowLeft', '90px'],
      ['ArrowDown', '80px'],
      ['Shift+ArrowUp', '130px'],
      ['Home', '100px'],
      ['Shift+ArrowRight', '150px'],
    ]
    for (const [key, width] of steps) {
      await page.keyboard.press(key)
      await expect(img, `after ${key}`).toHaveCSS('width', width)
    }

    await saveBlock(page, 'Escape')
    // The width rides in the alt as Obsidian's `|width` suffix.
    await expect.poll(() => storedContent(page)).toBe(`pic ![a cat|150](${IMG_URL}) done`)
    await reopenPage(page, 'Getting Started')
    await expect(page.locator('[data-testid="block-static"] img[alt="a cat"]')).toHaveCSS(
      'width',
      '150px',
    )
  })

  test('math source field: Enter and Escape close it and keep the edit', async ({ page }) => {
    const editor = await clearAndType(page, 'sum $x+y$ tail')
    await expect(editor.locator('.katex')).toBeVisible()
    const source = page.getByTestId('math-source-input')

    await editor.getByTestId('math-rendered').click()
    await expect(source).toBeFocused()
    await source.fill('a^2')
    await page.keyboard.press('Enter')
    await expect(source).toHaveCount(0)
    await expect(editor).toBeFocused()

    await editor.getByTestId('math-rendered').click()
    await expect(source).toBeFocused()
    await expect(source).toHaveValue('a^2')
    await source.fill('b^2')
    await page.keyboard.press('Escape')
    await expect(source).toHaveCount(0)
    // Escape left the source field, not the block.
    await expect(editor).toBeFocused()

    await saveBlock(page, 'Escape')
    await expect.poll(() => storedContent(page)).toBe('sum $b^2$ tail')
    await reopenPage(page, 'Getting Started')
    await expect(
      page.locator(`[data-block-id="${GS_1}"] [data-testid="block-static"] .katex`),
    ).toBeVisible()
  })
})
