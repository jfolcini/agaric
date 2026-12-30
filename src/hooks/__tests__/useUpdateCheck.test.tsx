/**
 * Tests for useUpdateCheck — desktop auto-update wire-up.
 *
 * Covers:
 *  - Boot check skipped on a mobile platform other than Android (UA sniff)
 *  - Android: the once-a-day release check, its toast and its status
 *  - 24-h debounce honoured (recent LS timestamp)
 *  - 24-h debounce expired (old LS timestamp triggers check)
 *  - Update available → toast shown with stable id
 *  - No update on boot → silent (no toast)
 *  - `checkForUpdatesNow` bypass of the debounce window
 *  - `checkForUpdatesNow` no-update confirmation toast
 *  - Install flow: flushAllDrafts → download → save → install → save → relaunch in order
 *  - Install failure: notify.error called, no relaunch
 *  - Periodic re-check: 24-h interval fires another check
 *  - Periodic re-check: visibilitychange to visible fires another check
 *  - Periodic re-check: unmount clears the interval + removes listeners
 *  - Periodic re-check: mobile still performs zero checks
 *  - Self-update gate: registers nothing (no check, no interval, no listeners)
 *    when `commands.selfUpdateDisabled()` resolves `{ data: true }`
 *  - Self-update gate: a `selfUpdateDisabled()` rejection is swallowed and
 *    treated as self-update allowed — the effect proceeds normally
 *  - Mobile bails out before the self-update IPC gate is ever reached
 *  - `useSelfUpdateDisabled` reports the command's answer
 */

import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'

import {
  checkForUpdatesNow,
  LAST_UPDATE_CHECK_STORAGE_KEY,
  useSelfUpdateDisabled,
  useUpdateCheck,
  useUpdateStatus,
} from '@/hooks/useUpdateCheck'
import { PREFERENCES, readPreference, writePreference } from '@/lib/preferences'

// ── Module mocks ────────────────────────────────────────────────────
// These need to be hoisted, hence the `vi.mock` + module-scope captured
// `vi.fn()`s pattern.
const mockCheck = vi.fn()
const mockRelaunch = vi.fn()
const mockGetVersion = vi.fn()

vi.mock('@tauri-apps/plugin-updater', () => ({
  check: (...args: unknown[]) => mockCheck(...args),
}))

vi.mock('@tauri-apps/plugin-process', () => ({
  relaunch: (...args: unknown[]) => mockRelaunch(...args),
}))

// `@tauri-apps/api/app#getVersion` backs the "Up to date (v{current})"
// status — mocked so the no-update path resolves a deterministic version.
vi.mock('@tauri-apps/api/app', () => ({
  getVersion: (...args: unknown[]) => mockGetVersion(...args),
}))

const { mockSelfUpdateDisabled, mockFlushAllDrafts, mockCheckLatestRelease, mockOpenUrl } =
  vi.hoisted(() => ({
    mockSelfUpdateDisabled: vi.fn(),
    mockFlushAllDrafts: vi.fn(),
    mockCheckLatestRelease: vi.fn(),
    mockOpenUrl: vi.fn(),
  }))

vi.mock('@/lib/bindings', () => ({
  commands: {
    selfUpdateDisabled: (...args: unknown[]) => mockSelfUpdateDisabled(...args),
    flushAllDrafts: (...args: unknown[]) => mockFlushAllDrafts(...args),
    checkLatestRelease: (...args: unknown[]) => mockCheckLatestRelease(...args),
  },
}))

vi.mock('@/lib/open-url', () => ({
  openUrl: (...args: unknown[]) => mockOpenUrl(...args),
}))

vi.mock('@/lib/logger', () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}))

// Mock `@/lib/notify` directly so the tests can assert on `notify.message`
// / `notify.error` / `notify.success` calls. The default `notify`
// callable + the chained method shape is preserved.
interface NotifyMockMethods {
  message: ReturnType<typeof vi.fn>
  error: ReturnType<typeof vi.fn>
  success: ReturnType<typeof vi.fn>
  info: ReturnType<typeof vi.fn>
  warning: ReturnType<typeof vi.fn>
  loading: ReturnType<typeof vi.fn>
  promise: ReturnType<typeof vi.fn>
  custom: ReturnType<typeof vi.fn>
  dismiss: ReturnType<typeof vi.fn>
}
type NotifyMockShape = ReturnType<typeof vi.fn> & NotifyMockMethods

