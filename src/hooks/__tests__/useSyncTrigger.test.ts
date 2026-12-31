import { act, renderHook } from '@testing-library/react'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('sonner', () => {
  const fn = vi.fn() as ReturnType<typeof vi.fn> & {
    error: ReturnType<typeof vi.fn>
    success: ReturnType<typeof vi.fn>
    info: ReturnType<typeof vi.fn>
  }
  fn.error = vi.fn()
  fn.success = vi.fn()
  fn.info = vi.fn()
  return { toast: fn }
})

const mockListPeerRefs = vi.fn()

// `listPeerRefs` is a direct `commands.*` call; mock the generated binding's
// OK-envelope shape so the real `unwrap` at the call site still runs.
vi.mock('@/lib/bindings', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/bindings')>()
  return {
    ...actual,
    commands: {
      ...actual.commands,
      listPeerRefs: (...args: unknown[]) =>
        mockListPeerRefs(...args).then((data: unknown) => ({ status: 'ok', data })),
    },
  }
})

// `startSync` still has real logic (Channel plumbing) and lives in
// `@/lib/ipc-helpers`.
vi.mock('@/lib/ipc-helpers', () => ({
  startSync: vi.fn(),
}))

vi.mock('@/lib/announcer', () => ({
  announce: vi.fn(),
}))

import { pressedSyncPeers } from '@/hooks/useSyncEvents'
import { mapPeerRefToInfo, useSyncTrigger } from '@/hooks/useSyncTrigger'
import { announce } from '@/lib/announcer'
import type { PeerRef, SyncProgressUpdate, SyncSessionInfo } from '@/lib/bindings'
import { startSync } from '@/lib/ipc-helpers'
import { useSyncStore } from '@/stores/sync'

/**
 * Drive a `visibilitychange` event with the given visibility state.
 * jsdom doesn't flip `document.visibilityState` itself, so we stub the
 * getter before dispatching the event the handler listens for.
 */
function setVisibility(state: 'visible' | 'hidden'): void {
  Object.defineProperty(document, 'visibilityState', {
    value: state,
    configurable: true,
  })
  Object.defineProperty(document, 'hidden', {
    value: state === 'hidden',
    configurable: true,
  })
  document.dispatchEvent(new Event('visibilitychange'))
}

/** Build a `PeerRef` with sensible defaults for tests. */
function makePeerRow(overrides: Partial<PeerRef> = {}): PeerRef {
  return {
    peer_id: 'PEER1',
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
    ...overrides,
  }
}

const mockStartSync = vi.mocked(startSync)

/** A `startSync` whose session completes on the channel it was handed. */
const finishedSession: typeof startSync = async (peerId, onProgress) => {
  onProgress?.({
    kind: 'sync',
    state: 'complete',
    remote_device_id: peerId,
    ops_received: 0,
    ops_sent: 0,
  })
  return {
    state: 'queued',
    local_device_id: 'LOCAL',
    remote_device_id: peerId,
    ops_received: 0,
    ops_sent: 0,
  }
}
const mockedAnnounce = vi.mocked(announce)

