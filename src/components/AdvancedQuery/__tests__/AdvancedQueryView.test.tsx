import type { InvokeArgs } from '@tauri-apps/api/core'
import { invoke } from '@tauri-apps/api/core'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { AdvancedQueryView } from '@/components/AdvancedQuery/AdvancedQueryView'
import type {
  ActiveBlockRow,
  AdvancedQueryRequest,
  AdvancedQueryResponse,
  FilterPrimitive,
  GroupSpec,
} from '@/lib/bindings'
import { _resetBlockPropertyEventsForTest } from '@/lib/block-property-events'
import { t } from '@/lib/i18n'
import { queryClient } from '@/lib/query-client'
import { loadSavedViews } from '@/lib/saved-views'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { seedBlocks } from '@/lib/tauri-mock/seed'
import { SEED_IDS } from '@/lib/tauri-mock/seed'
import { selectAdvancedQueryControlsForSpace, useAdvancedQueryStore } from '@/stores/advancedQuery'
import { useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'

const mockedInvoke = vi.mocked(invoke)

const SPACE_ID = 'SPACE_A'

/** Build a `QueryResultRow`-shaped row (ActiveBlockRow + optional score). */
function makeRow(overrides: Partial<ActiveBlockRow> = {}): ActiveBlockRow & { score: null } {
  return {
    id: 'BLK001',
    block_type: 'content',
    content: 'Hello world',
    parent_id: 'PAGE001',
    position: 0,
    deleted_at: null,
    todo_state: null,
    priority: null,
    due_date: null,
    scheduled_date: null,
    page_id: 'PAGE001',
    score: null,
    ...overrides,
  }
}

function makeResponse(over: Partial<AdvancedQueryResponse> = {}): AdvancedQueryResponse {
  return { rows: [], nextCursor: null, hasMore: false, totalCount: 0, ...over }
}

/**
 * The space's tags, as the id-emitting Tag facet picker lists them.
 * `seededTagId(name)` is the ULID a leaf built by picking `name` compiles to.
 */
const TAG_ROWS = [
  { tag_id: '01JTAGTOP', name: 'top', usage_count: 1, updated_at: null },
  { tag_id: '01JTAGNESTED', name: 'nested', usage_count: 1, updated_at: null },
  { tag_id: '01JTAGPROJECT', name: 'project', usage_count: 1, updated_at: null },
  { tag_id: '01JTAGA', name: 'a', usage_count: 1, updated_at: null },
  { tag_id: '01JTAGB', name: 'b', usage_count: 1, updated_at: null },
  { tag_id: '01JTAGGONE', name: 'gone', usage_count: 1, updated_at: null },
]
function seededTagId(name: string): string {
  const row = TAG_ROWS.find((r) => r.name === name)
  if (!row) throw new Error(`no seeded tag named ${name}`)
  return row.tag_id
}

/**
 * Route IPC by command. `run_advanced_query` resolves the supplied response;
 * `batch_resolve` resolves a single title so the result rows render a page link.
 */
function routeInvoke(response: AdvancedQueryResponse): void {
  mockedInvoke.mockImplementation(async (cmd) => {
    if (cmd === 'run_advanced_query') return response
    if (cmd === 'batch_resolve') return [{ id: 'PAGE001', title: 'Parent page' }]
    // The Tag facet is an id-emitting picker; serve the space's tags
    // so a leaf can be added by NAME and compiles to the tag's ULID.
    if (cmd === 'list_all_tags_in_space') return TAG_ROWS
    // The space's saved views: none.
    if (cmd === 'query_by_property') {
      return { items: [], next_cursor: null, has_more: false, total_count: null }
    }
    return null
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  // `useAdvancedQuery` runs through the module-level TanStack singleton; clear
  // its cache so a prior test's cached pages can't satisfy this test's query.
  queryClient.clear()
  useSpaceStore.setState({ currentSpaceId: SPACE_ID })
  useAdvancedQueryStore.setState({
    filtersBySpace: {},
    buildersBySpace: {},
    controlsBySpace: {},
    nextAddId: 0,
  })
  // Tags are preloaded into the resolve cache on boot in production; seed it
  // so an id-carrying tag chip renders the tag NAME.
  useResolveStore.setState({ cache: new Map(), version: 0 })
  useResolveStore
    .getState()
    .batchSet(TAG_ROWS.map((r) => ({ id: r.tag_id, title: r.name, deleted: false })))
  routeInvoke(makeResponse())
})

afterEach(() => {
  useAdvancedQueryStore.setState({
    filtersBySpace: {},
    buildersBySpace: {},
    controlsBySpace: {},
    nextAddId: 0,
  })
})

/** Unfold the form, which a query that has run opens folded. */
async function unfoldForm(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  await user.click(screen.getByRole('button', { name: t('advancedQuery.form.edit') }))
}

/** The builder's root group, where a condition's chip is (the summary repeats its label). */
function builder(): ReturnType<typeof within> {
  return within(screen.getByRole('group', { name: 'Filter' }))
}

describe('AdvancedQueryView', () => {
  // Initial load (no prior results to keep on screen) renders a
  // list-shaped LoadingSkeleton mirroring QueryResultList rows, not a bare
  // centered spinner.
  it('shows a list-shaped loading skeleton on initial load', () => {
    mockedInvoke.mockImplementation(() => new Promise(() => {})) // never resolves

    const { container } = render(<AdvancedQueryView />)

    const resultsPane = container.querySelector('.advanced-query-results')
    expect(resultsPane).toBeTruthy()
    const skeletons = resultsPane?.querySelectorAll('[data-slot="skeleton"]')
    expect(skeletons?.length).toBe(5)
    expect(resultsPane?.querySelector('[data-slot="spinner"]')).not.toBeInTheDocument()
  })

  it('runs the engine on mount with an empty conjunction and shows the empty state', async () => {
    render(<AdvancedQueryView />)

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('run_advanced_query', {
        request: {
          spaceId: SPACE_ID,
          filter: { type: 'And', children: [] },
          limit: 50,
        },
      })
    })
    expect(await screen.findByText('No blocks match these filters')).toBeInTheDocument()
  })

  it('explains the view in one line, and an empty filter in plain words (#6548)', async () => {
    render(<AdvancedQueryView />)
    await screen.findByText('No blocks match these filters')

    expect(screen.getByText(t('advancedQuery.description'))).toBeInTheDocument()
    expect(screen.getAllByText(t('advancedQuery.builder.emptyGroupAnd'))).toHaveLength(1)

    // A text narrows it, so not every block matches.
    act(() => useAdvancedQueryStore.getState().setFulltext(SPACE_ID, 'roadmap'))
    expect(screen.queryByText(t('advancedQuery.builder.emptyGroupAnd'))).not.toBeInTheDocument()
    expect(screen.getByTestId('advanced-query-summary')).toHaveTextContent(/^text “roadmap”$/)
  })

  it('opens a query that has run on its results, the form folded under its summary (#7040)', async () => {
    const store = useAdvancedQueryStore.getState()
    store.addLeaf(SPACE_ID, [], { type: 'Tag', tag: seededTagId('project') })
    store.setSort(SPACE_ID, [{ source: { type: 'Column', name: 'created' }, desc: true }])
    const user = userEvent.setup()
    const { container } = render(<AdvancedQueryView />)
    await screen.findByText('No blocks match these filters')

    const edit = screen.getByRole('button', { name: t('advancedQuery.form.edit') })
    expect(edit).toHaveAttribute('aria-expanded', 'false')
    expect(screen.getByTestId('advanced-query-summary')).toHaveTextContent(
      'tag: project · sorted by Created ↓',
    )
    expect(screen.queryByRole('group', { name: 'Filter' })).not.toBeInTheDocument()
    await waitFor(async () => {
      expect(await axe(container)).toHaveNoViolations()
    })

    await user.click(edit)
    expect(edit).toHaveAttribute('aria-expanded', 'true')
    expect(builder().getByText('tag: project')).toBeInTheDocument()
  })

  it('says how groups are split and sorted while a grouping without a board shows the list', async () => {
    const store = useAdvancedQueryStore.getState()
    store.setGroupBy(SPACE_ID, {
      key: { type: 'Page' },
      inner: { type: 'State' },
      sort: { aggregate: null, desc: false },
    })
    store.setView(SPACE_ID, 'board')
    render(<AdvancedQueryView />)
    expect(await screen.findByTestId('advanced-query-summary')).toHaveTextContent(
      'grouped by Page › State',
    )
  })

  it('renders matched rows and the total count', async () => {
    routeInvoke(
      makeResponse({
        rows: [makeRow({ id: 'BLK_A', content: 'First match' })],
        totalCount: 1,
      }),
    )
    render(<AdvancedQueryView />)

    expect(await screen.findByText('First match')).toBeInTheDocument()
    expect(screen.getByTestId('advanced-query-total')).toHaveTextContent('1 matching block')
  })

  // While a changed query is read: announce loading via a polite live region and keep the
  // prior results mounted (dimmed + aria-busy) instead of blanking to a spinner.
  it('announces "Searching…" via a polite live region while a query is in flight', async () => {
    let resolveFetch: () => void = () => {}
    mockedInvoke.mockImplementation(async (cmd) => {
      if (cmd === 'run_advanced_query') {
        return new Promise<AdvancedQueryResponse>((resolve) => {
          resolveFetch = () => resolve(makeResponse())
        })
      }
      if (cmd === 'query_by_property') return { items: [], next_cursor: null, has_more: false }
      return null
    })
    render(<AdvancedQueryView />)

    // While the fetch is pending, the status region announces the search.
    expect(await screen.findByTestId('advanced-query-status')).toHaveTextContent(
      t('advancedQuery.searching'),
    )

    // Resolving the fetch clears the announcement.
    resolveFetch()
    await waitFor(() => expect(screen.getByTestId('advanced-query-status')).toHaveTextContent(''))
  })

  it('keeps prior results mounted with aria-busy while a changed query is read (no full-pane spinner)', async () => {
    const user = userEvent.setup()
    let call = 0
    let resolveRefetch: () => void = () => {}
    mockedInvoke.mockImplementation(async (cmd) => {
      if (cmd === 'run_advanced_query') {
        call += 1
        if (call === 1) {
          return makeResponse({
            rows: [makeRow({ id: 'BLK_A', content: 'First match' })],
            totalCount: 1,
          })
        }
        return new Promise<AdvancedQueryResponse>((resolve) => {
          resolveRefetch = () =>
            resolve(
              makeResponse({
                rows: [makeRow({ id: 'BLK_B', content: 'Second match' })],
                totalCount: 1,
              }),
            )
        })
      }
      if (cmd === 'batch_resolve') return [{ id: 'PAGE001', title: 'Parent page' }]
      if (cmd === 'query_by_property') return { items: [], next_cursor: null, has_more: false }
      return null
    })
    render(<AdvancedQueryView />)
    expect(await screen.findByText('First match')).toBeInTheDocument()

    // Trigger a (debounced) refetch; the second fetch stays pending.
    await user.type(screen.getByTestId('advanced-query-fulltext'), 'x')

    // While refetching, the prior row is still on screen and its container is
    // marked aria-busy — it is NOT replaced by a bare spinner.
    await waitFor(() => {
      expect(screen.getByText('First match')).toBeInTheDocument()
      const results = screen.getByTestId('advanced-query-total').closest('[aria-busy]')
      expect(results).toHaveAttribute('aria-busy', 'true')
    })

    // Completing the refetch swaps in the new results.
    resolveRefetch()
    expect(await screen.findByText('Second match')).toBeInTheDocument()
  })

  /** Add a `tag: <value>` leaf into the root group via the Add-filter popover. */
  async function addTagLeaf(user: ReturnType<typeof userEvent.setup>, tag: string): Promise<void> {
    await user.click(screen.getByRole('button', { name: 'Add filter' }))
    // Scope to the facet popover dialog — "Tag" also appears as a group-by
    // option, so the bare-text lookup is ambiguous.
    const popover = await screen.findByRole('dialog')
    await user.click(within(popover).getByText('Tag'))
    await user.click(await within(popover).findByRole('option', { name: tag }))
  }

  it('adds a tag leaf and re-runs the query wrapping it as an And of a Leaf', async () => {
    const user = userEvent.setup()
    render(<AdvancedQueryView />)
    // Wait for the initial (empty-builder) fetch to settle.
    await screen.findByText('No blocks match these filters')

    await addTagLeaf(user, 'project')

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('run_advanced_query', {
        request: {
          spaceId: SPACE_ID,
          filter: {
            type: 'And',
            children: [{ type: 'Leaf', primitive: { type: 'Tag', tag: seededTagId('project') } }],
          },
          limit: 50,
        },
      })
    })
    // The leaf chip is visible in the builder.
    expect(builder().getByText('tag: project')).toBeInTheDocument()
  })

  it('keeps the combinator when the active segment is clicked again', async () => {
    const user = userEvent.setup()
    render(<AdvancedQueryView />)
    await screen.findByText('No blocks match these filters')

    await addTagLeaf(user, 'a')
    // One condition has nothing to be joined to.
    expect(screen.queryByRole('radio', { name: 'All' })).not.toBeInTheDocument()
    await addTagLeaf(user, 'b')

    // Radix reports re-clicking the active segment as a deselect (''); the
    // combinator must stay on one of And / Or.
    await user.click(screen.getByRole('radio', { name: 'All' }))
    expect(screen.getByRole('radio', { name: 'All' })).toHaveAttribute('aria-checked', 'true')

    await user.click(screen.getByRole('radio', { name: 'Any' }))
    await user.click(screen.getByRole('radio', { name: 'Any' }))
    expect(screen.getByRole('radio', { name: 'Any' })).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByRole('radio', { name: 'All' })).toHaveAttribute('aria-checked', 'false')
  })

  it('does NOT offer the Pages-only facets (Orphan/Stub/No inbound links)', async () => {
    const user = userEvent.setup()
    render(<AdvancedQueryView />)
    await screen.findByText('No blocks match these filters')

    await user.click(screen.getByRole('button', { name: 'Add filter' }))
    const popover = await screen.findByRole('dialog')
    // Shared facet is present…
    expect(within(popover).getByText('Tag')).toBeInTheDocument()
    // …but the Pages-only facet is gated out.
    expect(within(popover).queryByText('Orphan')).not.toBeInTheDocument()
  })

  it('toggles the root combinator to Or and re-runs the query', async () => {
    const user = userEvent.setup()
    render(<AdvancedQueryView />)
    await screen.findByText('No blocks match these filters')

    await addTagLeaf(user, 'a')
    await addTagLeaf(user, 'b')

    // The combinator is a single-select ToggleGroup: All is the active segment.
    expect(
      screen.getByRole('radiogroup', { name: t('advancedQuery.builder.opLabel') }),
    ).toHaveAttribute('data-slot', 'toggle-group')
    expect(screen.getByRole('radio', { name: 'All' })).toHaveAttribute('data-state', 'on')

    // Flip the root group's combinator from All (And) to Any (Or).
    await user.click(screen.getByRole('radio', { name: 'Any' }))
    expect(screen.getByRole('radio', { name: 'Any' })).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByRole('radio', { name: 'Any' })).toHaveAttribute('data-state', 'on')
    expect(screen.getByRole('radio', { name: 'All' })).toHaveAttribute('aria-checked', 'false')

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('run_advanced_query', {
        request: {
          spaceId: SPACE_ID,
          filter: {
            type: 'Or',
            children: [
              { type: 'Leaf', primitive: { type: 'Tag', tag: seededTagId('a') } },
              { type: 'Leaf', primitive: { type: 'Tag', tag: seededTagId('b') } },
            ],
          },
          limit: 50,
        },
      })
    })
  })

  it('negates the root group, wrapping the compiled expr in Not', async () => {
    const user = userEvent.setup()
    render(<AdvancedQueryView />)
    await screen.findByText('No blocks match these filters')

    await addTagLeaf(user, 'a')
    await addTagLeaf(user, 'b')
    // The root group's NOT toggle is the first NOT button on the surface.
    await user.click(screen.getAllByRole('button', { name: 'NOT' })[0] as HTMLElement)

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('run_advanced_query', {
        request: {
          spaceId: SPACE_ID,
          filter: {
            type: 'Not',
            child: {
              type: 'And',
              children: ['a', 'b'].map((name) => ({
                type: 'Leaf',
                primitive: { type: 'Tag', tag: seededTagId(name) },
              })),
            },
          },
          limit: 50,
        },
      })
    })
  })

  it('adds a nested group with its own leaf and compiles the tree', async () => {
    const user = userEvent.setup()
    render(<AdvancedQueryView />)
    await screen.findByText('No blocks match these filters')

    await addTagLeaf(user, 'top')
    // "+ Group" appends an empty And sub-group to the root.
    await user.click(screen.getByRole('button', { name: 'Add group' }))

    // The nested group renders at depth 1. Add a leaf into it via the nested
    // group's OWN Add-filter button (scoped to the depth-1 group section).
    const nestedGroup = await waitFor(() => {
      const g = screen.getAllByTestId('filter-group').find((el) => el.dataset['depth'] === '1')
      if (!g) throw new Error('nested group not yet rendered')
      return g
    })
    await user.click(within(nestedGroup).getByRole('button', { name: 'Add filter' }))
    const popover = await screen.findByRole('dialog')
    await user.click(within(popover).getByText('Tag'))
    await user.click(await within(popover).findByRole('option', { name: 'nested' }))

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('run_advanced_query', {
        request: {
          spaceId: SPACE_ID,
          filter: {
            type: 'And',
            children: [
              { type: 'Leaf', primitive: { type: 'Tag', tag: seededTagId('top') } },
              {
                type: 'And',
                children: [
                  { type: 'Leaf', primitive: { type: 'Tag', tag: seededTagId('nested') } },
                ],
              },
            ],
          },
          limit: 50,
        },
      })
    })
    // Two groups now render (root + nested).
    expect(screen.getAllByTestId('filter-group').length).toBe(2)
  })

  it('removes a leaf, returning the compiled expr to an empty conjunction', async () => {
    const user = userEvent.setup()
    render(<AdvancedQueryView />)
    await screen.findByText('No blocks match these filters')

    await addTagLeaf(user, 'gone')
    expect(builder().getByText('tag: gone')).toBeInTheDocument()

    // Remove the leaf via its pill remove control.
    await user.click(screen.getByRole('button', { name: 'Remove condition' }))

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenLastCalledWith('run_advanced_query', {
        request: {
          spaceId: SPACE_ID,
          filter: { type: 'And', children: [] },
          limit: 50,
        },
      })
    })
    expect(screen.queryByText('tag: gone')).not.toBeInTheDocument()
  })

  it('paginates via load-more, carrying the cursor', async () => {
    const user = userEvent.setup()
    // First page has more; second page completes.
    mockedInvoke.mockImplementation(async (cmd, args) => {
      if (cmd === 'run_advanced_query') {
        const cursor = (args as { request: { cursor?: string } }).request.cursor
        if (cursor === 'CUR1') {
          return makeResponse({ rows: [makeRow({ id: 'BLK_B', content: 'Second page' })] })
        }
        return makeResponse({
          rows: [makeRow({ id: 'BLK_A', content: 'First page' })],
          nextCursor: 'CUR1',
          hasMore: true,
          totalCount: 2,
        })
      }
      if (cmd === 'batch_resolve') return [{ id: 'PAGE001', title: 'Parent page' }]
      return null
    })
    render(<AdvancedQueryView />)

    expect(await screen.findByText('First page')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /load more/i }))

    expect(await screen.findByText('Second page')).toBeInTheDocument()
    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('run_advanced_query', {
        request: {
          spaceId: SPACE_ID,
          filter: { type: 'And', children: [] },
          limit: 50,
          cursor: 'CUR1',
        },
      })
    })
  })

  it('surfaces a backend error and retries', async () => {
    const user = userEvent.setup()
    // Fail only the engine call on first run.
    let engineFailed = false
    mockedInvoke.mockImplementation(async (cmd) => {
      if (cmd === 'run_advanced_query' && !engineFailed) {
        engineFailed = true
        throw new Error('engine exploded')
      }
      if (cmd === 'run_advanced_query') return makeResponse()
      return null
    })
    render(<AdvancedQueryView />)

    const alert = await screen.findByRole('alert')
    expect(within(alert).getByText('engine exploded')).toBeInTheDocument()

    // Retry — IPC now succeeds and the error clears.
    routeInvoke(makeResponse())
    await user.click(within(alert).getByRole('button', { name: 'Retry' }))
    expect(await screen.findByText('No blocks match these filters')).toBeInTheDocument()
  })

  it('has no a11y violations', async () => {
    const { container } = render(<AdvancedQueryView />)
    await screen.findByText('No blocks match these filters')
    await waitFor(
      async () => {
        expect(await axe(container)).toHaveNoViolations()
      },
      { timeout: 5000 },
    )
  })

  // --- D2 controls --------------------------------------------------------

  it('renders the D2 controls bar (full-text / sort / group-by / aggregates)', async () => {
    render(<AdvancedQueryView />)
    await screen.findByText('No blocks match these filters')

    expect(screen.getByTestId('advanced-query-fulltext')).toBeInTheDocument()
    expect(screen.getByLabelText('Group by')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: t('advancedQuery.sort.add') })).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: t('advancedQuery.aggregate.add') }),
    ).toBeInTheDocument()
  })

  it('typing a debounced full-text term sends fulltext in the request', async () => {
    const user = userEvent.setup()
    render(<AdvancedQueryView />)
    await screen.findByText('No blocks match these filters')

    await user.type(screen.getByTestId('advanced-query-fulltext'), 'roadmap')

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('run_advanced_query', {
        request: {
          spaceId: SPACE_ID,
          filter: { type: 'And', children: [] },
          limit: 50,
          fulltext: 'roadmap',
        },
      })
    })
  })

  it('only offers the Relevance sort option once a full-text term is set', async () => {
    const user = userEvent.setup()
    render(<AdvancedQueryView />)
    await screen.findByText('No blocks match these filters')

    // Add a sort key — with no full-text term, Relevance is absent.
    await user.click(screen.getByRole('button', { name: t('advancedQuery.sort.add') }))
    const sourceSelect = screen.getByLabelText('Sort field') as HTMLSelectElement
    const optionTexts = (): string[] => Array.from(sourceSelect.options).map((o) => o.text)
    expect(optionTexts()).not.toContain('Relevance')

    // Set a full-text term → Relevance becomes available.
    await user.type(screen.getByTestId('advanced-query-fulltext'), 'q')
    await waitFor(() => {
      expect(optionTexts()).toContain('Relevance')
    })
  })

  it('renders a global aggregate summary in flat mode', async () => {
    routeInvoke(
      makeResponse({
        rows: [makeRow({ id: 'BLK_A', content: 'Row' })],
        totalCount: 1,
        aggregates: [{ op: 'count', value: null, count: 5 }],
      }),
    )
    render(<AdvancedQueryView />)

    const summary = await screen.findByTestId('advanced-query-aggregate-summary')
    expect(within(summary).getByText('Count: 5')).toBeInTheDocument()
  })

  it('renders grouped results with per-group count and aggregate chips', async () => {
    routeInvoke(
      makeResponse({
        rows: [],
        groups: [
          {
            key: 'project',
            count: 2,
            members: [makeRow({ id: 'BLK_M', content: 'Member row' })],
            aggregates: [
              { op: 'count', value: null, count: 2 },
              { op: 'sum', value: 540, count: null },
            ],
          },
        ],
        totalCount: 1,
      }),
    )
    // Seed a group-by so the hook runs the GROUPED path on first fetch.
    useAdvancedQueryStore.setState({
      controlsBySpace: {
        [SPACE_ID]: {
          fulltext: '',
          sort: [],
          groupBy: { key: { type: 'Tag' } },
          aggregates: [
            { op: 'count', target: null },
            { op: 'sum', target: { type: 'Property', key: 'cost' } },
          ],
          view: 'list',
          columns: null,
          columnFilters: [],
        },
      },
    })
    render(<AdvancedQueryView />)

    const group = await screen.findByTestId('advanced-query-group-section')
    expect(within(group).getByText('project')).toBeInTheDocument()
    expect(within(group).getByText('2 blocks')).toBeInTheDocument()
    // Its summaries by name, but the count of every row, which the header has.
    expect(
      within(group)
        .getAllByTestId('advanced-query-aggregate-chip')
        .map((chip) => chip.textContent),
    ).toEqual(['Sum of Cost: 540'])
    // Previewed member row renders via the shared result list.
    expect(within(group).getByText('Member row')).toBeInTheDocument()
  })

  it('labels the grouped total as a group count, not a block count', async () => {
    // Grouped mode's totalCount is the number of groups; the six members span
    // three groups.
    routeInvoke(
      makeResponse({
        rows: [],
        groups: [
          { key: 'a', count: 3, members: [makeRow({ id: 'BLK_A' })] },
          { key: 'b', count: 2, members: [makeRow({ id: 'BLK_B' })] },
          { key: 'c', count: 1, members: [makeRow({ id: 'BLK_C' })] },
        ],
        totalCount: 3,
      }),
    )
    useAdvancedQueryStore.setState({
      controlsBySpace: {
        [SPACE_ID]: {
          fulltext: '',
          sort: [],
          groupBy: { key: { type: 'Tag' } },
          aggregates: [],
          view: 'list',
          columns: null,
          columnFilters: [],
        },
      },
    })
    render(<AdvancedQueryView />)

    expect(await screen.findByTestId('advanced-query-total')).toHaveTextContent('3 groups')
  })

  it('resolves a Tag group-key id to its title in the header (#1447)', async () => {
    const tagId = '01J000000000000000000TAG00'
    mockedInvoke.mockImplementation(async (cmd, args) => {
      if (cmd === 'run_advanced_query') {
        return makeResponse({
          rows: [],
          groups: [{ key: tagId, count: 2, members: [makeRow({ id: 'BLK_M' })] }],
          totalCount: 1,
        })
      }
      if (cmd === 'batch_resolve') {
        // The hook folds the Tag group key into the SAME batch_resolve call as
        // the member rows' page ids — assert both ids are requested.
        const ids = (args as { ids: string[] }).ids
        expect(ids).toContain(tagId)
        return [
          { id: tagId, title: 'project' },
          { id: 'PAGE001', title: 'Parent page' },
        ]
      }
      return null
    })
    useAdvancedQueryStore.setState({
      controlsBySpace: {
        [SPACE_ID]: {
          fulltext: '',
          sort: [],
          groupBy: { key: { type: 'Tag' } },
          aggregates: [
            { op: 'count', target: null },
            { op: 'sum', target: { type: 'Property', key: 'cost' } },
          ],
          view: 'list',
          columns: null,
          columnFilters: [],
        },
      },
    })
    render(<AdvancedQueryView />)

    const group = await screen.findByTestId('advanced-query-group-section')
    // Header shows the resolved tag title, not the raw id.
    expect(within(group).getByTestId('advanced-query-group-key')).toHaveTextContent('project')
    expect(within(group).queryByText(tagId)).not.toBeInTheDocument()
  })

  it('shows the empty state in grouped mode when there are no groups', async () => {
    routeInvoke(makeResponse({ rows: [], groups: [], totalCount: 0 }))
    // Pre-seed a group-by so the very first fetch is grouped.
    useAdvancedQueryStore.setState({
      controlsBySpace: {
        [SPACE_ID]: {
          fulltext: '',
          sort: [],
          groupBy: { key: { type: 'Tag' } },
          aggregates: [],
          view: 'list',
          columns: null,
          columnFilters: [],
        },
      },
    })
    render(<AdvancedQueryView />)

    expect(await screen.findByText('No blocks match these filters')).toBeInTheDocument()
  })

  it('has no a11y violations with grouped results and aggregates rendered', async () => {
    routeInvoke(
      makeResponse({
        rows: [],
        groups: [
          {
            key: 'project',
            count: 1,
            // No parent_id/page_id ⇒ no nested PageLink in the member row, so
            // the axe audit targets MY grouped structure (headers + aggregate
            // chips + controls), not QueryResultRow's pre-existing
            // nested-interactive row-with-link pattern.
            members: [
              makeRow({ id: 'BLK_M', content: 'Member row', parent_id: null, page_id: null }),
            ],
            aggregates: [{ op: 'count', value: null, count: 1 }],
          },
        ],
        totalCount: 1,
        aggregates: [{ op: 'count', value: null, count: 1 }],
      }),
    )
    useAdvancedQueryStore.setState({
      controlsBySpace: {
        [SPACE_ID]: {
          fulltext: '',
          sort: [],
          groupBy: { key: { type: 'Tag' } },
          aggregates: [],
          view: 'list',
          columns: null,
          columnFilters: [],
        },
      },
    })
    const { container } = render(<AdvancedQueryView />)
    await screen.findByTestId('advanced-query-group-section')
    await waitFor(
      async () => {
        expect(await axe(container)).toHaveNoViolations()
      },
      { timeout: 5000 },
    )
  })

  it('opens a result under its page title, not as an untitled page', async () => {
    const user = userEvent.setup()
    const onNavigate = vi.fn()
    routeInvoke(makeResponse({ rows: [makeRow()], totalCount: 1 }))
    render(<AdvancedQueryView onNavigate={onNavigate} />)

    await user.click(await screen.findByRole('listitem', { name: /Hello world/ }))
    expect(onNavigate).toHaveBeenCalledExactlyOnceWith('PAGE001', 'Parent page')
  })

  // ── #6542 — the board. ─────────────────────────────────────────────────────
  describe('table view (#7856)', () => {
    const SPACE = SEED_IDS.SPACE_PERSONAL
    const add = async (content: string, rating: number, author?: string) => {
      const id = (await dispatch('create_page_in_space', {
        parentId: null,
        content,
        spaceId: SPACE,
      })) as string
      const set = (key: string, value: Record<string, unknown>) =>
        dispatch('set_property', { blockId: id, key, value })
      await set('kind', { value_text: 'book' })
      await set('rating', { value_num: rating })
      if (author) await set('author', { value_text: author })
      return id
    }
    const book: FilterPrimitive = {
      type: 'HasProperty',
      key: 'kind',
      predicate: { type: 'Eq', value: { type: 'Text', value: 'book' } },
    }
    const headings = () =>
      screen
        .getAllByRole('columnheader')
        .map((cell) => cell.textContent)
        .filter((text) => text !== '')
    const requests = () =>
      mockedInvoke.mock.calls
        .filter(([cmd]) => cmd === 'run_advanced_query')
        .map(([, args]) => (args as { request: AdvancedQueryRequest }).request)
    const controls = () =>
      selectAdvancedQueryControlsForSpace(useAdvancedQueryStore.getState(), SPACE)

    beforeEach(async () => {
      seedBlocks()
      useSpaceStore.setState({ currentSpaceId: SPACE })
      mockedInvoke.mockImplementation(async (cmd, args) => dispatch(cmd, args as InvokeArgs))
      await dispatch('create_property_def', {
        spaceId: SPACE,
        key: 'rating',
        valueType: 'number',
        options: null,
      })
      await add('Dune', 5, 'Herbert')
      await add('Emma', 3)
      // The mock says each write; those of the seeding would read the results again mid-test.
      _resetBlockPropertyEventsForTest()
      useAdvancedQueryStore.getState().addLeaf(SPACE, [], book)
    })

    it('shows the results as a table that sorts, filters, moves and hides from its headings', async () => {
      const user = userEvent.setup()
      // Grouped before: a table has no groups, and its summary names none.
      useAdvancedQueryStore.getState().setGroupBy(SPACE, { key: { type: 'State' } })
      const { container } = render(<AdvancedQueryView />)
      await unfoldForm(user)
      await user.click(screen.getByRole('radio', { name: t('advancedQuery.view.table') }))
      await waitFor(() => expect(headings()).toEqual(['Content', 'Author', 'Kind', 'Rating']))
      expect(requests().at(-1)?.groupBy).toBeUndefined()
      expect(screen.getByTestId('advanced-query-summary')).not.toHaveTextContent('State')
      expect(await axe(container)).toHaveNoViolations()

      await user.click(screen.getByRole('button', { name: 'Sort by Rating' }))
      const sort = [{ source: { type: 'Property', key: 'rating' }, desc: false }]
      await waitFor(() => expect(requests().at(-1)?.sort).toEqual(sort))
      expect(controls().sort).toEqual(sort)

      await user.click(screen.getByRole('button', { name: 'Options for Kind' }))
      await user.click(screen.getByRole('button', { name: 'Hide' }))
      expect(headings()).toEqual(['Content', 'Author', 'Rating'])
      expect(controls().columns).toEqual(['author', 'rating'])

      await user.click(screen.getByRole('button', { name: 'Options for Rating' }))
      await user.click(screen.getByRole('button', { name: 'Filter…' }))
      await user.selectOptions(screen.getByRole('combobox', { name: 'What to ask' }), '≥')
      await user.type(screen.getByRole('textbox', { name: 'Value' }), '4')
      await user.click(screen.getByRole('button', { name: 'Add' }))
      await waitFor(() => expect(screen.queryByText('Emma')).not.toBeInTheDocument())
      expect(screen.getByText('Dune')).toBeInTheDocument()

      act(() => useAdvancedQueryStore.getState().setGroupBy(SPACE, null))
      // The list keeps the filter, and says so; the chip takes it away there too.
      await user.click(screen.getByRole('radio', { name: t('advancedQuery.view.list') }))
      const remove = screen.getByRole('button', { name: 'Remove filter Rating ≥ 4' })
      await waitFor(() => expect(screen.queryByRole('table')).not.toBeInTheDocument())
      expect(screen.queryByText('Emma')).not.toBeInTheDocument()
      await user.click(remove)
      expect(await screen.findByText('Emma')).toBeInTheDocument()
    })

    it('shows a row that came while a cell was edited with its properties', async () => {
      const user = userEvent.setup()
      useAdvancedQueryStore.getState().setView(SPACE, 'table')
      render(<AdvancedQueryView />)
      await user.click(await screen.findByRole('button', { name: 'Edit Rating: 3' }))
      await add('Ubik', 4, 'Dick')
      // The cell's write reads the results again, and the next cell is open by then.
      await user.clear(screen.getByRole('textbox'))
      await user.type(screen.getByRole('textbox'), '2')
      await user.click(screen.getByRole('button', { name: 'Edit Rating: 5' }))
      await screen.findByText('3 matching blocks')
      await screen.findByRole('button', { name: 'Edit Rating: 2' })
      expect(screen.queryByText('Ubik')).not.toBeInTheDocument()

      await user.keyboard('{Escape}')
      expect(screen.getByText('Ubik')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Edit Author: Dick' })).toBeInTheDocument()
    })

    it('starts its columns over in another space', async () => {
      render(<AdvancedQueryView />)
      act(() => useAdvancedQueryStore.getState().setView(SPACE, 'table'))
      await waitFor(() => expect(headings()).toContain('Rating'))
      const other = SEED_IDS.SPACE_WORK
      act(() => {
        useAdvancedQueryStore.getState().addLeaf(other, [], book)
        useAdvancedQueryStore.getState().setView(other, 'table')
        useSpaceStore.setState({ currentSpaceId: other })
      })
      expect(await screen.findByText(t('advancedQuery.noResults'))).toBeInTheDocument()
      expect(headings()).toEqual(['Content'])
    })

    it('does not say that nothing matches while a grouped query turns into a table', async () => {
      let answer = () => {}
      const answered = new Promise<void>((resolve) => {
        answer = resolve
      })
      mockedInvoke.mockImplementation(async (cmd, args) => {
        if (cmd !== 'run_advanced_query') return await dispatch(cmd, args as InvokeArgs)
        // The mock groups nothing.
        if ((args as { request: AdvancedQueryRequest }).request.groupBy) {
          return makeResponse({
            rows: [],
            groups: [{ key: 'TODO', count: 2, members: [] }],
            totalCount: 1,
          })
        }
        await answered
        return await dispatch(cmd, args as InvokeArgs)
      })
      useAdvancedQueryStore.getState().setGroupBy(SPACE, { key: { type: 'State' } })
      render(<AdvancedQueryView />)
      await screen.findByText('1 group')
      act(() => useAdvancedQueryStore.getState().setView(SPACE, 'table'))
      await screen.findByRole('table')
      expect(screen.queryByText(t('advancedQuery.noResults'))).not.toBeInTheDocument()
      answer()
      expect(await screen.findByText('Dune')).toBeInTheDocument()
    })

    it('takes a hidden column out of the sort, and leaves the rest of it', async () => {
      const user = userEvent.setup()
      const by = (key: string) => ({ source: { type: 'Property' as const, key }, desc: false })
      const created = { source: { type: 'Column' as const, name: 'created' as const }, desc: true }
      const store = useAdvancedQueryStore.getState()
      store.setView(SPACE, 'table')
      store.setSort(SPACE, [by('rating'), created])
      render(<AdvancedQueryView />)
      await user.click(await screen.findByRole('button', { name: 'Options for Kind' }))
      await user.click(screen.getByRole('button', { name: 'Hide' }))
      expect(controls().sort).toEqual([by('rating'), created])
      await user.click(screen.getByRole('button', { name: 'Options for Rating' }))
      await user.click(screen.getByRole('button', { name: 'Hide' }))
      expect(controls().sort).toEqual([created])
    })

    it('keeps a row whose list no longer matches until its editor is closed, then says none is left', async () => {
      const user = userEvent.setup()
      await dispatch('create_property_def', {
        spaceId: SPACE,
        key: 'people',
        valueType: 'text',
        options: null,
        multiple: true,
      })
      await add('Ubik', 4)
      const rows = (await dispatch('run_advanced_query', {
        request: { spaceId: SPACE, filter: { type: 'Leaf', primitive: book }, limit: 50 },
      })) as AdvancedQueryResponse
      const ubik = rows.rows.find((row) => row.content === 'Ubik')?.id
      await dispatch('set_property', {
        blockId: ubik,
        key: 'people',
        value: { value_list: ['Ann', 'Bob'] },
      })
      const store = useAdvancedQueryStore.getState()
      store.setView(SPACE, 'table')
      store.setColumnFilters(SPACE, [{ column: 'people', op: 'is', values: ['Ann'] }])
      render(<AdvancedQueryView />)

      await user.click(await screen.findByRole('button', { name: /People.*Ann, Bob/ }))
      await user.click(await screen.findByRole('button', { name: 'Remove Ann' }))
      await screen.findByText('0 matching blocks')
      expect(screen.getByText('Ubik')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Remove Bob' })).toBeInTheDocument()

      await user.keyboard('{Escape}')
      expect(await screen.findByText(t('advancedQuery.noResults'))).toBeInTheDocument()
      expect(screen.queryByText('Ubik')).not.toBeInTheDocument()
      expect(headings()).toContain('People')
    })

    it('comes with its columns, and keeps them until the next query’s have been read', async () => {
      const asked: (() => void)[] = []
      mockedInvoke.mockImplementation(async (cmd, args) => {
        if (cmd === 'get_batch_properties') {
          await new Promise<void>((resolve) => {
            asked.push(resolve)
          })
        }
        return dispatch(cmd, args as InvokeArgs)
      })
      const store = useAdvancedQueryStore.getState()
      store.setView(SPACE, 'table')
      render(<AdvancedQueryView />)
      await waitFor(() => expect(asked).toHaveLength(1))
      expect(screen.queryByRole('table')).not.toBeInTheDocument()
      asked[0]?.()
      await screen.findByRole('table')
      const columns = ['Content', 'Author', 'Kind', 'Rating']
      expect(headings()).toEqual(columns)

      act(() =>
        store.addLeaf(SPACE, [], {
          type: 'HasProperty',
          key: 'rating',
          predicate: { type: 'Eq', value: { type: 'Num', value: 3 } },
        }),
      )
      await waitFor(() => expect(screen.queryByText('Dune')).not.toBeInTheDocument())
      expect(headings()).toEqual(columns)
      for (const answer of asked) answer()
      await waitFor(() => expect(headings()).toEqual(['Content', 'Kind', 'Rating']))
    })

    it('edits a cell in place, and shows what it wrote', async () => {
      const user = userEvent.setup()
      useAdvancedQueryStore.getState().setView(SPACE, 'table')
      render(<AdvancedQueryView />)
      await user.click(await screen.findByRole('button', { name: /Rating.*3|3.*Rating/ }))
      const field = await screen.findByRole('textbox')
      await user.clear(field)
      await user.type(field, '4{Enter}')
      expect(await screen.findByRole('button', { name: /Rating.*4|4.*Rating/ })).toBeInTheDocument()
    })
  })

  describe('board view (#6542)', () => {
    const SEEDED_SPACE = SEED_IDS.SPACE_PERSONAL
    /** The mock backend and its seeded tasks, so each column's filter really runs. */
    function serveMockBackend(): void {
      seedBlocks()
      useSpaceStore.setState({ currentSpaceId: SEEDED_SPACE })
      mockedInvoke.mockImplementation(async (cmd, args) => dispatch(cmd, args as InvokeArgs))
    }
    const boardSegment = () => screen.getByRole('radio', { name: t('advancedQuery.view.board') })
    const groupBy = (key: GroupSpec['key']) =>
      useAdvancedQueryStore.getState().setGroupBy(SPACE_ID, { key })

    it('groups by State, one column per task state, once Board is picked with no group key', async () => {
      const user = userEvent.setup()
      serveMockBackend()
      render(<AdvancedQueryView />)
      await user.click(boardSegment())
      expect(screen.getByTestId('advanced-query-group')).toHaveTextContent(
        t('advancedQuery.group.state'),
      )

      const columns = await screen.findAllByTestId('query-board-column')
      expect(columns.map((c) => c.getAttribute('aria-label'))).toEqual([
        'TODO',
        'DOING',
        'DONE',
        'CANCELLED',
        t('advancedQuery.board.noValue'),
      ])
      // Every card sits under the state it carries.
      const todo = columns[0] as HTMLElement
      const cards = () => within(todo).getAllByTestId('query-board-card')
      await waitFor(() => expect(cards().length).toBeGreaterThan(0))
      for (const card of cards()) {
        expect(card.getAttribute('aria-label')).toMatch(/^TODO /)
      }
      // The list and its group sections are gone, not rendered beside the board.
      expect(screen.queryByTestId('advanced-query-group-section')).not.toBeInTheDocument()

      // Nor does the list's grouped query keep running behind the board.
      mockedInvoke.mockClear()
      act(() => useAdvancedQueryStore.getState().setFulltext(SEEDED_SPACE, 'release'))
      await waitFor(() => expect(cards()).toHaveLength(1))
      const requests = mockedInvoke.mock.calls
        .filter(([cmd]) => cmd === 'run_advanced_query')
        .map(([, args]) => (args as { request: { groupBy?: unknown } }).request)
      expect(requests).toHaveLength(5)
      expect(requests.filter((request) => request.groupBy != null)).toEqual([])
    })

    it('goes back to the list when the group key stops having a board', async () => {
      const user = userEvent.setup()
      serveMockBackend()
      useAdvancedQueryStore.getState().setGroupBy(SEEDED_SPACE, { key: { type: 'State' } })
      render(<AdvancedQueryView />)
      await unfoldForm(user)
      await user.click(boardSegment())
      await screen.findAllByTestId('query-board-column')

      act(() => useAdvancedQueryStore.getState().setGroupBy(SEEDED_SPACE, { key: { type: 'Tag' } }))
      await waitFor(() => expect(screen.queryByTestId('query-board')).not.toBeInTheDocument())
      expect(boardSegment()).toBeDisabled()
    })

    it('offers the board for a select property, and not for one of another type', async () => {
      const def = (key: string, value_type: string, options: string | null) => ({
        key,
        value_type,
        options,
        created_at: '2026-01-01T00:00:00Z',
        builtin: false,
      })
      routeInvoke(makeResponse())
      const base = mockedInvoke.getMockImplementation()
      mockedInvoke.mockImplementation(async (cmd, args) =>
        cmd === 'list_property_defs'
          ? {
              items: [def('stage', 'select', '["later","now"]'), def('effort', 'number', null)],
              next_cursor: null,
              has_more: false,
              total_count: null,
            }
          : base?.(cmd, args),
      )
      groupBy({ type: 'Property', key: 'stage' })
      render(<AdvancedQueryView />)
      const user = userEvent.setup()
      await unfoldForm(user)
      await waitFor(() => expect(boardSegment()).toBeEnabled())
      // The key that was chosen stays.
      await user.click(boardSegment())
      expect(await screen.findByRole('region', { name: 'later' })).toBeInTheDocument()

      act(() => groupBy({ type: 'Property', key: 'effort' }))
      await waitFor(() => expect(boardSegment()).toBeDisabled())
    })

    it('keeps the list when the property definitions cannot be read', async () => {
      routeInvoke(makeResponse())
      const base = mockedInvoke.getMockImplementation()
      mockedInvoke.mockImplementation(async (cmd, args) =>
        cmd === 'list_property_defs'
          ? Promise.reject({ kind: 'database', message: 'disk I/O error' })
          : base?.(cmd, args),
      )
      groupBy({ type: 'Property', key: 'stage' })
      render(<AdvancedQueryView />)
      await unfoldForm(userEvent.setup())

      await waitFor(() =>
        expect(mockedInvoke).toHaveBeenCalledWith('list_property_defs', expect.anything()),
      )
      await screen.findByText(t('advancedQuery.noResults'))
      expect(boardSegment()).toBeDisabled()
    })
  })

  // ── #1478 — relational predicates wired end-to-end through the builder. ──────
  describe('relational predicates (#1478)', () => {
    beforeEach(() => {
      useResolveStore.setState({ cache: new Map(), version: 0 })
      // Seed the resolver so the LinksTo chip renders the page TITLE, and serve
      // the link picker's page list, in addition to the base IPC routes.
      useResolveStore.getState().batchSet([{ id: 'PAGE_X', title: 'Roadmap', deleted: false }])
      mockedInvoke.mockImplementation(async (cmd: string) => {
        if (cmd === 'run_advanced_query') return makeResponse()
        if (cmd === 'batch_resolve') return [{ id: 'PAGE001', title: 'Parent page' }]
        if (cmd === 'list_all_pages_in_space') return [{ id: 'PAGE_X', content: 'Roadmap' }]
        if (cmd === 'list_all_tags_in_space') return TAG_ROWS
        return null
      })
    })

    it('adds a links-to leaf: stores the ULID, shows the resolved title, compiles to LinksTo', async () => {
      const user = userEvent.setup()
      render(<AdvancedQueryView />)
      await screen.findByText('No blocks match these filters')

      await user.click(screen.getByRole('button', { name: 'Add filter' }))
      const popover = await screen.findByRole('dialog')
      await user.click(within(popover).getByText('Links to'))
      await screen.findByText('Roadmap')
      await user.click(screen.getByText('Roadmap'))

      // The chip resolves the stored ULID back to its title.
      expect(await builder().findByText('links to Roadmap')).toBeInTheDocument()

      await waitFor(() => {
        expect(mockedInvoke).toHaveBeenLastCalledWith('run_advanced_query', {
          request: {
            spaceId: SPACE_ID,
            filter: {
              type: 'And',
              children: [{ type: 'Leaf', primitive: { type: 'LinksTo', target: 'PAGE_X' } }],
            },
            limit: 50,
          },
        })
      })
    })

    it('removing a links-to leaf returns the compiled expr to an empty conjunction', async () => {
      const user = userEvent.setup()
      render(<AdvancedQueryView />)
      await screen.findByText('No blocks match these filters')

      await user.click(screen.getByRole('button', { name: 'Add filter' }))
      await user.click(within(await screen.findByRole('dialog')).getByText('Links to'))
      await screen.findByText('Roadmap')
      await user.click(screen.getByText('Roadmap'))
      expect(await builder().findByText('links to Roadmap')).toBeInTheDocument()

      await user.click(screen.getByRole('button', { name: 'Remove condition' }))
      await waitFor(() => {
        expect(mockedInvoke).toHaveBeenLastCalledWith('run_advanced_query', {
          request: { spaceId: SPACE_ID, filter: { type: 'And', children: [] }, limit: 50 },
        })
      })
      expect(screen.queryByText('links to Roadmap')).not.toBeInTheDocument()
    })

    it('compiles a has-parent-matching leaf with a nested matcher sub-expr', async () => {
      const user = userEvent.setup()
      render(<AdvancedQueryView />)
      await screen.findByText('No blocks match these filters')

      await user.click(screen.getByRole('button', { name: 'Add filter' }))
      await user.click(within(await screen.findByRole('dialog')).getByText('Has parent matching'))
      const editor = await screen.findByTestId('matcher-editor')

      // Add a Tag leaf into the nested mini-builder (a SECOND Add-filter dialog).
      await user.click(within(editor).getByRole('button', { name: 'Add filter' }))
      const inner = await waitFor(() => {
        const all = screen.getAllByRole('dialog', { name: 'Add filter' })
        if (all.length < 2) throw new Error('inner popover not yet open')
        return all.at(-1) as HTMLElement
      })
      await user.click(within(inner).getByText('Tag'))
      await user.click(await within(inner).findByRole('option', { name: 'project' }))

      // Apply the has-parent leaf.
      await waitFor(() =>
        expect(
          within(screen.getByTestId('matcher-editor')).getByRole('button', {
            name: 'Add',
          }),
        ).toBeEnabled(),
      )
      await user.click(
        within(screen.getByTestId('matcher-editor')).getByRole('button', {
          name: 'Add',
        }),
      )

      await waitFor(() => {
        expect(mockedInvoke).toHaveBeenLastCalledWith('run_advanced_query', {
          request: {
            spaceId: SPACE_ID,
            filter: {
              type: 'And',
              children: [
                {
                  type: 'Leaf',
                  primitive: {
                    type: 'HasParentMatching',
                    matcher: {
                      type: 'And',
                      children: [
                        { type: 'Leaf', primitive: { type: 'Tag', tag: seededTagId('project') } },
                      ],
                    },
                  },
                },
              ],
            },
            limit: 50,
          },
        })
      })
      expect(builder().getByText(/^parent: /)).toHaveTextContent(
        `parent: tag: ${seededTagId('project')}`,
      )
    })
  })
})

