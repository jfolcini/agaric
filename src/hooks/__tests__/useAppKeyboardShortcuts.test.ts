/**
 * Unit tests for useAppKeyboardShortcuts.
 *
 * Validates the hook in isolation: the 5 keydown listeners are installed,
 * dispatch to the right callback for each shortcut, gate correctly
 * (journal-view, mobile, typing-in-field), respect modifiers, and tear
 * down on unmount. Integration coverage (rebinding via Settings,
 * journal-mode date math) lives in `App.test.tsx`; we don't duplicate
 * those scenarios here — instead we pin the contract that the hook
 * delegates to the same `matchesShortcutBinding` matcher that App.test
 * already exercises.
 */

import { fireEvent, renderHook } from '@testing-library/react'
import { format, isToday } from 'date-fns'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'

import { useAppKeyboardShortcuts } from '@/hooks/useAppKeyboardShortcuts'
import type { UiCopy } from '@/lib/i18n'
import { resetAllShortcuts, setCustomShortcut } from '@/lib/keyboard-config'
import { type NewPageRequest, OPEN_NEW_PAGE_DIALOG_EVENT } from '@/lib/overlay-events'
import { __resetPlatformCacheForTests } from '@/lib/platform'
import { quitApp } from '@/lib/platform/window'
import { PREFERENCES, readPreference, writePreference } from '@/lib/preferences'
import { useBlockStore } from '@/stores/blocks'
import { useJournalStore } from '@/stores/journal'
import { useNavigationStore } from '@/stores/navigation'
import { useSpaceStore } from '@/stores/space'
import { type Tab, useTabsStore } from '@/stores/tabs'
import { useCommandPaletteStore } from '@/stores/useCommandPaletteStore'
import { useInPageFindStore } from '@/stores/useInPageFindStore'
import { useSearchSheetStore } from '@/stores/useSearchSheetStore'

vi.mock('@/lib/announcer', () => ({ announce: vi.fn() }))
vi.mock('@/lib/logger', () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}))

vi.mock('@/lib/platform/window', () => ({ quitApp: vi.fn() }))
vi.mock('@/lib/bindings', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/bindings')>()
  return {
    ...actual,
    commands: {
      ...actual.commands,
      // Opening a page stamps it for the Pages view's "Last opened" sort.
      recordPageOpen: () => Promise.resolve({ status: 'ok', data: null }),
    },
  }
})

const t = (key: string) => key as UiCopy

beforeEach(() => {
  vi.clearAllMocks()

  useNavigationStore.setState({
    currentView: 'journal',
    selectedBlockId: null,
  })
  useTabsStore.setState({
    tabs: [{ id: '0', pageStack: [], label: '' }],
    activeTabIndex: 0,
    tabsBySpace: {},
    activeTabIndexBySpace: {},
  })

  useSpaceStore.setState({
    currentSpaceId: 'SPACE_PERSONAL',
    availableSpaces: [
      { id: 'SPACE_PERSONAL', name: 'Personal', accent_color: null },
      { id: 'SPACE_WORK', name: 'Work', accent_color: null },
      { id: 'SPACE_HOME', name: 'Home', accent_color: null },
    ],
    isReady: true,
  })

  useJournalStore.setState({
    mode: 'daily',
    currentDate: new Date('2025-01-15T00:00:00Z'),
    scrollToDate: null,
  })
})

afterEach(() => {
  // Restore to keep state isolated between describe blocks.
  vi.restoreAllMocks()
})

// ---------------------------------------------------------------------------
// 1. Each shortcut fires its callback / store action.
// ---------------------------------------------------------------------------

