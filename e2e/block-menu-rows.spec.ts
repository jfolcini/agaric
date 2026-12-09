import type { Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import { blockRow } from './domain'
import {
  activeMenu,
  expect,
  ipc,
  openPage,
  readClipboard,
  reopenPage,
  test,
  waitForBoot,
} from './helpers'

/**
 * The block context menu's copy rows and its Collapse / Expand row (#7343), read back from the
 * clipboard, or from the page after leaving it and coming back. Page mode's selection rows are in
 * `page-mode-block-menu.spec.ts`.
 */

const SCOPE = { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL }
const TITLE = 'Menu rows'

interface Seeded {
  pageId: string
  parent: string
  child: string
  sibling: string
}

async function seedPage(page: Page): Promise<Seeded> {
  const pageId = await ipc<string>(page, 'create_page_in_space', {
    parentId: null,
    content: TITLE,
    spaceId: SCOPE.space_id,
  })
  const create = async (content: string, parentId: string) =>
    (
      await ipc<{ id: string }>(page, 'create_block', {
        blockType: 'content',
        content,
        parentId,
        index: null,
        scope: SCOPE,
      })
    ).id
  const parent = await create('alpha', pageId)
  const child = await create('alpha child', parent)
  const sibling = await create('beta', pageId)
  return { pageId, parent, child, sibling }
}

async function openMenu(page: Page, blockId: string) {
  await page
    .locator(`[data-testid="block-static"][data-block-id="${blockId}"]`)
    .click({ button: 'right' })
  return activeMenu(page)
}

test.describe('block context menu rows @editor', () => {
  let seeded: Seeded
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    seeded = await seedPage(page)
    await openPage(page, TITLE)
  })

  test('the copy rows put the page link, the block and its subtree on the clipboard', async ({
    page,
  }) => {
    for (const [name, text] of [
      ['Copy page reference', `[[${seeded.pageId}]]`],
      ['Copy block content', 'alpha\n'],
      // Plain blocks in the Document dialect a paste reads back; a child is a `+` item.
      ['Copy subtree content', 'alpha\n\n  + alpha child\n'],
    ] as const) {
      const menu = await openMenu(page, seeded.parent)
      await menu.getByRole('menuitem', { name, exact: true }).click()
      await expect.poll(() => readClipboard(page)).toBe(text)
    }
  })

  test('Collapse hides the children and Expand shows them, each kept on return', async ({
    page,
  }) => {
    const child = blockRow(page, seeded.child)
    await expect(child).toBeVisible()
    await (
      await openMenu(page, seeded.parent)
    )
      .getByRole('menuitem', { name: /^Collapse( |$)/ })
      .click()
    await expect(child).toHaveCount(0)
    await reopenPage(page, TITLE)
    await expect(blockRow(page, seeded.sibling)).toBeVisible()
    await expect(child).toHaveCount(0)

    await (
      await openMenu(page, seeded.parent)
    )
      .getByRole('menuitem', { name: /^Expand( |$)/ })
      .click()
    await expect(child).toBeVisible()
    await reopenPage(page, TITLE)
    await expect(child).toBeVisible()
  })
})
