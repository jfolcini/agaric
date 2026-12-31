/**
 * Tests for GraphView local-graph mode.
 *
 * Validates the "focus on this page" toggle:
 *  - The toggle renders and is disabled when no page is open.
 *  - Enabling it filters the graph to the current page's N-hop neighborhood,
 *    using the data the global graph already fetched (client-side filter; no
 *    extra IPC).
 *  - A page with no links shows just the seed node.
 *  - No a11y violations with the control present.
 *
 * `useGraphSimulation` is mocked so the test can capture the exact node/edge
 * set GraphView hands to the renderer — that captured set IS the local graph.
 */

import { invoke } from '@tauri-apps/api/core'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { makePageHeading } from '@/__tests__/fixtures'
import { mockInvokeCommands } from '@/__tests__/helpers/invoke'
import { clearGraphCache, GraphView } from '@/components/graph/GraphView'
import type { GraphEdge, GraphNode } from '@/lib/graph-types'
import { logger } from '@/lib/logger'
import {
  type LocalGraphPreference,
  PREFERENCES,
  readPreference,
  writePreference,
} from '@/lib/preferences'
import { useNavigationStore } from '@/stores/navigation'
import { showPageInGraph } from '@/stores/show-page-in-graph'
import { useSpaceStore } from '@/stores/space'
import { useTabsStore } from '@/stores/tabs'

vi.mock('@/lib/logger', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

// Capture the node/edge set GraphView passes to the simulation. This is the
// observable output of the local-graph filtering.
let captured: { nodes: GraphNode[]; edges: GraphEdge[] } = { nodes: [], edges: [] }
vi.mock('@/hooks/useGraphSimulation', () => ({
  useGraphSimulation: (args: { nodes: GraphNode[]; edges: GraphEdge[] }) => {
    captured = { nodes: args.nodes, edges: args.edges }
    return { zoomIn: vi.fn(), zoomOut: vi.fn(), fitToView: vi.fn() }
  },
}))

// Set to make the filter bar throw on render, as a crash inside it would.
let filterBarCrashes = false
vi.mock('@/components/graph/GraphFilterBar', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/graph/GraphFilterBar')>()
  return {
    ...actual,
    GraphFilterBar: (props: Parameters<typeof actual.GraphFilterBar>[0]) => {
      if (filterBarCrashes) throw new Error('filter bar crashed')
      return actual.GraphFilterBar(props)
    },
  }
})

const mockedInvoke = vi.mocked(invoke)

// Chain: hub — a — b — c.  hub also links `solo`-free; `island` is isolated.
//   hub → a, a → b, b → c, hub → island? no — island has no links.
const PAGES = [
  makePageHeading({ id: 'hub', content: 'Hub' }),
  makePageHeading({ id: 'a', content: 'Alpha' }),
  makePageHeading({ id: 'b', content: 'Bravo' }),
  makePageHeading({ id: 'c', content: 'Charlie' }),
  makePageHeading({ id: 'island', content: 'Island' }),
]
const LINKS = [
  { source_id: 'hub', target_id: 'a', ref_count: 1 },
  { source_id: 'a', target_id: 'b', ref_count: 1 },
  { source_id: 'b', target_id: 'c', ref_count: 1 },
]

function seedTab(pageId: string | null): void {
  useTabsStore.setState({
    tabs: [
      {
        id: '0',
        pageStack: pageId ? [{ pageId, title: pageId }] : [],
        label: '',
      },
    ],
    activeTabIndex: 0,
  })
}

let templateIds: string[] = []
/** Whether the page links read are only some of nine. */
let truncated = false

beforeEach(() => {
  vi.clearAllMocks()
  clearGraphCache()
  localStorage.clear()
  templateIds = []
  truncated = false
  filterBarCrashes = false
  captured = { nodes: [], edges: [] }
  // b1 — GraphView's page/template fetches are required-active; seed an
  // active space so `fetchGraphData` dispatches instead of short-circuiting
  // to an empty graph. (These tests exercise local-graph mode, not the
  // no-space path.)
  useSpaceStore.setState({
    currentSpaceId: 'SPACE_TEST',
    availableSpaces: [{ id: 'SPACE_TEST', name: 'Test', accent_color: null }],
    isReady: true,
  })
  useNavigationStore.setState({ currentView: 'graph', selectedBlockId: null })
  seedTab('hub')
  mockedInvoke.mockImplementation(
    mockInvokeCommands({
      list_all_pages_in_space: () => PAGES,
      // #2298 count-then-cap — `list_page_links` ships a `PageLinksResponse`
      // envelope (edges + true total + truncated flag).
      list_page_links: () => ({ edges: LINKS, total: truncated ? 9 : LINKS.length, truncated }),
      list_template_page_ids_in_space: () => templateIds,
      list_all_tags_in_space: () => [
        { tag_id: 'work', name: 'work', usage_count: 1, updated_at: '' },
      ],
    }),
  )
})