describe('useAppKeyboardShortcuts — global shortcuts (window listener)', () => {
  // A page is on screen to find in.
  beforeEach(() => {
    useInPageFindStore.setState({ container: document.createElement('div') })
  })

  it('Ctrl+F (findInPage,) opens the in-page find toolbar', () => {
    // Reset the find store explicitly so prior test runs don't leak state.
    useInPageFindStore.setState({ open: false, query: '', lastQuery: '' })
    renderHook(() => useAppKeyboardShortcuts({ t, isTouchPhone: false }))

    fireEvent.keyDown(window, { key: 'f', ctrlKey: true })

    // The rebind reclaims Ctrl+F for the in-page find toolbar;
    // the global search view now lives under Ctrl+Shift+F.
    expect(useInPageFindStore.getState().open).toBe(true)
    expect(useNavigationStore.getState().currentView).toBe('journal')
  })

  it('Ctrl+H (replaceInPage) opens the find toolbar with its replace row; Ctrl+F without it', () => {
    useInPageFindStore.setState({ open: false, query: '', lastQuery: '', replaceOpen: false })
    renderHook(() => useAppKeyboardShortcuts({ t, isTouchPhone: false }))

    fireEvent.keyDown(window, { key: 'h', ctrlKey: true })
    expect(useInPageFindStore.getState()).toMatchObject({ open: true, replaceOpen: true })

    useInPageFindStore.getState().close()
    fireEvent.keyDown(window, { key: 'f', ctrlKey: true })
    expect(useInPageFindStore.getState()).toMatchObject({ open: true, replaceOpen: false })
  })

  it('Ctrl+F and Ctrl+H do nothing from a dialog, which hides the page they search', () => {
    useInPageFindStore.setState({ open: false, query: '', lastQuery: '', replaceOpen: false })
    renderHook(() => useAppKeyboardShortcuts({ t, isTouchPhone: false }))
    const dialog = document.createElement('div')
    dialog.setAttribute('role', 'dialog')
    dialog.innerHTML = '<button>In it</button>'
    document.body.append(dialog)
    const button = dialog.querySelector('button') as HTMLButtonElement
    button.focus()

    for (const key of ['f', 'h']) {
      // Taken all the same: the web view has a search of its own on Ctrl+F.
      expect(fireEvent.keyDown(button, { key, ctrlKey: true })).toBe(false)
    }
    expect(useInPageFindStore.getState().open).toBe(false)
    dialog.remove()
  })

  it('Ctrl+F in a view with no page goes to its own search field, and opens no bar without one', () => {
    useInPageFindStore.setState({ open: false, query: '', container: null })
    renderHook(() => useAppKeyboardShortcuts({ t, isTouchPhone: false }))
    fireEvent.keyDown(window, { key: 'f', ctrlKey: true })
    expect(useInPageFindStore.getState().open).toBe(false)

    const view = document.createElement('div')
    view.innerHTML = '<div data-slot="search-input"><input value="milk" /></div>'
    document.body.append(view)
    const field = view.querySelector('input') as HTMLInputElement
    fireEvent.keyDown(window, { key: 'f', ctrlKey: true })
    expect(field).toHaveFocus()
    expect([field.selectionStart, field.selectionEnd]).toEqual([0, 4])
    expect(useInPageFindStore.getState().open).toBe(false)
    view.remove()
  })

  it('Ctrl+Shift+F (focusSearch) sets navigation view to "search"', () => {
    renderHook(() => useAppKeyboardShortcuts({ t, isTouchPhone: false }))

    fireEvent.keyDown(window, { key: 'F', ctrlKey: true, shiftKey: true })

    expect(useNavigationStore.getState().currentView).toBe('search')
  })

  it('Ctrl+. (runLastCommand) runs the most recent palette command directly (Phase 8)', async () => {
    // Seed a previously-run command under the active space.
    localStorage.setItem(
      'recent_commands:SPACE_PERSONAL',
      JSON.stringify([{ id: 'go-settings', runAt: '2026-05-19T00:00:00Z' }]),
    )
    renderHook(() => useAppKeyboardShortcuts({ t, isTouchPhone: false }))

    fireEvent.keyDown(window, { key: '.', ctrlKey: true })

    // The command ran without opening the palette dialog.
    expect(useNavigationStore.getState().currentView).toBe('settings')
    expect(useCommandPaletteStore.getState().open).toBe(false)
    // The id stays at position 0 (consecutive Cmd+. keeps running it).
    const recents = JSON.parse(localStorage.getItem('recent_commands:SPACE_PERSONAL') ?? '[]')
    expect(recents[0]?.id).toBe('go-settings')
  })

  it('Ctrl+. with no recent commands opens the palette in commands mode (Phase 8)', async () => {
    localStorage.removeItem('recent_commands:SPACE_PERSONAL')
    renderHook(() => useAppKeyboardShortcuts({ t, isTouchPhone: false }))

    fireEvent.keyDown(window, { key: '.', ctrlKey: true })

    expect(useCommandPaletteStore.getState().open).toBe(true)
    expect(useCommandPaletteStore.getState().mode).toBe('commands')
  })

  it('Ctrl+. skips when typing in an input (Phase 8)', async () => {
    localStorage.setItem(
      'recent_commands:SPACE_PERSONAL',
      JSON.stringify([{ id: 'go-settings', runAt: '2026-05-19T00:00:00Z' }]),
    )
    renderHook(() => useAppKeyboardShortcuts({ t, isTouchPhone: false }))

    const input = document.createElement('input')
    document.body.append(input)
    try {
      const navBefore = useNavigationStore.getState().currentView
      fireEvent.keyDown(input, { key: '.', ctrlKey: true })
      // Field-typing gate fires — view does not change.
      expect(useNavigationStore.getState().currentView).toBe(navBefore)
    } finally {
      input.remove()
    }
  })

  it('the key of Quit ends the app, over a dialog too, but not one that holds unsaved work', () => {
    setCustomShortcut('quitApp', 'Ctrl + Q')
    const dialog = document.createElement('div')
    document.body.append(dialog)
    dialog.setAttribute('role', 'dialog')
    dialog.dataset['state'] = 'open'
    onTestFinished(() => {
      dialog.remove()
      resetAllShortcuts()
    })
    renderHook(() => useAppKeyboardShortcuts({ t, isTouchPhone: false }))
    const event = new KeyboardEvent('keydown', { key: 'q', ctrlKey: true, cancelable: true })
    window.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
    expect(quitApp).toHaveBeenCalledExactlyOnceWith()

    // As a voice note being recorded is marked: nothing has saved it.
    dialog.dataset['unsaved'] = 'true'
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'q', ctrlKey: true }))
    expect(quitApp).toHaveBeenCalledOnce()
  })

  it('the key of Quit gives way to another shortcut the user set it for', () => {
    setCustomShortcut('quitApp', 'Ctrl + Q')
    setCustomShortcut('openSettings', 'Ctrl + Q')
    onTestFinished(resetAllShortcuts)
    renderHook(() => useAppKeyboardShortcuts({ t, isTouchPhone: false }))
    fireEvent.keyDown(window, { key: 'q', ctrlKey: true })
    expect(useNavigationStore.getState().currentView).toBe('settings')
    expect(quitApp).not.toHaveBeenCalled()
  })

  // The chord opens the New page dialog; the page is made there.
  it('Ctrl+N (createNewPage) opens the New page dialog and creates nothing itself', () => {
    const opened: string[] = []
    const listener = (e: Event) => opened.push((e as CustomEvent<NewPageRequest>).detail.title)
    window.addEventListener(OPEN_NEW_PAGE_DIALOG_EVENT, listener)
    try {
      renderHook(() => useAppKeyboardShortcuts({ t, isTouchPhone: false }))
      const event = new KeyboardEvent('keydown', { key: 'n', ctrlKey: true, cancelable: true })
      window.dispatchEvent(event)
      expect(event.defaultPrevented).toBe(true)
    } finally {
      window.removeEventListener(OPEN_NEW_PAGE_DIALOG_EVENT, listener)
    }
    expect(opened).toEqual([''])
    expect(useNavigationStore.getState().currentView).toBe('journal')
  })
})

describe('useAppKeyboardShortcuts — Settings', () => {
  it('Ctrl+, opens Settings, from a text field too', () => {
    renderHook(() => useAppKeyboardShortcuts({ t, isTouchPhone: false }))
    const field = document.createElement('textarea')
    document.body.append(field)
    onTestFinished(() => field.remove())
    field.focus()

    expect(fireEvent.keyDown(field, { key: ',', code: 'Comma', ctrlKey: true })).toBe(false)
    expect(useNavigationStore.getState().currentView).toBe('settings')
  })

  it('a shortcut that has no key does nothing', () => {
    setCustomShortcut('openSettings', '')
    renderHook(() => useAppKeyboardShortcuts({ t, isTouchPhone: false }))

    expect(fireEvent.keyDown(window, { key: ',', code: 'Comma', ctrlKey: true })).toBe(true)
    expect(useNavigationStore.getState().currentView).toBe('journal')
  })
})

// ---------------------------------------------------------------------------
// 1b. Collision routing — context decides which handler owns a chord.
// ---------------------------------------------------------------------------

