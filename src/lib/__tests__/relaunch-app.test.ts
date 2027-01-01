import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { deferred } from '@/__tests__/helpers/invoke'

describe('relaunchApp', () => {
  const mockRelaunch = vi.fn()
  const originalLocation = window.location

  beforeEach(() => {
    vi.resetModules()
    mockRelaunch.mockReset()
  })

  afterEach(() => {
    Object.defineProperty(window, 'location', {
      configurable: true,
      writable: true,
      value: originalLocation,
    })
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('calls relaunch() from @tauri-apps/plugin-process when available', async () => {
    vi.doMock('@tauri-apps/plugin-process', () => ({ relaunch: mockRelaunch }))
    mockRelaunch.mockResolvedValueOnce(undefined)
    const { relaunchApp } = await import('@/lib/relaunch-app')

    await relaunchApp()

    expect(mockRelaunch).toHaveBeenCalledTimes(1)
  })

  it('waits for the saves in flight', async () => {
    vi.doMock('@tauri-apps/plugin-process', () => ({ relaunch: mockRelaunch }))
    mockRelaunch.mockResolvedValueOnce(undefined)
    const { relaunchApp } = await import('@/lib/relaunch-app')
    const { trackWrite } = await import('@/lib/unanswered-writes')
    const save = deferred<void>()
    void trackWrite(save.promise)

    const relaunched = relaunchApp()
    await new Promise((resolve) => setTimeout(resolve))
    expect(mockRelaunch).not.toHaveBeenCalled()

    save.resolve()
    await relaunched
    expect(mockRelaunch).toHaveBeenCalledTimes(1)
  })

  it('on Android restarts through the activity once the saves are answered, not through the plugin', async () => {
    vi.doMock('@tauri-apps/plugin-process', () => ({ relaunch: mockRelaunch }))
    const restart = vi.fn()
    vi.stubGlobal('AgaricRestartBridge', { restart })
    const { relaunchApp } = await import('@/lib/relaunch-app')
    const { trackWrite } = await import('@/lib/unanswered-writes')
    const save = deferred<void>()
    void trackWrite(save.promise)

    const relaunched = relaunchApp()
    await new Promise((resolve) => setTimeout(resolve))
    expect(restart).not.toHaveBeenCalled()

    save.resolve()
    await relaunched
    expect(restart).toHaveBeenCalledOnce()
    expect(mockRelaunch).not.toHaveBeenCalled()
  })

  // NOTE: there is intentionally no "plugin import fails" test. `relaunch`
  // is now imported statically (it shares the entry chunk with
  // `useUpdateCheck`'s deliberate pre-fetch — see `relaunch-app.ts`), and
  // `@tauri-apps/plugin-process` is pure JS that always imports. The real
  // degradation path is a failing `relaunch()` *call* with no Tauri backend,
  // covered by the test below.
  it('falls back to window.location.reload when relaunch() rejects', async () => {
    vi.doMock('@tauri-apps/plugin-process', () => ({ relaunch: mockRelaunch }))
    mockRelaunch.mockRejectedValueOnce(new Error('IPC failure'))
    const reloadMock = vi.fn()
    Object.defineProperty(window, 'location', {
      // A detached snapshot is the only stand-in jsdom accepts: its `Location`
      // has non-configurable own properties and brand-checked accessors, so
      // neither spying on `reload` nor an `Object.create` wrapper can carry it.
      // oxlint-disable-next-line typescript/no-misused-spread -- losing the Location prototype is the point
      value: { ...window.location, reload: reloadMock },
      writable: true,
    })
    vi.doMock('@/lib/logger', () => ({
      logger: { warn: vi.fn(), error: vi.fn() },
    }))
    const { relaunchApp } = await import('@/lib/relaunch-app')

    await relaunchApp()

    expect(mockRelaunch).toHaveBeenCalledTimes(1)
    expect(reloadMock).toHaveBeenCalledTimes(1)
  })
})
