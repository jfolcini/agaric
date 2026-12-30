// @real-backend
import type { Locator, Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  axeViolations,
  blurEditors,
  emitMockEvent,
  expect,
  focusBlockById,
  ipc,
  openPage,
  outlastUndoGroup,
  settleBackend,
  test,
  waitForBoot,
} from './helpers'

/**
 * E2E — the side pane: a second page, read-only, beside the view.
 *
 * Shift+click on a page link, or the block menu’s entry on one, opens its page
 * there; Escape inside it or its close button closes it. The pane draws the
 * page from a page store of its own, so these specs check what a second store
 * can get wrong: one block mounted as an editor twice, a write that reaches one
 * pane and not the other, and a reload (an MCP write, a sync, an undo) that
 * leaves a pane stale or takes its page away.
 *
 * On the bridge: the reloads read the backend's own rows, and the undo is its
 * own. No MCP server or peer runs there, so a write through the app's commands
 * followed by the event such a write emits stands in for one.
 *
 * Seed ids: src/lib/tauri-mock/seed.ts `SEED_IDS`.
 */

const PAGE_QN = SEED_IDS.PAGE_QUICK_NOTES
const GS_1 = SEED_IDS.BLOCK_GS_1
const GS_LINK_BLOCK = SEED_IDS.BLOCK_GS_2
const QN_1 = SEED_IDS.BLOCK_QN_1
const QN_2 = SEED_IDS.BLOCK_QN_2
const QN_2_TEXT = 'Jot down quick thoughts and ideas here.'

function syncComplete(changedPageIds: string[]) {
  return {
    type: 'complete',
    remote_device_id: 'device-b',
    ops_received: 1,
    ops_sent: 0,
    changed_blocks: 1,
    changed_page_ids: changedPageIds,
  }
}

const RELOADS = [
  {
    name: 'an MCP write',
    event: 'blocks:changed',
    payload: (pageId: string) => ({ changed_page_ids: [pageId] }),
  },
  {
    name: 'a sync naming the page',
    event: 'sync:complete',
    payload: (pageId: string) => syncComplete([pageId]),
  },
  { name: 'a sync naming no page', event: 'sync:complete', payload: () => syncComplete([]) },
]

function sidePane(page: Page): Locator {
  return page.getByRole('complementary', { name: /^Side pane: / })
}

function mainTitle(page: Page): Locator {
  return page.locator('[aria-label="Page title"]')
}

function mainRow(page: Page, blockId: string): Locator {
  return page.locator(`#main-content li[data-block-id="${blockId}"]`)
}

function paneRow(page: Page, blockId: string): Locator {
  return sidePane(page).locator(`[data-embed-block-id="${blockId}"]`)
}

function mainLink(page: Page, blockId: string): Locator {
  return mainRow(page, blockId).locator('[data-type="block-link"]')
}

/** Getting Started in the view and Quick Notes in the pane. */
async function openQuickNotesInPane(page: Page): Promise<void> {
  await openPage(page, 'Getting Started')
  await mainLink(page, GS_LINK_BLOCK).click({ modifiers: ['Shift'] })
  await expect(sidePane(page)).toHaveAccessibleName('Side pane: Quick Notes')
  await expect(paneRow(page, QN_2)).toHaveText(QN_2_TEXT)
}

/** Quick Notes in the view and in the pane. */
async function openQuickNotesInBoth(page: Page): Promise<void> {
  await openQuickNotesInPane(page)
  await mainLink(page, GS_LINK_BLOCK).click()
  await expect(mainTitle(page)).toHaveText('Quick Notes')
  await expect(mainRow(page, QN_2)).toHaveText(QN_2_TEXT)
}

/**
 * Quick Notes in the view, then in the pane, by a link the page holds to itself. The
 * registry hands out a page's newest store, and here that is the pane's.
 */
