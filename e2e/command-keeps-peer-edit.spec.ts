// @real-backend
import type { Page } from '@playwright/test'

import { runSlashCommand } from './domain'
import {
  activeMenu,
  activeSuggestionList,
  blurEditors,
  expect,
  focusBlockById,
  ipc,
  settleBackend,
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
 * command's marker at its start, with the peer's word between them. A save from outside the editor
 * is one computed from a text the app read before.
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

/**
 * The next `edit_block` the app sends for `blockId` finds that the peer wrote `text` there first:
 * it lands after the app read the block and before the app's save.
 */
const peerLandsFirst = (page: Page, blockId: string, text: string) =>
  page.evaluate(
    ([id, toText]) => {
      const internals = (
        window as unknown as {
          __TAURI_INTERNALS__: {
            invoke: (
              cmd: string,
              args?: Record<string, unknown>,
              opts?: unknown,
            ) => Promise<unknown>
          }
        }
      ).__TAURI_INTERNALS__
      const invoke = internals.invoke.bind(internals)
      internals.invoke = async (cmd, args, opts) => {
        if (cmd === 'edit_block' && args?.['blockId'] === id) {
          internals.invoke = invoke
          await invoke(cmd, { blockId: id, toText, baseText: null })
        }
        return invoke(cmd, args, opts)
      }
    },
    [blockId, text] as const,
  )

test.describe('a save from outside the editor keeps a peer’s edit of the block @pages @sync', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  /** Leave the page and come back, and expect `text` stored and `shown` shown. */
  async function expectStored(page: Page, blockId: string, text: string, shown: string) {
    await expect.poll(() => textOf(page, blockId)).toBe(text)
    await openPageByTitle(page, 'Quick Notes')
    await openPageByTitle(page, TITLE)
    await expect(shownRow(page, blockId).getByTestId('block-static')).toHaveText(shown)
    expect(await textOf(page, blockId)).toBe(text)
  }

  test('Link it on a mention', async ({ page }) => {
    const { ids } = await seedPage(page, TITLE, [[0, 'Ask Mill Lane for flour']])
    const block = ids[0] as string
    const { pageId } = await seedPage(page, 'Mill Lane', [[0, 'open on Monday']])
    await settleBackend(page)
    await openPageByTitle(page, 'Mill Lane')
    const mentions = page.getByTestId('unlinked-references')
    await mentions.locator('.unlinked-references-header').click()
    const mention = mentions.locator('.unlinked-reference-item').filter({ hasText: 'for flour' })
    await expect(mention).toBeVisible()
    await peerLandsFirst(page, block, 'Ask Mill Lane for flour and oats')
    await mention.locator('.link-it-button').click()

    await expectStored(
      page,
      block,
      `Ask [[${pageId}]] for flour and oats`,
      'Ask Mill Lane for flour and oats',
    )
  })

  test('Undo of a restored version', async ({ page }) => {
    const { ids } = await seedPage(page, TITLE, [[0, 'Buy milk']])
    const block = ids[0] as string
    await ipc(page, 'edit_block', { blockId: block, toText: 'Buy bread', baseText: null })
    await ipc(page, 'edit_block', { blockId: block, toText: 'Buy eggs', baseText: null })
    await openPageByTitle(page, TITLE)
    await focusBlockById(page, block)
    await page.keyboard.press('Control+Shift+Y')
    const sheet = page.getByRole('dialog', { name: 'Block history' })
    await sheet.getByTestId('block-history-row-1').click()
    await sheet.getByTestId('block-history-restore-1').click()
    await expect.poll(() => textOf(page, block)).toBe('Buy bread')
    // The open sheet takes the clicks meant for the toast.
    await page.keyboard.press('Escape')
    await expect(sheet).toBeHidden()
    await peerLandsFirst(page, block, 'Buy bread at the mill')
    // The toast's, as the block is open again with its toolbar.
    await page.locator('[data-sonner-toast]').getByRole('button', { name: 'Undo' }).click()

    await expect.poll(() => textOf(page, block)).toBe('Buy eggs at the mill')
    await page.keyboard.press('Escape')
    await expect(sheet).toHaveCount(0)
    await expectStored(page, block, 'Buy eggs at the mill', 'Buy eggs at the mill')
  })

  test('Replace all', async ({ page }) => {
    const { ids } = await seedPage(page, TITLE, [
      [0, 'milk'],
      [0, 'more milk'],
    ])
    const [first, second] = ids as [string, string]
    await openPageByTitle(page, TITLE)
    await page.keyboard.press('Control+h')
    await page.getByTestId('in-page-find-input').fill('milk')
    await expect(page.getByTestId('in-page-find-counter')).toHaveText('1 of 2')
    await page.getByRole('textbox', { name: 'Replace with' }).fill('oats')
    await peerLandsFirst(page, second, 'much more milk')
    await page.getByRole('button', { name: 'Replace all' }).click()

    await expectStored(page, second, 'much more oats', 'much more oats')
    expect(await textOf(page, first)).toBe('oats')
  })
})
