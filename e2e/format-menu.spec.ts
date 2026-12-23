import type { Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  activePopover,
  expect,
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
 * The toolbar's Format menu: each mark row on a selected word, and the highlight colours
 * under it. Each is read back as the block's stored markdown.
 */

const GS_1 = SEED_IDS.BLOCK_GS_1

async function storedText(page: Page): Promise<string> {
  return (await ipc<{ content: string | null }>(page, 'get_block', { blockId: GS_1 })).content ?? ''
}

/** Put `the claim here` in GS_1 and select `claim`. */
async function selectClaim(page: Page): Promise<void> {
  await focusBlockById(page, GS_1)
  await page.keyboard.press('Control+a')
  await page.keyboard.type('the claim here')
  await expect(page.locator('[data-testid="block-editor"] [contenteditable="true"]')).toHaveText(
    'the claim here',
  )
  await selectEditorRange(page, 4, 9)
}

/** Open the toolbar's Format menu and press `name` in its `part`: the marks, or the colours. */
async function pressInFormat(
  page: Page,
  name: string,
  part: 'toolbar' | 'radiogroup' = 'toolbar',
): Promise<void> {
  await page
    .getByTestId('formatting-toolbar')
    .getByRole('button', { name: 'Format', exact: true })
    .click()
  const partName = part === 'toolbar' ? 'Format' : 'Highlight colour'
  await activePopover(page)
    .getByRole(part, { name: partName, exact: true })
    .getByRole(part === 'toolbar' ? 'button' : 'radio', { name, exact: true })
    .click()
  // The menu stays open for the next mark, and this Escape closes it alone.
  await page.keyboard.press('Escape')
  await expect(activePopover(page)).toHaveCount(0)
}

test.describe('Format menu marks @editor @markdown', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await openPage(page, 'Getting Started')
  })

  for (const [name, marked] of [
    ['Italic', 'the *claim* here'],
    ['Inline code', 'the `claim` here'],
    ['Strikethrough', 'the ~~claim~~ here'],
    ['Highlight', 'the ==claim== here'],
    ['Underline', 'the <u>claim</u> here'],
  ] as const) {
    test(`${name} marks the selected word, and a second press takes it off`, async ({ page }) => {
      await selectClaim(page)
      await pressInFormat(page, name)
      await saveBlock(page, 'Escape')
      await expect.poll(() => storedText(page)).toBe(marked)

      await focusBlockById(page, GS_1)
      await selectEditorRange(page, 4, 9)
      await pressInFormat(page, name)
      await saveBlock(page, 'Escape')
      await expect.poll(() => storedText(page)).toBe('the claim here')
    })
  }

  test('each highlight colour in the Format menu is stored as its emoji', async ({ page }) => {
    await selectClaim(page)
    for (const [name, marked] of [
      ['Orange highlight', 'the ==🟠claim== here'],
      ['Yellow highlight', 'the ==🟡claim== here'],
      ['Green highlight', 'the ==🟢claim== here'],
      ['Blue highlight', 'the ==🔵claim== here'],
      ['Purple highlight', 'the ==🟣claim== here'],
      ['Default highlight', 'the ==claim== here'],
    ] as const) {
      await pressInFormat(page, name, 'radiogroup')
      await saveBlock(page, 'Escape')
      await expect.poll(() => storedText(page)).toBe(marked)
      await focusBlockById(page, GS_1)
      await selectEditorRange(page, 4, 9)
    }
    await saveBlock(page, 'Escape')
    await reopenPage(page, 'Getting Started')
    await expect(
      page.locator(`[data-testid="block-static"][data-block-id="${GS_1}"] mark`),
    ).toHaveText('claim')
  })
})
