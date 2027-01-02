// @real-backend
/**
 * `[[` in the quick switcher, opened with Ctrl+O while text is being edited: Enter puts the
 * picked page's link where the caret was. Opening the palette saves the block and closes its
 * editor, so each test reads what the backend holds.
 */

import type { Locator, Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  expect,
  focusBlockById,
  ipc,
  openPage,
  pageTitle,
  reopenTitled,
  selectEditorRange,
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

/**
 * Put the caret `offset` characters into the text of `within`, in the focused editor that holds
 * it. Not the `focus` command: it focuses again a frame later, taking the focus from the palette.
 */
function setCaret(within: Locator, offset: number): Promise<void> {
  return within.evaluate((el, at) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    let left = at
    let node = walker.nextNode()
    while (node !== null && left > (node.textContent ?? '').length) {
      left -= (node.textContent ?? '').length
      node = walker.nextNode()
    }
    if (node === null) throw new Error(`the text is shorter than ${at}`)
    const { editor } = el.closest('.ProseMirror') as unknown as {
      editor: {
        view: { posAtDOM: (node: Node, offset: number, bias: number) => number }
        commands: { setTextSelection: (pos: number) => boolean }
      }
    }
    editor.commands.setTextSelection(editor.view.posAtDOM(node, left, 1))
  }, offset)
}

test.describe('a page link from the quick switcher @search @editor @pages', () => {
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
    await expect(editor).toHaveText('Before see now')
    const caret = 'Before see '.length
    await selectEditorRange(page, caret, caret)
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
    // It gives the caret back once more as it has faded out.
    await expect(page.getByTestId('command-palette-input')).toHaveCount(0)
    await expect(page.getByRole('textbox', { name: 'Block editor' })).toBeFocused()
    await expect(page.getByTestId('sortable-block')).toHaveCount(3)
    await page.keyboard.press('Escape')
    // Left with nothing written, the new block goes, as it does wherever it is left.
    await expect(page.getByTestId('sortable-block')).toHaveCount(2)

    await reopenTitled(page, TITLE)
    expect(await storedBlocks(page, pageId)).toEqual([`Before see ${link}`, link])
  })

  test('goes after bold text whose trailing space is saved outside the bold', async ({ page }) => {
    const { pageId, blockId, link } = await seedPage(page, 'Before')
    await openPage(page, TITLE)
    const editor = await focusBlockById(page, blockId)
    await page.keyboard.type(' ')
    await page.keyboard.press('Control+b')
    await page.keyboard.type('bold ')
    await expect(editor.locator('strong')).toHaveText('bold ')
    await pickLink(page)

    await reopenTitled(page, TITLE)
    expect(await storedBlocks(page, pageId)).toEqual([`Before **bold** ${link}`])
  })

  test('is text in a code block, which stays whole, in a block and in page mode', async ({
    page,
  }) => {
    const { pageId, blockId } = await seedPage(page, '```\nab\nc\n```')
    await openPage(page, TITLE)
    await focusBlockById(page, blockId)
    await selectEditorRange(page, 1, 1)
    await pickLink(page)
    await reopenTitled(page, TITLE)
    expect(await storedBlocks(page, pageId)).toEqual([`\`\`\`\na[[${TARGET}]]b\nc\n\`\`\``])

    await modeSwitch(page, 'Page').click()
    const code = page.locator(`${PAGE_EDITOR} pre code`)
    await expect(code).toContainText(`a[[${TARGET}]]b`)
    await code.click()
    await expect(page.locator(PAGE_EDITOR)).toBeFocused()
    await setCaret(code, 1)
    await pickLink(page)
    await expect
      .poll(() => storedBlocks(page, pageId))
      .toEqual([`\`\`\`\na[[${TARGET}]][[${TARGET}]]b\nc\n\`\`\``])
  })

  test('goes at the caret in page mode @pages', async ({ page }) => {
    const { pageId, link } = await seedPage(page, 'Before')
    await openPage(page, TITLE)
    await modeSwitch(page, 'Page').click()
    const block = page.locator(`${PAGE_EDITOR} [data-page-block]`).first()
    await block.click()
    await page.keyboard.type(' see ')
    await expect(block).toContainText('Before see')
    await pickLink(page)
    await expect.poll(() => storedBlocks(page, pageId)).toEqual([`Before see ${link}`])
  })

  for (const { name, write, stored } of [
    {
      name: 'at the caret ahead of a property line',
      write: async (page: Page) => {
        await page.keyboard.press('End')
        await page.keyboard.press('Shift+Enter')
        await page.keyboard.type('status:: done', { delay: 30 })
        await selectEditorRange(page, 'Before'.length, 'Before'.length)
      },
      stored: (link: string) => [`Before${link} now`],
    },
    {
      name: 'at the end where the caret was in a property line',
      write: async (page: Page) => {
        await page.keyboard.press('End')
        await page.keyboard.press('Shift+Enter')
        await page.keyboard.type('status:: done', { delay: 30 })
      },
      stored: (link: string) => [`Before now${link}`],
    },
    {
      name: 'at the end where the caret was in a second paragraph',
      write: async (page: Page, editor: Locator) => {
        await page.keyboard.press('End')
        await editor.evaluate((el) =>
          (
            el as HTMLElement & { editor: { commands: { splitBlock: () => boolean } } }
          ).editor.commands.splitBlock(),
        )
        await page.keyboard.type('more')
      },
      stored: (link: string) => [`Before now${link}`, 'more'],
    },
  ]) {
    test(`goes ${name}, which leaving the block takes out of its text`, async ({ page }) => {
      const { pageId, blockId, link } = await seedPage(page, 'Before now')
      await openPage(page, TITLE)
      await write(page, await focusBlockById(page, blockId))
      await pickLink(page)

      await expect(pageTitle(page)).toHaveText(TITLE)
      await reopenTitled(page, TITLE)
      expect(await storedBlocks(page, pageId)).toEqual(stored(link))
    })
  }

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

  test('goes into Edit as Markdown on an Enter pressed before the page is found @markdown', async ({
    page,
  }) => {
    await seedPage(page, 'Before now')
    await openPage(page, TITLE)
    await page.getByRole('button', { name: 'Page actions' }).click()
    await page.getByRole('menuitem', { name: 'Edit as Markdown', exact: true }).click()
    const buffer = page.getByRole('textbox', { name: 'Markdown source', exact: true })
    await expect(buffer).toBeFocused()
    await setCaret(buffer.getByText('Before now'), 'Before '.length)
    await page.keyboard.press('Control+o')
    await expect(page.getByTestId('command-palette-input')).toBeFocused()
    await page.keyboard.insertText('[[Linked from')
    await page.keyboard.press('Enter')
    await expect(buffer).toContainText(`Before [[${TARGET}]]now`)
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
    await setCaret(buffer.getByText('Before now'), 'Before '.length)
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
