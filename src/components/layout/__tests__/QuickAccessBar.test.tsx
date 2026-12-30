/**
 * Tests for QuickAccessBar (Part B; #83 recents-only).
 *
 * One nav element holding the recents scroller (the former destinations
 * cluster was removed in #83 — it duplicated the left sidebar). Coverage:
 *  - Render gate: with recents it renders, except on a touch phone and
 *    while the tab bar is up (more than one tab; S4); no recents → null.
 *  - The page on screen excluded from recents; nothing renders on Settings.
 * Recents zone preserves all behaviour.
 *  - Roving tabindex over the recents (wrap, horizontal-only).
 *  - axe clean.
 */

import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { QuickAccessBar } from '@/components/layout/QuickAccessBar'
import { useIsMobile } from '@/hooks/useIsMobile'
import { useIsTouch } from '@/hooks/useIsTouch'
import { useNavigationStore } from '@/stores/navigation'
import { useRecentPagesStore } from '@/stores/recent-pages'
import { useTabsStore } from '@/stores/tabs'

vi.mock('@/hooks/useIsMobile', () => ({
  useIsMobile: vi.fn(() => false),
}))

vi.mock('@/hooks/useIsTouch', () => ({
  useIsTouch: vi.fn(() => false),
}))

const mockedUseIsMobile = vi.mocked(useIsMobile)
const mockedUseIsTouch = vi.mocked(useIsTouch)

function seedTab(pageId: string, title: string) {
  useNavigationStore.setState({
    currentView: 'page-editor',
    selectedBlockId: null,
  })
  useTabsStore.setState({
    tabs: [{ id: '0', pageStack: [{ pageId, title }], label: title }],
    activeTabIndex: 0,
  })
}

function clearActiveTab() {
  useNavigationStore.setState({
    currentView: 'journal',
    selectedBlockId: null,
  })
  useTabsStore.setState({
    tabs: [{ id: '0', pageStack: [], label: '' }],
    activeTabIndex: 0,
  })
}

/** Helper: scope a query to the recents scroller viewport. */
function getRecentsZone(): HTMLElement {
  const bar = screen.getByTestId('quick-access-bar')
  const viewport = bar.querySelector('[data-slot="scroll-area-viewport"]')
  if (!viewport) throw new Error('no recents scroll-area viewport')
  return viewport as HTMLElement
}

beforeEach(() => {
  vi.clearAllMocks()
  mockedUseIsMobile.mockReturnValue(false)
  mockedUseIsTouch.mockReturnValue(false)
  useRecentPagesStore.setState({ recentPages: [], recentPagesBySpace: {} })
  clearActiveTab()
  localStorage.clear()
})

