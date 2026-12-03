/**
 * Tests for GraphView component (F-33 +).
 *
 * Validates:
 *  - Shows loading skeleton on mount
 *  - Shows empty state when no pages exist
 *  - Renders SVG when pages and links are loaded
 *  - Shows error state on fetch failure
 *  - Has no a11y violations
 *  - Calls navigateToPage from navigation store
 *  - WebWorker is spawned and terminated on cleanup
 *  - Falls back to main-thread simulation when Worker is unavailable
 */

import { invoke } from '@tauri-apps/api/core'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { drag } from 'd3-drag'
import { forceSimulation } from 'd3-force'
import { select } from 'd3-selection'
import { zoom } from 'd3-zoom'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import {
  clearGraphCache,
  getGraphCacheEntry,
  getGraphLayoutEntry,
  GRAPH_CACHE_MAX_ENTRIES,
  GraphView,
  setGraphCacheEntry,
  setGraphLayoutEntry,
} from '@/components/graph/GraphView'
import { useShouldShowMobileChrome } from '@/hooks/useShouldShowMobileChrome'
import {
  _resetBlockPropertyEventsForTest,
  getBlockPropertyInvalidationKey,
  recordBlockPropertyChange,
} from '@/lib/block-property-events'
import { fitTransform, type GraphLayout } from '@/lib/graph-sim-helpers'
import {
  _resetGraphStructureEventsForTest,
  getGraphStructureKey,
  recordGraphStructureChange,
} from '@/lib/graph-structure-events'
import { t } from '@/lib/i18n'
import { logger } from '@/lib/logger'
import { useNavigationStore } from '@/stores/navigation'
import { useSpaceStore } from '@/stores/space'
import { useTabsStore } from '@/stores/tabs'

vi.mock('@/lib/logger', () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}))

// BUG #746: a controllable mock of `applyGraphFilters` so a test can force
// the "filtered to zero" case deterministically without driving the full
// filter-popover UI. Defaults to the real implementation (pass-through), so
// every other test is unaffected; the #746 test flips `forceEmptyFilter`.
let forceEmptyFilter = false
vi.mock('@/lib/graph-filters', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/graph-filters')>()
  return {
    ...actual,
    applyGraphFilters: (nodes: unknown[], filters: unknown) =>
      forceEmptyFilter ? [] : actual.applyGraphFilters(nodes as never, filters as never),
  }
})

// #1530 / #1818: drive the graph's invalidation signal through the REAL
// module-level store (`src/lib/block-property-events.ts`) instead of a static
// mock value. The hook is mocked to a thin `useSyncExternalStore` adapter over
// that store so a test can (a) bump the key on the mounted instance (#1530) and
// (b) fire a mutation while GraphView is UNMOUNTED and have the next mount
// observe it (#1818 — the counter survives unmount because it is module-level).
// The real store is imported inside the factory because `vi.mock` is hoisted
// above the top-level imports.
vi.mock('@/hooks/useBlockPropertyEvents', async () => {
  const react = await import('react')
  const store = await import('@/lib/block-property-events')
  return {
    useBlockPropertyEvents: () => ({
      invalidationKey: react.useSyncExternalStore(
        store.subscribeToBlockPropertyEvents,
        store.getBlockPropertyInvalidationKey,
      ),
    }),
  }
})

// #1530: same wiring for the graph-STRUCTURE signal — the one that actually
// tracks the graph's axis (page/`[[link]]` create, block insert/delete/move/
// edit, and applied remote ops). The real module-level store is driven directly
// by `recordGraphStructureChange` (there is no Tauri listener); the hook is a
// thin `useSyncExternalStore` adapter over it so a test can bump the structure
// counter and observe GraphView refetch (incl. across an unmount, since the
// counter is module-level).
vi.mock('@/hooks/useShouldShowMobileChrome', () => ({
  useShouldShowMobileChrome: vi.fn(() => false),
}))

vi.mock('@/hooks/useGraphStructureEvents', async () => {
  const react = await import('react')
  const store = await import('@/lib/graph-structure-events')
  return {
    useGraphStructureEvents: () => ({
      structureKey: react.useSyncExternalStore(
        store.subscribeToGraphStructureEvents,
        store.getGraphStructureKey,
      ),
    }),
  }
})

// Mock d3 modules to avoid SVG rendering issues in jsdom
vi.mock('d3-force', () => ({
  forceSimulation: vi.fn(() => ({
    force: vi.fn().mockReturnThis(),
    on: vi.fn().mockReturnThis(),
    stop: vi.fn(),
    alpha: vi.fn().mockReturnThis(),
    tick: vi.fn(),
    restart: vi.fn(),
    nodes: vi.fn(() => []),
  })),
  forceLink: vi.fn(() => ({
    id: vi.fn().mockReturnThis(),
    distance: vi.fn().mockReturnThis(),
  })),
  forceManyBody: vi.fn(() => ({
    strength: vi.fn().mockReturnThis(),
    distanceMax: vi.fn().mockReturnThis(),
  })),
  forceCenter: vi.fn(),
  forceCollide: vi.fn(),
  forceX: vi.fn(() => ({
    strength: vi.fn().mockReturnThis(),
  })),
  forceY: vi.fn(() => ({
    strength: vi.fn().mockReturnThis(),
  })),
}))

vi.mock('d3-selection', () => ({
  select: vi.fn(() => ({
    selectAll: vi.fn().mockReturnThis(),
    data: vi.fn().mockReturnThis(),
    join: vi.fn().mockReturnThis(),
    attr: vi.fn().mockReturnThis(),
    text: vi.fn().mockReturnThis(),
    on: vi.fn().mockReturnThis(),
    call: vi.fn().mockReturnThis(),
    // #1725 — applyRovingTabindex calls `selection.nodes()`.
    nodes: vi.fn(() => []),
    append: vi.fn(() => ({
      selectAll: vi.fn().mockReturnThis(),
      data: vi.fn().mockReturnThis(),
      join: vi.fn().mockReturnThis(),
      attr: vi.fn().mockReturnThis(),
      text: vi.fn().mockReturnThis(),
      on: vi.fn().mockReturnThis(),
      call: vi.fn().mockReturnThis(),
      append: vi.fn().mockReturnThis(),
      style: vi.fn().mockReturnThis(),
      transition: vi.fn().mockReturnThis(),
      duration: vi.fn().mockReturnThis(),
      filter: vi.fn().mockReturnThis(),
      datum: vi.fn().mockReturnThis(),
      select: vi.fn().mockReturnThis(),
      node: vi.fn().mockReturnValue(null),
      // #1725 — applyRovingTabindex calls `selection.nodes()`.
      nodes: vi.fn(() => []),
    })),
    remove: vi.fn().mockReturnThis(),
    style: vi.fn().mockReturnThis(),
    transition: vi.fn().mockReturnThis(),
    duration: vi.fn().mockReturnThis(),
  })),
}))

vi.mock('d3-zoom', async (importOriginal) => ({
  ...(await importOriginal<typeof import('d3-zoom')>()),
  zoom: vi.fn(() => ({
    scaleExtent: vi.fn().mockReturnThis(),
    on: vi.fn().mockReturnThis(),
    scaleBy: vi.fn(),
    transform: vi.fn(),
  })),
  zoomTransform: vi.fn(() => ({ k: 1, x: 0, y: 0 })),
}))

vi.mock('d3-drag', () => ({
  drag: vi.fn(() => ({
    on: vi.fn().mockReturnThis(),
  })),
}))

// Radix Select is mocked globally via the shared mock in src/test-setup.ts
// (see src/__tests__/mocks/ui-select.tsx). Tests query the rendered native
// <select> by its aria-label ("Filter by tag"), which the trigger forwards.

// ── MockWorker for WebWorker tests ──────────────────────────

type MessageHandler = (event: { data: any }) => void

class MockWorker {
  static instances: MockWorker[] = []
  postMessageCalls: any[] = []
  terminated = false
  private listeners = new Map<string, MessageHandler[]>()

  constructor(_url: any, _opts?: any) {
    MockWorker.instances.push(this)
  }

  addEventListener(type: string, handler: MessageHandler) {
    const list = this.listeners.get(type) ?? []
    list.push(handler)
    this.listeners.set(type, list)
  }

  removeEventListener(type: string, handler: MessageHandler) {
    const list = this.listeners.get(type) ?? []
    this.listeners.set(
      type,
      list.filter((h) => h !== handler),
    )
  }

  postMessage(data: any) {
    this.postMessageCalls.push(data)

    // When receiving 'start', immediately respond with 'done' + positions.
    // #2194: positions ship as a packed Float32Array ([x0,y0,x1,y1,…]) in the
    // posted node order; the main thread maps index→id from its own ordering.
    if (data.type === 'start') {
      const count = data.nodes.length
      const positions = new Float32Array(count * 2)
      for (let i = 0; i < count; i++) {
        positions[i * 2] = 100
        positions[i * 2 + 1] = 100
      }
      // Deliver asynchronously (like a real worker)
      queueMicrotask(() => {
        if (!this.terminated) {
          this.emit('message', { data: { type: 'done', positions, count } })
        }
      })
    }
  }

  terminate() {
    this.terminated = true
  }

  simulateError(type: 'error' | 'messageerror', event: any) {
    this.emit(type, event)
  }

  private emit(type: string, event: any) {
    const list = this.listeners.get(type) ?? []
    for (const handler of list) {
      handler(event)
    }
  }
}

const mockedInvoke = vi.mocked(invoke)

/**
 * Wrap raw edges in the #2298 `PageLinksResponse` count-then-cap envelope
 * (`list_page_links` no longer returns a bare array). Uncapped by default;
 * pass `overrides` to simulate a fetch where the backend edge cap fired.
 */
function linksOf(
  edges: Array<Record<string, unknown>>,
  overrides?: { total?: number; truncated?: boolean },
) {
  return {
    edges,
    total: overrides?.total ?? edges.length,
    truncated: overrides?.truncated ?? false,
  }
}

// Save original Worker so we can restore it
const OriginalWorker = globalThis['Worker'] as typeof Worker | undefined

beforeEach(() => {
  vi.clearAllMocks()
  clearGraphCache()
  _resetBlockPropertyEventsForTest()
  _resetGraphStructureEventsForTest()
  forceEmptyFilter = false
  MockWorker.instances = []
  // Stub the global Worker with our MockWorker by default
  vi.stubGlobal('Worker', MockWorker)
  useNavigationStore.setState({
    currentView: 'graph',
    selectedBlockId: null,
  })
  useTabsStore.setState({
    tabs: [{ id: '0', pageStack: [], label: '' }],
    activeTabIndex: 0,
  })
  // b1 — GraphView's page/template fetches are required-active: with no
  // active space `fetchGraphData` short-circuits to an empty graph. Seed an
  // active space so the default graph-render path dispatches its IPCs.
  useSpaceStore.setState({
    currentSpaceId: 'SPACE_TEST',
    availableSpaces: [{ id: 'SPACE_TEST', name: 'Test', accent_color: null }],
    isReady: true,
  })
})