vi.mock('@/lib/notify', () => {
  const fn = Object.assign(vi.fn(), {
    message: vi.fn(),
    error: vi.fn(),
    success: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
    loading: vi.fn(),
    promise: vi.fn(),
    custom: vi.fn(),
    dismiss: vi.fn(),
  }) as NotifyMockShape
  return { notify: fn }
})

import { RELEASES_URL } from '@/lib/config'
import { i18n } from '@/lib/i18n'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { __resetPlatformCacheForTests } from '@/lib/platform'

// ── UA helpers ─────────────────────────────────────────────────────
const DESKTOP_UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36'
const ANDROID_UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36'
const IPHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'

let originalUA: string

function setUserAgent(ua: string) {
  Object.defineProperty(navigator, 'userAgent', {
    configurable: true,
    get: () => ua,
  })
  // `isAndroid()` caches its answer.
  __resetPlatformCacheForTests()
}

/**
 * Flush the two chained `await`s inside the `isSelfUpdateDisabled()` gate
 * (an IPC round-trip: `commands.selfUpdateDisabled()` then the `cancelled` check) via
 * a real macrotask boundary. More reliable than counting `await
 * Promise.resolve()` calls by hand, since the microtask queue is always
 * fully drained before a `setTimeout` callback runs. Only usable with real
 * timers — the fake-timer tests use `vi.waitFor`/`vi.advanceTimersByTimeAsync`
 * instead.
 */
async function flushSelfUpdateGate(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0))
}

beforeEach(() => {
  originalUA = navigator.userAgent
  setUserAgent(DESKTOP_UA)
  localStorage.clear()
  mockFlushAllDrafts.mockReset()
  mockFlushAllDrafts.mockResolvedValue({ status: 'ok', data: { flushed: 0 } })
  mockCheck.mockReset()
  mockRelaunch.mockReset()
  mockGetVersion.mockReset()
  mockGetVersion.mockResolvedValue('0.9.1')
  mockSelfUpdateDisabled.mockReset()
  mockSelfUpdateDisabled.mockResolvedValue({ status: 'ok', data: false })
  mockCheckLatestRelease.mockReset()
  mockOpenUrl.mockReset()
  vi.mocked(logger.warn).mockReset()
  vi.mocked(logger.debug).mockReset()
  vi.mocked(notify.message).mockReset()
  vi.mocked(notify.error).mockReset()
  vi.mocked(notify.success).mockReset()
})

afterEach(() => {
  setUserAgent(originalUA)
})

describe('useUpdateCheck — boot effect', () => {
  it('skips the check on a mobile platform other than Android (iPhone UA)', async () => {
    setUserAgent(IPHONE_UA)
    renderHook(() => useUpdateCheck())
    // Give microtasks a chance to flush; nothing should have called check.
    await Promise.resolve()
    await Promise.resolve()
    expect(mockCheck).not.toHaveBeenCalled()
    expect(mockCheckLatestRelease).not.toHaveBeenCalled()
    // The mobile early-return happens before the self-update IPC gate, so the
    // backend should never even be asked.
    expect(mockSelfUpdateDisabled).not.toHaveBeenCalled()
  })

  it('honours the 24-h debounce when LS has a recent timestamp', async () => {
    const recent = new Date(Date.now() - 60 * 60 * 1000).toISOString() // 1 h ago
    localStorage.setItem(LAST_UPDATE_CHECK_STORAGE_KEY, recent)
    renderHook(() => useUpdateCheck())
    await flushSelfUpdateGate()
    expect(mockCheck).not.toHaveBeenCalled()
  })

  it('calls check when the debounce window expired and updates the LS timestamp', async () => {
    const old = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString() // 48 h ago
    localStorage.setItem(LAST_UPDATE_CHECK_STORAGE_KEY, old)
    mockCheck.mockResolvedValueOnce(null)

    renderHook(() => useUpdateCheck())

    await waitFor(() => expect(mockCheck).toHaveBeenCalledTimes(1))
    const after = localStorage.getItem(LAST_UPDATE_CHECK_STORAGE_KEY)
    expect(after).not.toBe(old)
    expect(after).not.toBeNull()
  })

  it('shows the update-available toast with the stable id when an update is found', async () => {
    mockCheck.mockResolvedValueOnce({
      version: '1.2.3',
      download: vi.fn(),
      install: vi.fn(),
    })

    renderHook(() => useUpdateCheck())

    await waitFor(() => expect(notify.message).toHaveBeenCalledTimes(1))
    const [, opts] = vi.mocked(notify.message).mock.calls[0] ?? []
    expect(opts).toMatchObject({ id: 'update-available' })
  })

  it('is silent on the boot check when no update is available', async () => {
    mockCheck.mockResolvedValueOnce(null)

    renderHook(() => useUpdateCheck())

    await waitFor(() => expect(mockCheck).toHaveBeenCalledTimes(1))
    expect(notify.message).not.toHaveBeenCalled()
    expect(notify.success).not.toHaveBeenCalled()
    expect(notify.error).not.toHaveBeenCalled()
  })
})

