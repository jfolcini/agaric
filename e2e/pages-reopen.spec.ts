import type { Locator, Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  clearInvokeCalls,
  expect,
  focusBlock,
  getInvokeCalls,
  installIpcRecorder,
  navigateToView,
  seedBulkPages,
  test,
  waitForBoot,
} from './helpers'

/**
 * #5446 — returning to the Pages view refetches the pages it had loaded only
 * when something was written since: a local write through the app's commands,
 * or an out-of-band one announced by `sync:complete`.
 */

const QUICK_NOTES = SEED_IDS.PAGE_QUICK_NOTES
const BLOCK_QN_1 = SEED_IDS.BLOCK_QN_1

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

/** Open `title` from the Pages list and wait for its blocks. */
async function openFromPages(page: Page, title: string): Promise<void> {
  await grid(page).getByText(title, { exact: true }).click()
  await expect(page.locator('[aria-label="Page title"]')).toHaveText(title)
  await expect(page.locator('[data-testid="block-static"]').first()).toBeVisible()
}

/** Go back to Pages, once the view change has dispatched its IPC (the window title). */
async function returnToPages(page: Page): Promise<void> {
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
  // Switching away from the app flushes drafts, which writes nothing here.
  for (const state of ['hidden', 'visible']) {
    await page.evaluate((s) => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => s })
      document.dispatchEvent(new Event('visibilitychange'))
    }, state)
  }
  await expect
    .poll(async () => (await getInvokeCalls(page, 'flush_all_drafts')).length)
    .toBeGreaterThan(0)

  await returnToPages(page)

  await expect(grid(page).locator('[data-page-item]').first()).toBeVisible()
  expect(await listCalls(page)).toBe(0)
})

test('returning to Pages after setting a TODO shows the new badge @pages @editor', async ({
  page,
}) => {
  await waitForBoot(page)
  await installIpcRecorder(page)
  await navigateToView(page, 'Pages')
  const row = page.locator(`#page-row-${QUICK_NOTES}`)
  await expect(row.locator('[data-metadata-children]')).toBeVisible()
  await expect(row.locator('[data-page-flag]')).toHaveCount(0)
  await openFromPages(page, 'Quick Notes')

  await focusBlock(page, 0)
  await page.keyboard.press('Control+Enter')
  const firstBlock = page.locator('[data-testid="sortable-block"]').first()
  await expect(firstBlock.locator('[data-testid="task-checkbox-todo"]')).toBeVisible()
  await page.keyboard.press('Escape')
  await returnToPages(page)

  await expect(row.locator('[data-page-flag="todos"]')).toBeVisible()
  expect(await listCalls(page)).toBe(1)
})

test('returning to Pages after a synced edit shows it @pages', async ({ page }) => {
  await waitForBoot(page)
  await installIpcRecorder(page)
  await navigateToView(page, 'Pages')
  const row = page.locator(`#page-row-${QUICK_NOTES}`)
  await expect(row.locator('[data-metadata-children]')).toBeVisible()
  await expect(row.locator('[data-page-flag]')).toHaveCount(0)
  await openFromPages(page, 'Quick Notes')

  // A peer's write, straight to the backend. The mock answers it with the change
  // feed's event too (#6545); `useSyncEvents.test.ts` pins the `sync:complete` path.
  await page.evaluate(
    async ({ blockId, pageId }) => {
      const w = window as unknown as MockWindow
      await w.__TAURI_INTERNALS__.invoke('set_todo_state', { blockId, state: 'TODO' })
      await w.__emitMockEvent?.('sync:complete', {
        type: 'complete',
        remote_device_id: 'device-b',
        ops_received: 1,
        ops_sent: 0,
        changed_blocks: 1,
        changed_page_ids: [pageId],
      })
    },
    { blockId: BLOCK_QN_1, pageId: QUICK_NOTES },
  )
  await returnToPages(page)

  await expect(row.locator('[data-page-flag="todos"]')).toBeVisible()
  expect(await listCalls(page)).toBe(1)
})
