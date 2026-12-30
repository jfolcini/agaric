/**
 * Tests for DeviceManagement component.
 *
 * Validates:
 *  - Renders local device ID
 *  - Shows list of paired peers
 *  - "Pair new device" button exists
 *  - "Sync now" button calls startSync
 *  - "Unpair" button calls deletePeerRef after confirmation
 *  - Error handling
 *  - Peer list refresh after pairing dialog closes
 *  - Retry button on error
 *  - Sync timeout watchdog
 *  - Unpair button aria-label
 *  - Gap-2 spacing between buttons
 *  - Error messages preserve backend error strings
 */

import { invoke } from '@tauri-apps/api/core'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { renderToStaticMarkup } from 'react-dom/server'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import {
  type CommandReturns,
  deferred,
  stubInvoke,
  type TypedInvokeHandlers,
} from '@/__tests__/helpers/invoke'
import { DeviceManagement } from '@/components/peers/DeviceManagement'
import type { PeerRef, SyncProgressUpdate } from '@/lib/bindings'
import { t } from '@/lib/i18n'
import { notify } from '@/lib/notify'
// #4084 (review): `comparePeers` moved to `@/lib/peer-sync-activity` so the
// pairing dialog's list can apply the same order without importing
// `DeviceManagement` (which imports `PairingDialog`, which renders
// `PairingPeersList` — a cycle).
import { comparePeers } from '@/lib/peer-sync-activity'
import { PREFERENCES } from '@/lib/preferences'

// DeviceManagement now mounts `useMdnsStatus`, which registers a
// `sync:mdns_disabled` listener via `useTauriEventListener` → `listen()`.
// Mock the event bus so tests can drive that listener directly (mirrors
// AgentAccessTab.test.tsx's `@tauri-apps/api/event` mock).
type EventHandler = (event: { payload: unknown }) => void
const mdnsListeners = new Map<string, EventHandler>()

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(async (name: string, handler: EventHandler) => {
    mdnsListeners.set(name, handler)
    return () => {
      mdnsListeners.delete(name)
    }
  }),
}))

