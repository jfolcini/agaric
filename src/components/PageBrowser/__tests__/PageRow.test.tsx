/**
 * PageRow tests.
 *
 * Verifies the row primitive renders, fires its primitive callbacks on
 * user interaction, and suppresses zero link / block counts per the design.
 */

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { collectFlagTokens, formatRelativeShort, PageRow } from '@/components/PageBrowser/PageRow'
import { useIsMobile } from '@/hooks/useIsMobile'
import { useIsTouch } from '@/hooks/useIsTouch'
import { DEFAULT_LONG_PRESS_DELAY } from '@/hooks/useLongPress'
import type { ViewportObserver } from '@/hooks/useViewportObserver'
import { useNavigationStore } from '@/stores/navigation'
import { useTabsStore } from '@/stores/tabs'

vi.mock('@/hooks/useIsMobile', () => ({ useIsMobile: vi.fn(() => false) }))
vi.mock('@/hooks/useIsTouch', () => ({ useIsTouch: vi.fn(() => false) }))

type RequiredProps = React.ComponentProps<typeof PageRow>

/**
 * No-op `ViewportObserver` stub. `PageRow` reads it only to
 * drive the mobile/no-hover prefetch fallback (per-id `subscribe` +
 * `isOffscreen` via `useSyncExternalStore`, and `createObserveRef` merged
 * into the row's ref); none of that is under test here, so every member
 * is a inert no-op that satisfies the shape.
 */
function makeMockViewport(): ViewportObserver {
  return {
    createObserveRef: () => () => {},
    isOffscreen: () => false,
    getHeight: () => undefined,
    subscribe: () => () => {},
    subscribeWindow: () => () => {},
    getWindowVersion: () => 0,
  }
}