afterEach(() => {
  seedTab(null)
})

async function renderGraph() {
  render(<GraphView />)
  await waitFor(() => expect(screen.getByTestId('graph-view')).toBeInTheDocument())
}

describe('GraphView local-graph mode (#1429)', () => {
  it('renders the focus toggle and defaults to the global graph (all nodes)', async () => {
    await renderGraph()
    expect(screen.getByTestId('local-graph-toggle')).toBeInTheDocument()
    // Default: every page is shown (no local filtering until toggled).
    expect(captured.nodes.map((n) => n.id).toSorted()).toEqual(['a', 'b', 'c', 'hub', 'island'])
  })

  it('keeps the toggle when the filter bar crashes (#7165)', async () => {
    filterBarCrashes = true
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    await renderGraph()
    expect(screen.queryByTestId('graph-filter-bar')).not.toBeInTheDocument()
    expect(screen.getByTestId('local-graph-toggle')).toBeEnabled()
    consoleError.mockRestore()
  })

  it('disables the toggle when the active tab has no page open', async () => {
    seedTab(null)
    await renderGraph()
    expect(screen.getByTestId('local-graph-toggle')).toBeDisabled()
  })

  it('filters to the 2-hop neighborhood of the current page when activated', async () => {
    await renderGraph()
    fireEvent.click(screen.getByTestId('local-graph-toggle'))
    // hub(0) → a(1) → b(2); c is 3 hops, island is unrelated → both excluded.
    await waitFor(() =>
      expect(captured.nodes.map((n) => n.id).toSorted()).toEqual(['a', 'b', 'hub']),
    )
    const edgeKeys = captured.edges
      .map((e) => `${e.source as string}-${e.target as string}`)
      .toSorted()
    expect(edgeKeys).toEqual(['a-b', 'hub-a'])
  })

  it('narrows to the 1-hop neighborhood via the hop control', async () => {
    await renderGraph()
    fireEvent.click(screen.getByTestId('local-graph-toggle'))
    fireEvent.click(screen.getByRole('radio', { name: '1 hop' }))
    // hub(0) → a(1); b is 2 hops → excluded.
    await waitFor(() => expect(captured.nodes.map((n) => n.id).toSorted()).toEqual(['a', 'hub']))
  })

  it('shows just the seed node for a page with no links', async () => {
    seedTab('island')
    await renderGraph()
    fireEvent.click(screen.getByTestId('local-graph-toggle'))
    await waitFor(() => expect(captured.nodes.map((n) => n.id)).toEqual(['island']))
    expect(captured.edges).toEqual([])
    // Seed-only renders gracefully (no "no matches" overlay).
    expect(screen.queryByTestId('graph-no-matches')).not.toBeInTheDocument()
  })

  // "Open in new tab" puts a journal page on a tab's stack without the
  // Journal redirect, so it can seed local mode under the default journal filter.
  it('keeps a journal-page seed the default journal filter hides (#5370)', async () => {
    localStorage.removeItem('agaric:graph-filters:SPACE_TEST')
    const pages = [
      ...PAGES,
      makePageHeading({ id: 'day', content: '2026-10-08' }),
      makePageHeading({ id: 'other-day', content: '2026-10-07' }),
    ]
    const links = [
      ...LINKS,
      { source_id: 'day', target_id: 'hub', ref_count: 1 },
      { source_id: 'hub', target_id: 'other-day', ref_count: 1 },
    ]
    mockedInvoke.mockImplementation(
      mockInvokeCommands({
        list_all_pages_in_space: () => pages,
        list_page_links: () => ({ edges: links, total: links.length, truncated: false }),
        list_template_page_ids_in_space: () => [],
        list_all_tags_in_space: () => [],
      }),
    )
    seedTab('day')
    await renderGraph()
    await waitFor(() =>
      expect(captured.nodes.map((n) => n.id).toSorted()).toEqual(['a', 'b', 'c', 'hub', 'island']),
    )

    fireEvent.click(screen.getByTestId('local-graph-toggle'))
    // day(0) → hub(1) → a(2); other-day is 2 hops away but still a hidden journal page.
    await waitFor(() =>
      expect(captured.nodes.map((n) => n.id).toSorted()).toEqual(['a', 'day', 'hub']),
    )
  })

  it('restores the full graph when focus mode is turned off', async () => {
    await renderGraph()
    const toggle = screen.getByTestId('local-graph-toggle')
    fireEvent.click(toggle)
    await waitFor(() => expect(captured.nodes.length).toBe(3))
    fireEvent.click(toggle)
    await waitFor(() => expect(captured.nodes.length).toBe(5))
  })

  it('clears local mode when the active tab loses its page and does not reactivate on return (#1752)', async () => {
    await renderGraph()
    const toggle = screen.getByTestId('local-graph-toggle')
    fireEvent.click(toggle)
    // Local mode active: 2-hop neighborhood of hub.
    await waitFor(() => expect(captured.nodes.length).toBe(3))
    expect(toggle).toHaveAttribute('aria-pressed', 'true')

    // Active tab loses its page → local mode must clear back to the full graph.
    act(() => {
      seedTab(null)
    })
    await waitFor(() => expect(captured.nodes.length).toBe(5))
    expect(screen.getByTestId('local-graph-toggle')).toHaveAttribute('aria-pressed', 'false')

    // Returning to a page must NOT silently reactivate local mode.
    act(() => {
      seedTab('hub')
    })
    await waitFor(() =>
      expect(captured.nodes.map((n) => n.id).toSorted()).toEqual(['a', 'b', 'c', 'hub', 'island']),
    )
    expect(screen.getByTestId('local-graph-toggle')).toHaveAttribute('aria-pressed', 'false')
  })

  it('does not issue extra IPC calls when entering local mode', async () => {
    await renderGraph()
    const callsBefore = mockedInvoke.mock.calls.length
    fireEvent.click(screen.getByTestId('local-graph-toggle'))
    await waitFor(() => expect(captured.nodes.length).toBe(3))
    // Client-side filter only — no new backend query.
    expect(mockedInvoke.mock.calls.length).toBe(callsBefore)
  })

  // The page's "Show in graph" action persists the mode and switches
  // view; GraphView must mount straight into the page's neighborhood.
  it('opens in local mode on the open page after Show in graph', async () => {
    useNavigationStore.setState({ currentView: 'page-editor' })
    showPageInGraph()
    expect(useNavigationStore.getState().currentView).toBe('graph')

    await renderGraph()

    await waitFor(() =>
      expect(captured.nodes.map((n) => n.id).toSorted()).toEqual(['a', 'b', 'hub']),
    )
    expect(screen.getByTestId('local-graph-toggle')).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByTestId('local-graph-seed-label')).toHaveTextContent(
      'Showing neighbors of "Hub"',
    )
  })

  it('counts the pages the filters keep only while the whole graph is drawn', async () => {
    localStorage.setItem(
      `agaric:graph-filters:${useSpaceStore.getState().currentSpaceId}`,
      JSON.stringify([{ type: 'hasBacklinks', value: true }]),
    )
    await renderGraph()
    expect(await screen.findByTestId('graph-filter-count')).toHaveTextContent(
      'Showing 3 of 5 pages',
    )

    fireEvent.click(screen.getByTestId('local-graph-toggle'))

    await waitFor(() => expect(screen.queryByTestId('graph-filter-count')).not.toBeInTheDocument())
  })

  it('counts the links drawn, not those of the whole graph, when there are more than were read', async () => {
    truncated = true
    await renderGraph()
    const notice = screen.getByTestId('graph-edges-truncated')
    expect(notice).toHaveTextContent('Showing 3 of 9 links')

    fireEvent.click(screen.getByTestId('local-graph-toggle'))

    await waitFor(() => expect(notice).toHaveTextContent('Showing 2 of 9 links'))
  })

  it('remembers mode and depth across remounts, per space (#5433)', async () => {
    const first = render(<GraphView />)
    await waitFor(() => expect(screen.getByTestId('graph-view')).toBeInTheDocument())
    fireEvent.click(screen.getByTestId('local-graph-toggle'))
    fireEvent.click(screen.getByRole('radio', { name: '1 hop' }))
    await waitFor(() => expect(captured.nodes.map((n) => n.id).toSorted()).toEqual(['a', 'hub']))
    first.unmount()

    await renderGraph()
    await waitFor(() => expect(captured.nodes.map((n) => n.id).toSorted()).toEqual(['a', 'hub']))
    expect(screen.getByTestId('local-graph-toggle')).toHaveAttribute('aria-pressed', 'true')
    cleanup()

    // Another space keeps its own mode: never visited, so the global graph.
    act(() => {
      useSpaceStore.setState({ currentSpaceId: 'SPACE_OTHER' })
    })
    seedTab('hub')
    await renderGraph()
    await waitFor(() => expect(captured.nodes.length).toBe(5))
    expect(screen.getByTestId('local-graph-toggle')).toHaveAttribute('aria-pressed', 'false')
  })

  it('keeps the remembered mode when the graph opens with no page open', async () => {
    writePreference<LocalGraphPreference>(
      PREFERENCES.graphLocal,
      { active: true, hops: 1 },
      'SPACE_TEST',
    )
    seedTab(null)

    await renderGraph()

    // The reset ran, and was not written over the stored mode.
    expect(screen.getByTestId('local-graph-toggle')).toHaveAttribute('aria-pressed', 'false')
    expect(readPreference(PREFERENCES.graphLocal, 'SPACE_TEST')).toEqual({ active: true, hops: 1 })
  })

  it('remembers local mode turned off on a page', async () => {
    writePreference<LocalGraphPreference>(
      PREFERENCES.graphLocal,
      { active: true, hops: 1 },
      'SPACE_TEST',
    )

    await renderGraph()
    await waitFor(() => expect(captured.nodes.map((n) => n.id).toSorted()).toEqual(['a', 'hub']))
    fireEvent.click(screen.getByTestId('local-graph-toggle'))

    expect(readPreference(PREFERENCES.graphLocal, 'SPACE_TEST')).toEqual({ active: false, hops: 1 })
  })

  it('falls back to the global graph with a warning when storage cannot be read (#5433)', async () => {
    writePreference<LocalGraphPreference>(
      PREFERENCES.graphLocal,
      { active: true, hops: 1 },
      'SPACE_TEST',
    )
    const realGetItem = window.localStorage.getItem.bind(window.localStorage)
    const getItem = vi.spyOn(window.localStorage, 'getItem').mockImplementation((key: string) => {
      if (key.startsWith('agaric:graph-local')) throw new Error('storage unavailable')
      return realGetItem(key)
    })
    try {
      await renderGraph()
      await waitFor(() => expect(captured.nodes.length).toBe(5))
      expect(screen.getByTestId('local-graph-toggle')).toHaveAttribute('aria-pressed', 'false')
      expect(vi.mocked(logger.warn)).toHaveBeenCalledWith(
        'preference:agaric:graph-local',
        'Failed to read localStorage preference',
        { key: 'agaric:graph-local:SPACE_TEST' },
        expect.any(Error),
      )
    } finally {
      getItem.mockRestore()
    }
  })

  it('says the seed is hidden when the filters remove it, instead of showing the global graph (#5433)', async () => {
    templateIds = ['hub']
    localStorage.setItem(
      'agaric:graph-filters:SPACE_TEST',
      JSON.stringify([{ type: 'excludeTemplates', value: true }]),
    )
    writePreference<LocalGraphPreference>(
      PREFERENCES.graphLocal,
      { active: true, hops: 2 },
      'SPACE_TEST',
    )

    await renderGraph()

    expect(await screen.findByTestId('graph-no-matches')).toHaveTextContent(
      '"Hub" is hidden by the active filters',
    )
    expect(captured.nodes).toEqual([])
  })

  it('says a tag seed is not a page instead of blaming the filters (#5433)', async () => {
    seedTab('work')
    writePreference<LocalGraphPreference>(
      PREFERENCES.graphLocal,
      { active: true, hops: 2 },
      'SPACE_TEST',
    )

    await renderGraph()

    await waitFor(() =>
      expect(screen.getByTestId('graph-no-matches')).toHaveTextContent(
        '"work" is a tag, and the graph shows only pages',
      ),
    )
  })

  it('has no a11y violations with the local-graph control present', async () => {
    const { container } = render(<GraphView />)
    await waitFor(() => expect(screen.getByTestId('graph-view')).toBeInTheDocument())
    fireEvent.click(screen.getByTestId('local-graph-toggle'))
    expect(await axe(container)).toHaveNoViolations()
  })
})
