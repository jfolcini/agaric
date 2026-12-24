/**
 * Focus mode's state (#7600): where it is offered, what it says, and its place among the steps of
 * Android's Back. What it hides, and Escape's order, need a browser: `e2e/focus-mode.spec.ts`.
 */

import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { Editor } from '@tiptap/core'
import { toast } from 'sonner'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { FocusModeExit } from '@/components/layout/FocusModeExit'
import { SidebarProvider } from '@/components/ui/sidebar'
import { setActiveEditor } from '@/editor/active-editor'
import { FocusModeProvider } from '@/hooks/useFocusMode'
import {
  __resetBackHandlersForTests,
  BACK_PRIORITY_NAVIGATION,
  BACK_PRIORITY_ZOOM,
  registerBackHandler,
  runBackChain,
} from '@/lib/back-chain'
import { i18n, t } from '@/lib/i18n'
import { setCustomShortcut } from '@/lib/keyboard-config'
import { TOGGLE_FOCUS_MODE_EVENT } from '@/lib/overlay-events'
import { useJournalStore } from '@/stores/journal'
import { useNavigationStore } from '@/stores/navigation'
import { useTabsStore } from '@/stores/tabs'

const device = vi.hoisted(() => ({
  phone: false,
  keyboard: true,
  mac: false,
  canNavigateBack: false,
}))
const announce = vi.hoisted(() => vi.fn())
vi.mock('@/lib/announcer', () => ({ announce }))
vi.mock('@/hooks/usePhoneLayout', () => ({ usePhoneLayout: () => device.phone }))
vi.mock('@/hooks/useKeyboardHints', () => ({ useKeyboardHints: () => device.keyboard }))
vi.mock('@/lib/platform', async (original) => ({
  ...(await original<typeof import('@/lib/platform')>()),
  isMac: () => device.mac,
}))
vi.mock('@/stores/navigation-history', async (original) => ({
  ...(await original<typeof import('@/stores/navigation-history')>()),
  canNavigateBack: () => device.canNavigateBack,
}))

const exitButton = () => screen.queryByRole('button', { name: t('focusMode.exit') })

function toggle(): void {
  act(() => {
    window.dispatchEvent(new CustomEvent(TOGGLE_FOCUS_MODE_EVENT))
  })
}

function renderFocusMode() {
  const tree = () => (
    <FocusModeProvider>
      <FocusModeExit />
    </FocusModeProvider>
  )
  const view = render(tree())
  return { ...view, again: () => view.rerender(tree()) }
}

function back(): boolean {
  let handled = false
  act(() => {
    handled = runBackChain()
  })
  return handled
}

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  __resetBackHandlersForTests()
  Object.assign(device, { phone: false, keyboard: true, mac: false, canNavigateBack: false })
  useNavigationStore.setState({ currentView: 'page-editor' })
  useJournalStore.setState({ mode: 'daily' })
})

