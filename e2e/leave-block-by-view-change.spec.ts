import type { Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import { expect, focusBlock, ipc, openPage, settleBackend, test, waitForBoot } from './helpers'

/**
 * A view change taken while a block is being edited leaves the block the way a
 * blur does: the `key:: value` line typed into it becomes a property, not
 * literal text (#7457). The keyboard and mouse history steps and Focus search
 * change the view with the editor still focused, so no blur runs.
 */

const GS_1 = '0000000000000000000B10CK01'

interface PropertyRow {
  key: string
  value_text: string | null
}

const defineSize = (page: Page) =>
  ipc(page, 'create_property_def', {
    spaceId: SEED_IDS.SPACE_PERSONAL,
    key: 'size',
    valueType: 'text',
    options: null,
  })

async function sizeOf(page: Page, blockId: string): Promise<string | null> {
  const props = await ipc<PropertyRow[]>(page, 'get_properties', { blockId })
  return props.find((p) => p.key === 'size')?.value_text ?? null
}

async function draftOf(page: Page, blockId: string): Promise<string | null> {
  const drafts = await ipc<Array<{ block_id: string; content: string }>>(page, 'list_drafts', {})
  return drafts.find((d) => d.block_id === blockId)?.content ?? null
}

const LEAVES: Array<{ name: string; view: string; leave: (page: Page) => Promise<void> }> = [
  {
    name: 'Ctrl+Alt+Left',
    view: 'Pages',
    leave: (page) => page.keyboard.press('Control+Alt+ArrowLeft'),
  },
  { name: 'Ctrl+Shift+F', view: 'Search', leave: (page) => page.keyboard.press('Control+Shift+f') },
  {
    name: 'the mouse back button',
    view: 'Pages',
    leave: async (page) => {
      await page.evaluate(() => window.dispatchEvent(new MouseEvent('mouseup', { button: 3 })))
    },
  },
]

for (const { name, view, leave } of LEAVES) {
  test(`leaving a block by ${name} commits its property line @editor @pages @search`, async ({
    page,
  }) => {
    await waitForBoot(page)
    await defineSize(page)
    await openPage(page, 'Getting Started')
    const editor = await focusBlock(page, 0)
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.type('reworded text')
    await page.keyboard.press('Shift+Enter')
    await page.keyboard.type('size:: big')
    await expect(editor).toContainText('size:: big')

    await leave(page)
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(view)

    await expect
      .poll(async () => ({
        size: await sizeOf(page, GS_1),
        content: (await ipc<{ content: string }>(page, 'get_block', { blockId: GS_1 })).content,
      }))
      .toEqual({ size: 'big', content: 'reworded text' })
  })
}

// The draft row a pause saved holds a line the edit then took back: the leave saves nothing, so
// the row goes, or the boot's flush of drafts writes the line back.
test('leaving a block by Ctrl+Alt+Left drops the draft of a line typed and deleted @editor @pages', async ({
  page,
}) => {
  await waitForBoot(page)
  await defineSize(page)
  await openPage(page, 'Getting Started')
  const before = await ipc<{ content: string }>(page, 'get_block', { blockId: GS_1 })
  const editor = await focusBlock(page, 0)
  await page.keyboard.press('Control+End')
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.type('size:: big')
  await expect.poll(() => draftOf(page, GS_1), { timeout: 6000 }).toContain('size:: big')
  for (let i = 0; i <= 'size:: big'.length; i++) await page.keyboard.press('Backspace')
  await expect(editor).toHaveText(before.content)

  await page.keyboard.press('Control+Alt+ArrowLeft')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Pages')

  await expect.poll(() => draftOf(page, GS_1)).toBeNull()
  await ipc(page, 'flush_all_drafts', {})
  const block = await ipc<{ content: string }>(page, 'get_block', { blockId: GS_1 })
  expect(block.content).toBe(before.content)
})

test('leaving a canvas card by Ctrl+Alt+Left commits its property line @canvas @editor @pages', async ({
  page,
}) => {
  await waitForBoot(page)
  await defineSize(page)
  const pageId = await ipc<string>(page, 'create_page_in_space', {
    parentId: null,
    content: 'Leave canvas board',
    spaceId: SEED_IDS.SPACE_PERSONAL,
  })
  await ipc(page, 'set_property', { blockId: pageId, key: 'canvas', value: { value_text: 'true' } })
  const { id } = await ipc<{ id: string }>(page, 'create_block', {
    blockType: 'content',
    content: 'Alpha card',
    parentId: pageId,
    index: null,
    scope: { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL },
    blockId: null,
  })
  await ipc(page, 'set_property', {
    blockId: id,
    key: 'canvas_rect',
    value: { value_text: '[0,0,240,120]' },
  })
  await settleBackend(page)
  await openPage(page, 'Leave canvas board')
  await page.getByTestId('canvas-card').filter({ hasText: 'Alpha card' }).click()
  await page.keyboard.press('Enter')
  const editor = page.getByTestId('canvas-card').locator('.ProseMirror')
  await expect(editor).toBeFocused()
  // ProseMirror puts its selection back 20 ms after a focus, over a caret key sent before.
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 20)))
  await page.keyboard.press('Control+End')
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.type('size:: big')
  await expect(editor).toContainText('size:: big')

  await page.keyboard.press('Control+Alt+ArrowLeft')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Pages')

  await expect
    .poll(async () => ({
      size: await sizeOf(page, id),
      content: (await ipc<{ content: string }>(page, 'get_block', { blockId: id })).content,
    }))
    .toEqual({ size: 'big', content: 'Alpha card' })
})
