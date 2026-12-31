/**
 * Tests for useQuickCaptureShortcut.
 *
 * The hook owns the quick-capture chord: lazy-init from
 * localStorage, storage-event rebinds, and — the fix — a sequenced
 * register/unregister IPC chain so StrictMode / HMR mount cycles can't
 * interleave the async calls and leave the chord dead.
 */

import { act, fireEvent, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { useQuickCaptureShortcut } from '@/hooks/useQuickCaptureShortcut'
import { logger } from '@/lib/logger'
import { __resetPlatformCacheForTests } from '@/lib/platform'
import { registerGlobalShortcut, unregisterGlobalShortcut } from '@/lib/platform/global-shortcut'
import {
  QUICK_CAPTURE_SHORTCUT_STORAGE_KEY,
  saveQuickCaptureShortcut,
} from '@/lib/quick-capture-shortcut'

const appWindow = vi.hoisted(() => ({
  isMinimized: vi.fn(async () => false),
  isVisible: vi.fn(async () => true),
  unminimize: vi.fn(async () => {}),
  show: vi.fn(async () => {}),
  setFocus: vi.fn(async () => {}),
  hide: vi.fn(async () => {}),
  minimize: vi.fn(async () => {}),
  outerPosition: vi.fn(async () => ({ x: 40, y: 30 })),
  setPosition: vi.fn(async (_at: unknown) => {}),
}))
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => appWindow }))

const listeners = vi.hoisted(() => new Map<string, (event: { payload: string }) => void>())
vi.mock('@tauri-apps/api/event', () => ({
  listen: async (name: string, handler: (event: { payload: string }) => void) => {
    listeners.set(name, handler)
    return () => listeners.delete(name)
  },
}))

vi.mock('@/lib/platform/global-shortcut', () => ({
  registerGlobalShortcut: vi.fn(),
  unregisterGlobalShortcut: vi.fn(),
}))

vi.mock('@/lib/logger', () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}))

const mockedRegister = vi.mocked(registerGlobalShortcut)
const mockedUnregister = vi.mocked(unregisterGlobalShortcut)
const mockedLogger = vi.mocked(logger)

// jsdom is not macOS, so the platform default chord is the Linux/Windows one.
const DEFAULT_CHORD = 'Ctrl+Alt+N'

/** Flush the microtask queue so chained promise links run. */
async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  mockedRegister.mockResolvedValue(undefined)
  mockedUnregister.mockResolvedValue(undefined)
})

it('registers and hears nothing once the user took its key away', async () => {
  saveQuickCaptureShortcut('')
  const setOpen = vi.fn()
  renderHook(() => useQuickCaptureShortcut(false, setOpen))
  await flush()
  fireEvent.keyDown(window, { key: 'n', code: 'KeyN', ctrlKey: true, altKey: true })

  expect(mockedRegister).not.toHaveBeenCalled()
  expect(setOpen).not.toHaveBeenCalled()
})