describe('useAppKeyboardShortcuts — Ctrl+K collision (palette vs editor link)', () => {
  // `tryPaletteOpen` opens the command palette OUTSIDE the editor, but yields
  // to TipTap's own Cmd+K link command when focus is inside a ProseMirror /
  // contenteditable surface (consume WITHOUT preventDefault). Both branches:

  it('OUTSIDE the editor → opens the command palette', async () => {
    useCommandPaletteStore.setState({ open: false })
    renderHook(() => useAppKeyboardShortcuts({ t, isTouchPhone: false }))

    // Dispatch from a plain (non-editor) element so `isFocusInsideEditor`
    // runs `target.closest(...)` and finds no ProseMirror ancestor — the
    // bubbling event still reaches the window-level listener.
    const div = document.createElement('div')
    document.body.append(div)
    try {
      div.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true }),
      )
      expect(useCommandPaletteStore.getState().open).toBe(true)
    } finally {
      div.remove()
    }
  })

  it('INSIDE the editor → does NOT open the palette (editor owns the link command)', async () => {
    useCommandPaletteStore.setState({ open: false })
    renderHook(() => useAppKeyboardShortcuts({ t, isTouchPhone: false }))

    // A contenteditable ProseMirror surface as the event target.
    const pm = document.createElement('div')
    pm.className = 'ProseMirror'
    pm.setAttribute('contenteditable', 'true')
    document.body.append(pm)
    try {
      const e = new KeyboardEvent('keydown', {
        key: 'k',
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      })
      pm.dispatchEvent(e)
      // Palette stays closed AND the event is NOT prevented — so the editor's
      // own Cmd+K link keymap can still act on it.
      expect(useCommandPaletteStore.getState().open).toBe(false)
      expect(e.defaultPrevented).toBe(false)
    } finally {
      pm.remove()
    }
  })

  it('ON a control drawn in the editor → opens the command palette', () => {
    useCommandPaletteStore.setState({ open: false })
    renderHook(() => useAppKeyboardShortcuts({ t, isTouchPhone: false }))
    const pm = document.createElement('div')
    pm.className = 'ProseMirror'
    pm.setAttribute('contenteditable', 'true')
    pm.innerHTML = '<div contenteditable="false"><button>Open source</button></div>'
    document.body.append(pm)
    try {
      pm.querySelector('button')?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true }),
      )
      expect(useCommandPaletteStore.getState().open).toBe(true)
    } finally {
      pm.remove()
    }
  })
})

describe('useAppKeyboardShortcuts — Ctrl+. collision (runLastCommand vs collapseExpand)', () => {
  // `tryRunLastCommand` owns Ctrl+. OUTSIDE a field; when typing in a field
  // (i.e. inside the block editor, where the BlockTree document listener owns
  // `collapseExpand`) it consumes the event WITHOUT preventDefault so the
  // editor chord still fires. The outside-field branch (runs the command) is
  // covered above; here we pin the in-field yield contract.
  it('inside a field → does NOT preventDefault (yields Ctrl+. to collapseExpand)', () => {
    localStorage.setItem(
      'recent_commands:SPACE_PERSONAL',
      JSON.stringify([{ id: 'go-settings', runAt: '2026-05-19T00:00:00Z' }]),
    )
    renderHook(() => useAppKeyboardShortcuts({ t, isTouchPhone: false }))

    const input = document.createElement('input')
    document.body.append(input)
    try {
      const navBefore = useNavigationStore.getState().currentView
      const e = new KeyboardEvent('keydown', {
        key: '.',
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      })
      input.dispatchEvent(e)
      // No command ran (view unchanged) and the chord passes through to the
      // editor's collapse/expand handler.
      expect(useNavigationStore.getState().currentView).toBe(navBefore)
      expect(e.defaultPrevented).toBe(false)
    } finally {
      input.remove()
    }
  })
})

it('Ctrl+. that folded the ticked blocks runs no command', () => {
  localStorage.setItem(
    'recent_commands:SPACE_PERSONAL',
    JSON.stringify([{ id: 'go-settings', runAt: '2026-05-19T00:00:00Z' }]),
  )
  renderHook(() => useAppKeyboardShortcuts({ t, isTouchPhone: false }))
  const before = useNavigationStore.getState().currentView
  expect(before).not.toBe('settings')
  document.body.addEventListener('keydown', (e) => e.preventDefault(), { once: true })
  fireEvent.keyDown(document.body, { key: '.', ctrlKey: true })
  expect(useNavigationStore.getState().currentView).toBe(before)
  fireEvent.keyDown(document.body, { key: '.', ctrlKey: true })
  expect(useNavigationStore.getState().currentView).toBe('settings')
})

describe('useAppKeyboardShortcuts — journal nav (document listener)', () => {
  it('Alt+ArrowRight advances the journal date in daily mode', () => {
    renderHook(() => useAppKeyboardShortcuts({ t, isTouchPhone: false }))

    fireEvent.keyDown(document, { key: 'ArrowRight', altKey: true })

    const { currentDate } = useJournalStore.getState()
    // Daily mode → +1 day.
    expect(currentDate.toISOString().slice(0, 10)).toBe('2025-01-16')
  })

  it('Alt+ArrowLeft moves the journal date back in daily mode', () => {
    renderHook(() => useAppKeyboardShortcuts({ t, isTouchPhone: false }))

    fireEvent.keyDown(document, { key: 'ArrowLeft', altKey: true })

    const { currentDate } = useJournalStore.getState()
    expect(currentDate.toISOString().slice(0, 10)).toBe('2025-01-14')
  })

  it('Alt+T jumps to today', () => {
    // Pin the date so the assertion is deterministic.
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2025-06-30T12:00:00Z'))

    try {
      renderHook(() => useAppKeyboardShortcuts({ t, isTouchPhone: false }))

      fireEvent.keyDown(document, { key: 't', altKey: true })

      const { currentDate } = useJournalStore.getState()
      expect(currentDate.toISOString().slice(0, 10)).toBe('2025-06-30')
    } finally {
      vi.useRealTimers()
    }
  })

  // The shortcut and the header Today button share `goToToday`, so the shortcut must pick the same
  // destination the button does. The mode rules themselves are pinned in go-to-today.test.ts.
  it("Alt+T runs goToToday: stream lands on today's daily page", () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2025, 5, 30, 12))
    try {
      useJournalStore.setState({ mode: 'stream' })
      renderHook(() => useAppKeyboardShortcuts({ t, isTouchPhone: false }))
      fireEvent.keyDown(document, { key: 't', altKey: true })
    } finally {
      vi.useRealTimers()
    }

    const state = useJournalStore.getState()
    expect(state.mode).toBe('daily')
    expect(format(state.currentDate, 'yyyy-MM-dd')).toBe('2025-06-30')
  })

  it.each([
    ['d', 'daily'],
    ['w', 'weekly'],
    ['m', 'monthly'],
    ['s', 'stream'],
    ['a', 'agenda'],
  ])('Alt+%s opens the journal in %s, from another view too', (key, mode) => {
    useNavigationStore.setState({ currentView: 'pages' })
    useJournalStore.setState({ mode: mode === 'daily' ? 'monthly' : 'daily' })
    renderHook(() => useAppKeyboardShortcuts({ t, isTouchPhone: false }))

    fireEvent.keyDown(document, { key, altKey: true })

    expect(useJournalStore.getState().mode).toBe(mode)
    expect(useNavigationStore.getState().currentView).toBe('journal')
  })

  it('Alt+T goes to today from another view', () => {
    useNavigationStore.setState({ currentView: 'pages' })
    renderHook(() => useAppKeyboardShortcuts({ t, isTouchPhone: false }))

    fireEvent.keyDown(document, { key: 't', altKey: true })

    expect(useNavigationStore.getState().currentView).toBe('journal')
    expect(isToday(useJournalStore.getState().currentDate)).toBe(true)
  })

  it('leaves the view alone while a field is typed in', () => {
    useNavigationStore.setState({ currentView: 'pages' })
    renderHook(() => useAppKeyboardShortcuts({ t, isTouchPhone: false }))
    const input = document.createElement('input')
    document.body.append(input)

    for (const key of ['t', 'd', 'w', 'm', 's', 'a'])
      fireEvent.keyDown(input, { key, altKey: true })
    input.remove()

    expect(useNavigationStore.getState().currentView).toBe('pages')
  })

  it('does NOT fire when currentView !== "journal"', () => {
    useNavigationStore.setState({ currentView: 'pages' })
    const initial = useJournalStore.getState().currentDate

    renderHook(() => useAppKeyboardShortcuts({ t, isTouchPhone: false }))

    fireEvent.keyDown(document, { key: 'ArrowRight', altKey: true })

    expect(useJournalStore.getState().currentDate).toBe(initial)
    expect(useNavigationStore.getState().currentView).toBe('pages')
  })
})

