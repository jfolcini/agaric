import { act } from '@testing-library/react'
import { createElement } from 'react'
import type { Root } from 'react-dom/client'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { invalidateDerivedCaches } from '@/hooks/derived-caches'
import { mapBackendState, pressedSyncPeers, useSyncEvents } from '@/hooks/useSyncEvents'
import { getAttachmentInvalidationKey } from '@/lib/attachment-invalidation'
import { getRecordedGraphStructureChanges } from '@/lib/graph-structure-events'
import { t } from '@/lib/i18n'
import type { NameChange } from '@/lib/name-change-bus'
import { subscribeToNameChanges } from '@/lib/name-change-bus'
import { useRecentPagesStore } from '@/stores/recent-pages'
import type { Tab } from '@/stores/tabs'
import { useTabsStore } from '@/stores/tabs'

// -- Hoisted mocks (vi.mock factories are hoisted above module scope) ---------

const {
  mockUnlisten,
  mockListen,
  toastMock,
  mockSetState,
  mockSetWaiting,
  mockUpdateLastSynced,
  mockLoad,
  mockLoad1Embed,
  mockLoad2,
  mockForEachLivePageStoreGroup,
  mockPreload,
  mockReanchorUndo,
  mockResolvedPages,
  mockSyncPeers,
} = vi.hoisted(() => {
  const unlisten = vi.fn()
  const listen = vi.fn().mockResolvedValue(unlisten)

  const mock: ReturnType<typeof vi.fn> & {
    error: ReturnType<typeof vi.fn>
    success: ReturnType<typeof vi.fn>
    warning: ReturnType<typeof vi.fn>
    info: ReturnType<typeof vi.fn>
  } = Object.assign(vi.fn(), {
    error: vi.fn(),
    success: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
  })

  const setState = vi.fn()
  const setWaiting = vi.fn()
  const updateLastSynced = vi.fn()
  const load = vi.fn().mockResolvedValue(undefined)
  // A SECOND mounted page store so targeted-vs-fallback tests can
  // assert that only the changed page reloads (PAGE_1) while the untouched
  // one (PAGE_2) is skipped, and that the fallback reloads BOTH.
  const load2 = vi.fn().mockResolvedValue(undefined)
  // A SECOND live provider store for PAGE_1. A page can legitimately
  // have two mounted stores (open in a tab AND embedded elsewhere); only one
  // of them is the registry slot's, and the pre-#4550 `forEachPageStore`
  // fan-out reached only that one, leaving the other serving the pre-sync
  // snapshot for the rest of the session.
  const load1Embed = vi.fn().mockResolvedValue(undefined)

  const mockPageBlockRegistry = new Map<string, Array<{ getState: () => unknown }>>()
  mockPageBlockRegistry.set('PAGE_1', [
    {
      getState: () => ({
        load,
        rootParentId: 'PAGE_1',
      }),
    },
    {
      getState: () => ({
        load: load1Embed,
        rootParentId: 'PAGE_1',
      }),
    },
  ])
  mockPageBlockRegistry.set('PAGE_2', [
    {
      getState: () => ({
        load: load2,
        rootParentId: 'PAGE_2',
      }),
    },
  ])
  // useSyncEvents fans out via `forEachLivePageStoreGroup`
  // (single source of truth), which yields EVERY live provider store per
  // pageId rather than only the registry slot's newest one.
  const forEachLivePageStoreGroup = vi.fn(
    (fn: (pageId: string, stores: Array<{ getState: () => unknown }>) => void) => {
      for (const [pageId, stores] of mockPageBlockRegistry) fn(pageId, stores)
    },
  )

  const preload = vi.fn().mockResolvedValue(undefined)
  const reanchorUndo = vi.fn()
  // What the preload left in the resolve cache. Unresolved by
  // default, so only the retitle tests see any page as renamed.
  const resolvedPages = new Map<string, { title: string; deleted: boolean }>()
  // The paired devices the store knows, for naming a peer.
  const syncPeers: Array<{ peerId: string; name: string | null }> = []

  return {
    mockUnlisten: unlisten,
    mockListen: listen,
    toastMock: mock,
    mockSetState: setState,
    mockSetWaiting: setWaiting,
    mockUpdateLastSynced: updateLastSynced,
    mockLoad: load,
    mockLoad1Embed: load1Embed,
    mockLoad2: load2,
    mockForEachLivePageStoreGroup: forEachLivePageStoreGroup,
    mockPreload: preload,
    mockReanchorUndo: reanchorUndo,
    mockResolvedPages: resolvedPages,
    mockSyncPeers: syncPeers,
  }
})

// -- vi.mock calls (hoisted to top — only reference vi.hoisted vars) ----------

vi.mock('@tauri-apps/api/event', () => ({
  listen: (...args: unknown[]) => mockListen(...args),
}))

vi.mock('sonner', () => ({ toast: toastMock }))

const { mockOpenUrl } = vi.hoisted(() => ({ mockOpenUrl: vi.fn(async () => true) }))

vi.mock('@/lib/open-url', () => ({ openUrl: mockOpenUrl }))

vi.mock('@/stores/sync', () => ({
  useSyncStore: {
    getState: vi.fn(() => ({
      setState: mockSetState,
      setWaiting: mockSetWaiting,
      updateLastSynced: mockUpdateLastSynced,
      peers: mockSyncPeers,
    })),
  },
}))

vi.mock('@/stores/page-blocks', () => ({
  forEachLivePageStoreGroup: mockForEachLivePageStoreGroup,
}))

// useSyncEvents re-anchors each reloaded page's undo state.
vi.mock('@/stores/undo', () => ({
  useUndoStore: {
    getState: vi.fn(() => ({
      reanchorAfterRemoteOps: mockReanchorUndo,
    })),
  },
}))

vi.mock('@/stores/resolve', () => ({
  useResolveStore: {
    getState: vi.fn(() => ({
      preload: mockPreload,
      isResolved: (id: string) => mockResolvedPages.has(id),
      resolveStatus: (id: string) => (mockResolvedPages.get(id)?.deleted ? 'deleted' : 'active'),
      resolveTitle: (id: string) => mockResolvedPages.get(id)?.title ?? `[[${id}]]`,
      set: vi.fn(),
    })),
  },
}))

// `useSyncEvents.preload(spaceId, true)` reads
// `useSpaceStore.currentSpaceId`. Mock with a deterministic
// active-space id so the test asserts the spaceId arg is forwarded.
const mockRefreshSpaces = vi.hoisted(() => vi.fn(async () => {}))

vi.mock('@/stores/space', () => ({
  useSpaceStore: {
    getState: vi.fn(() => ({
      currentSpaceId: 'SPACE_TEST',
      refreshAvailableSpaces: mockRefreshSpaces,
    })),
    // The tabs and recents stores attach a space-switch subscriber on import.
    subscribe: vi.fn(() => () => {}),
  },
}))

vi.mock('@/lib/announcer', () => ({
  announce: vi.fn(),
}))

// A spy that still drops the caches; which caches is `derived-caches.test.ts`.
vi.mock('@/hooks/derived-caches', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/hooks/derived-caches')>()
  return {
    invalidateDerivedCaches: vi.fn(actual.invalidateDerivedCaches),
    invalidateDomains: actual.invalidateDomains,
  }
})

import { toast } from 'sonner'

import { announce } from '@/lib/announcer'

const mockedToastSuccess = vi.mocked(toast.success)
const mockedToastError = vi.mocked(toast.error)
const mockedAnnounce = vi.mocked(announce)

// -- Minimal renderHook (matches project pattern) -----------------------------

function renderHook(hookFn: () => void): { unmount: () => void } {
  const container = document.createElement('div')
  document.body.append(container)
  let root: Root

  function TestComponent(): null {
    hookFn()
    return null
  }

  act(() => {
    root = createRoot(container)
    root.render(createElement(TestComponent))
  })

  return {
    unmount() {
      act(() => {
        root.unmount()
      })
      container.remove()
    },
  }
}

