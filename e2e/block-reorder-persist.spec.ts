// @real-backend
import type { Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  dndClickGuardLifted,
  dragBlock,
  expect,
  ipc,
  openPage,
  renderedFrame,
  reopenPage,
  settleBackend,
  test,
  waitForBoot,
} from './helpers'

/**
 * A reorder by the drag handle, with the mouse and from the keyboard, as the backend stores it.
 * On `REAL_BACKEND_SPECS`: the move's position is the backend's to assign, which the
 * mock's own `move_block` cannot show wrong.
 */

const SCOPE = { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL }

async function seedPage(page: Page, title: string): Promise<{ pageId: string; ids: string[] }> {
  const pageId = await ipc<string>(page, 'create_page_in_space', {
    parentId: null,
    content: title,
    spaceId: SCOPE.space_id,
  })
  const ids: string[] = []
  for (const content of ['one', 'two', 'three']) {
    const created = await ipc<{ id: string }>(page, 'create_block', {
      blockType: 'content',
      content,
      parentId: pageId,
      index: null,
      scope: SCOPE,
    })
    ids.push(created.id)
  }
  await settleBackend(page)
  return { pageId, ids }
}

/** The page's blocks in stored order, by content. */
async function storedOrder(page: Page, pageId: string): Promise<string[]> {
  const { items } = await ipc<{ items: Array<{ content: string | null }> }>(page, 'list_blocks', {
    request: { parentId: pageId, limit: 100 },
    scope: SCOPE,
  })
  return items.map((b) => b.content ?? '')
}

const shownOrder = (page: Page) =>
  page.locator('[data-testid="sortable-block"] [data-testid="block-static"]')

function row(page: Page, id: string | undefined) {
  return page.locator(`[data-testid="sortable-block"][data-block-id="${id}"]`)
}

test.describe('block reorder by the drag handle, stored @editor', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('a mouse drag moves the block, and the order is kept on return', async ({ page }) => {
    const { pageId, ids } = await seedPage(page, 'Reorder by mouse')
    await openPage(page, 'Reorder by mouse')
    await expect(shownOrder(page)).toHaveText(['one', 'two', 'three'])

    await row(page, ids[2]).hover()
    await dragBlock(page, row(page, ids[2]).getByTestId('drag-handle'), row(page, ids[0]))
    await dndClickGuardLifted(page)
    // Moved, it opens to edit; a page left before that shows it so on return.
    await expect(row(page, ids[2]).locator('[contenteditable="true"]')).toBeFocused()

    await expect.poll(() => storedOrder(page, pageId)).toEqual(['three', 'one', 'two'])
    await reopenPage(page, 'Reorder by mouse')
    await expect(shownOrder(page)).toHaveText(['three', 'one', 'two'])
  })

  test('Space, an arrow and Space on the handle move the block, and the order is kept on return', async ({
    page,
  }) => {
    const { pageId, ids } = await seedPage(page, 'Reorder by keys')
    await openPage(page, 'Reorder by keys')
    await expect(shownOrder(page)).toHaveText(['one', 'two', 'three'])

    const handle = row(page, ids[0]).getByTestId('drag-handle')
    await handle.focus()
    await expect(handle).toBeFocused()
    // Each key acts on the layout the one before it rendered.
    for (const key of ['Space', 'ArrowDown', 'Space']) {
      await page.keyboard.press(key)
      await renderedFrame(page)
    }

    await expect.poll(() => storedOrder(page, pageId)).toEqual(['two', 'one', 'three'])
    await expect(row(page, ids[0]).locator('[contenteditable="true"]')).toBeFocused()
    await reopenPage(page, 'Reorder by keys')
    await expect(shownOrder(page)).toHaveText(['two', 'one', 'three'])
  })
})