describe('the chord in the window, where the system does not send it (Wayland)', () => {
  const chord = { key: 'n', code: 'KeyN', ctrlKey: true, altKey: true }

  it('opens Quick capture once, also from a field', () => {
    const setOpen = vi.fn()
    renderHook(() => useQuickCaptureShortcut(false, setOpen))
    const input = document.createElement('input')
    document.body.append(input)

    expect(fireEvent.keyDown(input, chord)).toBe(false)
    fireEvent.keyDown(input, { ...chord, repeat: true })
    expect(setOpen.mock.calls).toEqual([[true]])

    input.remove()
  })

  it('is the chord that is set', () => {
    localStorage.setItem(QUICK_CAPTURE_SHORTCUT_STORAGE_KEY, 'CommandOrControl+Shift+Space')
    const setOpen = vi.fn()
    renderHook(() => useQuickCaptureShortcut(false, setOpen))

    fireEvent.keyDown(window, chord)
    expect(setOpen).not.toHaveBeenCalled()
    fireEvent.keyDown(window, { key: ' ', code: 'Space', ctrlKey: true, shiftKey: true })
    expect(setOpen).toHaveBeenCalledTimes(1)
  })

  it('leaves AltGr+N to a Polish keyboard on Windows, which types ń with it', () => {
    const setOpen = vi.fn()
    renderHook(() => useQuickCaptureShortcut(false, setOpen))

    expect(fireEvent.keyDown(window, { ...chord, key: 'ń' })).toBe(true)
    expect(setOpen).not.toHaveBeenCalled()
  })

  it('on a Mac, ⌃N is not ⌘N', () => {
    const mac = vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel')
    __resetPlatformCacheForTests()
    try {
      localStorage.setItem(QUICK_CAPTURE_SHORTCUT_STORAGE_KEY, 'Ctrl+N')
      const setOpen = vi.fn()
      renderHook(() => useQuickCaptureShortcut(false, setOpen))
      fireEvent.keyDown(window, { key: 'n', code: 'KeyN', metaKey: true })
      expect(setOpen).not.toHaveBeenCalled()
      fireEvent.keyDown(window, { key: 'n', code: 'KeyN', ctrlKey: true })
      expect(setOpen).toHaveBeenCalledTimes(1)
    } finally {
      mac.mockRestore()
      __resetPlatformCacheForTests()
    }
  })

  it('is not heard on a phone or tablet, which has no such chord', () => {
    const phone = vi
      .spyOn(navigator, 'userAgent', 'get')
      .mockReturnValue('Mozilla/5.0 (Linux; Android 14; Pixel 7) Mobile')
    try {
      const setOpen = vi.fn()
      renderHook(() => useQuickCaptureShortcut(false, setOpen))
      fireEvent.keyDown(window, chord)
      expect(setOpen).not.toHaveBeenCalled()
    } finally {
      phone.mockRestore()
    }
  })
})

