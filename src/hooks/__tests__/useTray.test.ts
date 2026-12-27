/**
 * Tests for useTray — the app shell's half of the tray icon.
 *
 * The backend is an in-memory switch and the menu's words; the tray's events
 * are sent through the captured `listen` handler.
 */

import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { deferred } from '@/__tests__/helpers/invoke'
import { useTray } from '@/hooks/useTray'
import type { TrayText } from '@/lib/bindings'
import { formatDate } from '@/lib/date-utils'
import { i18n, t } from '@/lib/i18n'
import { setLocale } from '@/lib/i18n/set-locale'
import { notify } from '@/lib/notify'
import { OPEN_QUICK_CAPTURE_EVENT } from '@/lib/overlay-events'
import { isMobilePlatform } from '@/lib/platform'
import { PREFERENCES, readPreference } from '@/lib/preferences'
import { queryClient } from '@/lib/query-client'
import { trackWrite } from '@/lib/unanswered-writes'
import { useJournalStore } from '@/stores/journal'
import { useNavigationStore } from '@/stores/navigation'

const mockGet = vi.fn()
const mockSet = vi.fn()
const mockNotifyTask = vi.fn()
vi.mock('@/lib/bindings', () => ({
  commands: {
    getKeepRunning: () => mockGet(),
    setKeepRunning: (enabled: boolean, text: TrayText) => mockSet(enabled, text),
    notifyTask: (notification: unknown) => mockNotifyTask(notification),
  },
}))
vi.mock('@/lib/notify', () => ({ notify: { error: vi.fn() } }))
vi.mock('@/lib/platform', async (original) => ({
  ...(await original<typeof import('@/lib/platform')>()),
  isMobilePlatform: vi.fn(() => false),
}))

const listeners = new Map<string, (event: { payload: unknown }) => void>()
/** What the page told the backend, in order. */
let told: unknown[][]
vi.mock('@tauri-apps/api/event', () => ({
  emit: async (...event: unknown[]) => void told.push(event),
  listen: async (name: string, handler: (event: { payload: unknown }) => void) => {
    listeners.set(name, handler)
    return () => listeners.delete(name)
  },
}))

let stored: boolean
/** The words on the icon's menu; `undefined` while there is no icon. */
let menu: TrayText | undefined

const ok = (data: unknown) => ({ status: 'ok', data })

beforeEach(() => {
  vi.clearAllMocks()
  queryClient.clear()
  localStorage.clear()
  vi.mocked(isMobilePlatform).mockReturnValue(false)
  stored = false
  menu = undefined
  told = []
  mockGet.mockImplementation(async () => ok(stored))
  mockSet.mockImplementation(async (enabled: boolean, text: TrayText) => {
    stored = enabled
    menu = enabled ? text : undefined
    return ok(null)
  })
  mockNotifyTask.mockResolvedValue(ok(null))
})

afterEach(async () => {
  // i18next is a singleton shared by every suite in this worker.
  await act(async () => {
    await i18n.changeLanguage('en')
  })
})

async function renderWithTray() {
  renderHook(() => useTray())
  await waitFor(() => expect(listeners.has('tray')).toBe(true))
  return (payload: string) => act(async () => listeners.get('tray')?.({ payload }))
}

describe('useTray at start', () => {
  it('puts the icon up in the shown language, and again after a language change', async () => {
    stored = true
    renderHook(() => useTray())
    await waitFor(() =>
      expect(menu).toEqual({
        open: 'Open Agaric',
        capture: 'Quick capture',
        today: 'Today',
        quit: 'Quit',
      }),
    )

    await act(async () => {
      await setLocale('es')
    })

    await waitFor(() =>
      expect(menu).toEqual({
        open: 'Abrir Agaric',
        capture: 'Captura rápida',
        today: 'Hoy',
        quit: 'Salir',
      }),
    )
  })

  it('makes no icon while the switch is off', async () => {
    renderHook(() => useTray())
    await waitFor(() => expect(mockGet).toHaveBeenCalled())
    await act(async () => {
      await mockGet.mock.results[0]?.value
    })
    expect(mockSet).not.toHaveBeenCalled()
  })

  it('says so when the icon cannot be made at start', async () => {
    stored = true
    mockSet.mockImplementation(async () => {
      stored = false
      return { status: 'error', error: { kind: 'invalid_operation', message: 'no session bus' } }
    })
    renderHook(() => useTray())
    await waitFor(() =>
      expect(notify.error).toHaveBeenCalledExactlyOnceWith(t('settings.keepRunning.failed')),
    )
    expect(queryClient.getQueryData(['keepRunning'])).toBe(false)
  })

  it('stays on when the setting could not be written, as the backend has it', async () => {
    stored = true
    mockSet.mockResolvedValue({
      status: 'error',
      error: { kind: 'database', message: 'database is locked' },
    })
    renderHook(() => useTray())
    await waitFor(() => expect(notify.error).toHaveBeenCalledOnce())
    expect(queryClient.getQueryData(['keepRunning'])).toBe(true)
  })

  it('asks nothing on a phone', async () => {
    vi.mocked(isMobilePlatform).mockReturnValue(true)
    await renderWithTray()
    expect(mockGet).not.toHaveBeenCalled()
  })
})