describe('useSyncTrigger', () => {
  const originalOnLine = navigator.onLine

  beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    mockListPeerRefs.mockResolvedValue([])
    mockStartSync.mockResolvedValue({
      state: 'complete',
      local_device_id: 'LOCAL',
      remote_device_id: 'REMOTE',
      ops_received: 0,
      ops_sent: 0,
    })
    // Start each test from a known-visible page so visibility transitions
    // are unambiguous.
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
    Object.defineProperty(document, 'hidden', { value: false, configurable: true })
    useSyncStore.getState().reset()
    // The pressed-peer set is module-scoped, so it outlives a test.
    pressedSyncPeers.clear()
  })

  afterEach(() => {
    vi.clearAllTimers()
    vi.useRealTimers()
    vi.restoreAllMocks()
    Object.defineProperty(navigator, 'onLine', { value: originalOnLine, configurable: true })
  })

  it('starts not syncing', () => {
    const { result } = renderHook(() => useSyncTrigger())
    expect(result.current.syncing).toBe(false)
  })

  it('triggers sync on mount after delay', async () => {
    mockListPeerRefs.mockResolvedValue([
      {
        peer_id: 'PEER1',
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
      },
    ])

    renderHook(() => useSyncTrigger())

    // listPeerRefs should not be called before the 2s delay
    expect(mockListPeerRefs).not.toHaveBeenCalled()

    // Advance past the 2s initial delay and flush async
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_100)
    })

    expect(mockListPeerRefs).toHaveBeenCalled()
    // A progress callback streams backend state into the sync store; a
    // scheduled run leaves the peer's backoff alone.
    expect(mockStartSync).toHaveBeenCalledWith('PEER1', expect.any(Function), false)
  })

  it('syncAll can be called manually', async () => {
    mockListPeerRefs.mockResolvedValue([
      {
        peer_id: 'PEER1',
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
      },
    ])

    const { result } = renderHook(() => useSyncTrigger())

    await act(async () => {
      await result.current.syncAll()
    })

    // A progress callback streams backend state into the sync store; a
    // scheduled run leaves the peer's backoff alone.
    expect(mockStartSync).toHaveBeenCalledWith('PEER1', expect.any(Function), false)
  })

  it('records the progress under the peer it synced', async () => {
    mockListPeerRefs.mockResolvedValue([
      {
        peer_id: 'PEER_FILES',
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
      },
    ])

    // Capture the onProgress callback the hook hands to startSync, then
    // drive it through a realistic Sync→Files→complete sequence and
    // assert the store reflects each tick.
    let capturedOnProgress: Parameters<typeof startSync>[1] | undefined
    mockStartSync.mockImplementation(async (_peerId, onProgress) => {
      capturedOnProgress = onProgress
      return {
        state: 'complete',
        local_device_id: 'L',
        remote_device_id: 'R',
        ops_received: 0,
        ops_sent: 0,
      }
    })

    const { result } = renderHook(() => useSyncTrigger())
    // Kick off sync but don't await yet — we want to drive progress
    // events while it's mid-flight.
    const pending = act(async () => {
      await result.current.syncAll()
    })

    // Wait one microtask so the implementation has captured the callback.
    await act(async () => {
      await Promise.resolve()
    })
    expect(capturedOnProgress).toBeDefined()

    // Tier 2 — receiving phase mid-stream.
    act(() => {
      capturedOnProgress?.({
        kind: 'files',
        phase: 'receiving',
        remote_device_id: 'R',
        files_done: 0,
        files_total: 2,
        bytes_done: 5_000_000,
        bytes_total: 12_000_000,
      })
    })
    expect(useSyncStore.getState().peerProgress).toEqual({
      PEER_FILES: {
        phase: 'receiving',
        filesDone: 0,
        filesTotal: 2,
        bytesDone: 5_000_000,
        bytesTotal: 12_000_000,
      },
    })

    // Tier 2 — terminal complete tick clears the file affordance.
    act(() => {
      capturedOnProgress?.({
        kind: 'files',
        phase: 'complete',
        remote_device_id: 'R',
        files_done: 2,
        files_total: 2,
        bytes_done: 12_000_000,
        bytes_total: 12_000_000,
      })
    })
    expect(useSyncStore.getState().peerProgress).toEqual({})

    await pending
  })

  // A session's terminal `error` on the channel follows the `sync:error`
  // event of the same outcome (`ChannelEventSink` sends the event first), which set
  // the store to `error` for a failure and `idle` for a cancel. It must not undo
  // that; it only ends a `syncing` that no event ended, a failure whose report was
  // suppressed.
  describe("a session's terminal error", () => {
    const progress = (state: string): SyncProgressUpdate => ({
      kind: 'sync',
      state,
      remote_device_id: 'PEER_END',
      ops_received: 0,
      ops_sent: 0,
    })

    /** Run `syncAll` against one peer and hand back the channel callback it opened. */
    async function openSession(): Promise<NonNullable<Parameters<typeof startSync>[1]>> {
      mockListPeerRefs.mockResolvedValue([makePeerRow({ peer_id: 'PEER_END' })])
      let onProgress: Parameters<typeof startSync>[1]
      mockStartSync.mockImplementation(async (_peerId, callback) => {
        onProgress = callback
        return {
          state: 'complete',
          local_device_id: 'L',
          remote_device_id: 'R',
          ops_received: 0,
          ops_sent: 0,
        }
      })
      const { result } = renderHook(() => useSyncTrigger())
      await act(async () => {
        await result.current.syncAll()
      })
      if (onProgress === undefined) throw new Error('syncAll never opened a session')
      return onProgress
    }

    it('keeps the error a failure reported with it', async () => {
      const onProgress = await openSession()
      act(() => onProgress(progress('connecting')))
      expect(useSyncStore.getState().state).toBe('syncing')

      // What `useSyncEvents` does with the failure's `sync:error`.
      act(() => useSyncStore.getState().setState('error', 'Connection timed out'))
      act(() => onProgress(progress('error')))

      expect(useSyncStore.getState().state).toBe('error')
      expect(useSyncStore.getState().error).toBe('Connection timed out')
    })

    it('ends a sync whose failure was not reported again', async () => {
      const onProgress = await openSession()
      act(() => onProgress(progress('connecting')))
      expect(useSyncStore.getState().state).toBe('syncing')

      act(() => onProgress(progress('error')))

      expect(useSyncStore.getState().state).toBe('idle')
    })

    it('settles on the error the device still has when a repeat was not reported', async () => {
      const onProgress = await openSession()
      act(() => useSyncStore.getState().setState('error', 'Connection timed out', 'PEER_END'))
      act(() => onProgress(progress('connecting')))
      expect(useSyncStore.getState().state).toBe('syncing')

      act(() => onProgress(progress('error')))

      expect(useSyncStore.getState()).toMatchObject({
        state: 'error',
        error: 'Connection timed out',
        errorPeerId: 'PEER_END',
      })
    })
  })

  // `start_sync` resolves once the daemon is woken, before any session
  // ran: with the peer switched off it still resolves. The answer to a press of
  // Sync is the session's terminal update on the channel it opened.
  describe('a pressed Sync answers with the session it started (#6551)', () => {
    const terminal = (
      state: 'complete' | 'error' | 'in_progress' | 'not_found',
    ): SyncProgressUpdate => ({
      kind: 'sync',
      state,
      remote_device_id: 'PEER_PRESS_123',
      ops_received: 0,
      ops_sent: 0,
    })

    /** Press Sync against one peer; the command resolves at once, as the backend's does. */
    async function pressSync() {
      mockListPeerRefs.mockResolvedValue([
        makePeerRow({ peer_id: 'PEER_PRESS_123', remote_device_name: 'Pixel 8' }),
      ])
      let onProgress: Parameters<typeof startSync>[1]
      mockStartSync.mockImplementation(async (_peerId, callback) => {
        onProgress = callback
        return {
          state: 'queued',
          local_device_id: 'L',
          remote_device_id: 'PEER_PRESS_123',
          ops_received: 0,
          ops_sent: 0,
        }
      })
      const { result } = renderHook(() => useSyncTrigger())
      let run: Promise<void> | undefined
      act(() => {
        run = result.current.syncAll({ userInitiated: true })
      })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      if (onProgress === undefined) throw new Error('syncAll never opened a session')
      return { result, run, send: onProgress }
    }

    it('says nothing succeeded while no session has finished, and reports the timeout', async () => {
      const { result, run } = await pressSync()
      expect(toast.success).not.toHaveBeenCalled()
      expect(result.current.syncing).toBe(true)

      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_100)
        await run
      })

      expect(toast.success).not.toHaveBeenCalled()
      expect(toast.error).toHaveBeenCalledWith(
        'Sync with Pixel 8 failed',
        expect.objectContaining({ id: 'sync-peer-error:PEER_PRESS_123' }),
      )
      expect(useSyncStore.getState().state).toBe('idle')
      expect(result.current.syncing).toBe(false)
    })

    it('says "Sync complete" once when the session completes', async () => {
      const { run, send } = await pressSync()
      await act(async () => {
        send(terminal('complete'))
        await run
      })

      expect(toast.success).toHaveBeenCalledTimes(1)
      expect(toast.success).toHaveBeenCalledWith('Sync complete')
      expect(toast.error).not.toHaveBeenCalled()
    })

    // What lets `useSyncEvents` toast this session's `sync:error`.
    it('holds the peer as pressed until its session ends (#6870)', async () => {
      const { run, send } = await pressSync()
      expect([...pressedSyncPeers]).toEqual(['PEER_PRESS_123'])

      await act(async () => {
        send(terminal('complete'))
        await run
      })

      expect([...pressedSyncPeers]).toEqual([])
    })

    it("asks the backend to dial through the peer's backoff (#6523)", async () => {
      await pressSync()
      expect(mockStartSync).toHaveBeenCalledWith('PEER_PRESS_123', expect.any(Function), true)
    })

    it('shows the error when the session fails with no report of its own', async () => {
      const { run, send } = await pressSync()
      await act(async () => {
        send(terminal('error'))
        await run
      })

      expect(toast.success).not.toHaveBeenCalled()
      expect(toast.error).toHaveBeenCalledWith(
        'Sync with Pixel 8 failed',
        expect.objectContaining({ id: 'sync-peer-error:PEER_PRESS_123' }),
      )
    })

    // One `start_sync` wakes a round with every paired peer: a second peer asked
    // only after the first session ended would find its own session running.
    it('asks for every peer before waiting for any session', async () => {
      mockListPeerRefs.mockResolvedValue([
        makePeerRow({ peer_id: 'PEER_A' }),
        makePeerRow({ peer_id: 'PEER_B' }),
      ])
      const sends = new Map<string, NonNullable<Parameters<typeof startSync>[1]>>()
      mockStartSync.mockImplementation(async (peerId, callback) => {
        if (callback) sends.set(peerId, callback)
        return {
          state: 'queued',
          local_device_id: 'L',
          remote_device_id: peerId,
          ops_received: 0,
          ops_sent: 0,
        }
      })
      const { result } = renderHook(() => useSyncTrigger())
      let run: Promise<void> | undefined
      act(() => {
        run = result.current.syncAll({ userInitiated: true })
      })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })

      expect([...sends.keys()]).toEqual(['PEER_A', 'PEER_B'])
      await act(async () => {
        for (const [peerId, send] of sends)
          send({ ...terminal('complete'), remote_device_id: peerId })
        await run
      })
      expect(toast.success).toHaveBeenCalledTimes(1)
      expect(toast.error).not.toHaveBeenCalled()
    })

    // The other device's session took the peer after `start_sync` answered
    // `queued`, so the daemon skipped this press's dial and says so on its channel.
    it('answers a queued press whose dial found the peer already syncing, and not as a failure', async () => {
      const { result, run, send } = await pressSync()
      act(() => {
        send({
          kind: 'sync',
          state: 'streaming_ops',
          remote_device_id: 'PEER_PRESS_123',
          ops_received: 5,
          ops_sent: 2,
        })
        send(terminal('in_progress'))
      })
      // The answer ends this press and says nothing about the sync that is running.
      expect(useSyncStore.getState()).toMatchObject({ state: 'syncing' })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })

      expect(toast.info).toHaveBeenCalledWith(
        'Already syncing with Pixel 8',
        expect.objectContaining({ id: 'sync-peer-busy:PEER_PRESS_123' }),
      )
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_100)
        await run
      })
      expect(toast.error).not.toHaveBeenCalled()
      // The running session has not finished, so nothing says it has.
      expect(toast.success).not.toHaveBeenCalled()
      expect(useSyncStore.getState().state).toBe('idle')
      expect(result.current.syncing).toBe(false)
      expect([...pressedSyncPeers]).toEqual([])
    })

    it('says by name that a peer the daemon did not find is not on this network, and stops waiting (#7629)', async () => {
      const { result, run, send } = await pressSync()
      await act(async () => {
        send(terminal('not_found'))
        await run
      })

      expect(toast.info).toHaveBeenCalledExactlyOnceWith(
        'Pixel 8 was not found on this network',
        expect.objectContaining({ id: 'sync-peer-away:PEER_PRESS_123' }),
      )
      expect(toast.error).not.toHaveBeenCalled()
      expect(toast.success).not.toHaveBeenCalled()
      expect(result.current.syncing).toBe(false)
      expect(useSyncStore.getState()).toMatchObject({
        state: 'waiting',
        waitingFor: 'PEER_PRESS_123',
      })
    })

    it('says nothing of a peer not found once a resume superseded the press', async () => {
      const { run, send } = await pressSync()
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'))
      })
      await act(async () => {
        send(terminal('not_found'))
        await run
      })

      expect(toast.info).not.toHaveBeenCalled()
    })

    it('leaves a failure `sync:error` already reported, and a cancel, to that event', async () => {
      const { run, send } = await pressSync()
      // What `useSyncEvents` does with the failure's `sync:error`, which arrives first.
      act(() => useSyncStore.getState().setState('error', 'Connection timed out'))
      await act(async () => {
        send(terminal('error'))
        await run
      })

      expect(toast.success).not.toHaveBeenCalled()
      expect(toast.error).not.toHaveBeenCalled()
      expect(useSyncStore.getState().error).toBe('Connection timed out')
    })

    // The daemon is mid-session with the peer: `start_sync` queued nothing
    // and opened no channel, so no terminal update will come for this press.
    it('answers a press on a peer already syncing at once, and not as a failure (#7457)', async () => {
      mockListPeerRefs.mockResolvedValue([
        makePeerRow({ peer_id: 'PEER_BUSY', remote_device_name: 'Pixel 8' }),
      ])
      mockStartSync.mockResolvedValue({
        state: 'in_progress',
        local_device_id: 'L',
        remote_device_id: 'PEER_BUSY',
        ops_received: 0,
        ops_sent: 0,
      })
      const { result } = renderHook(() => useSyncTrigger())
      let run: Promise<void> | undefined
      act(() => {
        run = result.current.syncAll({ userInitiated: true })
      })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })

      expect(result.current.syncing).toBe(false)
      expect(toast.info).toHaveBeenCalledWith(
        'Already syncing with Pixel 8',
        expect.objectContaining({ id: 'sync-peer-busy:PEER_BUSY' }),
      )
      expect([...pressedSyncPeers]).toEqual([])
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_100)
        await run
      })
      expect(toast.error).not.toHaveBeenCalled()
      // The running session has not finished, so nothing says it has.
      expect(toast.success).not.toHaveBeenCalled()
    })
  })

  // The scheduled tick does not wait for its session, so its resolved
  // command says nothing about one: the store is the daemon's events' to write.
  it('leaves the sync state alone when a scheduled tick only queued a session', async () => {
    mockListPeerRefs.mockResolvedValue([makePeerRow()])
    useSyncStore.getState().setState('error', 'Connection timed out')
    const { result } = renderHook(() => useSyncTrigger())

    await act(async () => {
      await result.current.syncAll()
    })

    expect(useSyncStore.getState().state).toBe('error')
    expect(useSyncStore.getState().error).toBe('Connection timed out')
  })

  it('tells nobody that a scheduled tick did not find a peer; the status waits for it (#7629)', async () => {
    mockListPeerRefs.mockResolvedValue([makePeerRow({ peer_id: 'PEER_AWAY' })])
    const { result } = renderHook(() => useSyncTrigger())
    await act(async () => {
      await result.current.syncAll()
    })

    act(() => {
      mockStartSync.mock.lastCall?.[1]?.({
        kind: 'sync',
        state: 'not_found',
        remote_device_id: 'PEER_AWAY',
        ops_received: 0,
        ops_sent: 0,
      })
    })

    expect(toast.info).not.toHaveBeenCalled()
    expect(useSyncStore.getState()).toMatchObject({ state: 'waiting', waitingFor: 'PEER_AWAY' })
  })

  it('drops an `offline` the network has come back from on a scheduled tick', async () => {
    mockListPeerRefs.mockResolvedValue([makePeerRow()])
    useSyncStore.getState().setState('offline')
    const { result } = renderHook(() => useSyncTrigger())

    await act(async () => {
      await result.current.syncAll()
    })

    expect(useSyncStore.getState().state).toBe('idle')
  })

  it('silently skips sync when peer list is empty', async () => {
    mockListPeerRefs.mockResolvedValue([])

    const { result } = renderHook(() => useSyncTrigger())

    await act(async () => {
      await result.current.syncAll()
    })

    expect(mockStartSync).not.toHaveBeenCalled()
    expect(toast.error).not.toHaveBeenCalled()
    expect(toast.success).not.toHaveBeenCalled()
    expect(toast.info).not.toHaveBeenCalled()
    expect(useSyncStore.getState().state).toBe('idle')
  })

  it('handles sync errors gracefully', async () => {
    mockListPeerRefs.mockResolvedValue([
      {
        peer_id: 'PEER1',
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
      },
    ])
    mockStartSync.mockRejectedValue(new Error('connection failed'))

    const { result } = renderHook(() => useSyncTrigger())

    await act(async () => {
      await result.current.syncAll()
    })

    // Should not throw — errors are caught
    expect(result.current.syncing).toBe(false)
  })

  it('prevents concurrent sync runs', async () => {
    let resolveSync: (() => void) | undefined
    mockListPeerRefs.mockResolvedValue([
      {
        peer_id: 'PEER1',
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
      },
    ])
    mockStartSync.mockImplementation(
      () =>
        new Promise<SyncSessionInfo>((resolve) => {
          resolveSync = () =>
            resolve({
              state: 'complete',
              local_device_id: 'L',
              remote_device_id: 'R',
              ops_received: 0,
              ops_sent: 0,
            })
        }),
    )

    const { result } = renderHook(() => useSyncTrigger())

    // Start the first sync but do NOT settle it — the whole point is to hold it
    // inside its critical section while the second call is attempted. Its
    // promise is kept so the test can settle it before finishing.
    let firstSync: Promise<void> | undefined
    act(() => {
      firstSync = result.current.syncAll()
    })

    // Wait a tick for the first syncAll to enter the critical section
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })

    // Try second sync while first is in progress — should be a no-op
    await act(async () => {
      await result.current.syncAll()
    })

    // Only one startSync call
    expect(mockStartSync).toHaveBeenCalledTimes(1)

    // Resolve the first and wait for it to unwind, so the run is finished
    // before the test tears the hook down.
    await act(async () => {
      resolveSync?.()
      await firstSync
    })
  })

  it('shows toast.success when all peers sync successfully', async () => {
    mockListPeerRefs.mockResolvedValue([
      {
        peer_id: 'PEER1',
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
      },
    ])

    mockStartSync.mockImplementation(finishedSession)
    const { result } = renderHook(() => useSyncTrigger())

    await act(async () => {
      await result.current.syncAll({ userInitiated: true })
    })

    expect(toast.success).toHaveBeenCalledWith('Sync complete')
    expect(toast.error).not.toHaveBeenCalled()
  })

  // The same successful run, reached the way the hook itself reaches it
  // every 60 s. A tick that succeeded answers a question nobody asked; the
  // sidebar's Sync row and "last synced" already say it happened. Before this,
  // a user with an idle pair got "Sync complete" once a minute, forever, on top
  // of the "Synced 2 changes from device" the backend was feeding them.
  it('is silent on a successful scheduled tick (#4305)', async () => {
    mockListPeerRefs.mockResolvedValue([
      {
        peer_id: 'PEER1',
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
      },
    ])

    const { result } = renderHook(() => useSyncTrigger())

    for (let tick = 0; tick < 5; tick++) {
      await act(async () => {
        await result.current.syncAll()
      })
    }

    expect(toast.success).not.toHaveBeenCalled()
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('shows toast.error for per-peer sync failure', async () => {
    mockListPeerRefs.mockResolvedValue([
      {
        peer_id: 'PEER_FAIL_12345',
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
      },
    ])
    mockStartSync.mockRejectedValue(new Error('connection refused'))

    const { result } = renderHook(() => useSyncTrigger())

    await act(async () => {
      await result.current.syncAll({ userInitiated: true })
    })

    // A peer with no name is named by its id, as the device list does.
    expect(toast.error).toHaveBeenCalledWith(
      'Sync with PEER_FAIL_12... failed',
      expect.objectContaining({
        duration: 5000,
        // Per-peer dedup id keyed by the full peer id — different peers
        // surface their own toast, repeated failures from the same peer
        // collapse into one.
        id: 'sync-peer-error:PEER_FAIL_12345',
        action: expect.objectContaining({
          label: 'Retry sync',
          onClick: expect.any(Function),
        }),
      }),
    )
  })

  // A scheduled tick answers no one; the Sync button shows its failure.
  it('raises no toast when a scheduled tick fails, and answers every press that does', async () => {
    mockListPeerRefs.mockResolvedValue([makePeerRow({ peer_id: 'PEER_DOWN_98765' })])
    mockStartSync.mockRejectedValue(new Error('connection refused'))

    const { result } = renderHook(() => useSyncTrigger())

    for (let tick = 0; tick < 3; tick++) {
      await act(async () => {
        await result.current.syncAll()
      })
    }
    expect(mockStartSync).toHaveBeenCalledTimes(3)
    expect(toast.error).not.toHaveBeenCalled()

    for (let press = 0; press < 2; press++) {
      await act(async () => {
        await result.current.syncAll({ userInitiated: true })
      })
    }
    expect(toast.error).toHaveBeenCalledTimes(2)
  })

  // Retry action on transient per-peer sync failure
  it('per-peer sync failure toast carries a Retry action that re-runs startSync', async () => {
    mockListPeerRefs.mockResolvedValue([
      {
        peer_id: 'PEER_RETRY_999',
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
      },
    ])
    mockStartSync.mockRejectedValue(new Error('connection refused'))

    const { result } = renderHook(() => useSyncTrigger())

    await act(async () => {
      await result.current.syncAll({ userInitiated: true })
    })

    // Initial failure: startSync called once for the peer.
    expect(mockStartSync).toHaveBeenCalledTimes(1)
    expect(mockStartSync).toHaveBeenCalledWith('PEER_RETRY_999', expect.any(Function), true)

    // Toast.error received the action with onClick.
    const errorCall = vi.mocked(toast.error).mock.calls[0]
    expect(errorCall).toBeDefined()
    const opts = errorCall?.[1] as { action?: { onClick: () => void } } | undefined
    expect(opts?.action?.onClick).toBeInstanceOf(Function)

    // Click Retry → triggers a fresh sync attempt for the SAME peer.
    await act(async () => {
      opts?.action?.onClick()
      await Promise.resolve()
    })

    expect(mockStartSync).toHaveBeenCalledTimes(2)
    // The click is a press: it dials the peer through its backoff.
    expect(mockStartSync).toHaveBeenLastCalledWith('PEER_RETRY_999', expect.any(Function), true)
  })

  it('shows toast.error when listPeerRefs fails on a press', async () => {
    mockListPeerRefs.mockRejectedValue(new Error('DB error'))

    const { result } = renderHook(() => useSyncTrigger())

    await act(async () => {
      await result.current.syncAll({ userInitiated: true })
    })

    expect(toast.error).toHaveBeenCalledWith(
      'Sync failed',
      expect.objectContaining({ id: 'sync-error' }),
    )
  })

  it('triggers periodic resync every 60 seconds (#446)', async () => {
    mockListPeerRefs.mockResolvedValue([
      {
        peer_id: 'PEER1',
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
      },
    ])

    renderHook(() => useSyncTrigger())

    // Advance past initial 2s delay
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_100)
    })
    expect(mockStartSync).toHaveBeenCalledTimes(1)

    // Advance to first periodic resync (60s)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000)
    })
    expect(mockStartSync).toHaveBeenCalledTimes(2)
  })

  it('clears timers on unmount (#446)', async () => {
    mockListPeerRefs.mockResolvedValue([
      {
        peer_id: 'PEER1',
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
      },
    ])

    const { unmount } = renderHook(() => useSyncTrigger())

    unmount()

    // Advance past initial delay — should NOT trigger sync
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000)
    })

    expect(mockStartSync).not.toHaveBeenCalled()
  })

  it('sets sync store to error state on listPeerRefs failure (#446)', async () => {
    mockListPeerRefs.mockRejectedValue(new Error('DB error'))

    const { result } = renderHook(() => useSyncTrigger())

    await act(async () => {
      await result.current.syncAll()
    })

    const state = useSyncStore.getState()
    expect(state.state).toBe('error')
    expect(state.error).toBe('Sync failed')
    // A scheduled run's failure is the Sync button's to show.
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('doubles resync interval on sync failure (#418)', async () => {
    mockListPeerRefs.mockResolvedValue([
      {
        peer_id: 'PEER1',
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
      },
    ])
    mockStartSync.mockRejectedValue(new Error('fail'))

    renderHook(() => useSyncTrigger())

    // Initial sync at 2s
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_100)
    })
    expect(mockStartSync).toHaveBeenCalledTimes(1)

    // Next sync should be at 120s (doubled from 60s)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000)
    })
    expect(mockStartSync).toHaveBeenCalledTimes(1) // still 1 — hasn't fired yet

    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_100)
    })
    expect(mockStartSync).toHaveBeenCalledTimes(2) // now at ~122s total
  })

  // A scheduled call for a peer the backend is backing off from dials
  // nothing and resolves with state `backoff`: the peer is waiting, not failing.
  it('treats a scheduled tick answered with backoff as no failure (#6523)', async () => {
    mockListPeerRefs.mockResolvedValue([makePeerRow({ peer_id: 'PEER_WAITING_1' })])
    mockStartSync.mockResolvedValue({
      state: 'backoff',
      local_device_id: 'L',
      remote_device_id: 'PEER_WAITING_1',
      ops_received: 0,
      ops_sent: 0,
    })

    renderHook(() => useSyncTrigger())

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_100)
    })
    expect(mockStartSync).toHaveBeenCalledTimes(1)
    expect(toast.error).not.toHaveBeenCalled()
    expect(useSyncStore.getState().state).toBe('idle')

    // Not counted as a failure: the next tick comes at the base 60 s, not 120 s.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_100)
    })
    expect(mockStartSync).toHaveBeenCalledTimes(2)
  })

  it('resets resync interval on success after failure (#418)', async () => {
    mockListPeerRefs.mockResolvedValue([
      {
        peer_id: 'PEER1',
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
      },
    ])
    // First sync fails
    mockStartSync.mockRejectedValueOnce(new Error('fail'))
    // Second sync succeeds
    mockStartSync.mockResolvedValue({
      state: 'complete',
      local_device_id: 'L',
      remote_device_id: 'R',
      ops_received: 0,
      ops_sent: 0,
    })

    renderHook(() => useSyncTrigger())

    // Initial sync at 2s (fails, interval doubles to 120s)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_100)
    })
    expect(mockStartSync).toHaveBeenCalledTimes(1)

    // Second sync at 120s (succeeds, interval resets to 60s)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(120_100)
    })
    expect(mockStartSync).toHaveBeenCalledTimes(2)

    // Third sync should be at 60s (reset interval)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_100)
    })
    expect(mockStartSync).toHaveBeenCalledTimes(3)
  })

  it('skips sync when navigator is offline (#429)', async () => {
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true })

    mockListPeerRefs.mockResolvedValue([
      {
        peer_id: 'PEER1',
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
      },
    ])

    const { result } = renderHook(() => useSyncTrigger())

    await act(async () => {
      await result.current.syncAll()
    })

    expect(mockListPeerRefs).not.toHaveBeenCalled()
    expect(mockStartSync).not.toHaveBeenCalled()
  })

  it('sets offline state when navigator.onLine is false (#667)', async () => {
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true })

    const { result } = renderHook(() => useSyncTrigger())

    await act(async () => {
      await result.current.syncAll()
    })

    const state = useSyncStore.getState()
    expect(state.state).toBe('offline')
  })

  it('triggers sync when online event fires (#667)', async () => {
    mockListPeerRefs.mockResolvedValue([
      {
        peer_id: 'PEER1',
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
      },
    ])

    renderHook(() => useSyncTrigger())

    // Fire the online event
    await act(async () => {
      window.dispatchEvent(new Event('online'))
    })

    expect(mockListPeerRefs).toHaveBeenCalled()
    // A progress callback streams backend state into the sync store; a
    // scheduled run leaves the peer's backoff alone.
    expect(mockStartSync).toHaveBeenCalledWith('PEER1', expect.any(Function), false)
  })

  // The Sync button says the network is back; a toast does not.
  it('drops `offline` without a toast when the network comes back', async () => {
    useSyncStore.getState().setState('offline')
    mockListPeerRefs.mockResolvedValue([makePeerRow()])

    renderHook(() => useSyncTrigger())

    await act(async () => {
      window.dispatchEvent(new Event('online'))
    })

    expect(useSyncStore.getState().state).toBe('idle')
    expect(toast.info).not.toHaveBeenCalled()
  })

  // Screen-reader announcements paired with sync toast feedback
  describe('screen reader announcements', () => {
    // The toast "Sync complete" is announced by the toaster's live region; a
    // second announcement said it twice.
    it('announces the start of a pressed sync, and its end only through the toast', async () => {
      mockListPeerRefs.mockResolvedValue([
        {
          peer_id: 'PEER1',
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
        },
      ])

      mockStartSync.mockImplementation(finishedSession)
      const { result } = renderHook(() => useSyncTrigger())

      await act(async () => {
        await result.current.syncAll({ userInitiated: true })
      })

      expect(toast.success).toHaveBeenCalledWith('Sync complete')
      expect(mockedAnnounce.mock.calls).toEqual([['Sync started']])
    })

    // And a scheduled tick announces neither, for the same reason it
    // raises no toast: a screen-reader user should not hear "Sync started /
    // Sync completed" every minute of an idle session.
    it('announces nothing on a successful scheduled tick (#4305)', async () => {
      mockListPeerRefs.mockResolvedValue([
        {
          peer_id: 'PEER1',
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
        },
      ])

      const { result } = renderHook(() => useSyncTrigger())

      await act(async () => {
        await result.current.syncAll()
      })

      expect(mockedAnnounce).not.toHaveBeenCalled()
    })

    it('says a pressed sync failed through the toast alone when listPeerRefs rejects', async () => {
      mockListPeerRefs.mockRejectedValue(new Error('DB error'))

      const { result } = renderHook(() => useSyncTrigger())

      await act(async () => {
        await result.current.syncAll({ userInitiated: true })
      })

      expect(toast.error).toHaveBeenCalledWith(
        'Sync failed',
        expect.objectContaining({ id: 'sync-error' }),
      )
      expect(mockedAnnounce.mock.calls).toEqual([['Sync started']])
    })
  })

  // The sync store's `peers` slice must reflect the real backend
  // peer list (it was permanently `[]` because nothing ever called
  // `setPeers`). StatusPanel's Sync panel and the sidebar dot gate on it.
  describe('store peers reflect backend (#1076)', () => {
    it('mapPeerRefToInfo maps row → PeerInfo (epoch ms → ISO string)', () => {
      const row = makePeerRow({
        peer_id: 'PEER_MAP',
        synced_at: Date.UTC(2025, 0, 15, 12, 0, 0),
        reset_count: 3,
        device_name: 'Desk',
        remote_device_name: 'desk-hostname',
      })
      expect(mapPeerRefToInfo(row)).toEqual({
        peerId: 'PEER_MAP',
        lastSyncedAt: '2025-01-15T12:00:00.000Z',
        resetCount: 3,
        // The name the user gave it wins, as everywhere a peer is named.
        name: 'Desk',
      })
    })

    it('mapPeerRefToInfo keeps lastSyncedAt null when never synced', () => {
      expect(
        mapPeerRefToInfo(makePeerRow({ synced_at: null, streamed_at: null })).lastSyncedAt,
      ).toBeNull()
    })

    // A responder-only device never advances `synced_at` (#610 forbids
    // the streamer touching it), so the StatusPanel and the sidebar dot showed
    // "never synced" for a peer that was syncing on every tick.
    it('mapPeerRefToInfo falls back to streamed_at for a responder-only peer', () => {
      expect(
        mapPeerRefToInfo(
          makePeerRow({ synced_at: null, streamed_at: Date.UTC(2025, 0, 15, 12, 0, 0) }),
        ).lastSyncedAt,
      ).toBe('2025-01-15T12:00:00.000Z')
    })

    it('mapPeerRefToInfo takes the later of the two timestamps', () => {
      expect(
        mapPeerRefToInfo(
          makePeerRow({
            synced_at: Date.UTC(2025, 0, 1),
            streamed_at: Date.UTC(2025, 0, 15, 12, 0, 0),
          }),
        ).lastSyncedAt,
      ).toBe('2025-01-15T12:00:00.000Z')
    })

    it('populates store peers from listPeerRefs after syncAll', async () => {
      mockListPeerRefs.mockResolvedValue([
        makePeerRow({ peer_id: 'PEER_A', synced_at: Date.UTC(2025, 0, 1), reset_count: 1 }),
        makePeerRow({ peer_id: 'PEER_B', synced_at: null, reset_count: 0 }),
      ])

      const { result } = renderHook(() => useSyncTrigger())
      await act(async () => {
        await result.current.syncAll()
      })

      expect(useSyncStore.getState().peers).toEqual([
        { peerId: 'PEER_A', lastSyncedAt: '2025-01-01T00:00:00.000Z', resetCount: 1, name: null },
        { peerId: 'PEER_B', lastSyncedAt: null, resetCount: 0, name: null },
      ])
    })

    it('clears stale store peers when backend returns none', async () => {
      // Seed a stale peer to prove the empty backend result clears it.
      useSyncStore
        .getState()
        .setPeers([{ peerId: 'OLD', lastSyncedAt: null, resetCount: 0, name: null }])
      mockListPeerRefs.mockResolvedValue([])

      const { result } = renderHook(() => useSyncTrigger())
      await act(async () => {
        await result.current.syncAll()
      })

      expect(useSyncStore.getState().peers).toEqual([])
    })
  })

  // Visibilitychange pause/resume — recover background-suspended
  // sync on resume and persist drafts when backgrounded.
  describe('visibilitychange pause/resume (#748)', () => {
    const peers = [makePeerRow({ peer_id: 'PEER1' })]

    it('on visible: re-arms the timer and triggers syncAll once', async () => {
      mockListPeerRefs.mockResolvedValue(peers)

      renderHook(() => useSyncTrigger())
      // Run the initial mount sync so we're in steady state.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2_100)
      })
      expect(mockStartSync).toHaveBeenCalledTimes(1)

      // Resume: should fire exactly one immediate syncAll.
      await act(async () => {
        setVisibility('visible')
        await Promise.resolve()
      })
      expect(mockStartSync).toHaveBeenCalledTimes(2)

      // And the timer chain is re-armed: the next periodic tick fires.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000)
      })
      expect(mockStartSync).toHaveBeenCalledTimes(3)
    })

    it('does NOT double-arm the timer on resume (single chain only)', async () => {
      mockListPeerRefs.mockResolvedValue(peers)

      renderHook(() => useSyncTrigger())
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2_100)
      })
      expect(mockStartSync).toHaveBeenCalledTimes(1)

      // Resume — re-arms once + fires immediate sync (call #2).
      await act(async () => {
        setVisibility('visible')
        await Promise.resolve()
      })
      expect(mockStartSync).toHaveBeenCalledTimes(2)

      // Exactly one 60s tick should fire. If two chains were live we'd
      // see two extra startSync calls here.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000)
      })
      expect(mockStartSync).toHaveBeenCalledTimes(3)
    })

    it('does NOT overlap syncAll when one is already in flight', async () => {
      let resolveSync: (() => void) | undefined
      mockListPeerRefs.mockResolvedValue(peers)
      mockStartSync.mockImplementation(
        () =>
          new Promise<SyncSessionInfo>((resolve) => {
            resolveSync = () =>
              resolve({
                state: 'complete',
                local_device_id: 'L',
                remote_device_id: 'R',
                ops_received: 0,
                ops_sent: 0,
              })
          }),
      )

      const { result } = renderHook(() => useSyncTrigger())

      // Start a sync and let it enter the critical section (in flight).
      act(() => {
        void result.current.syncAll()
      })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(mockStartSync).toHaveBeenCalledTimes(1)

      // Resume while the sync is still in flight — overlap guard must
      // keep it a no-op (no second startSync).
      await act(async () => {
        setVisibility('visible')
        await Promise.resolve()
      })
      expect(mockStartSync).toHaveBeenCalledTimes(1)

      await act(async () => {
        resolveSync?.()
      })
    })

    it('on hidden: starts no sync', async () => {
      mockListPeerRefs.mockResolvedValue(peers)

      renderHook(() => useSyncTrigger())
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2_100)
      })
      expect(mockStartSync).toHaveBeenCalledTimes(1)

      await act(async () => {
        setVisibility('hidden')
        await Promise.resolve()
      })

      expect(mockStartSync).toHaveBeenCalledTimes(1)
    })

    it('removes the visibilitychange listener on unmount', async () => {
      mockListPeerRefs.mockResolvedValue(peers)

      const { unmount } = renderHook(() => useSyncTrigger())
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2_100)
      })
      const callsBefore = mockStartSync.mock.calls.length

      unmount()

      // After unmount, a visible transition starts no sync (listener detached).
      await act(async () => {
        setVisibility('hidden')
        setVisibility('visible')
        await Promise.resolve()
      })

      expect(mockStartSync.mock.calls.length).toBe(callsBefore)
    })

    it('suppresses the spurious timeout toast for a suspended in-flight sync on resume', async () => {
      mockListPeerRefs.mockResolvedValue(peers)
      // Model a background-suspended sync: startSync never resolves while
      // hidden, so the in-flight run's `runWithTimeout` is the race that
      // would (late) reject with "Sync timeout".
      mockStartSync.mockImplementation(() => new Promise<SyncSessionInfo>(() => {}))

      const { result } = renderHook(() => useSyncTrigger())

      // Begin a pressed sync, the kind that toasts, and let it reach the
      // in-flight state.
      act(() => {
        void result.current.syncAll({ userInitiated: true })
      })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(mockStartSync).toHaveBeenCalledTimes(1)

      // Resume: invalidates the suspended run (generation bump). Because
      // the prior run is still genuinely in flight, the overlap guard
      // keeps the resume's syncAll a no-op for now.
      await act(async () => {
        setVisibility('visible')
        await Promise.resolve()
      })

      // The suspended run's timeout fires late (background throttling
      // simulated by advancing past SYNC_TIMEOUT_MS). It must NOT toast —
      // the run was superseded by the resume.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_100)
      })

      expect(toast.error).not.toHaveBeenCalled()
    })
  })
})