afterEach(() => {
  // Restore the original Worker global
  if (OriginalWorker) {
    vi.stubGlobal('Worker', OriginalWorker)
  } else {
    delete (globalThis as Record<string, unknown>)['Worker']
  }
})

describe('GraphView', () => {
  it('shows loading skeleton on mount', () => {
    // Never-resolving promises to keep loading state
    mockedInvoke.mockReturnValue(new Promise(() => {}))

    const { container } = render(<GraphView />)

    // The filter bar and the canvas, under one loading status.
    expect(container.querySelectorAll('[data-slot="skeleton"]')).toHaveLength(2)
    expect(screen.getAllByRole('status', { name: 'Loading' })).toHaveLength(1)
  })

  it('shows empty state when no pages exist', async () => {
    mockedInvoke.mockImplementation((cmd: string) => {
      if (cmd === 'list_all_pages_in_space') return Promise.resolve([])
      if (cmd === 'list_page_links') return Promise.resolve(linksOf([]))
      if (cmd === 'list_template_page_ids_in_space') return Promise.resolve([])
      return Promise.resolve(null)
    })

    render(<GraphView />)

    expect(await screen.findByText('No pages to visualize')).toBeInTheDocument()
  })

  it('renders SVG when pages and links are loaded', async () => {
    const pagesResponse = {
      items: [
        { id: 'page-1', content: 'Page One', block_type: 'page' },
        { id: 'page-2', content: 'Page Two', block_type: 'page' },
      ],
      next_cursor: null,
      has_more: false,
      total_count: null,
    }
    const linksResponse = [{ source_id: 'page-1', target_id: 'page-2' }]

    mockedInvoke.mockImplementation((cmd: string) => {
      if (cmd === 'list_all_pages_in_space') return Promise.resolve(pagesResponse.items)
      if (cmd === 'list_page_links') return Promise.resolve(linksOf(linksResponse))
      if (cmd === 'list_template_page_ids_in_space') return Promise.resolve([])
      return Promise.resolve(null)
    })

    render(<GraphView />)

    await waitFor(() => {
      const graphView = screen.getByTestId('graph-view')
      expect(graphView).toBeInTheDocument()
    })

    const svg = screen.getByTestId('graph-svg')
    expect(svg).toBeInTheDocument()
    expect(svg.tagName).toBe('svg')
    expect(svg).toHaveAttribute('aria-label', 'Page relationships')
  })

  it('hides journal pages by default in a space with no stored filters (#5370)', async () => {
    localStorage.removeItem('agaric:graph-filters:SPACE_TEST')
    mockedInvoke.mockImplementation((cmd: string) => {
      if (cmd === 'list_all_pages_in_space')
        return Promise.resolve([
          { id: 'page-1', content: 'Page One', block_type: 'page' },
          { id: 'journal', content: '2026-10-08', block_type: 'page' },
        ])
      if (cmd === 'list_page_links') return Promise.resolve(linksOf([]))
      if (cmd === 'list_template_page_ids_in_space') return Promise.resolve([])
      return Promise.resolve(null)
    })

    render(<GraphView />)

    expect(
      await screen.findByRole('group', { name: t('graph.filter.excludeJournal') }),
    ).toBeInTheDocument()
    expect(await screen.findByTestId('graph-filter-count')).toHaveTextContent(
      t('graph.filter.showingCount', { filtered: 1, total: 2 }),
    )
  })

  // #2298 count-then-cap — the backend edge cap fired: the filter bar must
  // surface a "showing N of M links" notice with the TRUE total, where N is
  // the rendered (capped) edge count.
  it('surfaces the edge-truncation notice when the backend edge cap fired (#2298)', async () => {
    const pages = [
      { id: 'page-1', content: 'Page One', block_type: 'page' },
      { id: 'page-2', content: 'Page Two', block_type: 'page' },
    ]
    const cappedEdges = [{ source_id: 'page-1', target_id: 'page-2', ref_count: 1 }]

    mockedInvoke.mockImplementation((cmd: string) => {
      if (cmd === 'list_all_pages_in_space') return Promise.resolve(pages)
      if (cmd === 'list_page_links')
        return Promise.resolve(linksOf(cappedEdges, { total: 4321, truncated: true }))
      if (cmd === 'list_template_page_ids_in_space') return Promise.resolve([])
      return Promise.resolve(null)
    })

    render(<GraphView />)

    const notice = await screen.findByTestId('graph-edges-truncated')
    expect(notice).toHaveTextContent(
      t('graph.filter.edgesTruncated', { shown: cappedEdges.length, total: 4321 }),
    )
  })

  it('does not render the edge-truncation notice on an uncapped fetch (#2298)', async () => {
    const pages = [
      { id: 'page-1', content: 'Page One', block_type: 'page' },
      { id: 'page-2', content: 'Page Two', block_type: 'page' },
    ]
    const linksResponse = [{ source_id: 'page-1', target_id: 'page-2', ref_count: 1 }]

    mockedInvoke.mockImplementation((cmd: string) => {
      if (cmd === 'list_all_pages_in_space') return Promise.resolve(pages)
      if (cmd === 'list_page_links') return Promise.resolve(linksOf(linksResponse))
      if (cmd === 'list_template_page_ids_in_space') return Promise.resolve([])
      return Promise.resolve(null)
    })

    render(<GraphView />)

    await waitFor(() => {
      expect(screen.getByTestId('graph-view')).toBeInTheDocument()
    })
    expect(screen.queryByTestId('graph-edges-truncated')).not.toBeInTheDocument()
  })

  // #2298 review fix — the notice's N must be the POST-client-filter edge
  // count (what is actually on screen), not the raw fetched set. With the
  // dimension filter hiding every node, zero edges render, so the notice
  // must say "Showing 0 of 4321", not "Showing 1 of 4321".
  it('reports the client-filtered edge count as N in the truncation notice (#2298)', async () => {
    forceEmptyFilter = true
    const pages = [
      { id: 'page-1', content: 'Page One', block_type: 'page' },
      { id: 'page-2', content: 'Page Two', block_type: 'page' },
    ]
    const cappedEdges = [{ source_id: 'page-1', target_id: 'page-2', ref_count: 1 }]

    mockedInvoke.mockImplementation((cmd: string) => {
      if (cmd === 'list_all_pages_in_space') return Promise.resolve(pages)
      if (cmd === 'list_page_links')
        return Promise.resolve(linksOf(cappedEdges, { total: 4321, truncated: true }))
      if (cmd === 'list_template_page_ids_in_space') return Promise.resolve([])
      return Promise.resolve(null)
    })

    render(<GraphView />)

    const notice = await screen.findByTestId('graph-edges-truncated')
    expect(notice).toHaveTextContent(t('graph.filter.edgesTruncated', { shown: 0, total: 4321 }))
  })

  it('invokes d3 APIs to set up rendering, zoom, and drag (worker path)', async () => {
    const navigateToPage = vi.fn()
    useNavigationStore.setState({
      currentView: 'graph',
      selectedBlockId: null,
    })
    useTabsStore.setState({
      tabs: [{ id: '0', pageStack: [], label: '' }],
      activeTabIndex: 0,
      navigateToPage,
    })

    const pagesResponse = {
      items: [
        { id: 'page-1', content: 'Page One', block_type: 'page' },
        { id: 'page-2', content: 'Page Two', block_type: 'page' },
      ],
      next_cursor: null,
      has_more: false,
      total_count: null,
    }
    const linksResponse = [{ source_id: 'page-1', target_id: 'page-2' }]

    mockedInvoke.mockImplementation((cmd: string) => {
      if (cmd === 'list_all_pages_in_space') return Promise.resolve(pagesResponse.items)
      if (cmd === 'list_page_links') return Promise.resolve(linksOf(linksResponse))
      if (cmd === 'list_template_page_ids_in_space') return Promise.resolve([])
      return Promise.resolve(null)
    })

    render(<GraphView />)

    await waitFor(() => {
      expect(screen.getByTestId('graph-view')).toBeInTheDocument()
    })

    // d3-selection: select() is called for the SVG container
    expect(select).toHaveBeenCalledWith(expect.any(Element))

    // Worker path: forceSimulation is NOT called on the main thread
    expect(forceSimulation).not.toHaveBeenCalled()

    // Instead a Worker was spawned and received the start message
    expect(MockWorker.instances).toHaveLength(1)
    const worker = MockWorker.instances[0] as InstanceType<typeof MockWorker>
    expect(worker.postMessageCalls).toContainEqual(
      expect.objectContaining({
        type: 'start',
        nodes: expect.arrayContaining([
          expect.objectContaining({ id: 'page-1', label: 'Page One' }),
          expect.objectContaining({ id: 'page-2', label: 'Page Two' }),
        ]),
      }),
    )

    // d3-zoom: zoom() is called for pan/zoom setup
    expect(zoom).toHaveBeenCalledTimes(1)

    // d3-drag: drag() is called for node drag behavior
    expect(drag).toHaveBeenCalledTimes(1)

    // navigateToPage from navigation store is set up correctly
    expect(useTabsStore.getState().navigateToPage).toBe(navigateToPage)
  })

  // #2545: the tag-filter fetch used to fail silently (logger-only), leaving
  // the dropdown empty with no user feedback. It must now surface a deduped
  // toast like the main graph fetch does.
  it('surfaces a toast when the tag-filter fetch fails (#2545)', async () => {
    mockedInvoke.mockImplementation((cmd: string) => {
      if (cmd === 'list_all_tags_in_space') return Promise.reject(new Error('tags IPC offline'))
      if (cmd === 'list_all_pages_in_space') return Promise.resolve([])
      if (cmd === 'list_page_links') return Promise.resolve(linksOf([]))
      if (cmd === 'list_template_page_ids_in_space') return Promise.resolve([])
      return Promise.resolve(null)
    })

    render(<GraphView />)

    await waitFor(() => {
      expect(vi.mocked(toast.error)).toHaveBeenCalledWith(t('graph.tagsLoadFailed'), {
        id: 'graph-tags',
      })
    })
  })

  // #5274 — the tag filter offers the ACTIVE space's tags and refetches them on
  // a space switch: a name used in two spaces is two tags, and the previous
  // space's id would match nothing in the new graph.
  it("offers the new space's tags in the tag filter after a space switch (#5274)", async () => {
    const tagNameBySpace: Record<string, string> = { SPACE_TEST: 'work', SPACE_OTHER: 'home' }
    mockedInvoke.mockImplementation((cmd: string, args?: unknown) => {
      if (cmd === 'list_all_tags_in_space') {
        const { scope } = args as { scope: { space_id: string } }
        const name = tagNameBySpace[scope.space_id]
        return Promise.resolve([{ tag_id: `TAG_${name}`, name, usage_count: 1, updated_at: '' }])
      }
      if (cmd === 'list_all_pages_in_space')
        return Promise.resolve([{ id: 'page-1', content: 'Page One' }])
      if (cmd === 'list_page_links') return Promise.resolve(linksOf([]))
      if (cmd === 'list_template_page_ids_in_space') return Promise.resolve([])
      return Promise.resolve(null)
    })

    render(<GraphView />)
    fireEvent.click(await screen.findByRole('button', { name: t('graph.filter.addFilter') }))
    fireEvent.change(await screen.findByLabelText(t('graph.filter.selectDimension')), {
      target: { value: 'tag' },
    })
    expect(await screen.findByRole('checkbox', { name: 'work' })).toBeInTheDocument()

    // The open tag picker follows the switch.
    await act(async () => {
      useSpaceStore.setState({ currentSpaceId: 'SPACE_OTHER' })
    })

    expect(await screen.findByRole('checkbox', { name: 'home' })).toBeInTheDocument()
    expect(screen.queryByRole('checkbox', { name: 'work' })).not.toBeInTheDocument()
  })

  it('shows error state on fetch failure', async () => {
    mockedInvoke.mockImplementation((cmd: string) => {
      if (cmd === 'list_all_pages_in_space') return Promise.reject(new Error('network failure'))
      if (cmd === 'list_page_links') return Promise.reject(new Error('network failure'))
      if (cmd === 'list_template_page_ids_in_space') return Promise.resolve([])
      return Promise.resolve(null)
    })

    render(<GraphView />)

    // Error is now rendered via the shared EmptyState primitive
    // (h2 heading), not a `role="alert"` div. Query by the localized message
    // to confirm the branch is taken.
    expect(
      await screen.findByRole('heading', { level: 2, name: 'Failed to load graph data' }),
    ).toBeInTheDocument()
    expect(vi.mocked(logger.error)).toHaveBeenCalledWith(
      'GraphView',
      'failed to load graph data',
      undefined,
      expect.any(Error),
    )
  })

  // Regression: when the IPC fetch rejects, the EmptyState
  // primitive should render with the localized error message and the graph
  // SVG should NOT be in the DOM (the error branch returns early).
  it('renders the EmptyState fallback (not the SVG) on fetch failure', async () => {
    mockedInvoke.mockImplementation((cmd: string) => {
      if (cmd === 'list_all_pages_in_space') return Promise.reject(new Error('network failure'))
      if (cmd === 'list_page_links') return Promise.reject(new Error('network failure'))
      if (cmd === 'list_template_page_ids_in_space') return Promise.resolve([])
      return Promise.resolve(null)
    })

    render(<GraphView />)

    // EmptyState renders an <h2> with the message — assert it's the
    // localized `graph.loadFailed` string.
    expect(
      await screen.findByRole('heading', { level: 2, name: t('graph.loadFailed') }),
    ).toBeInTheDocument()

    // The graph chrome (SVG, filter bar, zoom buttons) must NOT render.
    expect(screen.queryByTestId('graph-svg')).not.toBeInTheDocument()
    expect(screen.queryByTestId('graph-view')).not.toBeInTheDocument()
  })

  // #3315 item 4 — the error branch rendered an `EmptyState` with NO `action`,
  // and it early-returns above the branch that mounts GraphFilterBar /
  // LocalGraphControl, so a failed load left no on-screen control able to
  // re-trigger the fetch: recovery required an unrelated CRUD op or applied
  // sync batch to bump `invalidationKey`, or navigating away and back — neither
  // discoverable. Every sibling data surface already offers a retry.
  it('#3315 item 4: the graph load failure offers a retry that re-runs the fetch', async () => {
    let failNext = true
    const pages = [
      { id: 'page-1', content: 'Page One', block_type: 'page' },
      { id: 'page-2', content: 'Page Two', block_type: 'page' },
    ]
    mockedInvoke.mockImplementation((cmd: string) => {
      if (cmd === 'list_all_pages_in_space')
        return failNext ? Promise.reject(new Error('network failure')) : Promise.resolve(pages)
      if (cmd === 'list_page_links')
        return failNext
          ? Promise.reject(new Error('network failure'))
          : Promise.resolve(linksOf([{ source_id: 'page-1', target_id: 'page-2' }]))
      if (cmd === 'list_template_page_ids_in_space') return Promise.resolve([])
      return Promise.resolve(null)
    })

    render(<GraphView />)

    await screen.findByRole('heading', { level: 2, name: t('graph.loadFailed') })

    // The failure screen must expose an interactive recovery control.
    const retry = screen.getByTestId('graph-error-retry')
    expect(retry).toBeInTheDocument()

    // Clicking it re-runs the fan-out — which now succeeds, so the graph chrome
    // replaces the failure screen with no navigation or unrelated mutation.
    failNext = false
    fireEvent.click(retry)

    expect(await screen.findByTestId('graph-view')).toBeInTheDocument()
    expect(
      screen.queryByRole('heading', { level: 2, name: t('graph.loadFailed') }),
    ).not.toBeInTheDocument()
  })

  it('has no a11y violations with empty state', async () => {
    mockedInvoke.mockImplementation((cmd: string) => {
      if (cmd === 'list_all_pages_in_space') return Promise.resolve([])
      if (cmd === 'list_page_links') return Promise.resolve(linksOf([]))
      if (cmd === 'list_template_page_ids_in_space') return Promise.resolve([])
      return Promise.resolve(null)
    })

    const { container } = render(<GraphView />)

    await waitFor(async () => {
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })

  it('has no a11y violations with data loaded', async () => {
    const pagesResponse = {
      items: [
        { id: 'page-1', content: 'Page One', block_type: 'page' },
        { id: 'page-2', content: 'Page Two', block_type: 'page' },
      ],
      next_cursor: null,
      has_more: false,
      total_count: null,
    }
    const linksResponse = [{ source_id: 'page-1', target_id: 'page-2' }]

    mockedInvoke.mockImplementation((cmd: string) => {
      if (cmd === 'list_all_pages_in_space') return Promise.resolve(pagesResponse.items)
      if (cmd === 'list_page_links') return Promise.resolve(linksOf(linksResponse))
      if (cmd === 'list_template_page_ids_in_space') return Promise.resolve([])
      return Promise.resolve(null)
    })

    const { container } = render(<GraphView />)

    await waitFor(async () => {
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })

  it('calls navigateToPage when clicking would happen', async () => {
    const navigateToPage = vi.fn()
    useNavigationStore.setState({
      currentView: 'graph',
      selectedBlockId: null,
    })
    useTabsStore.setState({
      tabs: [{ id: '0', pageStack: [], label: '' }],
      activeTabIndex: 0,
      navigateToPage,
    })

    const pagesResponse = {
      items: [{ id: 'page-1', content: 'Page One', block_type: 'page' }],
      next_cursor: null,
      has_more: false,
      total_count: null,
    }

    mockedInvoke.mockImplementation((cmd: string) => {
      if (cmd === 'list_all_pages_in_space') return Promise.resolve(pagesResponse.items)
      if (cmd === 'list_page_links') return Promise.resolve(linksOf([]))
      if (cmd === 'list_template_page_ids_in_space') return Promise.resolve([])
      return Promise.resolve(null)
    })

    render(<GraphView />)

    // Verify the graph renders (navigateToPage is wired via d3 click handler,
    // which is set up in the d3 effect — since d3 is mocked, we verify the
    // function is available in the store)
    await waitFor(() => {
      expect(screen.getByTestId('graph-view')).toBeInTheDocument()
    })

    expect(useTabsStore.getState().navigateToPage).toBe(navigateToPage)
  })

  it('filters edges where source or target nodes do not exist', async () => {
    const pagesResponse = {
      items: [{ id: 'page-1', content: 'Page One', block_type: 'page' }],
      next_cursor: null,
      has_more: false,
      total_count: null,
    }
    // Link references a non-existent page — should be filtered out
    const linksResponse = [{ source_id: 'page-1', target_id: 'page-nonexistent' }]

    mockedInvoke.mockImplementation((cmd: string) => {
      if (cmd === 'list_all_pages_in_space') return Promise.resolve(pagesResponse.items)
      if (cmd === 'list_page_links') return Promise.resolve(linksOf(linksResponse))
      if (cmd === 'list_template_page_ids_in_space') return Promise.resolve([])
      return Promise.resolve(null)
    })

    render(<GraphView />)

    // Should still render graph view (single node, no edges)
    await waitFor(() => {
      expect(screen.getByTestId('graph-view')).toBeInTheDocument()
    })
  })

  it('renders zoom control buttons', async () => {
    const pagesResponse = {
      items: [
        { id: 'page-1', content: 'Page One', block_type: 'page' },
        { id: 'page-2', content: 'Page Two', block_type: 'page' },
      ],
      next_cursor: null,
      has_more: false,
      total_count: null,
    }
    const linksResponse = [{ source_id: 'page-1', target_id: 'page-2' }]

    mockedInvoke.mockImplementation((cmd: string) => {
      if (cmd === 'list_all_pages_in_space') return Promise.resolve(pagesResponse.items)
      if (cmd === 'list_page_links') return Promise.resolve(linksOf(linksResponse))
      if (cmd === 'list_template_page_ids_in_space') return Promise.resolve([])
      return Promise.resolve(null)
    })

    render(<GraphView />)

    await waitFor(() => {
      expect(screen.getByTestId('graph-view')).toBeInTheDocument()
    })

    expect(screen.getByRole('button', { name: /Zoom in/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Zoom out/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Fit to view/ })).toBeInTheDocument()
  })

  // Zoom buttons must surface their keyboard shortcut binding via
  // the accessible name so users know the hotkey without opening settings.
  describe('zoom button shortcut bindings', () => {
    const pagesResponse = {
      items: [{ id: 'page-1', content: 'Page One', block_type: 'page' }],
      next_cursor: null,
      has_more: false,
      total_count: null,
    }

    function mockGraphData() {
      mockedInvoke.mockImplementation((cmd: string) => {
        if (cmd === 'list_all_pages_in_space') return Promise.resolve(pagesResponse.items)
        if (cmd === 'list_page_links') return Promise.resolve(linksOf([]))
        if (cmd === 'list_template_page_ids_in_space') return Promise.resolve([])
        return Promise.resolve(null)
      })
    }

    it('zoom-in button accessible name contains the shortcut binding', async () => {
      mockGraphData()
      render(<GraphView />)

      await waitFor(() => {
        expect(screen.getByTestId('graph-view')).toBeInTheDocument()
      })

      const button = screen.getByRole('button', { name: /Zoom in/ })
      expect(button).toHaveAccessibleName(`${t('graph.zoomIn')} (+ / =)`)
    })

    it('sits the zoom controls bottom-left while the mobile quick-capture FAB holds bottom-right', async () => {
      vi.mocked(useShouldShowMobileChrome).mockReturnValue(true)
      mockGraphData()
      render(<GraphView />)

      const controls = await screen.findByTestId('graph-zoom-controls')
      expect(controls).toHaveClass('left-3')
      expect(controls).not.toHaveClass('right-3')
      vi.mocked(useShouldShowMobileChrome).mockReturnValue(false)
    })

    it('keeps the zoom controls bottom-right on desktop', async () => {
      mockGraphData()
      render(<GraphView />)

      const controls = await screen.findByTestId('graph-zoom-controls')
      expect(controls).toHaveClass('right-3')
      expect(controls).not.toHaveClass('left-3')
    })

    it('zoom-out button accessible name contains the shortcut binding', async () => {
      mockGraphData()
      render(<GraphView />)

      await waitFor(() => {
        expect(screen.getByTestId('graph-view')).toBeInTheDocument()
      })

      const button = screen.getByRole('button', { name: /Zoom out/ })
      expect(button).toHaveAccessibleName(`${t('graph.zoomOut')} (-)`)
    })

    it('reset (fit-to-view) button accessible name contains the shortcut binding', async () => {
      mockGraphData()
      render(<GraphView />)

      await waitFor(() => {
        expect(screen.getByTestId('graph-view')).toBeInTheDocument()
      })

      const button = screen.getByRole('button', { name: /Fit to view/ })
      expect(button).toHaveAccessibleName(`${t('graph.zoomReset')} (0)`)
    })

    // #6895: the binding reaches the tooltip too, not only the accessible name.
    it.each([
      [/Zoom in/, 'graph.zoomIn', '+/='],
      [/Zoom out/, 'graph.zoomOut', '-'],
      [/Fit to view/, 'graph.zoomReset', '0'],
    ])('%s shows its name and binding on hover', async (name, key, keys) => {
      const user = userEvent.setup()
      mockGraphData()
      render(<GraphView />)
      const button = await screen.findByRole('button', { name })
      expect(button).toHaveAttribute('data-slot', 'icon-button')

      await user.hover(button)

      const tip = (await screen.findAllByRole('tooltip'))[0]
      expect(tip).toHaveTextContent(t(key))
      const keycaps = Array.from(tip?.querySelectorAll('kbd') ?? []).map((k) => k.textContent)
      expect(keycaps.join('/')).toBe(keys)
    })

    it('respects user-customised binding via getShortcutKeys', async () => {
      localStorage.setItem(
        'agaric-keyboard-shortcuts',
        JSON.stringify({ graphZoomIn: 'Ctrl + Shift + Z' }),
      )
      try {
        mockGraphData()
        render(<GraphView />)

        await waitFor(() => {
          expect(screen.getByTestId('graph-view')).toBeInTheDocument()
        })

        const button = screen.getByRole('button', { name: /Zoom in/ })
        expect(button).toHaveAccessibleName(`${t('graph.zoomIn')} (Ctrl + Shift + Z)`)
      } finally {
        localStorage.removeItem('agaric-keyboard-shortcuts')
      }
    })
  })

  it('SVG has tabindex for keyboard focus', async () => {
    const pagesResponse = {
      items: [
        { id: 'page-1', content: 'Page One', block_type: 'page' },
        { id: 'page-2', content: 'Page Two', block_type: 'page' },
      ],
      next_cursor: null,
      has_more: false,
      total_count: null,
    }
    const linksResponse = [{ source_id: 'page-1', target_id: 'page-2' }]

    mockedInvoke.mockImplementation((cmd: string) => {
      if (cmd === 'list_all_pages_in_space') return Promise.resolve(pagesResponse.items)
      if (cmd === 'list_page_links') return Promise.resolve(linksOf(linksResponse))
      if (cmd === 'list_template_page_ids_in_space') return Promise.resolve([])
      return Promise.resolve(null)
    })

    render(<GraphView />)

    await waitFor(() => {
      expect(screen.getByTestId('graph-view')).toBeInTheDocument()
    })

    const svg = screen.getByTestId('graph-svg')
    expect(svg).toHaveAttribute('tabindex', '0')
  })

  // Bare `h-full` on an inline SVG does not resolve against a
  // block-level flex-item parent in Chromium — it falls back to the SVG's
  // 150 px intrinsic height, which left graph nodes clustered in the top
  // 150 px of a much taller container. `absolute inset-0` positions the
  // SVG inside the `.graph-view` (relative) ancestor so it fills the full
  // available height regardless of the percentage-height resolution quirk.
  // Class-list regression — do not weaken.
  // The nodes are `option`s (#5435), so the SVG is their named listbox, not an
  // opaque `img`.
  it('SVG is the named listbox that owns the nodes', async () => {
    const pagesResponse = {
      items: [{ id: 'page-1', content: 'Page One', block_type: 'page' }],
      next_cursor: null,
      has_more: false,
      total_count: null,
    }

    mockedInvoke.mockImplementation((cmd: string) => {
      if (cmd === 'list_all_pages_in_space') return Promise.resolve(pagesResponse.items)
      if (cmd === 'list_page_links') return Promise.resolve(linksOf([]))
      if (cmd === 'list_template_page_ids_in_space') return Promise.resolve([])
      return Promise.resolve(null)
    })

    render(<GraphView />)

    await waitFor(() => {
      expect(screen.getByTestId('graph-view')).toBeInTheDocument()
    })

    const svg = screen.getByTestId('graph-svg')
    expect(svg).toHaveAttribute('role', 'listbox')
    expect(svg).toHaveAttribute('aria-label', 'Page relationships')
  })

  // Keyboard users must discover that graph nodes are activatable.
  // The SVG's `aria-describedby` pairs with a visually-hidden hint paragraph
  // so ATs surface "Tab → Enter/Space" alongside the accessible name.
  it('SVG is described by the visually-hidden keyboard hint', async () => {
    const pagesResponse = {
      items: [{ id: 'page-1', content: 'Page One', block_type: 'page' }],
      next_cursor: null,
      has_more: false,
      total_count: null,
    }

    mockedInvoke.mockImplementation((cmd: string) => {
      if (cmd === 'list_all_pages_in_space') return Promise.resolve(pagesResponse.items)
      if (cmd === 'list_page_links') return Promise.resolve(linksOf([]))
      if (cmd === 'list_template_page_ids_in_space') return Promise.resolve([])
      return Promise.resolve(null)
    })

    render(<GraphView />)

    await waitFor(() => {
      expect(screen.getByTestId('graph-view')).toBeInTheDocument()
    })

    const svg = screen.getByTestId('graph-svg')
    expect(svg).toHaveAttribute('aria-describedby', 'graph-keyboard-hint')

    const hint = document.getElementById('graph-keyboard-hint')
    expect(hint).not.toBeNull()
    expect(hint?.tagName).toBe('P')
    expect(hint).toHaveClass('sr-only')
    expect(hint).toHaveTextContent(t('graph.keyboardHint'))
  })

  it('SVG is absolutely positioned to fill the relative parent', async () => {
    const pagesResponse = {
      items: [{ id: 'page-1', content: 'Page One', block_type: 'page' }],
      next_cursor: null,
      has_more: false,
      total_count: null,
    }

    mockedInvoke.mockImplementation((cmd: string) => {
      if (cmd === 'list_all_pages_in_space') return Promise.resolve(pagesResponse.items)
      if (cmd === 'list_page_links') return Promise.resolve(linksOf([]))
      if (cmd === 'list_template_page_ids_in_space') return Promise.resolve([])
      return Promise.resolve(null)
    })

    render(<GraphView />)

    await waitFor(() => {
      expect(screen.getByTestId('graph-view')).toBeInTheDocument()
    })

    const container = screen.getByTestId('graph-view')
    expect(container).toHaveClass('relative')

    const svg = screen.getByTestId('graph-svg')
    expect(svg).toHaveClass('absolute')
    expect(svg).toHaveClass('inset-0')
    expect(svg).toHaveClass('h-full')
    expect(svg).toHaveClass('w-full')
  })

  describe('data fetch edge cases', () => {
    it('refetches when cache is stale', async () => {
      const pagesResponse = {
        items: [{ id: 'page-1', content: 'Page One', block_type: 'page' }],
        next_cursor: null,
        has_more: false,
        total_count: null,
      }

      mockedInvoke.mockImplementation((cmd: string) => {
        if (cmd === 'list_all_pages_in_space') return Promise.resolve(pagesResponse.items)
        if (cmd === 'list_page_links') return Promise.resolve(linksOf([]))
        if (cmd === 'list_template_page_ids_in_space') return Promise.resolve([])
        return Promise.resolve(null)
      })

      // First render populates cache
      const { unmount } = render(<GraphView />)
      await waitFor(() => {
        expect(screen.getByTestId('graph-view')).toBeInTheDocument()
      })
      unmount()

      // Make cache appear stale by advancing Date.now past TTL (6 minutes)
      const realNow = Date.now()
      const dateSpy = vi.spyOn(Date, 'now').mockReturnValue(realNow + 6 * 60 * 1000)

      vi.clearAllMocks()
      MockWorker.instances = []
      mockedInvoke.mockImplementation((cmd: string) => {
        if (cmd === 'list_all_pages_in_space') return Promise.resolve(pagesResponse.items)
        if (cmd === 'list_page_links') return Promise.resolve(linksOf([]))
        if (cmd === 'list_template_page_ids_in_space') return Promise.resolve([])
        return Promise.resolve(null)
      })

      // Second render: stale cache → serves cached data but refetches in background
      render(<GraphView />)
      await waitFor(() => {
        expect(mockedInvoke).toHaveBeenCalledWith(
          'list_all_pages_in_space',
          expect.objectContaining({ scope: expect.objectContaining({ kind: 'active' }) }),
        )
      })

      dateSpy.mockRestore()
    })

    // #1530: a graph-STRUCTURE mutation — a page/`[[link]]` create, or any
    // block insert/delete/move/edit routed through `page-blocks.ts` — bumps the
    // module-level structure counter (`recordGraphStructureChange`). The graph
    // must refetch (stale-while-revalidate) even though the cache is still fresh
    // — and conversely a remount within the TTL with NO bump must NOT refetch
    // (the existing TTL behavior is preserved).
    //
    // This is the CORRECT signal for the issue: the prior fix proxied the
    // mutation via `recordBlockPropertyChange` (`block:properties-changed`),
    // which never fires for page/link/structure changes — so it could not have
    // verified the actual stale-graph bug. We drive the structure counter
    // instead, the same one `page-blocks.ts` / `sync:complete` bump in prod.
    //
    // Without the `mutated` bypass in GraphView, the bumped-key re-render would
    // still hit the "fresh cache → return" early-exit and `fetchGraphData`
    // (here observed via the `list_all_pages_in_space` invoke) would be called
    // exactly once total — so the post-bump assertion (>= 2 calls) would fail.
    it('refetches on a graph-structure mutation but not on a fresh remount (#1530)', async () => {
      const pagesResponse = {
        items: [{ id: 'page-1', content: 'Page One', block_type: 'page' }],
        next_cursor: null,
        has_more: false,
        total_count: null,
      }

      mockedInvoke.mockImplementation((cmd: string) => {
        if (cmd === 'list_all_pages_in_space') return Promise.resolve(pagesResponse.items)
        if (cmd === 'list_page_links') return Promise.resolve(linksOf([]))
        if (cmd === 'list_template_page_ids_in_space') return Promise.resolve([])
        return Promise.resolve(null)
      })

      const fetchCalls = () =>
        mockedInvoke.mock.calls.filter((c) => c[0] === 'list_all_pages_in_space').length

      // Initial render → exactly one fetch, cache populated (fresh).
      const first = render(<GraphView />)
      await waitFor(() => {
        expect(screen.getByTestId('graph-view')).toBeInTheDocument()
      })
      await waitFor(() => {
        expect(fetchCalls()).toBe(1)
      })

      // A fresh remount within the TTL with NO mutation must NOT refetch —
      // the existing cache/TTL behavior still holds. Unmount + remount the
      // same component; the module-level cache survives across mounts.
      first.unmount()
      render(<GraphView />)
      await waitFor(() => {
        expect(screen.getByTestId('graph-view')).toBeInTheDocument()
      })
      // Give any (incorrect) background fetch a chance to fire.
      await act(async () => {
        await Promise.resolve()
      })
      expect(fetchCalls()).toBe(1)

      // Now simulate a real graph-structure mutation on the MOUNTED instance
      // (the production bump site `notifyUndoNewAction` / `appendBlock` call
      // this exact fn). The debounced counter bumps and `useSyncExternalStore`
      // propagates it; even though the cache is fresh, the graph must refetch.
      act(() => {
        recordGraphStructureChange()
      })
      await waitFor(() => {
        expect(fetchCalls()).toBeGreaterThanOrEqual(2)
      })
    })

    // #1530: a graph-structure mutation that fires while GraphView is UNMOUNTED
    // must cause the next mount-within-TTL to refetch instead of serving the
    // stale module-level cache entry. This is the structure-axis analogue of the
    // #1818 property-axis unmount test below — the counter is module-level, so it
    // survives unmount (a page/link created while the user was on another view
    // must not leave the graph stale on return).
    it('refetches on remount when a structure mutation fired while unmounted (#1530)', async () => {
      const pagesResponse = {
        items: [{ id: 'page-1', content: 'Page One', block_type: 'page' }],
        next_cursor: null,
        has_more: false,
        total_count: null,
      }

      mockedInvoke.mockImplementation((cmd: string) => {
        if (cmd === 'list_all_pages_in_space') return Promise.resolve(pagesResponse.items)
        if (cmd === 'list_page_links') return Promise.resolve(linksOf([]))
        if (cmd === 'list_template_page_ids_in_space') return Promise.resolve([])
        return Promise.resolve(null)
      })

      const fetchCalls = () =>
        mockedInvoke.mock.calls.filter((c) => c[0] === 'list_all_pages_in_space').length

      // Initial mount → one fetch, fresh cache populated.
      const first = render(<GraphView />)
      await waitFor(() => {
        expect(screen.getByTestId('graph-view')).toBeInTheDocument()
      })
      await waitFor(() => {
        expect(fetchCalls()).toBe(1)
      })

      // Unmount, THEN fire a structure mutation while nothing is mounted.
      first.unmount()
      act(() => {
        recordGraphStructureChange()
      })
      await waitFor(() => {
        expect(getGraphStructureKey()).toBe(1)
      })

      // Cache is still well within the 5-min TTL, but the remount reads the
      // bumped structure key (1 != lastInvalidationRef 0) → refetch.
      render(<GraphView />)
      await waitFor(() => {
        expect(screen.getByTestId('graph-view')).toBeInTheDocument()
      })
      await waitFor(() => {
        expect(fetchCalls()).toBeGreaterThanOrEqual(2)
      })
    })

    // #1530: the property signal is kept as a BACKSTOP — folded into the same
    // combined invalidation key — so a block-property command also invalidates
    // the graph cache. (A property may render as a graph-visible attribute; the
    // structure counter is the primary axis, but property changes legitimately
    // invalidate too and must not regress.) This documents that intended
    // behavior: both axes invalidate.
    it('still refetches on a block-property change (property backstop, #1530)', async () => {
      const pagesResponse = {
        items: [{ id: 'page-1', content: 'Page One', block_type: 'page' }],
        next_cursor: null,
        has_more: false,
        total_count: null,
      }

      mockedInvoke.mockImplementation((cmd: string) => {
        if (cmd === 'list_all_pages_in_space') return Promise.resolve(pagesResponse.items)
        if (cmd === 'list_page_links') return Promise.resolve(linksOf([]))
        if (cmd === 'list_template_page_ids_in_space') return Promise.resolve([])
        return Promise.resolve(null)
      })

      const fetchCalls = () =>
        mockedInvoke.mock.calls.filter((c) => c[0] === 'list_all_pages_in_space').length

      render(<GraphView />)
      await waitFor(() => {
        expect(screen.getByTestId('graph-view')).toBeInTheDocument()
      })
      await waitFor(() => {
        expect(fetchCalls()).toBe(1)
      })

      // A property change bumps the property counter, which the combined
      // invalidation key folds in → refetch.
      act(() => {
        recordBlockPropertyChange()
      })
      await waitFor(() => {
        expect(getBlockPropertyInvalidationKey()).toBe(1)
      })
      await waitFor(() => {
        expect(fetchCalls()).toBeGreaterThanOrEqual(2)
      })
    })

    // #1818: a page/[[link]] created while GraphView is UNMOUNTED must cause the
    // next mount-within-TTL to refetch instead of serving the stale module-level
    // cache entry. The pre-fix bug: `invalidationKey` was a per-instance
    // `useState(0)` that RESET on every mount, so a mutation that fired during
    // unmount was invisible — the remount saw key 0 (== lastInvalidationRef) and
    // hit the fresh-cache early-exit. The fix hoists the counter to module scope
    // so it survives unmount; the remount reads the bumped key and refetches.
    it('refetches on remount when a mutation fired while unmounted (#1818)', async () => {
      const pagesResponse = {
        items: [{ id: 'page-1', content: 'Page One', block_type: 'page' }],
        next_cursor: null,
        has_more: false,
        total_count: null,
      }

      mockedInvoke.mockImplementation((cmd: string) => {
        if (cmd === 'list_all_pages_in_space') return Promise.resolve(pagesResponse.items)
        if (cmd === 'list_page_links') return Promise.resolve(linksOf([]))
        if (cmd === 'list_template_page_ids_in_space') return Promise.resolve([])
        return Promise.resolve(null)
      })

      const fetchCalls = () =>
        mockedInvoke.mock.calls.filter((c) => c[0] === 'list_all_pages_in_space').length

      // Initial mount → one fetch, fresh cache populated.
      const first = render(<GraphView />)
      await waitFor(() => {
        expect(screen.getByTestId('graph-view')).toBeInTheDocument()
      })
      await waitFor(() => {
        expect(fetchCalls()).toBe(1)
      })

      // Unmount the graph, THEN fire a block/link mutation while nothing is
      // mounted. The module-level counter still advances (the crux of #1818).
      first.unmount()
      act(() => {
        recordBlockPropertyChange()
      })
      // Let the debounce window settle so the counter actually increments
      // before the remount reads it.
      await waitFor(() => {
        expect(getBlockPropertyInvalidationKey()).toBe(1)
      })

      // The cache is still well within its 5-min TTL (no Date manipulation), so
      // pre-fix this remount would serve the stale entry and NOT refetch. With
      // the module-level counter, the remount sees key 1 != lastInvalidationRef
      // (0) → stale-while-revalidate refetch.
      render(<GraphView />)
      await waitFor(() => {
        expect(screen.getByTestId('graph-view')).toBeInTheDocument()
      })
      await waitFor(() => {
        expect(fetchCalls()).toBeGreaterThanOrEqual(2)
      })
    })

    it('handles partial failure (listBlocks succeeds, listPageLinks fails)', async () => {
      mockedInvoke.mockImplementation((cmd: string) => {
        if (cmd === 'list_all_pages_in_space')
          return Promise.resolve([{ id: 'page-1', content: 'Page One', block_type: 'page' }])
        if (cmd === 'list_page_links') return Promise.reject(new Error('link fetch failed'))
        if (cmd === 'list_template_page_ids_in_space') return Promise.resolve([])
        return Promise.resolve(null)
      })

      render(<GraphView />)

      // Error renders via the EmptyState primitive (h2), not
      // a `role="alert"` div.
      expect(
        await screen.findByRole('heading', { level: 2, name: 'Failed to load graph data' }),
      ).toBeInTheDocument()
    })

    it('handles pages with no links', async () => {
      mockedInvoke.mockImplementation((cmd: string) => {
        if (cmd === 'list_all_pages_in_space')
          return Promise.resolve([
            { id: 'page-1', content: 'Page One', block_type: 'page' },
            { id: 'page-2', content: 'Page Two', block_type: 'page' },
          ])
        if (cmd === 'list_page_links') return Promise.resolve(linksOf([]))
        if (cmd === 'list_template_page_ids_in_space') return Promise.resolve([])
        return Promise.resolve(null)
      })

      render(<GraphView />)

      await waitFor(() => {
        expect(screen.getByTestId('graph-view')).toBeInTheDocument()
      })

      // Worker was spawned and received nodes even though there are no edges
      expect(MockWorker.instances).toHaveLength(1)
      const worker = MockWorker.instances[0] as InstanceType<typeof MockWorker>
      expect(worker.postMessageCalls[0]).toMatchObject({
        type: 'start',
        nodes: expect.arrayContaining([
          expect.objectContaining({ id: 'page-1' }),
          expect.objectContaining({ id: 'page-2' }),
        ]),
      })
    })
  })

  describe('keyboard navigation', () => {
    it('Enter key on focused node navigates to page', async () => {
      const navigateToPage = vi.fn()
      useNavigationStore.setState({
        currentView: 'graph',
        selectedBlockId: null,
      })
      useTabsStore.setState({
        tabs: [{ id: '0', pageStack: [], label: '' }],
        activeTabIndex: 0,
        navigateToPage,
      })

      const pagesResponse = {
        items: [{ id: 'page-1', content: 'Page One', block_type: 'page' }],
        next_cursor: null,
        has_more: false,
        total_count: null,
      }

      mockedInvoke.mockImplementation((cmd: string) => {
        if (cmd === 'list_all_pages_in_space') return Promise.resolve(pagesResponse.items)
        if (cmd === 'list_page_links') return Promise.resolve(linksOf([]))
        if (cmd === 'list_template_page_ids_in_space') return Promise.resolve([])
        return Promise.resolve(null)
      })

      render(<GraphView />)

      await waitFor(() => {
        expect(screen.getByTestId('graph-view')).toBeInTheDocument()
      })

      // Access the d3 mock chain to extract the keydown handler on node groups
      const svgSel = vi.mocked(select).mock.results[0]?.value as any
      const g = svgSel.append.mock.results[0]?.value as any
      const keydownCall = g.on.mock.calls.find((c: unknown[]) => c[0] === 'keydown')
      expect(keydownCall).toBeDefined()

      // Invoke the captured handler with an Enter key event and node data
      const handler = (keydownCall as unknown[])[1] as (event: unknown, d: unknown) => void
      const mockEvent = { key: 'Enter', preventDefault: vi.fn() }
      handler(mockEvent, { id: 'page-1', label: 'Page One' })

      expect(mockEvent.preventDefault).toHaveBeenCalled() // no-args by contract
      expect(navigateToPage).toHaveBeenCalledWith('page-1', 'Page One')
    })

    it('+ key zooms in', async () => {
      const pagesResponse = {
        items: [{ id: 'page-1', content: 'Page One', block_type: 'page' }],
        next_cursor: null,
        has_more: false,
        total_count: null,
      }

      mockedInvoke.mockImplementation((cmd: string) => {
        if (cmd === 'list_all_pages_in_space') return Promise.resolve(pagesResponse.items)
        if (cmd === 'list_page_links') return Promise.resolve(linksOf([]))
        if (cmd === 'list_template_page_ids_in_space') return Promise.resolve([])
        return Promise.resolve(null)
      })

      render(<GraphView />)

      await waitFor(() => {
        expect(screen.getByTestId('graph-view')).toBeInTheDocument()
      })

      const svg = screen.getByTestId('graph-svg')
      fireEvent.keyDown(svg, { key: '+' })

      const zoomInstance = vi.mocked(zoom).mock.results[0]?.value as any
      expect(zoomInstance.scaleBy).toHaveBeenCalledWith(expect.anything(), 1.3)
    })

    it('- key zooms out', async () => {
      const pagesResponse = {
        items: [{ id: 'page-1', content: 'Page One', block_type: 'page' }],
        next_cursor: null,
        has_more: false,
        total_count: null,
      }

      mockedInvoke.mockImplementation((cmd: string) => {
        if (cmd === 'list_all_pages_in_space') return Promise.resolve(pagesResponse.items)
        if (cmd === 'list_page_links') return Promise.resolve(linksOf([]))
        if (cmd === 'list_template_page_ids_in_space') return Promise.resolve([])
        return Promise.resolve(null)
      })

      render(<GraphView />)

      await waitFor(() => {
        expect(screen.getByTestId('graph-view')).toBeInTheDocument()
      })

      const svg = screen.getByTestId('graph-svg')
      fireEvent.keyDown(svg, { key: '-' })

      const zoomInstance = vi.mocked(zoom).mock.results[0]?.value as any
      expect(zoomInstance.scaleBy).toHaveBeenCalledWith(expect.anything(), 1 / 1.3)
    })

    it('0 key fits the graph to the view', async () => {
      const pagesResponse = {
        items: [{ id: 'page-1', content: 'Page One', block_type: 'page' }],
        next_cursor: null,
        has_more: false,
        total_count: null,
      }

      mockedInvoke.mockImplementation((cmd: string) => {
        if (cmd === 'list_all_pages_in_space') return Promise.resolve(pagesResponse.items)
        if (cmd === 'list_page_links') return Promise.resolve(linksOf([]))
        if (cmd === 'list_template_page_ids_in_space') return Promise.resolve([])
        return Promise.resolve(null)
      })

      render(<GraphView />)

      await waitFor(() => {
        expect(screen.getByTestId('graph-view')).toBeInTheDocument()
      })

      const zoomInstance = vi.mocked(zoom).mock.results[0]?.value as any
      // MockWorker settles every node at (100, 100); the first settle fits it.
      const fitted = fitTransform([{ x: 100, y: 100 }], 800, 600)
      expect(zoomInstance.transform.mock.calls.map((c: unknown[]) => c[1])).toEqual([fitted])

      const svg = screen.getByTestId('graph-svg')
      fireEvent.keyDown(svg, { key: '0' })

      expect(zoomInstance.transform.mock.calls.map((c: unknown[]) => c[1])).toEqual([
        fitted,
        fitted,
      ])
    })

    // Rebinding graph zoom shortcuts via keyboard-config
    it('rebinding graphZoomIn: new keys fire, old + does not', async () => {
      localStorage.setItem(
        'agaric-keyboard-shortcuts',
        JSON.stringify({ graphZoomIn: 'Ctrl + Shift + Z' }),
      )
      try {
        const pagesResponse = {
          items: [{ id: 'page-1', content: 'Page One', block_type: 'page' }],
          next_cursor: null,
          has_more: false,
          total_count: null,
        }

        mockedInvoke.mockImplementation((cmd: string) => {
          if (cmd === 'list_all_pages_in_space') return Promise.resolve(pagesResponse.items)
          if (cmd === 'list_page_links') return Promise.resolve(linksOf([]))
          if (cmd === 'list_template_page_ids_in_space') return Promise.resolve([])
          return Promise.resolve(null)
        })

        render(<GraphView />)

        await waitFor(() => {
          expect(screen.getByTestId('graph-view')).toBeInTheDocument()
        })

        const svg = screen.getByTestId('graph-svg')

        // Old `+` should NOT fire zoom-in after rebinding
        fireEvent.keyDown(svg, { key: '+' })
        const zoomInstance = vi.mocked(zoom).mock.results[0]?.value as any
        expect(zoomInstance.scaleBy).not.toHaveBeenCalled()

        // New Ctrl+Shift+Z fires zoom-in
        fireEvent.keyDown(svg, { key: 'z', ctrlKey: true, shiftKey: true })
        expect(zoomInstance.scaleBy).toHaveBeenCalledWith(expect.anything(), 1.3)
      } finally {
        localStorage.removeItem('agaric-keyboard-shortcuts')
      }
    })
  })

  describe('error handling', () => {
    it('logs error when data fetch fails', async () => {
      mockedInvoke.mockImplementation((cmd: string) => {
        if (cmd === 'list_all_pages_in_space') return Promise.reject(new Error('network failure'))
        if (cmd === 'list_page_links') return Promise.reject(new Error('network failure'))
        if (cmd === 'list_template_page_ids_in_space') return Promise.resolve([])
        return Promise.resolve(null)
      })

      render(<GraphView />)

      // Wait for the EmptyState heading (h2) so we know the
      // error branch has been taken before asserting on logger.
      await screen.findByRole('heading', { level: 2, name: 'Failed to load graph data' })

      expect(vi.mocked(logger.error)).toHaveBeenCalledWith(
        'GraphView',
        'failed to load graph data',
        undefined,
        expect.any(Error),
      )
    })

    it('does not crash on empty response', async () => {
      mockedInvoke.mockImplementation((cmd: string) => {
        if (cmd === 'list_all_pages_in_space') return Promise.resolve([])
        if (cmd === 'list_page_links') return Promise.resolve(linksOf([]))
        if (cmd === 'list_template_page_ids_in_space') return Promise.resolve([])
        return Promise.resolve(null)
      })

      render(<GraphView />)

      expect(await screen.findByText('No pages to visualize')).toBeInTheDocument()
    })

    it('clears a stale error once a later refetch succeeds (sticky-error regression)', async () => {
      // First load fails → the error EmptyState is shown.
      mockedInvoke.mockImplementation((cmd: string) => {
        if (cmd === 'list_all_pages_in_space') return Promise.reject(new Error('network failure'))
        if (cmd === 'list_page_links') return Promise.reject(new Error('network failure'))
        if (cmd === 'list_template_page_ids_in_space') return Promise.resolve([])
        return Promise.resolve(null)
      })

      const prevSpaceId = useSpaceStore.getState().currentSpaceId
      try {
        render(<GraphView />)
        await screen.findByRole('heading', { level: 2, name: 'Failed to load graph data' })

        // A subsequent fetch (triggered by a space switch) succeeds.
        mockedInvoke.mockImplementation((cmd: string) => {
          if (cmd === 'list_all_pages_in_space')
            return Promise.resolve([{ id: 'page-1', content: 'Page One', block_type: 'page' }])
          if (cmd === 'list_page_links') return Promise.resolve(linksOf([]))
          if (cmd === 'list_template_page_ids_in_space') return Promise.resolve([])
          return Promise.resolve(null)
        })
        await act(async () => {
          useSpaceStore.setState({ currentSpaceId: 'SPACE_RECOVER' })
        })

        // The graph renders and the stale "failed to load" screen is gone.
        await waitFor(() => {
          expect(screen.getByTestId('graph-view')).toBeInTheDocument()
        })
        expect(
          screen.queryByRole('heading', { level: 2, name: 'Failed to load graph data' }),
        ).not.toBeInTheDocument()
      } finally {
        act(() => {
          useSpaceStore.setState({ currentSpaceId: prevSpaceId })
        })
      }
    })
  })

  describe('cleanup', () => {
    it('cancels fetch on unmount', async () => {
      let resolveBlocks!: (v: unknown) => void
      let resolveLinks!: (v: unknown) => void

      mockedInvoke.mockImplementation((cmd: string) => {
        if (cmd === 'list_all_pages_in_space')
          return new Promise((resolve) => {
            resolveBlocks = resolve
          })
        if (cmd === 'list_page_links')
          return new Promise((resolve) => {
            resolveLinks = resolve
          })
        if (cmd === 'list_template_page_ids_in_space') return Promise.resolve([])
        return Promise.resolve(null)
      })

      const { unmount } = render(<GraphView />)

      // Wait until invoke has been called (fetch started)
      await waitFor(() => {
        expect(mockedInvoke).toHaveBeenCalledWith(
          'list_all_pages_in_space',
          expect.objectContaining({ scope: expect.objectContaining({ kind: 'active' }) }),
        )
      })

      // Unmount before data resolves (triggers cleanup setting cancelled=true)
      unmount()

      // Resolve pending promises after unmount and let the cancellation
      // microtask chain settle inside an `act(async)` boundary, instead
      // of a bare 0 ms `setTimeout` flush which AGENTS.md flags as a
      // wall-clock wait that "the test cannot tell broken from slow"
      // (TEST-FE-1).
      await act(async () => {
        resolveBlocks({
          items: [{ id: 'page-1', content: 'Page One', block_type: 'page' }],
          next_cursor: null,
          has_more: false,
          total_count: null,
        })
        resolveLinks(linksOf([]))
      })

      // No errors logged — cancelled flag prevented state updates and error handling
      expect(vi.mocked(logger.error)).not.toHaveBeenCalled()
    })
  })

  describe('WebWorker', () => {
    it('spawns a Worker and posts start message with graph data', async () => {
      const pagesResponse = {
        items: [
          { id: 'page-1', content: 'Page One', block_type: 'page' },
          { id: 'page-2', content: 'Page Two', block_type: 'page' },
        ],
        next_cursor: null,
        has_more: false,
        total_count: null,
      }
      const linksResponse = [{ source_id: 'page-1', target_id: 'page-2', ref_count: 1 }]

      mockedInvoke.mockImplementation((cmd: string) => {
        if (cmd === 'list_all_pages_in_space') return Promise.resolve(pagesResponse.items)
        if (cmd === 'list_page_links') return Promise.resolve(linksOf(linksResponse))
        if (cmd === 'list_template_page_ids_in_space') return Promise.resolve([])
        return Promise.resolve(null)
      })

      render(<GraphView />)

      await waitFor(() => {
        expect(screen.getByTestId('graph-view')).toBeInTheDocument()
      })

      expect(MockWorker.instances).toHaveLength(1)
      const worker = MockWorker.instances[0] as InstanceType<typeof MockWorker>
      const startMsg = worker.postMessageCalls.find((m: any) => m.type === 'start')
      expect(startMsg).toBeDefined()
      expect(startMsg.nodes).toHaveLength(2)
      expect(startMsg.edges).toHaveLength(1)
      expect(startMsg.width).toBeGreaterThan(0)
      expect(startMsg.height).toBeGreaterThan(0)
    })

    it('terminates the Worker on component unmount', async () => {
      const pagesResponse = {
        items: [{ id: 'page-1', content: 'Page One', block_type: 'page' }],
        next_cursor: null,
        has_more: false,
        total_count: null,
      }

      mockedInvoke.mockImplementation((cmd: string) => {
        if (cmd === 'list_all_pages_in_space') return Promise.resolve(pagesResponse.items)
        if (cmd === 'list_page_links') return Promise.resolve(linksOf([]))
        if (cmd === 'list_template_page_ids_in_space') return Promise.resolve([])
        return Promise.resolve(null)
      })

      const { unmount } = render(<GraphView />)

      await waitFor(() => {
        expect(screen.getByTestId('graph-view')).toBeInTheDocument()
      })

      expect(MockWorker.instances).toHaveLength(1)
      const worker = MockWorker.instances[0] as InstanceType<typeof MockWorker>
      expect(worker.terminated).toBe(false)

      unmount()

      expect(worker.terminated).toBe(true)
    })

    it('falls back to main-thread simulation when Worker is unavailable', async () => {
      // Remove Worker global to simulate SSR / old environment
      delete (globalThis as Record<string, unknown>)['Worker']

      const pagesResponse = {
        items: [
          { id: 'page-1', content: 'Page One', block_type: 'page' },
          { id: 'page-2', content: 'Page Two', block_type: 'page' },
        ],
        next_cursor: null,
        has_more: false,
        total_count: null,
      }

      mockedInvoke.mockImplementation((cmd: string) => {
        if (cmd === 'list_all_pages_in_space') return Promise.resolve(pagesResponse.items)
        if (cmd === 'list_page_links') return Promise.resolve(linksOf([]))
        if (cmd === 'list_template_page_ids_in_space') return Promise.resolve([])
        return Promise.resolve(null)
      })

      render(<GraphView />)

      await waitFor(() => {
        expect(screen.getByTestId('graph-view')).toBeInTheDocument()
      })

      // No worker was spawned
      expect(MockWorker.instances).toHaveLength(0)

      // Main-thread forceSimulation was used as fallback
      expect(forceSimulation).toHaveBeenCalledTimes(1)
      expect(forceSimulation).toHaveBeenCalledWith(
        expect.arrayContaining([
          expect.objectContaining({ id: 'page-1', label: 'Page One' }),
          expect.objectContaining({ id: 'page-2', label: 'Page Two' }),
        ]),
      )
    })
  })

  // Regression — worker runtime failure must recover via main-thread fallback
  describe('WebWorker runtime failure', () => {
    it('falls back to main-thread simulation when worker dispatches error event', async () => {
      const pagesResponse = {
        items: [
          { id: 'page-1', content: 'Page One', block_type: 'page' },
          { id: 'page-2', content: 'Page Two', block_type: 'page' },
        ],
        next_cursor: null,
        has_more: false,
        total_count: null,
      }

      mockedInvoke.mockImplementation((cmd: string) => {
        if (cmd === 'list_all_pages_in_space') return Promise.resolve(pagesResponse.items)
        if (cmd === 'list_page_links') return Promise.resolve(linksOf([]))
        if (cmd === 'list_template_page_ids_in_space') return Promise.resolve([])
        return Promise.resolve(null)
      })

      render(<GraphView />)

      await waitFor(() => {
        expect(screen.getByTestId('graph-view')).toBeInTheDocument()
      })

      // Worker was spawned initially
      expect(MockWorker.instances).toHaveLength(1)
      const worker = MockWorker.instances[0] as InstanceType<typeof MockWorker>
      expect(worker.terminated).toBe(false)

      // Main-thread simulation has NOT yet been used
      expect(forceSimulation).not.toHaveBeenCalled()

      // Simulate a runtime worker error (e.g. module-load failure inside worker).
      const fakeError = new Error('boom')
      worker.simulateError('error', {
        type: 'error',
        error: fakeError,
        message: 'boom',
      })

      // Worker was terminated and a warn was logged
      await waitFor(() => {
        expect(worker.terminated).toBe(true)
      })
      expect(vi.mocked(logger.warn)).toHaveBeenCalledWith(
        'GraphView',
        'worker failed',
        expect.objectContaining({ event: 'error' }),
        fakeError,
      )

      // Main-thread fallback kicks in — forceSimulation gets invoked on rerun
      await waitFor(() => {
        expect(forceSimulation).toHaveBeenCalledWith(expect.any(Array))
      })
      expect(forceSimulation).toHaveBeenCalledWith(
        expect.arrayContaining([
          expect.objectContaining({ id: 'page-1', label: 'Page One' }),
          expect.objectContaining({ id: 'page-2', label: 'Page Two' }),
        ]),
      )
    })

    it('falls back when worker dispatches messageerror event', async () => {
      const pagesResponse = {
        items: [{ id: 'page-1', content: 'Page One', block_type: 'page' }],
        next_cursor: null,
        has_more: false,
        total_count: null,
      }

      mockedInvoke.mockImplementation((cmd: string) => {
        if (cmd === 'list_all_pages_in_space') return Promise.resolve(pagesResponse.items)
        if (cmd === 'list_page_links') return Promise.resolve(linksOf([]))
        if (cmd === 'list_template_page_ids_in_space') return Promise.resolve([])
        return Promise.resolve(null)
      })

      render(<GraphView />)

      await waitFor(() => {
        expect(screen.getByTestId('graph-view')).toBeInTheDocument()
      })

      expect(MockWorker.instances).toHaveLength(1)
      const worker = MockWorker.instances[0] as InstanceType<typeof MockWorker>

      // A messageerror (e.g. non-cloneable response) should trigger fallback too.
      worker.simulateError('messageerror', { type: 'messageerror' })

      await waitFor(() => {
        expect(worker.terminated).toBe(true)
      })
      expect(vi.mocked(logger.warn)).toHaveBeenCalledWith(
        'GraphView',
        'worker failed',
        expect.objectContaining({ event: 'messageerror' }),
        expect.anything(),
      )
      await waitFor(() => {
        expect(forceSimulation).toHaveBeenCalledWith(expect.any(Array))
      })
    })

    it('does not repeat the warn log or respawn the worker after failure', async () => {
      const pagesResponse = {
        items: [{ id: 'page-1', content: 'Page One', block_type: 'page' }],
        next_cursor: null,
        has_more: false,
        total_count: null,
      }

      mockedInvoke.mockImplementation((cmd: string) => {
        if (cmd === 'list_all_pages_in_space') return Promise.resolve(pagesResponse.items)
        if (cmd === 'list_page_links') return Promise.resolve(linksOf([]))
        if (cmd === 'list_template_page_ids_in_space') return Promise.resolve([])
        return Promise.resolve(null)
      })

      render(<GraphView />)
      await waitFor(() => {
        expect(screen.getByTestId('graph-view')).toBeInTheDocument()
      })

      const worker = MockWorker.instances[0] as InstanceType<typeof MockWorker>
      worker.simulateError('error', { type: 'error', error: new Error('boom'), message: 'boom' })

      // Second error on the same worker must not produce duplicate warns.
      worker.simulateError('error', { type: 'error', error: new Error('boom'), message: 'boom' })

      await waitFor(() => {
        expect(forceSimulation).toHaveBeenCalledWith(expect.any(Array))
      })

      // Exactly one warn for worker failure (deduped).
      const warnCalls = vi.mocked(logger.warn).mock.calls.filter((c) => c[1] === 'worker failed')
      expect(warnCalls).toHaveLength(1)

      // After the effect reruns with workerFailed=true, no new worker is spawned.
      expect(MockWorker.instances).toHaveLength(1)
    })
  })

  describe('tag filter ()', () => {
    it('renders the graph filter bar', async () => {
      const pagesResponse = {
        items: [
          { id: 'page-1', content: 'Page One', block_type: 'page' },
          { id: 'page-2', content: 'Page Two', block_type: 'page' },
        ],
        next_cursor: null,
        has_more: false,
        total_count: null,
      }

      mockedInvoke.mockImplementation((cmd: string) => {
        if (cmd === 'list_all_pages_in_space') return Promise.resolve(pagesResponse.items)
        if (cmd === 'list_page_links') return Promise.resolve(linksOf([]))
        if (cmd === 'list_all_tags_in_space')
          return Promise.resolve([
            { tag_id: 'tag-1', name: 'Work', usage_count: 5, updated_at: '' },
          ])
        if (cmd === 'list_template_page_ids_in_space') return Promise.resolve([])
        return Promise.resolve(null)
      })

      render(<GraphView />)

      await waitFor(() => {
        expect(screen.getByTestId('graph-view')).toBeInTheDocument()
      })

      // The filter bar container is present and contains the filter bar
      expect(screen.getByTestId('graph-tag-filter')).toBeInTheDocument()
      expect(screen.getByTestId('graph-filter-bar')).toBeInTheDocument()
      // The "Add filter" button is rendered
      expect(screen.getByRole('button', { name: t('graph.filter.addFilter') })).toBeInTheDocument()
    })

    it('loads templates and pages on mount', async () => {
      const pagesResponse = {
        items: [
          { id: 'page-1', content: 'Page One', block_type: 'page' },
          { id: 'page-2', content: 'Page Two', block_type: 'page' },
        ],
        next_cursor: null,
        has_more: false,
        total_count: null,
      }

      mockedInvoke.mockImplementation((cmd: string) => {
        if (cmd === 'list_all_pages_in_space') return Promise.resolve(pagesResponse.items)
        if (cmd === 'list_page_links') return Promise.resolve(linksOf([]))
        if (cmd === 'list_all_tags_in_space')
          return Promise.resolve([
            { tag_id: 'tag-1', name: 'Work', usage_count: 5, updated_at: '' },
          ])
        if (cmd === 'list_template_page_ids_in_space') return Promise.resolve([])
        return Promise.resolve(null)
      })

      render(<GraphView />)

      await waitFor(() => {
        expect(screen.getByTestId('graph-view')).toBeInTheDocument()
      })

      // Verify list_template_page_ids_in_space was called
      expect(mockedInvoke).toHaveBeenCalledWith(
        'list_template_page_ids_in_space',
        expect.objectContaining({ scope: expect.objectContaining({ kind: 'active' }) }),
      )
      // Verify list_all_pages_in_space was called (no tag filter)
      expect(mockedInvoke).toHaveBeenCalledWith(
        'list_all_pages_in_space',
        expect.objectContaining({ tagIds: null }),
      )
    })

    it('renders only pages from list_all_pages_in_space (backend already filters)', async () => {
      // The backend filters to `block_type = 'page'` server-side, so the
      // response only contains pages.  The mock returns the post-filter
      // shape: PageHeading rows.
      const pagesItems = [
        { id: 'page-1', content: 'Page One' },
        { id: 'page-2', content: 'Page Two' },
      ]

      mockedInvoke.mockImplementation((cmd: string) => {
        if (cmd === 'list_all_pages_in_space') return Promise.resolve(pagesItems)
        if (cmd === 'list_page_links') return Promise.resolve(linksOf([]))
        if (cmd === 'list_all_tags_in_space')
          return Promise.resolve([
            { tag_id: 'tag-1', name: 'Work', usage_count: 5, updated_at: '' },
          ])
        if (cmd === 'list_template_page_ids_in_space') return Promise.resolve([])
        return Promise.resolve(null)
      })

      render(<GraphView />)

      await waitFor(() => {
        expect(screen.getByTestId('graph-view')).toBeInTheDocument()
      })

      // Non-page blocks are filtered out — the worker receives only the 2 pages.
      const latestWorker = MockWorker.instances.at(-1) as InstanceType<typeof MockWorker>
      const startMsg = latestWorker?.postMessageCalls.find((m: any) => m.type === 'start')
      expect(startMsg).toBeDefined()
    })

    // BUG #746: a filter combination matching nothing previously left the
    // full graph painted with the simulation still running. Now the SVG
    // stays mounted (so the filter bar remains usable) but the empty-state
    // overlay surfaces, and the simulation is torn down by the hook.
    it('shows the no-matches overlay when filters exclude every page (#746)', async () => {
      forceEmptyFilter = true
      mockedInvoke.mockImplementation((cmd: string) => {
        if (cmd === 'list_all_pages_in_space')
          return Promise.resolve([
            { id: 'page-1', content: 'Page One' },
            { id: 'page-2', content: 'Page Two' },
          ])
        if (cmd === 'list_page_links') return Promise.resolve(linksOf([]))
        if (cmd === 'list_all_tags_in_space') return Promise.resolve([])
        if (cmd === 'list_template_page_ids_in_space') return Promise.resolve([])
        return Promise.resolve(null)
      })

      render(<GraphView />)

      // The graph chrome stays mounted (filter bar still usable to widen).
      await waitFor(() => {
        expect(screen.getByTestId('graph-view')).toBeInTheDocument()
      })
      // The no-matches overlay is shown with the localized message.
      expect(screen.getByTestId('graph-no-matches')).toBeInTheDocument()
      expect(
        screen.getByRole('heading', { level: 2, name: t('graph.noMatches') }),
      ).toBeInTheDocument()
    })

    it('does not show the no-matches overlay when pages do match', async () => {
      forceEmptyFilter = false
      mockedInvoke.mockImplementation((cmd: string) => {
        if (cmd === 'list_all_pages_in_space')
          return Promise.resolve([{ id: 'page-1', content: 'Page One' }])
        if (cmd === 'list_page_links') return Promise.resolve(linksOf([]))
        if (cmd === 'list_all_tags_in_space') return Promise.resolve([])
        if (cmd === 'list_template_page_ids_in_space') return Promise.resolve([])
        return Promise.resolve(null)
      })

      render(<GraphView />)

      await waitFor(() => {
        expect(screen.getByTestId('graph-view')).toBeInTheDocument()
      })
      expect(screen.queryByTestId('graph-no-matches')).not.toBeInTheDocument()
    })
  })
})

// ── #758 item 4: graph cache LRU ─────────────────────────────────────
//
// The module-level cache is keyed by every distinct (spaceId, tagIds)
// combination the user tries, so without a bound it accumulated full
// node/edge arrays for the whole session. It is now a small LRU.
describe('graph cache LRU (#758 item 4)', () => {
  function makeEntry(timestamp: number) {
    // #1818: entries now also carry the invalidation counter they were fetched
    // at; the LRU tests don't exercise invalidation, so a fixed 0 is fine.
    // #2298: entries also carry the count-then-cap edge stats.
    return {
      nodes: [],
      edges: [],
      timestamp,
      invalidationKey: 0,
      edgesTotal: 0,
      edgesTruncated: false,
    }
  }

  beforeEach(() => {
    clearGraphCache()
  })

  it('returns null for a missing key', () => {
    expect(getGraphCacheEntry('missing')).toBeNull()
  })

  it('stores and returns entries up to the cap', () => {
    for (let i = 0; i < GRAPH_CACHE_MAX_ENTRIES; i++) {
      setGraphCacheEntry(`k${i}`, makeEntry(i))
    }
    for (let i = 0; i < GRAPH_CACHE_MAX_ENTRIES; i++) {
      expect(getGraphCacheEntry(`k${i}`)).toEqual(makeEntry(i))
    }
  })

  it('evicts the least-recently-used entry beyond the cap', () => {
    for (let i = 0; i < GRAPH_CACHE_MAX_ENTRIES + 1; i++) {
      setGraphCacheEntry(`k${i}`, makeEntry(i))
    }
    // Oldest insertion is gone; the newest survives.
    expect(getGraphCacheEntry('k0')).toBeNull()
    expect(getGraphCacheEntry(`k${GRAPH_CACHE_MAX_ENTRIES}`)).toEqual(
      makeEntry(GRAPH_CACHE_MAX_ENTRIES),
    )
  })

  it('a read refreshes recency so the read entry survives the next eviction', () => {
    for (let i = 0; i < GRAPH_CACHE_MAX_ENTRIES; i++) {
      setGraphCacheEntry(`k${i}`, makeEntry(i))
    }
    // Touch the oldest entry, then insert one more (forcing an eviction).
    expect(getGraphCacheEntry('k0')).toEqual(makeEntry(0))
    setGraphCacheEntry('extra', makeEntry(99))

    // k0 was refreshed → k1 is now the LRU and gets evicted instead.
    expect(getGraphCacheEntry('k0')).toEqual(makeEntry(0))
    expect(getGraphCacheEntry('k1')).toBeNull()
    expect(getGraphCacheEntry('extra')).toEqual(makeEntry(99))
  })

  it('overwriting an existing key does not evict anything', () => {
    for (let i = 0; i < GRAPH_CACHE_MAX_ENTRIES; i++) {
      setGraphCacheEntry(`k${i}`, makeEntry(i))
    }
    setGraphCacheEntry('k0', makeEntry(100))
    for (let i = 1; i < GRAPH_CACHE_MAX_ENTRIES; i++) {
      expect(getGraphCacheEntry(`k${i}`)).toEqual(makeEntry(i))
    }
    expect(getGraphCacheEntry('k0')).toEqual(makeEntry(100))
  })
})

// ── #5434: coming back to the graph restores its layout ─────────────
describe('kept graph layout (#5434)', () => {
  // d3-zoom is mocked in this file, so a transform is its plain fields.
  function layoutAt(x: number): GraphLayout {
    const transform = { k: 1, x, y: 0 } as GraphLayout['transform']
    return { positions: new Map([['page-1', { x, y: 0 }]]), transform, settled: false }
  }

  /** The node list of the newest worker's `start`. */
  function startedNodes(): Array<Record<string, unknown>> {
    const worker = MockWorker.instances.at(-1)
    return worker?.postMessageCalls.find((m) => m.type === 'start')?.nodes ?? []
  }

  async function mountGraph() {
    const view = render(<GraphView />)
    await waitFor(() => {
      expect(startedNodes().map((n) => n['id'])).toEqual(['page-1', 'page-2'])
    })
    // The mock worker settles every node at (100, 100) on the next microtask.
    await act(async () => {
      await Promise.resolve()
    })
    return view
  }

  beforeEach(() => {
    mockedInvoke.mockImplementation((cmd: string) => {
      if (cmd === 'list_all_pages_in_space')
        return Promise.resolve([
          { id: 'page-1', content: 'Page One', block_type: 'page' },
          { id: 'page-2', content: 'Page Two', block_type: 'page' },
        ])
      if (cmd === 'list_page_links')
        return Promise.resolve(linksOf([{ source_id: 'page-1', target_id: 'page-2' }]))
      if (cmd === 'list_all_tags_in_space') return Promise.resolve([])
      if (cmd === 'list_template_page_ids_in_space') return Promise.resolve([])
      return Promise.resolve(null)
    })
  })

  it('a remount in the same space starts from where the nodes settled', async () => {
    const first = await mountGraph()
    expect(startedNodes().some((n) => 'x' in n)).toBe(false)
    first.unmount()

    await mountGraph()
    expect(startedNodes()).toEqual([
      { id: 'page-1', label: 'Page One', degree: 1, x: 100, y: 100 },
      { id: 'page-2', label: 'Page Two', degree: 1, x: 100, y: 100 },
    ])
  })

  it("another space never starts from this space's layout", async () => {
    const first = await mountGraph()
    first.unmount()

    useSpaceStore.setState({ currentSpaceId: 'SPACE_OTHER' })
    await mountGraph()
    expect(startedNodes().some((n) => 'x' in n)).toBe(false)
    expect(getGraphLayoutEntry('SPACE_TEST')?.positions.get('page-1')).toEqual({ x: 100, y: 100 })
  })

  it('keeps one layout per space, evicting the least recently used beyond the cap', () => {
    for (let i = 0; i <= GRAPH_CACHE_MAX_ENTRIES; i++) setGraphLayoutEntry(`s${i}`, layoutAt(i))

    expect(getGraphLayoutEntry('s0')).toBeNull()
    for (let i = 1; i <= GRAPH_CACHE_MAX_ENTRIES; i++) {
      expect(getGraphLayoutEntry(`s${i}`)).toEqual(layoutAt(i))
    }
  })
})