describe('checkForUpdatesNow — manual entry point', () => {
  it('bypasses the 24-h debounce', async () => {
    const recent = new Date(Date.now() - 60 * 1000).toISOString() // 1 min ago
    localStorage.setItem(LAST_UPDATE_CHECK_STORAGE_KEY, recent)
    mockCheck.mockResolvedValueOnce(null)

    await checkForUpdatesNow()

    expect(mockCheck).toHaveBeenCalledTimes(1)
  })

  it('shows the no-update confirmation toast on success when nothing is new', async () => {
    mockCheck.mockResolvedValueOnce(null)

    await checkForUpdatesNow()

    expect(notify.success).toHaveBeenCalledTimes(1)
  })

  it('shows the update-available toast when an update is found', async () => {
    mockCheck.mockResolvedValueOnce({
      version: '2.0.0',
      download: vi.fn(),
      install: vi.fn(),
    })

    await checkForUpdatesNow()

    expect(notify.message).toHaveBeenCalledTimes(1)
    const [, opts] = vi.mocked(notify.message).mock.calls[0] ?? []
    expect(opts).toMatchObject({ id: 'update-available' })
  })
})

describe('install flow', () => {
  it('flushes drafts, downloads, installs, then relaunches, saving before each end of the app', async () => {
    const order: string[] = []
    mockFlushAllDrafts.mockImplementation(async () => {
      order.push('flush')
      return { status: 'ok', data: { flushed: 0 } }
    })
    const download = vi.fn(async () => {
      order.push('download')
    })
    // Ends the app itself on Windows.
    const install = vi.fn(async () => {
      order.push('install')
    })
    const onPageHide = () => order.push('save')
    window.addEventListener('pagehide', onPageHide)
    onTestFinished(() => window.removeEventListener('pagehide', onPageHide))
    mockRelaunch.mockImplementation(async () => {
      order.push('relaunch')
    })
    mockCheck.mockResolvedValueOnce({ version: '1.2.3', download, install })

    await checkForUpdatesNow()

    await waitFor(() => expect(notify.message).toHaveBeenCalled())
    // Pull the install action out of the toast options and fire it.
    const [, opts] = vi.mocked(notify.message).mock.calls[0] ?? []
    const action = (opts as unknown as { action: { onClick: () => void } }).action
    action.onClick()

    await waitFor(() => expect(mockRelaunch).toHaveBeenCalled())
    expect(order).toEqual(['flush', 'download', 'save', 'install', 'save', 'relaunch'])
  })

  it('reports a notify.error and neither installs nor relaunches when the download rejects', async () => {
    const download = vi.fn(async () => {
      throw new Error('network down')
    })
    const install = vi.fn(async () => {})
    mockCheck.mockResolvedValueOnce({ version: '1.2.3', download, install })

    await checkForUpdatesNow()

    await waitFor(() => expect(notify.message).toHaveBeenCalled())
    const [, opts] = vi.mocked(notify.message).mock.calls[0] ?? []
    const action = (opts as unknown as { action: { onClick: () => void } }).action
    action.onClick()

    await waitFor(() =>
      expect(notify.error).toHaveBeenCalledWith('Update install failed: network down'),
    )
    expect(install).not.toHaveBeenCalled()
    expect(mockRelaunch).not.toHaveBeenCalled()
    // Toast-cleanup on install failure (technical review #2):
    // the persistent `update-available` toast must be dismissed so the
    // user doesn't have a stale "Install & restart" button still
    // clickable, AND the LS timestamp must be cleared so the next
    // boot re-tries the check sooner (avoids a 24 h silent wait).
    expect(notify.dismiss).toHaveBeenCalledWith('update-available')
    expect(localStorage.getItem(LAST_UPDATE_CHECK_STORAGE_KEY)).toBeNull()
  })

  // The updater plugin rejects with a bare string, which read
  // "Update install failed: Update install failed".
  it("names the updater's reason when the install rejects with a bare string", async () => {
    const download = vi.fn(() => Promise.reject('signature mismatch'))
    mockCheck.mockResolvedValueOnce({ version: '1.2.3', download, install: vi.fn() })

    await checkForUpdatesNow()
    await waitFor(() => expect(notify.message).toHaveBeenCalled())
    const [, opts] = vi.mocked(notify.message).mock.calls[0] ?? []
    const action = (opts as unknown as { action: { onClick: () => void } }).action
    action.onClick()

    await waitFor(() =>
      expect(notify.error).toHaveBeenCalledWith('Update install failed: signature mismatch'),
    )
  })

  it('aborts the install when flushAllDrafts rejects (mid-edit safety)', async () => {
    // Technical review #1: flushAllDrafts failure must prevent
    // the download so an interrupted install can't lose a
    // user's in-flight edit.
    mockFlushAllDrafts.mockRejectedValueOnce(new Error('sqlite contention'))
    const download = vi.fn(async () => {})
    mockCheck.mockResolvedValueOnce({ version: '1.2.3', download, install: vi.fn() })

    await checkForUpdatesNow()
    await waitFor(() => expect(notify.message).toHaveBeenCalled())
    const [, opts] = vi.mocked(notify.message).mock.calls[0] ?? []
    const action = (opts as unknown as { action: { onClick: () => void } }).action
    action.onClick()

    await waitFor(() => expect(notify.error).toHaveBeenCalled())
    expect(download).not.toHaveBeenCalled()
    expect(mockRelaunch).not.toHaveBeenCalled()
    expect(notify.dismiss).toHaveBeenCalledWith('update-available')
  })
})

