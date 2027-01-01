/**
 * Tests for useAndroidShareTarget: text another Android app shared
 * opens Quick Capture once, holding it, and each shortcut behind the app's
 * icon opens its view once.
 *
 * The bridge here takes as `MainActivity`'s does: reading what is pending
 * clears it. Quick Capture is read from the `OPEN_QUICK_CAPTURE_EVENT`
 * `useAppDialogs` listens for, the rest from the stores.
 */

import { act, renderHook } from '@testing-library/react'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'

import { useAndroidShareTarget } from '@/hooks/useAndroidShareTarget'
import { MAX_CAPTURE_TEXT_BYTES } from '@/hooks/useDeepLinkRouter'
import { formatDate } from '@/lib/date-utils'
import { i18n, t } from '@/lib/i18n'
import { setLocale } from '@/lib/i18n/set-locale'
import { logger } from '@/lib/logger'
import { markOnboardingDone, WELCOME_CLOSED_EVENT } from '@/lib/onboarding'
import { CLOSE_ALL_OVERLAYS_EVENT, OPEN_QUICK_CAPTURE_EVENT } from '@/lib/overlay-events'
import { useBootStore } from '@/stores/boot'
import { useJournalStore } from '@/stores/journal'
import { useNavigationStore } from '@/stores/navigation'
import { useSearchSheetStore } from '@/stores/useSearchSheetStore'

vi.mock('@/lib/logger', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

let pending: string | null
let pendingAction: string | null
/** The names on the icon's shortcuts, in their order. */
let labels: string[]
let opened: string[]
const setQuickCaptureOpen = vi.fn()
let visibility: DocumentVisibilityState

function recordOpen(e: Event): void {
  opened.push((e as CustomEvent<string>).detail)
}

function setVisibility(state: DocumentVisibilityState): void {
  visibility = state
  document.dispatchEvent(new Event('visibilitychange'))
}

beforeEach(() => {
  vi.clearAllMocks()
  pending = null
  pendingAction = null
  labels = []
  opened = []
  markOnboardingDone()
  useBootStore.setState({ state: 'ready' })
  useNavigationStore.getState().setView('pages')
  useJournalStore.getState().navigateToDate(new Date(2020, 0, 15), 'weekly')
  useSearchSheetStore.getState().close()
  visibility = 'visible'
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility)
  window.AgaricShareBridge = {
    readClipboard: () => '',
    readClipboardHtml: () => undefined,
    takePendingText: () => {
      const text = pending
      pending = null
      return text
    },
    takePendingAction: () => {
      const action = pendingAction
      pendingAction = null
      return action
    },
    setShortcutLabels: (...names) => {
      labels = names
    },
    shareText: () => {},
    showKeyboard: () => {},
  }
  window.addEventListener(OPEN_QUICK_CAPTURE_EVENT, recordOpen)
})

afterEach(() => {
  window.removeEventListener(OPEN_QUICK_CAPTURE_EVENT, recordOpen)
  delete window.AgaricShareBridge
  localStorage.clear()
  vi.restoreAllMocks()
})