describe('useTray events', () => {
  it.each(['hide', 'quit', 'save'])('saves what is being typed on %s', async (payload) => {
    const save = vi.fn()
    window.addEventListener('pagehide', save)
    const send = await renderWithTray()

    await send(payload)

    window.removeEventListener('pagehide', save)
    expect(save).toHaveBeenCalledTimes(1)
  })

  it('ends the app on quit once what was typed is saved', async () => {
    const save = deferred<void>()
    const typed = () => void trackWrite(save.promise)
    window.addEventListener('pagehide', typed)
    const send = await renderWithTray()

    await send('quit')
    window.removeEventListener('pagehide', typed)
    expect(told).toEqual([['tray-listening', true]])

    await act(async () => save.resolve())
    expect(told).toEqual([
      ['tray-listening', true],
      ['tray-saved', 'quit'],
    ])
  })

  it('tells a session that only asked once what was typed is saved', async () => {
    const save = deferred<void>()
    const typed = () => void trackWrite(save.promise)
    window.addEventListener('pagehide', typed)
    const send = await renderWithTray()

    await send('save')
    window.removeEventListener('pagehide', typed)
    expect(told).toEqual([['tray-listening', true]])

    await act(async () => save.resolve())
    expect(told).toEqual([
      ['tray-listening', true],
      ['tray-saved', 'save'],
    ])
  })

  it('says when nobody will answer any more, as on the crash screen', async () => {
    const { unmount } = renderHook(() => useTray())
    await waitFor(() => expect(told).toEqual([['tray-listening', true]]))

    unmount()

    expect(told).toEqual([
      ['tray-listening', true],
      ['tray-listening', false],
    ])
  })

  it('stays open after the window hides', async () => {
    const send = await renderWithTray()
    await send('hide')
    expect(told).toEqual([['tray-listening', true]])
  })

  it('explains the first hidden window, and only that one', async () => {
    const send = await renderWithTray()

    await send('quit')
    expect(mockNotifyTask).not.toHaveBeenCalled()

    await send('hide')
    await send('hide')

    expect(mockNotifyTask).toHaveBeenCalledExactlyOnceWith({
      title: 'Agaric keeps running',
      body: 'Quit it from the icon in the tray.',
    })
  })

  it('explains the next one when the notification did not go out', async () => {
    mockNotifyTask.mockResolvedValueOnce({
      status: 'error',
      error: { kind: 'invalid_operation', message: 'no daemon' },
    })
    const send = await renderWithTray()

    await send('hide')
    expect(readPreference(PREFERENCES.keepRunningExplained)).toBe(false)

    await send('hide')
    expect(readPreference(PREFERENCES.keepRunningExplained)).toBe(true)
  })

  it('opens an empty Quick capture', async () => {
    const opened: unknown[] = []
    const onOpen = (e: Event) => opened.push((e as CustomEvent).detail)
    window.addEventListener(OPEN_QUICK_CAPTURE_EVENT, onOpen)
    const send = await renderWithTray()

    await send('capture')

    window.removeEventListener(OPEN_QUICK_CAPTURE_EVENT, onOpen)
    expect(opened).toEqual([''])
  })

  it("opens today's page from any view", async () => {
    useNavigationStore.getState().setView('settings')
    useJournalStore.getState().navigateToDate(new Date(2020, 0, 1), 'weekly')
    const send = await renderWithTray()

    await send('today')

    expect(useNavigationStore.getState().currentView).toBe('journal')
    const { mode, currentDate } = useJournalStore.getState()
    expect(mode).toBe('daily')
    expect(formatDate(currentDate)).toBe(formatDate(new Date()))
  })
})
