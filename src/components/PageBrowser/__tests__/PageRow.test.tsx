/**
 * PageRow tests.
 *
 * Verifies the row primitive renders, fires its primitive callbacks on
 * user interaction, and suppresses zero link / block counts per the design.
 */

import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { staticViewport } from '@/__tests__/helpers/viewport-observer-mocks'
import { formatRelativeShort, PageRow } from '@/components/PageBrowser/PageRow'
import { useIsMobile } from '@/hooks/useIsMobile'
import { useIsTouch } from '@/hooks/useIsTouch'
import { formatTimestamp } from '@/lib/format'
import { i18n, t } from '@/lib/i18n'
import { PAGE_PREFETCH_DWELL_MS, prefetchPageSubtree } from '@/lib/prefetch-page-subtree'
import { useNavigationStore } from '@/stores/navigation'
import { useSpaceStore } from '@/stores/space'
import { useTabsStore } from '@/stores/tabs'

vi.mock('@/hooks/useIsMobile', () => ({ useIsMobile: vi.fn(() => false) }))
vi.mock('@/hooks/useIsTouch', () => ({ useIsTouch: vi.fn(() => false) }))

type RequiredProps = React.ComponentProps<typeof PageRow>

vi.mock('@/lib/prefetch-page-subtree', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  prefetchPageSubtree: vi.fn(),
}))

function baseProps(overrides: Partial<RequiredProps> = {}): RequiredProps {
  return {
    pageId: 'page-1',
    rowId: 'page-row-page-1',
    name: undefined,
    depth: 0,
    expanded: undefined,
    folderCount: undefined,
    foldDisabled: false,
    title: 'Project Alpha',
    filterText: '',
    virtualRowIndex: 0,
    virtualRowStart: 0,
    measureElement: undefined,
    pageIndex: 0,
    focusedIndex: -1,
    starred: false,
    showAliasBadge: false,
    duplicateTitle: false,
    lastModifiedAt: Date.now() - 3 * 24 * 60 * 60 * 1000, // 3 days ago (epoch-ms)
    inboundLinkCount: 5,
    childBlockCount: 12,
    sortedByCreation: false,
    multiSelected: false,
    selectionActive: false,
    onToggleMultiSelect: vi.fn(),
    onSelect: vi.fn(),
    onToggleStar: vi.fn(),
    onToggleFolder: vi.fn(),
    menuItems: () => [],
    viewport: staticViewport(),
    ...overrides,
  }
}

// React import needed for the `React.ComponentProps` type usage below.
import type * as React from 'react'

