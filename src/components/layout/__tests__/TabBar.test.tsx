import { invoke } from '@tauri-apps/api/core'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { mockInvokeCommands } from '@/__tests__/helpers/invoke'
import { TabBar } from '@/components/layout/TabBar'
import { t } from '@/lib/i18n'
import { useNavigationStore } from '@/stores/navigation'
import { resetTabIdCounter, selectPageStack, useTabsStore } from '@/stores/tabs'
import { useCommandPaletteStore } from '@/stores/useCommandPaletteStore'

// `useIsMobile` and `useIsTouch` are mocked so each test can pin the device
// without juggling `window.innerWidth` or matchMedia. The defaults (false)
// match the existing tests that assume desktop rendering.
vi.mock('@/hooks/useIsMobile', () => ({
  useIsMobile: vi.fn(() => false),
}))
vi.mock('@/hooks/useIsTouch', () => ({
  useIsTouch: vi.fn(() => false),
}))

import { useIsMobile } from '@/hooks/useIsMobile'
import { useIsTouch } from '@/hooks/useIsTouch'

const mockedUseIsMobile = vi.mocked(useIsMobile)
const mockedUseIsTouch = vi.mocked(useIsTouch)

/** Helper to reset the store to a clean initial state. */
function resetStore() {
  resetTabIdCounter()
  useNavigationStore.setState({
    currentView: 'page-editor',
    selectedBlockId: null,
  })
  useTabsStore.setState({
    tabs: [{ id: '0', pageStack: [], label: '' }],
    activeTabIndex: 0,
  })
}