describe('useUpdateCheck — periodic re-check', () => {
  const ONE_DAY_MS = 24 * 60 * 60 * 1000

  function setVisibility(state: 'hidden' | 'visible') {
    Object.defineProperty(document, 'visibilityState', {
      value: state,
      configurable: true,
    })
  }

  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.clearAllTimers()
    vi.useRealTimers()
    setVisibility('visible')
  })

  it('fires another check after the 24-h interval elapses', async () => {
    mockCheck.mockResolvedValue(null)

    renderHook(() => useUpdateCheck())

    // The initial check only fires once the self-update IPC gate resolves;
    // `vi.waitFor` polls the assertion while also advancing the fake
    // clock, so it settles regardless of the exact microtask depth.
    await act(async () => {
      await vi.waitFor(() => expect(mockCheck).toHaveBeenCalledTimes(1))
    })

    await act(async () => {
      await vi.advanceTimersByTimeAsync(ONE_DAY_MS)
    })
    expect(mockCheck).toHaveBeenCalledTimes(2)
  })

  it('fires a re-check on a visibilitychange to visible', async () => {
    mockCheck.mockResolvedValue(null)

    renderHook(() => useUpdateCheck())

    await act(async () => {
      await vi.waitFor(() => expect(mockCheck).toHaveBeenCalledTimes(1))
    })

    // Simulate the 24-h debounce window having elapsed since the boot
    // check (e.g. the tab sat hidden for a day) so the visibilitychange
    // handler's isWithinDebounceWindow guard lets the re-check through
    // instead of suppressing it.
    const old = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString()
    localStorage.setItem(LAST_UPDATE_CHECK_STORAGE_KEY, old)

    setVisibility('visible')
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
      await vi.advanceTimersByTimeAsync(0)
    })

    expect(mockCheck).toHaveBeenCalledTimes(2)
  })

  it('does not re-check on a visibilitychange to hidden', async () => {
    mockCheck.mockResolvedValue(null)

    renderHook(() => useUpdateCheck())

    await act(async () => {
      await vi.waitFor(() => expect(mockCheck).toHaveBeenCalledTimes(1))
    })

    const old = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString()
    localStorage.setItem(LAST_UPDATE_CHECK_STORAGE_KEY, old)

    setVisibility('hidden')
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
      await vi.advanceTimersByTimeAsync(0)
    })

    expect(mockCheck).toHaveBeenCalledTimes(1)
  })

  it('clears the interval and removes the listeners on unmount', async () => {
    mockCheck.mockResolvedValue(null)
    const removeDocumentListenerSpy = vi.spyOn(document, 'removeEventListener')
    const removeWindowListenerSpy = vi.spyOn(window, 'removeEventListener')

    const { unmount } = renderHook(() => useUpdateCheck())

    await act(async () => {
      await vi.waitFor(() => expect(mockCheck).toHaveBeenCalledTimes(1))
    })

    unmount()

    expect(removeDocumentListenerSpy).toHaveBeenCalledWith('visibilitychange', expect.any(Function))
    expect(removeWindowListenerSpy).toHaveBeenCalledWith('online', expect.any(Function))

    // Nothing fires post-unmount: not the interval, and not a
    // visibilitychange/online event dispatched afterwards.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ONE_DAY_MS)
    })
    setVisibility('visible')
    document.dispatchEvent(new Event('visibilitychange'))
    window.dispatchEvent(new Event('online'))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })

    expect(mockCheck).toHaveBeenCalledTimes(1)

    removeDocumentListenerSpy.mockRestore()
    removeWindowListenerSpy.mockRestore()
  })

  it('performs zero checks on a mobile platform other than Android across interval, visibility, and online triggers', async () => {
    setUserAgent(IPHONE_UA)
    mockCheck.mockResolvedValue(null)

    renderHook(() => useUpdateCheck())

    await act(async () => {
      await vi.advanceTimersByTimeAsync(ONE_DAY_MS)
    })

    setVisibility('visible')
    document.dispatchEvent(new Event('visibilitychange'))
    window.dispatchEvent(new Event('online'))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })

    expect(mockCheck).not.toHaveBeenCalled()
    expect(mockCheckLatestRelease).not.toHaveBeenCalled()
    // Mobile bails out before the self-update IPC gate is ever reached.
    expect(mockSelfUpdateDisabled).not.toHaveBeenCalled()
  })

  it('registers nothing when the self-update IPC gate reports true', async () => {
    mockSelfUpdateDisabled.mockResolvedValueOnce({ status: 'ok', data: true })
    mockCheck.mockResolvedValue(null)
    const addDocumentListenerSpy = vi.spyOn(document, 'addEventListener')
    const addWindowListenerSpy = vi.spyOn(window, 'addEventListener')

    renderHook(() => useUpdateCheck())

    // Let the gate resolve; since a package manager owns updates, the effect
    // bails out before firing the initial check or registering anything.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(mockSelfUpdateDisabled).toHaveBeenCalledOnce()
    expect(mockCheck).not.toHaveBeenCalled()

    // Advancing a full day fires nothing — no interval was registered.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ONE_DAY_MS)
    })
    expect(mockCheck).not.toHaveBeenCalled()

    // Dispatching the events fires nothing — no listeners were registered.
    setVisibility('visible')
    document.dispatchEvent(new Event('visibilitychange'))
    window.dispatchEvent(new Event('online'))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(mockCheck).not.toHaveBeenCalled()

    expect(addDocumentListenerSpy).not.toHaveBeenCalledWith(
      'visibilitychange',
      expect.any(Function),
    )
    expect(addWindowListenerSpy).not.toHaveBeenCalledWith('online', expect.any(Function))

    addDocumentListenerSpy.mockRestore()
    addWindowListenerSpy.mockRestore()
  })

  it('proceeds normally (initial check + interval registered) when the self-update IPC gate rejects', async () => {
    // An IPC failure must not turn updates off for an install that has no
    // other source of them: `isSelfUpdateDisabled` swallows the error and
    // treats it as self-update allowed.
    mockSelfUpdateDisabled.mockRejectedValueOnce(new Error('IPC unavailable'))
    mockCheck.mockResolvedValue(null)

    renderHook(() => useUpdateCheck())

    await act(async () => {
      await vi.waitFor(() => expect(mockCheck).toHaveBeenCalledTimes(1))
    })

    await act(async () => {
      await vi.advanceTimersByTimeAsync(ONE_DAY_MS)
    })
    expect(mockCheck).toHaveBeenCalledTimes(2)
  })
})

