/**
 * `[[` in the quick switcher, opened with Ctrl+O while text is being edited: Enter puts the
 * picked page's link where the caret was. Opening the palette saves the block and closes its
 * editor, so each test reads what the backend holds.
 */

import type { Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  expect,
  focusBlockById,
  ipc,
  openPage,
  reopenTitled,
  settleBackend,
  test,
  waitForBoot,
} from './helpers'
import { modeSwitch, PAGE_EDITOR } from './page-mode'

const SCOPE = { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL }
const TITLE = 'Palette link page'
const TARGET = 'Linked from the palette'

interface Seeded {
  pageId: string
  blockId: string
  link: string
}

/** A page holding one block of `content`, and the page its link will name. */
async function seedPage(page: Page, content: string): Promise<Seeded> {
  const create = (title: string) =>
    ipc<string>(page, 'create_page_in_space', {
      parentId: null,
      content: title,
      spaceId: SEED_IDS.SPACE_PERSONAL,
    })
  const target = await create(TARGET)
  const pageId = await create(TITLE)
  const { id } = await ipc<{ id: string }>(page, 'create_block', {
    blockType: 'content',
    content,
    parentId: pageId,
    index: null,
    scope: SCOPE,
    blockId: null,
  })
  await settleBackend(page)
  return { pageId, blockId: id, link: `[[${target}]]` }
}

async function storedBlocks(page: Page, pageId: string): Promise<Array<string | null>> {
  const { blocks } = await ipc<{ blocks: Array<{ content: string | null }> }>(
    page,
    'load_page_subtree',
    { rootBlockId: pageId, scope: SCOPE },
  )
  return blocks.map((block) => block.content)
}

/** Ctrl+O, then `[[` and the start of the target's title, until its row is the one Enter takes. */
async function searchLink(page: Page): Promise<void> {
  await page.keyboard.press('Control+o')
  const input = page.getByTestId('command-palette-input')
  await expect(input).toBeFocused()
  await input.fill('[[Linked from')
  await expect(
    page.getByTestId(/^palette-page-header-/).filter({ hasText: TARGET }),
  ).toHaveAttribute('aria-selected', 'true')
}

async function pickLink(page: Page): Promise<void> {
  await searchLink(page)
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('command-palette-input')).toBeHidden()
}

test.describe('a page link from the quick switcher @search @editor @links', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('goes at the caret of the block being edited, which goes on being edited', async ({
    page,
  }) => {
    const { pageId, blockId, link } = await seedPage(page, 'Before')
    await openPage(page, TITLE)
    const editor = await focusBlockById(page, blockId)
    await page.keyboard.type(' see now')
    for (let i = 0; i < 'now'.length; i++) await page.keyboard.press('ArrowLeft')
    await pickLink(page)

    await expect(editor).toBeFocused()
    await page.keyboard.type(', ')
    await reopenTitled(page, TITLE)
    await expect(page.getByTestId('block-static')).toHaveText(`Before see ${TARGET}, now`)
    expect(await storedBlocks(page, pageId)).toEqual([`Before see ${link}, now`])
  })

  test('goes after a trailing space, and into a new empty block', async ({ page }) => {
    const { pageId, blockId, link } = await seedPage(page, 'Before')
    await openPage(page, TITLE)
    await focusBlockById(page, blockId)
    await page.keyboard.type(' see ')
    await pickLink(page)
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('sortable-block')).toHaveCount(2)
    await expect(page.getByRole('textbox', { name: 'Block editor' })).toBeFocused()
    await expect(page.getByTestId('block-editor')).toHaveText('')
    await pickLink(page)
    await expect(page.getByTestId('block-editor')).toContainText(TARGET)

    await page.keyboard.press('Enter')
    await expect(page.getByTestId('sortable-block')).toHaveCount(3)
    await expect(page.getByTestId('block-editor')).toHaveText('')
    await searchLink(page)
    await page.keyboard.press('Escape')
    // Left with nothing written, the new block goes, as it does wherever it is left.
    await expect(page.getByTestId('sortable-block')).toHaveCount(2)

    await reopenTitled(page, TITLE)
    expect(await storedBlocks(page, pageId)).toEqual([`Before see ${link}`, link])
  })

  test('goes at the caret in page mode @pages', async ({ page }) => {
    const { pageId, link } = await seedPage(page, 'Before')
    await openPage(page, TITLE)
    await modeSwitch(page, 'Page').click()
    await page.locator(`${PAGE_EDITOR} [data-page-block]`).first().click()
    await page.keyboard.press('End')
    await page.keyboard.type(' see ')
    await pickLink(page)
    await expect.poll(() => storedBlocks(page, pageId)).toEqual([`Before see ${link}`])
  })

  test('is not written when Escape closes the palette, and the typed text is kept', async ({
    page,
  }) => {
    const { pageId, blockId } = await seedPage(page, 'Before')
    await openPage(page, TITLE)
    await focusBlockById(page, blockId)
    await page.keyboard.type(' typed')
    await searchLink(page)
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('command-palette-input')).toBeHidden()

    await reopenTitled(page, TITLE)
    await expect(page.getByTestId('block-static')).toHaveText('Before typed')
    expect(await storedBlocks(page, pageId)).toEqual(['Before typed'])
  })

  test('goes at the caret of a canvas card and of Edit as Markdown @canvas @markdown', async ({
    page,
  }) => {
    const { pageId, blockId, link } = await seedPage(page, 'Before now')
    await openPage(page, TITLE)
    await page.getByRole('button', { name: 'Page actions' }).click()
    await page.getByRole('menuitem', { name: 'Edit as Markdown', exact: true }).click()
    const buffer = page.getByRole('textbox', { name: 'Markdown source', exact: true })
    await expect(buffer).toBeFocused()
    await buffer.getByText('Before now').click()
    await page.keyboard.press('End')
    const caret = () => page.evaluate(() => getSelection()?.anchorOffset)
    await expect.poll(caret).toBe('Before now'.length)
    for (let i = 0; i < 'now'.length; i++) await page.keyboard.press('ArrowLeft')
    await expect.poll(caret).toBe('Before '.length)
    await pickLink(page)
    await expect(buffer).toContainText(`Before [[${TARGET}]]now`)
    await page.keyboard.press('Control+s')
    await expect.poll(() => storedBlocks(page, pageId)).toEqual([`Before ${link}now`])

    await ipc(page, 'set_property', {
      blockId: pageId,
      key: 'canvas',
      value: { value_text: 'true' },
    })
    await ipc(page, 'set_property', {
      blockId,
      key: 'canvas_rect',
      value: { value_text: '[0,0,240,120]' },
    })
    await settleBackend(page)
    await reopenTitled(page, TITLE)
    const card = page.getByTestId('canvas-card')
    await card.dblclick({ position: { x: 200, y: 100 } })
    await expect(card.locator('.ProseMirror')).toBeFocused()
    await page.keyboard.type(' and ')
    await pickLink(page)
    await expect(card.locator('.ProseMirror')).toBeFocused()
    await reopenTitled(page, TITLE)
    expect(await storedBlocks(page, pageId)).toEqual([`Before ${link}now and ${link}`])
  })
})