describe('useAppKeyboardShortcuts — space digit hotkeys', () => {
  it('Alt+2 switches to the second alphabetical space', () => {
    renderHook(() => useAppKeyboardShortcuts({ t, isTouchPhone: false }))

    fireEvent.keyDown(window, { key: '2', altKey: true })

    // The seeded availableSpaces order in beforeEach is the order set
    // by the test (NOT alphabetical) — the production app sorts on the
    // backend; here we just assert the hook indexes into the array
    // verbatim, which is what the original effect did.
    expect(useSpaceStore.getState().currentSpaceId).toBe('SPACE_WORK')
  })

  it('out-of-range Alt+9 with three spaces is a silent no-op', () => {
    renderHook(() => useAppKeyboardShortcuts({ t, isTouchPhone: false }))

    fireEvent.keyDown(window, { key: '9', altKey: true })

    // Still on the original space, no toast, no error.
    expect(useSpaceStore.getState().currentSpaceId).toBe('SPACE_PERSONAL')
  })

  // Only Alt+2 was exercised before; parametrize all nine digit
  // hotkeys against a full nine-space roster so every `switchSpace{n}` →
  // `availableSpaces[n-1]` index is pinned (the verbatim-array contract).
  describe('switchSpace1..9 — each digit indexes into availableSpaces', () => {
    /** Nine spaces; index 0 is the current one so 2..9 are distinct switches. */
    function seedNineSpaces(): void {
      const availableSpaces = Array.from({ length: 9 }, (_, i) => ({
        id: `SPACE_${i + 1}`,
        name: `Space ${i + 1}`,
        accent_color: null,
      }))
      useSpaceStore.setState({
        currentSpaceId: 'SPACE_1',
        availableSpaces,
        isReady: true,
      })
    }

    it.each([1, 2, 3, 4, 5, 6, 7, 8, 9] as const)(
      'Alt+%i switches to availableSpaces[n - 1]',
      (n) => {
        seedNineSpaces()
        const setCurrentSpace = vi.fn()
        useSpaceStore.setState({ setCurrentSpace })
        renderHook(() => useAppKeyboardShortcuts({ t, isTouchPhone: false }))

        fireEvent.keyDown(window, { key: String(n), altKey: true })

        if (n === 1) {
          // Alt+1 targets the already-active space → no re-fetch.
          expect(setCurrentSpace).not.toHaveBeenCalled()
        } else {
          expect(setCurrentSpace).toHaveBeenCalledTimes(1)
          expect(setCurrentSpace).toHaveBeenCalledWith(`SPACE_${n}`)
        }
      },
    )

    it('Alt+9 with only five spaces is an out-of-range silent no-op', () => {
      const availableSpaces = Array.from({ length: 5 }, (_, i) => ({
        id: `SPACE_${i + 1}`,
        name: `Space ${i + 1}`,
        accent_color: null,
      }))
      const setCurrentSpace = vi.fn()
      useSpaceStore.setState({
        currentSpaceId: 'SPACE_1',
        availableSpaces,
        isReady: true,
        setCurrentSpace,
      })
      renderHook(() => useAppKeyboardShortcuts({ t, isTouchPhone: false }))

      fireEvent.keyDown(window, { key: '9', altKey: true })

      expect(setCurrentSpace).not.toHaveBeenCalled()
    })

    describe('while typing', () => {
      /** Press Alt with a key in a field of `tag`, and say which space it went to. */
      function press(tag: 'input' | 'div', init: { key: string; code: string }) {
        seedNineSpaces()
        const setCurrentSpace = vi.fn()
        useSpaceStore.setState({ setCurrentSpace })
        renderHook(() => useAppKeyboardShortcuts({ t, isTouchPhone: false }))

        const field = document.createElement(tag)
        if (tag === 'div') field.setAttribute('contenteditable', 'true')
        document.body.append(field)
        try {
          const typed = fireEvent.keyDown(field, { ...init, altKey: true })
          return { spaces: setCurrentSpace.mock.calls.flat(), typed }
        } finally {
          field.remove()
        }
      }
      const spaceId = (n: number) => useSpaceStore.getState().availableSpaces[n - 1]?.id

      it.each(['input', 'div'] as const)('Alt+3 switches from a focused %s', (tag) => {
        const { spaces, typed } = press(tag, { key: '3', code: 'Digit3' })
        expect(spaces).toEqual([spaceId(3)])
        expect(typed).toBe(false)
      })

      it('Alt with the number pad types its character, as Windows does', () => {
        expect(press('div', { key: '3', code: 'Numpad3' })).toEqual({ spaces: [], typed: true })
      })

      it('macOS types with Option+digit, so the chord yields to it', () => {
        const mac = vi
          .spyOn(navigator, 'userAgent', 'get')
          .mockReturnValue('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15')
        __resetPlatformCacheForTests()
        try {
          expect(press('div', { key: '£', code: 'Digit3' })).toEqual({ spaces: [], typed: true })
        } finally {
          mac.mockRestore()
          __resetPlatformCacheForTests()
        }
      })

      it('a field of an open window keeps the space, and with it the window', () => {
        const dialog = document.createElement('div')
        dialog.setAttribute('role', 'dialog')
        dialog.dataset['state'] = 'open'
        document.body.append(dialog)
        try {
          expect(press('input', { key: '3', code: 'Digit3' }).spaces).toEqual([])
        } finally {
          dialog.remove()
        }
      })
    })
  })

  it('Alt+1 on the already-active space is a no-op (avoids re-fetch)', () => {
    const setCurrentSpace = vi.fn()
    useSpaceStore.setState({ setCurrentSpace })

    renderHook(() => useAppKeyboardShortcuts({ t, isTouchPhone: false }))

    fireEvent.keyDown(window, { key: '1', altKey: true })

    expect(setCurrentSpace).not.toHaveBeenCalled()
  })
})