describe('useQuickCaptureShortcut', () => {
  it('registers the platform-default chord on mount', async () => {
    const setOpen = vi.fn()
    renderHook(() => useQuickCaptureShortcut(false, setOpen))
    await flush()

    expect(mockedRegister).toHaveBeenCalledWith(DEFAULT_CHORD, expect.any(Function))
  })

  it('registers a user-configured chord from localStorage', async () => {
    localStorage.setItem(QUICK_CAPTURE_SHORTCUT_STORAGE_KEY, 'Ctrl+Alt+Q')
    const setOpen = vi.fn()
    renderHook(() => useQuickCaptureShortcut(false, setOpen))
    await flush()

    expect(mockedRegister).toHaveBeenCalledWith('Ctrl+Alt+Q', expect.any(Function))
  })

  it('sequences unregister AFTER an in-flight register resolves (#754 race)', async () => {
    let resolveRegister!: () => void
    mockedRegister.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveRegister = resolve
        }),
    )
    const setOpen = vi.fn()
    const { unmount } = renderHook(() => useQuickCaptureShortcut(false, setOpen))
    await flush()
    expect(mockedRegister).toHaveBeenCalledTimes(1)

    unmount()
    await flush()
    // The register IPC is still in flight — the unregister must wait on
    // the chain, not race the backend.
    expect(mockedUnregister).not.toHaveBeenCalled()

    resolveRegister()
    await flush()
    expect(mockedUnregister).toHaveBeenCalledWith(DEFAULT_CHORD)
  })

  it('rebinds on a storage event: unregister old chord, then register new', async () => {
    const setOpen = vi.fn()
    renderHook(() => useQuickCaptureShortcut(false, setOpen))
    await flush()
    expect(mockedRegister).toHaveBeenCalledWith(DEFAULT_CHORD, expect.any(Function))

    localStorage.setItem(QUICK_CAPTURE_SHORTCUT_STORAGE_KEY, 'Ctrl+Alt+J')
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: QUICK_CAPTURE_SHORTCUT_STORAGE_KEY }))
    })
    await flush()

    expect(mockedUnregister).toHaveBeenCalledWith(DEFAULT_CHORD)
    expect(mockedRegister).toHaveBeenLastCalledWith('Ctrl+Alt+J', expect.any(Function))
    // Strict order: the old chord is unregistered before the new register.
    const unregisterOrder = mockedUnregister.mock.invocationCallOrder[0]
    const secondRegisterOrder = mockedRegister.mock.invocationCallOrder[1]
    expect(unregisterOrder).toBeDefined()
    expect(secondRegisterOrder).toBeDefined()
    expect(unregisterOrder as number).toBeLessThan(secondRegisterOrder as number)
  })

  it('ignores storage events for other keys', async () => {
    const setOpen = vi.fn()
    renderHook(() => useQuickCaptureShortcut(false, setOpen))
    await flush()

    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: 'some-other-key' }))
    })
    await flush()

    expect(mockedRegister).toHaveBeenCalledTimes(1)
    expect(mockedUnregister).not.toHaveBeenCalled()
  })

  it('opens the quick-capture dialog when the registered handler fires', async () => {
    const setOpen = vi.fn()
    renderHook(() => useQuickCaptureShortcut(false, setOpen))
    await flush()

    const [, handler] = mockedRegister.mock.calls[0] ?? []
    expect(handler).toBeTypeOf('function')
    act(() => {
      ;(handler as () => void)()
    })

    expect(setOpen).toHaveBeenCalledWith(true)
  })

  it.each([
    { was: 'hidden', minimized: false, visible: false, back: ['hide'] },
    { was: 'minimized', minimized: true, visible: true, back: ['minimize'] },
    { was: 'minimized on a Mac', minimized: true, visible: false, back: ['minimize'] },
    { was: 'on the screen', minimized: false, visible: true, back: [] },
  ])('puts a window that was $was back once the dialog closes', async (each) => {
    appWindow.isMinimized.mockResolvedValueOnce(each.minimized)
    appWindow.isVisible.mockResolvedValueOnce(each.visible)
    const wentAway = () =>
      (['hide', 'minimize'] as const).filter((op) => appWindow[op].mock.calls.length > 0)
    const { rerender } = renderHook(({ open }) => useQuickCaptureShortcut(open, vi.fn()), {
      initialProps: { open: false },
    })
    await flush()
    const press = mockedRegister.mock.calls[0]?.[1] as () => void
    press()
    rerender({ open: true })
    await vi.waitFor(() => expect(appWindow.setFocus).toHaveBeenCalledTimes(1))
    // Pressed again in the open dialog, when the window is on the screen.
    press()
    await vi.waitFor(() => expect(appWindow.setFocus).toHaveBeenCalledTimes(2))
    await flush()
    expect(wentAway()).toEqual([])

    rerender({ open: false })
    await vi.waitFor(() => expect(wentAway()).toEqual(each.back))
    // Opened from inside the app, it leaves the window alone.
    vi.clearAllMocks()
    rerender({ open: true })
    rerender({ open: false })
    await flush()
    expect(wentAway()).toEqual([])
  })

  it("brings the window forward for the tray's Quick capture, and puts it back", async () => {
    appWindow.isVisible.mockResolvedValueOnce(false)
    const { rerender } = renderHook(({ open }) => useQuickCaptureShortcut(open, vi.fn()), {
      initialProps: { open: false },
    })
    await flush()
    listeners.get('tray')?.({ payload: 'capture' })
    rerender({ open: true })
    await vi.waitFor(() => expect(appWindow.setFocus).toHaveBeenCalledTimes(1))
    expect(appWindow.hide).not.toHaveBeenCalled()

    rerender({ open: false })
    await vi.waitFor(() => expect(appWindow.hide).toHaveBeenCalledTimes(1))
  })

  it('puts it back too when the dialog closes before the window has come forward', async () => {
    appWindow.isMinimized.mockResolvedValueOnce(true)
    let show = () => {}
    appWindow.show.mockReturnValueOnce(new Promise<void>((resolve) => (show = resolve)))
    const { rerender } = renderHook(({ open }) => useQuickCaptureShortcut(open, vi.fn()), {
      initialProps: { open: false },
    })
    await flush()
    const press = mockedRegister.mock.calls[0]?.[1] as () => void
    press()
    rerender({ open: true })
    rerender({ open: false })
    await vi.waitFor(() => expect(appWindow.show).toHaveBeenCalledTimes(1))
    expect(appWindow.minimize).not.toHaveBeenCalled()
    show()
    await vi.waitFor(() => expect(appWindow.minimize).toHaveBeenCalledTimes(1))
  })

  it('leaves it on the screen when the user closed it to the tray in between and opened it again', async () => {
    appWindow.isVisible.mockResolvedValueOnce(false)
    const { rerender } = renderHook(({ open }) => useQuickCaptureShortcut(open, vi.fn()), {
      initialProps: { open: false },
    })
    await flush()
    const press = mockedRegister.mock.calls[0]?.[1] as () => void
    press()
    rerender({ open: true })
    await vi.waitFor(() => expect(appWindow.setFocus).toHaveBeenCalledTimes(1))
    listeners.get('tray')?.({ payload: 'hide' })

    rerender({ open: false })
    await flush()
    await flush()
    expect(appWindow.hide).not.toHaveBeenCalled()
  })

  it('on Linux it keeps its place, which X11 forgets for a hidden window', async () => {
    const linux = vi
      .spyOn(navigator, 'userAgent', 'get')
      .mockReturnValue('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 Safari/605.1.15')
    try {
      appWindow.isVisible.mockResolvedValueOnce(false)
      const { rerender } = renderHook(({ open }) => useQuickCaptureShortcut(open, vi.fn()), {
        initialProps: { open: false },
      })
      await flush()
      const press = mockedRegister.mock.calls[0]?.[1] as () => void
      press()
      rerender({ open: true })
      rerender({ open: false })
      await vi.waitFor(() => expect(appWindow.setPosition.mock.calls).toEqual([[{ x: 40, y: 30 }]]))
      expect(appWindow.hide.mock.invocationCallOrder[0]).toBeLessThan(
        appWindow.setPosition.mock.invocationCallOrder[0] as number,
      )
    } finally {
      linux.mockRestore()
    }
  })

  it('does NOT open the dialog when the handler fires after unmount', async () => {
    const setOpen = vi.fn()
    const { unmount } = renderHook(() => useQuickCaptureShortcut(false, setOpen))
    await flush()
    const [, handler] = mockedRegister.mock.calls[0] ?? []

    unmount()
    await flush()
    act(() => {
      ;(handler as () => void)()
    })

    expect(setOpen).not.toHaveBeenCalled()
  })

  it('logs a registration failure and keeps the chain alive for cleanup', async () => {
    mockedRegister.mockRejectedValueOnce(new Error('chord taken'))
    const setOpen = vi.fn()
    const { unmount } = renderHook(() => useQuickCaptureShortcut(false, setOpen))
    await flush()

    expect(mockedLogger.warn).toHaveBeenCalledWith(
      'App',
      'failed to register quick-capture global shortcut',
      { accelerator: DEFAULT_CHORD },
      expect.any(Error),
    )

    // A failed register must not poison the chain — cleanup still
    // unregisters (best-effort) in order.
    unmount()
    await flush()
    expect(mockedUnregister).toHaveBeenCalledWith(DEFAULT_CHORD)
  })

  it('logs an unregister failure without throwing', async () => {
    mockedUnregister.mockRejectedValueOnce(new Error('not registered'))
    const setOpen = vi.fn()
    const { unmount } = renderHook(() => useQuickCaptureShortcut(false, setOpen))
    await flush()

    unmount()
    await flush()

    expect(mockedLogger.warn).toHaveBeenCalledWith(
      'App',
      'failed to unregister quick-capture global shortcut',
      { accelerator: DEFAULT_CHORD },
      expect.any(Error),
    )
  })
})
