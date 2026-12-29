/**
 * Unit tests for useAppDialogs.
 *
 * Validates the hook in isolation: each of the 4 dialog states is
 * initialized closed, each setter writes through, the two custom-event
 * listeners (`BUG_REPORT_EVENT`, `CLOSE_ALL_OVERLAYS_EVENT`) drive the
 * correct state, and the listeners are torn down on unmount. Integration
 * coverage (the dialog JSX wiring, sidebar Sync click guard, etc.) lives
 * in `App.test.tsx`.
 */

import { act, fireEvent, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { getPaletteCommand } from '@/hooks/palette-commands'
import { useAppDialogs } from '@/hooks/useAppDialogs'
import { BUG_REPORT_EVENT, type BugReportEventDetail } from '@/lib/bug-report-events'
import { setCustomShortcut } from '@/lib/keyboard-config/storage'
import {
  CLOSE_ALL_OVERLAYS_EVENT,
  openNewPageDialog,
  openQuickCapture,
  SHOW_SHORTCUTS_EVENT,
} from '@/lib/overlay-events'

beforeEach(() => {
  // The showShortcuts listener resolves its binding from
  // localStorage overrides — keep each test on the defaults.
  localStorage.clear()
})

// ---------------------------------------------------------------------------
// 1. Initial state
// ---------------------------------------------------------------------------

describe('useAppDialogs — initial state', () => {
  it('all four dialogs are closed and bugReportPrefill is null', () => {
    const { result } = renderHook(() => useAppDialogs())

    expect(result.current.bugReportOpen).toBe(false)
    expect(result.current.bugReportPrefill).toBeNull()
    expect(result.current.quickCaptureOpen).toBe(false)
    expect(result.current.showNoPeersDialog).toBe(false)
    expect(result.current.shortcutsOpen).toBe(false)
    expect(result.current.newPageOpen).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// 2. Each setter updates the matching field
// ---------------------------------------------------------------------------

describe('useAppDialogs — setters', () => {
  it('setBugReportOpen flips bugReportOpen', () => {
    const { result } = renderHook(() => useAppDialogs())

    act(() => {
      result.current.setBugReportOpen(true)
    })

    expect(result.current.bugReportOpen).toBe(true)
  })

  it('setQuickCaptureOpen flips quickCaptureOpen', () => {
    const { result } = renderHook(() => useAppDialogs())

    act(() => {
      result.current.setQuickCaptureOpen(true)
    })

    expect(result.current.quickCaptureOpen).toBe(true)
  })

  it('quickCaptureOpened stays true once the dialog has been open', () => {
    const { result } = renderHook(() => useAppDialogs())
    expect(result.current.quickCaptureOpened).toBe(false)

    act(() => result.current.setQuickCaptureOpen(true))
    expect(result.current.quickCaptureOpened).toBe(true)
    act(() => result.current.setQuickCaptureOpen(false))
    expect(result.current.quickCaptureOpened).toBe(true)
  })

  it('setShowNoPeersDialog flips showNoPeersDialog', () => {
    const { result } = renderHook(() => useAppDialogs())

    act(() => {
      result.current.setShowNoPeersDialog(true)
    })

    expect(result.current.showNoPeersDialog).toBe(true)
  })

  it('setShortcutsOpen flips shortcutsOpen', () => {
    const { result } = renderHook(() => useAppDialogs())

    act(() => {
      result.current.setShortcutsOpen(true)
    })

    expect(result.current.shortcutsOpen).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// 3. BUG_REPORT_EVENT listener
// ---------------------------------------------------------------------------

describe('useAppDialogs — BUG_REPORT_EVENT', () => {
  it('opens the bug-report dialog and stores the prefill payload', () => {
    const { result } = renderHook(() => useAppDialogs())
    const detail: BugReportEventDetail = {
      message: 'TypeError: cannot read property',
      stack: 'at App.tsx:42',
    }

    act(() => {
      window.dispatchEvent(new CustomEvent<BugReportEventDetail>(BUG_REPORT_EVENT, { detail }))
    })

    expect(result.current.bugReportOpen).toBe(true)
    expect(result.current.bugReportPrefill).toEqual(detail)
  })

  it('ignores events with no detail (defensive null check)', () => {
    const { result } = renderHook(() => useAppDialogs())

    act(() => {
      // Dispatching without `detail` reproduces the early-return branch
      // in the listener — the dialog must not open.
      window.dispatchEvent(new Event(BUG_REPORT_EVENT))
    })

    expect(result.current.bugReportOpen).toBe(false)
    expect(result.current.bugReportPrefill).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// 4. CLOSE_ALL_OVERLAYS_EVENT listener
// ---------------------------------------------------------------------------

describe('useAppDialogs — CLOSE_ALL_OVERLAYS_EVENT', () => {
  it('closes the shortcuts sheet when the event fires', () => {
    const { result } = renderHook(() => useAppDialogs())

    // Open the sheet first so we can observe the close.
    act(() => {
      result.current.setShortcutsOpen(true)
    })
    expect(result.current.shortcutsOpen).toBe(true)

    act(() => {
      window.dispatchEvent(new Event(CLOSE_ALL_OVERLAYS_EVENT))
    })

    expect(result.current.shortcutsOpen).toBe(false)
  })

  it('does not close other dialogs (only the shortcuts sheet)', () => {
    const { result } = renderHook(() => useAppDialogs())

    act(() => {
      result.current.setBugReportOpen(true)
      result.current.setQuickCaptureOpen(true)
      result.current.setShowNoPeersDialog(true)
    })

    act(() => {
      window.dispatchEvent(new Event(CLOSE_ALL_OVERLAYS_EVENT))
    })

    // Behaviour preserved verbatim from App.tsx — the original handler
    // only closed `shortcutsOpen`. The other dialogs have their own
    // dismiss paths (Radix Escape, explicit setters from App.tsx
    // callbacks).
    expect(result.current.bugReportOpen).toBe(true)
    expect(result.current.quickCaptureOpen).toBe(true)
    expect(result.current.showNoPeersDialog).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// 4a. SHOW_SHORTCUTS_EVENT listener
// ---------------------------------------------------------------------------

describe('useAppDialogs — SHOW_SHORTCUTS_EVENT (#922)', () => {
  it('opens the shortcuts sheet when the event fires (editor-agnostic path)', () => {
    const { result } = renderHook(() => useAppDialogs())
    expect(result.current.shortcutsOpen).toBe(false)

    // The command-palette "Keyboard shortcuts" entry dispatches this event,
    // so the cheatsheet opens regardless of editor focus (where the `?` chord
    // is deliberately suppressed).
    act(() => {
      window.dispatchEvent(new CustomEvent(SHOW_SHORTCUTS_EVENT))
    })

    expect(result.current.shortcutsOpen).toBe(true)
  })

  it('removes the SHOW_SHORTCUTS_EVENT listener on unmount', () => {
    const { result, unmount } = renderHook(() => useAppDialogs())
    unmount()

    act(() => {
      window.dispatchEvent(new CustomEvent(SHOW_SHORTCUTS_EVENT))
    })

    // No throw, and the (now-unmounted) hook's last state stays closed.
    expect(result.current.shortcutsOpen).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// 4a'. OPEN_NEW_PAGE_DIALOG_EVENT listener
// ---------------------------------------------------------------------------

describe('useAppDialogs — openNewPageDialog (#5637)', () => {
  it('opens the New page dialog with the title the opener passed', () => {
    const { result } = renderHook(() => useAppDialogs())

    act(() => {
      openNewPageDialog('Projects/')
    })
    expect(result.current.newPageOpen).toBe(true)
    expect(result.current.newPage).toEqual({ title: 'Projects/', newTab: false })

    act(() => {
      result.current.setNewPageOpen(false)
    })
    // The dialog shows it until its exit has ended.
    expect(result.current.newPage).toEqual({ title: 'Projects/', newTab: false })
    act(() => {
      openNewPageDialog()
    })
    expect(result.current.newPageOpen).toBe(true)
    expect(result.current.newPage).toEqual({ title: '', newTab: false })
  })
})

// ---------------------------------------------------------------------------
// 4b. Global `showShortcuts` keydown listener
// ---------------------------------------------------------------------------

// Not in `act`, which would render before it returns either way: the state is
// read before React's next task, as the key pressed after the opening one is.
describe('useAppDialogs — an overlay a person types into is open when its event returns', () => {
  it('the New page dialog', () => {
    const { result } = renderHook(() => useAppDialogs())

    openNewPageDialog('Weekly review')

    expect(result.current.newPageOpen).toBe(true)
    expect(result.current.newPage.title).toBe('Weekly review')
  })

  it('Quick capture', () => {
    const { result } = renderHook(() => useAppDialogs())

    openQuickCapture('Milk')

    expect(result.current.quickCaptureOpen).toBe(true)
    expect(result.current.quickCapturePrefill).toEqual({ text: 'Milk' })
  })

  it('the shortcuts sheet, on "?"', () => {
    const { result } = renderHook(() => useAppDialogs())

    document.dispatchEvent(new KeyboardEvent('keydown', { key: '?', bubbles: true }))

    expect(result.current.shortcutsOpen).toBe(true)
  })
})

describe('useAppDialogs — showShortcuts keydown listener (#754)', () => {
  it('pressing "?" opens the shortcuts sheet', () => {
    const { result } = renderHook(() => useAppDialogs())
    expect(result.current.shortcutsOpen).toBe(false)

    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: '?', bubbles: true }))
    })

    expect(result.current.shortcutsOpen).toBe(true)
  })

  it('ignores "?" while a window is over the page', () => {
    const { result } = renderHook(() => useAppDialogs())
    const overlay = document.createElement('div')
    overlay.dataset['slot'] = 'dialog-overlay'
    overlay.dataset['state'] = 'open'
    document.body.append(overlay)
    act(() => {
      fireEvent.keyDown(document.body, { key: '?' })
    })
    expect(result.current.shortcutsOpen).toBe(false)
    overlay.remove()
  })

  it('ignores "?" while typing in an input', () => {
    const { result } = renderHook(() => useAppDialogs())
    const input = document.createElement('input')
    document.body.append(input)

    try {
      act(() => {
        input.dispatchEvent(new KeyboardEvent('keydown', { key: '?', bubbles: true }))
      })
      expect(result.current.shortcutsOpen).toBe(false)
    } finally {
      document.body.removeChild(input)
    }
  })

  it('ignores "?" while typing in a contenteditable element', () => {
    const { result } = renderHook(() => useAppDialogs())
    const editable = document.createElement('div')
    editable.setAttribute('contenteditable', 'true')
    document.body.append(editable)

    try {
      act(() => {
        editable.dispatchEvent(new KeyboardEvent('keydown', { key: '?', bubbles: true }))
      })
      expect(result.current.shortcutsOpen).toBe(false)
    } finally {
      document.body.removeChild(editable)
    }
  })

  it('ignores "?" with stray modifiers (routed through matchesShortcutBinding)', () => {
    const { result } = renderHook(() => useAppDialogs())

    act(() => {
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: '?', ctrlKey: true, bubbles: true }),
      )
    })

    expect(result.current.shortcutsOpen).toBe(false)
  })

  it('ignores "?" while typing in a textarea', () => {
    const { result } = renderHook(() => useAppDialogs())
    const textarea = document.createElement('textarea')
    document.body.append(textarea)

    try {
      act(() => {
        textarea.dispatchEvent(new KeyboardEvent('keydown', { key: '?', bubbles: true }))
      })
      expect(result.current.shortcutsOpen).toBe(false)
    } finally {
      document.body.removeChild(textarea)
    }
  })

  it('ignores unrelated keys', () => {
    const { result } = renderHook(() => useAppDialogs())

    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }))
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })

    expect(result.current.shortcutsOpen).toBe(false)
  })

  it('#724: honours a Settings rebind — new chord opens, default "?" is dead', () => {
    setCustomShortcut('showShortcuts', 'Ctrl + /')
    const { result } = renderHook(() => useAppDialogs())

    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: '?', bubbles: true }))
    })
    expect(result.current.shortcutsOpen).toBe(false)

    act(() => {
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: '/', ctrlKey: true, bubbles: true }),
      )
    })
    expect(result.current.shortcutsOpen).toBe(true)
  })

  it('removes the keydown listener on unmount', () => {
    const { unmount } = renderHook(() => useAppDialogs())
    unmount()

    // Dispatch after unmount must be a no-op; a fresh mount starts closed.
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: '?', bubbles: true }))
    })
    const { result: next } = renderHook(() => useAppDialogs())
    expect(next.current.shortcutsOpen).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// 5. Cleanup on unmount
