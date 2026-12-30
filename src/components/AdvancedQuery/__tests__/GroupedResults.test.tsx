/**
 * GroupedResults header-label resolution.
 *
 * The engine's `QueryGroup.key` is a RAW value: a ULID/block id for Tag/Page
 * dimensions, a display string for State/BlockType/Priority, and the literal
 * `"none"` for the NULL/absent bucket. These tests pin the display-only header
 * mapping the component applies on top of that raw key:
 *   - Tag / Page  → resolved title from `pageTitles` (the same `batchResolve`
 *                   map the member rows use), falling back to the raw id.
 *   - BlockType   → the `content`/`page`/`tag` enum code mapped to its label.
 *   - Priority    → the bare level `1`/`2`/`3` shown as the `P1`–`P3` badge.
 *   - DateBucket  → a week's Monday as its name, a day or a month verbatim.
 *   - State       → the engine key verbatim (the canonical app-wide token).
 *   - "none"      → the friendly "No value" i18n string.
 *
 * The component is presentational (titles arrive via the `pageTitles` prop), so
 * these tests drive it directly. The IPC-driven resolution path — the hook
 * folding Tag/Page group keys into `batch_resolve` — is covered end-to-end in
 * `AdvancedQueryView.test.tsx`.
 */

import { invoke } from '@tauri-apps/api/core'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { stubInvoke } from '@/__tests__/helpers/invoke'
import { seedPageIcons } from '@/__tests__/helpers/page-icons'
import { type GroupedQuery, GroupedResults } from '@/components/AdvancedQuery/GroupedResults'
import type { ActiveBlockRow, GroupSpec, QueryGroup } from '@/lib/bindings'
import { useSpaceStore } from '@/stores/space'

/** Build a `QueryResultRow`-shaped member row (ActiveBlockRow + score). */
function makeRow(overrides: Partial<ActiveBlockRow> = {}): ActiveBlockRow & { score: null } {
  return {
    id: 'BLK_M',
    block_type: 'content',
    content: 'Member row',
    // No parent/page link so the member row stays free of a nested PageLink —
    // keeps the axe audit focused on MY header structure.
    parent_id: null,
    position: 0,
    deleted_at: null,
    todo_state: null,
    priority: null,
    due_date: null,
    scheduled_date: null,
    page_id: null,
    score: null,
    ...overrides,
  }
}

function makeGroup(over: Partial<QueryGroup> = {}): QueryGroup {
  return { key: 'none', count: 1, members: [makeRow()], ...over }
}

const QUERY: GroupedQuery = { filterExpr: { type: 'And', children: [] }, fulltext: '', sort: [] }

/** Read the rendered header-key label of the (single) group section. */
function groupKeyText(): string {
  return screen.getByTestId('advanced-query-group-key').textContent ?? ''
}

