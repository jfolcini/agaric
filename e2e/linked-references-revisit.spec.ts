/**
 * Following a link back to a page shows the page's Linked references as they
 * are now. Page to page, the panel stays mounted and only its query re-keys,
 * and a link typed on the other page invalidates only that page's entry: the
 * returning page's cached entry has to be read again, not served as it was.
 */

import type { Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  activeSuggestionList,
  expect,
  focusBlock,
  ipc,
  openPage,
  saveBlock,
  settleBackend,
  test,
  waitForBoot,
} from './helpers'

const SPACE = SEED_IDS.SPACE_PERSONAL
const TARGET = 'Revisit target'
const SOURCE = 'Revisit source'
const TYPED_ON_SOURCE = 'Written on the source page'

/** A page of `contents`, one block each, in Personal; returns the page id. */
async function seedPage(page: Page, title: string, contents: string[]): Promise<string> {
  const pageId = await ipc<string>(page, 'create_page_in_space', {
    parentId: null,
    content: title,
    spaceId: SPACE,
  })
  for (const content of contents) {
    await ipc(page, 'create_block', {
      blockType: 'content',
      content,
      parentId: pageId,
      index: null,
      scope: { kind: 'active', space_id: SPACE },
      blockId: null,
    })
  }
  return pageId
}

test('a link typed on another page is in Linked references when it is followed back @editor @pages', async ({
  page,
}) => {
  await page.clock.install()
  await waitForBoot(page)
  const target = await seedPage(page, TARGET, ['The page links come back to'])
  await seedPage(page, 'Revisit elsewhere', [`An older link to [[${target}]]`])
  await seedPage(page, SOURCE, [TYPED_ON_SOURCE])
  await settleBackend(page)

  const linked = page.getByTestId('linked-references')
  await openPage(page, TARGET)
  await expect(linked).toContainText('An older link to')
  await expect(linked).not.toContainText(TYPED_ON_SOURCE)

  await openPage(page, SOURCE)
  await focusBlock(page, 0)
  await page.keyboard.press('End')
  await page.keyboard.type(` [[${TARGET}`, { delay: 30 })
  await expect(
    activeSuggestionList(page).locator('[data-testid="suggestion-item"]').first(),
  ).toBeVisible()
  await page.keyboard.press('Enter')
  // Picked: the picker waits for the results of the last letter typed, and has the keys till then.
  await expect(activeSuggestionList(page)).toHaveCount(0)
  await saveBlock(page, 'Escape')
  // Let the debounced refresh counters land while this page is open, so they
  // reach only its own entry and leave the target's cached one as it was.
  await settleBackend(page)
  await page.clock.fastForward(1000)

  await page.locator('[data-testid="block-link-chip"]', { hasText: TARGET }).click()
  await expect(page.locator('[aria-label="Page title"]')).toHaveText(TARGET)
  await expect(linked).toContainText(TYPED_ON_SOURCE)
  await expect(linked).toContainText('An older link to')
})