describe('useAndroidShareTarget', () => {
  it('opens Quick Capture once with the text a share started the app with', () => {
    pending = 'https://example.com/article'

    renderHook(() => useAndroidShareTarget(setQuickCaptureOpen))

    expect(opened).toEqual(['https://example.com/article'])
    expect(pending).toBeNull()

    // Coming back to the app later must not replay the same share.
    setVisibility('hidden')
    setVisibility('visible')
    expect(opened).toEqual(['https://example.com/article'])
  })

  it('opens Quick Capture when the running app comes back with a share', () => {
    renderHook(() => useAndroidShareTarget(setQuickCaptureOpen))
    expect(opened).toEqual([])

    setVisibility('hidden')
    pending = 'a paragraph'
    setVisibility('visible')

    expect(opened).toEqual(['a paragraph'])
  })

  it('leaves the text for the resume when the page only goes hidden', () => {
    renderHook(() => useAndroidShareTarget(setQuickCaptureOpen))

    pending = 'kept'
    setVisibility('hidden')

    expect(opened).toEqual([])
    expect(pending).toBe('kept')
  })

  it('stops reading once unmounted', () => {
    const { unmount } = renderHook(() => useAndroidShareTarget(setQuickCaptureOpen))
    unmount()

    pending = 'after unmount'
    setVisibility('visible')

    expect(opened).toEqual([])
    expect(pending).toBe('after unmount')
  })

  it('logs a warning and opens nothing when the bridge throws', () => {
    const failure = new Error('bridge gone')
    window.AgaricShareBridge = {
      readClipboard: () => '',
      readClipboardHtml: () => undefined,
      takePendingText: () => {
        throw failure
      },
      takePendingAction: () => {
        throw failure
      },
      setShortcutLabels: () => {
        throw failure
      },
      shareText: () => {},
      showKeyboard: () => {
        throw failure
      },
    }

    renderHook(() => useAndroidShareTarget(setQuickCaptureOpen))

    expect(opened).toEqual([])
    expect(logger.warn).toHaveBeenCalledWith(
      'share',
      'reading the text shared from another app failed',
      undefined,
      failure,
    )
    expect(logger.warn).toHaveBeenCalledWith(
      'share',
      'reading the shortcut that started the app failed',
      undefined,
      failure,
    )
    expect(logger.warn).toHaveBeenCalledWith(
      'share',
      "naming the icon's shortcuts failed",
      undefined,
      failure,
    )
  })

  it('refuses a text longer than a block can hold with the capture link toast', () => {
    pending = 'x'.repeat(MAX_CAPTURE_TEXT_BYTES + 1)

    renderHook(() => useAndroidShareTarget(setQuickCaptureOpen))

    expect(opened).toEqual([])
    expect(toast.error).toHaveBeenCalledWith(t('quickCapture.linkTooLong'))
  })

  it('opens nothing for a share that brought an empty text', () => {
    pending = ''

    renderHook(() => useAndroidShareTarget(setQuickCaptureOpen))

    expect(opened).toEqual([])
  })

  it('does nothing where there is no bridge', () => {
    delete window.AgaricShareBridge

    renderHook(() => useAndroidShareTarget(setQuickCaptureOpen))
    setVisibility('visible')

    expect(opened).toEqual([])
    expect(logger.warn).not.toHaveBeenCalled()
  })

  /** What is on screen, as the stores the app draws from hold it. */
  function shown(): Record<string, unknown> {
    const journal = useJournalStore.getState()
    const sheet = useSearchSheetStore.getState()
    return {
      view: useNavigationStore.getState().currentView,
      day: `${journal.mode} ${formatDate(journal.currentDate)}`,
      search: sheet.open && sheet.mode,
      captured: opened,
    }
  }
  const untouched = { view: 'pages', day: 'weekly 2020-01-15', search: false, captured: [] }

  describe.each([
    ['capture', { ...untouched, captured: [''] }],
    ['today', { ...untouched, view: 'journal', day: `daily ${formatDate(new Date())}` }],
    ['search', { ...untouched, search: 'all-pages' }],
  ])('the shortcut %s', (action, expected) => {
    it('opens its view once when it started the app', () => {
      pendingAction = action

      renderHook(() => useAndroidShareTarget(setQuickCaptureOpen))
      expect(shown()).toEqual(expected)

      // Leaving what it opened and coming back must not open it again.
      useNavigationStore.getState().setView('pages')
      useSearchSheetStore.getState().close()
      setVisibility('hidden')
      setVisibility('visible')
      expect(useNavigationStore.getState().currentView).toBe('pages')
      expect(useSearchSheetStore.getState().open).toBe(false)
      expect(opened).toEqual(expected.captured)
    })

    it('opens its view when the running app comes back with it', () => {
      renderHook(() => useAndroidShareTarget(setQuickCaptureOpen))
      expect(shown()).toEqual(untouched)

      setVisibility('hidden')
      pendingAction = action
      setVisibility('visible')

      expect(shown()).toEqual(expected)
    })
  })

  describe('before the welcome is answered', () => {
    const closeWelcome = () => window.dispatchEvent(new CustomEvent(WELCOME_CLOSED_EVENT))
    beforeEach(() => localStorage.clear())

    it('a shortcut that started the app opens once, when the welcome has closed', () => {
      pendingAction = 'search'
      renderHook(() => useAndroidShareTarget(setQuickCaptureOpen), {
        reactStrictMode: true,
      })
      setVisibility('hidden')
      setVisibility('visible')
      expect(shown()).toEqual(untouched)

      closeWelcome()
      expect(shown()).toEqual({ ...untouched, search: 'all-pages' })

      useSearchSheetStore.getState().close()
      closeWelcome()
      expect(shown()).toEqual(untouched)
    })

    it('opens nothing once unmounted', () => {
      pendingAction = 'search'
      const { unmount } = renderHook(() => useAndroidShareTarget(setQuickCaptureOpen))
      unmount()

      closeWelcome()

      expect(shown()).toEqual(untouched)
    })

    it('a shortcut into the running app opens at once, in place of the one that waits', () => {
      pendingAction = 'search'
      renderHook(() => useAndroidShareTarget(setQuickCaptureOpen))

      pendingAction = 'capture'
      setVisibility('visible')
      closeWelcome()

      expect(shown()).toEqual({ ...untouched, captured: [''] })
    })
  })

  it('waits for the start, which can still change the space and its view', () => {
    useBootStore.setState({ state: 'booting' })
    pendingAction = 'today'
    renderHook(() => useAndroidShareTarget(setQuickCaptureOpen))
    expect(shown()).toEqual(untouched)

    act(() => useBootStore.setState({ state: 'ready' }))

    expect(shown()).toEqual({
      ...untouched,
      view: 'journal',
      day: `daily ${formatDate(new Date())}`,
    })
  })

  it('closes what an earlier shortcut or the menu left open, and nothing without one', () => {
    const closeAll = vi.fn()
    window.addEventListener(CLOSE_ALL_OVERLAYS_EVENT, closeAll)
    onTestFinished(() => window.removeEventListener(CLOSE_ALL_OVERLAYS_EVENT, closeAll))
    renderHook(() => useAndroidShareTarget(setQuickCaptureOpen))
    useSearchSheetStore.getState().open$('all-pages')

    setVisibility('visible')
    expect(useSearchSheetStore.getState().open).toBe(true)
    expect(setQuickCaptureOpen).not.toHaveBeenCalled()
    expect(closeAll).not.toHaveBeenCalled()

    pendingAction = 'today'
    setVisibility('visible')

    expect(closeAll).toHaveBeenCalledTimes(1)
    expect(useSearchSheetStore.getState().open).toBe(false)
    expect(setQuickCaptureOpen).toHaveBeenLastCalledWith(false)

    setQuickCaptureOpen.mockClear()
    useSearchSheetStore.getState().open$('all-pages')
    pendingAction = 'capture'
    setVisibility('visible')

    expect(useSearchSheetStore.getState().open).toBe(false)
    expect(setQuickCaptureOpen).not.toHaveBeenCalledWith(false)
  })

  it('names the shortcuts in the shown language, and again when it changes', async () => {
    renderHook(() => useAndroidShareTarget(setQuickCaptureOpen))
    expect(labels).toEqual(['New note', 'Today', 'Search'])

    try {
      await act(async () => {
        await setLocale('es')
      })
      expect(labels).toEqual(['Nueva nota', 'Hoy', 'Búsqueda'])
    } finally {
      await act(async () => {
        await i18n.changeLanguage('en')
      })
    }
  })
})
