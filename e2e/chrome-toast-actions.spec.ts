import type { Page } from '@playwright/test'

import { finishSyncSession } from './domain'
import {
  clearConsoleErrors,
  emitMockEvent,
  expect,
  expectViewLoaded,
  keepSyncChannels,
  navigateToView,
  openPage,
  pairOnePeer,
  syncButton,
  syncChannelCount,
  syncTooltipLines,
  test,
  waitForBoot,
} from './helpers'

/**
 * #7343 — the buttons on toasts that report what happened out of sight: a sync
 * that failed, sync changes the boot set aside, text a sync kept in the Trash, pages a
 * sync renamed, and a page that failed to load. Each is clicked by its name, and what
 * it does is read back from the app.
 */

interface InvokeWindow {
  __TAURI_INTERNALS__: { invoke: (c: string, a?: unknown, o?: unknown) => Promise<unknown> }
}

/** Make the next call to `cmd` fail, as a backend error would; later calls go through. */
function failNext(page: Page, cmd: string, message: string): Promise<void> {
  return page.evaluate(
    ({ c, m }) => {
      const internals = (window as unknown as InvokeWindow).__TAURI_INTERNALS__
      const invoke = internals.invoke
      let failed = false
      internals.invoke = (called, args, opts) => {
        if (called !== c || failed) return invoke(called, args, opts)
        failed = true
        return Promise.reject({ kind: 'database', message: m })
      }
    },
    { c: cmd, m: message },
  )
}

function toast(page: Page, text: string) {
  return page.locator('[data-sonner-toast]').filter({ hasText: text })
}

test('Retry sync on a failed sync starts a session again, which ends synced @sync', async ({
  page,
}) => {
  // Paused, so no scheduled sync starts a session the Retry did not; sonner renders
  // on a timer of its own, so the clock is run after each step that raises a toast.
  await page.clock.install()
  await waitForBoot(page)
  await pairOnePeer(page)
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1000)
  await keepSyncChannels(page)
  await failNext(page, 'start_sync', 'Connection refused')
  const button = syncButton(page)

  await button.click()
  await page.clock.runFor(100)
  const failed = toast(page, 'Sync with Paired Device failed')
  await expect(failed).toBeVisible()
  await expect(button).toHaveAttribute('aria-disabled', 'false')
  const channels = await syncChannelCount(page)

  await failed.getByRole('button', { name: 'Retry sync', exact: true }).click()
  await expect.poll(() => syncChannelCount(page)).toBe(channels + 1)
  await finishSyncSession(page)
  await page.clock.runFor(100)
  await expect(await syncTooltipLines(page)).toHaveText([
    'Sync all devices',
    'Last synced just now',
  ])
})

test('Review on the boot’s set-aside sync changes opens Settings › Sync & devices @sync @settings @boot', async ({
  page,
}) => {
  // The boot reports what it set aside before any listener exists, so the answer is
  // wrapped before the mock installs `invoke`.
  await page.addInitScript(() => {
    type Invoke = (cmd: string, args?: unknown, opts?: unknown) => Promise<unknown>
    let internals: Record<string, unknown> | undefined
    Object.defineProperty(window, '__TAURI_INTERNALS__', {
      configurable: true,
      get: () => internals,
      set(value: Record<string, unknown>) {
        internals = value
        let wrapped: Invoke | undefined
        Object.defineProperty(value, 'invoke', {
          configurable: true,
          get: () => wrapped,
          set: (fn: Invoke) => {
            wrapped = async (cmd, args, opts) => {
              const answer = await fn(cmd, args, opts)
              return cmd === 'get_recovery_status'
                ? { ...(answer as object), sync_quarantined_this_boot: 2 }
                : answer
            }
          },
        })
      },
    })
  })
  await waitForBoot(page)

  const notice = toast(page, '2 changes from another device could not be applied')
  await notice.getByRole('button', { name: 'Review', exact: true }).click()
  await expectViewLoaded(page, 'Settings')
  await expect(page.getByRole('tab', { name: 'Sync & devices' })).toHaveAttribute(
    'aria-selected',
    'true',
  )
  await expect(page.getByTestId('settings-panel-sync')).toBeVisible()
  await expect(notice).toHaveCount(0)
})

test('Open Trash on text a sync kept opens the Trash, and the next report starts afresh @sync @pages', async ({
  page,
}) => {
  await waitForBoot(page)
  const report = (titles: string[]) =>
    emitMockEvent(page, 'sync:local_text_kept', { type: 'local_text_kept', page_titles: titles })

  await report(['Projects'])
  await report(['Meetings'])
  const kept = toast(page, 'Another device deleted or moved')
  await expect(kept).toHaveText(/Another device deleted or moved 2 pages\./)

  await kept.getByRole('button', { name: 'Open Trash', exact: true }).click()
  await expectViewLoaded(page, 'Trash')
  await expect(kept).toHaveCount(0)

  // The pages the closed toast counted are not counted again.
  await report(['Quick Notes'])
  await expect(kept).toHaveText(/Another device deleted or moved “Quick Notes”\./)
})

test('Open History on pages a sync renamed opens History @sync @pages', async ({ page }) => {
  await waitForBoot(page)
  await emitMockEvent(page, 'pages:renamed', [
    { page_id: '00000000000000000000PAGE04', from: 'Projects', to: 'Projects (2)' },
  ])
  const notice = toast(page, 'Renamed “Projects” to “Projects (2)”')

  await notice.getByRole('button', { name: 'Open History', exact: true }).click()
  await expectViewLoaded(page, 'History')
  await expect(notice).toHaveCount(0)
})

test('Retry on a page that failed to load loads its blocks @pages', async ({ page }) => {
  await waitForBoot(page)
  await failNext(page, 'load_page_subtree', 'database is locked')
  const block = page.locator(
    '[data-block-id="0000000000000000000B10CK08"] [data-testid="block-static"]',
  )

  await openPage(page, 'Quick Notes')
  const failed = toast(page, 'Failed to load blocks')
  await expect(failed).toBeVisible()
  await expect(block).toHaveCount(0)
  clearConsoleErrors(page)

  await failed.getByRole('button', { name: 'Retry', exact: true }).click()
  await expect(block).toHaveText('These notes complement the Getting Started guide.')

  await navigateToView(page, 'Journal')
  await openPage(page, 'Quick Notes')
  await expect(block).toHaveText('These notes complement the Getting Started guide.')
})
