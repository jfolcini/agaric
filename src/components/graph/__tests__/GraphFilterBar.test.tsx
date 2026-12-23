/**
 * Tests for GraphFilterBar component.
 */

import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { GraphFilterBar } from '@/components/graph/GraphFilterBar'
import { canonicalToGraphFilters, type FilterPredicate } from '@/lib/filters/model'
import type { GraphFilter } from '@/lib/graph-filters'
import { t } from '@/lib/i18n'
import { logger } from '@/lib/logger'
import { useSpaceStore } from '@/stores/space'

// Silence the logger.warn calls emitted by readPersistedFilters /
// writePersistedFilters when storage is corrupted or throws.
vi.mock('@/lib/logger', () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}))

// Mock Popover to avoid Radix portal / positioning issues in jsdom.
vi.mock('@/components/ui/popover', () => ({
  Popover: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="popover-root">{children}</div>
  ),
  PopoverTrigger: ({
    children,
    asChild,
    ...props
  }: {
    children: React.ReactNode
    asChild?: boolean
    [key: string]: unknown
  }) => {
    if (asChild) return <>{children}</>
    return <button {...props}>{children}</button>
  },
  PopoverContent: ({
    children,
    ...props
  }: {
    children: React.ReactNode
    [key: string]: unknown
  }) => (
    <div data-testid="popover-content" {...props}>
      {children}
    </div>
  ),
}))

const device = vi.hoisted(() => ({ touch: false, phone: false }))
vi.mock('@/hooks/useIsTouch', () => ({ useIsTouch: () => device.touch }))
vi.mock('@/hooks/usePhoneLayout', () => ({ usePhoneLayout: () => device.phone }))

const sampleTags = [
  { tag_id: 'tag-1', name: 'Work' },
  { tag_id: 'tag-2', name: 'Home' },
]

/** Stable empty default so the harness prop keeps referential equality across renders. */
const EMPTY_FILTERS: GraphFilter[] = []

// Stateful harness mirroring the parent contract in `GraphView` —
// holds the controlled `filters` state so the persistence effects can dispatch
// through `onFiltersChange` and re-render the component with the hydrated
// value.
function StatefulHarness({
  initialFilters = EMPTY_FILTERS,
  onChange,
  allTags = sampleTags,
}: {
  initialFilters?: GraphFilter[]
  onChange?: (filters: GraphFilter[]) => void
  allTags?: typeof sampleTags
}): React.ReactElement {
  const [filters, setFilters] = useState<GraphFilter[]>(initialFilters)
  return (
    <GraphFilterBar
      filters={filters}
      onFiltersChange={(next) => {
        setFilters(next)
        onChange?.(next)
      }}
      allTags={allTags}
    />
  )
}

