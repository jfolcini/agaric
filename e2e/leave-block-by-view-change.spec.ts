import type { Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import { expect, focusBlock, ipc, openPage, test, waitForBoot } from './helpers'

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
    await ipc(page, 'create_property_def', {
      spaceId: SEED_IDS.SPACE_PERSONAL,
      key: 'size',
      valueType: 'text',
      options: null,
    })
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
      .poll(async () => {
        const props = await ipc<PropertyRow[]>(page, 'get_properties', { blockId: GS_1 })
        return props.find((p) => p.key === 'size')?.value_text ?? null
      })
      .toBe('big')
    const block = await ipc<{ content: string }>(page, 'get_block', { blockId: GS_1 })
    expect(block.content).toBe('reworded text')
  })
}