describe('useSelfUpdateDisabled', () => {
  it('reports true once the backend says a package manager owns updates', async () => {
    mockSelfUpdateDisabled.mockResolvedValueOnce({ status: 'ok', data: true })
    const { result } = renderHook(() => useSelfUpdateDisabled())

    await waitFor(() => expect(result.current).toBe(true))
  })

  it('reports false when the backend says self-update is allowed', async () => {
    const { result } = renderHook(() => useSelfUpdateDisabled())

    await waitFor(() => expect(result.current).toBe(false))
  })

  it('reports false when the command rejects', async () => {
    mockSelfUpdateDisabled.mockRejectedValueOnce(new Error('IPC unavailable'))
    const { result } = renderHook(() => useSelfUpdateDisabled())

    await waitFor(() => expect(result.current).toBe(false))
  })
})

// ── #3076 — persisted update-status surfaced on the Help card ─────────
//
// Every check outcome (available / up-to-date / error) is recorded in a
// status the card reads, and errors are captured (not swallowed). These
// tests drive the real `@/lib/preferences` store (unmocked) so they also
// exercise the localStorage persistence round-trip.
describe('update status (#3076)', () => {
  const UPDATE_STATUS_KEY = PREFERENCES.updateStatus.key

  it('captures status=available with both versions on an available update', async () => {
    mockCheck.mockResolvedValueOnce({
      version: '2.0.0',
      currentVersion: '0.9.1',
      download: vi.fn(),
      install: vi.fn(),
    })

    await checkForUpdatesNow()

    const persisted = readPreference(PREFERENCES.updateStatus)
    expect(persisted.status).toBe('available')
    expect(persisted.availableVersion).toBe('2.0.0')
    expect(persisted.currentVersion).toBe('0.9.1')
    expect(persisted.lastCheckedAt).toBeTypeOf('string')
    // Round-trips through the raw localStorage envelope, not just the store.
    expect(JSON.parse(localStorage.getItem(UPDATE_STATUS_KEY) ?? '{}')).toMatchObject({
      status: 'available',
      availableVersion: '2.0.0',
    })
  })

  it('captures status=up-to-date with the running version when nothing is new', async () => {
    mockCheck.mockResolvedValueOnce(null)
    mockGetVersion.mockResolvedValueOnce('0.9.1')

    await checkForUpdatesNow()

    const persisted = readPreference(PREFERENCES.updateStatus)
    expect(persisted.status).toBe('up-to-date')
    expect(persisted.currentVersion).toBe('0.9.1')
    expect(persisted.availableVersion).toBeUndefined()
  })

  it('captures status=error and says so in a toast (manual path)', async () => {
    const lastCheckedAt = '2020-01-01T00:00:00.000Z'
    writePreference(PREFERENCES.updateStatus, { status: 'up-to-date', lastCheckedAt })
    mockCheck.mockRejectedValueOnce(new Error('network down'))

    await checkForUpdatesNow()

    const persisted = readPreference(PREFERENCES.updateStatus)
    expect(persisted.status).toBe('error')
    // "Last checked" keeps the time of the check that got an answer.
    expect(persisted.lastCheckedAt).toBe(lastCheckedAt)
    // The manual path still surfaces a toast on failure.
    expect(notify.error).toHaveBeenCalledWith(i18n.t('help.updateCheckFailedLabel'))
  })

  it('captures status=error on the SILENT boot path without a toast (no longer swallowed)', async () => {
    // Debounce expired so the boot check actually fires.
    const old = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString()
    localStorage.setItem(LAST_UPDATE_CHECK_STORAGE_KEY, old)
    mockCheck.mockRejectedValueOnce(new Error('boot blip'))

    renderHook(() => useUpdateCheck())

    await waitFor(() => expect(mockCheck).toHaveBeenCalledTimes(1))
    await waitFor(() => {
      expect(readPreference(PREFERENCES.updateStatus).status).toBe('error')
    })
    // Silent path: no toast raised, but the failure reaches the log.
    expect(notify.error).not.toHaveBeenCalled()
    expect(logger.warn).toHaveBeenCalledWith(
      'updater',
      'Update check failed (silent boot path)',
      undefined,
      expect.any(Error),
    )
  })

  it('logs a missing updater plugin on the boot path as expected, not as a failure', async () => {
    const old = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString()
    localStorage.setItem(LAST_UPDATE_CHECK_STORAGE_KEY, old)
    // The runtime's own rejection for an unregistered plugin (the browser).
    mockCheck.mockRejectedValueOnce('plugin updater not found')

    renderHook(() => useUpdateCheck())

    await waitFor(() => {
      expect(logger.debug).toHaveBeenCalledWith('updater', 'no updater plugin; boot check skipped')
    })
    expect(readPreference(PREFERENCES.updateStatus).status).toBe('error')
    expect(logger.warn).not.toHaveBeenCalled()
    expect(notify.error).not.toHaveBeenCalled()
  })

  it('useUpdateStatus reflects the outcome reactively to a mounted reader', async () => {
    mockCheck.mockResolvedValueOnce(null)
    mockGetVersion.mockResolvedValueOnce('0.9.1')

    const { result } = renderHook(() => useUpdateStatus())

    await act(async () => {
      await checkForUpdatesNow()
    })

    expect(result.current.status).toBe('up-to-date')
    expect(result.current.currentVersion).toBe('0.9.1')
  })
})