describe('GraphFilterBar', () => {
  let onFiltersChange: ReturnType<typeof vi.fn<(filters: GraphFilter[]) => void>>

  beforeEach(() => {
    onFiltersChange = vi.fn<(filters: GraphFilter[]) => void>()
    // Clear persisted filters between tests so localStorage state
    // from an earlier test (or the StatefulHarness write effect) does not
    // leak into the next run.
    localStorage.removeItem('agaric:graph-filters')
  })

  afterEach(() => {
    localStorage.removeItem('agaric:graph-filters')
  })

  it('renders the add-filter button and no pills when no filters are active', () => {
    render(<GraphFilterBar filters={[]} onFiltersChange={onFiltersChange} allTags={sampleTags} />)

    expect(screen.getByRole('button', { name: t('graph.filter.addFilter') })).toBeInTheDocument()
    expect(document.querySelector('[data-slot="filter-pill"]')).toBeNull()
    expect(screen.queryByRole('button', { name: t('filter.clearAll') })).not.toBeInTheDocument()
  })

  // PopoverContent must carry an aria-label so screen readers
  // announce the popover purpose, not a generic "dialog".
  it('labels the add-filter popover with graph.filter.addFilterPopoverLabel', () => {
    render(<GraphFilterBar filters={[]} onFiltersChange={onFiltersChange} allTags={sampleTags} />)

    expect(screen.getByTestId('popover-content')).toHaveAttribute(
      'aria-label',
      t('graph.filter.addFilterPopoverLabel'),
    )
  })

  // An icon that labels a button sits inside it, not beside it.
  it('draws its funnel inside the Add filter button, with no standalone icon or label', () => {
    const { container } = render(
      <GraphFilterBar filters={[]} onFiltersChange={onFiltersChange} allTags={sampleTags} />,
    )

    const addButton = screen.getByRole('button', { name: t('graph.filter.addFilter') })
    expect(addButton.querySelectorAll('svg')).toHaveLength(1)
    for (const icon of container.querySelectorAll('svg')) {
      expect(icon.closest('button')).not.toBeNull()
    }
    expect(screen.queryByText('Filters')).not.toBeInTheDocument()
  })

  it('renders a pill for each active filter', () => {
    const filters: GraphFilter[] = [
      { type: 'status', values: ['TODO'] },
      { type: 'hasDueDate', value: true },
    ]
    render(
      <GraphFilterBar filters={filters} onFiltersChange={onFiltersChange} allTags={sampleTags} />,
    )

    // Status pill label contains "Status: TODO"
    expect(screen.getByText(/Status.*TODO/)).toBeInTheDocument()
    // Has due date pill contains "Has due date: Yes"
    expect(screen.getByText(/Has due date.*Yes/)).toBeInTheDocument()
  })

  it('renders the "Clear all" button when filters are active', () => {
    const filters: GraphFilter[] = [{ type: 'status', values: ['TODO'] }]
    render(
      <GraphFilterBar filters={filters} onFiltersChange={onFiltersChange} allTags={sampleTags} />,
    )

    expect(screen.getByRole('button', { name: t('filter.clearAll') })).toBeInTheDocument()
  })

  it('calls onFiltersChange with an empty array when Clear all is clicked', async () => {
    const user = userEvent.setup()
    const filters: GraphFilter[] = [
      { type: 'status', values: ['TODO'] },
      { type: 'priority', values: ['1'] },
    ]
    render(
      <GraphFilterBar filters={filters} onFiltersChange={onFiltersChange} allTags={sampleTags} />,
    )

    await user.click(screen.getByRole('button', { name: t('filter.clearAll') }))
    expect(onFiltersChange).toHaveBeenCalledWith([])
  })

  it('calls onFiltersChange with the filter removed when pill remove is clicked', async () => {
    const user = userEvent.setup()
    const filters: GraphFilter[] = [
      { type: 'status', values: ['TODO'] },
      { type: 'hasDueDate', value: true },
    ]
    render(
      <GraphFilterBar filters={filters} onFiltersChange={onFiltersChange} allTags={sampleTags} />,
    )

    const removeButtons = screen.getAllByRole('button', {
      name: /Remove.*filter/i,
    })
    await user.click(removeButtons[0] as HTMLElement)

    expect(onFiltersChange).toHaveBeenCalledTimes(1)
    const nextFilters = onFiltersChange.mock.calls[0]?.[0] as GraphFilter[]
    expect(nextFilters).toHaveLength(1)
  })

  it('adds a status filter via the add-filter form', async () => {
    const user = userEvent.setup()
    render(<GraphFilterBar filters={[]} onFiltersChange={onFiltersChange} allTags={sampleTags} />)

    // Select the status dimension from the dimension selector.
    // The mocked Select renders as a native <select> labelled "Select a dimension".
    const dimensionSelect = screen.getByLabelText(t('graph.filter.selectDimension'))
    await user.selectOptions(dimensionSelect, 'status')

    // Check TODO
    const todoCheckbox = screen.getByRole('checkbox', {
      name: t('graph.filter.statusValue.TODO'),
    })
    await user.click(todoCheckbox)

    // Click Apply
    const applyButton = screen.getByRole('button', { name: t('graph.filter.apply') })
    await user.click(applyButton)

    expect(onFiltersChange).toHaveBeenCalledWith([{ type: 'status', values: ['TODO'] }])
  })

  it('adds a hasBacklinks filter with the selected boolean value', async () => {
    const user = userEvent.setup()
    render(<GraphFilterBar filters={[]} onFiltersChange={onFiltersChange} allTags={sampleTags} />)

    const dimensionSelect = screen.getByLabelText(t('graph.filter.selectDimension'))
    await user.selectOptions(dimensionSelect, 'hasBacklinks')

    // The boolean select (labelled with the dimension name) defaults to "true".
    const applyButton = screen.getByRole('button', { name: t('graph.filter.apply') })
    await user.click(applyButton)

    expect(onFiltersChange).toHaveBeenCalledWith([{ type: 'hasBacklinks', value: true }])
  })

  it('adds a tag filter with multiple selected tags', async () => {
    const user = userEvent.setup()
    render(<GraphFilterBar filters={[]} onFiltersChange={onFiltersChange} allTags={sampleTags} />)

    const dimensionSelect = screen.getByLabelText(t('graph.filter.selectDimension'))
    await user.selectOptions(dimensionSelect, 'tag')

    await user.click(screen.getByRole('checkbox', { name: 'Work' }))
    await user.click(screen.getByRole('checkbox', { name: 'Home' }))
    await user.click(screen.getByRole('button', { name: t('graph.filter.apply') }))

    expect(onFiltersChange).toHaveBeenCalledWith([{ type: 'tag', tagIds: ['tag-1', 'tag-2'] }])
  })

  it('adds an excludeTemplates filter', async () => {
    const user = userEvent.setup()
    render(<GraphFilterBar filters={[]} onFiltersChange={onFiltersChange} allTags={sampleTags} />)

    const dimensionSelect = screen.getByLabelText(t('graph.filter.selectDimension'))
    await user.selectOptions(dimensionSelect, 'excludeTemplates')
    await user.click(screen.getByRole('button', { name: t('graph.filter.apply') }))

    expect(onFiltersChange).toHaveBeenCalledWith([{ type: 'excludeTemplates', value: true }])
  })

  it('adds an excludeJournal filter (#5370)', async () => {
    const user = userEvent.setup()
    render(<GraphFilterBar filters={[]} onFiltersChange={onFiltersChange} allTags={sampleTags} />)

    const dimensionSelect = screen.getByLabelText(t('graph.filter.selectDimension'))
    await user.selectOptions(dimensionSelect, 'excludeJournal')
    await user.click(screen.getByRole('button', { name: t('graph.filter.apply') }))

    expect(onFiltersChange).toHaveBeenCalledWith([{ type: 'excludeJournal', value: true }])
  })

  it('labels the excludeJournal pill, hides its dimension, and removes it (#5370)', async () => {
    const user = userEvent.setup()
    const filters: GraphFilter[] = [{ type: 'excludeJournal', value: true }]
    const { container } = render(
      <GraphFilterBar filters={filters} onFiltersChange={onFiltersChange} allTags={sampleTags} />,
    )

    expect(screen.getByRole('group', { name: 'Exclude journal pages' })).toBeInTheDocument()
    expect(container.querySelector('option[value="excludeJournal"]')).toBeNull()
    expect(await axe(container)).toHaveNoViolations()

    await user.click(screen.getByRole('button', { name: 'Remove Exclude journal pages filter' }))
    expect(onFiltersChange).toHaveBeenCalledWith([])
  })

  // Apply must stay disabled until a multi-value dimension has at
  // least one concrete value, so an empty set can't build a match-everything
  // no-op filter with a broken pill label ('Tag: 0' / 'Status: ').
  describe('Apply gating (#2260)', () => {
    it('disables Apply when a status dimension is chosen but no value is selected', async () => {
      const user = userEvent.setup()
      render(<GraphFilterBar filters={[]} onFiltersChange={onFiltersChange} allTags={sampleTags} />)

      const dimensionSelect = screen.getByLabelText(t('graph.filter.selectDimension'))
      await user.selectOptions(dimensionSelect, 'status')

      expect(screen.getByRole('button', { name: t('graph.filter.apply') })).toBeDisabled()
    })

    it('enables Apply once a status value is picked, then applies it', async () => {
      const user = userEvent.setup()
      render(<GraphFilterBar filters={[]} onFiltersChange={onFiltersChange} allTags={sampleTags} />)

      const dimensionSelect = screen.getByLabelText(t('graph.filter.selectDimension'))
      await user.selectOptions(dimensionSelect, 'status')

      const applyButton = screen.getByRole('button', { name: t('graph.filter.apply') })
      expect(applyButton).toBeDisabled()

      await user.click(screen.getByRole('checkbox', { name: t('graph.filter.statusValue.TODO') }))
      expect(applyButton).toBeEnabled()

      await user.click(applyButton)
      expect(onFiltersChange).toHaveBeenCalledWith([{ type: 'status', values: ['TODO'] }])
    })

    it('disables Apply when a tag dimension is chosen but no tag is selected', async () => {
      const user = userEvent.setup()
      render(<GraphFilterBar filters={[]} onFiltersChange={onFiltersChange} allTags={sampleTags} />)

      const dimensionSelect = screen.getByLabelText(t('graph.filter.selectDimension'))
      await user.selectOptions(dimensionSelect, 'tag')

      const applyButton = screen.getByRole('button', { name: t('graph.filter.apply') })
      expect(applyButton).toBeDisabled()

      await user.click(screen.getByRole('checkbox', { name: 'Work' }))
      expect(applyButton).toBeEnabled()
    })

    it('enables Apply immediately for a boolean dimension', async () => {
      const user = userEvent.setup()
      render(<GraphFilterBar filters={[]} onFiltersChange={onFiltersChange} allTags={sampleTags} />)

      const dimensionSelect = screen.getByLabelText(t('graph.filter.selectDimension'))
      await user.selectOptions(dimensionSelect, 'hasBacklinks')

      expect(screen.getByRole('button', { name: t('graph.filter.apply') })).toBeEnabled()
    })

    it('enables Apply immediately for excludeTemplates', async () => {
      const user = userEvent.setup()
      render(<GraphFilterBar filters={[]} onFiltersChange={onFiltersChange} allTags={sampleTags} />)

      const dimensionSelect = screen.getByLabelText(t('graph.filter.selectDimension'))
      await user.selectOptions(dimensionSelect, 'excludeTemplates')

      expect(screen.getByRole('button', { name: t('graph.filter.apply') })).toBeEnabled()
    })

    it('keeps Apply disabled with no dimension chosen', () => {
      render(<GraphFilterBar filters={[]} onFiltersChange={onFiltersChange} allTags={sampleTags} />)

      expect(screen.getByRole('button', { name: t('graph.filter.apply') })).toBeDisabled()
    })
  })

  it('shows the no-tags message when allTags is empty', async () => {
    const user = userEvent.setup()
    render(<GraphFilterBar filters={[]} onFiltersChange={onFiltersChange} allTags={[]} />)

    const dimensionSelect = screen.getByLabelText(t('graph.filter.selectDimension'))
    await user.selectOptions(dimensionSelect, 'tag')
    expect(screen.getByText(t('graph.filter.tagNoTags'))).toBeInTheDocument()
  })

  it('shows filter count when filteredCount differs from totalCount', () => {
    const filters: GraphFilter[] = [{ type: 'status', values: ['TODO'] }]
    render(
      <GraphFilterBar
        filters={filters}
        onFiltersChange={onFiltersChange}
        allTags={sampleTags}
        totalCount={10}
        filteredCount={3}
      />,
    )

    expect(screen.getByTestId('graph-filter-count')).toHaveTextContent(
      t('graph.filter.showingCount', { filtered: 3, total: 10 }),
    )
  })

  it('leaves the actions row without a trailing group when no notice shows (#7165)', () => {
    const filters: GraphFilter[] = [{ type: 'status', values: ['TODO'] }]
    render(
      <GraphFilterBar
        filters={filters}
        onFiltersChange={onFiltersChange}
        allTags={sampleTags}
        totalCount={10}
        filteredCount={10}
      />,
    )

    // Add filter and Clear all only: no empty group pushed to the row's end.
    const actions = document.querySelector('[data-slot="filter-bar-actions"]') as HTMLElement
    expect(actions.children).toHaveLength(2)
  })

  it('hides filter count when counts are equal (no filters active)', () => {
    render(
      <GraphFilterBar
        filters={[]}
        onFiltersChange={onFiltersChange}
        allTags={sampleTags}
        totalCount={10}
        filteredCount={10}
      />,
    )

    expect(screen.queryByTestId('graph-filter-count')).not.toBeInTheDocument()
  })

  // #2298 count-then-cap — edge-truncation notice.
  it('renders the edge-truncation notice with shown/total when edgesTruncated is true', () => {
    render(
      <GraphFilterBar
        filters={[]}
        onFiltersChange={onFiltersChange}
        allTags={sampleTags}
        edgesShown={500}
        edgesTotal={1200}
        edgesTruncated
      />,
    )

    expect(screen.getByTestId('graph-edges-truncated')).toHaveTextContent(
      t('graph.filter.edgesTruncated', { shown: 500, total: 1200 }),
    )
  })

  // The same edge cap that truncates the edge list also
  // makes per-node backlink counts (and the "Has backlinks" filter)
  // unreliable; the truncation notice must say so.
  it('extends the edge-truncation notice to say backlink counts are unavailable', () => {
    render(
      <GraphFilterBar
        filters={[]}
        onFiltersChange={onFiltersChange}
        allTags={sampleTags}
        edgesShown={500}
        edgesTotal={1200}
        edgesTruncated
      />,
    )

    expect(screen.getByTestId('graph-edges-truncated')).toHaveTextContent(
      t('graph.filter.backlinksUnavailableTruncated'),
    )
  })

  it('hides the edge-truncation notice when edgesTruncated is false', () => {
    render(
      <GraphFilterBar
        filters={[]}
        onFiltersChange={onFiltersChange}
        allTags={sampleTags}
        edgesShown={1200}
        edgesTotal={1200}
        edgesTruncated={false}
      />,
    )

    expect(screen.queryByTestId('graph-edges-truncated')).not.toBeInTheDocument()
  })

  it('hides the edge-truncation notice when the counts are not provided', () => {
    render(
      <GraphFilterBar
        filters={[]}
        onFiltersChange={onFiltersChange}
        allTags={sampleTags}
        edgesTruncated
      />,
    )

    expect(screen.queryByTestId('graph-edges-truncated')).not.toBeInTheDocument()
  })

  it('renders the truncation notice alongside the "showing N of M pages" count', () => {
    const filters: GraphFilter[] = [{ type: 'status', values: ['TODO'] }]
    render(
      <GraphFilterBar
        filters={filters}
        onFiltersChange={onFiltersChange}
        allTags={sampleTags}
        totalCount={10}
        filteredCount={3}
        edgesShown={500}
        edgesTotal={1200}
        edgesTruncated
      />,
    )

    expect(screen.getByTestId('graph-filter-count')).toBeInTheDocument()
    expect(screen.getByTestId('graph-edges-truncated')).toHaveTextContent(
      t('graph.filter.edgesTruncated', { shown: 500, total: 1200 }),
    )
  })

  it('has no a11y violations with the edge-truncation notice shown', async () => {
    const { container } = render(
      <GraphFilterBar
        filters={[]}
        onFiltersChange={onFiltersChange}
        allTags={sampleTags}
        edgesShown={500}
        edgesTotal={1200}
        edgesTruncated
      />,
    )
    await waitFor(async () => {
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })

  it('hides already-used dimensions from the add-filter selector', async () => {
    const user = userEvent.setup()
    const filters: GraphFilter[] = [{ type: 'status', values: ['TODO'] }]
    render(
      <GraphFilterBar filters={filters} onFiltersChange={onFiltersChange} allTags={sampleTags} />,
    )

    const dimensionSelect = screen.getByLabelText(t('graph.filter.selectDimension'))
    await user.click(dimensionSelect)
    // The "status" option should not be present since it's already active.
    expect(
      (dimensionSelect as HTMLSelectElement).querySelector('option[value="status"]'),
    ).toBeNull()
    // But priority should still be available.
    expect(
      (dimensionSelect as HTMLSelectElement).querySelector('option[value="priority"]'),
    ).not.toBeNull()
  })

  it('Apply button is disabled until a dimension is selected', () => {
    render(<GraphFilterBar filters={[]} onFiltersChange={onFiltersChange} allTags={sampleTags} />)

    const applyButton = screen.getByRole('button', { name: t('graph.filter.apply') })
    expect(applyButton).toBeDisabled()
  })

  it('renders an aria-live region announcing the active filter count', () => {
    const filters: GraphFilter[] = [
      { type: 'status', values: ['TODO'] },
      { type: 'priority', values: ['1'] },
    ]
    const { container } = render(
      <GraphFilterBar filters={filters} onFiltersChange={onFiltersChange} allTags={sampleTags} />,
    )
    const liveRegion = container.querySelector('[aria-live="polite"]')
    expect(liveRegion).not.toBeNull()
  })

  it('has no a11y violations with no filters', async () => {
    const { container } = render(
      <GraphFilterBar filters={[]} onFiltersChange={onFiltersChange} allTags={sampleTags} />,
    )
    await waitFor(async () => {
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })

  it('has no a11y violations with active filters', async () => {
    const filters: GraphFilter[] = [
      { type: 'status', values: ['TODO'] },
      { type: 'hasDueDate', value: true },
    ]
    const { container } = render(
      <GraphFilterBar
        filters={filters}
        onFiltersChange={onFiltersChange}
        allTags={sampleTags}
        totalCount={10}
        filteredCount={3}
      />,
    )
    await waitFor(async () => {
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })

  // -------------------------------------------------------------------------
  // A11y + filter persistence
  // -------------------------------------------------------------------------

  describe('tag list scroll container', () => {
    it('uses the shared ScrollArea primitive (no bare overflow-y-auto)', async () => {
      const user = userEvent.setup()
      const { container } = render(
        <GraphFilterBar filters={[]} onFiltersChange={onFiltersChange} allTags={sampleTags} />,
      )

      const dimensionSelect = screen.getByLabelText(t('graph.filter.selectDimension'))
      await user.selectOptions(dimensionSelect, 'tag')

      // ScrollArea exposes `data-slot="scroll-area"` on its Root.
      const scrollArea = container.querySelector('[data-slot="scroll-area"]')
      expect(scrollArea).not.toBeNull()
      // The replaced bare scroller must no longer be present.
      expect(container.querySelector('div.overflow-y-auto')).toBeNull()
    })
  })

  describe('tag checkbox accessible name', () => {
    it('checkbox has no redundant aria-label (label element provides the name)', async () => {
      const user = userEvent.setup()
      render(<GraphFilterBar filters={[]} onFiltersChange={onFiltersChange} allTags={sampleTags} />)

      const dimensionSelect = screen.getByLabelText(t('graph.filter.selectDimension'))
      await user.selectOptions(dimensionSelect, 'tag')

      // The checkbox is still findable by its visible label text — that
      // single source of truth is what we want.
      const workCheckbox = screen.getByRole('checkbox', { name: 'Work' })
      expect(workCheckbox).toBeInTheDocument()
      expect(workCheckbox).not.toHaveAttribute('aria-label')
    })
  })

  describe('filter persistence', () => {
    const STORAGE_KEY = 'agaric:graph-filters'

    it('hydrates filters from localStorage on mount', async () => {
      const stored: GraphFilter[] = [{ type: 'status', values: ['TODO'] }]
      localStorage.setItem(STORAGE_KEY, JSON.stringify(stored))

      const onChange = vi.fn<(filters: GraphFilter[]) => void>()
      render(<StatefulHarness onChange={onChange} />)

      // The hydration effect dispatches the persisted list through the
      // controlled `onFiltersChange` callback.
      await waitFor(() => {
        expect(onChange).toHaveBeenCalledWith(stored)
      })
      // …and the rehydrated pill is rendered.
      await waitFor(() => {
        expect(screen.getByText(/Status.*TODO/)).toBeInTheDocument()
      })
    })

    // A tag filter holds tag ids, which match nothing in another space.
    it('keeps one filter list per space', async () => {
      const user = userEvent.setup()
      const keyA = `${STORAGE_KEY}:SPACE_A`
      const keyB = `${STORAGE_KEY}:SPACE_B`
      const listA = JSON.stringify([{ type: 'status', values: ['TODO'] }])
      localStorage.setItem(keyA, listA)
      try {
        useSpaceStore.setState({ currentSpaceId: 'SPACE_B' })
        const inB = render(<StatefulHarness />)
        await user.selectOptions(screen.getByLabelText(t('graph.filter.selectDimension')), 'status')
        await user.click(screen.getByRole('checkbox', { name: t('graph.filter.statusValue.DONE') }))
        await user.click(screen.getByRole('button', { name: t('graph.filter.apply') }))
        await waitFor(() => expect(localStorage.getItem(keyB)).not.toBeNull())
        expect(screen.queryByText(/Status.*TODO/)).not.toBeInTheDocument()
        expect(localStorage.getItem(keyA)).toBe(listA)
        inB.unmount()

        useSpaceStore.setState({ currentSpaceId: 'SPACE_A' })
        render(<StatefulHarness />)
        expect(await screen.findByText(/Status.*TODO/)).toBeInTheDocument()
      } finally {
        useSpaceStore.setState({ currentSpaceId: null })
        localStorage.removeItem(keyA)
        localStorage.removeItem(keyB)
      }
    })

    it('writes the active filter list to localStorage on every change', async () => {
      const user = userEvent.setup()
      render(<StatefulHarness />)

      // Add a status=TODO filter via the popover form.
      const dimensionSelect = screen.getByLabelText(t('graph.filter.selectDimension'))
      await user.selectOptions(dimensionSelect, 'status')
      await user.click(screen.getByRole('checkbox', { name: t('graph.filter.statusValue.TODO') }))
      await user.click(screen.getByRole('button', { name: t('graph.filter.apply') }))

      await waitFor(() => {
        const raw = localStorage.getItem(STORAGE_KEY)
        expect(raw).not.toBeNull()
        // The persisted shape is now the CANONICAL `FilterPredicate[]`
        // model, not the surface-local `GraphFilter[]`. Assert through the
        // canonical → graph projection so the test pins the round-trip contract
        // rather than the storage encoding.
        const parsed = JSON.parse(raw ?? '[]') as FilterPredicate[]
        expect(parsed).toEqual([
          { kind: 'status', values: ['TODO'], isNull: false, exclude: false },
        ])
        expect(canonicalToGraphFilters(parsed)).toEqual([{ type: 'status', values: ['TODO'] }])
      })
    })

    it('rehydrates the filter on remount after unmount (cross-navigation)', async () => {
      const stored: GraphFilter[] = [
        { type: 'status', values: ['TODO'] },
        { type: 'hasDueDate', value: true },
      ]
      localStorage.setItem(STORAGE_KEY, JSON.stringify(stored))

      // First mount — hydrates and renders the persisted pills.
      const first = render(<StatefulHarness />)
      await waitFor(() => {
        expect(screen.getByText(/Status.*TODO/)).toBeInTheDocument()
      })
      first.unmount()

      // Second mount — fresh `useState([])` in the harness; if persistence
      // works, the component should re-hydrate from localStorage and the
      // pills should reappear.
      render(<StatefulHarness />)
      await waitFor(() => {
        expect(screen.getByText(/Status.*TODO/)).toBeInTheDocument()
        expect(screen.getByText(/Has due date.*Yes/)).toBeInTheDocument()
      })
    })

    it('survives corrupted JSON in localStorage (try/catch)', async () => {
      localStorage.setItem(STORAGE_KEY, '{not valid json')

      const onChange = vi.fn<(filters: GraphFilter[]) => void>()
      const { container } = render(<StatefulHarness onChange={onChange} />)

      // Component should still render, with no chips — no crash.
      expect(document.querySelector('[data-slot="filter-pill"]')).toBeNull()
      // Hydration must not have dispatched a corrupt value upstream.
      await waitFor(() => {
        // Allow microtasks to settle; if no dispatch happened, callback
        // remains uninvoked.
        expect(onChange).not.toHaveBeenCalled()
      })
      // And the bar still passes the a11y audit.
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })

    it('ignores non-array stored values (try/catch + array guard)', async () => {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ not: 'an array' }))

      const onChange = vi.fn<(filters: GraphFilter[]) => void>()
      render(<StatefulHarness onChange={onChange} />)

      await waitFor(() => {
        expect(onChange).not.toHaveBeenCalled()
      })
      expect(document.querySelector('[data-slot="filter-pill"]')).toBeNull()
    })

    // The persisted value is `unknown` fresh out of `JSON.parse`;
    // an entry can carry a recognised `kind` while its other fields are
    // wrong-typed or borrowed from a different variant. The boundary
    // validator must drop such entries instead of letting them reach
    // `canonicalToGraphFilters` unchecked.
    it('drops a canonical predicate whose kind is unrecognised, keeping the valid siblings, and logs the drop count', async () => {
      const stored: (FilterPredicate | { kind: string })[] = [
        { kind: 'status', values: ['TODO'], isNull: false, exclude: false },
        { kind: 'totallyMadeUp' },
      ]
      localStorage.setItem(STORAGE_KEY, JSON.stringify(stored))
      vi.mocked(logger.warn).mockClear()

      const onChange = vi.fn<(filters: GraphFilter[]) => void>()
      render(<StatefulHarness onChange={onChange} />)

      await waitFor(() => {
        expect(onChange).toHaveBeenCalledWith([{ type: 'status', values: ['TODO'] }])
      })
      await waitFor(() => {
        expect(screen.getByText(/Status.*TODO/)).toBeInTheDocument()
      })
      // The unrecognised-kind entry is rejected outright rather than
      // silently passed through — the boundary logs the drop so a corrupted
      // localStorage value doesn't fail perfectly silently.
      expect(logger.warn).toHaveBeenCalledWith(
        'GraphFilterBar',
        'Dropped invalid persisted filter predicates',
        { key: STORAGE_KEY, droppedCount: 1 },
      )
    })

    it('drops a canonical predicate whose kind is recognised but whose fields are wrong-typed', async () => {
      const stored = [
        // `values` should be a string[]; this entry is malformed and must be dropped.
        { kind: 'status', values: [1, 2], isNull: false, exclude: false },
        { kind: 'hasBacklinks', value: true },
      ]
      localStorage.setItem(STORAGE_KEY, JSON.stringify(stored))

      const onChange = vi.fn<(filters: GraphFilter[]) => void>()
      render(<StatefulHarness onChange={onChange} />)

      await waitFor(() => {
        expect(onChange).toHaveBeenCalledWith([{ type: 'hasBacklinks', value: true }])
      })
      // The malformed entry must not have reached the model as a status
      // filter — only the valid hasBacklinks pill renders. (The add-filter
      // dropdown always has a plain "Status" option, so match on the pill's
      // "Status: …" label shape, not the bare word.)
      expect(screen.queryByText(/Status:/)).not.toBeInTheDocument()
    })

    it('yields no filters (not a crash) when every persisted entry is invalid', async () => {
      const stored = [{ kind: 'status', values: 'not-an-array' }]
      localStorage.setItem(STORAGE_KEY, JSON.stringify(stored))

      const onChange = vi.fn<(filters: GraphFilter[]) => void>()
      render(<StatefulHarness onChange={onChange} />)

      await waitFor(() => {
        expect(onChange).toHaveBeenCalledWith([])
      })
      expect(document.querySelector('[data-slot="filter-pill"]')).toBeNull()
    })

    // A wholly-corrupt value must not sit in storage re-warning on
    // every mount: the cleaned (empty) list is persisted over it, and a
    // second mount against the now-clean value does not warn again.
    it('self-heals a wholly-invalid persisted value in place, so a later mount does not re-warn', async () => {
      const stored = [{ kind: 'status', values: 'not-an-array' }]
      localStorage.setItem(STORAGE_KEY, JSON.stringify(stored))
      vi.mocked(logger.warn).mockClear()

      const first = render(<StatefulHarness />)
      await waitFor(() => {
        expect(logger.warn).toHaveBeenCalledWith(
          'GraphFilterBar',
          'Dropped invalid persisted filter predicates',
          { key: STORAGE_KEY, droppedCount: 1 },
        )
      })
      // The heal itself: the corrupt raw value must have been replaced with
      // a clean empty array, not left untouched for a write effect that
      // never runs.
      await waitFor(() => {
        expect(localStorage.getItem(STORAGE_KEY)).toBe(JSON.stringify([]))
      })
      first.unmount()

      // A second mount reads the now-healed value. Since it's a clean `[]`,
      // nothing is dropped and the drop warning must not fire again.
      vi.mocked(logger.warn).mockClear()
      render(<StatefulHarness />)
      await waitFor(() => {
        expect(document.querySelector('[data-slot="filter-pill"]')).toBeNull()
      })
      expect(logger.warn).not.toHaveBeenCalled()
    })

    // PR #3913 review note 1 — a WRITE failure while healing must not be
    // logged as "Failed to read persisted filters".
    it('logs a throwing self-heal write as a write failure, not a read failure', async () => {
      const stored = [{ kind: 'status', values: 'not-an-array' }]
      localStorage.setItem(STORAGE_KEY, JSON.stringify(stored))
      vi.mocked(logger.warn).mockClear()

      const setItemSpy = vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => {
        throw new Error('QuotaExceeded')
      })

      try {
        render(<StatefulHarness />)

        await waitFor(() => {
          expect(logger.warn).toHaveBeenCalledWith(
            'GraphFilterBar',
            'Failed to persist filters',
            { key: STORAGE_KEY },
            expect.any(Error),
          )
        })
        expect(logger.warn).not.toHaveBeenCalledWith(
          'GraphFilterBar',
          'Failed to read persisted filters',
          expect.anything(),
          expect.anything(),
        )
      } finally {
        setItemSpy.mockRestore()
      }
    })

    // PR #3913 review note 5 — the legacy (non-canonical, `type`-discriminated)
    // branch used to be a bare `parsed as GraphFilter[]` assertion: the exact
    // #3881 pattern. It must validate per-field like the canonical branch
    // above it, dropping invalid entries and logging the count instead of
    // trusting the parsed JSON outright.
    it('drops a legacy-shaped filter whose type is unrecognised, keeping the valid siblings, and logs the drop count', async () => {
      const stored: (GraphFilter | { type: string })[] = [
        { type: 'hasBacklinks', value: true },
        { type: 'totallyMadeUp' },
      ]
      localStorage.setItem(STORAGE_KEY, JSON.stringify(stored))
      vi.mocked(logger.warn).mockClear()

      const onChange = vi.fn<(filters: GraphFilter[]) => void>()
      render(<StatefulHarness onChange={onChange} />)

      await waitFor(() => {
        expect(onChange).toHaveBeenCalledWith([{ type: 'hasBacklinks', value: true }])
      })
      expect(logger.warn).toHaveBeenCalledWith(
        'GraphFilterBar',
        'Dropped invalid persisted legacy filters',
        { key: STORAGE_KEY, droppedCount: 1 },
      )
    })

    it('drops a legacy-shaped filter whose field is wrong-typed, keeping the valid siblings', async () => {
      const stored = [
        // `values` should be a string[]; this entry is malformed and must be dropped.
        { type: 'status', values: 'not-an-array' },
        { type: 'hasDueDate', value: true },
      ]
      localStorage.setItem(STORAGE_KEY, JSON.stringify(stored))

      const onChange = vi.fn<(filters: GraphFilter[]) => void>()
      render(<StatefulHarness onChange={onChange} />)

      await waitFor(() => {
        expect(onChange).toHaveBeenCalledWith([{ type: 'hasDueDate', value: true }])
      })
      // The malformed entry must not have reached the model as a status
      // filter (pill label shape, not the bare word — the add-filter
      // dropdown always has a "Status" option).
      expect(screen.queryByText(/Status:/)).not.toBeInTheDocument()
    })

    // The parent (GraphView) starts from the exclude-journal default;
    // only a space with nothing stored keeps it.
    describe('default excludeJournal filter', () => {
      const DEFAULT_FILTERS: GraphFilter[] = [{ type: 'excludeJournal', value: true }]
      const pill = () => screen.queryByRole('group', { name: 'Exclude journal pages' })

      it("keeps the parent's default when nothing is stored, without writing it", async () => {
        const onChange = vi.fn<(filters: GraphFilter[]) => void>()
        render(<StatefulHarness initialFilters={DEFAULT_FILTERS} onChange={onChange} />)

        expect(pill()).toBeInTheDocument()
        await waitFor(() => expect(onChange).not.toHaveBeenCalled())
        expect(localStorage.getItem(STORAGE_KEY)).toBeNull()
      })

      it('hydrates a stored [] as empty, replacing the default', async () => {
        localStorage.setItem(STORAGE_KEY, JSON.stringify([]))
        render(<StatefulHarness initialFilters={DEFAULT_FILTERS} />)

        await waitFor(() => expect(pill()).not.toBeInTheDocument())
      })

      it('a removed default stays removed on the next mount', async () => {
        const user = userEvent.setup()
        const first = render(<StatefulHarness initialFilters={DEFAULT_FILTERS} />)
        await user.click(
          screen.getByRole('button', { name: 'Remove Exclude journal pages filter' }),
        )
        await waitFor(() => expect(localStorage.getItem(STORAGE_KEY)).toBe(JSON.stringify([])))
        first.unmount()

        render(<StatefulHarness initialFilters={DEFAULT_FILTERS} />)
        await waitFor(() => expect(pill()).not.toBeInTheDocument())
      })

      it('round-trips through storage when kept alongside another filter', async () => {
        const user = userEvent.setup()
        const first = render(<StatefulHarness initialFilters={DEFAULT_FILTERS} />)
        await user.selectOptions(
          screen.getByLabelText(t('graph.filter.selectDimension')),
          'hasBacklinks',
        )
        await user.click(screen.getByRole('button', { name: t('graph.filter.apply') }))
        await waitFor(() => expect(localStorage.getItem(STORAGE_KEY)).not.toBeNull())
        first.unmount()

        render(<StatefulHarness />)
        expect(
          await screen.findByRole('group', { name: 'Exclude journal pages' }),
        ).toBeInTheDocument()
        expect(screen.getByText(/Has backlinks.*Yes/)).toBeInTheDocument()
      })
    })

    it('persists filter clears (writes empty array on Clear all)', async () => {
      const user = userEvent.setup()
      const stored: GraphFilter[] = [{ type: 'status', values: ['TODO'] }]
      localStorage.setItem(STORAGE_KEY, JSON.stringify(stored))

      render(<StatefulHarness />)
      await waitFor(() => {
        expect(screen.getByRole('button', { name: t('filter.clearAll') })).toBeInTheDocument()
      })

      await user.click(screen.getByRole('button', { name: t('filter.clearAll') }))

      await waitFor(() => {
        const raw = localStorage.getItem(STORAGE_KEY)
        expect(raw).toBe(JSON.stringify([]))
      })
    })
  })

  describe('on a phone', () => {
    beforeEach(() => {
      device.touch = true
      device.phone = true
    })
    afterEach(() => {
      device.touch = false
      device.phone = false
    })

    it.each([
      ['a tablet', true, false],
      ['a narrow window with a mouse', false, true],
    ])('is the bar, not the sheet, on %s', (_, touch, phone) => {
      device.touch = touch
      device.phone = phone
      render(<GraphFilterBar filters={[]} onFiltersChange={onFiltersChange} allTags={sampleTags} />)
      expect(screen.getByRole('button', { name: 'Add filter' })).toBeInTheDocument()
      expect(screen.queryByTestId('filters-button')).toBeNull()
    })

    it('switches the journal filter in the sheet and shows the added filters alone', async () => {
      const user = userEvent.setup()
      const onChange = vi.fn()
      const { baseElement } = render(
        <StatefulHarness
          initialFilters={[
            { type: 'excludeJournal', value: true },
            { type: 'status', values: ['TODO'] },
          ]}
          onChange={onChange}
        />,
      )
      const chips = screen.getAllByRole('button', { name: /^Remove / })
      expect(chips.map((chip) => chip.getAttribute('aria-label'))).toEqual([
        'Remove Status: TODO filter',
      ])
      expect(screen.queryByRole('button', { name: 'Add filter' })).toBeNull()

      await user.click(screen.getByRole('button', { name: 'Filters, 2 active' }))
      expect(screen.getByRole('button', { name: 'Add filter' })).toBeInTheDocument()
      const toggle = screen.getByRole('switch', { name: 'Exclude journal pages' })
      expect(toggle).toBeChecked()
      expect(await axe(baseElement)).toHaveNoViolations()
      await user.click(toggle)
      expect(onChange).toHaveBeenLastCalledWith([{ type: 'status', values: ['TODO'] }])
      await user.click(
        within(screen.getByRole('dialog', { name: 'Filters' })).getByRole('button', {
          name: 'Remove Status: TODO filter',
        }),
      )
      expect(onChange).toHaveBeenLastCalledWith([])
      await user.click(toggle)
      expect(onChange).toHaveBeenLastCalledWith([{ type: 'excludeJournal', value: true }])
    })

    it('says that links are missing without the sheet', () => {
      render(
        <GraphFilterBar
          filters={[]}
          onFiltersChange={onFiltersChange}
          allTags={sampleTags}
          edgesShown={10}
          edgesTotal={20}
          edgesTruncated
        />,
      )
      expect(screen.getByTestId('graph-edges-truncated')).toHaveTextContent(/10/)
      expect(document.querySelector('[data-slot="filter-bar-line"]')).toBeNull()
    })
  })
})
