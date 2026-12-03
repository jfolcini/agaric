import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import { expect, ipc, openPage, test, waitForBoot } from './helpers'

/**
 * The `((ref))` peek caches what it fetched; an edit of its target drops that
 * cache, so the next hover shows the edit rather than waiting out a timer.
 */

test('a re-hover of a block-reference peek shows its target’s edit @editor', async ({ page }) => {
  await waitForBoot(page)
  await ipc(page, 'edit_block', {
    blockId: SEED_IDS.BLOCK_QN_2,
    toText: `See ((${SEED_IDS.BLOCK_GS_1}))`,
  })
  await openPage(page, 'Quick Notes')
  const chip = page.locator(
    `[data-block-id="${SEED_IDS.BLOCK_QN_2}"] [data-testid="block-ref-chip"]`,
  )
  const peek = page.getByTestId('ref-peek')

  await chip.hover()
  await expect(peek).toContainText('Welcome to Agaric!')
  await page.mouse.move(0, 0)
  await expect(peek).toHaveCount(0)

  await ipc(page, 'edit_block', {
    blockId: SEED_IDS.BLOCK_GS_1,
    toText: 'Edited after the first look',
  })

  await chip.hover()
  await expect(peek).toContainText('Edited after the first look')
})
