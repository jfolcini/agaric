/**
 * Tests for GraphFilterBar component.
 */

import { invoke } from '@tauri-apps/api/core'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { mockInvokeCommands } from '@/__tests__/helpers/invoke'
import { GraphFilterBar } from '@/components/graph/GraphFilterBar'
import { canonicalToGraphFilters, type FilterPredicate } from '@/lib/filters/model'
import type { GraphFilter } from '@/lib/graph-filters'
import { t } from '@/lib/i18n'
import { logger } from '@/lib/logger'
import { useResolveStore } from '@/stores/resolve'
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

const device = vi.hoisted(() => ({ touch: false, phone: false }))
vi.mock('@/hooks/useIsTouch', () => ({ useIsTouch: () => device.touch }))
vi.mock('@/hooks/usePhoneLayout', () => ({ usePhoneLayout: () => device.phone }))

/** Stable empty default so the harness prop keeps referential equality across renders. */
const EMPTY_FILTERS: GraphFilter[] = []

// Stateful harness mirroring the parent contract in `GraphView` —
// holds the controlled `filters` state so the persistence effects can dispatch
// through `onFiltersChange` and re-render the component with the hydrated
// value.
function StatefulHarness({
  initialFilters = EMPTY_FILTERS,
  onChange,
}: {
  initialFilters?: GraphFilter[]
  onChange?: (filters: GraphFilter[]) => void
}): React.ReactElement {
  const [filters, setFilters] = useState<GraphFilter[]>(initialFilters)
  return (
    <GraphFilterBar
      filters={filters}
      onFiltersChange={(next) => {
        setFilters(next)
        onChange?.(next)
      }}
    />
  )
}

/** Opens *Add filter* and the form of `row`. */
async function openForm(user: ReturnType<typeof userEvent.setup>, row: string): Promise<void> {
  await user.click(screen.getByRole('button', { name: 'Add filter' }))
  await user.click(await screen.findByRole('button', { name: new RegExp(`^${row}`) }))
}

