// @real-backend
import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import { activeSheet, expect, focusBlockById, ipc, openPage, test, waitForBoot } from './helpers'

/**
 * The Block properties drawer opened right after a tag is typed offers that
 * tag's properties.
 *
 * The typed `#work` is saved as the drawer opens, and the tags in a block's text
 * are indexed by a background batch after that save, so the drawer's first read
 * is answered without it. This spec's bridge starts every such batch a second
 * late, and nothing here reopens the drawer.
 */
test.use({ slowMaterializerMs: 1000 })

const BLOCK = SEED_IDS.BLOCK_GS_1

test('the drawer offers the properties of a tag typed just before @editor', async ({ page }) => {
  await waitForBoot(page)
  await ipc(page, 'edit_block', { blockId: BLOCK, toText: 'Plan' })
  await ipc(page, 'set_property', {
    blockId: SEED_IDS.TAG_WORK,
    key: 'tag_properties',
    value: { value_list: ['effort'] },
  })
  await openPage(page, 'Getting Started')
  const editor = await focusBlockById(page, BLOCK)
  await editor.press('End')
  await page.keyboard.type(' #work ', { delay: 30 })
  await expect(editor.getByTestId('tag-ref-chip')).toHaveCount(1)
  await page.keyboard.press('Control+Shift+P')

  const sheet = activeSheet(page)
  await expect(sheet.getByText('Block properties')).toBeVisible()
  await expect(sheet.getByTestId('suggested-property-effort')).toBeVisible()
  await expect(sheet.getByText('No properties set')).toHaveCount(0)
})