describe('useAppKeyboardShortcuts — close-overlays', () => {
  it('Escape dispatches CLOSE_ALL_OVERLAYS_EVENT on window', async () => {
    const { CLOSE_ALL_OVERLAYS_EVENT } = await import('@/lib/overlay-events')
    const listener = vi.fn()
    window.addEventListener(CLOSE_ALL_OVERLAYS_EVENT, listener)

    try {
      renderHook(() => useAppKeyboardShortcuts({ t, isTouchPhone: false }))

      fireEvent.keyDown(window, { key: 'Escape' })

      expect(listener).toHaveBeenCalledTimes(1)
    } finally {
      window.removeEventListener(CLOSE_ALL_OVERLAYS_EVENT, listener)
    }
  })
})

describe('useAppKeyboardShortcuts — tab shortcuts', () => {
  // Phase 3 the lookup runs through the per-space selector, but
  // `switchTab` writes through the flat `tabs`/`activeTabIndex` fields
  // (those mirror the active space slice). Seed both so the hook can
  // both find and rotate the tab list.
  function seedTwoTabs(): void {
    const tabs = [
      { id: 't0', pageStack: [{ pageId: 'P_A', title: 'A' }], label: 'A' },
      { id: 't1', pageStack: [{ pageId: 'P_B', title: 'B' }], label: 'B' },
    ]
    useTabsStore.setState({
      tabs,
      activeTabIndex: 0,
      tabsBySpace: { SPACE_PERSONAL: tabs },
      activeTabIndexBySpace: { SPACE_PERSONAL: 0 },
    })
  }

  it('Ctrl+Tab cycles to the next tab when there is more than one tab', () => {
    seedTwoTabs()

    renderHook(() => useAppKeyboardShortcuts({ t, isTouchPhone: false }))

    fireEvent.keyDown(window, { key: 'Tab', ctrlKey: true })

    expect(useTabsStore.getState().activeTabIndex).toBe(1)
  })

  it('Ctrl+Shift+Tab as WebKitGTK reports it (key Unidentified, code Tab) cycles to the previous tab', () => {
    seedTwoTabs()

    renderHook(() => useAppKeyboardShortcuts({ t, isTouchPhone: false }))

    fireEvent.keyDown(window, {
      key: 'Unidentified',
      code: 'Tab',
      keyCode: 9,
      ctrlKey: true,
      shiftKey: true,
    })

    expect(useTabsStore.getState().activeTabIndex).toBe(1)
  })

  it('does NOT fire on a touch phone (TabBar is hidden)', () => {
    seedTwoTabs()

    renderHook(() => useAppKeyboardShortcuts({ t, isTouchPhone: true }))

    fireEvent.keyDown(window, { key: 'Tab', ctrlKey: true })

    expect(useTabsStore.getState().activeTabIndex).toBe(0)
  })

  function seedThreeTabs(): void {
    const tabs = ['A', 'B', 'C'].map((name, i) => ({
      id: `t${i}`,
      pageStack: [{ pageId: `P_${name}`, title: name }],
      label: name,
    }))
    useTabsStore.setState({
      tabs,
      activeTabIndex: 0,
      tabsBySpace: { SPACE_PERSONAL: tabs },
      activeTabIndexBySpace: { SPACE_PERSONAL: 0 },
      closedTabs: [],
    })
  }

  it('Ctrl+2 selects the second tab and Ctrl+9 the last, even from inside the editor', () => {
    seedThreeTabs()
    renderHook(() => useAppKeyboardShortcuts({ t, isTouchPhone: false }))
    const pm = document.createElement('div')
    pm.className = 'ProseMirror'
    pm.setAttribute('contenteditable', 'true')
    document.body.append(pm)
    try {
      fireEvent.keyDown(pm, { key: '2', ctrlKey: true })
      expect(useTabsStore.getState().activeTabIndex).toBe(1)
      fireEvent.keyDown(pm, { key: '9', ctrlKey: true })
      expect(useTabsStore.getState().activeTabIndex).toBe(2)
    } finally {
      pm.remove()
    }
  })

  it('Ctrl+5 past the last tab, and Ctrl+1 onto an empty tab, change nothing', () => {
    seedThreeTabs()
    renderHook(() => useAppKeyboardShortcuts({ t, isTouchPhone: false }))
    fireEvent.keyDown(window, { key: '5', ctrlKey: true })
    expect(useTabsStore.getState().activeTabIndex).toBe(0)

    // The fresh launch: one empty tab, on the journal.
    useTabsStore.setState({
      tabs: [{ id: '0', pageStack: [], label: '' }],
      activeTabIndex: 0,
      tabsBySpace: {},
      activeTabIndexBySpace: {},
    })
    fireEvent.keyDown(window, { key: '1', ctrlKey: true })
    expect(useNavigationStore.getState().currentView).toBe('journal')

    // A page opened behind the journal is the first tab the bar shows.
    useTabsStore.getState().openInBackgroundTab('P_A', 'A')
    fireEvent.keyDown(window, { key: '1', ctrlKey: true })
    expect(useNavigationStore.getState().currentView).toBe('page-editor')
    expect(useTabsStore.getState().tabs.map((tab) => tab.label)).toEqual(['A'])
  })

  it('Ctrl+W leaves an empty tab the bar does not show, and closes the page beside it once in front', () => {
    seedThreeTabs()
    const [, b] = useTabsStore.getState().tabs
    const tabs = [{ id: 'empty', pageStack: [], label: '' }, b as Tab]
    useTabsStore.setState({ tabs, tabsBySpace: { SPACE_PERSONAL: tabs } })
    renderHook(() => useAppKeyboardShortcuts({ t, isTouchPhone: false }))

    fireEvent.keyDown(window, { key: 'w', ctrlKey: true })
    expect(useTabsStore.getState().tabs.map((tab) => tab.label)).toEqual(['', 'B'])

    useTabsStore.getState().switchTab(1)
    fireEvent.keyDown(window, { key: 'w', ctrlKey: true })
    expect(useTabsStore.getState().tabs.map((tab) => tab.label)).toEqual([''])
  })

  it('Ctrl+Shift+T reopens the tab Ctrl+W closed, on its page and at its place', () => {
    seedThreeTabs()
    useTabsStore.getState().switchTab(1)
    renderHook(() => useAppKeyboardShortcuts({ t, isTouchPhone: false }))

    fireEvent.keyDown(window, { key: 'w', ctrlKey: true })
    expect(useTabsStore.getState().tabs.map((tab) => tab.label)).toEqual(['A', 'C'])

    fireEvent.keyDown(window, { key: 'T', ctrlKey: true, shiftKey: true })
    const { tabs, activeTabIndex } = useTabsStore.getState()
    expect(tabs.map((tab) => tab.label)).toEqual(['A', 'B', 'C'])
    expect(activeTabIndex).toBe(1)
    expect(tabs[1]?.pageStack).toEqual([{ pageId: 'P_B', title: 'B' }])
    expect(useNavigationStore.getState().currentView).toBe('page-editor')
  })
})

