import type { Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import { blockRow } from './domain'
import {
  activeSuggestionList,
  blurEditors,
  expect,
  focusBlockById,
  ipc,
  openPage,
  replaceEditorText,
  reopenPage,
  saveBlock,
  selectEditorRange,
  test,
  waitForBoot,
} from './helpers'

/**
 * The `{{` picker's *Insert embed…* row, and the link popover's Link text field and its refusal
 * of a disallowed URL (#7343), each read back from the stored block.
 */

const GS_1 = SEED_IDS.BLOCK_GS_1

async function stored(page: Page, blockId: string): Promise<string | null> {
  return (await ipc<{ content: string | null }>(page, 'get_block', { blockId })).content
}

test.describe('the {{ picker’s embed row @editor', () => {
  test('Insert embed… turns the picker to embed targets, and the picked page is embedded', async ({
    page,
  }) => {
    await waitForBoot(page)
    await openPage(page, 'Quick Notes')
    // An embed is the block's whole content, so start from a fresh block.
    await page.getByRole('button', { name: 'Add block' }).click()
    const editing = page.locator('[data-testid="sortable-block"]:has([data-testid="block-editor"])')
    const blockId = (await editing.getAttribute('data-block-id')) as string

    await page.keyboard.type('{{', { delay: 20 })
    await activeSuggestionList(page).getByRole('option', { name: 'Insert embed…' }).click()
    await page.keyboard.type('Getting Started', { delay: 20 })
    await activeSuggestionList(page)
      .getByRole('option', { name: /Getting Started/ })
      .first()
      .click()
    await blurEditors(page)

    await expect
      .poll(() => stored(page, blockId))
      .toBe(`{{embed ((${SEED_IDS.PAGE_GETTING_STARTED}))}}`)
    await reopenPage(page, 'Quick Notes')
    await expect(blockRow(page, blockId).getByTestId('embed-container')).toContainText(
      'Welcome to Agaric!',
    )
  })
})

test.describe('the link popover’s fields @editor', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await openPage(page, 'Getting Started')
    await focusBlockById(page, GS_1)
    await replaceEditorText(page, 'see docs')
    await selectEditorRange(page, 4, 8)
  })

  /** The selection bubble's External link, on the selected `docs`. */
  async function openLinkPopover(page: Page) {
    await page
      .getByTestId('selection-bubble-menu')
      .getByRole('button', { name: 'External link' })
      .click()
    const popover = page.getByTestId('link-edit-popover')
    await expect(popover).toBeVisible()
    return popover
  }

  test('Link text renames the selected word, which links to the URL', async ({ page }) => {
    const popover = await openLinkPopover(page)
    await popover.getByRole('textbox', { name: 'Link text' }).fill('the docs')
    const url = popover.getByRole('textbox', { name: 'URL' })
    await url.fill('example.com')
    await url.press('Enter')

    await saveBlock(page, 'Escape')
    await expect.poll(() => stored(page, GS_1)).toBe('see [the docs](https://example.com)')
    await reopenPage(page, 'Getting Started')
    await expect(blockRow(page, GS_1).getByTestId('external-link')).toHaveText('the docs')
  })

  test('a javascript: URL is refused with an alert, and nothing is linked', async ({ page }) => {
    const popover = await openLinkPopover(page)
    const url = popover.getByRole('textbox', { name: 'URL' })
    await url.fill('javascript:alert(1)')
    await url.press('Enter')

    await expect(popover.getByRole('alert')).toHaveText(
      'javascript: and data: URLs are not allowed',
    )
    await expect(url).toHaveAttribute('aria-invalid', 'true')
    await page.keyboard.press('Escape')
    await saveBlock(page, 'Escape')
    await expect.poll(() => stored(page, GS_1)).toBe('see docs')
  })
})
