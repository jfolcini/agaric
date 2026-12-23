import type { Locator, Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  clearInvokeCalls,
  expect,
  focusBlock,
  getInvokeCalls,
  installIpcRecorder,
  ipc,
  navigateToView,
  seedBulkPages,
  settleBackend,
  test,
  waitForBoot,
} from './helpers'

/**
 * Returning to the Pages view refetches the pages it had loaded only
 * when something was written since: a local write through the app's commands,
 * or an out-of-band one announced by `sync:complete`.
 */

const QUICK_NOTES = SEED_IDS.PAGE_QUICK_NOTES

interface MockWindow extends Window {
  __TAURI_INTERNALS__: { invoke: (cmd: string, args?: unknown) => Promise<unknown> }
  __emitMockEvent?: (event: string, payload?: unknown) => Promise<void>
}

const grid = (page: Page): Locator => page.getByRole('grid')

/**
 * The Pages view's own list calls, which carry a sort; an open page's
 * descendant tree sends the same command without one.
 */
const listCalls = async (page: Page): Promise<number> =>
  (await getInvokeCalls(page, 'list_pages_with_metadata')).filter(
    (args) => 'sort' in (args['filter'] as object),
  ).length

/** How many blocks the row says its page has. */
const blockCount = (row: Locator): Locator =>
  row.locator('[data-metadata-children] > [aria-hidden="true"]')

/** Open `title` from the Pages list and wait for its blocks. */
async function openFromPages(page: Page, title: string): Promise<void> {
  await grid(page).getByText(title, { exact: true }).click()
  await expect(page.locator('[aria-label="Page title"]')).toHaveText(title)
  await expect(page.locator('[data-testid="block-static"]').first()).toBeVisible()
}

/**
 * Go back to Pages, once the view change has dispatched its IPC (the window title).
 * The backend settles first: it announces a new block only after its rebuild, and
 * an event that lands on the open list fetches it a second time.
 */
async function returnToPages(page: Page): Promise<void> {
  await settleBackend(page)
  await clearInvokeCalls(page)
  await navigateToView(page, 'Pages')
  await expect(grid(page)).toBeVisible()
  await expect
    .poll(async () => (await getInvokeCalls(page, 'plugin:window|set_title')).length)
    .toBeGreaterThan(0)
}

test('returning to Pages after only reading sends no list call @pages', async ({ page }) => {
  await waitForBoot(page)
  await seedBulkPages(page, 120)
  await installIpcRecorder(page)
  await navigateToView(page, 'Pages')
  // Load every page of the list: 120 bulk pages + the seed is three of 50.
  await expect
    .poll(async () => {
      await grid(page).evaluate((el) => {
        el.scrollTop = el.scrollHeight
      })
      return listCalls(page)
    })
    .toBe(3)
  await grid(page).evaluate((el) => {
    el.scrollTop = 0
  })
  await openFromPages(page, 'Bulk Page 001')

  await returnToPages(page)

  await expect(grid(page).locator('[data-page-item]').first()).toBeVisible()
  expect(await listCalls(page)).toBe(0)
})

test('returning to Pages after adding a block shows its new count @pages @editor', async ({
  page,
}) => {
  await waitForBoot(page)
  await installIpcRecorder(page)
  await navigateToView(page, 'Pages')
  const row = page.locator(`#page-row-${QUICK_NOTES}`)
  await expect(blockCount(row)).toHaveText('2')
  await openFromPages(page, 'Quick Notes')

  await focusBlock(page, 0)
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await page.keyboard.type('One more')
  await page.keyboard.press('Escape')
  const added = page.getByTestId('sortable-block').filter({ hasText: 'One more' })
  await expect(added.getByTestId('block-static')).toBeVisible()
  // The text shows before its write is stored, and the backend settles only what is.
  const blockId = await added.getAttribute('data-block-id')
  await expect
    .poll(async () => (await ipc<{ content: string }>(page, 'get_block', { blockId })).content)
    .toBe('One more')
  await returnToPages(page)

  await expect(blockCount(row)).toHaveText('3')
  expect(await listCalls(page)).toBe(1)
})

test('returning to Pages after a synced edit shows it @pages', async ({ page }) => {
  await waitForBoot(page)
  await installIpcRecorder(page)
  await navigateToView(page, 'Pages')
  const row = page.locator(`#page-row-${QUICK_NOTES}`)
  await expect(blockCount(row)).toHaveText('2')
  await openFromPages(page, 'Quick Notes')

  // A peer's write, straight to the backend. The mock answers it with the change
  // feed's event too; `useSyncEvents.test.ts` pins the `sync:complete` path.
  await page.evaluate(
    async ({ spaceId, pageId }) => {
      const w = window as unknown as MockWindow
      await w.__TAURI_INTERNALS__.invoke('create_block', {
        blockType: 'content',
        content: 'From the other device',
        parentId: pageId,
        index: null,
        scope: { kind: 'active', space_id: spaceId },
        blockId: null,
      })
      await w.__emitMockEvent?.('sync:complete', {
        type: 'complete',
        remote_device_id: 'device-b',
        ops_received: 1,
        ops_sent: 0,
        changed_blocks: 1,
        changed_page_ids: [pageId],
      })
    },
    { spaceId: SEED_IDS.SPACE_PERSONAL, pageId: QUICK_NOTES },
  )
  await returnToPages(page)

  await expect(blockCount(row)).toHaveText('3')
  expect(await listCalls(page)).toBe(1)
})
