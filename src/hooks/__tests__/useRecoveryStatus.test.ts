import { act, renderHook, waitFor } from '@testing-library/react'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  RECOVERY_DEGRADED_EVENT,
  RECOVERY_DEGRADED_TOAST_ID,
  RESTORE_GIVEN_UP_TOAST_ID,
  SYNC_QUARANTINED_TOAST_ID,
  showRecoveryDegradedBanner,
  showRestoreGivenUpToast,
  showSyncQuarantinedToast,
  useRecoveryStatus,
} from '@/hooks/useRecoveryStatus'
import type { RecoveryStatus } from '@/lib/bindings'
import { useBootStore } from '@/stores/boot'
import { useNavigationStore } from '@/stores/navigation'

// -- Hoisted mocks ------------------------------------------------------------

const { mockUnlisten, mockListen, mockGetRecoveryStatus } = vi.hoisted(() => {
  const unlisten = vi.fn()
  const listen = vi.fn().mockResolvedValue(unlisten)
  const getRecoveryStatus = vi.fn()
  return { mockUnlisten: unlisten, mockListen: listen, mockGetRecoveryStatus: getRecoveryStatus }
})

vi.mock('@tauri-apps/api/event', () => ({
  listen: (...args: unknown[]) => mockListen(...args),
}))

vi.mock('@/lib/bindings', () => ({
  commands: {
    getRecoveryStatus: (...args: unknown[]) => mockGetRecoveryStatus(...args),
  },
}))

/** Wrap a value in the `Result`-shaped IPC envelope `commands.*` returns. */
const ok = <T>(data: T) => ({ status: 'ok' as const, data })

// `sonner` is mocked globally via test-setup.ts → src/__tests__/mocks/sonner.ts.

const HEALTHY: RecoveryStatus = {
  degraded: false,
  replay_errors: [],
  sync_quarantined_this_boot: 0,
  restore_given_up: null,
}
const DEGRADED: RecoveryStatus = {
  degraded: true,
  replay_errors: ['replay aborted: op_log spans 2 devices'],
  sync_quarantined_this_boot: 0,
  restore_given_up: null,
}

// -- Setup / teardown ---------------------------------------------------------

let hadTauriInternals: boolean

beforeEach(() => {
  vi.clearAllMocks()
  hadTauriInternals = '__TAURI_INTERNALS__' in window
  if (!hadTauriInternals) {
    Object.defineProperty(window, '__TAURI_INTERNALS__', {
      value: {},
      writable: true,
      configurable: true,
    })
  }
  mockListen.mockResolvedValue(mockUnlisten)
  mockGetRecoveryStatus.mockResolvedValue(ok(HEALTHY))
  useBootStore.setState({ state: 'ready' })
})

afterEach(() => {
  if (!hadTauriInternals) {
    delete (window as any).__TAURI_INTERNALS__
  }
})

function getListenerCallback(eventName: string): (event: { payload: unknown }) => void {
  const call = mockListen.mock.calls.find((c) => c[0] === eventName)
  if (!call) throw new Error(`No listener registered for "${eventName}"`)
  return call[1] as (event: { payload: unknown }) => void
}

// =============================================================================
// Tests
// =============================================================================

describe('event-name constant pinned', () => {
  it('matches the Rust EVENT_RECOVERY_DEGRADED string', () => {
    // src-tauri/agaric-sync/src/recovery/mod.rs hard-codes this — keep both in sync.
    expect(RECOVERY_DEGRADED_EVENT).toBe('recovery:degraded')
  })
})

describe('showRecoveryDegradedBanner', () => {
  it('shows a persistent, deduped warning when degraded', () => {
    showRecoveryDegradedBanner(DEGRADED)
    expect(toast.warning).toHaveBeenCalledTimes(1)
    const opts = vi.mocked(toast.warning).mock.calls[0]?.[1]
    expect(opts).toMatchObject({
      id: RECOVERY_DEGRADED_TOAST_ID,
      duration: Number.POSITIVE_INFINITY,
    })
  })

  it('stays silent on a healthy boot — no signal, no noise', () => {
    showRecoveryDegradedBanner(HEALTHY)
    expect(toast.warning).not.toHaveBeenCalled()
  })
})