describe('useAppKeyboardShortcuts — quick switcher and command palette', () => {
  function editorSurface(): HTMLElement {
    const pm = document.createElement('div')
    pm.className = 'ProseMirror'
    pm.setAttribute('contenteditable', 'true')
    document.body.append(pm)
    return pm
  }

  it.each([
    ['o', 'search'],
    ['p', 'commands'],
  ] as const)(
    'Ctrl+%s inside the editor opens the palette in %s mode and keeps the key',
    async (key, mode) => {
      useCommandPaletteStore.getState().close()
      renderHook(() => useAppKeyboardShortcuts({ t, isTouchPhone: false }))
      const pm = editorSurface()
      try {
        const e = new KeyboardEvent('keydown', {
          key,
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        })
        pm.dispatchEvent(e)
        expect(useCommandPaletteStore.getState()).toMatchObject({ open: true, mode })
        // Ctrl+O is the WebView's open-file, Ctrl+P its print.
        expect(e.defaultPrevented).toBe(true)
      } finally {
        pm.remove()
      }
    },
  )

  it('Ctrl+T opens the page search for a new tab; Ctrl+O and Ctrl+K open it for this one', () => {
    const palette = useCommandPaletteStore.getState
    palette().close()
    renderHook(() => useAppKeyboardShortcuts({ t, isTouchPhone: false }))

    fireEvent.keyDown(window, { key: 't', ctrlKey: true })
    expect(palette()).toMatchObject({ open: true, mode: 'search', newTab: true, pagesFirst: true })
    fireEvent.keyDown(window, { key: 'o', ctrlKey: true })
    expect(palette()).toMatchObject({ open: true, newTab: false, pagesFirst: true })

    fireEvent.keyDown(window, { key: 't', ctrlKey: true })
    fireEvent.keyDown(document.body, { key: 'k', ctrlKey: true })
    expect(palette().open).toBe(false)
    fireEvent.keyDown(document.body, { key: 'k', ctrlKey: true })
    expect(palette()).toMatchObject({ open: true, newTab: false, pagesFirst: false })
  })

  it.each([
    ['createNewPage', { key: 'n', ctrlKey: true }],
    ['closeActiveTab', { key: 'w', ctrlKey: true }],
    ['selectTab1', { key: '1', ctrlKey: true }],
    ['focusSearch', { key: 'F', ctrlKey: true, shiftKey: true }],
    ['navigateBack', { key: 'ArrowLeft', ctrlKey: true, altKey: true }],
    ['toggleFocusMode', { key: 'F11' }],
    ['openSettings', { key: ',', ctrlKey: true }],
  ])('%s closes the open palette, over which it would act unseen', (_id, chord) => {
    useCommandPaletteStore.getState().open$()
    renderHook(() => useAppKeyboardShortcuts({ t, isTouchPhone: false }))
    expect(fireEvent.keyDown(window, chord)).toBe(false)
    expect(useCommandPaletteStore.getState().open).toBe(false)
  })

  it.each([
    ['closeActiveTab', { key: 'w', ctrlKey: true }],
    ['selectTab1', { key: '1', ctrlKey: true }],
    ['focusSearch', { key: 'F', ctrlKey: true, shiftKey: true }],
    ['navigateBack', { key: 'ArrowLeft', ctrlKey: true, altKey: true }],
    ['openSettings', { key: ',', ctrlKey: true }],
  ])('%s through the open palette leaves the page with the caret it had', (_id, chord) => {
    const at = { textOffset: 5, bias: 'before' } as const
    const span = { from: at, to: at }
    renderHook(() => useAppKeyboardShortcuts({ t, isTouchPhone: false }))
    useBlockStore.getState().setFocused(null)
    useCommandPaletteStore.getState().open$()
    useCommandPaletteStore.setState({ heldSpan: { blockId: 'B1', span } })
    fireEvent.keyDown(window, chord)
    expect(useBlockStore.getState()).toMatchObject({ focusedBlockId: 'B1', focusedSpan: span })

    // The palette is closed, and what it held is of an earlier time.
    useBlockStore.getState().setFocused(null)
    fireEvent.keyDown(window, chord)
    expect(useBlockStore.getState().focusedBlockId).toBeNull()
  })

  it('closes the search sheet the palette is in with it', () => {
    useSearchSheetStore.getState().open$('all-pages')
    useCommandPaletteStore.getState().open$()
    useCommandPaletteStore.setState({ inSheet: true })
    renderHook(() => useAppKeyboardShortcuts({ t, isTouchPhone: false }))
    fireEvent.keyDown(window, { key: 'n', ctrlKey: true })
    expect(useSearchSheetStore.getState().open).toBe(false)
    useCommandPaletteStore.getState().close()
  })

  it('Ctrl+T does nothing on a touch phone, which shows no tabs', async () => {
    useCommandPaletteStore.getState().close()
    renderHook(() => useAppKeyboardShortcuts({ t, isTouchPhone: true }))
    fireEvent.keyDown(window, { key: 't', ctrlKey: true })
    expect(useCommandPaletteStore.getState().open).toBe(false)
  })

  it('Ctrl+P on the open quick switcher switches it to commands', async () => {
    useCommandPaletteStore.getState().close()
    renderHook(() => useAppKeyboardShortcuts({ t, isTouchPhone: false }))
    fireEvent.keyDown(window, { key: 'o', ctrlKey: true })
    expect(useCommandPaletteStore.getState().mode).toBe('search')
    fireEvent.keyDown(window, { key: 'p', ctrlKey: true })
    expect(useCommandPaletteStore.getState()).toMatchObject({ open: true, mode: 'commands' })
  })
})

