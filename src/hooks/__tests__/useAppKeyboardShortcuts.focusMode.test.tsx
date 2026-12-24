/** Focus mode's keys: F11 turns it on and off, and Escape closes what is open before it leaves. */

import { fireEvent, render, screen } from '@testing-library/react'
import type { ReactElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'

import { FocusModeExit } from '@/components/layout/FocusModeExit'
import { useAppKeyboardShortcuts } from '@/hooks/useAppKeyboardShortcuts'
import { FocusModeProvider } from '@/hooks/useFocusMode'
import { t } from '@/lib/i18n'
import { setCustomShortcut } from '@/lib/keyboard-config'
import { CLOSE_ALL_OVERLAYS_EVENT, OPEN_NEW_PAGE_DIALOG_EVENT } from '@/lib/overlay-events'
import { useNavigationStore } from '@/stores/navigation'
import { useInPageFindStore } from '@/stores/useInPageFindStore'

function Shell(): ReactElement {
  useAppKeyboardShortcuts({ t, isTouchPhone: false })
  return (
    <>
      <FocusModeExit />
      <input aria-label="A field" />
    </>
  )
}

const closed = vi.fn()
const focusModeOn = () => screen.queryByRole('button', { name: t('focusMode.exit') }) !== null
/** Press `key`; resolves whether the browser's own answer to it was kept. */
const press = (key: string, on: Element = document.body) => fireEvent.keyDown(on, { key })

beforeEach(() => {
  closed.mockClear()
  localStorage.clear()
  useNavigationStore.setState({ currentView: 'page-editor' })
  useInPageFindStore.setState({ open: false })
  window.addEventListener(CLOSE_ALL_OVERLAYS_EVENT, closed)
  render(
    <FocusModeProvider>
      <Shell />
    </FocusModeProvider>,
  )
})

afterEach(() => window.removeEventListener(CLOSE_ALL_OVERLAYS_EVENT, closed))

it('F11 turns it on and off, while typing too, in place of the browser’s full screen', () => {
  expect(press('F10')).toBe(true)
  expect(focusModeOn()).toBe(false)
  expect(press('F11', screen.getByLabelText('A field'))).toBe(false)
  expect(focusModeOn()).toBe(true)
  press('F11')
  expect(focusModeOn()).toBe(false)
})

it('only turns it on when New page is on the same key', () => {
  setCustomShortcut('createNewPage', 'F11')
  const newPage = vi.fn()
  window.addEventListener(OPEN_NEW_PAGE_DIALOG_EVENT, newPage)
  onTestFinished(() => window.removeEventListener(OPEN_NEW_PAGE_DIALOG_EVENT, newPage))
  press('F11')
  expect(focusModeOn()).toBe(true)
  expect(newPage).not.toHaveBeenCalled()
})

describe('Escape', () => {
  it('outside Focus mode closes the overlays', () => {
    press('Escape')
    expect(closed).toHaveBeenCalledTimes(1)
  })

  it('leaves Focus mode, and closes no overlay', () => {
    press('F11')
    expect(press('Escape')).toBe(false)
    expect(focusModeOn()).toBe(false)
    expect(closed).not.toHaveBeenCalled()
  })

  it('closes the find bar first', () => {
    press('F11')
    useInPageFindStore.setState({ open: true })
    press('Escape')
    expect(useInPageFindStore.getState().open).toBe(false)
    expect(focusModeOn()).toBe(true)
    press('Escape')
    expect(focusModeOn()).toBe(false)
  })

  it('closes an open popup first', () => {
    press('F11')
    const menu = document.createElement('div')
    menu.setAttribute('role', 'menu')
    menu.dataset['state'] = 'open'
    document.body.append(menu)
    try {
      press('Escape')
    } finally {
      menu.remove()
    }
    expect(closed).toHaveBeenCalledTimes(1)
    expect(focusModeOn()).toBe(true)
  })

  it('is left to what took it nearer by', () => {
    press('F11')
    const take = (e: Event) => e.preventDefault()
    document.body.addEventListener('keydown', take)
    try {
      press('Escape')
    } finally {
      document.body.removeEventListener('keydown', take)
    }
    expect(focusModeOn()).toBe(true)
    expect(closed).not.toHaveBeenCalled()
  })
})