describe('GraphFilterBar', () => {
  let onFiltersChange: ReturnType<typeof vi.fn<(filters: GraphFilter[]) => void>>

  beforeEach(() => {
    onFiltersChange = vi.fn<(filters: GraphFilter[]) => void>()
    // Clear persisted filters between tests so localStorage state
    // from an earlier test (or the StatefulHarness write effect) does not
    // leak into the next run.
    localStorage.removeItem('agaric:graph-filters')
    useSpaceStore.setState({ currentSpaceId: null })
  })

  afterEach(() => {
    localStorage.removeItem('agaric:graph-filters')
  })

  it('renders the add-filter button and no pills when no filters are active', () => {
    render(<GraphFilterBar filters={[]} onFiltersChange={onFiltersChange} />)

    expect(screen.getByRole('button', { name: 'Add filter' })).toBeInTheDocument()
    expect(document.querySelector('[data-slot="filter-pill"]')).toBeNull()
    expect(screen.queryByRole('button', { name: t('filter.clearAll') })).not.toBeInTheDocument()
  })

  // An icon that labels a button sits inside it, not beside it.
  it('draws its funnel inside the Add filter button, with no standalone icon or label', () => {
    const { container } = render(<GraphFilterBar filters={[]} onFiltersChange={onFiltersChange} />)

    const addButton = screen.getByRole('button', { name: 'Add filter' })
    expect(addButton.querySelectorAll('svg')).toHaveLength(1)
    for (const icon of container.querySelectorAll('svg')) {
      expect(icon.closest('button')).not.toBeNull()
    }
    expect(screen.queryByText('Filters')).not.toBeInTheDocument()
  })

  describe('the menu', () => {
    async function openMenu(filters: GraphFilter[] = []) {
      const user = userEvent.setup()
      render(<GraphFilterBar filters={filters} onFiltersChange={onFiltersChange} />)
      await user.click(screen.getByRole('button', { name: 'Add filter' }))
      return { user, menu: await screen.findByRole('dialog', { name: 'Add filter' }) }
    }
    const row = (name: string) => screen.getByRole('button', { name: new RegExp(`^${name}`) })

    it('offers each filter once: those in use are left out', async () => {
      const { menu } = await openMenu([
        { type: 'status', values: ['TODO'] },
        { type: 'excludeJournal', value: true },
      ])
      const rows = within(menu).getAllByRole('button')
      expect(rows.map((r) => r.querySelector('span')?.textContent)).toEqual([
        'Tag',
        'Priority',
        'Has due date',
        'Has scheduled date',
        'Has incoming links',
        'Exclude templates',
      ])
    })

    it.each([
      ['Exclude templates', { type: 'excludeTemplates', value: true }],
      ['Exclude journal pages', { type: 'excludeJournal', value: true }],
    ])('%s is added at once', async (name, filter) => {
      const { user } = await openMenu()
      await user.click(row(name))
      expect(onFiltersChange.mock.calls).toEqual([[[filter]]])
    })

    it.each([
      ['Has incoming links', 'Yes', { type: 'hasBacklinks', value: true }],
      ['Has due date', 'No', { type: 'hasDueDate', value: false }],
      ['Has scheduled date', 'Yes', { type: 'hasScheduledDate', value: true }],
    ])('%s: %s is added when pressed', async (name, answer, filter) => {
      const { user } = await openMenu()
      await user.click(row(name))
      await user.click(screen.getByRole('button', { name: answer }))
      expect(onFiltersChange.mock.calls).toEqual([[[filter]]])
    })

    // An empty set would match everything.
    it.each([
      ['State', 'statusValue.TODO', { type: 'status', values: ['TODO'] }],
      ['Priority', 'priorityValue.2', { type: 'priority', values: ['2'] }],
    ])('%s is added with its ticked values, once there is one', async (name, value, filter) => {
      const { user } = await openMenu([{ type: 'hasDueDate', value: true }])
      await user.click(row(name))
      const add = screen.getByRole('button', { name: 'Add' })
      expect(add).toBeDisabled()
      await user.click(screen.getByRole('checkbox', { name: t(`graph.filter.${value}`) }))
      await user.click(add)
      expect(onFiltersChange.mock.calls).toEqual([[[{ type: 'hasDueDate', value: true }, filter]]])
    })

    it('Tag is added with every tag picked from the search', async () => {
      useSpaceStore.setState({ currentSpaceId: 'SPACE_A' })
      vi.mocked(invoke).mockImplementation(
        mockInvokeCommands({
          list_all_tags_in_space: () =>
            ['Work', 'Home', 'Garden'].map((name) => ({
              tag_id: `tag-${name}`,
              name,
              usage_count: 1,
              updated_at: '',
            })),
        }),
      )
      const { user } = await openMenu()
      await user.click(row('Tag'))
      const add = screen.getByRole('button', { name: 'Add' })
      expect(add).toBeDisabled()
      // A second press on a picked tag leaves it out again.
      for (const name of ['Work', 'Home', 'Garden', 'Garden']) {
        await user.click(await screen.findByRole('option', { name }))
      }
      expect(await axe(screen.getByRole('dialog'))).toHaveNoViolations()
      await user.click(add)
      expect(onFiltersChange.mock.calls).toEqual([
        [[{ type: 'tag', tagIds: ['tag-Work', 'tag-Home'] }]],
      ])
    })
  })

  it('renders a pill for each active filter', () => {
    const filters: GraphFilter[] = [
      { type: 'status', values: ['TODO'] },
      { type: 'hasDueDate', value: true },
    ]
    render(<GraphFilterBar filters={filters} onFiltersChange={onFiltersChange} />)

    // State pill label contains "State: TODO"
    expect(screen.getByText(/State.*TODO/)).toBeInTheDocument()
    // Has due date pill contains "Has due date: Yes"
    expect(screen.getByText(/Has due date.*Yes/)).toBeInTheDocument()
  })

  it('renders the "Clear all" button when filters are active', () => {
    const filters: GraphFilter[] = [{ type: 'status', values: ['TODO'] }]
    render(<GraphFilterBar filters={filters} onFiltersChange={onFiltersChange} />)

    expect(screen.getByRole('button', { name: t('filter.clearAll') })).toBeInTheDocument()
  })

  it('calls onFiltersChange with an empty array when Clear all is clicked', async () => {
    const user = userEvent.setup()
    const filters: GraphFilter[] = [
      { type: 'status', values: ['TODO'] },
      { type: 'priority', values: ['1'] },
    ]
    render(<GraphFilterBar filters={filters} onFiltersChange={onFiltersChange} />)

    await user.click(screen.getByRole('button', { name: t('filter.clearAll') }))
    expect(onFiltersChange).toHaveBeenCalledWith([])
  })

  it('calls onFiltersChange with the filter removed when pill remove is clicked', async () => {
    const user = userEvent.setup()
    const filters: GraphFilter[] = [
      { type: 'status', values: ['TODO'] },
      { type: 'hasDueDate', value: true },
    ]
    render(<GraphFilterBar filters={filters} onFiltersChange={onFiltersChange} />)

    const removeButtons = screen.getAllByRole('button', {
      name: /Remove.*filter/i,
    })
    await user.click(removeButtons[0] as HTMLElement)

    expect(onFiltersChange).toHaveBeenCalledTimes(1)
    const nextFilters = onFiltersChange.mock.calls[0]?.[0] as GraphFilter[]
    expect(nextFilters).toHaveLength(1)
  })

  it.each([
    [['T1'], 'Tag: garden'],
    [['T1', 'T2'], 'Tag: garden, roses'],
    [['T1', 'T2', 'T3'], 'Tag: garden and 2 more'],
  ])('names the tags of %j', (tagIds, label) => {
    useResolveStore.getState().batchSet(
      ['garden', 'roses', 'herbs'].map((title, i) => ({
        id: `T${i + 1}`,
        title,
        deleted: false,
      })),
    )
    render(<GraphFilterBar filters={[{ type: 'tag', tagIds }]} onFiltersChange={onFiltersChange} />)
    expect(screen.getByRole('group', { name: label })).toBeInTheDocument()
  })

  it('labels the excludeJournal pill, and removes it (#5370)', async () => {
    const user = userEvent.setup()
    const filters: GraphFilter[] = [{ type: 'excludeJournal', value: true }]
    const { container } = render(
      <GraphFilterBar filters={filters} onFiltersChange={onFiltersChange} />,
    )

    expect(screen.getByRole('group', { name: 'Exclude journal pages' })).toBeInTheDocument()
    expect(await axe(container)).toHaveNoViolations()

    await user.click(screen.getByRole('button', { name: 'Remove Exclude journal pages filter' }))
    expect(onFiltersChange).toHaveBeenCalledWith([])
  })

  it('shows filter count when filteredCount differs from totalCount', () => {
    const filters: GraphFilter[] = [{ type: 'status', values: ['TODO'] }]
    render(
      <GraphFilterBar
        filters={filters}
        onFiltersChange={onFiltersChange}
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
  // makes per-node backlink counts (and the "Has incoming links" filter)
  // unreliable; the truncation notice must say so.
  it('extends the edge-truncation notice to say backlink counts are unavailable', () => {
    render(
      <GraphFilterBar
        filters={[]}
        onFiltersChange={onFiltersChange}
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
        edgesShown={1200}
        edgesTotal={1200}
        edgesTruncated={false}
      />,
    )

    expect(screen.queryByTestId('graph-edges-truncated')).not.toBeInTheDocument()
  })

  it('hides the edge-truncation notice when the counts are not provided', () => {
    render(<GraphFilterBar filters={[]} onFiltersChange={onFiltersChange} edgesTruncated />)

    expect(screen.queryByTestId('graph-edges-truncated')).not.toBeInTheDocument()
  })

  it('renders the truncation notice alongside the "showing N of M pages" count', () => {
    const filters: GraphFilter[] = [{ type: 'status', values: ['TODO'] }]
    render(
      <GraphFilterBar
        filters={filters}
        onFiltersChange={onFiltersChange}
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

  it('renders an aria-live region announcing the active filter count', () => {
    const filters: GraphFilter[] = [
      { type: 'status', values: ['TODO'] },
      { type: 'priority', values: ['1'] },
    ]
    const { container } = render(
      <GraphFilterBar filters={filters} onFiltersChange={onFiltersChange} />,
    )
    const liveRegion = container.querySelector('[aria-live="polite"]')
    expect(liveRegion).not.toBeNull()
  })

  it('has no a11y violations with no filters', async () => {
    const { container } = render(<GraphFilterBar filters={[]} onFiltersChange={onFiltersChange} />)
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
        totalCount={10}
        filteredCount={3}
      />,
    )
    await waitFor(async () => {
      const results = await axe(container)
      expect(results).toHaveNoViolations()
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
        expect(screen.getByText(/State.*TODO/)).toBeInTheDocument()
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
        await openForm(user, 'State')
        await user.click(screen.getByRole('checkbox', { name: t('graph.filter.statusValue.DONE') }))
        await user.click(screen.getByRole('button', { name: 'Add' }))
        await waitFor(() => expect(localStorage.getItem(keyB)).not.toBeNull())
        expect(screen.queryByText(/State.*TODO/)).not.toBeInTheDocument()
        expect(localStorage.getItem(keyA)).toBe(listA)
        inB.unmount()

        useSpaceStore.setState({ currentSpaceId: 'SPACE_A' })
        render(<StatefulHarness />)
        expect(await screen.findByText(/State.*TODO/)).toBeInTheDocument()
      } finally {
        useSpaceStore.setState({ currentSpaceId: null })
        localStorage.removeItem(keyA)
        localStorage.removeItem(keyB)
      }
    })

    it('writes the active filter list to localStorage on every change', async () => {
      const user = userEvent.setup()
      render(<StatefulHarness />)

      // Add a status=TODO filter through the menu.
      await openForm(user, 'State')
      await user.click(screen.getByRole('checkbox', { name: t('graph.filter.statusValue.TODO') }))
      await user.click(screen.getByRole('button', { name: 'Add' }))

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
        expect(screen.getByText(/State.*TODO/)).toBeInTheDocument()
      })
      first.unmount()

      // Second mount — fresh `useState([])` in the harness; if persistence
      // works, the component should re-hydrate from localStorage and the
      // pills should reappear.
      render(<StatefulHarness />)
      await waitFor(() => {
        expect(screen.getByText(/State.*TODO/)).toBeInTheDocument()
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
        expect(screen.getByText(/State.*TODO/)).toBeInTheDocument()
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
      // dropdown always has a plain "State" option, so match on the pill's
      // "State: …" label shape, not the bare word.)
      expect(screen.queryByText(/State:/)).not.toBeInTheDocument()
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
      // dropdown always has a "State" option).
      expect(screen.queryByText(/State:/)).not.toBeInTheDocument()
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
        await openForm(user, 'Has incoming links')
        await user.click(screen.getByRole('button', { name: 'Yes' }))
        await waitFor(() => expect(localStorage.getItem(STORAGE_KEY)).not.toBeNull())
        first.unmount()

        render(<StatefulHarness />)
        expect(
          await screen.findByRole('group', { name: 'Exclude journal pages' }),
        ).toBeInTheDocument()
        expect(screen.getByText(/Has incoming links.*Yes/)).toBeInTheDocument()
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
      render(<GraphFilterBar filters={[]} onFiltersChange={onFiltersChange} />)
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
        'Remove State: TODO filter',
      ])
      expect(screen.queryByRole('button', { name: 'Add filter' })).toBeNull()

      await user.click(screen.getByRole('button', { name: 'Filters, 1 active' }))
      expect(screen.getByRole('button', { name: 'Add filter' })).toBeInTheDocument()
      const toggle = screen.getByRole('switch', { name: 'Exclude journal pages' })
      expect(toggle).toBeChecked()
      expect(await axe(baseElement)).toHaveNoViolations()
      await user.click(toggle)
      expect(onChange).toHaveBeenLastCalledWith([{ type: 'status', values: ['TODO'] }])
      await user.click(
        within(screen.getByRole('dialog', { name: 'Filters' })).getByRole('button', {
          name: 'Remove State: TODO filter',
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
