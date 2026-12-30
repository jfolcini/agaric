/**
 * Tests for useSidebarKeyboard hook.
 *
 * Validates:
 *  - Cmd/Ctrl+B fires the toggle callback.
 *  - Toggle is NOT fired when the active target is a contenteditable element
 *    (TipTap maps Ctrl+B to Bold); a plain field has no bold.
 *  - Removes its window listener on unmount.
 */

import { fireEvent, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { openWindowOverPage } from '@/__tests__/helpers/window-over-page'
import { useSidebarKeyboard } from '@/components/ui/sidebar/use-sidebar-keyboard'
import { setCustomShortcut } from '@/lib/keyboard-config'
import { TOGGLE_SIDEBAR_EVENT } from '@/lib/overlay-events'

describe('useSidebarKeyboard', () => {
  afterEach(() => {
    localStorage.clear()
  })

  it('fires toggle on Ctrl+B', () => {
    const toggle = vi.fn()
    renderHook(() => useSidebarKeyboard(toggle))

    fireEvent.keyDown(window, { key: 'b', ctrlKey: true })
    expect(toggle).toHaveBeenCalledTimes(1)
  })

  it('fires toggle on Cmd+B (metaKey)', () => {
    const toggle = vi.fn()
    renderHook(() => useSidebarKeyboard(toggle))

    fireEvent.keyDown(window, { key: 'b', metaKey: true })
    expect(toggle).toHaveBeenCalledTimes(1)
  })

  it('stands down under a window, but for its own sheet', () => {
    const toggle = vi.fn()
    renderHook(() => useSidebarKeyboard(toggle))
    const sheet = document.createElement('div')
    sheet.dataset['slot'] = 'sidebar'
    sheet.dataset['state'] = 'open'

    openWindowOverPage('sheet-overlay')
    fireEvent.keyDown(window, { key: 'b', ctrlKey: true })
    expect(toggle).not.toHaveBeenCalled()

    document.body.append(sheet)
    fireEvent.keyDown(window, { key: 'b', ctrlKey: true })
    expect(toggle).toHaveBeenCalledTimes(1)

    // A question the sidebar asked.
    openWindowOverPage()
    fireEvent.keyDown(window, { key: 'b', ctrlKey: true })
    expect(toggle).toHaveBeenCalledTimes(1)
    sheet.remove()
  })

  it('ignores plain "b" without a modifier', () => {
    const toggle = vi.fn()
    renderHook(() => useSidebarKeyboard(toggle))

    fireEvent.keyDown(window, { key: 'b' })
    expect(toggle).not.toHaveBeenCalled()
  })

  it.each(['input', 'textarea'])('fires toggle from a plain <%s>', (tag) => {
    const toggle = vi.fn()
    renderHook(() => useSidebarKeyboard(toggle))

    const field = document.createElement(tag)
    document.body.append(field)
    field.focus()
    fireEvent.keyDown(field, { key: 'b', ctrlKey: true })
    expect(toggle).toHaveBeenCalledTimes(1)

    field.remove()
  })

  it('leaves a plain field the key it types, when rebound to one without a modifier', () => {
    setCustomShortcut('toggleSidebar', '\\')
    const toggle = vi.fn()
    renderHook(() => useSidebarKeyboard(toggle))

    const input = document.createElement('input')
    document.body.append(input)
    expect(fireEvent.keyDown(input, { key: '\\' })).toBe(true)
    expect(toggle).not.toHaveBeenCalled()
    fireEvent.keyDown(window, { key: '\\' })
    expect(toggle).toHaveBeenCalledTimes(1)

    input.remove()
  })

  it('skips toggle when target is contenteditable', () => {
    const toggle = vi.fn()
    renderHook(() => useSidebarKeyboard(toggle))

    const editor = document.createElement('div')
    editor.setAttribute('contenteditable', 'true')
    document.body.append(editor)
    editor.focus()
    fireEvent.keyDown(editor, { key: 'b', ctrlKey: true })
    expect(toggle).not.toHaveBeenCalled()

    document.body.removeChild(editor)
  })

  it('#724: honours a Settings rebind — new chord fires, default Ctrl+B is dead', () => {
    setCustomShortcut('toggleSidebar', 'Ctrl + Shift + L')
    const toggle = vi.fn()
    renderHook(() => useSidebarKeyboard(toggle))

    // Old default no longer fires once rebound.
    fireEvent.keyDown(window, { key: 'b', ctrlKey: true })
    expect(toggle).not.toHaveBeenCalled()

    // The new chord does.
    fireEvent.keyDown(window, { key: 'l', ctrlKey: true, shiftKey: true })
    expect(toggle).toHaveBeenCalledTimes(1)
  })

  it('removes the window listener on unmount', () => {
    const toggle = vi.fn()
    const { unmount } = renderHook(() => useSidebarKeyboard(toggle))

    unmount()
    fireEvent.keyDown(window, { key: 'b', ctrlKey: true })
    expect(toggle).not.toHaveBeenCalled()
  })

  // The command palette's "Toggle sidebar" entry dispatches
  // TOGGLE_SIDEBAR_EVENT (it can't reach `toggleSidebar()` directly; sidebar
  // open/closed state lives in this provider's local context, not a store).
  it('fires toggle on TOGGLE_SIDEBAR_EVENT', () => {
    const toggle = vi.fn()
    renderHook(() => useSidebarKeyboard(toggle))

    window.dispatchEvent(new CustomEvent(TOGGLE_SIDEBAR_EVENT))
    expect(toggle).toHaveBeenCalledTimes(1)
  })

  it('removes the TOGGLE_SIDEBAR_EVENT listener on unmount', () => {
    const toggle = vi.fn()
    const { unmount } = renderHook(() => useSidebarKeyboard(toggle))

    unmount()
    window.dispatchEvent(new CustomEvent(TOGGLE_SIDEBAR_EVENT))
    expect(toggle).not.toHaveBeenCalled()
  })
})
