import type { Page } from '@playwright/test'

import {
  emitMockEvent,
  expect,
  navigateToView,
  openSettingsTab,
  pauseClock,
  syncButton,
  test,
  waitForBoot,
} from './helpers'

/**
 * E2E — what the user is told about each paired device: when this device last
 * received from it and last sent to it, and a failed sync that stays with the
 * device it failed with.
 *
 * The mock has no sync sessions, so `list_peer_refs` answers two paired devices
 * here and the spec plays the backend's `sync:*` events. What a session records
 * and reports is pinned in `agaric-sync`'s `sync_daemon/tests.rs`.
 */

const HOUR = 60 * 60_000
// Half an hour past the hour, so a jump of the clock does not turn it.
const TWO_HOURS = 2.5 * HOUR

/** Settings › Sync & devices with a phone that only pulls from this device, and a laptop in good order. */
async function openDevices(page: Page): Promise<void> {
  await page.clock.install()
  await waitForBoot(page)
  await page.evaluate(
    ({ phone, laptop }) => {
      const tauri = (
        window as unknown as {
          __TAURI_INTERNALS__: { invoke: (cmd: string, ...rest: unknown[]) => Promise<unknown> }
        }
      ).__TAURI_INTERNALS__
      const invoke = tauri.invoke
      const openedAt = Date.now()
      const row = (peer_id: string, name: string, received: number, sent: number) => ({
        peer_id,
        last_hash: null,
        last_sent_hash: null,
        synced_at: openedAt - received,
        streamed_at: openedAt - sent,
        reset_count: 0,
        last_reset_at: null,
        cert_hash: null,
        device_name: null,
        remote_device_name: name,
        last_address: null,
        endpoint_id: null,
        unpaired_by_peer_at_ms: null,
      })
      const peers = [
        row('PHONE', 'Phone', phone.received, phone.sent),
        row('LAPTOP', 'Laptop', laptop.received, laptop.sent),
      ]
      tauri.invoke = (cmd, ...rest) =>
        cmd === 'list_peer_refs' ? Promise.resolve(peers) : invoke(cmd, ...rest)
    },
    {
      phone: { received: 21 * 24 * HOUR + TWO_HOURS, sent: TWO_HOURS },
      laptop: { received: TWO_HOURS, sent: TWO_HOURS },
    },
  )
  await navigateToView(page, 'Settings')
  await openSettingsTab(page, 'Sync & devices')
  await expect(page.locator('.device-peer-item')).toHaveCount(2)
  await pauseClock(page)
}

const device = (page: Page, name: string) =>
  page
    .locator('.device-peer-item')
    .filter({ has: page.locator('.device-peer-name').getByText(name, { exact: true }) })

const complete = (page: Page, peerId: string, pulled: boolean) =>
  emitMockEvent(page, 'sync:complete', {
    type: 'complete',
    remote_device_id: peerId,
    ops_received: 0,
    ops_sent: 0,
    changed_blocks: 0,
    changed_page_ids: [],
    pulled,
  })

test('each device says when it last received and sent @sync @settings', async ({ page }) => {
  await openDevices(page)

  await expect(device(page, 'Phone').locator('.peer-sync-times')).toHaveText(
    'Received 21d ago · Sent 2h ago',
  )
  await expect(device(page, 'Laptop').locator('.peer-sync-times')).toHaveText(
    'Received and sent 2h ago',
  )
})

test('a failed sync stays with its device until that one is received from @sync @settings', async ({
  page,
}) => {
  await openDevices(page)
  const phoneFailed = device(page, 'Phone').getByText('Last sync failed')
  const overall = syncButton(page).getByTestId('sync-state')

  await emitMockEvent(page, 'sync:error', {
    type: 'error',
    remote_device_id: 'PHONE',
    message: 'peer did not answer within 10s',
    code: null,
  })
  await expect(phoneFailed).toBeVisible()
  await page.screenshot({ path: test.info().outputPath('one-device-failed.png') })

  // The laptop syncs, then the phone pulls from this device: neither received from the phone.
  await complete(page, 'LAPTOP', true)
  await complete(page, 'PHONE', false)
  await expect(page.getByTestId('last-synced')).toHaveText('Last synced just now')
  await navigateToView(page, 'Pages')
  await navigateToView(page, 'Settings')
  await openSettingsTab(page, 'Sync & devices')
  await expect(phoneFailed).toBeVisible()
  await expect(page.getByText('Last sync failed')).toHaveCount(1)
  await expect(overall).toHaveAttribute('data-sync-state', 'error')

  await complete(page, 'PHONE', true)
  await expect(page.getByText('Last sync failed')).toHaveCount(0)
  await expect(overall).toHaveAttribute('data-sync-state', 'idle')
})

test.describe('at phone width @sync @settings', () => {
  test.use({ viewport: { width: 360, height: 780 } })

  test('a device in good order takes one line', async ({ page }) => {
    await openDevices(page)

    const times = device(page, 'Laptop').locator('.peer-sync-times')
    await expect(times).toHaveText('Received and sent 2h ago')
    const box = await times.boundingBox()
    expect(box?.height).toBeLessThan(24)
  })
})