describe('FocusModeProvider', () => {
  it('turns on and off by its event, and by the button', async () => {
    const { container } = renderFocusMode()
    expect(exitButton()).toBeNull()
    expect(toast).not.toHaveBeenCalled()
    toggle()
    expect(exitButton()).not.toBeNull()
    expect(await axe(container)).toHaveNoViolations()
    toggle()
    expect(exitButton()).toBeNull()
    expect(announce).toHaveBeenCalledExactlyOnceWith(t('focusMode.left'))

    toggle()
    await userEvent.click(screen.getByRole('button', { name: t('focusMode.exit') }))
    expect(exitButton()).toBeNull()
  })

  it('marks the shell, whose parts the stylesheet hides by it', () => {
    render(
      <FocusModeProvider>
        <SidebarProvider data-testid="shell" />
      </FocusModeProvider>,
    )
    const shell = screen.getByTestId('shell')
    expect(shell).not.toHaveAttribute('data-focus-mode')
    toggle()
    expect(shell).toHaveAttribute('data-focus-mode', 'true')
    toggle()
    expect(shell).not.toHaveAttribute('data-focus-mode')
  })

  it('keeps the caret in what is typed in when its button is pressed', async () => {
    render(
      <FocusModeProvider>
        <textarea aria-label="Notes" />
        <FocusModeExit />
      </FocusModeProvider>,
    )
    toggle()
    await userEvent.click(screen.getByRole('textbox', { name: 'Notes' }))
    await userEvent.click(screen.getByRole('button', { name: t('focusMode.exit') }))
    expect(exitButton()).toBeNull()
    expect(screen.getByRole('textbox', { name: 'Notes' })).toHaveFocus()
  })

  it.each([
    ['page-editor', 'monthly', true],
    ['journal', 'daily', true],
    ['journal', 'weekly', true],
    ['journal', 'stream', true],
    ['journal', 'monthly', false],
    ['journal', 'agenda', false],
    ['pages', 'daily', false],
  ] as const)('in %s with the journal on %s: %s', (currentView, mode, offered) => {
    useNavigationStore.setState({ currentView })
    useJournalStore.setState({ mode })
    renderFocusMode()
    toggle()
    expect(exitButton() !== null).toBe(offered)
    if (offered) expect(toast.error).not.toHaveBeenCalled()
    else expect(toast.error).toHaveBeenCalledExactlyOnceWith(t('focusMode.wrongView'))
  })

  it('goes with the view, and does not come back with it', () => {
    renderFocusMode()
    toggle()
    act(() => {
      useNavigationStore.setState({ currentView: 'settings' })
    })
    expect(exitButton()).toBeNull()
    expect(toast.dismiss).toHaveBeenCalledWith('focus-mode')
    act(() => {
      useNavigationStore.setState({ currentView: 'page-editor' })
    })
    expect(exitButton()).toBeNull()
  })

  it('goes in a phone layout, where the key says why it does nothing', () => {
    const { again } = renderFocusMode()
    toggle()
    device.phone = true
    again()
    toggle()
    expect(exitButton()).toBeNull()
    expect(toast.error).toHaveBeenCalledExactlyOnceWith(t('focusMode.tooNarrow'))
  })

  it('names the keys that leave it as the user set them and this platform writes them', () => {
    device.mac = true
    setCustomShortcut('toggleFocusMode', 'Ctrl + Shift + J')
    renderFocusMode()
    toggle()
    expect(toast).toHaveBeenCalledExactlyOnceWith(
      t('focusMode.enteredKeys', { escape: 'Esc', toggle: '⌘⇧J' }),
      { id: 'focus-mode' },
    )
  })

  it('says it is left in the language the app has by then', async () => {
    const before = i18n.language
    i18n.addResourceBundle('qa', 'translation', { 'focusMode.left': 'QA-LEFT' })
    onTestFinished(async () => {
      await act(() => i18n.changeLanguage(before))
      i18n.removeResourceBundle('qa', 'translation')
    })
    renderFocusMode()
    toggle()
    await act(() => i18n.changeLanguage('qa'))
    toggle()
    expect(announce).toHaveBeenCalledExactlyOnceWith('QA-LEFT')
  })

  it('names the button where there is no keyboard', () => {
    device.keyboard = false
    renderFocusMode()
    toggle()
    expect(toast).toHaveBeenCalledExactlyOnceWith(t('focusMode.enteredTouch'), { id: 'focus-mode' })
  })

  describe('the focus', () => {
    const RECT = [new DOMRect(0, 0, 10, 10)] as unknown as DOMRectList
    const HIDDEN = [] as unknown as DOMRectList
    const notes = () => document.getElementById('main-content')
    const settled = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)))

    /** A control beside the notes, focused, drawn or, as `display: none` leaves it, not. */
    function renderRow(rects: DOMRectList) {
      const view = render(
        <FocusModeProvider>
          <button type="button">Sidebar row</button>
          <div id="main-content" tabIndex={-1} />
        </FocusModeProvider>,
      )
      const row = screen.getByRole('button', { name: 'Sidebar row' })
      row.focus()
      row.getClientRects = () => rects
      return { ...view, row }
    }

    it('of a control it hid goes to the notes', async () => {
      renderRow(HIDDEN)
      toggle()
      await settled()
      expect(notes()).toHaveFocus()
    })

    it('of a control still shown stays', async () => {
      const { row } = renderRow(RECT)
      toggle()
      await settled()
      expect(row).toHaveFocus()
    })

    it('goes to the notes when nothing has it', async () => {
      const { row } = renderRow(RECT)
      row.blur()
      vi.spyOn(document.body, 'getClientRects').mockReturnValue(RECT)
      toggle()
      await settled()
      expect(notes()).toHaveFocus()
    })
  })

  describe('the notes', () => {
    /** The notes scrolled by `scrollTop`, a block at their top that the change of layout moves by 40. */
    function renderNotes(scrollTop: number): HTMLElement {
      render(
        <FocusModeProvider>
          <FocusModeExit />
          <main id="main-content">
            <div data-page-block-id="A" />
          </main>
        </FocusModeProvider>,
      )
      const box = document.getElementById('main-content') as HTMLElement
      box.scrollTop = scrollTop
      box.getBoundingClientRect = () => new DOMRect(0, 0, 300, 600)
      const row = box.firstElementChild as HTMLElement
      row.getBoundingClientRect = () => new DOMRect(0, exitButton() === null ? 10 : 50, 300, 20)
      return box
    }

    it('keep the block at their top where it was', () => {
      const box = renderNotes(100)
      toggle()
      expect(box.scrollTop).toBe(140)
    })

    it('stay at their top, where the title shows', () => {
      const box = renderNotes(0)
      toggle()
      expect(box.scrollTop).toBe(0)
    })

    it.each([true, false])('scroll to the caret of an editor being typed in: %s', (isFocused) => {
      const scrollIntoView = vi.fn()
      setActiveEditor({ isFocused, commands: { scrollIntoView } } as unknown as Editor)
      onTestFinished(() => setActiveEditor(null))
      renderNotes(0)
      toggle()
      expect(scrollIntoView).toHaveBeenCalledTimes(isFocused ? 1 : 0)
    })
  })

  it('shows the caret again once a top row it passed is drawn and the place restored', async () => {
    render(
      <FocusModeProvider>
        <main id="main-content">
          <ul>
            <li data-block-id="TOP" data-placeholder="" />
          </ul>
        </main>
      </FocusModeProvider>,
    )
    const box = screen.getByRole('main')
    const row = screen.getByRole('listitem')
    row.getBoundingClientRect = () => new DOMRect(0, 10, 300, 40)
    box.scrollTop = 100
    const scrollIntoView = vi.fn(() => {
      box.scrollTop = 130
    })
    setActiveEditor({ isFocused: true, commands: { scrollIntoView } } as unknown as Editor)
    onTestFinished(() => setActiveEditor(null))
    toggle()
    expect(scrollIntoView).toHaveBeenCalledTimes(1)

    row.append(document.createElement('div'))
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledTimes(2))
    expect(box.scrollTop).toBe(130)
  })

  describe('the Back of Android', () => {
    const showPage = (zoomedBlockId?: string) =>
      useTabsStore.setState({
        tabs: [
          {
            id: 'tab',
            label: 'Page',
            pageStack: [{ pageId: 'PAGE', title: 'Page', ...(zoomedBlockId && { zoomedBlockId }) }],
          },
        ],
        activeTabIndex: 0,
      })

    it('zooms a journal day out first, one zoomed before Focus mode too', () => {
      const zoomOut = vi.fn(() => true)
      const unregister = registerBackHandler(zoomOut, BACK_PRIORITY_ZOOM)
      const history = vi.fn(() => true)
      registerBackHandler(history, BACK_PRIORITY_NAVIGATION)
      renderFocusMode()
      toggle()
      expect(back()).toBe(true)
      expect(zoomOut).toHaveBeenCalledOnce()
      expect(exitButton()).not.toBeNull()

      unregister()
      expect(back()).toBe(true)
      expect(exitButton()).toBeNull()
      expect(history).not.toHaveBeenCalled()
      // Off, it leaves the press to the history.
      expect(back()).toBe(true)
      expect(history).toHaveBeenCalledOnce()
    })

    it('leaves a zoomed page to the history, which zooms it out', () => {
      device.canNavigateBack = true
      showPage('BLOCK')
      renderFocusMode()
      toggle()
      expect(back()).toBe(false)
      expect(exitButton()).not.toBeNull()
      act(() => {
        showPage()
      })
      expect(back()).toBe(true)
      expect(exitButton()).toBeNull()
    })

    it.each([
      ['with no step back to zoom it out', 'page-editor', false],
      ['behind the journal, which the history would leave', 'journal', true],
    ] as const)('leaves by itself for a zoomed page %s', (_, currentView, canNavigateBack) => {
      device.canNavigateBack = canNavigateBack
      showPage('BLOCK')
      useNavigationStore.setState({ currentView })
      renderFocusMode()
      toggle()
      expect(back()).toBe(true)
      expect(exitButton()).toBeNull()
    })
  })
})