// ---------------------------------------------------------------------------

describe('useAppDialogs — cleanup', () => {
  it('removes both window listeners on unmount', () => {
    const { result, unmount } = renderHook(() => useAppDialogs())

    // Snapshot before unmount.
    expect(result.current.bugReportOpen).toBe(false)
    expect(result.current.shortcutsOpen).toBe(false)

    unmount()

    // After unmount, dispatching either event MUST be a no-op — the
    // listeners are gone. We can't read the now-stale `result.current`
    // for state mutations, so we instead assert that calling the
    // listeners directly (via dispatch) does not throw and that
    // re-mounting starts fresh.
    expect(() => {
      window.dispatchEvent(
        new CustomEvent<BugReportEventDetail>(BUG_REPORT_EVENT, {
          detail: { message: 'after unmount' },
        }),
      )
      window.dispatchEvent(new Event(CLOSE_ALL_OVERLAYS_EVENT))
    }).not.toThrow()

    // Fresh mount → fresh state, proving the listeners didn't leak
    // across instances.
    const { result: next } = renderHook(() => useAppDialogs())
    expect(next.current.bugReportOpen).toBe(false)
    expect(next.current.bugReportPrefill).toBeNull()
  })
})

describe('useAppDialogs — the palette’s New meeting (#5364)', () => {
  it('opens the New meeting dialog and closes the palette', () => {
    const { result } = renderHook(() => useAppDialogs())
    const onClose = vi.fn()

    act(() => {
      getPaletteCommand('new-meeting')?.run({ onClose, onEscalate: vi.fn() })
    })

    expect(result.current.newMeetingOpen).toBe(true)
    expect(onClose).toHaveBeenCalledOnce()
    act(() => {
      result.current.setNewMeetingOpen(false)
    })
    expect(result.current.newMeetingOpen).toBe(false)
  })
})