describe('useAppKeyboardShortcuts — Back / Forward', () => {
  /** Pages then Tags visited, now on Tags. */
  function seedHistory(): void {
    useNavigationStore.setState({ currentView: 'tags' })
    useNavigationStore.getState().setNavHistory('SPACE_PERSONAL', {
      entries: [
        { kind: 'view', view: 'pages' },
        { kind: 'view', view: 'tags' },
      ],
      index: 1,
    })
  }

  it('Ctrl+Alt+Left steps back and Ctrl+Alt+Right forward', () => {
    seedHistory()
    renderHook(() => useAppKeyboardShortcuts({ t, isTouchPhone: false }))

    fireEvent.keyDown(window, { key: 'ArrowLeft', ctrlKey: true, altKey: true })
    expect(useNavigationStore.getState().currentView).toBe('pages')
    fireEvent.keyDown(window, { key: 'ArrowRight', ctrlKey: true, altKey: true })
    expect(useNavigationStore.getState().currentView).toBe('tags')
  })

  it("the mouse's back (3) and forward (4) buttons step the same way, and keep the WebView's own", () => {
    seedHistory()
    renderHook(() => useAppKeyboardShortcuts({ t, isTouchPhone: false }))

    const back = new MouseEvent('mouseup', { button: 3, bubbles: true, cancelable: true })
    window.dispatchEvent(back)
    expect(useNavigationStore.getState().currentView).toBe('pages')
    expect(back.defaultPrevented).toBe(true)
    fireEvent.mouseUp(window, { button: 4 })
    expect(useNavigationStore.getState().currentView).toBe('tags')
    // The middle button is not a history button.
    fireEvent.mouseUp(window, { button: 1 })
    expect(useNavigationStore.getState().currentView).toBe('tags')
  })
})

// ---------------------------------------------------------------------------
// 2. Cleanup on unmount.
// ---------------------------------------------------------------------------

describe('useAppKeyboardShortcuts — cleanup', () => {
  it('removes every keydown listener on unmount', () => {
    const { unmount } = renderHook(() => useAppKeyboardShortcuts({ t, isTouchPhone: false }))

    unmount()

    // After unmount, dispatching any of the matching keys MUST be a no-op
    // for every category. We verify with the global Ctrl+F shortcut and
    // the document-level journal nav, which together prove both window
    // and document listeners were torn down.
    useNavigationStore.setState({ currentView: 'journal' })
    const initialView = useNavigationStore.getState().currentView
    const initialDate = useJournalStore.getState().currentDate

    fireEvent.keyDown(window, { key: 'f', ctrlKey: true })
    fireEvent.keyDown(document, { key: 'ArrowRight', altKey: true })

    expect(useNavigationStore.getState().currentView).toBe(initialView)
    expect(useJournalStore.getState().currentDate).toBe(initialDate)
  })
})

// ---------------------------------------------------------------------------
// 3. Modifier-respecting shortcuts.
// ---------------------------------------------------------------------------

describe('useAppKeyboardShortcuts — modifier discipline', () => {
  it('plain "f" does NOT switch to search view (only Ctrl+F does)', () => {
    renderHook(() => useAppKeyboardShortcuts({ t, isTouchPhone: false }))

    fireEvent.keyDown(window, { key: 'f' })

    // Original currentView is 'journal' from beforeEach.
    expect(useNavigationStore.getState().currentView).toBe('journal')
  })

  it('auto-repeat events are ignored', () => {
    renderHook(() => useAppKeyboardShortcuts({ t, isTouchPhone: false }))

    fireEvent.keyDown(window, { key: 'f', ctrlKey: true, repeat: true })

    expect(useNavigationStore.getState().currentView).toBe('journal')
  })
})

// ---------------------------------------------------------------------------
// 4. Typing-in-field gating.
// ---------------------------------------------------------------------------

describe('useAppKeyboardShortcuts — typing-in-field gating', () => {
  it('journal nav skips when target is INPUT', () => {
    renderHook(() => useAppKeyboardShortcuts({ t, isTouchPhone: false }))

    const input = document.createElement('input')
    document.body.append(input)
    try {
      const initial = useJournalStore.getState().currentDate
      fireEvent.keyDown(input, { key: 'ArrowRight', altKey: true })
      expect(useJournalStore.getState().currentDate).toBe(initial)
    } finally {
      input.remove()
    }
  })
})

describe('useAppKeyboardShortcuts — a copy of nothing', () => {
  function copyFrom(tag: 'p' | 'input', select: boolean, key = 'c'): boolean {
    const el = document.createElement(tag)
    el.textContent = 'words'
    document.body.append(el)
    onTestFinished(() => el.remove())
    getSelection()?.removeAllRanges()
    if (select) getSelection()?.selectAllChildren(el)
    renderHook(() => useAppKeyboardShortcuts({ t, isTouchPhone: false }))
    return fireEvent.keyDown(el, { key, code: 'KeyC', ctrlKey: true, repeat: true })
  }

  it('is not the web view’s, which would empty the clipboard', () => {
    expect(copyFrom('p', false)).toBe(false)
    // A Russian layout's key.
    expect(copyFrom('p', false, 'с')).toBe(false)
  })

  it('leaves it a copy of highlighted text, and one in a field', () => {
    expect(copyFrom('p', true)).toBe(true)
    expect(copyFrom('input', false)).toBe(true)
  })
})

describe('useAppKeyboardShortcuts — a value half typed on the page', () => {
  afterEach(() => document.body.replaceChildren())

  it.each([
    ['another view', { key: 'F', shiftKey: true }],
    ['another tab', { key: 'Tab' }],
    ['the first tab', { key: '1' }],
    ['Back', { key: 'ArrowLeft', altKey: true }],
    ['another space', { key: '2', code: 'Digit2', altKey: true, ctrlKey: false }],
    ['Back with the mouse', null],
  ])('saves it before %s takes its field away', (_where, key) => {
    renderHook(() => useAppKeyboardShortcuts({ t, isTouchPhone: false }))
    const field = document.createElement('input')
    field.dataset['unsaved'] = 'true'
    const left = vi.fn()
    field.addEventListener('blur', left)
    document.body.append(field)
    field.focus()

    fireEvent.keyDown(field, { key: 'a' })
    expect(left).not.toHaveBeenCalled()

    if (key) fireEvent.keyDown(field, { ctrlKey: true, ...key })
    else fireEvent.mouseUp(field, { button: 3 })
    expect(left).toHaveBeenCalledTimes(1)
  })
})

