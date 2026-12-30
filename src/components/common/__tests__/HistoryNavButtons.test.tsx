import { invoke } from '@tauri-apps/api/core'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { mockInvokeCommands } from '@/__tests__/helpers/invoke'
import { HistoryNavButtons, PhoneBackButton } from '@/components/common/HistoryNavButtons'
import { useJournalStore } from '@/stores/journal'
import { useNavigationStore } from '@/stores/navigation'
import { useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'
import { useTabsStore } from '@/stores/tabs'

async function visit(view: 'settings' | 'tags'): Promise<void> {
  await act(async () => {
    useNavigationStore.getState().setView(view)
    await Promise.resolve()
  })
}

async function openPage(pageId: string): Promise<void> {
  await act(async () => {
    useTabsStore.getState().navigateToPage(pageId, pageId)
    await Promise.resolve()
  })
}

function deletePage(pageId: string): void {
  act(() => {
    useResolveStore.getState().set(pageId, pageId, true)
  })
}

beforeEach(async () => {
  useSpaceStore.setState({ currentSpaceId: null })
  useResolveStore.setState({ cache: new Map() })
  useTabsStore.setState({
    tabs: [{ id: '0', pageStack: [], label: '' }],
    activeTabIndex: 0,
    tabsBySpace: {},
    activeTabIndexBySpace: {},
  })
  useJournalStore.setState({ mode: 'daily' })
  useNavigationStore.setState({
    currentView: 'journal',
    currentViewBySpace: {},
    selectedBlockId: null,
    navHistoryBySpace: {},
  })
  await Promise.resolve()
})

// Opening a page stamps it for the Pages view's "Last opened" sort.
beforeEach(() => {
  vi.mocked(invoke).mockImplementation(mockInvokeCommands({ record_page_open: () => null }))
})

describe('HistoryNavButtons', () => {
  it('starts with nowhere to go either way', () => {
    render(<HistoryNavButtons />)

    expect(screen.getByRole('button', { name: 'Back' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Forward' })).toBeDisabled()
  })

  it('lists the steps on a right click, the nearest first, and goes to the one picked', async () => {
    const user = userEvent.setup()
    render(<HistoryNavButtons />)
    await act(async () => {
      useJournalStore.setState({ mode: 'agenda' })
      await Promise.resolve()
    })
    await visit('settings')
    await visit('tags')
    await openPage('P1')
    const back = screen.getByRole('button', { name: 'Back' })
    await user.pointer({ keys: '[MouseRight]', target: back })

    const rows = await screen.findAllByRole('menuitem')
    expect(rows.slice(0, 3).map((row) => row.textContent)).toEqual(['Tags', 'Settings', 'Agenda'])
    await user.click(rows[1] as HTMLElement)
    await waitFor(() => expect(useNavigationStore.getState().currentView).toBe('settings'))

    // Forward still leads to what was stepped over.
    await user.pointer({
      keys: '[MouseRight]',
      target: screen.getByRole('button', { name: 'Forward' }),
    })
    const ahead = await screen.findAllByRole('menuitem')
    expect(ahead.map((row) => row.textContent)).toEqual(['Tags', 'P1'])
  })

  it('opens the list when the mouse holds it, and steps back when it does not', async () => {
    render(<HistoryNavButtons />)
    await visit('settings')
    await visit('tags')
    const back = screen.getByRole('button', { name: 'Back' })
    vi.useFakeTimers()
    try {
      fireEvent.pointerDown(back, { button: 0, pointerType: 'mouse' })
      fireEvent.pointerUp(back)
      act(() => {
        vi.advanceTimersByTime(1000)
      })
      expect(screen.queryByRole('menu')).not.toBeInTheDocument()
      fireEvent.pointerDown(back, { button: 0, pointerType: 'mouse' })
      act(() => {
        vi.advanceTimersByTime(500)
      })
      expect(screen.getByRole('menu')).toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it('names the Back and Forward chords', () => {
    render(<HistoryNavButtons />)

    expect(screen.getByRole('button', { name: 'Back' })).toHaveAttribute(
      'aria-keyshortcuts',
      'Control+Alt+ArrowLeft',
    )
    expect(screen.getByRole('button', { name: 'Forward' })).toHaveAttribute(
      'aria-keyshortcuts',
      'Control+Alt+ArrowRight',
    )
  })

  // The binding is IconButton's `shortcut`, after the name in the tooltip.
  it.each([
    ['Back', 'Ctrl+Alt+←'],
    ['Forward', 'Ctrl+Alt+→'],
  ])('%s shows its name and binding on hover', async (name, keys) => {
    const user = userEvent.setup()
    render(<HistoryNavButtons />)
    await visit('settings')
    await visit('tags')
    await user.click(screen.getByRole('button', { name: 'Back' }))
    await user.unhover(screen.getByRole('button', { name: 'Back' }))
    const button = screen.getByRole('button', { name })
    expect(button).toHaveAttribute('data-slot', 'icon-button')

    await user.hover(button)

    const tip = (await screen.findAllByRole('tooltip'))[0]
    expect(tip).toHaveTextContent(name)
    expect(tip?.querySelector('kbd')).toHaveTextContent(keys)
  })

  it('Back and Forward step through the visited views', async () => {
    const user = userEvent.setup()
    render(<HistoryNavButtons />)
    await visit('settings')
    await visit('tags')

    await user.click(screen.getByRole('button', { name: 'Back' }))
    expect(useNavigationStore.getState().currentView).toBe('settings')
    expect(screen.getByRole('button', { name: 'Forward' })).toBeEnabled()

    await user.click(screen.getByRole('button', { name: 'Back' }))
    expect(useNavigationStore.getState().currentView).toBe('journal')
    expect(screen.getByRole('button', { name: 'Back' })).toBeDisabled()

    await user.click(screen.getByRole('button', { name: 'Forward' }))
    expect(useNavigationStore.getState().currentView).toBe('settings')
  })

  // Back / Forward step over deleted pages, so an arrow whose every entry
  // that way is one has nowhere to go.
  it('disables Back when every earlier entry is a deleted page', async () => {
    await openPage('P1')
    await act(async () => {
      useNavigationStore.setState({ navHistoryBySpace: {} })
      await Promise.resolve()
    })
    await visit('settings')
    render(<HistoryNavButtons />)
    expect(screen.getByRole('button', { name: 'Back' })).toBeEnabled()

    deletePage('P1')

    expect(screen.getByRole('button', { name: 'Back' })).toBeDisabled()
  })

  it('disables Forward when every later entry is a deleted page', async () => {
    const user = userEvent.setup()
    render(<HistoryNavButtons />)
    await openPage('P1')
    await user.click(screen.getByRole('button', { name: 'Back' }))
    expect(screen.getByRole('button', { name: 'Forward' })).toBeEnabled()

    deletePage('P1')

    expect(screen.getByRole('button', { name: 'Forward' })).toBeDisabled()
  })

  it('has no a11y violations', async () => {
    const { container } = render(<HistoryNavButtons />)
    await visit('settings')

    expect(await axe(container)).toHaveNoViolations()
  })
})

describe('PhoneBackButton', () => {
  const back = () => screen.queryByRole('button', { name: 'Back' })

  it('is there while there is a step back, and takes it', async () => {
    const user = userEvent.setup()
    const { container } = render(<PhoneBackButton />)
    expect(back()).toBeNull()

    await visit('tags')
    expect(back()).toBeEnabled()
    expect(await axe(container)).toHaveNoViolations()
    await user.click(back() as HTMLElement)

    expect(useNavigationStore.getState().currentView).toBe('journal')
    expect(back()).toBeNull()
  })

  it('goes when the page it led back to is deleted', async () => {
    await openPage('A')
    await openPage('B')
    render(<PhoneBackButton />)
    expect(back()).toBeEnabled()
    useNavigationStore.setState((s) => ({
      navHistoryBySpace: Object.fromEntries(
        Object.entries(s.navHistoryBySpace).map(([k, h]) => [
          k,
          { entries: h.entries.slice(-2), index: 1 },
        ]),
      ),
    }))
    deletePage('A')
    expect(back()).toBeNull()
  })
})