describe('TabBar', () => {
  beforeEach(() => {
    resetStore()
    vi.mocked(invoke).mockImplementation(mockInvokeCommands({ record_page_open: () => null }))
    mockedUseIsMobile.mockReturnValue(false)
    mockedUseIsTouch.mockReturnValue(false)
  })

  // ---------------------------------------------------------------------------
  // rendering
  // ---------------------------------------------------------------------------
  describe('rendering', () => {
    it('returns null when only a single tab is open', () => {
      const { container } = render(<TabBar />)
      expect(container.innerHTML).toBe('')
    })

    it('renders tab bar when multiple tabs are open', () => {
      useNavigationStore.setState({
        currentView: 'page-editor',
      })
      useTabsStore.setState({
        tabs: [
          { id: '0', pageStack: [{ pageId: 'P1', title: 'Page 1' }], label: 'Page 1' },
          { id: '1', pageStack: [{ pageId: 'P2', title: 'Page 2' }], label: 'Page 2' },
        ],
        activeTabIndex: 0,
      })

      render(<TabBar />)

      const tablist = screen.getByRole('tablist')
      expect(tablist).toBeInTheDocument()

      const tabs = within(tablist).getAllByRole('tab')
      expect(tabs).toHaveLength(2)
    })

    it('displays tab labels', () => {
      useNavigationStore.setState({
        currentView: 'page-editor',
      })
      useTabsStore.setState({
        tabs: [
          { id: '0', pageStack: [{ pageId: 'P1', title: 'My Notes' }], label: 'My Notes' },
          { id: '1', pageStack: [{ pageId: 'P2', title: 'Project' }], label: 'Project' },
        ],
        activeTabIndex: 0,
      })

      render(<TabBar />)

      expect(screen.getByText('My Notes')).toBeInTheDocument()
      expect(screen.getByText('Project')).toBeInTheDocument()
    })

    it('shows a namespaced tab by its leaf, as TruncatedText', () => {
      useNavigationStore.setState({ currentView: 'page-editor' })
      useTabsStore.setState({
        tabs: [
          { id: '0', pageStack: [{ pageId: 'P1', title: 'Work/Plan' }], label: 'Work/Plan' },
          { id: '1', pageStack: [{ pageId: 'P2', title: 'Project' }], label: 'Project' },
        ],
        activeTabIndex: 0,
      })

      render(<TabBar />)

      const tab = screen.getByRole('tab', { name: /Plan/ })
      expect(within(tab).getByText('Plan')).toHaveAttribute('data-slot', 'truncated-text')
      // The leaf is shortened, so the full path stays on hover; a full title has none.
      expect(within(tab).getByText('Plan')).toHaveAttribute('title', 'Work/Plan')
      expect(
        within(screen.getByRole('tab', { name: /Project/ })).getByText('Project'),
      ).not.toHaveAttribute('title')
    })

    it('displays "Untitled" for tabs with empty labels', () => {
      useNavigationStore.setState({
        currentView: 'page-editor',
      })
      useTabsStore.setState({
        tabs: [
          { id: '0', pageStack: [{ pageId: 'P0', title: '' }], label: '' },
          { id: '1', pageStack: [{ pageId: 'P1', title: 'Page 1' }], label: 'Page 1' },
        ],
        activeTabIndex: 1,
      })

      render(<TabBar />)

      expect(screen.getByText(t('tabs.untitled'))).toBeInTheDocument()
    })

    it('marks the active tab with aria-selected=true', () => {
      useNavigationStore.setState({
        currentView: 'page-editor',
      })
      useTabsStore.setState({
        tabs: [
          { id: '0', pageStack: [{ pageId: 'P1', title: 'Page 1' }], label: 'Page 1' },
          { id: '1', pageStack: [{ pageId: 'P2', title: 'Page 2' }], label: 'Page 2' },
        ],
        activeTabIndex: 1,
      })

      render(<TabBar />)

      const tabs = screen.getAllByRole('tab')
      expect(tabs[0]).toHaveAttribute('aria-selected', 'false')
      expect(tabs[1]).toHaveAttribute('aria-selected', 'true')
    })
  })

  // ---------------------------------------------------------------------------
  // interactions
  // ---------------------------------------------------------------------------
  describe('interactions', () => {
    it('clicking a tab switches to it', async () => {
      useNavigationStore.setState({
        currentView: 'page-editor',
      })
      useTabsStore.setState({
        tabs: [
          { id: '0', pageStack: [{ pageId: 'P1', title: 'Page 1' }], label: 'Page 1' },
          { id: '1', pageStack: [{ pageId: 'P2', title: 'Page 2' }], label: 'Page 2' },
        ],
        activeTabIndex: 1,
      })

      const user = userEvent.setup()
      render(<TabBar />)

      await user.click(screen.getByText('Page 1'))

      expect(useTabsStore.getState().activeTabIndex).toBe(0)
      expect(selectPageStack(useTabsStore.getState())).toEqual([{ pageId: 'P1', title: 'Page 1' }])
    })

    it('clicking close icon removes the tab', async () => {
      useNavigationStore.setState({
        currentView: 'page-editor',
      })
      useTabsStore.setState({
        tabs: [
          { id: '0', pageStack: [{ pageId: 'P1', title: 'Page 1' }], label: 'Page 1' },
          { id: '1', pageStack: [{ pageId: 'P2', title: 'Page 2' }], label: 'Page 2' },
        ],
        activeTabIndex: 0,
      })

      const user = userEvent.setup()
      const { container } = render(<TabBar />)

      // Click the close icon on the second tab
      const closeIcons = container.querySelectorAll('[data-tab-close]')
      await user.click(closeIcons[1] as HTMLElement)

      expect(useTabsStore.getState().tabs).toHaveLength(1)
      expect(useTabsStore.getState().tabs[0]?.label).toBe('Page 1')
    })

    it('pressing Delete key on a tab closes it', async () => {
      useNavigationStore.setState({
        currentView: 'page-editor',
      })
      useTabsStore.setState({
        tabs: [
          { id: '0', pageStack: [{ pageId: 'P1', title: 'Page 1' }], label: 'Page 1' },
          { id: '1', pageStack: [{ pageId: 'P2', title: 'Page 2' }], label: 'Page 2' },
        ],
        activeTabIndex: 1,
      })

      const user = userEvent.setup()
      render(<TabBar />)

      // Focus the second tab and press Delete
      const tabs = screen.getAllByRole('tab')
      ;(tabs[1] as HTMLElement).focus()
      await user.keyboard('{Delete}')

      expect(useTabsStore.getState().tabs).toHaveLength(1)
      expect(useTabsStore.getState().tabs[0]?.label).toBe('Page 1')
    })

    it('gives the focus to the tab now shown, though its place is that of the closed one', async () => {
      useNavigationStore.setState({ currentView: 'page-editor' })
      useTabsStore.setState({
        tabs: ['P1', 'P2', 'P3'].map((id) => ({
          id,
          pageStack: [{ pageId: id, title: id }],
          label: id,
        })),
        activeTabIndex: 1,
      })
      const user = userEvent.setup()
      render(<TabBar />)

      screen.getByRole('tab', { name: 'P2' }).focus()
      await user.keyboard('{Delete}')
      expect(screen.getByRole('tab', { name: 'P3' })).toHaveFocus()
    })

    // The `closeTabOnFocus` binding is `Delete / Backspace`. The Delete
    // alternative is covered above; this pins the Backspace alternative so the
    // catalog's second key never silently rots.
    it('pressing Backspace key on a tab closes it (closeTabOnFocus alternative)', () => {
      useNavigationStore.setState({
        currentView: 'page-editor',
      })
      useTabsStore.setState({
        tabs: [
          { id: '0', pageStack: [{ pageId: 'P1', title: 'Page 1' }], label: 'Page 1' },
          { id: '1', pageStack: [{ pageId: 'P2', title: 'Page 2' }], label: 'Page 2' },
        ],
        activeTabIndex: 0,
      })

      render(<TabBar />)

      // Focus the second tab and press Backspace — closes the focused (not the
      // active) tab.
      const tabs = screen.getAllByRole('tab')
      ;(tabs[1] as HTMLElement).focus()
      fireEvent.keyDown(tabs[1] as HTMLElement, { key: 'Backspace' })

      expect(useTabsStore.getState().tabs).toHaveLength(1)
      expect(useTabsStore.getState().tabs[0]?.label).toBe('Page 1')
    })

    it('a non-close key on a focused tab does not close it (closeTabOnFocus gate)', () => {
      useNavigationStore.setState({
        currentView: 'page-editor',
      })
      useTabsStore.setState({
        tabs: [
          { id: '0', pageStack: [{ pageId: 'P1', title: 'Page 1' }], label: 'Page 1' },
          { id: '1', pageStack: [{ pageId: 'P2', title: 'Page 2' }], label: 'Page 2' },
        ],
        activeTabIndex: 0,
      })

      render(<TabBar />)

      const tabs = screen.getAllByRole('tab')
      ;(tabs[1] as HTMLElement).focus()
      // A plain letter must NOT trigger the close path.
      fireEvent.keyDown(tabs[1] as HTMLElement, { key: 'a' })

      expect(useTabsStore.getState().tabs).toHaveLength(2)
    })

    it('close icon on inactive tab does not switch to it', async () => {
      useNavigationStore.setState({
        currentView: 'page-editor',
      })
      useTabsStore.setState({
        tabs: [
          { id: '0', pageStack: [{ pageId: 'P1', title: 'Page 1' }], label: 'Page 1' },
          { id: '1', pageStack: [{ pageId: 'P2', title: 'Page 2' }], label: 'Page 2' },
        ],
        activeTabIndex: 1,
      })

      const user = userEvent.setup()
      const { container } = render(<TabBar />)

      // Close tab 0 (not the active tab)
      const closeIcons = container.querySelectorAll('[data-tab-close]')
      await user.click(closeIcons[0] as HTMLElement)

      // Should not switch — tab 0 closed, active should still be the remaining tab

      expect(useTabsStore.getState().tabs).toHaveLength(1)
      expect(useTabsStore.getState().tabs[0]?.label).toBe('Page 2')
    })
  })

  // ---------------------------------------------------------------------------
  // keyboard navigation
  // ---------------------------------------------------------------------------
  describe('middle click', () => {
    it('closes the tab it lands on, leaving the active tab active', async () => {
      useTabsStore.setState({
        tabs: [
          { id: '0', pageStack: [{ pageId: 'P1', title: 'Page 1' }], label: 'Page 1' },
          { id: '1', pageStack: [{ pageId: 'P2', title: 'Page 2' }], label: 'Page 2' },
          { id: '2', pageStack: [{ pageId: 'P3', title: 'Page 3' }], label: 'Page 3' },
        ],
        activeTabIndex: 2,
      })
      const user = userEvent.setup()
      render(<TabBar />)

      await user.pointer({
        keys: '[MouseMiddle]',
        target: screen.getByRole('tab', { name: /Page 2/ }),
      })

      const { tabs, activeTabIndex } = useTabsStore.getState()
      expect(tabs.map((tab) => tab.label)).toEqual(['Page 1', 'Page 3'])
      expect(tabs[activeTabIndex]?.label).toBe('Page 3')
    })

    it('cancels the browser’s own middle-button actions', () => {
      useTabsStore.setState({
        tabs: [
          { id: '0', pageStack: [{ pageId: 'P1', title: 'Page 1' }], label: 'Page 1' },
          { id: '1', pageStack: [{ pageId: 'P2', title: 'Page 2' }], label: 'Page 2' },
        ],
        activeTabIndex: 0,
      })
      render(<TabBar />)
      const tab = screen.getByRole('tab', { name: /Page 2/ })

      expect(fireEvent.mouseDown(tab, { button: 1 })).toBe(false)
      expect(fireEvent.mouseUp(tab, { button: 1 })).toBe(false)
    })
  })

  describe('the menu of a tab, and the new-tab button', () => {
    const page = (id: string) => ({ id, pageStack: [{ pageId: id, title: id }], label: id })

    it('closes the tab, the others, or those to its right', async () => {
      const user = userEvent.setup()
      useTabsStore.setState({ tabs: ['A', 'B', 'C', 'D'].map(page), activeTabIndex: 0 })
      render(
        <main id="main-content" tabIndex={-1}>
          <TabBar />
        </main>,
      )
      const pick = async (tab: string, row: string) => {
        await user.pointer({ keys: '[MouseRight]', target: screen.getByRole('tab', { name: tab }) })
        await user.click(await screen.findByRole('menuitem', { name: row }))
      }
      const tabs = () => useTabsStore.getState().tabs.map((tab) => tab.label)

      await pick('B', 'Close tab')
      await waitFor(() => expect(tabs()).toEqual(['A', 'C', 'D']))
      await waitFor(() => expect(screen.getByRole('tab', { name: 'A' })).toHaveFocus())
      await pick('C', 'Close tabs to the right')
      await waitFor(() => expect(tabs()).toEqual(['A', 'C']))
      await user.pointer({ keys: '[MouseRight]', target: screen.getByRole('tab', { name: 'C' }) })
      expect((await screen.findAllByRole('menuitem')).map((row) => row.textContent)).toEqual([
        'Close tab',
        'Close other tabs',
      ])
      await user.click(screen.getByRole('menuitem', { name: 'Close other tabs' }))
      await waitFor(() => expect(tabs()).toEqual(['C']))
      // The strip has gone with the others.
      await waitFor(() => expect(screen.getByRole('main')).toHaveFocus())
    })

    it('closes the right tabs behind an empty one, which it does not show', async () => {
      const user = userEvent.setup()
      const empty = { id: '0', pageStack: [], label: '' }
      useTabsStore.setState({ tabs: [empty, ...['A', 'B', 'C'].map(page)], activeTabIndex: 0 })
      render(<TabBar />)
      await user.pointer({ keys: '[MouseRight]', target: screen.getByRole('tab', { name: 'B' }) })
      await user.click(await screen.findByRole('menuitem', { name: 'Close other tabs' }))
      await waitFor(() => expect(screen.getAllByRole('tab')).toHaveLength(1))
      expect(screen.getByRole('tab', { name: 'B' })).toBeVisible()

      act(() => useTabsStore.getState().reopenClosedTab())
      act(() => useTabsStore.getState().reopenClosedTab())
      expect(useTabsStore.getState().tabs.map((tab) => tab.label)).toEqual(['A', 'B', 'C'])
    })

    it('scrolls sideways under the mouse wheel', () => {
      useTabsStore.setState({ tabs: ['A', 'B'].map(page), activeTabIndex: 0 })
      const { container } = render(<TabBar />)
      const strip = container.querySelector('[data-slot="scroll-area-viewport"]') as HTMLElement
      Object.defineProperty(strip, 'scrollWidth', { value: 900 })
      fireEvent.wheel(strip, { deltaY: 120 })
      expect(strip.scrollLeft).toBe(120)
    })

    it('opens the palette for a page in a new tab', async () => {
      const user = userEvent.setup()
      useTabsStore.setState({ tabs: ['A', 'B'].map(page), activeTabIndex: 0 })
      render(<TabBar />)
      await user.click(screen.getByRole('button', { name: 'New tab' }))
      expect(useCommandPaletteStore.getState()).toMatchObject({ open: true, newTab: true })
      act(() => useCommandPaletteStore.getState().close())
    })
  })

  describe('reordering', () => {
    /**
     * dnd-kit finds the tab an arrow key moves to by measuring the tabs, and
     * happy-dom lays nothing out. Line them up in DOM order, 10px apart.
     */
    function layOutTabs(widths: readonly number[] = [90, 90, 90]): void {
      const spy = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
        this: Element,
      ) {
        const tab = this.closest('[role="tab"]')
        const index = tab?.parentElement ? [...tab.parentElement.children].indexOf(tab) : 0
        const left = widths.slice(0, index).reduce((sum, width) => sum + width + 10, 0)
        return new DOMRect(left, 0, widths[index] ?? 90, 28)
      })
      onTestFinished(() => spy.mockRestore())
    }

    it('moves a tab with Space, ArrowRight, Space, and the arrow does not switch tabs', async () => {
      useTabsStore.setState({
        tabs: [
          { id: '0', pageStack: [{ pageId: 'P1', title: 'Page 1' }], label: 'Page 1' },
          { id: '1', pageStack: [{ pageId: 'P2', title: 'Page 2' }], label: 'Page 2' },
          { id: '2', pageStack: [{ pageId: 'P3', title: 'Page 3' }], label: 'Page 3' },
        ],
        activeTabIndex: 0,
      })
      layOutTabs()
      const user = userEvent.setup()
      render(<TabBar />)

      screen.getByRole('tab', { name: /Page 1/ }).focus()
      await user.keyboard('[Space][ArrowRight][Space]')

      const { tabs, activeTabIndex } = useTabsStore.getState()
      expect(tabs.map((tab) => tab.label)).toEqual(['Page 2', 'Page 1', 'Page 3'])
      expect(tabs[activeTabIndex]?.label).toBe('Page 1')
      expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
        'Page 2',
        'Page 1',
        'Page 3',
      ])
      // Announced by label, not by the tab's id.
      expect(screen.getByRole('status')).toHaveTextContent('Page 1 dropped over Page 2.')
    })

    // A tab is as wide as its title, up to 200px.
    it.each([
      { key: 'ArrowRight', widths: [200, 44, 90], focused: 'Page 1' },
      { key: 'ArrowLeft', widths: [44, 200, 90], focused: 'Page 2' },
    ])('$key moves a wide tab past a narrow one', async ({ key, widths, focused }) => {
      useTabsStore.setState({
        tabs: [
          { id: '0', pageStack: [{ pageId: 'P1', title: 'Page 1' }], label: 'Page 1' },
          { id: '1', pageStack: [{ pageId: 'P2', title: 'Page 2' }], label: 'Page 2' },
          { id: '2', pageStack: [{ pageId: 'P3', title: 'Page 3' }], label: 'Page 3' },
        ],
        activeTabIndex: focused === 'Page 1' ? 0 : 1,
      })
      layOutTabs(widths)
      const user = userEvent.setup()
      render(<TabBar />)

      screen.getByRole('tab', { name: focused }).focus()
      await user.keyboard(`[Space][${key}][Space]`)

      expect(useTabsStore.getState().tabs.map((tab) => tab.label)).toEqual([
        'Page 2',
        'Page 1',
        'Page 3',
      ])
    })

    it('Escape puts a picked-up tab back', async () => {
      useTabsStore.setState({
        tabs: [
          { id: '0', pageStack: [{ pageId: 'P1', title: 'Page 1' }], label: 'Page 1' },
          { id: '1', pageStack: [{ pageId: 'P2', title: 'Page 2' }], label: 'Page 2' },
        ],
        activeTabIndex: 0,
      })
      layOutTabs()
      const user = userEvent.setup()
      render(<TabBar />)

      const picked = screen.getByRole('tab', { name: /Page 1/ })
      picked.focus()
      await user.keyboard('[Space]')
      // A picked-up tab is still a tab, not a pressed button.
      expect(picked).toHaveAttribute('role', 'tab')
      expect(picked).not.toHaveAttribute('aria-pressed')
      await user.keyboard('[ArrowRight][Escape]')

      expect(useTabsStore.getState().tabs.map((tab) => tab.label)).toEqual(['Page 1', 'Page 2'])
    })
  })

  describe('keyboard navigation', () => {
    function setupThreeTabs(activeTabIndex: number) {
      const tabs = [
        { id: '0', pageStack: [{ pageId: 'P1', title: 'Page 1' }], label: 'Page 1' },
        { id: '1', pageStack: [{ pageId: 'P2', title: 'Page 2' }], label: 'Page 2' },
        { id: '2', pageStack: [{ pageId: 'P3', title: 'Page 3' }], label: 'Page 3' },
      ]
      useNavigationStore.setState({
        currentView: 'page-editor',
      })
      useTabsStore.setState({
        tabs,
        activeTabIndex,
      })
    }

    it('ArrowRight switches to next tab', () => {
      setupThreeTabs(0)
      render(<TabBar />)

      const tabs = screen.getAllByRole('tab')
      fireEvent.keyDown(tabs[0] as HTMLElement, { key: 'ArrowRight' })

      expect(useTabsStore.getState().activeTabIndex).toBe(1)
    })

    it('ArrowLeft switches to previous tab', () => {
      setupThreeTabs(2)
      render(<TabBar />)

      const tabs = screen.getAllByRole('tab')
      fireEvent.keyDown(tabs[2] as HTMLElement, { key: 'ArrowLeft' })

      expect(useTabsStore.getState().activeTabIndex).toBe(1)
    })

    it('ArrowRight wraps from last to first', () => {
      setupThreeTabs(2)
      render(<TabBar />)

      const tabs = screen.getAllByRole('tab')
      fireEvent.keyDown(tabs[2] as HTMLElement, { key: 'ArrowRight' })

      expect(useTabsStore.getState().activeTabIndex).toBe(0)
    })

    it('ArrowLeft wraps from first to last', () => {
      setupThreeTabs(0)
      render(<TabBar />)

      const tabs = screen.getAllByRole('tab')
      fireEvent.keyDown(tabs[0] as HTMLElement, { key: 'ArrowLeft' })

      expect(useTabsStore.getState().activeTabIndex).toBe(2)
    })

    it('Home goes to first tab', () => {
      setupThreeTabs(2)
      render(<TabBar />)

      const tabs = screen.getAllByRole('tab')
      fireEvent.keyDown(tabs[2] as HTMLElement, { key: 'Home' })

      expect(useTabsStore.getState().activeTabIndex).toBe(0)
    })

    it('End goes to last tab', () => {
      setupThreeTabs(0)
      render(<TabBar />)

      const tabs = screen.getAllByRole('tab')
      fireEvent.keyDown(tabs[0] as HTMLElement, { key: 'End' })

      expect(useTabsStore.getState().activeTabIndex).toBe(2)
    })
  })

  // The strip's own scrolling is measured in e2e/tab-switcher.spec.ts.
  describe('scrolling to the active tab', () => {
    it('scrolls to a tab when it becomes the active one, not when it only moves along', () => {
      const scrollIntoView = vi.spyOn(Element.prototype, 'scrollIntoView')
      onTestFinished(() => scrollIntoView.mockRestore())
      useTabsStore.setState({
        tabs: ['One', 'Two', 'Three', 'Four'].map((label, i) => ({
          id: String(i),
          pageStack: [{ pageId: label, title: label }],
          label,
        })),
        activeTabIndex: 2,
      })
      render(<TabBar />)
      expect(scrollIntoView.mock.contexts).toEqual([screen.getByRole('tab', { name: 'Three' })])

      act(() => useTabsStore.getState().switchTab(3))
      expect(scrollIntoView.mock.contexts.slice(1)).toEqual([
        screen.getByRole('tab', { name: 'Four' }),
      ])

      // Closing a tab to its left shifts its index; the strip stays where it was.
      act(() => useTabsStore.getState().closeTab(0))
      expect(screen.getByRole('tab', { name: 'Four' })).toHaveAttribute('aria-selected', 'true')
      // `nearest` on both axes: a tab in view, and the page around the strip, stay put.
      const nearest = [{ block: 'nearest', inline: 'nearest' }]
      expect(scrollIntoView.mock.calls).toEqual([nearest, nearest])
    })
  })

  // ---------------------------------------------------------------------------
  // a11y
  // ---------------------------------------------------------------------------
  describe('accessibility', () => {
    it('has no a11y violations with multiple tabs', async () => {
      useNavigationStore.setState({
        currentView: 'page-editor',
      })
      useTabsStore.setState({
        tabs: [
          { id: '0', pageStack: [{ pageId: 'P1', title: 'Page 1' }], label: 'Page 1' },
          { id: '1', pageStack: [{ pageId: 'P2', title: 'Page 2' }], label: 'Page 2' },
        ],
        activeTabIndex: 0,
      })

      const { container } = render(<TabBar />)

      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })

    it('has tablist role on the container', () => {
      useNavigationStore.setState({
        currentView: 'page-editor',
      })
      useTabsStore.setState({
        tabs: [
          { id: '0', pageStack: [{ pageId: 'P1', title: 'Page 1' }], label: 'Page 1' },
          { id: '1', pageStack: [{ pageId: 'P2', title: 'Page 2' }], label: 'Page 2' },
        ],
        activeTabIndex: 0,
      })

      render(<TabBar />)

      expect(screen.getByRole('tablist')).toBeInTheDocument()
    })

    it('has tab role on each tab element', () => {
      useNavigationStore.setState({
        currentView: 'page-editor',
      })
      useTabsStore.setState({
        tabs: [
          { id: '0', pageStack: [{ pageId: 'P1', title: 'Page 1' }], label: 'Page 1' },
          { id: '1', pageStack: [{ pageId: 'P2', title: 'Page 2' }], label: 'Page 2' },
        ],
        activeTabIndex: 0,
      })

      render(<TabBar />)

      const tabs = screen.getAllByRole('tab')
      expect(tabs).toHaveLength(2)
    })

    it('close icons are present in each tab', () => {
      useNavigationStore.setState({
        currentView: 'page-editor',
      })
      useTabsStore.setState({
        tabs: [
          { id: '0', pageStack: [{ pageId: 'P1', title: 'Page 1' }], label: 'Page 1' },
          { id: '1', pageStack: [{ pageId: 'P2', title: 'Page 2' }], label: 'Page 2' },
        ],
        activeTabIndex: 0,
      })

      const { container } = render(<TabBar />)

      const closeIcons = container.querySelectorAll('[data-tab-close]')
      expect(closeIcons).toHaveLength(2)
    })

    // Horizontal ScrollArea replaces bare overflow-x-auto
    it('renders inside a horizontal ScrollArea', () => {
      useNavigationStore.setState({
        currentView: 'page-editor',
      })
      useTabsStore.setState({
        tabs: [
          { id: '0', pageStack: [{ pageId: 'P1', title: 'Page 1' }], label: 'Page 1' },
          { id: '1', pageStack: [{ pageId: 'P2', title: 'Page 2' }], label: 'Page 2' },
        ],
        activeTabIndex: 0,
      })

      const { container } = render(<TabBar />)

      // Outer wrapper is a ScrollArea (Radix Root) with its viewport.
      const scrollArea = container.querySelector('[data-slot="scroll-area"]')
      expect(scrollArea).toBeInTheDocument()
      const viewport = container.querySelector('[data-slot="scroll-area-viewport"]')
      expect(viewport).toBeInTheDocument()

      // The tablist is inside the viewport.
      const tablist = screen.getByRole('tablist')
      expect(viewport).toContainElement(tablist)

      // No bare overflow-x-auto class anywhere.
      const anyOverflowX = container.querySelector('.overflow-x-auto')
      expect(anyOverflowX).toBeNull()
    })
  })

  // ---------------------------------------------------------------------------
  // Responsive layout
  // ---------------------------------------------------------------------------
  describe(' responsive layout', () => {
    function setupThreeTabs() {
      useNavigationStore.setState({
        currentView: 'page-editor',
      })
      useTabsStore.setState({
        tabs: [
          { id: '0', pageStack: [{ pageId: 'P1', title: 'Page 1' }], label: 'Page 1' },
          { id: '1', pageStack: [{ pageId: 'P2', title: 'Page 2' }], label: 'Page 2' },
          { id: '2', pageStack: [{ pageId: 'P3', title: 'Page 3' }], label: 'Page 3' },
        ],
        activeTabIndex: 0,
      })
    }

    it('tablist has min-w-0 so it can shrink inside the horizontal ScrollArea', () => {
      setupThreeTabs()
      render(<TabBar />)

      const tablist = screen.getByRole('tablist')
      expect(tablist).toHaveClass('min-w-0')
    })

    it('each tab uses a responsive max-width (120px mobile → 200px md+)', () => {
      setupThreeTabs()
      render(<TabBar />)

      const tabs = screen.getAllByRole('tab')
      expect(tabs.length).toBeGreaterThanOrEqual(3)
      for (const tab of tabs) {
        expect(tab).toHaveClass('max-w-[120px]')
        expect(tab).toHaveClass('md:max-w-[200px]')
        // truncate behaviour must be preserved so long titles stay on one line.
        expect(tab).toHaveClass('truncate')
      }
    })
  })

  // ---------------------------------------------------------------------------
  // Shell-level hoist
  // ---------------------------------------------------------------------------
  describe(' shell-level hoist', () => {
    function setupThreeTabs(currentView: 'page-editor' | 'journal' | 'pages' = 'page-editor') {
      useNavigationStore.setState({
        currentView,
      })
      useTabsStore.setState({
        tabs: [
          { id: '0', pageStack: [{ pageId: 'P1', title: 'Page 1' }], label: 'Page 1' },
          { id: '1', pageStack: [{ pageId: 'P2', title: 'Page 2' }], label: 'Page 2' },
          { id: '2', pageStack: [{ pageId: 'P3', title: 'Page 3' }], label: 'Page 3' },
        ],
        activeTabIndex: 0,
      })
    }

    it('renders when tabs.length > 1 regardless of currentView (journal)', () => {
      setupThreeTabs('journal')
      render(<TabBar />)

      expect(screen.getByRole('tablist')).toBeInTheDocument()
    })

    it('renders when tabs.length > 1 regardless of currentView (pages)', () => {
      setupThreeTabs('pages')
      render(<TabBar />)

      expect(screen.getByRole('tablist')).toBeInTheDocument()
    })

    it('shows a tab opened in the background before any page was, and not the empty one', async () => {
      const user = userEvent.setup()
      useNavigationStore.setState({ currentView: 'journal' })
      const { rerender } = render(<TabBar />)
      act(() => {
        useTabsStore.getState().openInBackgroundTab('P1', 'Page 1')
        useTabsStore.getState().openInBackgroundTab('P2', 'Page 2')
      })
      rerender(<TabBar />)

      const tabs = screen.getAllByRole('tab')
      expect(tabs.map((tab) => tab.textContent)).toEqual(['Page 1', 'Page 2'])
      expect(tabs.map((tab) => tab.tabIndex)).toEqual([0, -1])
      expect(tabs.map((tab) => tab.getAttribute('aria-selected'))).toEqual(['false', 'false'])

      await user.click(screen.getByRole('tab', { name: 'Page 2' }))
      expect(useNavigationStore.getState().currentView).toBe('page-editor')
      expect(screen.getByRole('tab', { selected: true })).toHaveTextContent('Page 2')
      expect(screen.getAllByRole('tab')).toHaveLength(2)
    })

    it('single-tab autohide still applies in a non-editor view', () => {
      useNavigationStore.setState({
        currentView: 'journal',
      })
      useTabsStore.setState({
        tabs: [{ id: '0', pageStack: [{ pageId: 'P1', title: 'Page 1' }], label: 'Page 1' }],
        activeTabIndex: 0,
      })
      render(<TabBar />)

      expect(screen.queryByRole('tablist')).toBeNull()
    })

    // A narrow mouse window keeps its tabs; a touch phone navigates without them.
    it.each([true, false])('at phone width, hides the bar only on touch (touch: %s)', (touch) => {
      mockedUseIsMobile.mockReturnValue(true)
      mockedUseIsTouch.mockReturnValue(touch)
      useNavigationStore.setState({
        currentView: 'page-editor',
      })
      useTabsStore.setState({
        tabs: Array.from({ length: 5 }, (_, i) => ({
          id: String(i),
          pageStack: [{ pageId: `P${i}`, title: `Page ${i}` }],
          label: `Page ${i}`,
        })),
        activeTabIndex: 0,
      })

      render(<TabBar />)

      expect(screen.queryByRole('tablist') === null).toBe(touch)
    })

    // The tab covers the strip's hairline with the page background, and its
    // one border is the square-cornered top bar.
    const ATTACHED = ['bg-background', '-mb-px', 'border-t-2', 'border-t-tab-indicator']

    it('active tab is attached to the content with ink text while currentView === "page-editor"', () => {
      setupThreeTabs('page-editor')
      render(<TabBar />)

      const [active, inactive] = screen.getAllByRole('tab') as HTMLElement[]
      expect(screen.getByRole('tablist')).toHaveClass('border-b', 'border-border')
      expect(active).toHaveClass(...ATTACHED, 'text-foreground', 'font-medium')
      expect(active?.className).not.toMatch(/\brounded|\bborder(-[xyblr])?(-\d)?(?=\s|$)|shadow/)
      expect(inactive).toHaveClass('border-t-transparent', 'text-muted-foreground')
      expect(inactive).not.toHaveClass('bg-background')
    })

    it('active tab lies on the strip, in ink after a dot, while currentView !== "page-editor"', async () => {
      setupThreeTabs('journal')
      const { container } = render(<TabBar />)

      const [active, inactive] = screen.getAllByRole('tab') as HTMLElement[]
      expect(active).toHaveAttribute('aria-selected', 'true')
      expect(active).toHaveClass('border-t-transparent', 'text-foreground', 'before:size-1')
      expect(active).not.toHaveClass('bg-background', 'font-medium')
      expect(inactive).not.toHaveClass('before:size-1')
      expect(await axe(container)).toHaveNoViolations()
    })

    it('clicking a non-active tab from a non-editor view switches tab and flips to page-editor', async () => {
      setupThreeTabs('journal')
      const user = userEvent.setup()
      render(<TabBar />)

      await user.click(screen.getByText('Page 2'))

      const state = useNavigationStore.getState()
      expect(useTabsStore.getState().activeTabIndex).toBe(1)
      expect(state.currentView).toBe('page-editor')
    })
  })

  // ---------------------------------------------------------------------------
  // Tab switcher
  // ---------------------------------------------------------------------------
  describe('tab switcher', () => {
    function setupTabs(labels: string[], activeTabIndex = 0) {
      useNavigationStore.setState({ currentView: 'page-editor' })
      useTabsStore.setState({
        tabs: labels.map((label, i) => ({
          id: String(i),
          pageStack: [{ pageId: `P${i}`, title: label }],
          label,
        })),
        activeTabIndex,
      })
    }

    async function openSwitcher(user: ReturnType<typeof userEvent.setup>) {
      await user.click(screen.getByRole('button', { name: t('tabs.switcher') }))
      return screen.findByRole('combobox')
    }

    /** Each option's visible lines: the label, then its parent path when it has one. */
    function optionLabels(): string[] {
      return screen
        .getAllByRole('option')
        .map((o) =>
          [...o.querySelectorAll('[data-slot="truncated-text"]')]
            .map((line) => line.textContent)
            .join(' | '),
        )
    }

    it('renders the caret before the tablist, outside it', () => {
      setupTabs(['Page 1', 'Page 2', 'Page 3'], 1)
      render(<TabBar />)

      const caret = screen.getByRole('button', { name: t('tabs.switcher') })
      const tablist = screen.getByRole('tablist')
      expect(tablist).not.toContainElement(caret)
      expect(caret.compareDocumentPosition(tablist) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    })

    it('opens with focus in the filter and lists every tab', async () => {
      setupTabs(['Page 1', 'Page 2', 'Page 3'], 1)
      const user = userEvent.setup()
      render(<TabBar />)

      const input = await openSwitcher(user)

      await waitFor(() => expect(input).toHaveFocus())
      expect(optionLabels()).toEqual(['Page 1', 'Page 2', 'Page 3'])
    })

    it('opens with the active tab highlighted', async () => {
      setupTabs(['Page 1', 'Page 2', 'Page 3'], 1)
      const user = userEvent.setup()
      render(<TabBar />)

      await openSwitcher(user)
      expect(screen.getByRole('option', { name: /Page 2/ })).toHaveAttribute(
        'aria-selected',
        'true',
      )
      await user.keyboard('{ArrowDown}{Enter}')

      expect(useTabsStore.getState().activeTabIndex).toBe(2)
    })

    it('typing narrows the list by a case-insensitive substring of the label or full path', async () => {
      setupTabs(['Work/Alpha', 'Beta', 'work notes'], 1)
      const user = userEvent.setup()
      render(<TabBar />)

      await openSwitcher(user)
      // `WORK` is only in the hidden namespace of the first tab (shown as
      // "Alpha") and in the third tab's label.
      await user.keyboard('WORK')

      expect(optionLabels()).toEqual(['Alpha | Work', 'work notes'])
    })

    it('shows the parent path of a namespaced tab as visible text under its label', async () => {
      setupTabs(['Work/Projects/Alpha', 'Beta'])
      const user = userEvent.setup()
      render(<TabBar />)

      await openSwitcher(user)

      const option = screen.getByRole('option', { name: /Alpha/ })
      const parent = within(option).getByText('Work / Projects')
      expect(parent).toHaveAttribute('data-slot', 'truncated-text')
      expect(parent).toHaveClass('text-muted-foreground')
      expect(within(option).getByText('Alpha')).toHaveAttribute('data-slot', 'truncated-text')
    })

    it('shows the no-match row when nothing matches', async () => {
      setupTabs(['Page 1', 'Page 2'])
      const user = userEvent.setup()
      render(<TabBar />)

      await openSwitcher(user)
      await user.keyboard('zzz')

      expect(screen.queryAllByRole('option')).toHaveLength(0)
      expect(screen.getByText(t('tabs.switcherNoMatch'))).toBeInTheDocument()
    })

    it('ArrowDown then Enter activates the highlighted match and closes the switcher', async () => {
      setupTabs(['Alpha', 'Beta', 'Gamma'], 0)
      const user = userEvent.setup()
      render(<TabBar />)

      await openSwitcher(user)
      await user.keyboard('a')
      // Matches: Alpha, Beta, Gamma; the first is highlighted.
      await user.keyboard('{ArrowDown}{ArrowDown}{Enter}')

      expect(useTabsStore.getState().activeTabIndex).toBe(2)
      await waitFor(() => expect(screen.queryByRole('combobox')).toBeNull())
    })

    it('clicking a row activates that tab', async () => {
      setupTabs(['Alpha', 'Beta'], 0)
      const user = userEvent.setup()
      render(<TabBar />)

      await openSwitcher(user)
      await user.click(screen.getByRole('option', { name: /Beta/ }))

      expect(useTabsStore.getState().activeTabIndex).toBe(1)
    })

    it('Escape closes the switcher without switching tabs', async () => {
      setupTabs(['Alpha', 'Beta'], 0)
      const user = userEvent.setup()
      render(<TabBar />)

      await openSwitcher(user)
      await user.keyboard('{Escape}')

      await waitFor(() => expect(screen.queryByRole('combobox')).toBeNull())
      expect(useTabsStore.getState().activeTabIndex).toBe(0)
    })

    it("a row's close closes that tab only and keeps the switcher open", async () => {
      setupTabs(['Alpha', 'Beta', 'Gamma'], 0)
      const user = userEvent.setup()
      render(<TabBar />)

      await openSwitcher(user)
      const betaRow = screen.getByRole('option', { name: /Beta/ })
      await user.click(betaRow.querySelector('[data-tab-switcher-close]') as HTMLElement)

      expect(useTabsStore.getState().tabs.map((tab) => tab.label)).toEqual(['Alpha', 'Gamma'])
      expect(useTabsStore.getState().activeTabIndex).toBe(0)
      expect(optionLabels()).toEqual(['Alpha', 'Gamma'])
    })

    it('has no a11y violations while open', async () => {
      setupTabs(['Alpha', 'Beta', 'Gamma'], 1)
      const user = userEvent.setup()
      render(<TabBar />)

      await openSwitcher(user)

      expect(await axe(screen.getByRole('dialog'))).toHaveNoViolations()
    })
  })
})
