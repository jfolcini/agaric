import type { Locator } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  expect,
  keepSyncChannels,
  navigateToView,
  openPage,
  openSettingsTab,
  pairOnePeer,
  streamSyncProgress,
  syncChannelCount,
  test,
  waitForBoot,
} from './helpers'

/**
 * E2E — a device row shows its running session's progress.
 *
 * The backend streams progress over the channel `start_sync` registers, after
 * the command itself has returned. The mock answers `start_sync` and streams
 * nothing, so the spec keeps the channel the app passed and plays the
 * backend's side: op progress, the attachment exchange, its `complete` tick.
 */

test('a device row shows ops, then attachment bytes, while it syncs, and clears after @sync', async ({
  page,
}) => {
  await waitForBoot(page)
  await pairOnePeer(page)
  await navigateToView(page, 'Settings')
  await openSettingsTab(page, 'Sync & devices')
  const row = page.locator('.device-peer-item')
  await expect(row.locator('.device-peer-name')).toHaveText('Paired Device')

  await keepSyncChannels(page)
  await row.getByRole('button', { name: 'Sync now with device Paired Device' }).click()
  await expect.poll(() => syncChannelCount(page)).toBeGreaterThan(0)

  const files = (phase: string, filesDone: number, bytesDone: number) => ({
    kind: 'files',
    phase,
    remote_device_id: 'device-b',
    files_done: filesDone,
    files_total: 2,
    bytes_done: bytesDone,
    bytes_total: 2_097_152,
  })

  await streamSyncProgress(page, {
    kind: 'sync',
    state: 'streaming',
    remote_device_id: 'device-b',
    ops_sent: 2,
    ops_received: 1,
  })
  await expect(row.getByText('Syncing: 2 messages sent, 1 received')).toBeVisible()

  await streamSyncProgress(page, files('receiving', 1, 1_048_576))
  await expect(row.getByText('Receiving attachments: 1 of 2 files, 1.0 MB of 2.0 MB')).toBeVisible()
  const bar = row.getByRole('progressbar', { name: 'Attachment transfer with Paired Device' })
  await expect(bar).toHaveJSProperty('value', 1_048_576)
  await expect(bar).toHaveJSProperty('max', 2_097_152)

  await streamSyncProgress(page, files('complete', 2, 2_097_152))
  await expect(row.locator('.device-peer-progress')).toHaveCount(0)
})

/**
 * The row lays out by its own width, not the window's: the side pane narrows
 * Settings on a wide window as a phone does.
 */
test.describe('a syncing device row at 1440 px @sync @sidepane @settings', () => {
  test.use({ viewport: { width: 1440, height: 900 } })

  for (const pane of ['open', 'closed'] as const) {
    test(`its buttons sit ${pane === 'open' ? 'under' : 'beside'} its text with the side pane ${pane}`, async ({
      page,
    }) => {
      await waitForBoot(page)
      await pairOnePeer(page)
      if (pane === 'open') {
        await openPage(page, 'Getting Started')
        await page
          .locator(`li[data-block-id="${SEED_IDS.BLOCK_GS_2}"] [data-type="block-link"]`)
          .click({ modifiers: ['Shift'] })
        await expect(page.getByRole('complementary', { name: /^Side pane: / })).toBeVisible()
      }
      await navigateToView(page, 'Settings')
      await openSettingsTab(page, 'Sync & devices')
      const row = page.locator('.device-peer-item')

      await keepSyncChannels(page)
      await row.getByRole('button', { name: 'Sync now with device Paired Device' }).click()
      await expect.poll(() => syncChannelCount(page)).toBeGreaterThan(0)
      await streamSyncProgress(page, {
        kind: 'files',
        phase: 'receiving',
        remote_device_id: 'device-b',
        files_done: 1,
        files_total: 2,
        bytes_done: 1_048_576,
        bytes_total: 2_097_152,
      })
      const progress = row.locator('.device-peer-progress p')
      await expect(progress).toHaveText('Receiving attachments: 1 of 2 files, 1.0 MB of 2.0 MB')
      await expect(row.getByRole('button', { name: /^Cancel sync/ })).toBeVisible()

      const box = async (locator: Locator) => {
        const rect = await locator.boundingBox()
        if (rect == null) throw new Error('not laid out')
        return rect
      }
      const name = await box(row.locator('.device-peer-name'))
      const text = await box(progress)
      const actions = await box(row.locator('.device-peer-actions'))
      // The whole name shows: `truncate` clips what the row leaves no room for.
      expect(
        await row.locator('.device-peer-name').evaluate((el) => el.scrollWidth <= el.clientWidth),
      ).toBe(true)
      expect(name.width).toBeGreaterThan(0)
      if (pane === 'open') {
        // One line of text, and the buttons below it.
        expect(text.height).toBeLessThan(24)
        expect(actions.y).toBeGreaterThanOrEqual(text.y + text.height)
      } else {
        expect(actions.x).toBeGreaterThanOrEqual(text.x + text.width)
        expect(actions.y).toBeLessThan(text.y + text.height)
      }
    })
  }
})