// -- Setup / teardown ---------------------------------------------------------

let hadTauriInternals: boolean

beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  vi.clearAllMocks()

  // Save original state
  hadTauriInternals = '__TAURI_INTERNALS__' in window

  // Set up __TAURI_INTERNALS__ to enable the hook
  if (!hadTauriInternals) {
    Object.defineProperty(window, '__TAURI_INTERNALS__', {
      value: {},
      writable: true,
      configurable: true,
    })
  }

  // Reset mock defaults
  mockListen.mockResolvedValue(mockUnlisten)
  mockLoad.mockResolvedValue(undefined)
  mockResolvedPages.clear()
  mockSyncPeers.length = 0
  pressedSyncPeers.clear()
})

afterEach(() => {
  // Clean up __TAURI_INTERNALS__ if we added it
  if (!hadTauriInternals) {
    delete (window as any).__TAURI_INTERNALS__
  }
})

// -- Helper: extract the listener callback registered for a given event -------

function getListenerCallback<T>(eventName: string): (event: { payload: T }) => void {
  const call = mockListen.mock.calls.find((c) => c[0] === eventName)
  if (!call) throw new Error(`No listener registered for "${eventName}"`)
  return call[1] as (event: { payload: T }) => void
}

// =============================================================================
// Tests
// =============================================================================

describe('mapBackendState', () => {
  it.each([
    ['connecting', 'syncing'],
    ['exchanging_heads', 'syncing'],
    ['streaming_ops', 'syncing'],
    ['applying_ops', 'syncing'],
    ['merging', 'syncing'],
  ])('maps "%s" → "syncing"', (input, expected) => {
    expect(mapBackendState(input)).toBe(expected)
  })

  it('maps "complete" → "idle"', () => {
    expect(mapBackendState('complete')).toBe('idle')
  })

  it.each([
    ['failed', 'error'],
    ['reset_required', 'error'],
  ])('maps "%s" → "error"', (input, expected) => {
    expect(mapBackendState(input)).toBe(expected)
  })

  it('maps "idle" → "idle" (default)', () => {
    expect(mapBackendState('idle')).toBe('idle')
  })

  it('maps unknown string → "idle" (default)', () => {
    expect(mapBackendState('totally_unknown_state')).toBe('idle')
  })
})

