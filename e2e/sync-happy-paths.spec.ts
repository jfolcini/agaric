import { devices, type Locator, type Page } from '@playwright/test'

import { finishSyncSession } from './domain'
import {
  emitMockEvent,
  expect,
  ipc,
  keepSyncChannels,
  navigateToView,
  openSettingsTab,
  pairOnePeer,
  pauseClock,
  streamSyncProgress,
  syncButton,
  syncChannelCount,
  syncTooltipLines,
  test,
  waitForBoot,
} from './helpers'

/**
 * E2E — sync happy paths the mock can show failing: the sidebar Sync
 * icon's states (no devices paired, idle, syncing, failed, offline) with its
 * "last synced" tooltip, and the internet fallback switch in Settings › Sync &
 * devices.
 *
 * The icon reads the sync store. A pressed Sync writes syncing (there is no
 * `sync:started` event) and, when it finds no network, offline;
 * `sync:complete` writes idle and the last-synced time; `sync:error` writes
 * failed. The mock answers `start_sync` at once, so the spec holds it open,
 * as a slow peer would, to see the syncing state.
 *
 * `start_sync` only queues a session: a press is answered by the
 * terminal update on the channel it opened, which the mock never sends, so
 * the spec keeps that channel and plays the backend's side.
 */

interface MockWindow {
  __TAURI_INTERNALS__: {
    invoke: (cmd: string, args?: unknown, opts?: unknown) => Promise<unknown>
  }
  __releaseStartSync?: () => void
}

/** Hold the next `start_sync` open until `releaseStartSync`. */
function holdNextStartSync(page: Page): Promise<void> {
  return page.evaluate(() => {
    const w = window as unknown as MockWindow
    const invoke = w.__TAURI_INTERNALS__.invoke
    w.__TAURI_INTERNALS__.invoke = (cmd, args, opts) => {
      if (cmd !== 'start_sync') return invoke(cmd, args, opts)
      w.__TAURI_INTERNALS__.invoke = invoke
      return new Promise((resolve) => {
        w.__releaseStartSync = () => resolve(invoke(cmd, args, opts))
      })
    }
  })
}

/** Let the held `start_sync` go, once the press has got as far as asking for it. */
async function releaseStartSync(page: Page): Promise<void> {
  const release = () =>
    page.evaluate(() => {
      const w = window as unknown as MockWindow
      w.__releaseStartSync?.()
      return w.__releaseStartSync !== undefined
    })
  await expect.poll(release).toBe(true)
}

/** Stop the clock just after a scheduled sync, so that the next is a whole minute away. */
async function pauseBetweenSyncs(page: Page): Promise<void> {
  const ended = () => expect(syncButton(page)).toHaveAttribute('aria-disabled', 'false')
  await pauseClock(page)
  await ended()
  await page.clock.fastForward('01:00')
  await ended()
}

/** Run the stopped clock, which Sonner draws by, until `toast` is up. */
async function expectRaised(page: Page, toast: Locator): Promise<void> {
  const shown = async () => {
    await page.clock.runFor(100)
    return toast.isVisible()
  }
  await expect.poll(shown).toBe(true)
}

/** Answer every `start_sync` as the backend does while it is already syncing with the peer. */
function answerStartSyncInProgress(page: Page): Promise<void> {
  return page.evaluate(() => {
    const w = window as unknown as MockWindow
    const invoke = w.__TAURI_INTERNALS__.invoke
    w.__TAURI_INTERNALS__.invoke = async (cmd, args, opts) => {
      const answer = await invoke(cmd, args, opts)
      return cmd === 'start_sync' ? { ...(answer as object), state: 'in_progress' } : answer
    }
  })
}