describe('useRecoveryStatus — live event', () => {
  it('registers a listener for recovery:degraded when in Tauri', () => {
    renderHook(() => useRecoveryStatus())
    expect(mockListen).toHaveBeenCalledWith(RECOVERY_DEGRADED_EVENT, expect.any(Function))
  })

  it('shows the banner when the backend emits a degraded payload', () => {
    renderHook(() => useRecoveryStatus())
    getListenerCallback(RECOVERY_DEGRADED_EVENT)({ payload: DEGRADED })
    expect(toast.warning).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ id: RECOVERY_DEGRADED_TOAST_ID }),
    )
  })

  it.each([[{ not: 'a status' }], [{ degraded: 'yes' }], [null], ['degraded']])(
    'ignores the malformed event payload %j without throwing',
    (payload) => {
      renderHook(() => useRecoveryStatus())
      const cb = getListenerCallback(RECOVERY_DEGRADED_EVENT)
      expect(() => cb({ payload })).not.toThrow()
      expect(toast.warning).not.toHaveBeenCalled()
    },
  )
})

describe('useRecoveryStatus — mount backfill', () => {
  it('queries getRecoveryStatus and shows the banner on a degraded boot', async () => {
    // The live event is emitted by the backend before this listener
    // registers, so the backfill is the path that actually surfaces a
    // degraded boot in practice.
    mockGetRecoveryStatus.mockResolvedValue(ok(DEGRADED))
    renderHook(() => useRecoveryStatus())
    await waitFor(() => expect(mockGetRecoveryStatus).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(toast.warning).toHaveBeenCalledTimes(1))
  })

  it('does not show a banner when the backfill reports a healthy boot', async () => {
    mockGetRecoveryStatus.mockResolvedValue(ok(HEALTHY))
    renderHook(() => useRecoveryStatus())
    await waitFor(() => expect(mockGetRecoveryStatus).toHaveBeenCalledTimes(1))
    expect(toast.warning).not.toHaveBeenCalled()
  })

  it('swallows a rejected backfill query', async () => {
    mockGetRecoveryStatus.mockRejectedValue(new Error('ipc down'))
    renderHook(() => useRecoveryStatus())
    await waitFor(() => expect(mockGetRecoveryStatus).toHaveBeenCalledTimes(1))
    expect(toast.warning).not.toHaveBeenCalled()
  })

  it('the live event and the backfill collapse into one deduped toast', async () => {
    // Both fire with the same fixed id, so sonner shows a single banner —
    // here we assert both code paths target the same dedup id.
    mockGetRecoveryStatus.mockResolvedValue(ok(DEGRADED))
    renderHook(() => useRecoveryStatus())
    getListenerCallback(RECOVERY_DEGRADED_EVENT)({ payload: DEGRADED })
    await waitFor(() => expect(mockGetRecoveryStatus).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(toast.warning).toHaveBeenCalledTimes(2))
    for (const [, opts] of vi.mocked(toast.warning).mock.calls) {
      expect(opts).toMatchObject({ id: RECOVERY_DEGRADED_TOAST_ID })
    }
  })
})

describe('useRecoveryStatus — a backend still starting', () => {
  it('asks once the start is over, not while every command is still refused', async () => {
    useBootStore.setState({ state: 'booting' })
    mockGetRecoveryStatus.mockResolvedValue(ok(DEGRADED))
    renderHook(() => useRecoveryStatus())
    // A tick for an effect that asked at mount to have done so.
    await act(async () => {})
    expect(mockGetRecoveryStatus).not.toHaveBeenCalled()

    act(() => useBootStore.setState({ state: 'ready' }))

    await waitFor(() => expect(toast.warning).toHaveBeenCalledTimes(1))
    expect(mockGetRecoveryStatus).toHaveBeenCalledTimes(1)
  })
})