describe('GroupedResults header labels (#1447)', () => {
  afterEach(() => {
    localStorage.clear()
  })

  it('resolves a Tag group key (block id) to its title via pageTitles', () => {
    const tagId = '01J000000000000000000TAG00'
    render(
      <GroupedResults
        query={QUERY}
        groups={[makeGroup({ key: tagId, count: 3 })]}
        aggregates={[]}
        groupBy={{ key: { type: 'Tag' } } satisfies GroupSpec}
        pageTitles={new Map([[tagId, 'project']])}
      />,
    )
    expect(groupKeyText()).toBe('project')
    // The raw id must NOT leak into the header.
    expect(screen.queryByText(tagId)).not.toBeInTheDocument()
  })

  it('resolves a Page group key (block id) to its icon and its title via pageTitles', () => {
    const pageId = '01J000000000000000000PAGE0'
    useSpaceStore.setState({ currentSpaceId: 'SPACE_1' })
    seedPageIcons('SPACE_1', { [pageId]: '🌱' })
    render(
      <GroupedResults
        query={QUERY}
        groups={[makeGroup({ key: pageId, count: 2 })]}
        aggregates={[]}
        groupBy={{ key: { type: 'Page' } } satisfies GroupSpec}
        pageTitles={new Map([[pageId, 'Roadmap']])}
      />,
    )
    expect(groupKeyText()).toBe('🌱Roadmap')
  })

  it('shows a journal Page group in the journal date format (#6544)', () => {
    localStorage.setItem('journal-date-format', 'dd/MM/yyyy')
    const pageId = '01J000000000000000000PAGE0'
    render(
      <GroupedResults
        query={QUERY}
        groups={[makeGroup({ key: pageId, count: 2 })]}
        aggregates={[]}
        groupBy={{ key: { type: 'Page' } } satisfies GroupSpec}
        pageTitles={new Map([[pageId, '2026-11-11']])}
      />,
    )
    expect(groupKeyText()).toBe('11/11/2026')
  })

  it('falls back to the raw id when a Tag/Page key is unresolved', () => {
    const pageId = '01J0000000000000000FOREIGN'
    render(
      <GroupedResults
        query={QUERY}
        groups={[makeGroup({ key: pageId, count: 1 })]}
        aggregates={[]}
        groupBy={{ key: { type: 'Page' } } satisfies GroupSpec}
        // Empty map ⇒ unresolved (foreign-space / deleted target).
        pageTitles={new Map()}
      />,
    )
    expect(groupKeyText()).toBe(pageId)
  })

  it('renders a State group key verbatim (already a display label)', () => {
    render(
      <GroupedResults
        query={QUERY}
        groups={[makeGroup({ key: 'TODO', count: 4 })]}
        aggregates={[]}
        groupBy={{ key: { type: 'State' } } satisfies GroupSpec}
        pageTitles={new Map()}
      />,
    )
    expect(groupKeyText()).toBe('TODO')
  })

  it('renders a Priority group key as its P-badge label (1 → P1)', () => {
    render(
      <GroupedResults
        query={QUERY}
        groups={[makeGroup({ key: '1', count: 7 })]}
        aggregates={[]}
        groupBy={{ key: { type: 'Priority' } } satisfies GroupSpec}
        pageTitles={new Map()}
      />,
    )
    expect(groupKeyText()).toBe('P1')
  })

  it('names a date property bucket by its date', () => {
    render(
      <GroupedResults
        query={QUERY}
        groups={[makeGroup({ key: '2020-01-06' })]}
        aggregates={[]}
        groupBy={{ key: { type: 'Property', key: 'lent' } } satisfies GroupSpec}
        pageTitles={new Map()}
      />,
    )
    expect(groupKeyText()).toBe('Jan 6, 2020')
  })

  it.each([
    ['week', '2020-01-06', 'Jan 6 – 12, 2020'],
    ['month', '2020-01', 'January 2020'],
    ['day', '2020-01-06', 'Jan 6, 2020'],
  ] as const)('names a %s bucket keyed %s "%s"', (unit, key, name) => {
    render(
      <GroupedResults
        query={QUERY}
        groups={[makeGroup({ key })]}
        aggregates={[]}
        groupBy={{ key: { type: 'DateBucket', source: 'due', unit } } satisfies GroupSpec}
        pageTitles={new Map()}
      />,
    )
    expect(groupKeyText().replaceAll(/\s/g, ' ')).toBe(name)
  })

  it('maps a BlockType enum code to its display label (content → Content)', () => {
    render(
      <GroupedResults
        query={QUERY}
        groups={[makeGroup({ key: 'content', count: 9 })]}
        aggregates={[]}
        groupBy={{ key: { type: 'BlockType' } } satisfies GroupSpec}
        pageTitles={new Map()}
      />,
    )
    // Not the raw lowercase enum code.
    expect(groupKeyText()).toBe('Content')
  })

  it('renders the "none" key as the friendly "No value" label', () => {
    render(
      <GroupedResults
        query={QUERY}
        groups={[makeGroup({ key: 'none', count: 5 })]}
        aggregates={[]}
        groupBy={{ key: { type: 'State' } } satisfies GroupSpec}
        pageTitles={new Map()}
      />,
    )
    expect(groupKeyText()).toBe('No value')
  })

  it('renders "No value" even under a Tag/Page (id-keyed) dimension', () => {
    // The NULL bucket is always the literal "none" — it must never be treated
    // as an id to resolve, regardless of the grouping dimension.
    render(
      <GroupedResults
        query={QUERY}
        groups={[makeGroup({ key: 'none', count: 2 })]}
        aggregates={[]}
        groupBy={{ key: { type: 'Page' } } satisfies GroupSpec}
        pageTitles={new Map([['none', 'WRONG']])}
      />,
    )
    expect(groupKeyText()).toBe('No value')
  })

  it('has no a11y violations', async () => {
    const tagId = '01J000000000000000000TAG00'
    const { container } = render(
      <GroupedResults
        query={QUERY}
        groups={[
          makeGroup({ key: tagId, count: 3, members: [makeRow({ content: 'A member' })] }),
          makeGroup({ key: 'none', count: 1, members: [makeRow({ content: 'B member' })] }),
        ]}
        aggregates={[]}
        groupBy={{ key: { type: 'Tag' } } satisfies GroupSpec}
        pageTitles={new Map([[tagId, 'project']])}
      />,
    )
    // Sanity: both headers resolved as expected before auditing.
    const headers = screen.getAllByTestId('advanced-query-group-key')
    expect(headers.map((h) => h.textContent)).toEqual(['project', 'No value'])
    expect(await axe(container)).toHaveNoViolations()
  })

  it('shows the groups inside a group under its own key, and how many it leaves out', async () => {
    const pageId = '01J000000000000000000PAGE0'
    const { container } = render(
      <GroupedResults
        query={QUERY}
        groups={[
          makeGroup({
            key: pageId,
            count: 5,
            members: [],
            groups: [
              makeGroup({ key: '1', count: 3, members: [makeRow({ content: 'Urgent row' })] }),
              makeGroup({ key: 'none', count: 1, members: [makeRow({ content: 'Other row' })] }),
            ],
            groupCount: 3,
          }),
        ]}
        aggregates={[]}
        groupBy={{ key: { type: 'Page' }, inner: { type: 'Priority' } } satisfies GroupSpec}
        pageTitles={new Map([[pageId, 'Roadmap']])}
      />,
    )
    const headers = screen.getAllByTestId('advanced-query-group-key')
    expect(headers.map((h) => h.textContent)).toEqual(['Roadmap', 'P1', 'No value'])
    const inside = screen.getByRole('list', { name: 'Roadmap' })
    expect(within(inside).getByText('Urgent row')).toBeInTheDocument()
    expect(screen.getByText('1 more group')).toBeInTheDocument()
    expect(await axe(container)).toHaveNoViolations()
  })

  it('asks for all the rows of a group inside a group by the key on each level', async () => {
    useSpaceStore.setState({ currentSpaceId: 'SPACE_1' })
    const rows = ['one', 'two', 'three'].map((content) => makeRow({ id: content, content }))
    let busy = true
    stubInvoke(vi.mocked(invoke), {
      batch_resolve: () => [],
      run_advanced_query: () =>
        busy
          ? Promise.reject(new Error('busy'))
          : { rows, nextCursor: null, hasMore: false, totalCount: 3 },
    })
    const inner = makeGroup({ key: '1', count: 3, members: rows.slice(0, 1) })
    const { container } = render(
      <GroupedResults
        query={{ ...QUERY, fulltext: 'budget' }}
        groups={[makeGroup({ key: 'none', count: 3, members: [], groups: [inner], groupCount: 1 })]}
        aggregates={[]}
        groupBy={{ key: { type: 'Page' }, inner: { type: 'Priority' } } satisfies GroupSpec}
        pageTitles={new Map()}
      />,
    )
    const user = userEvent.setup()
    const showAll = screen.getByRole('button', { name: 'Show all 3' })
    await user.click(showAll)
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(screen.getAllByTestId('query-result-item')).toHaveLength(1)
    busy = false
    await user.click(screen.getByRole('button', { name: 'Show all 3' }))
    await waitFor(() => expect(screen.getAllByTestId('query-result-item')).toHaveLength(3))
    expect(screen.queryByRole('button', { name: 'Show all 3' })).not.toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(invoke).toHaveBeenCalledWith('run_advanced_query', {
      request: expect.objectContaining({
        fulltext: 'budget',
        inGroups: [
          { by: { type: 'Page' }, key: 'none' },
          { by: { type: 'Priority' }, key: '1' },
        ],
      }),
    })
    expect(await axe(container)).toHaveNoViolations()
  })
})