// ── #6546 — Android: a newer release is announced, never installed ───────
//
// Android has no updater plugin. Once a day the hook asks the backend's
// `check_latest_release` and, when a newer release exists, says so with a
// button to the releases page.
describe('Android release check (#6546)', () => {
  const ONE_HOUR_MS = 60 * 60 * 1000

  function setVisibility(state: 'hidden' | 'visible') {
    Object.defineProperty(document, 'visibilityState', { value: state, configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
  }

  /** The stored last-check time, `ms` ago. */
  function checkedAgo(ms: number) {
    localStorage.setItem(LAST_UPDATE_CHECK_STORAGE_KEY, new Date(Date.now() - ms).toISOString())
  }

  beforeEach(() => {
    setUserAgent(ANDROID_UA)
    // The status store outlives a test: re-read it from the cleared storage.
    window.dispatchEvent(new StorageEvent('storage', { key: PREFERENCES.updateStatus.key }))
  })

  afterEach(() => {
    setVisibility('visible')
  })

  it('announces a newer release with a button that opens the releases page', async () => {
    mockCheckLatestRelease.mockResolvedValue({ status: 'ok', data: '0.10.0' })

    renderHook(() => useUpdateCheck())

    await waitFor(() => expect(notify.message).toHaveBeenCalledTimes(1))
    const [text, options] = vi.mocked(notify.message).mock.calls[0] as [
      string,
      { id: string; action: { label: string; onClick: () => void } },
    ]
    expect(text).toBe(i18n.t('help.updateAvailableToast', { version: '0.10.0' }))
    expect(options.id).toBe('update-available')
    expect(options.action.label).toBe(i18n.t('help.updateOpenReleasesButton'))
    options.action.onClick()
    expect(mockOpenUrl).toHaveBeenCalledWith(RELEASES_URL)

    expect(readPreference(PREFERENCES.updateStatus)).toMatchObject({
      status: 'available',
      currentVersion: '0.9.1',
      availableVersion: '0.10.0',
    })
    expect(localStorage.getItem(LAST_UPDATE_CHECK_STORAGE_KEY)).not.toBeNull()
    // The desktop updater is never touched.
    expect(mockCheck).not.toHaveBeenCalled()
  })

  // Play forbids an app updating itself outside Play, so a copy it installed
  // (`self_update_disabled`) never points at the releases page.
  it('asks nothing and shows nothing, at boot or on resume, when Google Play installed this copy', async () => {
    mockSelfUpdateDisabled.mockResolvedValue({ status: 'ok', data: true })
    mockCheckLatestRelease.mockResolvedValue({ status: 'ok', data: '0.10.0' })

    renderHook(() => useUpdateCheck())
    await waitFor(() => expect(mockSelfUpdateDisabled).toHaveBeenCalledTimes(1))
    await flushSelfUpdateGate()
    setVisibility('hidden')
    setVisibility('visible')
    await flushSelfUpdateGate()

    expect(mockGetVersion).not.toHaveBeenCalled()
    expect(mockCheckLatestRelease).not.toHaveBeenCalled()
    expect(notify.message).not.toHaveBeenCalled()
  })

  it('records up-to-date and shows nothing when no newer release exists', async () => {
    mockCheckLatestRelease.mockResolvedValue({ status: 'ok', data: null })

    renderHook(() => useUpdateCheck())

    await waitFor(() =>
      expect(readPreference(PREFERENCES.updateStatus)).toMatchObject({
        status: 'up-to-date',
        currentVersion: '0.9.1',
      }),
    )
    expect(notify.message).not.toHaveBeenCalled()
  })

  it('makes no request within a day of the last check', async () => {
    checkedAgo(ONE_HOUR_MS)
    mockCheckLatestRelease.mockResolvedValue({ status: 'ok', data: '0.10.0' })

    renderHook(() => useUpdateCheck())
    await waitFor(() => expect(mockGetVersion).toHaveBeenCalled())
    setVisibility('hidden')
    setVisibility('visible')
    await waitFor(() => expect(mockGetVersion).toHaveBeenCalledTimes(2))
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(mockCheckLatestRelease).not.toHaveBeenCalled()
    expect(notify.message).not.toHaveBeenCalled()
  })

  it('logs a warning and shows nothing when the request fails, and asks again on resume', async () => {
    const failure = { kind: 'internal', message: 'an internal error occurred' }
    mockCheckLatestRelease.mockResolvedValueOnce({ status: 'error', error: failure })

    renderHook(() => useUpdateCheck())

    await waitFor(() =>
      expect(logger.warn).toHaveBeenCalledWith(
        'updater',
        'Android release check failed',
        undefined,
        failure,
      ),
    )
    expect(notify.message).not.toHaveBeenCalled()
    expect(notify.error).not.toHaveBeenCalled()
    expect(readPreference(PREFERENCES.updateStatus).status).toBe('idle')
    expect(localStorage.getItem(LAST_UPDATE_CHECK_STORAGE_KEY)).toBeNull()

    mockCheckLatestRelease.mockResolvedValue({ status: 'ok', data: '0.10.0' })
    setVisibility('hidden')
    expect(mockCheckLatestRelease).toHaveBeenCalledTimes(1)
    setVisibility('visible')
    await waitFor(() => expect(notify.message).toHaveBeenCalledTimes(1))
    expect(mockCheckLatestRelease).toHaveBeenCalledTimes(2)
  })

  it('checks again at once after the announced release was installed', async () => {
    mockCheckLatestRelease.mockResolvedValue({ status: 'ok', data: '0.10.0' })
    const first = renderHook(() => useUpdateCheck())
    await waitFor(() => expect(readPreference(PREFERENCES.updateStatus).status).toBe('available'))
    first.unmount()

    // The next launch runs 0.10.0, well inside the day's debounce.
    mockGetVersion.mockResolvedValue('0.10.0')
    mockCheckLatestRelease.mockResolvedValue({ status: 'ok', data: null })
    renderHook(() => useUpdateCheck())

    await waitFor(() =>
      expect(readPreference(PREFERENCES.updateStatus)).toMatchObject({
        status: 'up-to-date',
        currentVersion: '0.10.0',
      }),
    )
    expect(mockCheckLatestRelease).toHaveBeenCalledTimes(2)
  })

  it('stops asking on resume once unmounted', async () => {
    mockCheckLatestRelease.mockResolvedValue({ status: 'ok', data: null })
    const { unmount } = renderHook(() => useUpdateCheck())
    await waitFor(() => expect(mockCheckLatestRelease).toHaveBeenCalledTimes(1))
    unmount()
    localStorage.removeItem(LAST_UPDATE_CHECK_STORAGE_KEY)
    mockGetVersion.mockClear()

    setVisibility('hidden')
    setVisibility('visible')
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(mockGetVersion).not.toHaveBeenCalled()
    expect(mockCheckLatestRelease).toHaveBeenCalledTimes(1)
  })
})