describe('useAppKeyboardShortcuts — a window over the page', () => {
  beforeEach(() => {
    useCommandPaletteStore.getState().close()
    useInPageFindStore.getState().close()
  })
  afterEach(() => document.body.replaceChildren())

  const openWindow = (slot = 'dialog-overlay') => {
    const overlay = document.createElement('div')
    overlay.dataset['slot'] = slot
    overlay.dataset['state'] = 'open'
    document.body.append(overlay)
    return overlay
  }

  const shown = () => ({
    view: useNavigationStore.getState().currentView,
    day: useJournalStore.getState().currentDate,
    space: useSpaceStore.getState().currentSpaceId,
    tab: useTabsStore.getState().activeTabIndex,
  })

  it.each([
    ['another view', () => fireEvent.keyDown(window, { key: 'F', ctrlKey: true, shiftKey: true })],
    ['another day', () => fireEvent.keyDown(document, { key: 'ArrowLeft', altKey: true })],
    ['another space', () => fireEvent.keyDown(window, { key: '2', altKey: true })],
    ['another tab', () => fireEvent.keyDown(window, { key: 'Tab', ctrlKey: true })],
    ['Back', () => fireEvent.keyDown(window, { key: 'ArrowLeft', ctrlKey: true, altKey: true })],
    ['Back with the mouse', () => fireEvent.mouseUp(window, { button: 3 })],
  ])('keeps the page under it from %s', (_where, press) => {
    useNavigationStore.getState().setNavHistory('SPACE_PERSONAL', {
      entries: [
        { kind: 'view', view: 'pages' },
        { kind: 'view', view: 'search' },
      ],
      index: 1,
    })
    const tab = { pageStack: [{ pageId: 'P_A', title: 'A' }], label: 'A' }
    useTabsStore.setState({
      tabs: [
        { ...tab, id: 't0' },
        { ...tab, id: 't1' },
      ],
    })
    useSpaceStore.setState({
      setCurrentSpace: (id) => useSpaceStore.setState({ currentSpaceId: id }),
    })
    renderHook(() => useAppKeyboardShortcuts({ t, isTouchPhone: false }))
    const overlay = openWindow()
    const before = shown()

    press()
    expect(shown()).toEqual(before)

    // It goes while its closing animation still plays.
    overlay.dataset['state'] = 'closed'
    press()
    expect(shown()).not.toEqual(before)
  })

  it.each([
    ['the palette alone leaves the page to its shortcuts', 1, 'search'],
    ['the palette over a window does not', 2, 'journal'],
  ] as const)('%s', (_what, windows, view) => {
    useNavigationStore.setState({ currentView: 'journal' })
    useCommandPaletteStore.setState({ open: true })
    renderHook(() => useAppKeyboardShortcuts({ t, isTouchPhone: false }))
    for (let i = 0; i < windows; i++) openWindow()
    fireEvent.keyDown(window, { key: 'F', ctrlKey: true, shiftKey: true })
    expect(useNavigationStore.getState().currentView).toBe(view)
  })

  it.each([
    ['Ctrl+F', { key: 'f' }],
    ['Ctrl+N', { key: 'n' }],
    ['Ctrl+Tab', { key: 'Tab' }],
  ])('opens nothing on it at %s, nor what the WebView has there', (_chord, key) => {
    const asked = vi.fn()
    window.addEventListener(OPEN_NEW_PAGE_DIALOG_EVENT, asked)
    renderHook(() => useAppKeyboardShortcuts({ t, isTouchPhone: false }))
    openWindow()

    // `fireEvent` answers false once the default is prevented.
    expect(fireEvent.keyDown(document.body, { ...key, ctrlKey: true })).toBe(false)
    expect(useCommandPaletteStore.getState().open).toBe(false)
    expect(useInPageFindStore.getState().open).toBe(false)
    expect(asked).not.toHaveBeenCalled()
    window.removeEventListener(OPEN_NEW_PAGE_DIALOG_EVENT, asked)
  })

  describe.each([
    ['Ctrl+P', { key: 'p' }],
    ['Ctrl+O', { key: 'o' }],
    ['Ctrl+K', { key: 'k' }],
  ])('%s', (_chord, key) => {
    const press = () => fireEvent.keyDown(document.body, { ...key, ctrlKey: true })

    it('opens the palette over a window', () => {
      renderHook(() => useAppKeyboardShortcuts({ t, isTouchPhone: false }))
      openWindow()
      expect(press()).toBe(false)
      expect(useCommandPaletteStore.getState().open).toBe(true)
    })

    it('opens nothing over a question', () => {
      renderHook(() => useAppKeyboardShortcuts({ t, isTouchPhone: false }))
      openWindow('alert-dialog-overlay')
      expect(press()).toBe(false)
      expect(useCommandPaletteStore.getState().open).toBe(false)
    })

    it('opens nothing over a window with unsaved work', () => {
      renderHook(() => useAppKeyboardShortcuts({ t, isTouchPhone: false }))
      openWindow()
      const reader = document.createElement('div')
      reader.setAttribute('role', 'dialog')
      reader.dataset['unsaved'] = 'true'
      document.body.append(reader)
      expect(press()).toBe(false)
      expect(useCommandPaletteStore.getState().open).toBe(false)
    })
  })

  it('the interface still zooms', () => {
    renderHook(() => useAppKeyboardShortcuts({ t, isTouchPhone: false }))
    openWindow()
    fireEvent.keyDown(window, { key: '=', ctrlKey: true })
    expect(readPreference(PREFERENCES.interfaceZoom)).toBeGreaterThan(1)
    writePreference(PREFERENCES.interfaceZoom, 1)
  })

  it('the palette is no such window: Ctrl+P turns its search into commands', () => {
    renderHook(() => useAppKeyboardShortcuts({ t, isTouchPhone: false }))
    fireEvent.keyDown(window, { key: 'o', ctrlKey: true })
    openWindow()
    fireEvent.keyDown(window, { key: 'p', ctrlKey: true })
    expect(useCommandPaletteStore.getState()).toMatchObject({ open: true, mode: 'commands' })
  })
})

describe('zoom keys on a phone (#8300)', () => {
  const press = (init: KeyboardEventInit) => {
    const field = document.createElement('input')
    // As the filter of a query's column does (`ColumnFilterChips`).
    field.addEventListener('keydown', (e) => e.stopPropagation())
    document.body.append(field)
    try {
      return fireEvent.keyDown(field, init)
    } finally {
      field.remove()
    }
  }
  const KEYS = [
    { key: '=', ctrlKey: true },
    { key: '+', ctrlKey: true, shiftKey: true },
    { key: '-', ctrlKey: true },
    { key: 'ZoomIn' },
    { key: 'ZoomOut' },
    { key: '=', ctrlKey: true, repeat: true },
  ]

  afterEach(() => vi.restoreAllMocks())

  it.each(KEYS)('%o stays from the web view and zooms nothing', (init) => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
      'Mozilla/5.0 (Linux; Android 16; Pixel 7) AppleWebKit/537.36',
    )
    renderHook(() => useAppKeyboardShortcuts({ t, isTouchPhone: true }))
    expect(press(init)).toBe(false)
    expect(readPreference(PREFERENCES.interfaceZoom)).toBe(1)
    expect(press({ key: '=' })).toBe(true)
  })

  it('a computer keeps its own', () => {
    renderHook(() => useAppKeyboardShortcuts({ t, isTouchPhone: false }))
    expect(press({ key: 'ZoomIn' })).toBe(true)
  })
})