test('the sidebar Sync row shows no devices paired, idle, syncing, failed and offline, and when it last synced @sync', async ({
  page,
}) => {
  await page.clock.install()
  await waitForBoot(page)
  const button = syncButton(page)
  const state = page.getByTestId('sync-state')
  // A fresh install has no paired device, which the row says to a screen
  // reader and in its tooltip only.
  await expect(state).toHaveText('')
  await expect(button).toHaveAccessibleDescription('No devices paired Never synced')
  await expect(await syncTooltipLines(page)).toHaveText(['No devices paired', 'Never synced'])
  await button.blur()

  await pairOnePeer(page)
  // The device list loads the peer into the store the row's state reads.
  await navigateToView(page, 'Settings')
  await openSettingsTab(page, 'Sync & devices')
  await expect(page.getByTestId('settings-panel-sync').locator('.device-peer-name')).toHaveText(
    'Paired Device',
  )
  await pauseBetweenSyncs(page)

  await expect(button).toHaveAccessibleName('Sync')
  await expect(state).toHaveAttribute('data-sync-state', 'idle')
  await expect(state).toHaveText('Never')
  await expect(await syncTooltipLines(page)).toHaveText(['Sync all devices', 'Never synced'])

  await keepSyncChannels(page)
  await holdNextStartSync(page)
  await button.click()
  await expect(state).toHaveAttribute('data-sync-state', 'syncing')
  await expect(state).toHaveText('Syncing...')
  await expect(button.locator('svg')).toContainClass('animate-spin')
  await expect(button).toHaveAttribute('aria-disabled', 'true')
  await expect(await syncTooltipLines(page)).toHaveText(['Syncing...', 'Never synced'])

  // The peer answers, and the backend reports the finished session.
  await releaseStartSync(page)
  await expect.poll(() => syncChannelCount(page)).toBeGreaterThan(0)
  await finishSyncSession(page)
  await expect(state).toHaveAttribute('data-sync-state', 'idle')
  await expect(state).toHaveText('just now')
  await expect(button).toHaveAttribute('aria-disabled', 'false')
  await expect(await syncTooltipLines(page)).toHaveText([
    'Sync all devices',
    'Last synced just now',
  ])

  await emitMockEvent(page, 'sync:error', {
    type: 'error',
    remote_device_id: 'device-b',
    message: 'Connection refused',
  })
  await expect(state).toHaveAttribute('data-sync-state', 'error')
  await expect(state).toHaveText('Failed')
  // A background session's failure is on the button in words, and in no
  // toast.
  // Blurred, so the open tooltip does not join the description.
  await button.blur()
  await expect(button).toHaveAccessibleDescription(
    'Sync failed: Connection refused Last synced just now',
  )
  await expect(await syncTooltipLines(page)).toHaveText([
    'Sync failed: Connection refused',
    'Last synced just now',
  ])

  await page.context().setOffline(true)
  await expect(button).toHaveAccessibleName('Sync Offline')
  await expect(await syncTooltipLines(page)).toHaveText(['Offline', 'Last synced just now'])
  await expect(state).toHaveText('Offline')
  // The next scheduled run finds no network and puts the store in step.
  await page.clock.fastForward('01:00')
  await expect(state).toHaveAttribute('data-sync-state', 'offline')
})

test('a pressed Sync says "Sync complete" only once its session finished @sync', async ({
  page,
}) => {
  await page.clock.install()
  await waitForBoot(page)
  await pairOnePeer(page)
  await navigateToView(page, 'Settings')
  await openSettingsTab(page, 'Sync & devices')
  await expect(page.getByTestId('settings-panel-sync').locator('.device-peer-name')).toHaveText(
    'Paired Device',
  )
  await pauseBetweenSyncs(page)
  const button = syncButton(page)
  const toasts = page.locator('[data-sonner-toast]')
  await keepSyncChannels(page)

  // The peer is switched off: the command returns, and no session ever reports back.
  // Sonner renders on a timer of its own, so the paused clock is run after each step
  // that could raise a toast.
  await button.click()
  await expect.poll(() => syncChannelCount(page)).toBeGreaterThan(0)
  await page.clock.runFor(1000)
  await expect(toasts.getByText('Sync complete', { exact: true })).toHaveCount(0)
  await expect(button).toHaveAttribute('aria-disabled', 'true')
  await page.clock.fastForward('01:00')
  await expectRaised(page, toasts.getByText('Sync with Paired Device failed', { exact: true }))
  await expect(button).toHaveAttribute('aria-disabled', 'false')
  await expect(toasts.getByText('Sync complete', { exact: true })).toHaveCount(0)

  // The peer is back: the next press's session finishes, and only that is a success.
  const channelsBefore = await syncChannelCount(page)
  await button.click()
  await expect.poll(() => syncChannelCount(page)).toBeGreaterThan(channelsBefore)
  await finishSyncSession(page)
  await expectRaised(page, toasts.getByText('Sync complete', { exact: true }))
  await expect(button).toHaveAttribute('aria-disabled', 'false')
})