describe('QuickAccessBar', () => {
  // ---------------------------------------------------------------------------
  // Render gate (recents-only)
  // ---------------------------------------------------------------------------

  describe('render gate', () => {
    it('renders on desktop when there are recents', () => {
      useRecentPagesStore.getState().recordVisit({ pageId: 'A', title: 'Alpha' })
      render(<QuickAccessBar />)
      expect(screen.getByTestId('quick-access-bar')).toBeInTheDocument()
    })

    it('names a journal day as the rest of the app does', () => {
      useRecentPagesStore.getState().recordVisit({ pageId: 'D', title: '2026-11-04' })
      render(<QuickAccessBar />)
      expect(screen.getByRole('button', { name: 'Wed, Nov 4, 2026' })).toBeInTheDocument()
    })

    it('names it whole in a date format with slashes', () => {
      localStorage.setItem('journal-date-format', 'dd/MM/yyyy')
      useRecentPagesStore.getState().recordVisit({ pageId: 'D', title: '2026-11-04' })
      render(<QuickAccessBar />)
      expect(screen.getByRole('button', { name: '04/11/2026' })).toBeInTheDocument()
    })

    it('returns null on desktop when there are no recents', () => {
      render(<QuickAccessBar />)
      expect(screen.queryByTestId('quick-access-bar')).toBeNull()
    })

    // A narrow mouse window keeps its tab bar and its strip; only a touch phone loses both.
    it('renders in a narrow mouse window when there are recents', () => {
      mockedUseIsMobile.mockReturnValue(true)
      useRecentPagesStore.getState().recordVisit({ pageId: 'A', title: 'Alpha' })
      render(<QuickAccessBar />)
      const bar = screen.getByTestId('quick-access-bar')
      expect(bar).toBeInTheDocument()
      expect(within(bar).getByRole('button', { name: /Alpha/ })).toBeInTheDocument()
    })

    it('renders on a touch tablet (touch, not mobile width)', () => {
      mockedUseIsTouch.mockReturnValue(true)
      useRecentPagesStore.getState().recordVisit({ pageId: 'A', title: 'Alpha' })
      render(<QuickAccessBar />)
      expect(screen.getByTestId('quick-access-bar')).toBeInTheDocument()
    })

    // S4: the palette's recents are the way back to a page on a phone.
    it('returns null on a touch phone even with recents', () => {
      mockedUseIsTouch.mockReturnValue(true)
      mockedUseIsMobile.mockReturnValue(true)
      useRecentPagesStore.getState().recordVisit({ pageId: 'A', title: 'Alpha' })
      render(<QuickAccessBar />)
      expect(screen.queryByTestId('quick-access-bar')).toBeNull()
    })

    // The tab bar shows from the second tab (`TabBar`); its tabs repeat the chips.
    it.each([
      [1, true],
      [2, false],
    ] as const)('with %i tab(s) open, renders the strip: %s', (count, shown) => {
      useRecentPagesStore.getState().recordVisit({ pageId: 'A', title: 'Alpha' })
      useTabsStore.setState({
        tabs: Array.from({ length: count }, (_, i) => ({
          id: String(i),
          pageStack: [],
          label: '',
        })),
        activeTabIndex: 0,
      })
      render(<QuickAccessBar />)
      expect(screen.queryByTestId('quick-access-bar') !== null).toBe(shown)
    })

    it('still returns null on mobile when there are no recents', () => {
      mockedUseIsMobile.mockReturnValue(true)
      render(<QuickAccessBar />)
      expect(screen.queryByTestId('quick-access-bar')).toBeNull()
    })

    // No page opens from inside Settings; on any other view it shows.
    it.each([
      ['settings', false],
      ['journal', true],
    ] as const)('on the %s view, renders the strip: %s', (view, shown) => {
      useRecentPagesStore.getState().recordVisit({ pageId: 'A', title: 'Alpha' })
      useNavigationStore.setState({ currentView: view })
      render(<QuickAccessBar />)
      expect(screen.queryByTestId('quick-access-bar') !== null).toBe(shown)
    })

    it('returns null when the only recent is the currently-open page', () => {
      useRecentPagesStore.getState().recordVisit({ pageId: 'B', title: 'Bravo' })
      seedTab('B', 'Bravo')
      render(<QuickAccessBar />)
      expect(screen.queryByTestId('quick-access-bar')).toBeNull()
    })

    it('excludes the currently-open page from the recents zone', () => {
      const { recordVisit } = useRecentPagesStore.getState()
      recordVisit({ pageId: 'A', title: 'Alpha' })
      recordVisit({ pageId: 'B', title: 'Bravo' })
      recordVisit({ pageId: 'C', title: 'Charlie' })

      seedTab('B', 'Bravo')

      render(<QuickAccessBar />)

      const recents = getRecentsZone()
      const chips = within(recents).getAllByRole('button')
      const labels = chips.map((c) => c.textContent)
      expect(labels).toContain('Alpha')
      expect(labels).toContain('Charlie')
      expect(labels).not.toContain('Bravo')
    })

    it.each(['journal', 'pages'] as const)('lists the page just left on the %s view', (view) => {
      useRecentPagesStore.getState().recordVisit({ pageId: 'B', title: 'Bravo' })
      seedTab('B', 'Bravo')
      useNavigationStore.setState({ currentView: view })

      render(<QuickAccessBar />)

      expect(within(getRecentsZone()).getByRole('button', { name: 'Bravo' })).toBeInTheDocument()
    })
  })

  // ---------------------------------------------------------------------------
  // Recents zone — preserved behaviour
  // ---------------------------------------------------------------------------

  describe('recents zone (preserved behaviour)', () => {
    it('renders all retained pages as chips', () => {
      const { recordVisit } = useRecentPagesStore.getState()
      recordVisit({ pageId: 'A', title: 'Alpha' })
      recordVisit({ pageId: 'B', title: 'Bravo' })
      recordVisit({ pageId: 'C', title: 'Charlie' })
      recordVisit({ pageId: 'D', title: 'Delta' })

      render(<QuickAccessBar />)

      const recents = getRecentsZone()
      const chips = within(recents).getAllByRole('button')
      expect(chips).toHaveLength(4)
    })

    it('click navigates to the page', async () => {
      const user = userEvent.setup()
      const navigateSpy = vi.fn()
      useTabsStore.setState({ navigateToPage: navigateSpy })

      useRecentPagesStore.getState().recordVisit({ pageId: 'A', title: 'Alpha' })

      render(<QuickAccessBar />)

      const chip = screen.getByRole('button', { name: 'Alpha' })
      await user.click(chip)

      expect(navigateSpy).toHaveBeenCalledTimes(1)
      expect(navigateSpy).toHaveBeenCalledWith('A', 'Alpha')
    })

    it('ctrl+click opens in a background tab', () => {
      const navigateSpy = vi.fn()
      const openInBackgroundTabSpy = vi.fn()
      useTabsStore.setState({
        navigateToPage: navigateSpy,
        openInBackgroundTab: openInBackgroundTabSpy,
      })

      useRecentPagesStore.getState().recordVisit({ pageId: 'A', title: 'Alpha' })

      render(<QuickAccessBar />)

      const chip = screen.getByRole('button', { name: 'Alpha' })
      fireEvent.click(chip, { ctrlKey: true })

      expect(openInBackgroundTabSpy).toHaveBeenCalledTimes(1)
      expect(openInBackgroundTabSpy).toHaveBeenCalledWith('A', 'Alpha', undefined)
      expect(navigateSpy).not.toHaveBeenCalled()
    })

    it('cmd+click opens in a background tab (macOS)', () => {
      const navigateSpy = vi.fn()
      const openInBackgroundTabSpy = vi.fn()
      useTabsStore.setState({
        navigateToPage: navigateSpy,
        openInBackgroundTab: openInBackgroundTabSpy,
      })

      useRecentPagesStore.getState().recordVisit({ pageId: 'A', title: 'Alpha' })

      render(<QuickAccessBar />)

      const chip = screen.getByRole('button', { name: 'Alpha' })
      fireEvent.click(chip, { metaKey: true })

      expect(openInBackgroundTabSpy).toHaveBeenCalledTimes(1)
      expect(openInBackgroundTabSpy).toHaveBeenCalledWith('A', 'Alpha', undefined)
      expect(navigateSpy).not.toHaveBeenCalled()
    })

    it('middle-click opens in a background tab', () => {
      const navigateSpy = vi.fn()
      const openInBackgroundTabSpy = vi.fn()
      useTabsStore.setState({
        navigateToPage: navigateSpy,
        openInBackgroundTab: openInBackgroundTabSpy,
      })

      useRecentPagesStore.getState().recordVisit({ pageId: 'A', title: 'Alpha' })

      render(<QuickAccessBar />)

      const chip = screen.getByRole('button', { name: 'Alpha' })
      fireEvent(chip, new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 }))

      expect(openInBackgroundTabSpy).toHaveBeenCalledTimes(1)
      expect(openInBackgroundTabSpy).toHaveBeenCalledWith('A', 'Alpha', undefined)
      expect(navigateSpy).not.toHaveBeenCalled()
    })

    it('renders a long title as TruncatedText with the full text', () => {
      const longTitle = 'A very long page title that will likely truncate in the chip'
      useRecentPagesStore.getState().recordVisit({ pageId: 'LONG', title: longTitle })

      render(<QuickAccessBar />)

      const chip = screen.getByRole('button', { name: longTitle })
      expect(within(chip).getByText(longTitle)).toHaveAttribute('data-slot', 'truncated-text')
    })

    it('falls back to "Untitled" when the title is empty', () => {
      useRecentPagesStore.getState().recordVisit({ pageId: 'A', title: '' })

      render(<QuickAccessBar />)

      const chip = screen.getByRole('button', { name: 'Untitled' })
      expect(chip).toHaveTextContent('Untitled')
    })

    it('chips carry the focus-tint class for keyboard discoverability', () => {
      useRecentPagesStore.getState().recordVisit({ pageId: 'A', title: 'Alpha' })

      render(<QuickAccessBar />)

      const chip = screen.getByRole('button', { name: 'Alpha' })
      expect(chip.className).toContain('focus-visible:bg-accent/60')
    })

    it('recent chips render with the recent-page-chip data-slot', () => {
      useRecentPagesStore.getState().recordVisit({ pageId: 'A', title: 'Alpha' })

      render(<QuickAccessBar />)

      const chip = screen.getByRole('button', { name: 'Alpha' })
      expect(chip.getAttribute('data-slot')).toBe('recent-page-chip')
    })
  })

  // ---------------------------------------------------------------------------
  // Keyboard model over the recents
  // ---------------------------------------------------------------------------

  describe('keyboard navigation', () => {
    function seedTwoRecents() {
      const { recordVisit } = useRecentPagesStore.getState()
      // MRU: after seeding A, B the store holds [Bravo, Alpha].
      recordVisit({ pageId: 'A', title: 'Alpha' })
      recordVisit({ pageId: 'B', title: 'Bravo' })
    }

    it('roving tabindex: exactly one chip in the Tab sequence', () => {
      seedTwoRecents()
      render(<QuickAccessBar />)

      const bar = screen.getByTestId('quick-access-bar')
      const allChips = within(bar).getAllByRole('button')
      expect(allChips).toHaveLength(2)

      const focusable = allChips.filter((c) => c.getAttribute('tabindex') === '0')
      const unfocusable = allChips.filter((c) => c.getAttribute('tabindex') === '-1')
      expect(focusable).toHaveLength(1)
      expect(unfocusable).toHaveLength(1)
    })

    it('ArrowRight traverses the recents in order', async () => {
      const user = userEvent.setup()
      seedTwoRecents()
      render(<QuickAccessBar />)

      const bar = screen.getByTestId('quick-access-bar')
      const allChips = within(bar).getAllByRole('button')
      // Order: [Bravo, Alpha] (MRU).
      expect(allChips.map((c) => c.textContent)).toEqual(['Bravo', 'Alpha'])

      await user.tab()
      expect(document.activeElement).toBe(allChips[0]) // Bravo

      await user.keyboard('{ArrowRight}')
      expect(document.activeElement).toBe(allChips[1]) // Alpha
    })

    it('ArrowRight wraps from the last recent back to the first', async () => {
      const user = userEvent.setup()
      seedTwoRecents()
      render(<QuickAccessBar />)

      const bar = screen.getByTestId('quick-access-bar')
      const allChips = within(bar).getAllByRole('button')

      await user.tab()
      await user.keyboard('{ArrowRight}')
      expect(document.activeElement).toBe(allChips[1]) // Alpha (last)

      await user.keyboard('{ArrowRight}')
      expect(document.activeElement).toBe(allChips[0]) // wraps to Bravo
    })

    it('ArrowLeft from the first recent wraps to the last', async () => {
      const user = userEvent.setup()
      seedTwoRecents()
      render(<QuickAccessBar />)

      const bar = screen.getByTestId('quick-access-bar')
      const allChips = within(bar).getAllByRole('button')

      await user.tab()
      expect(document.activeElement).toBe(allChips[0]) // Bravo

      await user.keyboard('{ArrowLeft}')
      expect(document.activeElement).toBe(allChips[1]) // Alpha (last)
    })

    it('Enter on a focused recent calls navigateToPage', async () => {
      const user = userEvent.setup()
      const navigateSpy = vi.fn()
      useTabsStore.setState({ navigateToPage: navigateSpy })

      seedTwoRecents()
      render(<QuickAccessBar />)

      // Focus the first recent (Bravo).
      await user.tab()
      await user.keyboard('{Enter}')

      expect(navigateSpy).toHaveBeenCalledTimes(1)
      expect(navigateSpy).toHaveBeenCalledWith('B', 'Bravo')
    })

    it('Space activates the same as Enter', async () => {
      const user = userEvent.setup()
      const navigateSpy = vi.fn()
      useTabsStore.setState({ navigateToPage: navigateSpy })

      seedTwoRecents()
      render(<QuickAccessBar />)
      await user.tab()
      await user.keyboard(' ')

      expect(navigateSpy).toHaveBeenCalledWith('B', 'Bravo')
    })

    it('ArrowUp / ArrowDown are no-ops (horizontal mode)', async () => {
      const user = userEvent.setup()
      seedTwoRecents()
      render(<QuickAccessBar />)

      const bar = screen.getByTestId('quick-access-bar')
      const allChips = within(bar).getAllByRole('button')

      await user.tab()
      expect(document.activeElement).toBe(allChips[0])

      await user.keyboard('{ArrowDown}')
      expect(document.activeElement).toBe(allChips[0])

      await user.keyboard('{ArrowUp}')
      expect(document.activeElement).toBe(allChips[0])
    })
  })

  // ---------------------------------------------------------------------------
  // Recents single-line / wheel / mask (preserved from)
  // ---------------------------------------------------------------------------

  describe('recents scroller ()', () => {
    function seedFive() {
      const { recordVisit } = useRecentPagesStore.getState()
      recordVisit({ pageId: 'A', title: 'Alpha' })
      recordVisit({ pageId: 'B', title: 'Bravo' })
      recordVisit({ pageId: 'C', title: 'Charlie' })
      recordVisit({ pageId: 'D', title: 'Delta' })
      recordVisit({ pageId: 'E', title: 'Echo' })
    }

    it('renders the recents row inside a horizontal ScrollArea', () => {
      seedFive()
      const { container } = render(<QuickAccessBar />)

      const scrollArea = container.querySelector('[data-slot="scroll-area"]')
      expect(scrollArea).not.toBeNull()

      const viewport = container.querySelector('[data-slot="scroll-area-viewport"]')
      expect(viewport).not.toBeNull()

      // One scroll area, never two.
      expect(container.querySelectorAll('[data-slot="scroll-area"]')).toHaveLength(1)

      // Inner recents row is a single-line flex container.
      const innerRow = viewport?.querySelector('div.flex')
      expect(innerRow?.className).toContain('flex')
      expect(innerRow?.className).not.toContain('flex-wrap')
    })

    it('translates dominant vertical wheel deltas to horizontal scroll', () => {
      seedFive()
      const { container } = render(<QuickAccessBar />)

      const viewport = container.querySelector(
        '[data-slot="scroll-area-viewport"]',
      ) as HTMLDivElement

      Object.defineProperty(viewport, 'scrollWidth', { value: 900 })
      viewport.scrollLeft = 0
      const evt = new WheelEvent('wheel', {
        deltaY: 120,
        deltaX: 0,
        bubbles: true,
        cancelable: true,
      })
      const preventDefaultSpy = vi.spyOn(evt, 'preventDefault')
      fireEvent(viewport, evt)

      expect(viewport.scrollLeft).toBe(120)
      expect(preventDefaultSpy).toHaveBeenCalled()
    })

    it('leaves native horizontal scroll alone when deltaX dominates', () => {
      seedFive()
      const { container } = render(<QuickAccessBar />)

      const viewport = container.querySelector(
        '[data-slot="scroll-area-viewport"]',
      ) as HTMLDivElement

      viewport.scrollLeft = 0
      const evt = new WheelEvent('wheel', {
        deltaY: 0,
        deltaX: 120,
        bubbles: true,
        cancelable: true,
      })
      const preventDefaultSpy = vi.spyOn(evt, 'preventDefault')
      fireEvent(viewport, evt)

      expect(viewport.scrollLeft).toBe(0)
      expect(preventDefaultSpy).not.toHaveBeenCalled()
    })

    it('scrollIntoView fires on the focused chip during arrow traversal', async () => {
      const user = userEvent.setup()
      const scrollSpy = vi.spyOn(Element.prototype, 'scrollIntoView')
      seedFive()

      render(<QuickAccessBar />)

      await user.tab()
      await user.keyboard('{ArrowRight}')

      expect(scrollSpy).toHaveBeenCalled()
      const lastCallArgs = scrollSpy.mock.calls.at(-1)?.[0]
      expect(lastCallArgs).toMatchObject({
        block: 'nearest',
        inline: 'nearest',
        behavior: 'smooth',
      })

      scrollSpy.mockRestore()
    })

    it('honours prefers-reduced-motion → behavior: auto', async () => {
      const user = userEvent.setup()
      const originalMatchMedia = window.matchMedia
      window.matchMedia = vi.fn().mockImplementation((query: string) => ({
        matches: query === '(prefers-reduced-motion: reduce)',
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      })) as typeof window.matchMedia

      const scrollSpy = vi.spyOn(Element.prototype, 'scrollIntoView')
      seedFive()

      render(<QuickAccessBar />)
      await user.tab()
      await user.keyboard('{ArrowRight}')

      expect(scrollSpy).toHaveBeenCalled()
      const lastCallArgs = scrollSpy.mock.calls.at(-1)?.[0]
      expect(lastCallArgs).toMatchObject({
        block: 'nearest',
        inline: 'nearest',
        behavior: 'auto',
      })

      scrollSpy.mockRestore()
      window.matchMedia = originalMatchMedia
    })

    it('does not apply mask-image when there is no overflow', async () => {
      const { recordVisit } = useRecentPagesStore.getState()
      for (let i = 0; i < 20; i++) {
        recordVisit({ pageId: `P${i}`, title: `Page ${i}` })
      }

      class FiringRO {
        cb: ResizeObserverCallback
        constructor(cb: ResizeObserverCallback) {
          this.cb = cb
        }
        observe(target: Element): void {
          queueMicrotask(() => {
            this.cb(
              [{ target } as unknown as ResizeObserverEntry],
              this as unknown as ResizeObserver,
            )
          })
        }
        unobserve(): void {}
        disconnect(): void {}
      }
      vi.stubGlobal('ResizeObserver', FiringRO)

      const origScrollWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollWidth')
      const origClientWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth')
      Object.defineProperty(HTMLElement.prototype, 'scrollWidth', {
        get() {
          if (this.getAttribute('data-slot') === 'scroll-area-viewport') return 100
          return origScrollWidth?.get?.call(this) ?? 0
        },
        configurable: true,
      })
      Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
        get() {
          if (this.getAttribute('data-slot') === 'scroll-area-viewport') return 200
          return origClientWidth?.get?.call(this) ?? 0
        },
        configurable: true,
      })

      try {
        render(<QuickAccessBar />)
        const bar = screen.getByTestId('quick-access-bar')
        const viewport = bar.querySelector('[data-slot="scroll-area-viewport"]') as HTMLElement
        await waitFor(() => {
          expect(viewport.style.maskImage ?? '').toBe('')
        })
      } finally {
        if (origScrollWidth)
          Object.defineProperty(HTMLElement.prototype, 'scrollWidth', origScrollWidth)
        else Reflect.deleteProperty(HTMLElement.prototype, 'scrollWidth')
        if (origClientWidth)
          Object.defineProperty(HTMLElement.prototype, 'clientWidth', origClientWidth)
      }
    })

    it('applies mask-image when viewport overflows', async () => {
      const { recordVisit } = useRecentPagesStore.getState()
      for (let i = 0; i < 20; i++) {
        recordVisit({ pageId: `P${i}`, title: `Page ${i}` })
      }

      class FiringRO {
        cb: ResizeObserverCallback
        constructor(cb: ResizeObserverCallback) {
          this.cb = cb
        }
        observe(target: Element): void {
          queueMicrotask(() => {
            this.cb(
              [{ target } as unknown as ResizeObserverEntry],
              this as unknown as ResizeObserver,
            )
          })
        }
        unobserve(): void {}
        disconnect(): void {}
      }
      vi.stubGlobal('ResizeObserver', FiringRO)

      const origScrollWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollWidth')
      const origClientWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth')
      Object.defineProperty(HTMLElement.prototype, 'scrollWidth', {
        get() {
          if (this.getAttribute('data-slot') === 'scroll-area-viewport') return 400
          return origScrollWidth?.get?.call(this) ?? 0
        },
        configurable: true,
      })
      Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
        get() {
          if (this.getAttribute('data-slot') === 'scroll-area-viewport') return 200
          return origClientWidth?.get?.call(this) ?? 0
        },
        configurable: true,
      })

      try {
        render(<QuickAccessBar />)
        const bar = screen.getByTestId('quick-access-bar')
        const viewport = bar.querySelector('[data-slot="scroll-area-viewport"]') as HTMLElement
        await waitFor(() => {
          expect(viewport.style.maskImage).toBe('linear-gradient(to right, black 90%, transparent)')
        })
      } finally {
        if (origScrollWidth)
          Object.defineProperty(HTMLElement.prototype, 'scrollWidth', origScrollWidth)
        else Reflect.deleteProperty(HTMLElement.prototype, 'scrollWidth')
        if (origClientWidth)
          Object.defineProperty(HTMLElement.prototype, 'clientWidth', origClientWidth)
      }
    })
  })

  // ---------------------------------------------------------------------------
  // a11y audit
  // ---------------------------------------------------------------------------

  describe('a11y', () => {
    it('has no axe violations when recents render', async () => {
      const { recordVisit } = useRecentPagesStore.getState()
      recordVisit({ pageId: 'A', title: 'Alpha' })
      recordVisit({ pageId: 'B', title: 'Bravo' })

      const { container } = render(<QuickAccessBar />)

      await waitFor(
        async () => {
          const results = await axe(container)
          expect(results).toHaveNoViolations()
        },
        { timeout: 5000 },
      )
    })
  })
})