describe('AdvancedQueryView — saved views (#1460)', () => {
  // Saved views are view pages: every IPC but the query itself goes
  // to the real tauri-mock `dispatch`, so the assertions re-read the store.
  beforeEach(() => {
    seedBlocks()
    useSpaceStore.setState({ currentSpaceId: SEED_IDS.SPACE_PERSONAL })
    mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) =>
      cmd === 'run_advanced_query' ? makeResponse() : dispatch(cmd, args),
    )
  })

  const trigger = () => screen.getByTestId('saved-views-trigger')

  async function openMenu(): Promise<HTMLElement> {
    await userEvent.setup().click(trigger())
    return screen.findByTestId('saved-views-menu')
  }

  async function saveViewNamed(name: string): Promise<void> {
    const user = userEvent.setup()
    await user.click(within(await openMenu()).getByTestId('saved-views-save-current'))
    const dialog = await screen.findByRole('dialog')
    await user.type(within(dialog).getByRole('textbox'), name)
    await user.click(within(dialog).getByRole('button', { name: t('pageBrowser.savedViews.save') }))
  }

  it('saves the current query as a view page of this space and lists it after a remount', async () => {
    const { unmount } = render(<AdvancedQueryView />)
    await saveViewNamed('My saved query')

    // The button names the view the query on screen now is.
    await waitFor(() => expect(trigger()).toHaveTextContent('My saved query'))
    expect(vi.mocked(toast.success)).not.toHaveBeenCalled()
    unmount()

    render(<AdvancedQueryView />)
    const rows = await within(await openMenu()).findAllByRole('listitem')
    expect(rows.map((row) => row.textContent)).toEqual(['My saved query'])
    // The stored spec is the serialized filter + controls (no pagination).
    const [view] = await loadSavedViews(SEED_IDS.SPACE_PERSONAL)
    expect(view?.payload).toEqual({
      kind: 'query',
      spec: {
        filter: { type: 'And', children: [] },
        sort: [],
        fulltext: '',
        group_by: null,
        aggregates: [],
      },
    })
  })

  it('saves the query as it is after a change, and names no view it left', async () => {
    render(<AdvancedQueryView />)
    await saveViewNamed('Everything')
    await waitFor(() => expect(trigger()).toHaveTextContent('Everything'))
    expect(vi.mocked(toast.error)).not.toHaveBeenCalled()

    await userEvent.setup().type(screen.getByTestId('advanced-query-fulltext'), 'budget')
    await waitFor(() => expect(trigger()).not.toHaveTextContent('Everything'))
    await saveViewNamed('Budget')
    await waitFor(() => expect(trigger()).toHaveTextContent('Budget'))
    const views = await loadSavedViews(SEED_IDS.SPACE_PERSONAL)
    expect(views.find((view) => view.name === 'Budget')?.payload).toMatchObject({
      spec: { fulltext: 'budget' },
    })
  })

  it('folds the form under the summary once a saved view loads (#7040)', async () => {
    render(<AdvancedQueryView />)
    await saveViewNamed('My saved query')
    const edit = screen.getByRole('button', { name: t('advancedQuery.form.edit') })
    expect(edit).toHaveAttribute('aria-expanded', 'true')

    await userEvent.setup().click(
      await within(await openMenu()).findByRole('button', {
        name: t('pageBrowser.savedViews.apply', { name: 'My saved query' }),
      }),
    )
    expect(edit).toHaveAttribute('aria-expanded', 'false')
    await waitFor(() => expect(trigger()).toHaveFocus())
  })

  it('refuses a name a page of the space holds, and stamps nothing', async () => {
    render(<AdvancedQueryView />)
    await saveViewNamed('Projects')

    const field = within(screen.getByTestId('save-view-dialog')).getByRole('textbox')
    await waitFor(() =>
      expect(field).toHaveAccessibleDescription(
        t('advancedQuery.savedViews.nameTaken', { name: 'Projects' }),
      ),
    )
    expect(field).toHaveFocus()
    expect(await loadSavedViews(SEED_IDS.SPACE_PERSONAL)).toEqual([])
  })

  it('refuses a name shaped like a date, telling the user why, and stamps nothing', async () => {
    render(<AdvancedQueryView />)
    await saveViewNamed('2031-04-05')

    const field = within(screen.getByTestId('save-view-dialog')).getByRole('textbox')
    await waitFor(() =>
      expect(field).toHaveAccessibleDescription(
        t('advancedQuery.savedViews.nameIsDate', { name: '2031-04-05' }),
      ),
    )
    expect(field).toHaveFocus()
    expect(await loadSavedViews(SEED_IDS.SPACE_PERSONAL)).toEqual([])
  })

  it('reports a save the backend refuses', async () => {
    mockedInvoke.mockImplementation((cmd: string, args?: InvokeArgs) => {
      if (cmd === 'run_advanced_query') return Promise.resolve(makeResponse())
      if (cmd === 'create_page_in_space') {
        return Promise.reject({ kind: 'database', message: 'disk I/O error' })
      }
      return Promise.resolve(dispatch(cmd, args))
    })
    render(<AdvancedQueryView />)
    await saveViewNamed('Unlucky')

    await waitFor(() =>
      expect(vi.mocked(toast.error)).toHaveBeenCalledWith(t('advancedQuery.savedViews.saveError')),
    )
    expect(await loadSavedViews(SEED_IDS.SPACE_PERSONAL)).toEqual([])
  })

  it("does not list another space's views", async () => {
    const { unmount } = render(<AdvancedQueryView />)
    await saveViewNamed('Personal view')
    await waitFor(() => expect(trigger()).toHaveTextContent('Personal view'))
    unmount()

    useSpaceStore.setState({ currentSpaceId: SEED_IDS.SPACE_WORK })
    render(<AdvancedQueryView />)
    const menu = await openMenu()
    expect(await within(menu).findByText(t('pageBrowser.savedViews.empty'))).toBeInTheDocument()
  })

  it('refuses to save with no active space', async () => {
    useSpaceStore.setState({ currentSpaceId: null })
    render(<AdvancedQueryView />)
    await saveViewNamed('Doomed view')

    await waitFor(() =>
      expect(vi.mocked(toast.error).mock.calls).toEqual([
        [t('advancedQuery.savedViews.saveError')],
      ]),
    )
    expect(screen.queryByText('Doomed view')).not.toBeInTheDocument()
  })
})