// A press is answered with a toast; a background session is not.
test('a failure answers the press it ended; a background one shows on the button only @sync', async ({
  page,
}) => {
  await page.clock.install()
  await waitForBoot(page)
  await pairOnePeer(page)
  const [peer] = await ipc<Array<{ peer_id: string }>>(page, 'list_peer_refs', undefined)
  const peerId = peer?.peer_id
  await navigateToView(page, 'Settings')
  await openSettingsTab(page, 'Sync & devices')
  await expect(page.getByTestId('settings-panel-sync').locator('.device-peer-name')).toHaveText(
    'Paired Device',
  )
  await pauseBetweenSyncs(page)
  const button = syncButton(page)
  const toasts = page.locator('[data-sonner-toast]')
  await keepSyncChannels(page)

  // The pressed session fails: the backend reports it, then ends the session.
  await button.click()
  await expect.poll(() => syncChannelCount(page)).toBeGreaterThan(0)
  await emitMockEvent(page, 'sync:error', {
    type: 'error',
    remote_device_id: peerId,
    message: 'Connection refused',
  })
  await streamSyncProgress(page, {
    kind: 'sync',
    state: 'error',
    remote_device_id: peerId,
    ops_received: 0,
    ops_sent: 0,
  })
  await expectRaised(page, toasts.getByText('Sync failed: Connection refused', { exact: true }))
  await expect(toasts).toHaveCount(1)
  await expect(button).toHaveAttribute('aria-disabled', 'false')

  // The toast closes on its own; then a scheduled session fails.
  await page.clock.runFor(5000)
  await expect(toasts).toHaveCount(0)
  await emitMockEvent(page, 'sync:error', {
    type: 'error',
    remote_device_id: peerId,
    message: 'Timed out',
  })
  await button.blur()
  await expect(button).toHaveAccessibleDescription('Sync failed: Timed out Never synced')
  await page.clock.runFor(100)
  await expect(toasts).toHaveCount(0)
})

// The daemon is already syncing with the peer: `start_sync` answers
// `in_progress` and opens no channel, so the press is answered at once.
test('a press on a device already syncing says so, and not that it failed @sync', async ({
  page,
}) => {
  await page.clock.install()
  await waitForBoot(page)
  await pairOnePeer(page)
  await navigateToView(page, 'Settings')
  await openSettingsTab(page, 'Sync & devices')
  await expect(page.getByTestId('settings-panel-sync').locator('.device-peer-name')).toHaveText(
    'Paired Device',
  )
  await pauseBetweenSyncs(page)
  const button = syncButton(page)
  const toasts = page.locator('[data-sonner-toast]')
  await answerStartSyncInProgress(page)

  await button.click()
  await expectRaised(page, toasts.getByText('Already syncing with Paired Device', { exact: true }))
  await expect(button).toHaveAttribute('aria-disabled', 'false')
  await expect(toasts.getByText('Sync complete', { exact: true })).toHaveCount(0)

  // Past the press's own timeout, nothing has called it a failure.
  await page.clock.fastForward('01:00')
  await page.clock.runFor(100)
  await expect(toasts.getByText('Sync with Paired Device failed', { exact: true })).toHaveCount(0)
})

// The daemon has no address for the peer, or its dial got no answer: the press is
// told so by name, and the status waits for the peer.
test('a press on a device that is not on this network says so by name, and stops waiting (#7629) @sync', async ({
  page,
}) => {
  await page.clock.install()
  await waitForBoot(page)
  await pairOnePeer(page)
  const [peer] = await ipc<Array<{ peer_id: string }>>(page, 'list_peer_refs', undefined)
  const peerId = peer?.peer_id
  await navigateToView(page, 'Settings')
  await openSettingsTab(page, 'Sync & devices')
  await expect(page.getByTestId('settings-panel-sync').locator('.device-peer-name')).toHaveText(
    'Paired Device',
  )
  await pauseBetweenSyncs(page)
  const button = syncButton(page)
  const toasts = page.locator('[data-sonner-toast]')
  const notFound = toasts.getByText('Paired Device was not found on this network', { exact: true })

  await keepSyncChannels(page)
  await button.click()
  await expect.poll(() => syncChannelCount(page)).toBe(1)
  await expect(button).toHaveAttribute('aria-disabled', 'true')
  const update = { kind: 'sync', remote_device_id: peerId, ops_sent: 0, ops_received: 0 }
  await streamSyncProgress(page, { ...update, state: 'not_found' })
  await expectRaised(page, notFound)
  await expect(button).toHaveAttribute('aria-disabled', 'false')
  await expect(page.getByTestId('sync-panel-waiting')).toHaveText('Waiting for Paired Device')
  // The toast has gone before the next press, which must raise its own.
  await page.clock.runFor(10_000)
  await expect(toasts).toHaveCount(0)

  await button.click()
  await expect.poll(() => syncChannelCount(page)).toBe(2)
  await emitMockEvent(page, 'sync:error', {
    type: 'error',
    remote_device_id: peerId,
    message: 'Waiting for the peer',
    code: 'peer_away',
  })
  await streamSyncProgress(page, { ...update, state: 'not_found' })
  await expectRaised(page, notFound)
  await expect(button).toHaveAttribute('aria-disabled', 'false')
  await page.clock.runFor(10_000)
  await expect(toasts).toHaveCount(0)

  // The device's own row in Settings says the same.
  await page
    .getByTestId('settings-panel-sync')
    .getByRole('button', { name: /^Sync now/ })
    .click()
  await expect.poll(() => syncChannelCount(page)).toBe(3)
  await streamSyncProgress(page, { ...update, state: 'not_found' })
  await expectRaised(page, notFound)

  // Past the press's own timeout, nothing has called it a failure.
  await page.clock.fastForward('01:00')
  await expect(toasts.getByText('Sync with Paired Device failed', { exact: true })).toHaveCount(0)
})

