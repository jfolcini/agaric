/**
 * Tests for `PageBrowserHeader` (Phase 2 extension).
 *
 * Coverage:
 *   1. All 6 `SortOption` items are reachable via the sort select.
 *   2. `axe(container)` reports no a11y violations.
 *   3. The view buttons open Templates and Advanced query; Graph,
 *      Tags and Trash live in the app sidebar.
 *   4. Search first: the title row holds the title alone, the row
 *      under it search, sort, saved views and New page; search is
 *      the primary focus only with a fine pointer.
 *   5. Phone: one row of search, sort, a ⋮ menu holding saved views
 *      and the view buttons, and New page.
 *
 * Radix Select is globally mocked to a native `<select>` tree in
 * `src/test-setup.ts`, so `userEvent.selectOptions` drives the
 * sort select directly. The trigger's `aria-label` is forwarded onto
 * the native `<select>` by the mock, which gives us a stable handle
 * by accessible name.
 */

import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useEffect } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import {
  PageBrowserHeader,
  type PageBrowserHeaderProps,
} from '@/components/PageBrowser/PageBrowserHeader'
import { usePaneAtLeast } from '@/hooks/usePaneAtLeast'
import { usePhoneLayout } from '@/hooks/usePhoneLayout'
import { PrimaryFocusProvider, usePrimaryFocusRegistry } from '@/hooks/usePrimaryFocus'
import { t } from '@/lib/i18n'
import { type NewPageRequest, OPEN_NEW_PAGE_DIALOG_EVENT } from '@/lib/overlay-events'
import { useNavigationStore } from '@/stores/navigation'

vi.mock('@/hooks/usePhoneLayout', () => ({ usePhoneLayout: vi.fn(() => false) }))
vi.mock('@/hooks/usePaneAtLeast', () => ({ usePaneAtLeast: vi.fn(() => true) }))

function makeProps(overrides: Partial<PageBrowserHeaderProps> = {}): PageBrowserHeaderProps {
  return {
    showSortAndViews: true,
    filterText: '',
    onFilterTextChange: vi.fn(),
    sortOption: 'alphabetical',
    onSortChange: vi.fn(),
    savedViews: [],
    activeSavedView: null,
    changedSavedView: null,
    onSaveViewChanges: vi.fn(),
    onApplySavedView: vi.fn(),
    onDeleteSavedView: vi.fn(),
    onSaveCurrentView: vi.fn(async () => null),
    ...overrides,
  }
}