async function openQuickNotesInThePaneSecond(page: Page): Promise<void> {
  await ipc(page, 'edit_block', { blockId: QN_1, toText: `Back to [[${PAGE_QN}]]` })
  await settleBackend(page)
  await outlastUndoGroup()
  await openPage(page, 'Quick Notes')
  await mainLink(page, QN_1).click({ modifiers: ['Shift'] })
  await expect(sidePane(page)).toHaveAccessibleName('Side pane: Quick Notes')
  await expect(paneRow(page, QN_2)).toHaveText(QN_2_TEXT)
}

test.describe('Side pane @sidepane @pages @editor @sync @mcp', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('Shift+click on a page link opens it in the pane; the close button and Escape close it', async ({
    page,
  }) => {
    await openPage(page, 'Getting Started')
    await expect(sidePane(page)).toHaveCount(0)

    await openQuickNotesInPane(page)
    await expect(page.locator('#sr-announcer')).toHaveText('Opened Quick Notes in the side pane')
    // The view stays on the page the link is on, and the Shift+press selected no text.
    await expect(mainTitle(page)).toHaveText('Getting Started')
    expect(await page.evaluate(() => window.getSelection()?.toString())).toBe('')

    await sidePane(page).getByRole('button', { name: 'Close side pane' }).click()
    await expect(sidePane(page)).toHaveCount(0)
    await expect(page.locator('#main-content')).toBeFocused()

    await mainLink(page, GS_LINK_BLOCK).click({ modifiers: ['Shift'] })
    await sidePane(page).getByRole('separator', { name: 'Resize side pane' }).focus()
    await page.keyboard.press('Escape')
    await expect(sidePane(page)).toHaveCount(0)
    await expect(page.locator('#main-content')).toBeFocused()
  })

  test('the block menu’s "Open in side pane" opens the pane, by keyboard alone', async ({
    page,
  }) => {
    await openPage(page, 'Getting Started')
    const link = mainLink(page, GS_LINK_BLOCK)
    // The next key at once: its look for the focus is the wait.
    const step = { intervals: [0] }
    await expect(async () => {
      await page.keyboard.press('Tab')
      await expect(link).toBeFocused({ timeout: 100 })
    }).toPass(step)

    await page.keyboard.press('Shift+F10')
    const menu = page.getByRole('menu', { name: 'Block actions' })
    await expect(menu.getByRole('menuitem').first()).toBeFocused()
    await expect(async () => {
      await page.keyboard.press('ArrowDown')
      await expect(menu.getByRole('menuitem', { name: 'Open in side pane' })).toBeFocused({
        timeout: 100,
      })
    }).toPass(step)
    await page.keyboard.press('Enter')

    await expect(sidePane(page)).toHaveAccessibleName('Side pane: Quick Notes')
    await expect(paneRow(page, QN_2)).toHaveText(QN_2_TEXT)
    await expect(page.locator('#sr-announcer')).toHaveText('Opened Quick Notes in the side pane')
    await expect(mainTitle(page)).toHaveText('Getting Started')
    await expect(menu).toHaveCount(0)
    // The menu is gone, and with it what had the focus: the arrows scroll the pane.
    await expect(sidePane(page).locator('[data-slot="scroll-area-viewport"]')).toBeFocused()
  })

  test('a click on its title opens the page in the view, with Ctrl in a tab behind', async ({
    page,
  }) => {
    await openQuickNotesInPane(page)
    const title = sidePane(page).getByRole('button', { name: 'Quick Notes' })
    await title.click({ modifiers: ['ControlOrMeta'] })
    await expect(page.getByRole('tablist', { name: 'Editor tabs' }).getByRole('tab')).toHaveText([
      'Getting Started',
      'Quick Notes',
    ])
    await expect(mainTitle(page)).toHaveText('Getting Started')

    await title.click()
    await expect(mainTitle(page)).toHaveText('Quick Notes')
    await expect(sidePane(page)).toHaveCount(0)
  })

  test('a heading and a quote carry no dot there, as on the page', async ({ page }) => {
    await ipc(page, 'edit_block', { blockId: QN_1, toText: '## A heading' })
    const quote = await ipc<{ id: string }>(page, 'create_block', {
      blockType: 'content',
      content: '> A quote',
      parentId: PAGE_QN,
      position: null,
    })
    await openQuickNotesInPane(page)
    const dot = (blockId: string) => paneRow(page, blockId).locator('.embed-row-marker')
    await expect(paneRow(page, QN_1).getByRole('heading', { name: 'A heading' })).toBeVisible()
    await expect(paneRow(page, quote.id).locator('blockquote')).toBeVisible()
    await expect(dot(QN_2)).toBeVisible()
    await expect(dot(QN_1)).toBeHidden()
    await expect(dot(quote.id)).toBeHidden()
    await page.screenshot({ path: '/tmp/claude-0/s/445590441653/scratchpad/pane.png' })
  })

  test('the divider resizes the pane, by drag and by arrow key', async ({ page }) => {
    await openQuickNotesInPane(page)
    const pane = sidePane(page)
    const divider = pane.getByRole('separator', { name: 'Resize side pane' })
    const width = async () => (await pane.boundingBox())?.width ?? 0
    const initial = await width()

    const box = await divider.boundingBox()
    if (box === null) throw new Error('the divider has no box')
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(box.x - 100, box.y + box.height / 2, { steps: 4 })
    await page.mouse.up()
    await expect.poll(width).toBeGreaterThan(initial + 90)
    const dragged = await width()

    await divider.focus()
    await page.keyboard.press('ArrowRight')
    await expect.poll(width).toBeLessThan(dragged)
  })

  test('a page open in both panes has one editor, and an edit in the view shows in the pane', async ({
    page,
  }) => {
    await openQuickNotesInBoth(page)

    const blockEditors = page.locator('[data-testid="block-editor"]')
    // A click in the pane edits nothing.
    await paneRow(page, QN_2).click()
    await expect(blockEditors).toHaveCount(0)

    const editor = await focusBlockById(page, QN_2)
    await expect(blockEditors).toHaveCount(1)
    await expect(sidePane(page).locator('[contenteditable="true"]')).toHaveCount(0)
    await editor.press('End')
    await page.keyboard.type(' typed')
    await blurEditors(page)

    await expect(mainRow(page, QN_2)).toHaveText(`${QN_2_TEXT} typed`)
    await expect(paneRow(page, QN_2)).toHaveText(`${QN_2_TEXT} typed`)
  })

  test('a page open in both panes repeats no element id, and the pane passes axe', async ({
    page,
  }) => {
    await openQuickNotesInBoth(page)

    const repeatedIds = await page.evaluate(() => {
      const ids = [...document.querySelectorAll('[id]')].map((el) => el.id)
      return ids.filter((id, i) => ids.indexOf(id) !== i)
    })
    expect(repeatedIds).toEqual([])
    expect(await axeViolations(page, 'aside')).toEqual([])
  })

  test('a task ticked in the pane is ticked in the view', async ({ page }) => {
    await ipc(page, 'set_todo_state', { blockId: QN_2, state: 'DOING' })
    await openQuickNotesInBoth(page)
    await expect(paneRow(page, QN_2).getByTestId('task-checkbox-doing')).toBeVisible()

    await paneRow(page, QN_2).getByTestId('task-marker').click()

    await expect(paneRow(page, QN_2).getByTestId('task-checkbox-done')).toBeVisible()
    await expect(mainRow(page, QN_2).getByTestId('task-checkbox-done')).toBeVisible()
  })

  for (const reload of RELOADS) {
    test(`${reload.name} updates both panes of one page, and the view keeps its editor`, async ({
      page,
    }) => {
      await openQuickNotesInBoth(page)
      const editor = await focusBlockById(page, QN_2)
      await editor.press('End')
      await page.keyboard.type(' draft')

      await ipc(page, 'edit_block', { blockId: QN_1, toText: 'Rewritten elsewhere.' })
      await emitMockEvent(page, reload.event, reload.payload(PAGE_QN))

      await expect(mainRow(page, QN_1)).toHaveText('Rewritten elsewhere.')
      await expect(paneRow(page, QN_1)).toHaveText('Rewritten elsewhere.')
      // Neither pane lost its page, and the reload took nothing from the editor.
      await expect(mainTitle(page)).toHaveText('Quick Notes')
      await expect(sidePane(page)).toHaveAccessibleName('Side pane: Quick Notes')
      await expect(editor).toBeFocused()
      await expect(editor).toHaveText(`${QN_2_TEXT} draft`)
    })
  }

  test('an MCP write to the pane’s page updates the pane while the view shows another page', async ({
    page,
  }) => {
    await openQuickNotesInPane(page)
    const viewText = (await mainRow(page, GS_1).textContent()) ?? ''

    await ipc(page, 'edit_block', { blockId: QN_1, toText: 'Rewritten elsewhere.' })
    await emitMockEvent(page, 'blocks:changed', { changed_page_ids: [PAGE_QN] })

    await expect(paneRow(page, QN_1)).toHaveText('Rewritten elsewhere.')
    await expect(mainTitle(page)).toHaveText('Getting Started')
    await expect(mainRow(page, GS_1)).toHaveText(viewText)
  })

  test('the pane closes when its page is trashed out of band', async ({ page }) => {
    await openQuickNotesInPane(page)

    await ipc(page, 'delete_block', { blockId: PAGE_QN })
    await emitMockEvent(page, 'blocks:changed', { changed_page_ids: [PAGE_QN] })

    await expect(sidePane(page)).toHaveCount(0)
    await expect(mainTitle(page)).toHaveText('Getting Started')
  })

  test('with the pane opened second, an edit, its undo and an MCP write reach both panes', async ({
    page,
  }) => {
    await openQuickNotesInThePaneSecond(page)
    const editor = await focusBlockById(page, QN_2)
    await editor.press('End')
    await page.keyboard.type(' typed')
    await blurEditors(page)
    await expect(mainRow(page, QN_2)).toHaveText(`${QN_2_TEXT} typed`)
    await expect(paneRow(page, QN_2)).toHaveText(`${QN_2_TEXT} typed`)
    await outlastUndoGroup()

    await page.keyboard.press('Control+z')
    await expect(mainRow(page, QN_2)).toHaveText(QN_2_TEXT)
    await expect(paneRow(page, QN_2)).toHaveText(QN_2_TEXT)

    await ipc(page, 'edit_block', { blockId: QN_2, toText: 'Rewritten elsewhere.' })
    await emitMockEvent(page, 'blocks:changed', { changed_page_ids: [PAGE_QN] })
    await expect(mainRow(page, QN_2)).toHaveText('Rewritten elsewhere.')
    await expect(paneRow(page, QN_2)).toHaveText('Rewritten elsewhere.')
    await expect(mainTitle(page)).toHaveText('Quick Notes')
    await expect(sidePane(page)).toHaveAccessibleName('Side pane: Quick Notes')
  })

  test('a page undo takes an edit back in both panes', async ({ page }) => {
    await openQuickNotesInBoth(page)
    const editor = await focusBlockById(page, QN_2)
    await editor.press('End')
    await page.keyboard.type(' typed')
    await blurEditors(page)
    await expect(paneRow(page, QN_2)).toHaveText(`${QN_2_TEXT} typed`)
    await outlastUndoGroup()

    await page.keyboard.press('Control+z')

    await expect(mainRow(page, QN_2)).toHaveText(QN_2_TEXT)
    await expect(paneRow(page, QN_2)).toHaveText(QN_2_TEXT)
    await expect(sidePane(page)).toHaveAccessibleName('Side pane: Quick Notes')
  })
})