describe('useRecoveryStatus — a restore given up at this start', () => {
  it('says once that the snapshot was not restored, why, and where it is', async () => {
    mockGetRecoveryStatus.mockResolvedValue(
      ok({
        ...HEALTHY,
        restore_given_up: {
          reason: 'IO error: No space left on device (os error 28)',
          snapshot: '/data/notes.db.daily-2026-03-01',
        },
      }),
    )
    renderHook(() => useRecoveryStatus())
    await waitFor(() => expect(toast.warning).toHaveBeenCalledTimes(1))
    const [message, opts] = vi.mocked(toast.warning).mock.calls[0] ?? []
    expect(message).toBe(
      'The snapshot was not restored, and your notes are as they were. What stopped it: No space left on device (os error 28). The snapshot: /data/notes.db.daily-2026-03-01',
    )
    // An id of its own: sharing one would replace the degraded or quarantine toast.
    expect(RESTORE_GIVEN_UP_TOAST_ID).toBe('restore-given-up')
    expect(opts).toMatchObject({
      id: RESTORE_GIVEN_UP_TOAST_ID,
      duration: Number.POSITIVE_INFINITY,
    })
  })

  it('says nothing after a start that gave up no restore', () => {
    showRestoreGivenUpToast(HEALTHY)
    expect(toast.warning).not.toHaveBeenCalled()
  })
})

describe('useRecoveryStatus — browser mode', () => {
  it('no-ops when __TAURI_INTERNALS__ is absent', async () => {
    delete (window as any).__TAURI_INTERNALS__
    renderHook(() => useRecoveryStatus())
    expect(mockListen).not.toHaveBeenCalled()
    // Give the (skipped) backfill effect a tick to confirm it never runs.
    await Promise.resolve()
    expect(mockGetRecoveryStatus).not.toHaveBeenCalled()
    // Restore for afterEach symmetry.
    Object.defineProperty(window, '__TAURI_INTERNALS__', {
      value: {},
      writable: true,
      configurable: true,
    })
  })
})

describe('useRecoveryStatus — sync quarantine this boot (#6057)', () => {
  const QUARANTINED: RecoveryStatus = { ...HEALTHY, sync_quarantined_this_boot: 2 }

  it('shows a persistent warning with the count when the boot quarantined deltas', async () => {
    mockGetRecoveryStatus.mockResolvedValue(ok(QUARANTINED))
    renderHook(() => useRecoveryStatus())
    await waitFor(() => expect(toast.warning).toHaveBeenCalledTimes(1))
    const [message, opts] = vi.mocked(toast.warning).mock.calls[0] ?? []
    expect(message).toBe(
      '2 changes from another device could not be applied. They have been kept, not lost.',
    )
    expect(opts).toMatchObject({
      id: SYNC_QUARANTINED_TOAST_ID,
      duration: Number.POSITIVE_INFINITY,
      action: { label: 'Review' },
    })
  })

  it('shows nothing when the boot quarantined nothing', async () => {
    mockGetRecoveryStatus.mockResolvedValue(ok(HEALTHY))
    renderHook(() => useRecoveryStatus())
    await waitFor(() => expect(mockGetRecoveryStatus).toHaveBeenCalledTimes(1))
    expect(toast.warning).not.toHaveBeenCalled()
  })

  it('Review opens Settings on the Sync & devices tab', () => {
    useNavigationStore.setState({ currentView: 'journal', pendingSettingsTab: null })
    showSyncQuarantinedToast(QUARANTINED)
    const opts = vi.mocked(toast.warning).mock.calls[0]?.[1] as
      | { action?: { onClick?: () => void } }
      | undefined
    opts?.action?.onClick?.()
    const nav = useNavigationStore.getState()
    expect(nav.currentView).toBe('settings')
    expect(nav.pendingSettingsTab).toBe('sync')
  })

  it('a degraded boot that also quarantined shows both warnings, each under its own id', async () => {
    mockGetRecoveryStatus.mockResolvedValue(ok({ ...DEGRADED, sync_quarantined_this_boot: 2 }))
    renderHook(() => useRecoveryStatus())
    await waitFor(() => expect(toast.warning).toHaveBeenCalledTimes(2))
    const ids = vi.mocked(toast.warning).mock.calls.map(([, opts]) => opts?.id)
    expect(ids).toEqual([RECOVERY_DEGRADED_TOAST_ID, SYNC_QUARANTINED_TOAST_ID])
    // A shared id would make sonner replace the degraded banner.
    expect(new Set(ids).size).toBe(2)
  })
})