describe('PageBrowserHeader', () => {
  it('exposes all 6 sort modes in the sort select', () => {
    render(<PageBrowserHeader {...makeProps()} />)

    const sortSelect = screen.getByRole('combobox', {
      name: t('pageBrowser.sortLabel'),
    })
    // The mocked Select renders <option>s as direct children; the test
    // pulls the option values to verify the union is fully surfaced, in order.
    const options = Array.from(sortSelect.querySelectorAll('option')).map((opt) => opt.value)
    expect(options).toEqual([
      'alphabetical',
      'recent',
      'created',
      'recently-modified',
      'most-linked',
      'most-content',
    ])
  })

  it('fires onSortChange when a new sort mode is selected', async () => {
    const onSortChange = vi.fn()
    render(<PageBrowserHeader {...makeProps({ onSortChange })} />)

    const sortSelect = screen.getByRole('combobox', {
      name: t('pageBrowser.sortLabel'),
    })
    await userEvent.selectOptions(sortSelect, 'most-linked')

    expect(onSortChange).toHaveBeenCalledWith('most-linked')
  })

  it('has no axe violations', async () => {
    const { container } = render(<PageBrowserHeader {...makeProps()} />)
    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })

  // ── Count-label branches ──────────────────────
  //
  // The chip pairs a numerator and denominator that must share a basis:
  //  (a) no chips, no text → `countAll`     ("312 pages")
  //  (b) free-text query   → `countFiltered`("23 of 312 matching")
  //  (c) chips, no text    → `countMatching`("312 matching pages")
  //  (·) null total        → no chip at all
  describe('count-label branches', () => {
    it('renders no count chip when totalCount is undefined', () => {
      render(<PageBrowserHeader {...makeProps({ totalCount: undefined })} />)
      expect(screen.queryByTestId('page-browser-count')).not.toBeInTheDocument()
    })

    it('renders the countAll form when no text and no chip filters are active', () => {
      render(
        <PageBrowserHeader
          {...makeProps({
            totalCount: 312,
            hasTextQuery: false,
            hasChipFilters: false,
          })}
        />,
      )
      const chip = screen.getByTestId('page-browser-count')
      expect(chip).toHaveTextContent(t('pageBrowser.countAll', { count: 312 }))
    })

    it('renders the countFiltered form when a free-text query is active', () => {
      render(
        <PageBrowserHeader
          {...makeProps({
            totalCount: 312,
            filteredCount: 23,
            hasTextQuery: true,
            hasChipFilters: false,
          })}
        />,
      )
      const chip = screen.getByTestId('page-browser-count')
      expect(chip).toHaveTextContent(t('pageBrowser.countFiltered', { loaded: 23, total: 312 }))
    })

    it('renders the countMatching form when chips are active without a text query', () => {
      render(
        <PageBrowserHeader
          {...makeProps({
            totalCount: 312,
            filteredCount: 312,
            hasTextQuery: false,
            hasChipFilters: true,
          })}
        />,
      )
      const chip = screen.getByTestId('page-browser-count')
      expect(chip).toHaveTextContent(t('pageBrowser.countMatching', { count: 312 }))
    })

    it('text query takes precedence over chips (countFiltered, not countMatching)', () => {
      // Both axes active: the free-text box is the inner narrowing, so the
      // chip shows "X of Y matching" (the loaded-narrowed numerator) rather
      // than the chip-only single-number form.
      render(
        <PageBrowserHeader
          {...makeProps({
            totalCount: 312,
            filteredCount: 5,
            hasTextQuery: true,
            hasChipFilters: true,
          })}
        />,
      )
      const chip = screen.getByTestId('page-browser-count')
      expect(chip).toHaveTextContent(t('pageBrowser.countFiltered', { loaded: 5, total: 312 }))
      expect(chip).not.toHaveTextContent(t('pageBrowser.countMatching', { count: 312 }))
    })
  })

  // ── search first ──────────────────────────────
  describe('search first', () => {
    it('the title row holds the title alone (#7155 R3)', () => {
      const { container } = render(<PageBrowserHeader {...makeProps()} />)
      const titleRow = container.querySelector('[data-slot="feature-page-header"]') as HTMLElement
      expect(within(titleRow).getByRole('heading', { level: 1 })).toHaveTextContent(
        t('sidebar.pages'),
      )
      expect(within(titleRow).queryByRole('button')).toBeNull()
    })

    it('the first row is search, sort, saved views, then New page, and it wraps', () => {
      const { container } = render(<PageBrowserHeader {...makeProps()} />)
      const firstRow = container.querySelector('.page-browser-header > div') as HTMLElement
      // `flex-wrap` stacks the controls on a narrow viewport instead of overflowing.
      expect(firstRow).toHaveClass('flex-wrap')
      const inRow = within(firstRow)
      const order = [
        inRow.getByRole('textbox', { name: t('pageBrowser.searchPlaceholder') }),
        inRow.getByRole('combobox', { name: t('pageBrowser.sortLabel') }),
        inRow.getByRole('button', { name: t('pageBrowser.savedViews.trigger') }),
        inRow.getByRole('button', { name: t('pageBrowser.newPage') }),
      ]
      for (let i = 1; i < order.length; i++) {
        const prev = order[i - 1] as HTMLElement
        expect(prev.compareDocumentPosition(order[i] as HTMLElement)).toBe(
          Node.DOCUMENT_POSITION_FOLLOWING,
        )
      }
    })

    it('with no pages, search and New page stay but sort and saved views go', () => {
      render(<PageBrowserHeader {...makeProps({ showSortAndViews: false })} />)
      expect(
        screen.getByRole('textbox', { name: t('pageBrowser.searchPlaceholder') }),
      ).toBeInTheDocument()
      expect(screen.getByRole('button', { name: t('pageBrowser.newPage') })).toBeInTheDocument()
      expect(screen.queryByRole('combobox', { name: t('pageBrowser.sortLabel') })).toBeNull()
      expect(screen.queryByRole('button', { name: t('pageBrowser.savedViews.trigger') })).toBeNull()
    })

    it('with no pages the saved views stay reachable but cannot save one', async () => {
      const user = userEvent.setup()
      const onApplySavedView = vi.fn()
      const view = {
        id: 'v1',
        name: 'Recent work',
        createdAt: '2026-01-01T00:00:00Z',
        sort: 'recent' as const,
        filters: [],
      }
      render(
        <PageBrowserHeader
          {...makeProps({ showSortAndViews: false, savedViews: [view], onApplySavedView })}
        />,
      )

      await user.click(screen.getByRole('button', { name: t('pageBrowser.savedViews.trigger') }))
      const menu = await screen.findByTestId('saved-views-menu')
      expect(within(menu).queryByTestId('saved-views-save-current')).toBeNull()
      await user.click(
        within(menu).getByRole('button', {
          name: t('pageBrowser.savedViews.apply', { name: 'Recent work' }),
        }),
      )
      expect(onApplySavedView).toHaveBeenCalledWith(view)
    })

    it('New page opens the New page dialog with no title', async () => {
      const user = userEvent.setup()
      const opened: NewPageRequest[] = []
      const listener = (e: Event) => opened.push((e as CustomEvent<NewPageRequest>).detail)
      window.addEventListener(OPEN_NEW_PAGE_DIALOG_EVENT, listener)
      try {
        render(<PageBrowserHeader {...makeProps()} />)
        await user.click(screen.getByRole('button', { name: t('pageBrowser.newPage') }))
      } finally {
        window.removeEventListener(OPEN_NEW_PAGE_DIALOG_EVENT, listener)
      }
      expect(opened).toEqual([{ title: '', newTab: false }])
    })

    /** Focuses the view's registered primary element once, as App does on a view change. */
    function FocusOnEntry(): null {
      const registry = usePrimaryFocusRegistry()
      useEffect(() => {
        registry?.focus()
      }, [registry])
      return null
    }

    function renderEntering() {
      return render(
        <PrimaryFocusProvider>
          <PageBrowserHeader {...makeProps()} />
          <FocusOnEntry />
        </PrimaryFocusProvider>,
      )
    }

    it('search takes focus on entry with a fine pointer', () => {
      renderEntering()
      expect(
        screen.getByRole('textbox', { name: t('pageBrowser.searchPlaceholder') }),
      ).toHaveFocus()
    })

    it('search does not take focus on entry under a coarse pointer', () => {
      vi.spyOn(window, 'matchMedia').mockImplementation(
        (query: string) =>
          ({
            matches: query === '(pointer: coarse)',
            media: query,
            addEventListener: () => {},
            removeEventListener: () => {},
          }) as unknown as MediaQueryList,
      )
      Object.defineProperty(navigator, 'maxTouchPoints', { value: 5, configurable: true })
      try {
        renderEntering()
        expect(
          screen.getByRole('textbox', { name: t('pageBrowser.searchPlaceholder') }),
        ).not.toHaveFocus()
        expect(document.activeElement).toBe(document.body)
      } finally {
        vi.restoreAllMocks()
        Object.defineProperty(navigator, 'maxTouchPoints', { value: 0, configurable: true })
      }
    })
  })

  // ── view buttons ──────────────────────────────
  describe('view buttons', () => {
    const VIEW_BUTTONS = [
      ['sidebar.templates', 'templates'],
      ['sidebar.query', 'query'],
    ] as const

    beforeEach(() => {
      useNavigationStore.setState({ currentView: 'pages' })
    })

    it.each(VIEW_BUTTONS)('%s opens the %s view', async (labelKey, view) => {
      const user = userEvent.setup()
      render(<PageBrowserHeader {...makeProps()} />)

      await user.click(screen.getByRole('button', { name: t(labelKey) }))

      expect(useNavigationStore.getState().currentView).toBe(view)
    })

    // They moved to the app sidebar's lower group.
    it('has no Graph, Tags or Trash button', () => {
      render(<PageBrowserHeader {...makeProps()} />)
      for (const labelKey of ['sidebar.graph', 'sidebar.tags', 'sidebar.trash']) {
        expect(screen.queryByRole('button', { name: new RegExp(t(labelKey)) })).toBeNull()
      }
    })
  })

  it('beside the sidebar in a narrow window, takes the one row a phone has', () => {
    vi.mocked(usePaneAtLeast).mockReturnValue(false)
    const { container } = render(<PageBrowserHeader {...makeProps({ totalCount: 12 })} />)
    vi.mocked(usePaneAtLeast).mockReturnValue(true)

    const rows = container.querySelectorAll<HTMLElement>('.page-browser-header > div')
    expect(rows).toHaveLength(1)
    expect(within(rows[0] as HTMLElement).queryByTestId('page-browser-count')).toBeNull()
    expect(screen.getByRole('button', { name: t('pageBrowser.moreMenu') })).toBeInTheDocument()
    // The number of pages has room beside the title.
    expect(within(screen.getByRole('banner')).getByTestId('page-browser-count')).toHaveTextContent(
      '12 pages',
    )
    // No capture button stands under it, so New page stays the filled one.
    expect(screen.getByRole('button', { name: t('pageBrowser.newPage') })).toHaveClass('bg-primary')
  })

  // ── phone ──────────────────────────────────────
  describe('on a phone', () => {
    const MENU_VIEWS = [
      ['sidebar.templates', 'templates'],
      ['sidebar.query', 'query'],
    ] as const

    beforeEach(() => {
      vi.mocked(usePhoneLayout).mockReturnValue(true)
      useNavigationStore.setState({ currentView: 'pages' })
    })

    afterEach(() => {
      vi.mocked(usePhoneLayout).mockReturnValue(false)
    })

    it('keeps one row: search, sort, the ⋮ menu and New page, with no count or view row', () => {
      const { container } = render(<PageBrowserHeader {...makeProps({ totalCount: 12 })} />)
      const rows = container.querySelectorAll('.page-browser-header > div')
      expect(rows).toHaveLength(1)
      const row = rows[0] as HTMLElement
      expect(row).not.toHaveClass('flex-wrap')
      const inRow = within(row)
      const order = [
        inRow.getByRole('textbox', { name: t('pageBrowser.searchPlaceholder') }),
        inRow.getByRole('combobox', { name: t('pageBrowser.sortLabel') }),
        inRow.getByRole('button', { name: t('pageBrowser.moreMenu') }),
        inRow.getByRole('button', { name: t('pageBrowser.newPage') }),
      ]
      for (let i = 1; i < order.length; i++) {
        const prev = order[i - 1] as HTMLElement
        expect(prev.compareDocumentPosition(order[i] as HTMLElement)).toBe(
          Node.DOCUMENT_POSITION_FOLLOWING,
        )
      }
      expect(screen.queryByTestId('page-browser-count')).toBeNull()
      // With nothing beside the title, which the phone's bar shows, its row takes no room.
      expect(screen.getByRole('banner')).toHaveClass('absolute')
      expect(screen.queryByRole('button', { name: t('pageBrowser.savedViews.trigger') })).toBeNull()
      expect(screen.queryByRole('button', { name: t('sidebar.templates') })).toBeNull()
    })

    it('the ⋮ menu holds the saved views', async () => {
      const user = userEvent.setup()
      const onApplySavedView = vi.fn()
      const view = {
        id: 'v1',
        name: 'Recent work',
        createdAt: '2026-01-01T00:00:00Z',
        sort: 'recent' as const,
        filters: [],
      }
      render(<PageBrowserHeader {...makeProps({ savedViews: [view], onApplySavedView })} />)

      await user.click(screen.getByRole('button', { name: t('pageBrowser.moreMenu') }))
      const menu = await screen.findByTestId('saved-views-menu')
      expect(within(menu).getByText(t('pageBrowser.savedViews.trigger'))).toBeInTheDocument()
      expect(within(menu).getByTestId('saved-views-save-current')).toBeInTheDocument()
      await user.click(
        within(menu).getByRole('button', {
          name: t('pageBrowser.savedViews.apply', { name: 'Recent work' }),
        }),
      )
      expect(onApplySavedView).toHaveBeenCalledWith(view)
    })

    it('with no pages the ⋮ menu keeps the saved views but cannot save one', async () => {
      const user = userEvent.setup()
      const onDeleteSavedView = vi.fn()
      const view = {
        id: 'v1',
        name: 'Recent work',
        createdAt: '2026-01-01T00:00:00Z',
        sort: 'recent' as const,
        filters: [],
      }
      render(
        <PageBrowserHeader
          {...makeProps({ showSortAndViews: false, savedViews: [view], onDeleteSavedView })}
        />,
      )

      await user.click(screen.getByRole('button', { name: t('pageBrowser.moreMenu') }))
      const menu = await screen.findByTestId('saved-views-menu')
      expect(within(menu).queryByTestId('saved-views-save-current')).toBeNull()
      await user.click(
        within(menu).getByRole('button', {
          name: t('pageBrowser.savedViews.delete', { name: 'Recent work' }),
        }),
      )
      expect(onDeleteSavedView).toHaveBeenCalledWith(view)
      await user.click(within(menu).getByRole('button', { name: t('sidebar.templates') }))
      expect(useNavigationStore.getState().currentView).toBe('templates')
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    })

    it.each(MENU_VIEWS)(
      'the ⋮ menu item %s opens the %s view and closes',
      async (labelKey, view) => {
        const user = userEvent.setup()
        render(<PageBrowserHeader {...makeProps()} />)

        await user.click(screen.getByRole('button', { name: t('pageBrowser.moreMenu') }))
        const menu = await screen.findByTestId('saved-views-menu')
        await user.click(within(menu).getByRole('button', { name: t(labelKey) }))

        expect(useNavigationStore.getState().currentView).toBe(view)
        await waitFor(() => expect(screen.queryByTestId('saved-views-menu')).toBeNull())
      },
    )

    it('the ⋮ menu has no Graph, Tags or Trash item (#7040 D2)', async () => {
      const user = userEvent.setup()
      render(<PageBrowserHeader {...makeProps()} />)
      await user.click(screen.getByRole('button', { name: t('pageBrowser.moreMenu') }))
      const menu = await screen.findByTestId('saved-views-menu')
      expect(within(menu).getByRole('button', { name: t('sidebar.templates') })).toBeInTheDocument()
      for (const labelKey of ['sidebar.graph', 'sidebar.tags', 'sidebar.trash']) {
        expect(within(menu).queryByRole('button', { name: new RegExp(t(labelKey)) })).toBeNull()
      }
    })

    it('has no axe violations with the ⋮ menu open', async () => {
      const user = userEvent.setup()
      const { container } = render(<PageBrowserHeader {...makeProps()} />)
      await user.click(screen.getByRole('button', { name: t('pageBrowser.moreMenu') }))
      const menu = await screen.findByTestId('saved-views-menu')
      expect(await axe(container)).toHaveNoViolations()
      expect(await axe(menu)).toHaveNoViolations()
    })
  })
})
