import type { Page } from '@playwright/test'

import { runSlashCommand } from './domain'
import {
  activeMenu,
  activeSuggestionList,
  blurEditors,
  expect,
  focusBlockById,
  ipc,
  test,
  waitForBoot,
} from './helpers'
import { caret, openInPageMode, openPageByTitle, seedPage } from './page-mode'

/**
 * E2E — a write a command or a leave makes keeps the edit another device made of the block since
 * the editor took it, as typing does.
 *
 * The peer's edit is written straight to the backend, so the editor has not seen it: it is what a
 * sync lands while the block is being edited. The typing goes at the end of the block and a
 * command's marker at its start, with the peer's word between them.
 *
 * Real backend: the rebase is its own.
 */

const TITLE = 'Groceries'
const TEXT = 'Buy milk'
const PEER = 'Buy oat milk'

interface Row {
  content: string
  todo_state: string | null
}

const row = (page: Page, blockId: string) => ipc<Row>(page, 'get_block', { blockId })
const textOf = async (page: Page, blockId: string) => (await row(page, blockId)).content

const peerEdits = (page: Page, blockId: string) =>
  ipc(page, 'edit_block', { blockId, toText: PEER, baseText: null })

const shownRow = (page: Page, blockId: string) =>
  page.locator(`[data-testid="sortable-block"][data-block-id="${blockId}"]`)

/** Leave the block and the page, come back, and expect `text` stored and the peer's word shown. */
async function expectKept(page: Page, blockId: string, text: string | RegExp): Promise<void> {
  await expect.poll(() => textOf(page, blockId)).toMatch(text)
  await blurEditors(page)
  await openPageByTitle(page, 'Quick Notes')
  await openPageByTitle(page, TITLE)
  await expect(shownRow(page, blockId).getByTestId('block-static')).toContainText('oat milk')
  expect(await textOf(page, blockId)).toMatch(text)
}

test.describe('a write in block mode keeps a peer’s edit of the block @editor @sync', () => {
  let block: string
  let other: string

  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    const { ids } = await seedPage(page, TITLE, [
      [0, TEXT],
      [0, 'other'],
    ])
    ;[block, other] = ids as [string, string]
    await openPageByTitle(page, TITLE)
  })

  test('a slash command, with typing not saved yet', async ({ page }) => {
    await focusBlockById(page, block)
    await page.keyboard.press('End')
    await peerEdits(page, block)
    await page.keyboard.type(' today')
    await runSlashCommand(page, 'heading', 'Heading 1')

    await expectKept(page, block, /^# Buy oat milk today $/)
    await expect(shownRow(page, block).locator('h1')).toBeVisible()
  })

  test('Turn into in the toolbar', async ({ page }) => {
    await focusBlockById(page, block)
    await page.keyboard.press('End')
    await peerEdits(page, block)
    await page.keyboard.type(' today')
    await page.getByRole('button', { name: 'Turn into', exact: true }).first().click()
    await page.getByRole('menuitemradio', { name: 'Heading 2', exact: true }).click()

    await expectKept(page, block, /^## Buy oat milk today$/)
  })

  for (const editing of [true, false]) {
    test(`Turn into in the block menu, ${editing ? 'with typing not saved yet' : 'of a block not being edited'}`, async ({
      page,
    }) => {
      if (editing) {
        await focusBlockById(page, block)
        await page.keyboard.press('End')
      }
      await peerEdits(page, block)
      if (editing) await page.keyboard.type(' today')
      await shownRow(page, block)
        .getByTestId(editing ? 'block-editor' : 'block-static')
        .click({ button: 'right' })
      const menu = activeMenu(page)
      await menu.getByRole('menuitem', { name: /Turn into/ }).click()
      await menu.getByRole('menuitem', { name: 'Quote', exact: true }).click()

      await expectKept(page, block, editing ? /^> Buy oat milk today$/ : /^> Buy oat milk$/)
    })
  }

  test('leaving the block with a property line and a tag typed in it', async ({ page }) => {
    await focusBlockById(page, block)
    await page.keyboard.press('End')
    await peerEdits(page, block)
    await page.keyboard.type(' #work', { delay: 30 })
    await expect(activeSuggestionList(page)).toBeVisible()
    await page.keyboard.press('Escape')
    await page.keyboard.press('Shift+Enter')
    await page.keyboard.type('status:: done', { delay: 30 })
    await focusBlockById(page, other)

    await expectKept(page, block, /^Buy oat milk #\[[0-9A-Z]{26}\]$/)
    await expect(
      shownRow(page, block).getByTestId('property-chip').filter({ hasText: 'done' }),
    ).toBeVisible()
  })
})

test.describe('a write in page mode keeps a peer’s edit of the block @editor @sync', () => {
  let block: string

  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    const { ids } = await seedPage(page, TITLE, [
      [0, TEXT],
      [0, 'other'],
    ])
    block = ids[0] as string
    await openInPageMode(page, TITLE, 2)
  })

  test('a task marker', async ({ page }) => {
    await caret(page, 0, 0)
    await peerEdits(page, block)
    await page.keyboard.type('[ ] ')
    await caret(page, 1, 0)

    await expect.poll(async () => (await row(page, block)).todo_state).toBe('TODO')
    await expect.poll(() => textOf(page, block)).toBe(PEER)
  })

  test('a property line and a tag', async ({ page }) => {
    await caret(page, 0, 'end')
    await peerEdits(page, block)
    await page.keyboard.type(' #work', { delay: 30 })
    await expect(activeSuggestionList(page)).toBeVisible()
    await page.keyboard.press('Escape')
    await page.keyboard.press('Shift+Enter')
    await page.keyboard.type('status:: done', { delay: 30 })
    await caret(page, 1, 0)

    await expect.poll(() => textOf(page, block)).toMatch(/^Buy oat milk #\[[0-9A-Z]{26}\]$/)
  })
})