describe('PageRow', () => {
  it('renders the title', () => {
    render(<PageRow {...baseProps()} />)
    expect(screen.getByText('Project Alpha')).toBeInTheDocument()
  })

  it('cuts a long title, keeping its full text for the hover when cut (#6895)', () => {
    render(<PageRow {...baseProps()} />)
    expect(
      screen.getByText('Project Alpha').closest('[data-slot="truncated-text"]'),
    ).toHaveAttribute('data-page-title', 'Project Alpha')
  })

  it('falls back to the localised "Untitled" when title is null', () => {
    render(<PageRow {...baseProps({ title: null })} />)
    expect(screen.getByText('Untitled')).toBeInTheDocument()
  })

  it('carries the id the grid points at', () => {
    const { container } = render(<PageRow {...baseProps({ rowId: 'page-row-abc' })} />)
    expect(container.querySelector('#page-row-abc')).not.toBeNull()
  })

  it('stands where the list places it, over its whole width', () => {
    render(<PageRow {...baseProps({ virtualRowStart: 88 })} />)
    expect(screen.getByRole('row')).toHaveStyle({
      position: 'absolute',
      top: '0px',
      left: '0px',
      width: '100%',
      transform: 'translateY(88px)',
    })
  })

  // SVG icons, not text glyphs a system may draw as colour emoji.
  it('shows the link and block counts with an SVG icon each when counts > 0', () => {
    const { container } = render(
      <PageRow {...baseProps({ inboundLinkCount: 5, childBlockCount: 12 })} />,
    )
    const inbound = container.querySelector('[data-metadata-inbound] [aria-hidden="true"]')
    const children = container.querySelector('[data-metadata-children] [aria-hidden="true"]')
    expect(inbound).toHaveTextContent(/^5$/u)
    expect(inbound?.querySelector('svg')).not.toBeNull()
    expect(children).toHaveTextContent(/^12$/u)
    expect(children?.querySelector('svg')).not.toBeNull()
  })

  it('suppresses zero link and block counts', () => {
    const { container } = render(
      <PageRow {...baseProps({ inboundLinkCount: 0, childBlockCount: 0 })} />,
    )
    expect(container.querySelector('[data-metadata-inbound]')).toBeNull()
    expect(container.querySelector('[data-metadata-children]')).toBeNull()
  })

  // The title starts at the row's content edge: the checkbox and
  // the bookmark sit after it, and no page icon leads it.
  it('starts the row with the title, its checkbox and bookmark after it', () => {
    const { container } = render(<PageRow {...baseProps()} />)
    const cells = container.querySelectorAll('[role="gridcell"]')
    const title = screen.getByText('Project Alpha')
    expect(cells[0]).toContainElement(title)
    expect(cells[0]?.querySelector('svg')).toBe(cells[0]?.querySelector('[data-page-metadata] svg'))
    for (const control of [
      screen.getByRole('checkbox'),
      screen.getByRole('button', { name: /bookmark page/i }),
    ]) {
      expect(title.compareDocumentPosition(control)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
    }
  })

  it('keeps a slot for each metadata column, whether or not it has a count', () => {
    const slots = (props: Partial<RequiredProps>) => {
      const { container, unmount } = render(<PageRow {...baseProps(props)} />)
      const count = container.querySelector('[data-page-metadata]')?.children.length
      unmount()
      return count
    }
    expect(slots({ inboundLinkCount: 0, childBlockCount: 0 })).toBe(3)
    expect(slots({ inboundLinkCount: 5, childBlockCount: 12 })).toBe(3)
  })

  it.each([
    ['[data-metadata-inbound]', '5 incoming links'],
    ['[data-metadata-children]', '12 child blocks'],
    ['[data-metadata-relative]', 'Last modified 3 days ago'],
  ])('names the %s value in a tooltip', async (selector, label) => {
    const user = userEvent.setup()
    const { container } = render(<PageRow {...baseProps()} />)
    await user.hover(container.querySelector(selector) as HTMLElement)
    expect(await screen.findByRole('tooltip')).toHaveTextContent(label)
  })

  it('star toggle fires onToggleStar with the page id', async () => {
    const onToggleStar = vi.fn()
    const user = userEvent.setup()
    render(<PageRow {...baseProps({ pageId: 'page-7', onToggleStar })} />)
    await user.click(screen.getByRole('button', { name: /bookmark page/i }))
    expect(onToggleStar).toHaveBeenCalledWith('page-7')
  })

  // Item #2281 — the star toggle must carry the 44px `touch-target` hit-area on
  // coarse pointers and no longer be
  // hard-sized to h-6 w-6 (24px), which was sub-WCAG on touch.
  it('star toggle has the 44px touch-target hit-area', () => {
    render(<PageRow {...baseProps()} />)
    const star = screen.getByRole('button', { name: /bookmark page/i })
    expect(star.className).toContain('touch-target')
    expect(star.className).not.toContain('h-6 w-6')
  })

  it('starred=true reflects via the data-starred attribute', () => {
    const { container } = render(<PageRow {...baseProps({ starred: true })} />)
    expect(container.querySelector('[data-page-item][data-starred="true"]')).not.toBeNull()
  })

  it('fills the bookmark of a bookmarked page only', () => {
    const { rerender } = render(<PageRow {...baseProps({ starred: false })} />)
    const icon = () => screen.getByRole('button', { name: /bookmark/i }).querySelector('svg')
    expect(icon()).toHaveAttribute('fill', 'none')
    rerender(<PageRow {...baseProps({ starred: true })} />)
    expect(icon()).toHaveAttribute('fill', 'currentColor')
  })

  it('click on the title fires onSelect with id + resolved title', async () => {
    const onSelect = vi.fn()
    const user = userEvent.setup()
    render(<PageRow {...baseProps({ pageId: 'p', title: 'Hi', onSelect })} />)
    // The title is wrapped in a <button> that toggles selection.
    const titleButton = screen.getByText('Hi').closest('button[type="button"]') as HTMLButtonElement
    await user.click(titleButton)
    expect(onSelect).toHaveBeenCalledWith('p', 'Hi')
  })

  it.each(['ctrlKey', 'metaKey', 'shiftKey'])(
    'a click on the title with %s held selects the page instead of opening it',
    (modifier) => {
      const onToggleMultiSelect = vi.fn()
      const onSelect = vi.fn()
      render(
        <PageRow {...baseProps({ pageId: 'p', title: 'Hi', onToggleMultiSelect, onSelect })} />,
      )
      fireEvent.click(screen.getByText('Hi'), { [modifier]: true })
      expect(onToggleMultiSelect).toHaveBeenCalledTimes(1)
      expect(onToggleMultiSelect.mock.calls[0]?.[0]).toBe('p')
      expect(onSelect).not.toHaveBeenCalled()
    },
  )

  describe('opening the page in a background tab', () => {
    beforeEach(() => {
      useTabsStore.setState({
        tabs: [{ id: '0', pageStack: [], label: '' }],
        activeTabIndex: 0,
        tabsBySpace: {},
        activeTabIndexBySpace: {},
      })
      useNavigationStore.setState({ currentView: 'pages', selectedBlockId: null })
    })

    function openedTabs() {
      return useTabsStore
        .getState()
        .tabs.slice(1)
        .map((tab) => tab.pageStack)
    }

    it('a middle click on the title opens it behind the Pages view, not in place', async () => {
      const onSelect = vi.fn()
      const user = userEvent.setup()
      render(<PageRow {...baseProps({ pageId: 'p', title: 'Hi', onSelect })} />)

      await user.pointer({ keys: '[MouseMiddle]', target: screen.getByText('Hi') })

      expect(openedTabs()).toEqual([[{ pageId: 'p', title: 'Hi' }]])
      expect(useTabsStore.getState().activeTabIndex).toBe(0)
      expect(useNavigationStore.getState().currentView).toBe('pages')
      expect(onSelect).not.toHaveBeenCalled()
    })

    it('"Open in new tab" in the row title’s context menu does the same', async () => {
      const onSelect = vi.fn()
      const user = userEvent.setup()
      render(<PageRow {...baseProps({ pageId: 'p', title: 'Hi', onSelect })} />)

      await user.pointer({ keys: '[MouseRight]', target: screen.getByText('Hi') })
      await user.click(await screen.findByRole('menuitem', { name: 'Open in new tab' }))

      expect(openedTabs()).toEqual([[{ pageId: 'p', title: 'Hi' }]])
      expect(useNavigationStore.getState().currentView).toBe('pages')
      expect(onSelect).not.toHaveBeenCalled()
    })
  })

  describe('prefetching what a finger scrolls to', () => {
    /** A viewport whose rows go off screen on demand, and that knows which elements it watches. */
    function movingViewport(offscreen: string[]) {
      const gone = new Set(offscreen)
      const heard = new Map<string, Set<() => void>>()
      const watched = new Map<string, HTMLElement | null>()
      const viewport = staticViewport({
        isOffscreen: (id) => gone.has(id),
        subscribe: (id, onChange) => {
          const listeners = heard.get(id) ?? new Set()
          heard.set(id, listeners.add(onChange))
          return () => listeners.delete(onChange)
        },
        createObserveRef: (id) => (el) => watched.set(id, el),
      })
      const move = (id: string, off: boolean) =>
        act(() => {
          if (off) gone.add(id)
          else gone.delete(id)
          for (const onChange of heard.get(id) ?? []) onChange()
        })
      return { viewport, move, watched }
    }
    const dwell = () => {
      act(() => void vi.advanceTimersByTime(PAGE_PREFETCH_DWELL_MS))
    }
    const prefetched = () => vi.mocked(prefetchPageSubtree).mock.calls.map(([, pageId]) => pageId)

    beforeEach(() => {
      vi.useFakeTimers()
      vi.mocked(prefetchPageSubtree).mockClear()
      vi.mocked(useIsTouch).mockReturnValue(true)
      useSpaceStore.setState({ currentSpaceId: 'S1' })
    })
    afterEach(() => {
      vi.useRealTimers()
      vi.mocked(useIsTouch).mockReturnValue(false)
      useSpaceStore.setState({ currentSpaceId: null })
    })

    it('loads a page once its row comes near and stays', () => {
      const { viewport, move } = movingViewport(['row-1'])
      render(<PageRow {...baseProps({ rowId: 'row-1', viewport })} />)
      dwell()
      expect(prefetched()).toEqual([])
      move('row-1', false)
      move('row-1', true)
      dwell()
      expect(prefetched()).toEqual([])
      move('row-1', false)
      dwell()
      expect(prefetched()).toEqual(['page-1'])
    })

    it('follows a row that becomes another one', () => {
      const { viewport, move, watched } = movingViewport(['row-1', 'row-2'])
      const { rerender } = render(<PageRow {...baseProps({ rowId: 'row-1', viewport })} />)
      expect(watched.get('row-1')).toBe(screen.getByRole('row'))
      rerender(<PageRow {...baseProps({ rowId: 'row-2', pageId: 'page-2', viewport })} />)
      expect(watched.get('row-1')).toBeNull()
      expect(watched.get('row-2')).toBe(screen.getByRole('row'))
      move('row-2', false)
      dwell()
      expect(prefetched()).toEqual(['page-2'])
    })
  })

  it('sorted by creation, its age is since the page was made, and says so', () => {
    const pageId = '01ARZ3NDEKTSV4RRFFQ69G5FAV'
    const made = Date.UTC(2016, 6, 30, 23, 54, 10, 259)
    const { container, rerender } = render(
      <PageRow {...baseProps({ pageId, sortedByCreation: true })} />,
    )
    const age = () => container.querySelector('[data-metadata-relative]')
    expect(age()).toHaveTextContent(formatRelativeShort(made))
    expect(age()).toHaveTextContent(t('metadata.created', { date: formatTimestamp(made, 'date') }))
    rerender(<PageRow {...baseProps({ pageId })} />)
    expect(age()).toHaveTextContent(formatRelativeShort(Date.now() - 3 * 86_400_000))
  })

  describe('on a touch phone (#5932)', () => {
    beforeEach(() => {
      vi.mocked(useIsMobile).mockReturnValue(true)
      vi.mocked(useIsTouch).mockReturnValue(true)
    })
    afterEach(() => {
      vi.mocked(useIsMobile).mockReturnValue(false)
      vi.mocked(useIsTouch).mockReturnValue(false)
    })

    it('hides the checkbox until something is selected, and always the bookmark', () => {
      const { rerender } = render(<PageRow {...baseProps()} />)
      const checkboxCell = screen.getByRole('checkbox').closest('[role="gridcell"]')
      const bookmark = screen.getByRole('button', { name: /bookmark page/i })
      expect(checkboxCell).toHaveClass('hidden')
      expect(bookmark.closest('[role="gridcell"]')).toHaveClass('hidden')
      rerender(<PageRow {...baseProps({ selectionActive: true })} />)
      expect(checkboxCell).not.toHaveClass('hidden')
    })

    it('keeps every control on a narrow window without touch, where nothing else can select', () => {
      vi.mocked(useIsTouch).mockReturnValue(false)
      render(<PageRow {...baseProps()} />)
      expect(screen.getByRole('checkbox').closest('[role="gridcell"]')).not.toHaveClass('hidden')
      expect(
        screen.getByRole('button', { name: /bookmark page/i }).closest('[role="gridcell"]'),
      ).not.toHaveClass('hidden')
    })

    it('a hold opens the menu, whose first row selects the page', async () => {
      const onToggleMultiSelect = vi.fn()
      const user = userEvent.setup()
      const bookmark = { icon: null, label: 'Bookmark', onSelect: vi.fn() }
      const { rerender } = render(
        <PageRow
          {...baseProps({ pageId: 'p', onToggleMultiSelect, menuItems: () => [bookmark] })}
        />,
      )
      const hold = async () => {
        fireEvent.contextMenu(screen.getByText('Project Alpha'))
        const sheet = await screen.findByRole('dialog', { name: 'Page actions' })
        return within(sheet)
          .getAllByRole('button')
          .map((row) => row.textContent)
          .filter((label) => label !== 'Close')
      }
      expect(await hold()).toEqual(['Select', 'Bookmark'])
      await user.click(screen.getByRole('button', { name: 'Select' }))
      await waitFor(() =>
        expect(onToggleMultiSelect.mock.calls).toEqual([['p', 'page-row-page-1']]),
      )
      // A ticked row is unticked by a tap.
      rerender(
        <PageRow
          {...baseProps({ pageId: 'p', multiSelected: true, menuItems: () => [bookmark] })}
        />,
      )
      expect(await hold()).toEqual(['Bookmark'])
    })

    it('opens its menu from the star and the checkbox too', async () => {
      vi.mocked(useIsMobile).mockReturnValue(false)
      vi.mocked(useIsTouch).mockReturnValue(false)
      const menuItems = () => [{ icon: null, label: 'Bookmark', onSelect: vi.fn() }]
      for (const role of ['checkbox', 'button'] as const) {
        const { unmount } = render(<PageRow {...baseProps({ pageId: 'p', menuItems })} />)
        fireEvent.contextMenu(screen.getAllByRole(role).at(-1) as HTMLElement)
        expect(await screen.findByRole('menuitem', { name: 'Bookmark' })).toBeInTheDocument()
        unmount()
      }
    })

    it('tells its menu that a page without a title has none', () => {
      const menuItems = vi.fn(() => [])
      render(<PageRow {...baseProps({ pageId: 'p', title: null, menuItems })} />)
      expect(screen.getByText('Untitled')).toBeInTheDocument()
      expect(menuItems).toHaveBeenCalledWith(expect.objectContaining({ id: 'p', title: '' }))
    })

    it('with a mouse, a click opens the page while a selection is on', () => {
      vi.mocked(useIsMobile).mockReturnValue(false)
      vi.mocked(useIsTouch).mockReturnValue(false)
      const onToggleMultiSelect = vi.fn()
      const onSelect = vi.fn()
      const props = { pageId: 'p', title: 'Hi', selectionActive: true }
      render(<PageRow {...baseProps({ ...props, onToggleMultiSelect, onSelect })} />)
      fireEvent.click(screen.getByText('Hi'))
      expect(onSelect.mock.calls).toEqual([['p', 'Hi']])
      expect(onToggleMultiSelect).not.toHaveBeenCalled()
    })

    it.each([
      ['phone', true],
      ['tablet', false],
    ])('while a selection is on, a tap on a %s toggles the row, not opens it', (_, phone) => {
      vi.mocked(useIsMobile).mockReturnValue(phone)
      const onToggleMultiSelect = vi.fn()
      const onSelect = vi.fn()
      render(
        <PageRow
          {...baseProps({
            pageId: 'p',
            title: 'Hi',
            selectionActive: true,
            onToggleMultiSelect,
            onSelect,
          })}
        />,
      )
      fireEvent.click(screen.getByText('Hi'))
      expect(onToggleMultiSelect).toHaveBeenCalledTimes(1)
      expect(onSelect).not.toHaveBeenCalled()
    })
  })

  describe('in a folder', () => {
    it('shows the last part of the title, and opens the page by its whole title', async () => {
      const onSelect = vi.fn()
      const user = userEvent.setup()
      render(
        <PageRow
          {...baseProps({ pageId: 'p', title: 'Work/Plans', name: 'Plans', depth: 1, onSelect })}
        />,
      )
      expect(screen.queryByText('Work/Plans')).toBeNull()
      await user.click(screen.getByText('Plans'))
      expect(onSelect).toHaveBeenCalledWith('p', 'Work/Plans')
    })

    it('starts one step further in per folder', () => {
      const inset = (depth: number) => {
        const { unmount } = render(<PageRow {...baseProps({ depth })} />)
        const title = screen.getByText('Project Alpha').closest('button') as HTMLElement
        const padding = title.style.paddingLeft
        unmount()
        return padding
      }
      expect([0, 1, 2].map(inset)).toEqual(['12px', '28px', '44px'])
    })
  })

  describe('with pages under it', () => {
    it('has its arrow one step further in per folder', () => {
      const inset = (depth: number) => {
        const { unmount } = render(
          <PageRow {...baseProps({ title: 'Work', depth, expanded: true })} />,
        )
        const padding = screen.getByRole('button', { name: 'Pages in Work' }).style.paddingLeft
        unmount()
        return padding
      }
      expect([0, 1, 2].map(inset)).toEqual(['12px', '28px', '44px'])
    })

    it('has an arrow that says whether they show, and folds them', async () => {
      const onToggleFolder = vi.fn()
      const onSelect = vi.fn()
      const user = userEvent.setup()
      const props = baseProps({ title: 'Work', onToggleFolder, onSelect, folderCount: 3 })
      const { rerender } = render(<PageRow {...props} expanded />)
      const arrow = screen.getByRole('button', { name: 'Pages in Work' })
      expect(arrow).toHaveAttribute('aria-expanded', 'true')
      await user.click(arrow)
      expect(onToggleFolder.mock.calls).toEqual([['Work']])
      expect(onSelect).not.toHaveBeenCalled()
      rerender(<PageRow {...props} expanded={false} />)
      expect(arrow).toHaveAttribute('aria-expanded', 'false')
      expect(screen.getByText('3 pages')).toBeInTheDocument()
    })

    it('says so to its menu', () => {
      const menuItems = vi.fn(() => [])
      const page = { id: 'p', title: 'Work', starred: false }
      const props = baseProps({ pageId: 'p', title: 'Work', menuItems })
      const { rerender } = render(<PageRow {...props} expanded />)
      expect(menuItems).toHaveBeenLastCalledWith({ ...page, holdsPages: true })
      rerender(<PageRow {...props} expanded={undefined} />)
      expect(menuItems).toHaveBeenLastCalledWith({ ...page, holdsPages: false })
    })

    it('has no number before it is known', () => {
      render(<PageRow {...baseProps({ expanded: true })} />)
      expect(screen.queryByText(/\d+ pages?$/)).toBeNull()
    })

    it('does not fold while a filter shows every folder', () => {
      render(<PageRow {...baseProps({ title: 'Work', expanded: true, foldDisabled: true })} />)
      expect(screen.getByRole('button', { name: 'Pages in Work' })).toBeDisabled()
    })
  })

  it('alias badge renders only when showAliasBadge=true', () => {
    const { rerender } = render(<PageRow {...baseProps({ showAliasBadge: false })} />)
    expect(document.querySelector('.alias-badge')).toBeNull()
    rerender(<PageRow {...baseProps({ showAliasBadge: true })} />)
    expect(document.querySelector('.alias-badge')).not.toBeNull()
  })

  it('focused row is marked via aria-selected', () => {
    const { container } = render(<PageRow {...baseProps({ pageIndex: 3, focusedIndex: 3 })} />)
    expect(container.querySelector('[aria-selected="true"]')).not.toBeNull()
  })

  it('has no a11y violations', async () => {
    // Wrap in `role="grid"` so the row's `role="row"` satisfies axe's
    // `aria-required-parent` rule (the real PageBrowser viewport
    // applies this role; the row is never rendered standalone).
    const { container } = render(
      <div role="grid" aria-label="pages">
        <PageRow
          {...baseProps({
            inboundLinkCount: 3,
            childBlockCount: 7,
            expanded: true,
            folderCount: 2,
          })}
        />
      </div>,
    )
    await waitFor(async () => {
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  }, 20_000)
})

describe('formatRelativeShort', () => {
  const NOW = Date.parse('2026-05-21T12:00:00Z')

  it('returns empty string for null input', () => {
    expect(formatRelativeShort(null, NOW)).toBe('')
  })

  it('returns empty string for invalid date', () => {
    expect(formatRelativeShort('not-a-date', NOW)).toBe('')
  })

  it('returns "now" for sub-minute deltas', () => {
    expect(formatRelativeShort('2026-05-21T11:59:30Z', NOW)).toBe('now')
  })

  it('returns minutes, hours, days correctly', () => {
    expect(formatRelativeShort('2026-05-21T11:58:00Z', NOW)).toBe('2 min. ago')
    expect(formatRelativeShort('2026-05-21T09:00:00Z', NOW)).toBe('3 hr. ago')
    expect(formatRelativeShort('2026-05-18T12:00:00Z', NOW)).toBe('3 days ago')
  })

  it('returns weeks/months/years for larger deltas', () => {
    expect(formatRelativeShort('2026-05-07T12:00:00Z', NOW)).toBe('2 wk. ago')
    expect(formatRelativeShort('2026-01-01T00:00:00Z', NOW)).toBe('4 mo. ago')
    expect(formatRelativeShort('2023-01-01T00:00:00Z', NOW)).toBe('3 yr. ago')
  })

  it.each([
    ['de', 'vor 3 Tagen', 'vor 4 Monaten'],
    ['fr', 'il y a 3 j', 'il y a 4 m.'],
  ])('writes the age in %s', async (language, days, months) => {
    await i18n.changeLanguage(language)
    try {
      // Its spaces are no-break ones.
      const age = (at: string) => formatRelativeShort(at, NOW).replace(/\s/g, ' ')
      expect(age('2026-05-18T12:00:00Z')).toBe(days)
      expect(age('2026-01-01T00:00:00Z')).toBe(months)
    } finally {
      await i18n.changeLanguage('en')
    }
  })
})