// Mock PairingDialog to prevent it from making its own invoke calls.
// Expose onOpenChange so tests can simulate dialog close.
vi.mock('@/components/dialogs/PairingDialog', () => ({
  PairingDialog: ({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) =>
    open ? (
      <div data-testid="pairing-dialog">
        <button type="button" data-testid="close-pairing" onClick={() => onOpenChange(false)}>
          Close
        </button>
        PairingDialog
      </div>
    ) : null,
}))

vi.mock('@/components/dialogs/RenameDialog', () => ({
  RenameDialog: ({
    open,
    onOpenChange,
    onConfirm,
    currentName,
  }: {
    open: boolean
    onOpenChange: (v: boolean) => void
    onConfirm: (name: string) => void
    currentName: string
  }) =>
    open ? (
      <div data-testid="rename-dialog">
        <input aria-label="Device name" data-testid="rename-input" defaultValue={currentName} />
        <button
          type="button"
          data-testid="rename-save"
          onClick={() => onConfirm('New Device Name')}
        >
          Save
        </button>
        <button type="button" data-testid="rename-cancel" onClick={() => onOpenChange(false)}>
          Cancel
        </button>
      </div>
    ) : null,
}))

// DeviceManagement now mirrors its backend peer list into the
// shared store via `useSyncStore.getState().setPeers`, so the mock must
// expose `getState` alongside the selector-call form. Hoisted so the
// same state object is reachable from the (also-hoisted) factory.
const { mockSyncStoreState } = vi.hoisted(() => ({
  mockSyncStoreState: {
    state: 'idle',
    error: null,
    peers: [],
    lastSyncedAt: null,
    peerProgress: {},
    setState: vi.fn(),
    setPeers: vi.fn(),
    recordPeerProgress: vi.fn(),
    updateLastSynced: vi.fn(),
    incrementOpsReceived: vi.fn(),
    incrementOpsSent: vi.fn(),
    reset: vi.fn(),
  },
}))

vi.mock('@/stores/sync', () => {
  const useSyncStore = (selector: (s: Record<string, unknown>) => unknown) =>
    selector(mockSyncStoreState)
  useSyncStore.getState = () => mockSyncStoreState
  return { useSyncStore }
})

const mockedInvoke = vi.mocked(invoke)

const mockDeviceId = 'local-device-id-abc123'

/** A complete `PeerRef`, with the columns a test cares about overridden. */
function makePeerRef(over: Partial<PeerRef> = {}): PeerRef {
  return {
    peer_id: 'peer-x',
    last_hash: null,
    last_sent_hash: null,
    streamed_at: null,
    synced_at: null,
    reset_count: 0,
    last_reset_at: null,
    cert_hash: null,
    device_name: null,
    remote_device_name: null,
    last_address: null,
    endpoint_id: null,
    unpaired_by_peer_at_ms: null,
    ...over,
  }
}

const peerAbc = makePeerRef({
  peer_id: 'peer-abc-1234567890',
  last_hash: 'hash1',
  synced_at: Date.now() - 5 * 60 * 1000,
})

const peerDef = makePeerRef({
  peer_id: 'peer-def-0987654321',
  reset_count: 1,
  last_reset_at: 1735689600000, // 2025-01-01T00:00:00Z
})

const mockPeers: PeerRef[] = [peerAbc, peerDef]

/**
 * The commands `DeviceManagement` fires, defaulted to their benign answers.
 * A test overrides the ones it drives; anything unlisted fails by name rather
 * than resolving `undefined` through a catch-all.
 */
function mockInvokeByCommand(handlers: TypedInvokeHandlers = {}) {
  stubInvoke(mockedInvoke, {
    get_mdns_status: () => ({ disabled: false, reason: null }),
    get_bind_exposure_status: () => ({ internet_facing: null }),
    get_sync_relay_settings: () => ({ enabled: false }),
    get_local_sync_address: () => null,
    ...handlers,
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  mdnsListeners.clear()
})

describe('DeviceManagement', () => {
  it('renders local device ID', async () => {
    mockInvokeByCommand({
      get_device_id: () => mockDeviceId,
      list_peer_refs: () => [],
    })

    render(<DeviceManagement />)

    expect(await screen.findByText(mockDeviceId)).toBeInTheDocument()
    expect(screen.getByText('This device’s ID')).toBeInTheDocument()
  })

  it('exposes stable testids on the local device id label and value', async () => {
    // e2e/sync-ui.spec.ts targets these test-ids instead of the English
    // label text (which has been i18n-ified to "This device’s ID"). Keep
    // them in sync if renaming the UI string.
    mockInvokeByCommand({
      get_device_id: () => mockDeviceId,
      list_peer_refs: () => [],
    })

    render(<DeviceManagement />)

    // Value waits for loadData() to resolve; label waits implicitly with it.
    const valueEl = await screen.findByTestId('local-device-id-value')
    expect(valueEl).toHaveTextContent(mockDeviceId)
    expect(valueEl.tagName).toBe('SPAN')

    const labelEl = screen.getByTestId('local-device-id-label')
    expect(labelEl).toHaveTextContent('This device’s ID')
  })

  it('does not repeat the tab name as a panel title', async () => {
    mockInvokeByCommand({
      get_device_id: () => mockDeviceId,
      list_peer_refs: () => [],
    })

    render(<DeviceManagement />)

    await screen.findByText(mockDeviceId)
    expect(screen.queryByText('Device Management')).not.toBeInTheDocument()
  })

  // The main action first and the device ID last.
  it('orders Pair new device, the paired devices, the internet fallback, then the device ID', async () => {
    mockInvokeByCommand({
      get_device_id: () => mockDeviceId,
      list_peer_refs: () => mockPeers,
    })

    render(<DeviceManagement />)

    const pair = await screen.findByRole('button', { name: /Pair new device/i })
    const list = await screen.findByRole('heading', { name: 'Paired devices 2' })
    const relay = screen.getByRole('switch', { name: 'Local network, with an internet fallback' })
    const deviceId = screen.getByTestId('local-device-id-label')
    const follows = (earlier: Node, later: Node) =>
      earlier.compareDocumentPosition(later) & Node.DOCUMENT_POSITION_FOLLOWING
    expect(follows(pair, list)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
    expect(follows(list, relay)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
    expect(follows(relay, deviceId)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
  })

  it('shows list of paired peers', async () => {
    mockInvokeByCommand({
      get_device_id: () => mockDeviceId,
      list_peer_refs: () => mockPeers,
    })

    render(<DeviceManagement />)

    // Peer IDs are truncated — check the truncated versions
    expect(await screen.findByText('peer-abc-123...')).toBeInTheDocument()
    expect(screen.getByText('peer-def-098...')).toBeInTheDocument()

    // Show peer count
    expect(screen.getByRole('heading', { name: 'Paired devices 2' })).toBeInTheDocument()
  })

  it('"Pair new device" button exists', async () => {
    mockInvokeByCommand({
      get_device_id: () => mockDeviceId,
      list_peer_refs: () => [],
    })

    render(<DeviceManagement />)

    const btn = await screen.findByRole('button', { name: /Pair new device/i })
    // The panel's one primary action, at the size of every other Settings button.
    expect(btn).toHaveAttribute('data-variant', 'default')
    expect(btn).toHaveAttribute('data-size', 'sm')
  })

  it('"Pair new device" button opens PairingDialog', async () => {
    const user = userEvent.setup()
    mockInvokeByCommand({
      get_device_id: () => mockDeviceId,
      list_peer_refs: () => [],
    })

    render(<DeviceManagement />)

    const btn = await screen.findByRole('button', { name: /Pair new device/i })
    await user.click(btn)

    expect(screen.getByTestId('pairing-dialog')).toBeInTheDocument()
  })

  it('"Sync now" button calls startSync', async () => {
    const user = userEvent.setup()
    mockInvokeByCommand({
      get_device_id: () => mockDeviceId,
      list_peer_refs: () => mockPeers,
      start_sync: () => ({
        state: 'syncing',
        local_device_id: mockDeviceId,
        remote_device_id: 'peer-abc-1234567890',
        ops_received: 0,
        ops_sent: 0,
      }),
    })

    render(<DeviceManagement />)

    // Wait for peers to load
    await screen.findByText('peer-abc-123...')

    const syncBtns = screen.getAllByRole('button', { name: /Sync now/i })
    await user.click(syncBtns[0] as HTMLElement)

    await waitFor(() => {
      // `startSync` constructs a `Channel<SyncProgressUpdate>`
      // and forwards it as `progress`. The exact channel instance is an
      // implementation detail; assert the IPC name, peerId, and that the press
      // dials through the peer's backoff.
      expect(mockedInvoke).toHaveBeenCalledWith(
        'start_sync',
        expect.objectContaining({ peerId: 'peer-abc-1234567890', userInitiated: true }),
      )
    })

    // The backend streams this session's progress over the channel
    // the press registered; it must reach the store under that peer.
    const startSyncArgs = mockedInvoke.mock.calls.find(([cmd]) => cmd === 'start_sync')?.[1] as {
      progress: { onmessage?: (update: SyncProgressUpdate) => void }
    }
    const update: SyncProgressUpdate = {
      kind: 'sync',
      state: 'streaming',
      remote_device_id: 'peer-abc-1234567890',
      ops_received: 1,
      ops_sent: 2,
    }
    const info = vi.spyOn(notify, 'info')
    startSyncArgs.progress.onmessage?.(update)
    expect(mockSyncStoreState.recordPeerProgress).toHaveBeenCalledWith(
      'peer-abc-1234567890',
      update,
    )
    expect(info).not.toHaveBeenCalled()

    startSyncArgs.progress.onmessage?.({ ...update, state: 'not_found' })
    expect(info).toHaveBeenCalledExactlyOnceWith(
      'peer-abc-123... was not found on this network',
      expect.objectContaining({ id: 'sync-peer-away:peer-abc-1234567890' }),
    )
  })

  it('"Unpair" button calls deletePeerRef after confirmation', async () => {
    const user = userEvent.setup()
    mockInvokeByCommand({
      get_device_id: () => mockDeviceId,
      list_peer_refs: () => mockPeers,
      delete_peer_ref: () => undefined,
    })

    render(<DeviceManagement />)

    await screen.findByText('peer-abc-123...')

    const unpairBtns = screen.getAllByRole('button', { name: /Unpair/i })
    await user.click(unpairBtns[0] as HTMLElement)

    // Confirmation dialog
    expect(screen.getByText(/^Unpair “.+”\?$/)).toBeInTheDocument()

    const yesBtn = screen.getByRole('button', { name: 'Unpair' })
    await user.click(yesBtn)

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('delete_peer_ref', {
        peerId: 'peer-abc-1234567890',
      })
    })

    // Peer should be removed
    await waitFor(() => {
      expect(screen.queryByText('peer-abc-123...')).not.toBeInTheDocument()
    })
  })

  it('shows no peers message when empty', async () => {
    mockInvokeByCommand({
      get_device_id: () => mockDeviceId,
      list_peer_refs: () => [],
    })

    render(<DeviceManagement />)

    // e2e/sync-ui.spec.ts locates the empty state by this testid.
    expect(await screen.findByTestId('device-no-peers')).toHaveTextContent(/No paired devices/i)
    expect(screen.getByRole('region', { name: /No paired devices/i })).toBeInTheDocument()
  })

  it('shows error when loading fails', async () => {
    mockInvokeByCommand({
      get_device_id: () => Promise.reject(new Error('network failure')),
      list_peer_refs: () => Promise.reject(new Error('network failure')),
    })

    render(<DeviceManagement />)

    expect(await screen.findByText('Failed to load device info')).toBeInTheDocument()
  })

  it('shows loading skeleton with aria-busy during initial load', () => {
    const loading = deferred<CommandReturns['get_device_id']>()
    mockInvokeByCommand({
      get_device_id: () => loading.promise,
      list_peer_refs: () => [],
    })

    const { container } = render(<DeviceManagement />)

    expect(container.querySelector('[data-slot="skeleton"]')).toBeInTheDocument()
    expect(container.querySelector('[aria-busy="true"]')).toBeInTheDocument()
  })

  // `render` flushes the mount effect that starts the load; the server renderer runs no effects,
  // so it shows the frame a browser paints before that effect.
  it('paints the loading skeleton on its first frame, not an empty card', () => {
    mockInvokeByCommand({ get_device_id: () => new Promise(() => {}), list_peer_refs: () => [] })

    expect(renderToStaticMarkup(<DeviceManagement />)).toContain('data-slot="skeleton"')
  })

  it('shows reset count badge for peers with resets', async () => {
    mockInvokeByCommand({
      get_device_id: () => mockDeviceId,
      list_peer_refs: () => mockPeers,
    })

    render(<DeviceManagement />)

    // Second peer has reset_count: 1
    expect(await screen.findByText('1 reset')).toBeInTheDocument()
  })

  it('calls get_device_id and list_peer_refs on mount', async () => {
    mockInvokeByCommand({
      get_device_id: () => mockDeviceId,
      list_peer_refs: () => [],
    })

    render(<DeviceManagement />)

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('get_device_id')
      expect(mockedInvoke).toHaveBeenCalledWith('list_peer_refs')
    })
  })

  it('has no a11y violations with device info loaded', async () => {
    mockInvokeByCommand({
      get_device_id: () => mockDeviceId,
      list_peer_refs: () => mockPeers,
    })

    const { container } = render(<DeviceManagement />)

    // Wait for content to load
    await screen.findByText(mockDeviceId)

    // Scope axe to the component container (not document.body) to avoid
    // false-positive "region" violations from the standalone test harness.
    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })

  it('shows error when sync fails', async () => {
    const user = userEvent.setup()
    mockInvokeByCommand({
      get_device_id: () => mockDeviceId,
      list_peer_refs: () => mockPeers,
      start_sync: () => Promise.reject(new Error('sync failed')),
    })

    render(<DeviceManagement />)

    // Wait for peers to load
    await screen.findByText('peer-abc-123...')

    const syncBtns = screen.getAllByRole('button', { name: /Sync now/i })
    await user.click(syncBtns[0] as HTMLElement)

    await waitFor(() => {
      expect(screen.getByText('sync failed')).toBeInTheDocument()
    })
  })

  // `start_sync` answers so itself, or, when the other device's session starts
  // first, the dial it queued does, on the press's channel.
  it.each(['the answer', 'the channel'])(
    '"Sync now" says that the device is already syncing, by %s',
    async (by) => {
      const user = userEvent.setup()
      mockInvokeByCommand({
        get_device_id: () => mockDeviceId,
        list_peer_refs: () => [{ ...peerAbc, device_name: 'Pixel 8' }, peerDef],
        start_sync: () => ({
          state: by === 'the answer' ? 'in_progress' : 'queued',
          local_device_id: mockDeviceId,
          remote_device_id: peerAbc.peer_id,
          ops_received: 0,
          ops_sent: 0,
        }),
      })
      render(<DeviceManagement />)
      await screen.findByText('Pixel 8')
      await user.click(screen.getAllByRole('button', { name: /Sync now/i })[0] as HTMLElement)

      if (by === 'the channel') {
        await waitFor(() =>
          expect(mockedInvoke).toHaveBeenCalledWith('start_sync', expect.anything()),
        )
        expect(toast.info).not.toHaveBeenCalled()
        const args = mockedInvoke.mock.calls.find(([cmd]) => cmd === 'start_sync')?.[1] as {
          progress: { onmessage?: (update: SyncProgressUpdate) => void }
        }
        const update = {
          kind: 'sync',
          remote_device_id: peerAbc.peer_id,
          ops_received: 0,
          ops_sent: 0,
        } as const
        args.progress.onmessage?.({ ...update, state: 'streaming_ops' })
        expect(toast.info).not.toHaveBeenCalled()
        args.progress.onmessage?.({ ...update, state: 'in_progress' })
      }
      await waitFor(() =>
        expect(toast.info).toHaveBeenCalledExactlyOnceWith('Already syncing with Pixel 8', {
          id: `sync-peer-busy:${peerAbc.peer_id}`,
        }),
      )
    },
  )

  it('announces a failed load to screen readers', async () => {
    mockInvokeByCommand({
      get_device_id: () => Promise.reject(new Error('network failure')),
      list_peer_refs: () => Promise.reject(new Error('network failure')),
    })

    render(<DeviceManagement />)

    expect(await screen.findByRole('alert')).toHaveTextContent('Failed to load device info')
  })

  it('announces sync errors to screen readers via sr-only aria-live region (#423)', async () => {
    const user = userEvent.setup()
    mockInvokeByCommand({
      get_device_id: () => mockDeviceId,
      list_peer_refs: () => mockPeers,
      start_sync: () => Promise.reject(new Error('Connection refused by peer')),
    })

    const { container } = render(<DeviceManagement />)

    await screen.findByText('peer-abc-123...')

    const syncBtns = screen.getAllByRole('button', { name: /Sync now/i })
    await user.click(syncBtns[0] as HTMLElement)

    // Wait for the visible error to appear first
    await waitFor(() => {
      expect(screen.getByText('Connection refused by peer')).toBeInTheDocument()
    })

    // The sr-only aria-live region should announce the error
    const srRegions = container.querySelectorAll('[aria-live="polite"]')
    const srOnly = Array.from(srRegions).find((el) => el.classList.contains('sr-only'))
    expect(srOnly).toBeTruthy()
    expect(srOnly?.textContent).toContain('Sync error: Connection refused by peer')
  })

  // The sr-only "Syncing with device …" announcement must name the
  // device the same way the sighted row does (device_name, then
  // remote_device_name, then a truncated id) instead of reading a raw
  // 36-char peer_id aloud. `start_sync` is held pending so the assertion can
  // land while `syncingPeerId` is still set.
  it('announces sync progress using the device name, not the raw peer id', async () => {
    const user = userEvent.setup()
    const startSync = deferred<CommandReturns['start_sync']>()
    const namedPeers = [{ ...peerAbc, device_name: 'Pixel 8' }, peerDef]
    mockInvokeByCommand({
      get_device_id: () => mockDeviceId,
      list_peer_refs: () => namedPeers,
      start_sync: () => startSync.promise,
    })

    const { container } = render(<DeviceManagement />)

    await screen.findByText('Pixel 8')

    const syncBtns = screen.getAllByRole('button', { name: /Sync now/i })
    await user.click(syncBtns[0] as HTMLElement)

    await waitFor(() => {
      const srRegions = container.querySelectorAll('[aria-live="polite"]')
      const srOnly = Array.from(srRegions).find((el) => el.classList.contains('sr-only'))
      expect(srOnly?.textContent).toContain('Syncing with device Pixel 8...')
      expect(srOnly?.textContent).not.toContain('peer-abc-1234567890')
    })

    startSync.resolve({
      state: 'completed',
      local_device_id: mockDeviceId,
      remote_device_id: 'peer-abc-1234567890',
      ops_received: 0,
      ops_sent: 0,
    })
  })

  // --- New tests ---

  it('refreshes peer list when PairingDialog closes', async () => {
    const user = userEvent.setup()
    mockInvokeByCommand({
      get_device_id: () => mockDeviceId,
      list_peer_refs: () => [],
    })

    render(<DeviceManagement />)

    // Wait for initial load
    await screen.findByText(mockDeviceId)

    // Initial mount calls: get_device_id + list_peer_refs
    const initialCallCount = mockedInvoke.mock.calls.filter((c) => c[0] === 'list_peer_refs').length
    expect(initialCallCount).toBe(1)

    // Open pairing dialog
    const pairBtn = screen.getByRole('button', { name: /Pair new device/i })
    await user.click(pairBtn)
    expect(screen.getByTestId('pairing-dialog')).toBeInTheDocument()

    // Close pairing dialog
    const closeBtn = screen.getByTestId('close-pairing')
    await user.click(closeBtn)

    // list_peer_refs should be called again after close
    await waitFor(() => {
      const afterCloseCount = mockedInvoke.mock.calls.filter(
        (c) => c[0] === 'list_peer_refs',
      ).length
      expect(afterCloseCount).toBeGreaterThan(initialCallCount)
    })
  })

  it('shows retry button on error and re-fetches on click', async () => {
    const user = userEvent.setup()
    let attempt = 0
    mockInvokeByCommand({
      // The FIRST load fails and the retry succeeds: the order is the subject.
      get_device_id: () => {
        attempt++
        if (attempt === 1) return Promise.reject(new Error('network failure'))
        return mockDeviceId
      },
      list_peer_refs: () => {
        if (attempt <= 1) return Promise.reject(new Error('network failure'))
        return []
      },
    })

    render(<DeviceManagement />)

    // Error should show
    await screen.findByText('Failed to load device info')

    // Retry button should be present
    const retryBtn = screen.getByRole('button', { name: /Retry/i })
    expect(retryBtn).toBeInTheDocument()

    // Click retry — should re-fetch and succeed
    await user.click(retryBtn)

    await waitFor(() => {
      expect(screen.getByText(mockDeviceId)).toBeInTheDocument()
    })
  })

  describe('sync timeout', () => {
    beforeEach(() => {
      vi.useFakeTimers()
    })

    afterEach(() => {
      vi.useRealTimers()
    })

    it('shows timeout error after 60 seconds and calls cancelSync', async () => {
      const neverSettles = deferred<CommandReturns['start_sync']>()
      mockInvokeByCommand({
        get_device_id: () => mockDeviceId,
        list_peer_refs: () => mockPeers,
        // Parked: the watchdog, not the response, ends this sync.
        start_sync: () => neverSettles.promise,
        cancel_sync: () => null,
      })

      // Render with act so microtask-based loadData resolves under fake timers
      await act(async () => {
        render(<DeviceManagement />)
      })

      // loadData mocks resolve via microtasks (not timers), so data is already loaded
      expect(screen.getByText('peer-abc-123...')).toBeInTheDocument()

      const syncBtns = screen.getAllByRole('button', { name: /Sync now/i })

      // Use fireEvent instead of userEvent — userEvent waits for the async
      // handler to settle which can't happen until we advance the timer.
      await act(async () => {
        fireEvent.click(syncBtns[0] as HTMLElement)
      })

      // Advance by 60 seconds to trigger the timeout promise
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60000)
      })

      expect(
        screen.getByText('Sync took too long — check your connection and try again'),
      ).toBeInTheDocument()
      expect(mockedInvoke).toHaveBeenCalledWith('cancel_sync')
    })
  })

  it('Unpair button has aria-label with truncated peer ID', async () => {
    mockInvokeByCommand({
      get_device_id: () => mockDeviceId,
      list_peer_refs: () => mockPeers,
    })

    render(<DeviceManagement />)

    await screen.findByText('peer-abc-123...')

    const unpairBtns = screen.getAllByRole('button', { name: /Unpair device/i })
    expect(unpairBtns).toHaveLength(2)
    expect(unpairBtns[0]).toHaveAttribute('aria-label', 'Unpair device peer-abc-123...')
    expect(unpairBtns[1]).toHaveAttribute('aria-label', 'Unpair device peer-def-098...')
  })

  it('uses gap-2 spacing between Sync now and Unpair buttons', async () => {
    mockInvokeByCommand({
      get_device_id: () => mockDeviceId,
      list_peer_refs: () => mockPeers,
    })

    const { container } = render(<DeviceManagement />)

    await screen.findByText('peer-abc-123...')

    const syncBtn = container.querySelector('.device-sync-btn')
    expect(syncBtn?.parentElement?.className).toContain('gap-2')
    expect(syncBtn?.parentElement?.className).not.toContain('gap-1')
  })

  // In a row the three `whitespace-nowrap` action buttons claim their width
  // first, which squeezes the device name out of a narrow card. The card
  // stacks until its own width (`@2xl`) holds both, on a phone or beside the
  // side pane; `e2e/sync-peer-progress.spec.ts` measures it.
  it('peer row stacks until its own width holds a row', async () => {
    mockInvokeByCommand({
      get_device_id: () => mockDeviceId,
      list_peer_refs: () => mockPeers,
    })

    const { container } = render(<DeviceManagement />)

    await screen.findByText('peer-abc-123...')

    const row = container.querySelector('.device-peer-item')
    expect(row).toBeTruthy()
    expect(row?.className).toContain('flex-col')
    expect(row?.className).toContain('@2xl:flex-row')
    expect(row?.parentElement?.className).toContain('@container')
  })

  it('keeps the "Last synced" line on a single line', async () => {
    mockInvokeByCommand({
      get_device_id: () => mockDeviceId,
      list_peer_refs: () => mockPeers,
    })

    const { container } = render(<DeviceManagement />)

    await screen.findByText('peer-abc-123...')
    const lastSynced = screen.getAllByText(/^Last:/)
    expect(lastSynced.length).toBeGreaterThan(0)
    for (const line of lastSynced) expect(line.className).toContain('truncate')
    expect(container.querySelector('.device-peer-name')?.className).toContain('truncate')
  })

  it('preserves backend error message on sync failure', async () => {
    const user = userEvent.setup()
    mockInvokeByCommand({
      get_device_id: () => mockDeviceId,
      list_peer_refs: () => mockPeers,
      start_sync: () => Promise.reject(new Error('Connection refused by peer')),
    })

    render(<DeviceManagement />)

    await screen.findByText('peer-abc-123...')

    const syncBtns = screen.getAllByRole('button', { name: /Sync now/i })
    await user.click(syncBtns[0] as HTMLElement)

    await waitFor(() => {
      expect(screen.getByText('Connection refused by peer')).toBeInTheDocument()
    })
  })

  // --- Sync all tests ---

  it('shows Sync all button when 2+ peers exist', async () => {
    mockInvokeByCommand({
      get_device_id: () => mockDeviceId,
      list_peer_refs: () => mockPeers,
    })

    const { container } = render(<DeviceManagement />)
    await waitFor(() => {
      expect(container.querySelector('.device-sync-all-btn')).toBeTruthy()
    })
  })

  it('hides Sync all button when fewer than 2 peers', async () => {
    mockInvokeByCommand({
      get_device_id: () => 'device-123',
      list_peer_refs: () => [makePeerRef({ peer_id: 'peer-1' })],
    })
    const { container } = render(<DeviceManagement />)
    await waitFor(() => {
      expect(container.querySelector('.device-peer-item')).toBeTruthy()
    })
    expect(container.querySelector('.device-sync-all-btn')).toBeNull()
  })

  it('Sync all calls startSync for each peer sequentially', async () => {
    const syncCalls: string[] = []
    const userInitiated: unknown[] = []
    mockInvokeByCommand({
      get_device_id: () => 'device-123',
      list_peer_refs: () => [
        makePeerRef({ peer_id: 'peer-1' }),
        makePeerRef({ peer_id: 'peer-2' }),
      ],
      start_sync: (args) => {
        const peerId = args['peerId'] as string
        syncCalls.push(peerId)
        userInitiated.push(args['userInitiated'])
        return {
          state: 'completed',
          local_device_id: 'device-123',
          remote_device_id: peerId,
          ops_received: 0,
          ops_sent: 0,
        }
      },
    })

    const { container } = render(<DeviceManagement />)
    await waitFor(() => {
      expect(container.querySelector('.device-sync-all-btn')).toBeTruthy()
    })

    const syncAllBtn = container.querySelector('.device-sync-all-btn') as HTMLButtonElement
    await userEvent.click(syncAllBtn)

    await waitFor(() => {
      expect(syncCalls).toEqual(['peer-1', 'peer-2'])
    })
    // Sync all is a press for every peer.
    expect(userInitiated).toEqual([true, true])
  })

  it('displays device name when set', async () => {
    mockInvokeByCommand({
      get_device_id: () => mockDeviceId,
      list_peer_refs: () => [makePeerRef({ peer_id: 'PEER01', device_name: "Javier's Phone" })],
    })
    const { container } = render(<DeviceManagement />)
    await waitFor(() => {
      expect(screen.getByText("Javier's Phone")).toBeInTheDocument()
    })
    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })

  it('Sync all counts a device that is already syncing as no failure, and says nothing', async () => {
    const asked: string[] = []
    mockInvokeByCommand({
      get_device_id: () => mockDeviceId,
      list_peer_refs: () => mockPeers,
      start_sync: (args) => {
        const { peerId, progress } = args as {
          peerId: string
          progress: { onmessage?: (update: SyncProgressUpdate) => void }
        }
        asked.push(peerId)
        const session = { remote_device_id: peerId, ops_received: 0, ops_sent: 0 }
        progress.onmessage?.({ kind: 'sync', state: 'in_progress', ...session })
        return { state: 'in_progress', local_device_id: mockDeviceId, ...session }
      },
    })
    render(<DeviceManagement />)
    const syncAll = await screen.findByRole('button', { name: t('device.syncAllLabel') })
    await userEvent.click(syncAll)
    await waitFor(() => expect(asked).toHaveLength(2))
    await waitFor(() => expect(syncAll).toBeEnabled())
    expect(screen.queryByText(/Sync failed for/)).toBeNull()
    expect(toast.info).not.toHaveBeenCalled()
  })

  it('Sync all continues when first peer fails (#421)', async () => {
    const syncCalls: string[] = []
    mockInvokeByCommand({
      get_device_id: () => 'device-123',
      list_peer_refs: () => [
        makePeerRef({ peer_id: 'peer-1' }),
        makePeerRef({ peer_id: 'peer-2' }),
      ],
      start_sync: (args) => {
        const peerId = args['peerId'] as string
        syncCalls.push(peerId)
        if (peerId === 'peer-1') return Promise.reject(new Error('Connection refused'))
        return {
          state: 'completed',
          local_device_id: 'device-123',
          remote_device_id: peerId,
          ops_received: 0,
          ops_sent: 0,
        }
      },
    })

    const { container } = render(<DeviceManagement />)
    await waitFor(() => {
      expect(container.querySelector('.device-sync-all-btn')).toBeTruthy()
    })

    await userEvent.click(container.querySelector('.device-sync-all-btn') as HTMLButtonElement)

    await waitFor(() => {
      expect(syncCalls).toEqual(['peer-1', 'peer-2'])
    })

    // Error should mention the failed peer (both visible + sr-only region)
    await waitFor(() => {
      expect(screen.getAllByText(/Sync failed for/).length).toBeGreaterThan(0)
    })
  })

  it('error can be dismissed with X button (#419)', async () => {
    const user = userEvent.setup()
    mockInvokeByCommand({
      get_device_id: () => mockDeviceId,
      list_peer_refs: () => mockPeers,
      start_sync: () => Promise.reject(new Error('sync failed')),
    })

    render(<DeviceManagement />)

    // Wait for peers to load
    await screen.findByText('peer-abc-123...')

    // Trigger a sync error
    const syncBtns = screen.getAllByRole('button', { name: /Sync now/i })
    await user.click(syncBtns[0] as HTMLElement)

    // Wait for error to appear
    await waitFor(() => {
      expect(screen.getByText('sync failed')).toBeInTheDocument()
    })

    // Click dismiss button
    const dismissBtn = screen.getByRole('button', { name: /Dismiss error/i })
    await user.click(dismissBtn)

    // Error should be gone
    await waitFor(() => {
      expect(screen.queryByText('sync failed')).not.toBeInTheDocument()
    })
  })

  it('shows friendly timeout message instead of raw text (#426)', async () => {
    const user = userEvent.setup()
    mockInvokeByCommand({
      get_device_id: () => mockDeviceId,
      list_peer_refs: () => mockPeers,
      start_sync: () => Promise.reject(new Error('Sync timed out')),
      cancel_sync: () => null,
    })

    render(<DeviceManagement />)

    await screen.findByText('peer-abc-123...')

    const syncBtns = screen.getAllByRole('button', { name: /Sync now/i })
    await user.click(syncBtns[0] as HTMLElement)

    await waitFor(() => {
      expect(
        screen.getByText('Sync took too long — check your connection and try again'),
      ).toBeInTheDocument()
    })
    expect(screen.queryByText('Sync timed out')).not.toBeInTheDocument()
  })

  it('renders copy button for device ID with correct aria-label (#432)', async () => {
    mockInvokeByCommand({
      get_device_id: () => mockDeviceId,
      list_peer_refs: () => [],
    })

    render(<DeviceManagement />)

    await screen.findByText(mockDeviceId)

    const copyBtn = screen.getByRole('button', { name: 'Copy device ID to clipboard' })
    expect(copyBtn).toBeInTheDocument()
  })

  it('unpair dialog shows device name when clicking unpair on a named device (#440)', async () => {
    const user = userEvent.setup()
    mockInvokeByCommand({
      get_device_id: () => mockDeviceId,
      list_peer_refs: () => [makePeerRef({ peer_id: 'peer-named-1', device_name: 'Work Laptop' })],
      delete_peer_ref: () => null,
    })

    render(<DeviceManagement />)

    await screen.findByText('Work Laptop')

    const unpairBtn = screen.getByRole('button', { name: /Unpair/i })
    await user.click(unpairBtn)

    expect(screen.getByText('Unpair “Work Laptop”?')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Unpair' })).toBeInTheDocument()
  })

  it('sorts peers: named alphabetically first, then unnamed (#434)', async () => {
    mockInvokeByCommand({
      get_device_id: () => mockDeviceId,
      list_peer_refs: () => [
        makePeerRef({ peer_id: 'peer-3', synced_at: 1735862400000 }), // 2025-01-03T00:00:00Z
        makePeerRef({ peer_id: 'peer-1', synced_at: 1735689600000, device_name: 'Zebra' }),
        makePeerRef({ peer_id: 'peer-2', synced_at: 1735776000000, device_name: 'Apple' }),
      ],
    })

    const { container } = render(<DeviceManagement />)
    await waitFor(() => {
      expect(container.querySelectorAll('.device-peer-name')).toHaveLength(3)
    })

    const names = [...container.querySelectorAll('.device-peer-name')].map((el) => el.textContent)
    expect(names[0]).toBe('Apple')
    expect(names[1]).toBe('Zebra')
    expect(names[2]).toBe('peer-3')
  })

  // Total-order comparator properties + tiebreaks
  describe('comparePeers (#1673)', () => {
    const row = makePeerRef

    const sign = (n: number): number => (n > 0 ? 1 : n < 0 ? -1 : 0)

    it('orders named devices before unnamed', () => {
      const named = row({ peer_id: 'a', device_name: 'Box' })
      const unnamed = row({ peer_id: 'b', device_name: null })
      expect(sign(comparePeers(named, unnamed))).toBe(-1)
      expect(sign(comparePeers(unnamed, named))).toBe(1)
    })

    it('orders two named devices alphabetically by name', () => {
      const apple = row({ peer_id: 'a', device_name: 'Apple' })
      const zebra = row({ peer_id: 'z', device_name: 'Zebra' })
      expect(sign(comparePeers(apple, zebra))).toBe(-1)
      expect(sign(comparePeers(zebra, apple))).toBe(1)
    })

    it('orders two unnamed devices by synced_at descending (most recent first)', () => {
      const older = row({ peer_id: 'o', synced_at: 1000 })
      const newer = row({ peer_id: 'n', synced_at: 2000 })
      expect(sign(comparePeers(newer, older))).toBe(-1)
      expect(sign(comparePeers(older, newer))).toBe(1)
    })

    it('sorts never-synced (null synced_at) unnamed devices last', () => {
      const synced = row({ peer_id: 's', synced_at: 1000 })
      const never = row({ peer_id: 'z', synced_at: null })
      expect(sign(comparePeers(synced, never))).toBe(-1)
      expect(sign(comparePeers(never, synced))).toBe(1)
    })

    // Key 3 is MAX(synced_at, streamed_at). A responder-only device
    // never advances synced_at (#610 forbids the streamer touching it), so
    // sorting on synced_at alone buried an actively-syncing peer among the
    // genuinely-never-synced ones.
    it('sorts a responder-only peer by its streamed_at, not last', () => {
      const streamedRecently = row({ peer_id: 's', synced_at: null, streamed_at: 2000 })
      const pulledLongAgo = row({ peer_id: 'p', synced_at: 1000, streamed_at: null })
      expect(sign(comparePeers(streamedRecently, pulledLongAgo))).toBe(-1)
      expect(sign(comparePeers(pulledLongAgo, streamedRecently))).toBe(1)
    })

    it('still sorts a peer with neither timestamp last', () => {
      const streamedOnly = row({ peer_id: 's', synced_at: null, streamed_at: 1000 })
      const never = row({ peer_id: 'z', synced_at: null, streamed_at: null })
      expect(sign(comparePeers(streamedOnly, never))).toBe(-1)
      expect(sign(comparePeers(never, streamedOnly))).toBe(1)
    })

    it('breaks ties deterministically on peer_id', () => {
      // identical name + synced_at -> only peer_id distinguishes them
      const a = row({ peer_id: 'aaa', device_name: 'Same', synced_at: 5 })
      const b = row({ peer_id: 'bbb', device_name: 'Same', synced_at: 5 })
      expect(sign(comparePeers(a, b))).toBe(-1)
      expect(sign(comparePeers(b, a))).toBe(1)
    })

    it('is reflexive: returns 0 for an identical row', () => {
      const r = row({ peer_id: 'same', device_name: 'Same', synced_at: 5 })
      expect(comparePeers(r, r)).toBe(0)
      expect(comparePeers(r, { ...r })).toBe(0)
    })

    it('is antisymmetric and transitive across a mixed set', () => {
      const rows: PeerRef[] = [
        row({ peer_id: 'p-unnamed-old', synced_at: 100 }),
        row({ peer_id: 'p-unnamed-new', synced_at: 999 }),
        row({ peer_id: 'p-unnamed-never', synced_at: null }),
        row({ peer_id: 'p-zebra', device_name: 'Zebra', synced_at: 1 }),
        row({ peer_id: 'p-apple', device_name: 'Apple', synced_at: 1 }),
        row({ peer_id: 'p-apple-2', device_name: 'Apple', synced_at: 1 }),
      ]

      // antisymmetry: sign(cmp(a,b)) === -sign(cmp(b,a)) for every pair
      for (const a of rows) {
        for (const b of rows) {
          expect(sign(comparePeers(a, b))).toBe(-sign(comparePeers(b, a)) || 0)
        }
      }

      // transitivity: a<=b<=c implies a<=c (no contradiction) for every triple
      for (const a of rows) {
        for (const b of rows) {
          for (const c of rows) {
            if (comparePeers(a, b) <= 0 && comparePeers(b, c) <= 0) {
              expect(comparePeers(a, c)).toBeLessThanOrEqual(0)
            }
          }
        }
      }

      const order = [...rows].toSorted(comparePeers).map((p) => p.peer_id)
      expect(order).toEqual([
        'p-apple', // named, alpha; tie on name+synced_at broken by peer_id
        'p-apple-2',
        'p-zebra',
        'p-unnamed-new', // unnamed, synced_at desc
        'p-unnamed-old',
        'p-unnamed-never', // null synced_at last
      ])
    })

    it('does not mutate the input array (sorts a copy in onSuccess path)', () => {
      // guards the IPC-payload-mutation fix: callers should spread before sort
      const original: PeerRef[] = [
        row({ peer_id: 'b', device_name: 'Zed' }),
        row({ peer_id: 'a', device_name: 'Abe' }),
      ]
      const snapshot = original.map((p) => p.peer_id)
      void [...original].toSorted(comparePeers)
      expect(original.map((p) => p.peer_id)).toEqual(snapshot)
    })
  })

  it('opens rename dialog when rename button clicked (#422)', async () => {
    mockInvokeByCommand({ get_device_id: () => mockDeviceId, list_peer_refs: () => mockPeers })
    render(<DeviceManagement />)
    await screen.findByText(mockDeviceId)

    const renameBtn = document.querySelector('.device-rename-btn') as HTMLButtonElement
    await userEvent.click(renameBtn)

    expect(screen.getByTestId('rename-dialog')).toBeInTheDocument()
  })

  it('shows loading state during rename (#435)', async () => {
    let resolveRename: () => void
    const renamePromise = new Promise<void>((resolve) => {
      resolveRename = resolve
    })

    mockInvokeByCommand({
      get_device_id: () => mockDeviceId,
      list_peer_refs: () => mockPeers,
      update_peer_name: () => renamePromise.then(() => null),
    })

    const { container } = render(<DeviceManagement />)

    await screen.findByText('peer-abc-123...')

    // Click rename to open dialog
    const renameBtns = container.querySelectorAll('.device-rename-btn')
    expect(renameBtns.length).toBeGreaterThan(0)
    await act(async () => {
      fireEvent.click(renameBtns[0] as HTMLElement)
    })

    // Click Save in the mock dialog
    const saveBtn = screen.getByTestId('rename-save')
    await act(async () => {
      fireEvent.click(saveBtn)
    })

    // The button should be disabled and show a spinner while renaming
    await waitFor(() => {
      expect(renameBtns[0] as HTMLElement).toBeDisabled()
      expect(renameBtns[0]?.querySelector('.animate-spin')).toBeTruthy()
    })

    // Resolve the rename to clean up
    await act(async () => {
      resolveRename?.()
    })

    // After completion, button should be re-enabled
    await waitFor(() => {
      expect(container.querySelector('.device-rename-btn:disabled')).toBeNull()
    })
  })

  it('shows error when rename fails (#444)', async () => {
    mockInvokeByCommand({
      get_device_id: () => mockDeviceId,
      list_peer_refs: () => [peerAbc],
      update_peer_name: () => Promise.reject(new Error('DB write failed')),
    })

    const { container } = render(<DeviceManagement />)
    await waitFor(() => {
      expect(screen.getByText('peer-abc-123...')).toBeInTheDocument()
    })

    // Click rename to open dialog
    const renameBtn = container.querySelector('.device-rename-btn') as HTMLButtonElement
    await act(async () => {
      fireEvent.click(renameBtn)
    })

    // Click Save in the mock dialog
    const saveBtn = screen.getByTestId('rename-save')
    await act(async () => {
      fireEvent.click(saveBtn)
    })

    await waitFor(() => {
      expect(screen.getByText('DB write failed')).toBeInTheDocument()
    })
  })

  it('shows error when unpair fails (#444)', async () => {
    const user = userEvent.setup()

    mockInvokeByCommand({
      get_device_id: () => mockDeviceId,
      list_peer_refs: () => [peerAbc],
      delete_peer_ref: () => Promise.reject(new Error('FK constraint')),
    })

    render(<DeviceManagement />)
    await waitFor(() => {
      expect(screen.getByText('peer-abc-123...')).toBeInTheDocument()
    })

    // Click Unpair
    const unpairBtn = screen.getByRole('button', { name: /Unpair/i })
    await user.click(unpairBtn)

    // Confirm in the dialog
    const confirmBtn = screen.getByRole('button', { name: 'Unpair' })
    await user.click(confirmBtn)

    await waitFor(() => {
      expect(screen.getByText('Failed to unpair device')).toBeInTheDocument()
    })
  })

  it('shows truncated peer_id when device_name is null (#444)', async () => {
    mockInvokeByCommand({
      get_device_id: () => mockDeviceId,
      list_peer_refs: () => [makePeerRef({ peer_id: 'ABCDEFGHIJKLMNOP' })],
    })

    render(<DeviceManagement />)
    await waitFor(() => {
      expect(screen.getByText('ABCDEFGHIJKL...')).toBeInTheDocument()
    })
  })

  // --- Peer address (manual IP entry) tests ---

  describe('peer address display (#522)', () => {
    it('shows "No address" when peer has no last_address', async () => {
      mockInvokeByCommand({
        get_device_id: () => mockDeviceId,
        list_peer_refs: () => [{ ...peerAbc, last_address: null }],
      })

      const { container } = render(<DeviceManagement />)

      await screen.findByText('peer-abc-123...')
      const addrEl = container.querySelector('.peer-address')
      expect(addrEl).toBeTruthy()
      expect(addrEl?.textContent).toContain('No address')
    })

    it('shows last_address when set on a peer', async () => {
      mockInvokeByCommand({
        get_device_id: () => mockDeviceId,
        list_peer_refs: () => [{ ...peerAbc, last_address: '192.168.1.42:9000' }],
      })

      const { container } = render(<DeviceManagement />)

      await screen.findByText('peer-abc-123...')
      const addrEl = container.querySelector('.peer-address')
      expect(addrEl?.textContent).toContain('192.168.1.42:9000')
    })

    it('renders an edit-address button with correct aria-label', async () => {
      mockInvokeByCommand({
        get_device_id: () => mockDeviceId,
        list_peer_refs: () => [{ ...peerAbc, last_address: null }],
      })

      const { container } = render(<DeviceManagement />)

      await screen.findByText('peer-abc-123...')
      const editBtn = container.querySelector('.peer-address-edit')
      expect(editBtn).toBeTruthy()
      expect(editBtn?.getAttribute('aria-label')).toBe('Edit address for peer-abc-123...')
    })

    it('calls set_peer_address when user enters an address via popover', async () => {
      mockInvokeByCommand({
        get_device_id: () => mockDeviceId,
        list_peer_refs: () => [{ ...peerAbc, last_address: null }],
        set_peer_address: () => undefined,
      })

      const { container } = render(<DeviceManagement />)

      await screen.findByText('peer-abc-123...')
      const editBtn = container.querySelector('.peer-address-edit') as HTMLButtonElement
      await userEvent.click(editBtn)

      // Popover opens — type address and click Save
      const input = await screen.findByLabelText('Address (IP:port)')
      await userEvent.type(input, '10.0.0.5:8080')
      await userEvent.click(screen.getByRole('button', { name: /Save/i }))

      await waitFor(() => {
        expect(mockedInvoke).toHaveBeenCalledWith('set_peer_address', {
          peerId: 'peer-abc-1234567890',
          address: '10.0.0.5:8080',
        })
      })
    })

    it('says where an address is set once there is a device to set it on', async () => {
      let peers: PeerRef[] = []
      mockInvokeByCommand({
        get_device_id: () => mockDeviceId,
        list_peer_refs: () => peers,
      })
      const hint = () => screen.queryByText(t('status.manualIpHint'))

      const { unmount } = render(<DeviceManagement />)
      expect(await screen.findByText(t('device.noPairedDevices'))).toBeInTheDocument()
      expect(hint()).toBeNull()
      unmount()

      peers = [makePeerRef({ peer_id: 'peer-1' })]
      render(<DeviceManagement />)
      expect(await screen.findByText(t('status.manualIpHint'))).toBeInTheDocument()
    })
  })

  // --- mDNS-disabled banner ---

  describe('events from the backend: mDNS disabled (#2506), a sync ended', () => {
    // `useMdnsStatus` (like `useRecoveryStatus`) gates both its live listener
    // and its mount-time backfill on `__TAURI_INTERNALS__` being present —
    // set it for this block so the hook actually registers/fetches.
    let hadTauriInternals: boolean

    beforeEach(() => {
      hadTauriInternals = '__TAURI_INTERNALS__' in window
      if (!hadTauriInternals) {
        Object.defineProperty(window, '__TAURI_INTERNALS__', {
          value: {},
          writable: true,
          configurable: true,
        })
      }
    })

    afterEach(() => {
      if (!hadTauriInternals) {
        delete (window as any).__TAURI_INTERNALS__
      }
    })

    it('reads the devices again once a sync ends, which "Sync now" does not wait for', async () => {
      let synced_at = Date.now() - 3 * 60 * 60 * 1000
      mockInvokeByCommand({
        get_device_id: () => mockDeviceId,
        list_peer_refs: () => [makePeerRef({ synced_at })],
        get_mdns_status: () => ({ disabled: false, reason: null }),
      })
      render(<DeviceManagement />)
      expect(await screen.findByText(/3h ago/)).toBeInTheDocument()

      synced_at = Date.now()
      act(() => mdnsListeners.get('sync:complete')?.({ payload: {} }))

      expect(await screen.findByText(/just now/)).toBeInTheDocument()
      expect(screen.queryByText(/3h ago/)).toBeNull()
    })

    it('does not show the banner when mDNS is working', async () => {
      mockInvokeByCommand({
        get_device_id: () => mockDeviceId,
        list_peer_refs: () => [],
        get_mdns_status: () => ({ disabled: false, reason: null }),
      })

      const { container } = render(<DeviceManagement />)

      await screen.findByText(mockDeviceId)
      expect(container.querySelector('[data-testid="mdns-disabled-hint"]')).toBeNull()
    })

    it('shows the banner with the reason when the mount-time backfill reports disabled', async () => {
      mockInvokeByCommand({
        get_device_id: () => mockDeviceId,
        list_peer_refs: () => [],
        get_mdns_status: () => ({ disabled: true, reason: 'multicast lock missing' }),
      })

      render(<DeviceManagement />)

      await screen.findByText(mockDeviceId)
      const hint = await screen.findByTestId('mdns-disabled-hint')
      expect(hint.textContent).toContain('multicast lock missing')
    })

    it('shows the banner when the live sync:mdns_disabled event fires', async () => {
      mockInvokeByCommand({
        get_device_id: () => mockDeviceId,
        list_peer_refs: () => [],
        get_mdns_status: () => ({ disabled: false, reason: null }),
      })

      render(<DeviceManagement />)

      await screen.findByText(mockDeviceId)
      expect(screen.queryByTestId('mdns-disabled-hint')).toBeNull()

      const handler = mdnsListeners.get('sync:mdns_disabled')
      expect(handler).toBeDefined()
      await act(async () => {
        handler?.({ payload: { reason: 'iOS sandbox blocks raw UDP' } })
      })

      const hint = await screen.findByTestId('mdns-disabled-hint')
      expect(hint.textContent).toContain('iOS sandbox blocks raw UDP')
    })
  })

  // --- internet-facing-bind banner ---

  describe('internet-facing-bind banner (#3864)', () => {
    // Same `__TAURI_INTERNALS__` gate as `useMdnsStatus`: `useBindExposure`
    // registers neither its listener nor its backfill without it.
    let hadTauriInternals: boolean

    beforeEach(() => {
      hadTauriInternals = '__TAURI_INTERNALS__' in window
      if (!hadTauriInternals) {
        Object.defineProperty(window, '__TAURI_INTERNALS__', {
          value: {},
          writable: true,
          configurable: true,
        })
      }
      // The dismissal is persisted, so it leaks between cases unless cleared.
      localStorage.removeItem(PREFERENCES.internetFacingBindAck.key)
    })

    afterEach(() => {
      localStorage.removeItem(PREFERENCES.internetFacingBindAck.key)
      if (!hadTauriInternals) {
        delete (window as any).__TAURI_INTERNALS__
      }
    })

    /**
     * The half of the pair that matters most: pinning only the "banner
     * appears" case would pass a component that renders it unconditionally,
     * which is precisely the outcome this feature must avoid — the
     * overwhelming majority of devices are on an ordinary private LAN and must
     * see nothing.
     */
    it('does not show the banner when the sync bind is not internet-facing', async () => {
      mockInvokeByCommand({
        get_device_id: () => mockDeviceId,
        list_peer_refs: () => [],
        get_bind_exposure_status: () => ({ internet_facing: null }),
      })

      const { container } = render(<DeviceManagement />)

      await screen.findByText(mockDeviceId)
      expect(container.querySelector('[data-testid="internet-facing-bind-hint"]')).toBeNull()
    })

    /**
     * The boot race in its production shape: the daemon bound (and emitted)
     * before this component existed, so the ONLY thing that can put the banner
     * on screen is the durable status the mount-time query reads.
     */
    it('shows the banner from the mount-time durable status, naming the address and port', async () => {
      mockInvokeByCommand({
        get_device_id: () => mockDeviceId,
        list_peer_refs: () => [],
        get_bind_exposure_status: () => ({
          internet_facing: { address: '192.160.160.80', port: 54321 },
        }),
      })

      render(<DeviceManagement />)

      await screen.findByText(mockDeviceId)
      const hint = await screen.findByTestId('internet-facing-bind-hint')
      expect(hint.textContent).toContain('192.160.160.80')
      expect(hint.textContent).toContain('54321')
      // The copy must say "may be reachable", never assert exposure: a router
      // handing public space to a home LAN and a real VPS are indistinguishable
      // from inside the app, and the reporting maintainer is the former.
      expect(hint.textContent).toContain('may be reachable')
    })

    it('shows the banner when the live sync:internet_facing_bind event fires', async () => {
      mockInvokeByCommand({
        get_device_id: () => mockDeviceId,
        list_peer_refs: () => [],
        get_bind_exposure_status: () => ({ internet_facing: null }),
      })

      render(<DeviceManagement />)

      await screen.findByText(mockDeviceId)
      expect(screen.queryByTestId('internet-facing-bind-hint')).toBeNull()

      const handler = mdnsListeners.get('sync:internet_facing_bind')
      expect(handler).toBeDefined()
      await act(async () => {
        handler?.({ payload: { address: '203.0.113.9', port: 41234 } })
      })

      const hint = await screen.findByTestId('internet-facing-bind-hint')
      expect(hint.textContent).toContain('203.0.113.9')
    })

    /**
     * Dismissal has to outlive the render, or it is not a dismissal — the
     * daemon re-emits on every start and the maintainer's own desktop is
     * internet-facing on every boot.
     */
    it('stays dismissed across a remount once the address is acknowledged', async () => {
      mockInvokeByCommand({
        get_device_id: () => mockDeviceId,
        list_peer_refs: () => [],
        get_bind_exposure_status: () => ({
          internet_facing: { address: '192.160.160.80', port: 54321 },
        }),
      })

      const first = render(<DeviceManagement />)
      await screen.findByTestId('internet-facing-bind-hint')
      await userEvent.click(screen.getByTestId('internet-facing-bind-dismiss'))
      await waitFor(() => {
        expect(screen.queryByTestId('internet-facing-bind-hint')).toBeNull()
      })
      first.unmount()

      render(<DeviceManagement />)
      await screen.findByText(mockDeviceId)
      // Give the backfill a turn to resolve before concluding it stayed hidden.
      await act(async () => {
        await Promise.resolve()
      })
      expect(screen.queryByTestId('internet-facing-bind-hint')).toBeNull()
    })

    /**
     * …and the dismissal is scoped to the address, not to the notice. Moving
     * onto a different public address — a new network, a DHCP change, a cloud
     * host — is new information and must warn again. A blanket "never show
     * this again" flag would silence exactly the case worth surfacing.
     */
    it('warns again when a different public address is bound after a dismissal', async () => {
      localStorage.setItem(PREFERENCES.internetFacingBindAck.key, '192.160.160.80')
      mockInvokeByCommand({
        get_device_id: () => mockDeviceId,
        list_peer_refs: () => [],
        get_bind_exposure_status: () => ({
          internet_facing: { address: '198.51.100.4', port: 41234 },
        }),
      })

      render(<DeviceManagement />)

      await screen.findByText(mockDeviceId)
      const hint = await screen.findByTestId('internet-facing-bind-hint')
      expect(hint.textContent).toContain('198.51.100.4')
    })

    it('has no a11y violations while the banner is shown', async () => {
      mockInvokeByCommand({
        get_device_id: () => mockDeviceId,
        list_peer_refs: () => [],
        get_bind_exposure_status: () => ({
          internet_facing: { address: '192.160.160.80', port: 54321 },
        }),
      })

      const { container } = render(<DeviceManagement />)

      await screen.findByTestId('internet-facing-bind-hint')
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })

  // The pencil inflates to 44×44 under `coarse:`. It must live on the
  // address line, NOT inside the device-name column, or that width comes
  // straight out of the (truncating) device name on a phone.
  it('edit address button sits on the address line, not in the name column', async () => {
    mockInvokeByCommand({
      get_device_id: () => mockDeviceId,
      list_peer_refs: () => [{ ...peerAbc, last_address: null }],
    })

    const { container } = render(<DeviceManagement />)

    await screen.findByText('peer-abc-123...')
    const editBtn = container.querySelector('.peer-address-edit')
    expect(editBtn).toBeTruthy()
    expect(editBtn?.getAttribute('data-size')).toBe('icon-xs')
    expect(editBtn?.closest('.peer-address')).toBeTruthy()

    // The address line is a sibling of the name column, not a descendant.
    const addressLine = container.querySelector('.peer-address')
    const nameEl = container.querySelector('.device-peer-name')
    expect(addressLine?.contains(nameEl as Node)).toBe(false)
    expect(nameEl?.parentElement?.contains(addressLine as Node)).toBe(false)
  })

  // Replaces the old `flex-wrap` contract: three nowrap buttons wrapping into
  // a tall stack was the bug, not the fix. Measured in a real browser, the
  // card is only ~230px wide at a 360px viewport (~196px of action area) while
  // `Sync now` + `Unpair` need 264px side by side — so they stack full-width
  // in a narrow card and become a row with it.
  it('peer action buttons stack full-width in a narrow card and become a row with it', async () => {
    mockInvokeByCommand({
      get_device_id: () => mockDeviceId,
      list_peer_refs: () => mockPeers,
    })

    const { container } = render(<DeviceManagement />)

    await screen.findByText('peer-abc-123...')
    const actions = container.querySelector('.device-peer-actions')
    expect(actions).toBeTruthy()
    expect(actions?.className).toContain('w-full')
    expect(actions?.className).toContain('flex-col')
    expect(actions?.className).toContain('@2xl:w-auto')
    expect(actions?.className).toContain('@2xl:flex-row')
    expect(actions?.className).not.toContain('flex-wrap')

    // Sync / Unpair own the full mobile width instead of overflowing the card.
    for (const sel of ['.device-sync-btn', '.device-unpair-btn']) {
      const btn = container.querySelector(sel)
      expect(btn?.parentElement).toBe(actions)
      expect(btn?.className).toContain('w-full')
      expect(btn?.className).toContain('@2xl:w-auto')
      expect(btn?.className).not.toContain('flex-1')
      // `touch-target`'s min-width:44px would replace the flex item's implicit
      // min-width:auto and let the button shrink below its nowrap label.
      expect(btn?.className).not.toContain('touch-target')
    }
  })

  // The rename pencil renames *this device*, and a full-width icon-only
  // button in a stacked action column looks wrong — it belongs on the name
  // line, right-aligned, keeping its 44px touch target.
  it('rename button sits on the name line, not in the action stack', async () => {
    mockInvokeByCommand({
      get_device_id: () => mockDeviceId,
      list_peer_refs: () => mockPeers,
    })

    const { container } = render(<DeviceManagement />)

    await screen.findByText('peer-abc-123...')
    const renameBtn = container.querySelector('.device-rename-btn')
    expect(renameBtn).toBeTruthy()
    expect(renameBtn?.closest('.device-peer-actions')).toBeNull()
    expect(renameBtn?.className).toContain('touch-target')
    expect(renameBtn?.className).toContain('shrink-0')

    // Same flex row as the device name.
    const nameEl = container.querySelector('.device-peer-name')
    expect(renameBtn?.parentElement).toBe(nameEl?.parentElement)
  })

  // Recovery-path copy must come from i18n (t()), not hardcoded
  // English literals or hand-rolled pluralization.
  describe('#2058 i18n recovery path', () => {
    it('surfaces device.loadFailed key on load failure', async () => {
      mockInvokeByCommand({
        get_device_id: () => Promise.reject(new Error('network failure')),
        list_peer_refs: () => Promise.reject(new Error('network failure')),
      })

      render(<DeviceManagement />)

      // t('device.loadFailed') === 'Failed to load device info'
      expect(await screen.findByText('Failed to load device info')).toBeInTheDocument()
    })

    it('keeps a failed load and its Retry on screen until a read succeeds', async () => {
      vi.useFakeTimers()
      try {
        mockInvokeByCommand({
          get_device_id: () => Promise.reject(new Error('locked')),
          list_peer_refs: () => Promise.reject(new Error('locked')),
        })
        render(<DeviceManagement />)
        await act(() => vi.advanceTimersByTimeAsync(11_000))
        expect(screen.getByRole('alert')).toHaveTextContent('Failed to load device info')
        expect(screen.queryByRole('button', { name: 'Dismiss error' })).not.toBeInTheDocument()

        mockInvokeByCommand({ get_device_id: () => mockDeviceId, list_peer_refs: () => [peerAbc] })
        fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
        await act(() => vi.advanceTimersByTimeAsync(0))
        expect(screen.queryByText('Failed to load device info')).not.toBeInTheDocument()
        expect(screen.getByText('peer-abc-123...')).toBeInTheDocument()
      } finally {
        vi.useRealTimers()
      }
    })

    it('Pair again on a device that unpaired opens the pairing dialog', async () => {
      const user = userEvent.setup()
      mockInvokeByCommand({
        get_device_id: () => mockDeviceId,
        list_peer_refs: () => [{ ...peerAbc, unpaired_by_peer_at_ms: 1 }],
      })
      render(<DeviceManagement />)

      await user.click(await screen.findByRole('button', { name: /^Pair again with/ }))
      expect(screen.getByTestId('pairing-dialog')).toBeInTheDocument()
    })

    it('surfaces device.unpairFailed key on unpair failure', async () => {
      const user = userEvent.setup()
      mockInvokeByCommand({
        get_device_id: () => mockDeviceId,
        list_peer_refs: () => [peerAbc],
        delete_peer_ref: () => Promise.reject(new Error('FK constraint')),
      })

      render(<DeviceManagement />)
      await screen.findByText('peer-abc-123...')

      await user.click(screen.getByRole('button', { name: /Unpair/i }))
      await user.click(screen.getByRole('button', { name: 'Unpair' }))

      // t('device.unpairFailed') === 'Failed to unpair device'
      await waitFor(() => {
        expect(screen.getByText('Failed to unpair device')).toBeInTheDocument()
      })
    })

    it('surfaces device.syncTimedOut key (friendly timeout copy) on timeout', async () => {
      const user = userEvent.setup()
      mockInvokeByCommand({
        get_device_id: () => mockDeviceId,
        list_peer_refs: () => mockPeers,
        start_sync: () => Promise.reject(new Error('Sync timed out')),
        cancel_sync: () => null,
      })

      render(<DeviceManagement />)
      await screen.findByText('peer-abc-123...')

      const syncBtns = screen.getAllByRole('button', { name: /Sync now/i })
      await user.click(syncBtns[0] as HTMLElement)

      // t('device.syncTimedOut')
      await waitFor(() => {
        expect(
          screen.getByText('Sync took too long — check your connection and try again'),
        ).toBeInTheDocument()
      })
    })

    it('surfaces device.syncFailedForList (interpolated) when Sync all has failures', async () => {
      mockInvokeByCommand({
        get_device_id: () => mockDeviceId,
        list_peer_refs: () => mockPeers,
        start_sync: (args) => {
          const peerId = args['peerId'] as string
          if (peerId === 'peer-abc-1234567890') {
            return Promise.reject(new Error('Connection refused'))
          }
          return {
            state: 'completed',
            local_device_id: mockDeviceId,
            remote_device_id: peerId,
            ops_received: 0,
            ops_sent: 0,
          }
        },
      })

      const { container } = render(<DeviceManagement />)
      await waitFor(() => {
        expect(container.querySelector('.device-sync-all-btn')).toBeTruthy()
      })

      await userEvent.click(container.querySelector('.device-sync-all-btn') as HTMLButtonElement)

      // t('device.syncFailedForList', { devices }) -> 'Sync failed for: …'
      await waitFor(() => {
        expect(screen.getAllByText(/^Sync failed for: /).length).toBeGreaterThan(0)
      })
    })

    it('renders the reset-count badge via the device.resetCount plural key', async () => {
      // mockPeers[1] has reset_count: 1 -> _one form, no trailing "s"
      mockInvokeByCommand({
        get_device_id: () => mockDeviceId,
        list_peer_refs: () => mockPeers,
      })

      render(<DeviceManagement />)

      // _one form: '1 reset' (singular), not '1 resets'
      expect(await screen.findByText('1 reset')).toBeInTheDocument()
      expect(screen.queryByText('1 resets')).not.toBeInTheDocument()
    })
  })
})