function baseProps(overrides: Partial<RequiredProps> = {}): RequiredProps {
  return {
    pageId: 'page-1',
    title: 'Project Alpha',
    filterText: '',
    virtualRowIndex: 0,
    virtualRowStart: 0,
    measureElement: undefined,
    pageIndex: 0,
    focusedIndex: -1,
    starred: false,
    showAliasBadge: false,
    deleting: false,
    duplicateTitle: false,
    lastModifiedAt: Date.now() - 3 * 24 * 60 * 60 * 1000, // 3 days ago (epoch-ms)
    inboundLinkCount: 5,
    childBlockCount: 12,
    hasTags: false,
    hasTodo: false,
    hasScheduled: false,
    hasDue: false,
    multiSelected: false,
    selectionActive: false,
    onToggleMultiSelect: vi.fn(),
    onSelect: vi.fn(),
    onToggleStar: vi.fn(),
    onDeleteRequest: vi.fn(),
    viewport: makeMockViewport(),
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

  it('renders id="page-row-…" with the page id', () => {
    const { container } = render(<PageRow {...baseProps({ pageId: 'abc' })} />)
    expect(container.querySelector('#page-row-abc')).not.toBeNull()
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

  it('renders only the first property flag', () => {
    const { container } = render(
      <PageRow
        {...baseProps({
          hasTags: false,
          hasTodo: true,
          hasScheduled: true,
          hasDue: true,
        })}
      />,
    )
    const flags = container.querySelectorAll('[data-page-flag]')
    expect(flags).toHaveLength(1)
    expect(flags[0]?.getAttribute('data-page-flag')).toBe('todos')
  })

  // The title starts at the row's content edge: the checkbox and
  // the bookmark sit after it, with delete, and no page icon leads it.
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

  it('puts the flag with the title, out of the metadata column', () => {
    const { container } = render(<PageRow {...baseProps({ hasTags: true })} />)
    const flag = container.querySelector('[data-page-flag="tags"]')
    expect(flag).toHaveTextContent('#tags')
    expect(container.querySelector('[data-page-metadata]')).not.toContainElement(
      flag as HTMLElement,
    )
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
    ['[data-metadata-inbound]', '5 inbound links'],
    ['[data-metadata-children]', '12 child blocks'],
    ['[data-metadata-relative]', 'Last modified 3d'],
  ])('names the %s value in a tooltip', async (selector, label) => {
    const user = userEvent.setup()
    const { container } = render(<PageRow {...baseProps()} />)
    await user.hover(container.querySelector(selector) as HTMLElement)
    expect(await screen.findByRole('tooltip')).toHaveTextContent(label)
  })

  it('renders no flag badges when no flags are set', () => {
    const { container } = render(<PageRow {...baseProps()} />)
    expect(container.querySelector('[data-page-flag]')).toBeNull()
  })

  it('star toggle fires onToggleStar with the page id', async () => {
    const onToggleStar = vi.fn()
    const user = userEvent.setup()
    render(<PageRow {...baseProps({ pageId: 'page-7', onToggleStar })} />)
    await user.click(screen.getByRole('button', { name: /bookmark page/i }))
    expect(onToggleStar).toHaveBeenCalledWith('page-7')
  })

  // Item #2281 — the star toggle must carry the 44px `touch-target` hit-area on
  // coarse pointers (matching its sibling delete button) and no longer be
  // hard-sized to h-6 w-6 (24px), which was sub-WCAG on touch.
  it('star toggle has the 44px touch-target hit-area (matches delete button)', () => {
    render(<PageRow {...baseProps()} />)
    const star = screen.getByRole('button', { name: /bookmark page/i })
    expect(star.className).toContain('touch-target')
    expect(star.className).not.toContain('h-6 w-6')
  })

  it('starred=true reflects via the data-starred attribute', () => {
    const { container } = render(<PageRow {...baseProps({ starred: true })} />)
    expect(container.querySelector('[data-page-item][data-starred="true"]')).not.toBeNull()
  })

  it('delete button fires onDeleteRequest with id + title', async () => {
    const onDeleteRequest = vi.fn()
    const user = userEvent.setup()
    render(<PageRow {...baseProps({ pageId: 'page-9', title: 'Roadmap', onDeleteRequest })} />)
    await user.click(screen.getByRole('button', { name: /delete page/i }))
    expect(onDeleteRequest).toHaveBeenCalledWith({ id: 'page-9', name: 'Roadmap' })
  })

  it('delete button is disabled while deleting=true', () => {
    render(<PageRow {...baseProps({ deleting: true })} />)
    expect(screen.getByRole('button', { name: /delete page/i })).toBeDisabled()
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

  describe('on a touch phone (#5932)', () => {
    beforeEach(() => {
      vi.mocked(useIsMobile).mockReturnValue(true)
      vi.mocked(useIsTouch).mockReturnValue(true)
    })
    afterEach(() => {
      vi.mocked(useIsMobile).mockReturnValue(false)
      vi.mocked(useIsTouch).mockReturnValue(false)
      vi.useRealTimers()
    })

    it('hides the checkbox until something is selected, and always the bookmark and delete', () => {
      const { rerender } = render(<PageRow {...baseProps()} />)
      const checkboxCell = screen.getByRole('checkbox').closest('[role="gridcell"]')
      const bookmark = screen.getByRole('button', { name: /bookmark page/i })
      const trashCell = screen
        .getByRole('button', { name: /delete page/i })
        .closest('[role="gridcell"]')
      expect(checkboxCell).toHaveClass('hidden')
      expect(bookmark.closest('[role="gridcell"]')).toHaveClass('hidden')
      expect(trashCell).toHaveClass('hidden')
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
      expect(
        screen.getByRole('button', { name: /delete page/i }).closest('[role="gridcell"]'),
      ).not.toHaveClass('hidden')
    })

    it('a long press selects the row, and its release makes no click', () => {
      vi.useFakeTimers()
      const onToggleMultiSelect = vi.fn()
      const onSelect = vi.fn()
      render(
        <PageRow {...baseProps({ pageId: 'p', title: 'Hi', onToggleMultiSelect, onSelect })} />,
      )
      const title = screen.getByText('Hi')
      fireEvent.pointerDown(title, { clientX: 10, clientY: 10 })
      act(() => {
        vi.advanceTimersByTime(DEFAULT_LONG_PRESS_DELAY)
      })
      fireEvent.pointerUp(title)
      // `false`: the browser is told to send no click after this touch.
      expect(fireEvent.touchEnd(title)).toBe(false)
      expect(onToggleMultiSelect).toHaveBeenCalledTimes(1)
      expect(onToggleMultiSelect.mock.calls[0]?.[0]).toBe('p')
      expect(onSelect).not.toHaveBeenCalled()
      // The next press is a tap again.
      fireEvent.pointerDown(title, { clientX: 10, clientY: 10 })
      fireEvent.pointerUp(title)
      expect(fireEvent.touchEnd(title)).toBe(true)
    })

    it('a short tap opens the page', () => {
      vi.useFakeTimers()
      const onToggleMultiSelect = vi.fn()
      const onSelect = vi.fn()
      render(
        <PageRow {...baseProps({ pageId: 'p', title: 'Hi', onToggleMultiSelect, onSelect })} />,
      )
      const title = screen.getByText('Hi')
      fireEvent.pointerDown(title, { clientX: 10, clientY: 10 })
      act(() => {
        vi.advanceTimersByTime(DEFAULT_LONG_PRESS_DELAY - 100)
      })
      fireEvent.pointerUp(title)
      fireEvent.click(title)
      expect(onSelect).toHaveBeenCalledWith('p', 'Hi')
      expect(onToggleMultiSelect).not.toHaveBeenCalled()
    })

    it('while a selection is on, a tap toggles the row instead of opening it', () => {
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
            hasTags: true,
            hasDue: true,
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
    expect(formatRelativeShort('2026-05-21T11:58:00Z', NOW)).toBe('2m')
    expect(formatRelativeShort('2026-05-21T09:00:00Z', NOW)).toBe('3h')
    expect(formatRelativeShort('2026-05-18T12:00:00Z', NOW)).toBe('3d')
  })

  it('returns weeks/months/years for larger deltas', () => {
    expect(formatRelativeShort('2026-05-07T12:00:00Z', NOW)).toBe('2w')
    expect(formatRelativeShort('2026-01-01T00:00:00Z', NOW)).toBe('4mo')
    expect(formatRelativeShort('2023-01-01T00:00:00Z', NOW)).toBe('3y')
  })
})

describe('collectFlagTokens', () => {
  it('returns an empty array when no flags are set', () => {
    expect(
      collectFlagTokens({ hasTags: false, hasTodo: false, hasScheduled: false, hasDue: false }),
    ).toEqual([])
  })

  it('preserves a stable order (tags, todos, scheduled, due)', () => {
    expect(
      collectFlagTokens({ hasTags: true, hasTodo: true, hasScheduled: true, hasDue: true }),
    ).toEqual(['tags', 'todos', 'scheduled', 'due'])
  })
})