describe('useSyncEvents', () => {
  describe('listener registration', () => {
    it('registers listeners for sync:complete, sync:error, and blocks:changed', async () => {
      // Phase 2 dropped the `sync:progress` listener — the
      // Channel<SyncProgressUpdate> opened by `startSync` is the
      // canonical source for progress now (see `useSyncTrigger`).
      // #2505 added the `blocks:changed` listener (out-of-band local /
      // MCP-write signal). Pinning the count at 3 makes any future
      // listener addition/removal a deliberate decision, not a silent
      // regression.
      const { unmount } = renderHook(() => useSyncEvents())

      await vi.waitFor(() => {
        expect(mockListen).toHaveBeenCalledTimes(3)
      })

      const eventNames = mockListen.mock.calls.map((c) => c[0])
      expect(eventNames).toContain('sync:complete')
      expect(eventNames).toContain('sync:error')
      expect(eventNames).toContain('blocks:changed')
      expect(eventNames).not.toContain('sync:progress')

      unmount()
    })

    it('calls unlisten functions on unmount', async () => {
      const unlisten1 = vi.fn()
      const unlisten2 = vi.fn()
      mockListen.mockResolvedValueOnce(unlisten1).mockResolvedValueOnce(unlisten2)

      const { unmount } = renderHook(() => useSyncEvents())

      // Wait for listen promises to resolve
      await vi.waitFor(() => {
        expect(mockListen).toHaveBeenCalledTimes(3)
      })

      unmount()

      // Each listen() promise either resolves before unmount (cleanup loop calls
      // unlisten) or after (the cancelled-flag branch calls unlisten directly).
      // Either way, both unlisten functions are eventually invoked — poll
      // for the observable end state instead of relying on a real-timer sleep.
      await vi.waitFor(() => {
        expect(unlisten1).toHaveBeenCalled()
        expect(unlisten2).toHaveBeenCalled()
      })
    })

    it('no-ops when __TAURI_INTERNALS__ is absent (browser mode)', async () => {
      delete (window as any).__TAURI_INTERNALS__

      const { unmount } = renderHook(() => useSyncEvents())

      // useEffect runs synchronously inside act(); the browser-mode early-return
      // schedules no async work. Flush a microtask deterministically as a fence
      // before asserting the negative.
      await Promise.resolve()

      expect(mockListen).not.toHaveBeenCalled()

      unmount()

      // Restore for other tests
      Object.defineProperty(window, '__TAURI_INTERNALS__', {
        value: {},
        writable: true,
        configurable: true,
      })
    })
  })

  // `sync:progress` listener was dropped. Per-state
  // progress (`streaming_ops`, `applying_ops`, etc.) now flows through
  // the Channel<SyncProgressUpdate> set up by `startSync`; see the
  // useSyncTrigger tests for the consumer side. The `mapBackendState`
  // helper that used to back this handler is still exported (used by
  // `useSyncTrigger`'s channel callback) and tested separately above.

  describe('sync:complete handler', () => {
    it('sets idle state, updates counters and lastSynced', async () => {
      const { unmount } = renderHook(() => useSyncEvents())

      await vi.waitFor(() => {
        expect(mockListen).toHaveBeenCalledTimes(3)
      })

      const callback = getListenerCallback('sync:complete')
      callback({
        payload: {
          type: 'complete',
          remote_device_id: 'device-42',
          ops_received: 10,
          ops_sent: 7,
        },
      })

      expect(mockSetState).toHaveBeenCalledWith('idle')
      expect(mockUpdateLastSynced).toHaveBeenCalledWith(expect.any(String))

      unmount()
    })

    // A peer's changes land in the open page; the sync says nothing.
    it('raises no toast or announcement for a sync that changed blocks (#6870)', async () => {
      const { unmount } = renderHook(() => useSyncEvents())

      await vi.waitFor(() => {
        expect(mockListen).toHaveBeenCalledTimes(3)
      })

      getListenerCallback('sync:complete')({
        payload: {
          type: 'complete',
          remote_device_id: 'device-42',
          ops_received: 3,
          ops_sent: 0,
          changed_page_ids: ['PAGE_1'],
          changed_blocks: 3,
        },
      })

      expect(mockLoad).toHaveBeenCalled()
      expect(mockedToastSuccess).not.toHaveBeenCalled()
      expect(mockedAnnounce).not.toHaveBeenCalled()

      unmount()
    })

    it('does NOT show toast on a converged no-op sync (#4305)', async () => {
      const { unmount } = renderHook(() => useSyncEvents())

      await vi.waitFor(() => {
        expect(mockListen).toHaveBeenCalledTimes(3)
      })

      const callback = getListenerCallback('sync:complete')
      callback({
        payload: {
          type: 'complete',
          remote_device_id: 'device-42',
          ops_received: 0,
          ops_sent: 5,
          changed_blocks: 0,
        },
      })

      expect(mockedToastSuccess).not.toHaveBeenCalled()

      unmount()
    })

    it('reloads block store when blocks actually changed (#4305)', async () => {
      const { unmount } = renderHook(() => useSyncEvents())

      await vi.waitFor(() => {
        expect(mockListen).toHaveBeenCalledTimes(3)
      })

      const callback = getListenerCallback('sync:complete')
      callback({
        payload: {
          type: 'complete',
          remote_device_id: 'device-42',
          ops_received: 5,
          ops_sent: 0,
          changed_blocks: 5,
        },
      })

      expect(mockLoad).toHaveBeenCalled()

      unmount()
    })

    it('keeps undo state for each reloaded page: a session brings only the peer’s ops (#6541)', async () => {
      const { unmount } = renderHook(() => useSyncEvents())

      await vi.waitFor(() => {
        expect(mockListen).toHaveBeenCalledTimes(3)
      })

      const callback = getListenerCallback('sync:complete')
      callback({
        payload: {
          type: 'complete',
          remote_device_id: 'device-42',
          ops_received: 5,
          ops_sent: 0,
          changed_blocks: 5,
        },
      })

      // The peer's ops are replicated rows the positional undo does not
      // number, so the page reloads and keeps its undo and redo.
      expect(mockLoad).toHaveBeenCalledTimes(1)
      expect(mockReanchorUndo).not.toHaveBeenCalled()

      unmount()
    })

    it('does NOT re-anchor undo state on a converged no-op sync (#731/#4305)', async () => {
      const { unmount } = renderHook(() => useSyncEvents())

      await vi.waitFor(() => {
        expect(mockListen).toHaveBeenCalledTimes(3)
      })

      const callback = getListenerCallback('sync:complete')
      callback({
        payload: {
          type: 'complete',
          remote_device_id: 'device-42',
          ops_received: 0,
          ops_sent: 3,
          changed_blocks: 0,
        },
      })

      expect(mockReanchorUndo).not.toHaveBeenCalled()

      unmount()
    })

    it('does NOT reload block store on a converged no-op sync (#4305)', async () => {
      const { unmount } = renderHook(() => useSyncEvents())

      await vi.waitFor(() => {
        expect(mockListen).toHaveBeenCalledTimes(3)
      })

      const callback = getListenerCallback('sync:complete')
      callback({
        payload: {
          type: 'complete',
          remote_device_id: 'device-42',
          ops_received: 0,
          ops_sent: 3,
          changed_blocks: 0,
        },
      })

      expect(mockLoad).not.toHaveBeenCalled()

      unmount()
    })

    it('preloads resolve cache with forceRefresh=true when blocks changed', async () => {
      const { unmount } = renderHook(() => useSyncEvents())

      await vi.waitFor(() => {
        expect(mockListen).toHaveBeenCalledTimes(3)
      })

      const callback = getListenerCallback('sync:complete')
      callback({
        payload: {
          type: 'complete',
          remote_device_id: 'device-42',
          ops_received: 5,
          ops_sent: 0,
          changed_blocks: 5,
        },
      })

      // Preload takes (spaceId, forceRefresh, changedPageIds). The
      // sync-events hook reads currentSpaceId from useSpaceStore (mocked
      // to 'SPACE_TEST' above) and forwards forceRefresh=true. This payload
      // carries NO `changed_page_ids`, so the third argument is `undefined`
      // and the resolve store runs its full pages+tags scan.
      expect(mockPreload).toHaveBeenCalledWith('SPACE_TEST', true, undefined)

      unmount()
    })

    // A peer's rename/delete arrives here, not through any local
    // surface, so without this the `[[` / `#` pickers keep offering the old
    // name for the rest of the session.
    it('invalidates the picker name caches when blocks changed (#4007)', async () => {
      const changes: NameChange[] = []
      const unsubscribe = subscribeToNameChanges((c) => changes.push(c))
      const { unmount } = renderHook(() => useSyncEvents())

      await vi.waitFor(() => {
        expect(mockListen).toHaveBeenCalledTimes(3)
      })

      const callback = getListenerCallback('sync:complete')
      callback({
        payload: {
          type: 'complete',
          remote_device_id: 'device-42',
          ops_received: 5,
          ops_sent: 0,
          changed_blocks: 5,
          changed_page_ids: ['PAGE_1'],
        },
      })

      expect(changes).toEqual([{ kind: 'invalidated' }])

      unsubscribe()
      unmount()
    })

    it('refreshes the space list when blocks changed (#5283)', async () => {
      const { unmount } = renderHook(() => useSyncEvents())
      await vi.waitFor(() => {
        expect(mockListen).toHaveBeenCalledTimes(3)
      })
      mockRefreshSpaces.mockClear()

      getListenerCallback('sync:complete')({
        payload: {
          type: 'complete',
          remote_device_id: 'device-42',
          ops_received: 5,
          ops_sent: 0,
          changed_blocks: 5,
          changed_page_ids: ['PAGE_1'],
        },
      })

      expect(mockRefreshSpaces).toHaveBeenCalledTimes(1)
      unmount()
    })

    it('does NOT invalidate the picker name caches on a converged no-op sync (#4007/#4305)', async () => {
      const changes: NameChange[] = []
      const unsubscribe = subscribeToNameChanges((c) => changes.push(c))
      const { unmount } = renderHook(() => useSyncEvents())

      await vi.waitFor(() => {
        expect(mockListen).toHaveBeenCalledTimes(3)
      })

      getListenerCallback('sync:complete')({
        payload: {
          type: 'complete',
          remote_device_id: 'device-42',
          ops_received: 0,
          ops_sent: 3,
          changed_blocks: 0,
        },
      })

      // Nothing changed on this device or the peer's — dropping the caches
      // would cost a refetch for no reason.
      expect(changes).toEqual([])

      unsubscribe()
      unmount()
    })

    it('does NOT preload resolve cache on a converged no-op sync (#4305)', async () => {
      const { unmount } = renderHook(() => useSyncEvents())

      await vi.waitFor(() => {
        expect(mockListen).toHaveBeenCalledTimes(3)
      })

      const callback = getListenerCallback('sync:complete')
      callback({
        payload: {
          type: 'complete',
          remote_device_id: 'device-42',
          ops_received: 0,
          ops_sent: 3,
          changed_blocks: 0,
        },
      })

      expect(mockPreload).not.toHaveBeenCalled()

      unmount()
    })

    // ---- #4305 -----------------------------------------------------------

    /// The exact event a healthy, idle, fully-converged two-space pair emits on
    /// every 60 s resync tick, taken from the device the bug was reported on.
    /// `ops_received` is 2 because the peer ships one LoroSync message per
    /// registered space whether or not it has a delta — it is a message count,
    /// not a change count — and the old gate (`ops_received > 0`) read it as
    /// "2 changes" forever.
    it('is completely silent on the converged tick that toasted "Synced 2 changes" (#4305)', async () => {
      const changes: NameChange[] = []
      const unsubscribe = subscribeToNameChanges((c) => changes.push(c))
      const { unmount } = renderHook(() => useSyncEvents())

      await vi.waitFor(() => {
        expect(mockListen).toHaveBeenCalledTimes(3)
      })

      const callback = getListenerCallback('sync:complete')
      // Ten ticks — a converged pair left alone for ten minutes.
      for (let tick = 0; tick < 10; tick++) {
        callback({
          payload: {
            type: 'complete',
            remote_device_id: 'device-42',
            ops_received: 2,
            ops_sent: 2,
            changed_page_ids: [],
            changed_blocks: 0,
          },
        })
      }

      expect(mockedToastSuccess).not.toHaveBeenCalled()
      // …and the tick is not merely quiet, it is free: the pre-#4305 handler
      // fell through to reloadChangedPageStores' FULL-reload branch on the
      // empty page-id set, reloading every mounted store and re-running the
      // resolve preload once a minute for nothing.
      expect(mockLoad).not.toHaveBeenCalled()
      expect(mockPreload).not.toHaveBeenCalled()
      expect(mockReanchorUndo).not.toHaveBeenCalled()
      expect(changes).toEqual([])

      // The liveness signals still fire — silence is not the same as the app
      // pretending no sync happened.
      expect(mockUpdateLastSynced).toHaveBeenCalledTimes(10)

      unsubscribe()
      unmount()
    })

    // The whole-space snapshot catch-up cannot enumerate a block count,
    // and `null` must NOT be read as "nothing changed". It is the loudest
    // change there is: it says so without claiming a number, and it takes the
    // full-reload path its empty `changed_page_ids` selects.
    it('reloads everything, quietly, when changed_blocks is null (#4305)', async () => {
      const { unmount } = renderHook(() => useSyncEvents())

      await vi.waitFor(() => {
        expect(mockListen).toHaveBeenCalledTimes(3)
      })

      getListenerCallback('sync:complete')({
        payload: {
          type: 'complete',
          remote_device_id: 'device-42',
          ops_received: 0,
          ops_sent: 0,
          changed_page_ids: [],
          changed_blocks: null,
        },
      })

      expect(mockedToastSuccess).not.toHaveBeenCalled()
      expect(mockLoad).toHaveBeenCalled()
      expect(mockPreload).toHaveBeenCalledWith('SPACE_TEST', true, undefined)

      unmount()
    })

    // A producer that forgets the field must still reload. Skipping is
    // reserved for an explicit `0`, so a missing field can never swallow a real
    // sync.
    it('reloads when changed_blocks is absent entirely (#4305)', async () => {
      const { unmount } = renderHook(() => useSyncEvents())

      await vi.waitFor(() => {
        expect(mockListen).toHaveBeenCalledTimes(3)
      })

      getListenerCallback('sync:complete')({
        payload: {
          type: 'complete',
          remote_device_id: 'device-42',
          ops_received: 4,
          ops_sent: 0,
        },
      })

      expect(mockLoad).toHaveBeenCalled()

      unmount()
    })
  })

  // Targeted post-sync invalidation. When the backend threads the
  // set of page-root ids its applied ops touched (`changed_page_ids`), the
  // handler reloads ONLY those mounted page stores; when the field is
  // absent/empty it falls back to reloading EVERY mounted store.
  describe('targeted invalidation (#1071)', () => {
    it('reloads ONLY the changed page store when changed_page_ids is present', async () => {
      const { unmount } = renderHook(() => useSyncEvents())

      await vi.waitFor(() => {
        expect(mockListen).toHaveBeenCalledTimes(3)
      })

      const callback = getListenerCallback('sync:complete')
      callback({
        payload: {
          type: 'complete',
          remote_device_id: 'device-42',
          ops_received: 5,
          ops_sent: 0,
          changed_blocks: 5,
          changed_page_ids: ['PAGE_1'],
        },
      })

      // PAGE_1 was touched → reloaded; PAGE_2 was NOT in the set → skipped
      // entirely (the whole point of #1071: no O(mounted) fan-out).
      expect(mockLoad).toHaveBeenCalledTimes(1)
      expect(mockLoad2).not.toHaveBeenCalled()

      unmount()
    })

    // The case the embed feature makes ordinary: PAGE_1 has TWO live
    // provider stores (its own view plus an `{{embed}}` of it on another
    // page). Only one of them is the registry slot's; before the live-group
    // fan-out the other kept serving the pre-sync snapshot for the rest of
    // the session.
    it('reloads EVERY live provider store for a changed page, not just the slot owner', async () => {
      const { unmount } = renderHook(() => useSyncEvents())

      await vi.waitFor(() => {
        expect(mockListen).toHaveBeenCalledTimes(3)
      })

      const callback = getListenerCallback('sync:complete')
      callback({
        payload: {
          type: 'complete',
          remote_device_id: 'device-42',
          ops_received: 5,
          ops_sent: 0,
          changed_blocks: 5,
          changed_page_ids: ['PAGE_1'],
        },
      })

      expect(mockLoad).toHaveBeenCalledTimes(1)
      expect(mockLoad1Embed).toHaveBeenCalledTimes(1)
      expect(mockLoad2).not.toHaveBeenCalled()

      unmount()
    })

    it('reloads ALL mounted stores when changed_page_ids is absent (fallback)', async () => {
      const { unmount } = renderHook(() => useSyncEvents())

      await vi.waitFor(() => {
        expect(mockListen).toHaveBeenCalledTimes(3)
      })

      const callback = getListenerCallback('sync:complete')
      // No changed_page_ids field — an older backend / unknown protocol.
      callback({
        payload: {
          type: 'complete',
          remote_device_id: 'device-42',
          ops_received: 5,
          ops_sent: 0,
          changed_blocks: 5,
        },
      })

      // Fallback: every mounted store reloads (pre-#1071 behaviour).
      expect(mockLoad).toHaveBeenCalledTimes(1)
      expect(mockLoad2).toHaveBeenCalledTimes(1)

      unmount()
    })

    it('reloads ALL mounted stores when changed_page_ids is empty (fallback)', async () => {
      const { unmount } = renderHook(() => useSyncEvents())

      await vi.waitFor(() => {
        expect(mockListen).toHaveBeenCalledTimes(3)
      })

      const callback = getListenerCallback('sync:complete')
      // Empty set (e.g. snapshot catch-up reimports a whole space, or no
      // page resolved) → fall back to reloading everything.
      callback({
        payload: {
          type: 'complete',
          remote_device_id: 'device-42',
          ops_received: 5,
          ops_sent: 0,
          changed_page_ids: [],
        },
      })

      expect(mockLoad).toHaveBeenCalledTimes(1)
      expect(mockLoad2).toHaveBeenCalledTimes(1)

      unmount()
    })

    it('skips unmounted page ids in the changed set (no crash)', async () => {
      const { unmount } = renderHook(() => useSyncEvents())

      await vi.waitFor(() => {
        expect(mockListen).toHaveBeenCalledTimes(3)
      })

      const callback = getListenerCallback('sync:complete')
      // A page changed remotely but isn't mounted locally → nothing to
      // reload; the mounted-but-untouched stores stay untouched too.
      callback({
        payload: {
          type: 'complete',
          remote_device_id: 'device-42',
          ops_received: 2,
          ops_sent: 0,
          changed_page_ids: ['PAGE_NOT_MOUNTED'],
        },
      })

      expect(mockLoad).not.toHaveBeenCalled()
      expect(mockLoad2).not.toHaveBeenCalled()

      unmount()
    })

    it('still preloads the resolve cache in targeted mode (a page/tag title may have changed)', async () => {
      const { unmount } = renderHook(() => useSyncEvents())

      await vi.waitFor(() => {
        expect(mockListen).toHaveBeenCalledTimes(3)
      })

      const callback = getListenerCallback('sync:complete')
      callback({
        payload: {
          type: 'complete',
          remote_device_id: 'device-42',
          ops_received: 5,
          ops_sent: 0,
          changed_blocks: 5,
          changed_page_ids: ['PAGE_1'],
        },
      })

      // The SAME targeted set that drove the page-store reloads above
      // is forwarded, so the preload's page half re-resolves just `PAGE_1`
      // instead of paginating the whole space. Its tag half still runs.
      expect(mockPreload).toHaveBeenCalledWith('SPACE_TEST', true, new Set(['PAGE_1']))

      unmount()
    })
  })

  // The `blocks:changed` listener routes an out-of-band local write
  // (today: an MCP RW tool) through the SAME targeted-reload machinery
  // `sync:complete` uses, minus the toast / ops-counter side effects.
  describe('blocks:changed handler (#2505)', () => {
    it('reloads ONLY the changed page store when changed_page_ids is present', async () => {
      const { unmount } = renderHook(() => useSyncEvents())

      await vi.waitFor(() => {
        expect(mockListen).toHaveBeenCalledTimes(3)
      })

      const callback = getListenerCallback('blocks:changed')
      callback({ payload: { changed_page_ids: ['PAGE_1'] } })

      // Targeted: PAGE_1 reloads + re-anchors; PAGE_2 is skipped.
      expect(mockLoad).toHaveBeenCalledTimes(1)
      expect(mockLoad2).not.toHaveBeenCalled()
      expect(mockReanchorUndo).toHaveBeenCalledWith('PAGE_1')
      expect(mockReanchorUndo).not.toHaveBeenCalledWith('PAGE_2')
      // Same resolve-preload side effect as sync:complete, including the
      // #3321 targeted set.
      expect(mockPreload).toHaveBeenCalledWith('SPACE_TEST', true, new Set(['PAGE_1']))

      unmount()
    })

    it('reloads ALL mounted stores when changed_page_ids is empty (fallback)', async () => {
      const { unmount } = renderHook(() => useSyncEvents())

      await vi.waitFor(() => {
        expect(mockListen).toHaveBeenCalledTimes(3)
      })

      const callback = getListenerCallback('blocks:changed')
      // Empty set (e.g. the written block had no resolvable page ancestor) →
      // fall back to reloading everything, exactly like sync:complete.
      callback({ payload: { changed_page_ids: [] } })

      expect(mockLoad).toHaveBeenCalledTimes(1)
      expect(mockLoad2).toHaveBeenCalledTimes(1)

      unmount()
    })

    // A typing commit sends one; a reload would remount the editor.
    it("drops only the named domain's caches for a local commit, reloading no page", async () => {
      const changes: NameChange[] = []
      const unsubscribe = subscribeToNameChanges((c) => changes.push(c))
      const structureBefore = getRecordedGraphStructureChanges()
      const attachmentsBefore = getAttachmentInvalidationKey()
      const { unmount } = renderHook(() => useSyncEvents())
      await vi.waitFor(() => {
        expect(mockListen).toHaveBeenCalledTimes(3)
      })

      getListenerCallback('blocks:changed')({
        payload: {
          changed_page_ids: ['PAGE_1'],
          local_ops_appended: true,
          domains: ['names'],
          local_command: true,
        },
      })

      expect(changes).toEqual([{ kind: 'invalidated' }])
      expect(getRecordedGraphStructureChanges()).toBe(structureBefore)
      expect(getAttachmentInvalidationKey()).toBe(attachmentsBefore)
      expect(mockLoad).not.toHaveBeenCalled()
      expect(mockLoad2).not.toHaveBeenCalled()
      expect(mockReanchorUndo).not.toHaveBeenCalled()
      expect(mockPreload).not.toHaveBeenCalled()

      unsubscribe()
      unmount()
    })

    it('drops every cache for a local commit that names no domains, reloading no page', async () => {
      const changes: NameChange[] = []
      const unsubscribe = subscribeToNameChanges((c) => changes.push(c))
      const structureBefore = getRecordedGraphStructureChanges()
      const attachmentsBefore = getAttachmentInvalidationKey()
      const { unmount } = renderHook(() => useSyncEvents())
      await vi.waitFor(() => {
        expect(mockListen).toHaveBeenCalledTimes(3)
      })

      getListenerCallback('blocks:changed')({
        payload: { changed_page_ids: ['PAGE_1'], local_ops_appended: true, local_command: true },
      })

      expect(changes).toEqual([{ kind: 'invalidated' }])
      expect(getRecordedGraphStructureChanges()).toBe(structureBefore + 1)
      expect(getAttachmentInvalidationKey()).toBe(attachmentsBefore + 1)
      expect(mockLoad).not.toHaveBeenCalled()
      expect(mockLoad2).not.toHaveBeenCalled()
      expect(mockReanchorUndo).not.toHaveBeenCalled()
      expect(mockPreload).not.toHaveBeenCalled()

      unsubscribe()
      unmount()
    })

    it('refreshes the space list (#5283)', async () => {
      const { unmount } = renderHook(() => useSyncEvents())
      await vi.waitFor(() => {
        expect(mockListen).toHaveBeenCalledTimes(3)
      })
      mockRefreshSpaces.mockClear()

      getListenerCallback('blocks:changed')({ payload: { changed_page_ids: ['PAGE_1'] } })

      expect(mockRefreshSpaces).toHaveBeenCalledTimes(1)
      unmount()
    })

    // An MCP write is out-of-band exactly like an inbound sync: no
    // local surface announces its renames/deletes on the name-change bus.
    it('invalidates the picker name caches (#4007)', async () => {
      const changes: NameChange[] = []
      const unsubscribe = subscribeToNameChanges((c) => changes.push(c))
      const { unmount } = renderHook(() => useSyncEvents())

      await vi.waitFor(() => {
        expect(mockListen).toHaveBeenCalledTimes(3)
      })

      getListenerCallback('blocks:changed')({ payload: { changed_page_ids: ['PAGE_1'] } })

      expect(changes).toEqual([{ kind: 'invalidated' }])

      unsubscribe()
      unmount()
    })

    // MCP `create_tag` names the tag, which no page owns.
    it('reloads no page store for an id none holds, and still drops the picker name caches', async () => {
      const changes: NameChange[] = []
      const unsubscribe = subscribeToNameChanges((c) => changes.push(c))
      const { unmount } = renderHook(() => useSyncEvents())

      await vi.waitFor(() => {
        expect(mockListen).toHaveBeenCalledTimes(3)
      })

      getListenerCallback('blocks:changed')({ payload: { changed_page_ids: ['TAG_1'] } })

      expect(mockLoad).not.toHaveBeenCalled()
      expect(mockLoad1Embed).not.toHaveBeenCalled()
      expect(mockLoad2).not.toHaveBeenCalled()
      expect(changes).toEqual([{ kind: 'invalidated' }])

      unsubscribe()
      unmount()
    })

    it('does NOT toast or touch the sync store (no ops counter)', async () => {
      const { unmount } = renderHook(() => useSyncEvents())

      await vi.waitFor(() => {
        expect(mockListen).toHaveBeenCalledTimes(3)
      })

      const callback = getListenerCallback('blocks:changed')
      callback({ payload: { changed_page_ids: ['PAGE_1'] } })

      // Unlike sync:complete, blocks:changed carries no ops counts and shows
      // no toast — it is a pure reconciliation signal.
      expect(mockSetState).not.toHaveBeenCalled()

      unmount()
    })
  })

  describe('sync:error handler', () => {
    // Only a pressed sync's failure is toasted; most cases here are one.
    beforeEach(() => {
      pressedSyncPeers.add('device-42')
    })

    it('sets error state with message', async () => {
      const { unmount } = renderHook(() => useSyncEvents())

      await vi.waitFor(() => {
        expect(mockListen).toHaveBeenCalledTimes(3)
      })

      const callback = getListenerCallback('sync:error')
      callback({
        payload: {
          type: 'error',
          message: 'Connection timed out',
          remote_device_id: 'device-42',
        },
      })

      expect(mockSetState).toHaveBeenCalledWith('error', 'Connection timed out', 'device-42')

      unmount()
    })

    it('shows error toast with message', async () => {
      const { unmount } = renderHook(() => useSyncEvents())

      await vi.waitFor(() => {
        expect(mockListen).toHaveBeenCalledTimes(3)
      })

      const callback = getListenerCallback('sync:error')
      callback({
        payload: {
          type: 'error',
          message: 'Connection timed out',
          remote_device_id: 'device-42',
        },
      })

      expect(mockedToastError).toHaveBeenCalledWith(
        'Sync failed: Connection timed out',
        // sync:error fires per failing sync attempt — dedup so a flaky
        // network doesn't stack a toast per retry.
        expect.objectContaining({ id: 'sync-error' }),
      )

      unmount()
    })

    it("leaves a background session's failure to the Sync button (#6870)", async () => {
      pressedSyncPeers.clear()
      const { unmount } = renderHook(() => useSyncEvents())

      await vi.waitFor(() => {
        expect(mockListen).toHaveBeenCalledTimes(3)
      })

      getListenerCallback('sync:error')({
        payload: {
          type: 'error',
          message: 'Connection timed out',
          remote_device_id: 'device-42',
        },
      })

      expect(mockSetState).toHaveBeenCalledWith('error', 'Connection timed out', 'device-42')
      expect(mockedToastError).not.toHaveBeenCalled()
      expect(mockedAnnounce).not.toHaveBeenCalled()

      unmount()
    })

    // Android does not update itself, so the mismatch toast says where.
    describe('#6538 the version-mismatch toast on Android links the releases page', () => {
      const mismatch = {
        payload: {
          type: 'error',
          message: 'peer engine format v3 incompatible with local v4',
          remote_device_id: 'device-42',
          code: 'engine_format_mismatch',
          peer_is_older: false,
        },
      }
      const originalUA = navigator.userAgent

      afterEach(() => {
        Object.defineProperty(navigator, 'userAgent', { configurable: true, get: () => originalUA })
      })

      it('adds an action that opens the releases page on Android', async () => {
        Object.defineProperty(navigator, 'userAgent', {
          configurable: true,
          get: () => 'Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile Safari/537.36',
        })
        const { unmount } = renderHook(() => useSyncEvents())
        await vi.waitFor(() => expect(mockListen).toHaveBeenCalledTimes(3))

        getListenerCallback('sync:error')(mismatch)

        const opts = mockedToastError.mock.calls[0]?.[1] as {
          action?: { label: string; onClick: () => void }
        }
        expect(opts.action?.label).toBe('Open releases page')
        opts.action?.onClick()
        expect(mockOpenUrl).toHaveBeenCalledExactlyOnceWith(
          'https://github.com/jfolcini/agaric/releases/latest',
        )
        unmount()
      })

      it('adds no action to other sync errors on Android', async () => {
        Object.defineProperty(navigator, 'userAgent', {
          configurable: true,
          get: () => 'Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile Safari/537.36',
        })
        const { unmount } = renderHook(() => useSyncEvents())
        await vi.waitFor(() => expect(mockListen).toHaveBeenCalledTimes(3))

        getListenerCallback('sync:error')({
          payload: { type: 'error', message: 'connection lost', remote_device_id: 'device-42' },
        })

        const opts = mockedToastError.mock.calls[0]?.[1] as { action?: unknown }
        expect(opts.action).toBeUndefined()
        unmount()
      })

      it('leaves the toast unchanged on desktop', async () => {
        const { unmount } = renderHook(() => useSyncEvents())
        await vi.waitFor(() => expect(mockListen).toHaveBeenCalledTimes(3))

        getListenerCallback('sync:error')(mismatch)

        const opts = mockedToastError.mock.calls[0]?.[1] as { action?: unknown }
        expect(opts.action).toBeUndefined()
        unmount()
      })
    })

    // A peer on another engine format. The responder knows both
    // formats and the initiator reads the refusal frame, so either device names
    // the one to update, and the peer when the store knows its name.
    describe('#6523 a version mismatch names the device to update', () => {
      const mismatch = (peerIsOlder: boolean) => ({
        payload: {
          type: 'error',
          message: 'peer engine format v3 incompatible with local v4',
          remote_device_id: 'device-42',
          code: 'engine_format_mismatch',
          peer_is_older: peerIsOlder,
        },
      })

      it.each([
        [true, 'sync.versionMismatchUpdatePeer'],
        [false, 'sync.versionMismatchUpdateThisDevice'],
      ])('with peer_is_older %s, names the peer in the store and the toast', async (older, key) => {
        mockSyncPeers.push({ peerId: 'device-42', name: 'Pixel 8' })
        const { unmount } = renderHook(() => useSyncEvents())
        await vi.waitFor(() => expect(mockListen).toHaveBeenCalledTimes(3))

        getListenerCallback('sync:error')(mismatch(older))

        const sentence = t(key, { peer: 'Pixel 8' })
        expect(mockSetState).toHaveBeenCalledExactlyOnceWith('error', sentence, 'device-42')
        expect(mockedToastError).toHaveBeenCalledWith(
          t('sync.failed', { message: sentence }),
          expect.objectContaining({ id: 'sync-error' }),
        )
        unmount()
      })

      it.each([
        [true, 'sync.versionMismatchUpdatePeerUnnamed'],
        [false, 'sync.versionMismatchUpdateThisDeviceUnnamed'],
      ])(
        'with peer_is_older %s, says "the other device" for a peer with no name',
        async (older, key) => {
          mockSyncPeers.push({ peerId: 'device-42', name: null })
          const { unmount } = renderHook(() => useSyncEvents())
          await vi.waitFor(() => expect(mockListen).toHaveBeenCalledTimes(3))

          getListenerCallback('sync:error')(mismatch(older))

          expect(mockSetState).toHaveBeenCalledExactlyOnceWith('error', t(key), 'device-42')
          unmount()
        },
      )

      it('offers no releases action on Android when the other device is the one to update', async () => {
        const originalUA = navigator.userAgent
        Object.defineProperty(navigator, 'userAgent', {
          configurable: true,
          get: () => 'Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile Safari/537.36',
        })
        try {
          const { unmount } = renderHook(() => useSyncEvents())
          await vi.waitFor(() => expect(mockListen).toHaveBeenCalledTimes(3))

          getListenerCallback('sync:error')(mismatch(true))
          getListenerCallback('sync:error')(mismatch(false))

          const actions = mockedToastError.mock.calls.map(
            (call) => (call[1] as { action?: { label: string } }).action?.label,
          )
          expect(actions).toEqual([undefined, t('help.updateOpenReleasesButton')])
          unmount()
        } finally {
          Object.defineProperty(navigator, 'userAgent', {
            configurable: true,
            get: () => originalUA,
          })
        }
      })
    })

    // A peer that synced before closed the session without answering
    // our HeadExchange: how a build without the refusal frame ends a mismatch.
    describe('#6523 an unanswered handshake says to check the versions', () => {
      const unanswered = {
        payload: {
          type: 'error',
          message: 'Sync failed: [transport::session] read length prefix: stream finished early',
          remote_device_id: 'device-42',
          code: 'handshake_unanswered',
        },
      }

      it('names a peer the store knows, in the store and the toast', async () => {
        mockSyncPeers.push({ peerId: 'device-42', name: 'Pixel 8' })
        const { unmount } = renderHook(() => useSyncEvents())
        await vi.waitFor(() => expect(mockListen).toHaveBeenCalledTimes(3))

        getListenerCallback('sync:error')(unanswered)

        const sentence = t('sync.handshakeUnanswered', { peer: 'Pixel 8' })
        expect(mockSetState).toHaveBeenCalledExactlyOnceWith('error', sentence, 'device-42')
        expect(mockedToastError).toHaveBeenCalledWith(
          t('sync.failed', { message: sentence }),
          expect.objectContaining({ id: 'sync-error' }),
        )
        unmount()
      })

      it('words it without a name for a peer with none', async () => {
        mockSyncPeers.push({ peerId: 'device-42', name: null })
        const { unmount } = renderHook(() => useSyncEvents())
        await vi.waitFor(() => expect(mockListen).toHaveBeenCalledTimes(3))

        getListenerCallback('sync:error')(unanswered)

        expect(mockSetState).toHaveBeenCalledExactlyOnceWith(
          'error',
          t('sync.handshakeUnansweredUnnamed'),
          'device-42',
        )
        unmount()
      })
    })

    // The other device holds changes this device made and no longer
    // has (an older backup was restored here). The sentence gives the cause
    // and the recovery; the raw text is for the log.
    describe('#6523 a device that forked its own history is told why and what to do', () => {
      const forked = {
        payload: {
          type: 'error',
          message:
            'Sync failed: Invalid operation: loro-snapshot catch-up: peer snapshot for space S could not be merged',
          remote_device_id: 'device-42',
          code: 'own_history_fork',
        },
      }

      it('names a peer the store knows, in the store and the toast', async () => {
        mockSyncPeers.push({ peerId: 'device-42', name: 'Pixel 8' })
        const { unmount } = renderHook(() => useSyncEvents())
        await vi.waitFor(() => expect(mockListen).toHaveBeenCalledTimes(3))

        getListenerCallback('sync:error')(forked)

        const sentence = t('sync.ownHistoryFork', { peer: 'Pixel 8' })
        expect(sentence).toContain('Pixel 8')
        expect(mockSetState).toHaveBeenCalledExactlyOnceWith('error', sentence, 'device-42')
        expect(mockedToastError).toHaveBeenCalledWith(
          t('sync.failed', { message: sentence }),
          expect.objectContaining({ id: 'sync-error' }),
        )
        unmount()
      })

      it('words it without a name for a peer with none', async () => {
        mockSyncPeers.push({ peerId: 'device-42', name: null })
        const { unmount } = renderHook(() => useSyncEvents())
        await vi.waitFor(() => expect(mockListen).toHaveBeenCalledTimes(3))

        getListenerCallback('sync:error')(forked)

        expect(mockSetState).toHaveBeenCalledExactlyOnceWith(
          'error',
          t('sync.ownHistoryForkUnnamed'),
          'device-42',
        )
        unmount()
      })
    })

    // The same fork seen from the other device: this one holds changes
    // the peer made and lost, so the sentence sends the user to the peer.
    describe('#7065 the peer of a device that forked its own history is told why and what to do', () => {
      const peerForked = {
        payload: {
          type: 'error',
          message:
            "Sync failed: the peer's snapshot reuses operation ids this device holds with other content, and a snapshot cannot merge that",
          remote_device_id: 'device-42',
          code: 'peer_history_fork',
        },
      }

      it('names a peer the store knows, in the store and the toast', async () => {
        mockSyncPeers.push({ peerId: 'device-42', name: 'Pixel 8' })
        const { unmount } = renderHook(() => useSyncEvents())
        await vi.waitFor(() => expect(mockListen).toHaveBeenCalledTimes(3))

        getListenerCallback('sync:error')(peerForked)

        const sentence = t('sync.peerHistoryFork', { peer: 'Pixel 8' })
        expect(sentence).toContain('Export the notes from Pixel 8')
        expect(mockSetState).toHaveBeenCalledExactlyOnceWith('error', sentence, 'device-42')
        expect(mockedToastError).toHaveBeenCalledWith(
          t('sync.failed', { message: sentence }),
          expect.objectContaining({ id: 'sync-error' }),
        )
        unmount()
      })

      it('words it without a name for a peer with none', async () => {
        mockSyncPeers.push({ peerId: 'device-42', name: null })
        const { unmount } = renderHook(() => useSyncEvents())
        await vi.waitFor(() => expect(mockListen).toHaveBeenCalledTimes(3))

        getListenerCallback('sync:error')(peerForked)

        const sentence = t('sync.peerHistoryForkUnnamed')
        expect(sentence).toContain('Export the notes from the other device')
        expect(mockSetState).toHaveBeenCalledExactlyOnceWith('error', sentence, 'device-42')
        unmount()
      })
    })

    // A paired device that neither answers nor announces itself is
    // away. The status says so; nothing failed, so only a press is told.
    describe('#6523 an away peer reads as waiting, not as a failure', () => {
      const away = (code?: 'peer_away') => ({
        payload: {
          type: 'error',
          message:
            'Waiting for the peer: it did not answer, and it is not announcing itself on the network',
          remote_device_id: 'device-42',
          ...(code === undefined ? {} : { code }),
        },
      })

      it('sets the waiting state for that peer, with no toast or announcement of a background sync', async () => {
        pressedSyncPeers.clear()
        const { unmount } = renderHook(() => useSyncEvents())
        await vi.waitFor(() => expect(mockListen).toHaveBeenCalledTimes(3))

        getListenerCallback('sync:error')(away('peer_away'))

        expect(mockSetWaiting).toHaveBeenCalledExactlyOnceWith('device-42')
        expect(mockSetState).not.toHaveBeenCalled()
        expect(mockedToastError).not.toHaveBeenCalled()
        expect(toastMock.info).not.toHaveBeenCalled()
        expect(mockedAnnounce).not.toHaveBeenCalled()
        unmount()
      })

      it.each([
        ['Pixel 8', 'Pixel 8 was not found on this network'],
        [null, 'device-42 was not found on this network'],
      ])(
        'tells a user who pressed Sync that it was not found, by name (%s) (#7629)',
        async (name, text) => {
          mockSyncPeers.push({ peerId: 'device-42', name })
          const { unmount } = renderHook(() => useSyncEvents())
          await vi.waitFor(() => expect(mockListen).toHaveBeenCalledTimes(3))

          getListenerCallback('sync:error')(away('peer_away'))

          expect(mockSetWaiting).toHaveBeenCalledExactlyOnceWith('device-42')
          expect(toastMock.info).toHaveBeenCalledExactlyOnceWith(
            text,
            expect.objectContaining({ id: 'sync-peer-away:device-42' }),
          )
          expect(mockedToastError).not.toHaveBeenCalled()
          unmount()
        },
      )

      it('the same text without the code is still a failure', async () => {
        const { unmount } = renderHook(() => useSyncEvents())
        await vi.waitFor(() => expect(mockListen).toHaveBeenCalledTimes(3))

        getListenerCallback('sync:error')(away())

        const { message } = away().payload
        expect(mockSetWaiting).not.toHaveBeenCalled()
        expect(mockSetState).toHaveBeenCalledExactlyOnceWith('error', message, 'device-42')
        expect(mockedToastError).toHaveBeenCalledWith(
          t('sync.failed', { message }),
          expect.objectContaining({ id: 'sync-error' }),
        )
        unmount()
      })
    })

    // The device row's Cancel ends the session with an error coded
    // `cancelled`. The user asked for that; nothing failed.
    describe('#5739 a user cancel reads as idle', () => {
      const ended = (code?: 'cancelled') => ({
        payload: {
          type: 'error',
          message: 'Sync cancelled: the peer had not answered the dial',
          remote_device_id: 'device-42',
          ...(code === undefined ? {} : { code }),
        },
      })

      it('sets the store idle, with no failure toast or announcement', async () => {
        const { unmount } = renderHook(() => useSyncEvents())
        await vi.waitFor(() => expect(mockListen).toHaveBeenCalledTimes(3))

        getListenerCallback('sync:error')(ended('cancelled'))

        expect(mockSetState).toHaveBeenCalledWith('idle')
        expect(mockSetState).not.toHaveBeenCalledWith('error', expect.anything(), expect.anything())
        expect(mockedToastError).not.toHaveBeenCalled()
        expect(mockedAnnounce).not.toHaveBeenCalled()
        unmount()
      })

      it('the same text without the code is still a failure', async () => {
        const { unmount } = renderHook(() => useSyncEvents())
        await vi.waitFor(() => expect(mockListen).toHaveBeenCalledTimes(3))

        getListenerCallback('sync:error')(ended())

        const { message } = ended().payload
        expect(mockSetState).toHaveBeenCalledWith('error', message, 'device-42')
        expect(mockedToastError).toHaveBeenCalledWith(
          `Sync failed: ${message}`,
          expect.objectContaining({ id: 'sync-error' }),
        )
        // The toast is announced by the toaster's live region; not twice.
        expect(mockedAnnounce).not.toHaveBeenCalled()
        unmount()
      })
    })

    // ---------------------------------------------------------------------
    // A pairing-window refusal is the handshake working, not a
    // failed sync.
    //
    // Both dialogs arm their pending-pairing marker the moment they open, so
    // the two devices dial and refuse each other BEFORE either user has typed
    // a passphrase. Both users then read a red "Sync failed: pairing
    // passphrase proof required" at the exact moment they are being asked to
    // trust the pairing flow — and since #3491 the device that *detects* the
    // mismatch raises the same string locally, so one doomed cross-dial
    // toasted on both ends.
    //
    // The store write is asserted alongside the missing toast in every case,
    // because suppressing the event outright would be the wrong fix: that
    // store value is the signal `PairingDialog` reads to say "wrong code",
    // and losing it costs the joiner a five-minute timeout that then blames
    // an expired code.
    // ---------------------------------------------------------------------
    describe('#3505 pairing-window rejections are not sync failures', () => {
      it.each([
        ['pairing passphrase proof required', 'the #855 proof gate refusing a mistyped code'],
        [
          'peer not paired with this device',
          "the unpaired-device gate refusing a stranger's probe, or a lapsed host",
        ],
        [
          'Sync failed: sync ended in terminal state: Failed("pairing passphrase proof required")',
          "the daemon's own generic wrapper, should one ever reach the UI again",
        ],
      ])('%s: sets the store error but raises no toast', async (message) => {
        const { unmount } = renderHook(() => useSyncEvents())
        await vi.waitFor(() => expect(mockListen).toHaveBeenCalledTimes(3))

        getListenerCallback('sync:error')({
          payload: { type: 'error', message, remote_device_id: 'device-42' },
        })

        expect(mockSetState).toHaveBeenCalledWith('error', message, 'device-42')
        expect(mockedToastError).not.toHaveBeenCalled()
        expect(mockedAnnounce).not.toHaveBeenCalledWith('Sync failed')

        unmount()
      })

      it('still toasts an ordinary sync failure that merely mentions pairing', async () => {
        const { unmount } = renderHook(() => useSyncEvents())
        await vi.waitFor(() => expect(mockListen).toHaveBeenCalledTimes(3))

        // The suppression keys on the responder's exact wire texts. A failure
        // whose prose happens to be *about* pairing is still a failure, and a
        // `pairing`-anywhere heuristic would have swallowed it.
        const message = 'Connection failed: peer did not answer within 30s while pairing'
        getListenerCallback('sync:error')({
          payload: { type: 'error', message, remote_device_id: 'device-42' },
        })

        expect(mockedToastError).toHaveBeenCalledWith(
          `Sync failed: ${message}`,
          expect.objectContaining({ id: 'sync-error' }),
        )

        unmount()
      })
    })
  })

  describe('listen rejection (#447)', () => {
    it('handles listen() promise rejection without crashing', async () => {
      mockListen.mockRejectedValue(new Error('IPC unavailable'))

      const { unmount } = renderHook(() => useSyncEvents())

      // Wait for all three listen() calls to be issued (positive observable),
      // then drain the rejected-promise microtask chain so each .catch() handler
      // runs before we assert the negative.
      await vi.waitFor(() => expect(mockListen).toHaveBeenCalledTimes(3))
      await Promise.resolve()
      await Promise.resolve()

      // Should not crash — hook catches the rejection internally
      // Unlisten should not be called since listen never resolved
      expect(mockUnlisten).not.toHaveBeenCalled()

      unmount()
    })
  })

  // Screen-reader announcements paired with sync toast feedback
  describe('screen reader announcements', () => {
    // The assistive-technology twin of the silent no-op sync. A screen
    // reader user must not be read "changes received from sync" once a minute
    // on a converged pair any more than a sighted user should see the toast.
    it('announces nothing on a converged no-op sync (#4305)', async () => {
      const { unmount } = renderHook(() => useSyncEvents())

      await vi.waitFor(() => {
        expect(mockListen).toHaveBeenCalledTimes(3)
      })

      getListenerCallback('sync:complete')({
        payload: {
          type: 'complete',
          remote_device_id: 'device-42',
          ops_received: 2,
          ops_sent: 0,
          changed_blocks: 0,
        },
      })

      expect(mockedAnnounce).not.toHaveBeenCalled()

      unmount()
    })

    // The failure toast is announced by the toaster's live region; a second
    // announcement said it twice.
    it('says a pressed sync failed through the toast alone', async () => {
      pressedSyncPeers.add('device-42')
      const { unmount } = renderHook(() => useSyncEvents())

      await vi.waitFor(() => {
        expect(mockListen).toHaveBeenCalledTimes(3)
      })

      const callback = getListenerCallback('sync:error')
      callback({
        payload: {
          type: 'error',
          message: 'Connection timed out',
          remote_device_id: 'device-42',
        },
      })

      expect(mockedToastError).toHaveBeenCalledWith(
        'Sync failed: Connection timed out',
        expect.objectContaining({ id: 'sync-error' }),
      )
      expect(mockedAnnounce).not.toHaveBeenCalled()

      unmount()
    })
  })

  // An out-of-band write refreshes the task panels, the journal's
  // day→page map and the persisted title copies, whichever of
  // the two events carries it.
  describe.each([
    [
      'sync:complete',
      (changedPageIds?: string[]) => ({
        type: 'complete',
        remote_device_id: 'device-42',
        ops_received: 1,
        ops_sent: 0,
        changed_blocks: 1,
        ...(changedPageIds && { changed_page_ids: changedPageIds }),
      }),
    ],
    [
      'blocks:changed',
      (changedPageIds?: string[]) => (changedPageIds ? { changed_page_ids: changedPageIds } : {}),
    ],
  ])('%s refreshes what reads the changed blocks', (eventName, payloadFor) => {
    async function fire(changedPageIds?: string[]): Promise<{ unmount: () => void }> {
      const hook = renderHook(() => useSyncEvents())
      await vi.waitFor(() => {
        expect(mockListen).toHaveBeenCalledTimes(3)
      })
      act(() => {
        getListenerCallback(eventName)({ payload: payloadFor(changedPageIds) })
      })
      return hook
    }

    function holdInTabsAndRecents(entries: Array<{ pageId: string; title: string }>): void {
      const tabs: Tab[] = [{ id: '0', pageStack: entries, label: entries.at(-1)?.title ?? '' }]
      useTabsStore.setState({
        tabs,
        activeTabIndex: 0,
        tabsBySpace: { SPACE_TEST: tabs },
        activeTabIndexBySpace: { SPACE_TEST: 0 },
      })
      useRecentPagesStore.setState({
        recentPages: entries,
        recentPagesBySpace: { SPACE_TEST: entries },
      })
    }

    function heldTitles(): { tabs: string[]; label: string; recents: string[] } {
      const tab = useTabsStore.getState().tabs[0]
      return {
        tabs: tab?.pageStack.map((entry) => entry.title) ?? [],
        label: tab?.label ?? '',
        recents: (useRecentPagesStore.getState().recentPagesBySpace['SPACE_TEST'] ?? []).map(
          (ref) => ref.title,
        ),
      }
    }

    it('drops every derived cache, attachments included (#5256, #5258, #6049)', async () => {
      const { unmount } = await fire(['PAGE_1'])

      expect(vi.mocked(invalidateDerivedCaches)).toHaveBeenCalledTimes(1)

      unmount()
    })

    it('retitles a renamed page in the tabs and recents, leaving pages outside the set (#5242)', async () => {
      holdInTabsAndRecents([
        { pageId: 'PAGE_2', title: 'Untouched' },
        { pageId: 'PAGE_1', title: 'Foo' },
      ])
      mockResolvedPages.set('PAGE_1', { title: 'Bar', deleted: false })
      mockResolvedPages.set('PAGE_2', { title: 'Renamed elsewhere', deleted: false })
      const { unmount } = await fire(['PAGE_1'])

      await vi.waitFor(() => {
        expect(heldTitles()).toEqual({
          tabs: ['Untouched', 'Bar'],
          label: 'Bar',
          recents: ['Untouched', 'Bar'],
        })
      })

      unmount()
    })

    it('retitles a renamed page in a closed tab, which reopens with the titles it holds', async () => {
      const closed: Tab = {
        id: '1',
        pageStack: [{ pageId: 'PAGE_1', title: 'Foo' }],
        label: 'Foo',
      }
      useTabsStore.setState({ closedTabs: [{ tab: closed, index: 0, spaceKey: 'SPACE_TEST' }] })
      mockResolvedPages.set('PAGE_1', { title: 'Bar', deleted: false })
      const { unmount } = await fire(['PAGE_1'])

      await vi.waitFor(() => {
        expect(useTabsStore.getState().closedTabs.map(({ tab }) => tab.label)).toEqual(['Bar'])
      })

      unmount()
    })

    it('with no changed ids compares every held page, skipping trashed and unresolved ones (#5242)', async () => {
      holdInTabsAndRecents([
        { pageId: 'PAGE_TRASHED', title: 'Trashed' },
        { pageId: 'PAGE_UNKNOWN', title: 'Unknown' },
        { pageId: 'PAGE_1', title: 'Foo' },
      ])
      mockResolvedPages.set('PAGE_TRASHED', { title: 'Renamed then trashed', deleted: true })
      mockResolvedPages.set('PAGE_1', { title: 'Bar', deleted: false })
      const { unmount } = await fire()

      await vi.waitFor(() => {
        expect(heldTitles()).toEqual({
          tabs: ['Trashed', 'Unknown', 'Bar'],
          label: 'Bar',
          recents: ['Trashed', 'Unknown', 'Bar'],
        })
      })

      unmount()
    })
  })
})