// On a phone the Sync button sits in the closed drawer, so the button
// that opens the drawer carries its status dot once a device is paired.
test.describe('a phone shows the sync dot on its drawer button (#6870) @sync @mobile', () => {
  const iPhone13 = devices['iPhone 13']
  test.use({
    viewport: iPhone13.viewport,
    hasTouch: iPhone13.hasTouch,
    isMobile: iPhone13.isMobile,
    deviceScaleFactor: iPhone13.deviceScaleFactor,
    userAgent: iPhone13.userAgent,
  })

  test('the drawer button shows the sync state once a device is paired', async ({ page }) => {
    await page.clock.install()
    await waitForBoot(page)
    const menu = page.getByTestId('mobile-sidebar-trigger')
    const dot = menu.getByTestId('mobile-sync-status-dot')
    await expect(menu).toBeVisible()
    await expect(dot).toHaveCount(0)

    await pairOnePeer(page)
    // The next sync the app starts by itself loads the peer into the store the dot reads.
    await page.clock.fastForward('01:05')
    await expect(dot).toHaveAttribute('data-sync-state', 'idle')
    await expect(dot).toContainClass('bg-sync-idle')

    await emitMockEvent(page, 'sync:error', {
      type: 'error',
      remote_device_id: 'device-b',
      message: 'Connection refused',
    })
    await expect(dot).toHaveAttribute('data-sync-state', 'error')
    await expect(dot).toContainClass('bg-destructive')
    await expect(menu).toHaveAccessibleDescription('Sync failed: Connection refused')
    await page.screenshot({ path: test.info().outputPath('drawer-button-sync-failed.png') })

    await emitMockEvent(page, 'sync:complete', {
      type: 'complete',
      remote_device_id: 'device-b',
      ops_received: 1,
      ops_sent: 1,
      changed_blocks: 0,
    })
    await expect(dot).toHaveAttribute('data-sync-state', 'idle')
    await expect(menu).toHaveAccessibleDescription('')
  })
})

function relayEnabled(page: Page): Promise<boolean> {
  return page.evaluate(async () => {
    const { invoke } = (window as unknown as MockWindow).__TAURI_INTERNALS__
    return ((await invoke('get_sync_relay_settings')) as { enabled: boolean }).enabled
  })
}

test('the internet fallback switch starts off, turns on for the next launch, and stays on @sync', async ({
  page,
}) => {
  await waitForBoot(page)
  await navigateToView(page, 'Settings')
  await openSettingsTab(page, 'Sync & devices')
  const fallback = page.getByRole('switch', {
    name: 'Local network, with an internet fallback',
    exact: true,
  })
  await expect(fallback).not.toBeChecked()

  await fallback.click()
  await expect(fallback).toBeChecked()
  await expect(fallback).toHaveAccessibleDescription(/^From the next start, /)
  await expect.poll(() => relayEnabled(page)).toBe(true)

  await navigateToView(page, 'Journal')
  await expect(page.getByTestId('settings-panel-sync')).toHaveCount(0)
  await navigateToView(page, 'Settings')
  await openSettingsTab(page, 'Sync & devices')
  await expect(fallback).toBeChecked()
})
