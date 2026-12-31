/**
 * Tests for UnlinkedReferences component.
 *
 * Validates:
 *  1. Renders collapsed by default
 *  2. Shows total count in header
 *  3. Expands on header click (lazy fetch)
 *  4. Renders groups with page titles
 *  5. Renders block content in each group
 *  6. "Link it" calls editBlock with correct content
 *  7. "Link it" removes block from list
 *  8. "Link it" case-insensitive match
 *  9. Load more fetches next page
 *  10. Resets on pageId change
 *  11. Renders nothing when totalCount is 0
 *  12. A11y audit passes
 */

import { act, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { makeBlockRow } from '@/__tests__/fixtures'
import {
  EnteringIntersectionObserver,
  MockIntersectionObserver,
} from '@/__tests__/helpers/viewport-observer-mocks'
import { mockReactVirtual } from '@/__tests__/mocks/react-virtual'

// The reference panels now window each expanded group's rows
// through `@tanstack/react-virtual`. jsdom gives the group's scroll container
// zero height, so the real virtualizer collapses the window to zero rows and
// every row assertion below would find nothing. The shared mock lays out all
// rows, keeping these tests about behaviour rather than about jsdom layout.
// The windowing itself is pinned by
// `src/components/common/__tests__/CollapsibleGroupList.virtualization.test.tsx`.
vi.mock('@tanstack/react-virtual', () => mockReactVirtual())

import { recordGraphStructureChange } from '@/lib/graph-structure-events'
import { t } from '@/lib/i18n'

// `usePropertyKeysCache` resolves through `propertyKeysQueryFn`
// (`@/lib/property-keys-cache`), which calls `commands.listPropertyKeys` from
// `@/lib/bindings` and unwraps the `Result` envelope. `listPropertyKeys` no
// longer exists as a hand-written wrapper (dead) — the hoisted mock
// below backs the `commands.*` surface only, and is used directly (not via
// `vi.mocked(...)` on a wrapper import) for the assertion further down.
// `listTagsByPrefix` retired its hand-written wrapper too — the
// component now calls `commands.listTagsByPrefix` directly and unwraps the
// `Result` envelope, so its mock backs the `commands.*` surface and resolves
// the `{ status: 'ok', data }` shape. Same for `listUnlinkedReferences`
// (the links domain): `useUnlinkedReferences` now dispatches
// `commands.listUnlinkedReferences`, so its spy resolves/rejects with the bare
// `GroupedBacklinkResponse` and the shim adds the envelope.
const {
  mockBatchResolve,
  mockGetPageAliases,
  mockListPropertyKeys,
  mockListUnlinkedReferences,
  mockCountUnlinkedReferences,
  mockEditBlock,
  mockSetPageAliases,
} = vi.hoisted(() => ({
  mockListPropertyKeys: vi.fn(),
  mockListUnlinkedReferences: vi.fn(),
  mockCountUnlinkedReferences: vi.fn(),
  mockGetPageAliases: vi.fn(),
  mockBatchResolve: vi.fn(),
  mockEditBlock: vi.fn(),
  mockSetPageAliases: vi.fn(),
}))

vi.mock('@/lib/bindings', async () => {
  const actual = await vi.importActual<typeof import('@/lib/bindings')>('@/lib/bindings')
  return {
    ...actual,
    commands: {
      ...actual.commands,
      listPropertyKeys: mockListPropertyKeys,
      listUnlinkedReferences: (...args: unknown[]) =>
        mockListUnlinkedReferences(...args).then((data: unknown) => ({ status: 'ok', data })),
      countUnlinkedReferences: (...args: unknown[]) =>
        mockCountUnlinkedReferences(...args).then((data: unknown) => ({ status: 'ok', data })),
      getPageAliases: (...args: unknown[]) =>
        mockGetPageAliases(...args).then((data: unknown) => ({ status: 'ok', data })),
      setPageAliases: (...args: unknown[]) =>
        mockSetPageAliases(...args).then((data: unknown) => ({ status: 'ok', data })),
      editBlock: (...args: unknown[]) =>
        mockEditBlock(...args).then((data: unknown) => ({ status: 'ok', data })),
      // Backs `useBacklinkResolution`, which turns the `[[ULID]]` tokens in a
      // matched block's content into real titles.
      batchResolve: (...args: unknown[]) =>
        mockBatchResolve(...args).then((data: unknown) => ({ status: 'ok', data })),
    },
  }
})

vi.mock('@/lib/logger', () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}))

vi.mock('@/components/BacklinkFilterBuilder', () => ({
  BacklinkFilterBuilder: ({
    onFiltersChange,
    onSortChange,
  }: {
    onFiltersChange: (filters: unknown[]) => void
    onSortChange: (sort: unknown) => void
  }) => (
    <div data-testid="backlink-filter-builder">
      Advanced Filters
      <button
        type="button"
        data-testid="test-apply-tag-filter"
        onClick={() => onFiltersChange([{ type: 'HasTag', tag_id: 'TEST_TAG' }])}
      >
        Apply Tag Filter
      </button>
      <button type="button" data-testid="test-clear-filters" onClick={() => onFiltersChange([])}>
        Clear Filters
      </button>
      <button
        type="button"
        data-testid="test-apply-sort"
        onClick={() => onSortChange({ type: 'Created', dir: 'Desc' })}
      >
        Sort Desc
      </button>
    </div>
  ),
}))

const mockNavigateToPage = vi.fn()

vi.mock('@/components/pages/PageLink', () => ({
  PageLink: ({
    pageId,
    title,
    className,
  }: {
    pageId: string
    title: string
    className?: string
  }) => (
    <button
      type="button"
      data-testid={`page-link-${pageId}`}
      className={className}
      onClick={(e) => {
        e.stopPropagation()
        mockNavigateToPage(pageId, title)
      }}
    >
      {title}
    </button>
  ),
}))

import { UnlinkedReferences } from '@/components/backlinks/UnlinkedReferences'
import { TooltipProvider } from '@/components/ui/tooltip'
import { usePageAliases } from '@/hooks/usePageAliases'
import { _resetPropertyKeysCacheForTest } from '@/hooks/usePropertyKeysCache'
import { logger } from '@/lib/logger'
import { queryClient } from '@/lib/query-client'
import { renamePage } from '@/stores/page-rename'
import { useSpaceStore } from '@/stores/space'
import { allUndoHolds } from '@/stores/undo-holds'

const mockedListUnlinked = mockListUnlinkedReferences
const mockedCountUnlinked = mockCountUnlinkedReferences
const mockedEditBlock = mockEditBlock
const mockedListPropertyKeys = mockListPropertyKeys
const mockedGetPageAliases = mockGetPageAliases
const mockedBatchResolve = mockBatchResolve

function makeGroup(
  pageId: string,
  pageTitle: string | null,
  blocks: Array<{ id: string; content: string }>,
) {
  return {
    page_id: pageId,
    page_title: pageTitle,
    blocks: blocks.map((b) => ({
      id: b.id,
      block_type: 'content' as const,
      content: b.content,
      parent_id: pageId,
      position: 1,
      deleted_at: null,
      todo_state: null,
      priority: null,
      due_date: null,
      scheduled_date: null,
      page_id: null,
    })),
  }
}

const emptyResponse = {
  groups: [],
  next_cursor: null,
  has_more: false,
  total_count: 0,
  filtered_count: 0,
  truncated: false,
}

beforeEach(() => {
  vi.clearAllMocks()
  MockIntersectionObserver.instances = []
  vi.stubGlobal('IntersectionObserver', EnteringIntersectionObserver)
  mockNavigateToPage.mockClear()
  // The read path now runs through the module-singleton TanStack query
  // client. Clear cached pages between tests so each case fetches
  // fresh and stale groups from a prior case never leak in.
  queryClient.clear()
  // Shared property-keys cache is module-level — flush it
  // between tests so each case fetches its own keys.
  _resetPropertyKeysCacheForTest()
  mockedListUnlinked.mockResolvedValue(emptyResponse)
  // The collapsed, unfiltered panel asks for the count only, which the
  // backend answers as the list path's counts with no groups. Derived from the
  // list stub's implementation, called directly so it records no list call.
  mockedCountUnlinked.mockImplementation(async (pageId: unknown, scope: unknown) => {
    const listed = await mockedListUnlinked.getMockImplementation()?.(
      pageId,
      null,
      null,
      null,
      1,
      scope,
    )
    return { ...listed, groups: [], next_cursor: null, has_more: false }
  })
  mockedBatchResolve.mockResolvedValue([])
  mockedEditBlock.mockResolvedValue({
    id: 'BLOCK',
    block_type: 'content',
    content: '',
    parent_id: 'P1',
    position: 0,
    deleted_at: null,
    todo_state: null,
    priority: null,
    due_date: null,
    scheduled_date: null,
    page_id: null,
    // editBlock resolves WithOps<BlockRow>.
    op_refs: [],
  })
  mockedListPropertyKeys.mockResolvedValue({ status: 'ok', data: [] } as never)
  // Legacy tests don't care about aliases — default to none.
  mockedGetPageAliases.mockResolvedValue([])
  // Every space-scoped IPC carries the active space.
  useSpaceStore.setState({ currentSpaceId: 'SPACE_1' })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

/** Wrap UnlinkedReferences in TooltipProvider (required for filter icon button). */
function renderUnlinkedReferences(props: {
  pageId: string
  pageTitle: string
  onNavigateToPage?: typeof mockNavigateToPage
}) {
  return render(
    <TooltipProvider>
      <UnlinkedReferences {...props} />
    </TooltipProvider>,
  )
}

describe('UnlinkedReferences', () => {
  // 1. Renders collapsed by default (with results present)
  it('renders collapsed by default — header visible, content not visible', async () => {
    const resp = {
      groups: [makeGroup('P1', 'Page One', [{ id: 'B1', content: 'mention text' }])],
      next_cursor: null,
      has_more: false,
      total_count: 1,
      filtered_count: 1,
      truncated: false,
    }
    mockedListUnlinked.mockResolvedValue(resp)

    renderUnlinkedReferences({ pageId: 'PAGE1', pageTitle: 'My Page' })

    // Wait for the collapsed panel's count-only fetch
    await waitFor(() => {
      expect(mockedCountUnlinked).toHaveBeenCalledWith('PAGE1', {
        kind: 'active',
        space_id: 'SPACE_1',
      })
    })
    expect(mockedListUnlinked).not.toHaveBeenCalled()

    // Header should be present and collapsed
    const header = await screen.findByRole('button', { name: /^Incoming mentions/ })
    expect(header).toBeInTheDocument()
    expect(header).toHaveAttribute('aria-expanded', 'false')

    // Content should NOT be visible (collapsed)
    expect(document.querySelector('.unlinked-references-content')).not.toBeInTheDocument()
  })

  // 2. Shows total count in header after expanding
  it('shows total count in header', async () => {
    const user = userEvent.setup()
    const resp = {
      groups: [
        makeGroup('P1', 'Page One', [
          { id: 'B1', content: 'hello my page world' },
          { id: 'B2', content: 'another my page mention' },
        ]),
        makeGroup('P2', 'Page Two', [
          { id: 'B3', content: 'third my page' },
          { id: 'B4', content: 'fourth my page' },
          { id: 'B5', content: 'fifth my page' },
        ]),
      ],
      next_cursor: null,
      has_more: false,
      total_count: 5,
      filtered_count: 5,
      truncated: false,
    }
    mockedListUnlinked.mockResolvedValue(resp)

    renderUnlinkedReferences({ pageId: 'PAGE1', pageTitle: 'My Page' })

    // Click to expand
    await user.click(await screen.findByRole('button', { name: /^Incoming mentions/ }))

    expect(await screen.findByRole('button', { name: 'Incoming mentions 5' })).toBeInTheDocument()
  })

  // A matched block that also carries a `[[ULID]]` link must show the target's
  // title, not the raw 26-character id. The rows used to print `block.content`
  // verbatim: an `itis` mention reading `Spoke with [[01KP6N…]]` showed the id
  // where the person's name belongs, while the linked-references panel beside
  // it resolved the very same token.
  it('resolves [[ULID]] tokens in the matched block content', async () => {
    const user = userEvent.setup()
    const linkedId = '01KP6NZN93WXY5XX7AXWZTEQVX'
    const resp = {
      groups: [
        makeGroup('P1', 'Source Page', [
          { id: 'B1', content: `Spoke with [[${linkedId}]] about the itis case` },
        ]),
      ],
      next_cursor: null,
      has_more: false,
      total_count: 1,
      filtered_count: 1,
      truncated: false,
    }
    mockedListUnlinked.mockResolvedValue(resp)
    mockedBatchResolve.mockResolvedValue([
      { id: linkedId, title: 'Patricio Aumedes', block_type: 'page', deleted: false },
    ])

    renderUnlinkedReferences({ pageId: 'PAGE1', pageTitle: 'ITIS' })
    await user.click(await screen.findByRole('button', { name: /^Incoming mentions/ }))

    // The chip carries the resolved title...
    const chip = await screen.findByTestId('block-link-chip')
    expect(chip).toHaveTextContent('Patricio Aumedes')
    // ...and the raw id is gone from the row entirely.
    const row = document.querySelector('[data-backlink-item="B1"]') as HTMLElement
    expect(row).not.toBeNull()
    expect(row.textContent).not.toContain(linkedId)
    expect(row.textContent).toContain('Spoke with')
  })

  // 3. Expands on header click — groups become visible, listUnlinkedReferences called
  it('expands on header click', async () => {
    const user = userEvent.setup()
    const resp = {
      groups: [makeGroup('P1', 'Source Page', [{ id: 'B1', content: 'mention text' }])],
      next_cursor: null,
      has_more: false,
      total_count: 1,
      filtered_count: 1,
      truncated: false,
    }
    mockedListUnlinked.mockResolvedValue(resp)

    renderUnlinkedReferences({ pageId: 'PAGE1', pageTitle: 'My Page' })

    const header = await screen.findByRole('button', { name: /^Incoming mentions/ })

    // Initially collapsed
    expect(header).toHaveAttribute('aria-expanded', 'false')

    // Click to expand
    await user.click(header)

    // Should call the API
    await waitFor(() => {
      expect(mockedListUnlinked).toHaveBeenCalledWith('PAGE1', null, null, null, 20, {
        kind: 'active',
        space_id: 'SPACE_1',
      })
    })

    // Header now expanded
    expect(header).toHaveAttribute('aria-expanded', 'true')

    // Groups should be visible
    expect(await screen.findByTestId('page-link-P1')).toHaveTextContent('Source Page')
  })

  // Roving keyboard focus exposed to AT: container aria-activedescendant
  // + row aria-current track arrow movement; row ids stable + unique.
  it('exposes roving focus via aria-activedescendant + aria-current (#2263)', async () => {
    const user = userEvent.setup()
    const resp = {
      groups: [
        makeGroup('P1', 'Source Page', [
          { id: 'B1', content: 'mention one' },
          { id: 'B2', content: 'mention two' },
        ]),
      ],
      next_cursor: null,
      has_more: false,
      total_count: 2,
      filtered_count: 2,
      truncated: false,
    }
    mockedListUnlinked.mockResolvedValue(resp)

    renderUnlinkedReferences({ pageId: 'PAGE1', pageTitle: 'My Page' })
    await user.click(await screen.findByRole('button', { name: /^Incoming mentions/ }))

    const row1 = (await screen.findByText('mention one')).closest('li') as HTMLElement
    const row2 = screen.getByText('mention two').closest('li') as HTMLElement
    const container = row1.closest('[role="group"]') as HTMLElement

    expect(row1).toHaveAttribute('id', 'unlinked-ref-row-B1')
    expect(row2).toHaveAttribute('id', 'unlinked-ref-row-B2')
    expect(container).toHaveAttribute('aria-activedescendant', 'unlinked-ref-row-B1')
    expect(row1).toHaveAttribute('aria-current', 'true')
    expect(row2).not.toHaveAttribute('aria-current')
    // The cursor is `list-cursor` (tint and edge bar at rest, ring gated in CSS on the
    // container's keyboard focus — not evaluable in jsdom), never an inline ring.
    expect(row1).toHaveClass('list-cursor')
    expect(row1).not.toHaveClass('ring-2')
    expect(row2).not.toHaveClass('list-cursor')

    container.focus()
    await user.keyboard('{ArrowDown}')

    expect(container).toHaveAttribute('aria-activedescendant', 'unlinked-ref-row-B2')
    expect(row2).toHaveAttribute('aria-current', 'true')
    expect(row1).not.toHaveAttribute('aria-current')
    expect(row2).toHaveClass('list-cursor')
    expect(row1).not.toHaveClass('list-cursor')
  })

  // The ring is gated on the container's :focus-visible, so a navigation key
  // that bubbles up from a control inside a row brings DOM focus to it.
  it('an arrow key from a button inside a row moves DOM focus onto the container', async () => {
    const user = userEvent.setup()
    mockedListUnlinked.mockResolvedValue({
      groups: [
        makeGroup('P1', 'Source Page', [
          { id: 'B1', content: 'mention one' },
          { id: 'B2', content: 'mention two' },
        ]),
      ],
      next_cursor: null,
      has_more: false,
      total_count: 2,
      filtered_count: 2,
      truncated: false,
    })

    renderUnlinkedReferences({ pageId: 'PAGE1', pageTitle: 'My Page' })
    await user.click(await screen.findByRole('button', { name: /^Incoming mentions/ }))
    const rowButton = (await screen.findByText('mention one')).closest('button') as HTMLElement
    const container = rowButton.closest('[role="group"]') as HTMLElement
    rowButton.focus()

    // The first shows the cursor on the first row.
    await user.keyboard('{ArrowDown}')
    expect(container).toHaveFocus()
    expect(container).toHaveAttribute('aria-activedescendant', 'unlinked-ref-row-B1')

    await user.keyboard('{ArrowDown}')
    expect(container).toHaveAttribute('aria-activedescendant', 'unlinked-ref-row-B2')
  })

  // 4. Renders groups with page titles and block counts
  it('renders groups with page titles', async () => {
    const user = userEvent.setup()
    const resp = {
      groups: [
        makeGroup('P1', 'Alpha Page', [
          { id: 'B1', content: 'block 1' },
          { id: 'B2', content: 'block 2' },
        ]),
        makeGroup('P2', 'Beta Page', [{ id: 'B3', content: 'block 3' }]),
      ],
      next_cursor: null,
      has_more: false,
      total_count: 3,
      filtered_count: 3,
      truncated: false,
    }
    mockedListUnlinked.mockResolvedValue(resp)

    renderUnlinkedReferences({ pageId: 'PAGE1', pageTitle: 'My Page' })

    await user.click(await screen.findByRole('button', { name: /^Incoming mentions/ }))

    const alpha = await screen.findByTestId('page-link-P1')
    expect(alpha).toHaveTextContent('Alpha Page')
    expect(within(alpha.parentElement as HTMLElement).getByText('2')).toBeInTheDocument()
    const beta = screen.getByTestId('page-link-P2')
    expect(beta).toHaveTextContent('Beta Page')
    expect(within(beta.parentElement as HTMLElement).getByText('1')).toBeInTheDocument()
  })

  // 5. Renders block content in each group
  it('renders block content in each group', async () => {
    const user = userEvent.setup()
    const resp = {
      groups: [
        makeGroup('P1', 'Page One', [
          { id: 'B1', content: 'first block content' },
          { id: 'B2', content: 'second block content' },
        ]),
      ],
      next_cursor: null,
      has_more: false,
      total_count: 2,
      filtered_count: 2,
      truncated: false,
    }
    mockedListUnlinked.mockResolvedValue(resp)

    renderUnlinkedReferences({ pageId: 'PAGE1', pageTitle: 'My Page' })

    await user.click(await screen.findByRole('button', { name: /^Incoming mentions/ }))

    expect((await screen.findByText('first block content')).closest('button')).toHaveClass(
      'focus-ring-visible',
    )
    expect(screen.getByText('second block content')).toBeInTheDocument()
  })

  // This panel default-expands EVERY group, so before windowing
  // a hub page committed 20 groups x up to MAX_BLOCKS_PER_GROUP (200) rows in
  // one synchronous render, directly above the page editor. The rows must now
  // flow through the shared windowed list; the contract is visible on each row
  // as an absolute virtual offset plus the `data-index` `measureElement` reads.
  it('#3316 item 3: rows carry the virtualization contract (offset + data-index)', async () => {
    const user = userEvent.setup()
    const resp = {
      groups: [
        makeGroup('P1', 'Page One', [
          { id: 'B1', content: 'first block content' },
          { id: 'B2', content: 'second block content' },
        ]),
      ],
      next_cursor: null,
      has_more: false,
      total_count: 2,
      filtered_count: 2,
      truncated: false,
    }
    mockedListUnlinked.mockResolvedValue(resp)

    renderUnlinkedReferences({ pageId: 'PAGE1', pageTitle: 'My Page' })
    await user.click(await screen.findByRole('button', { name: /^Incoming mentions/ }))
    await screen.findByText('first block content')

    const rows = Array.from(document.querySelectorAll<HTMLElement>('[data-backlink-item]'))
    expect(rows).toHaveLength(2)
    expect(rows.map((r) => r.dataset['index'])).toEqual(['0', '1'])
    for (const row of rows) {
      expect(row.style.position).toBe('absolute')
      expect(row.style.transform).toMatch(/^translateY\(\d+px\)$/)
    }
  })

  // 6. "Link it" button calls editBlock with correct content
  it('"Link it" calls editBlock with correct content', async () => {
    const user = userEvent.setup()
    const resp = {
      groups: [makeGroup('P1', 'Page One', [{ id: 'B1', content: 'I mention My Page here' }])],
      next_cursor: null,
      has_more: false,
      total_count: 1,
      filtered_count: 1,
      truncated: false,
    }
    mockedListUnlinked.mockResolvedValue(resp)

    renderUnlinkedReferences({ pageId: 'PAGE1', pageTitle: 'My Page' })

    // Expand
    await user.click(await screen.findByRole('button', { name: /^Incoming mentions/ }))

    // Wait for content
    await screen.findByText('I mention My Page here')

    // Click "Link it"
    let held = false
    mockedEditBlock.mockImplementationOnce(async () => {
      held = allUndoHolds().length > 0
      return { ...makeBlockRow({ id: 'B1' }), op_refs: [] }
    })
    const linkItBtn = screen.getByRole('button', { name: /link it/i })
    await user.click(linkItBtn)

    expect(mockedEditBlock).toHaveBeenCalledWith(
      'B1',
      'I mention [[PAGE1]] here',
      'I mention My Page here',
    )
    // The row can go before the answer, so a Ctrl+Z pressed meanwhile waits for it.
    expect(held).toBe(true)
    expect(allUndoHolds()).toEqual([])
  })

  // 6b. "Link it" accessible name announces the mention content, not a ULID
  it('"Link it" aria-label carries the mention content excerpt', async () => {
    const user = userEvent.setup()
    const resp = {
      groups: [makeGroup('P1', 'Page One', [{ id: 'B1', content: 'I mention My Page here' }])],
      next_cursor: null,
      has_more: false,
      total_count: 1,
      filtered_count: 1,
      truncated: false,
    }
    mockedListUnlinked.mockResolvedValue(resp)

    renderUnlinkedReferences({ pageId: 'PAGE1', pageTitle: 'My Page' })
    await user.click(await screen.findByRole('button', { name: /^Incoming mentions/ }))
    await screen.findByText('I mention My Page here')

    // The accessible name is the content excerpt, not the block-id prefix.
    const btn = screen.getByRole('button', {
      name: t('backlinks.linkMention', { text: 'I mention My Page here' }),
    })
    expect(btn).toBeInTheDocument()
    expect(btn.getAttribute('aria-label')).not.toMatch(/\bB1\b/)
  })

  // 7. "Link it" removes block from list
  it('"Link it" removes block from list after successful edit', async () => {
    const user = userEvent.setup()
    const resp = {
      groups: [
        makeGroup('P1', 'Page One', [
          { id: 'B1', content: 'first My Page ref' },
          { id: 'B2', content: 'second My Page ref' },
        ]),
      ],
      next_cursor: null,
      has_more: false,
      total_count: 2,
      filtered_count: 2,
      truncated: false,
    }
    mockedListUnlinked.mockResolvedValue(resp)

    renderUnlinkedReferences({ pageId: 'PAGE1', pageTitle: 'My Page' })

    await user.click(await screen.findByRole('button', { name: /^Incoming mentions/ }))

    await screen.findByText('first My Page ref')
    expect(screen.getByText('second My Page ref')).toBeInTheDocument()

    // Click the first "Link it" button
    const linkItBtns = screen.getAllByRole('button', { name: /link it/i })
    await user.click(linkItBtns[0] as HTMLElement)

    // First block should be removed
    await waitFor(() => {
      expect(screen.queryByText('first My Page ref')).not.toBeInTheDocument()
    })

    // Second block should still be there
    expect(screen.getByText('second My Page ref')).toBeInTheDocument()

    // Count should decrease
    expect(screen.getByRole('button', { name: 'Incoming mentions 1' })).toBeInTheDocument()
  })

  // 8. "Link it" case-insensitive match
  it('"Link it" handles case-insensitive match', async () => {
    const user = userEvent.setup()
    const resp = {
      groups: [
        makeGroup('P1', 'Page One', [{ id: 'B1', content: 'I mention my page in lowercase' }]),
      ],
      next_cursor: null,
      has_more: false,
      total_count: 1,
      filtered_count: 1,
      truncated: false,
    }
    mockedListUnlinked.mockResolvedValue(resp)

    renderUnlinkedReferences({ pageId: 'PAGE1', pageTitle: 'My Page' })

    await user.click(await screen.findByRole('button', { name: /^Incoming mentions/ }))
    await screen.findByText('I mention my page in lowercase')

    const linkItBtn = screen.getByRole('button', { name: /link it/i })
    await user.click(linkItBtn)

    // The link reads as the words did.
    expect(mockedEditBlock).toHaveBeenCalledWith(
      'B1',
      'I mention [[PAGE1|my page]] in lowercase',
      expect.any(String),
    )
  })

  it.each([
    ['a table cell', '| see my page | x |', '| see [[PAGE1\\|my page]] | x |'],
    // A cell ends at any pipe left bare, the title's own included.
    ['a title with a pipe', '| my|page | x |', '| [[PAGE1\\|my\\|page]] | x |', 'My|Page'],
    ['a table in a quote', '> | my page |', '> | [[PAGE1\\|my page]] |'],
    ['a table row under text', 'intro\n| my page |', 'intro\n| [[PAGE1\\|my page]] |'],
    ['text under a table', '| a |\n\nmy page', '| a |\n\n[[PAGE1|my page]]'],
    ['text after a pipe', 'a | my page', 'a | [[PAGE1|my page]]'],
  ])(
    '"Link it" keeps the words, and escapes the pipe only in a table row: %s',
    async (_name, content, expected, pageTitle = 'My Page') => {
      const user = userEvent.setup()
      mockedListUnlinked.mockResolvedValue({
        groups: [makeGroup('P1', 'Page One', [{ id: 'B1', content }])],
        next_cursor: null,
        has_more: false,
        total_count: 1,
        filtered_count: 1,
        truncated: false,
      })
      renderUnlinkedReferences({ pageId: 'PAGE1', pageTitle })

      await user.click(await screen.findByRole('button', { name: /^Incoming mentions/ }))
      await user.click(await screen.findByRole('button', { name: /link it/i }))

      expect(mockedEditBlock).toHaveBeenCalledWith('B1', expected, expect.any(String))
    },
  )

  it('"Link it" leaves a `]` out of the link\'s text, where it would end the link', async () => {
    const user = userEvent.setup()
    mockedListUnlinked.mockResolvedValue({
      groups: [makeGroup('P1', 'Page One', [{ id: 'B1', content: 'the plan [2] draft' }])],
      next_cursor: null,
      has_more: false,
      total_count: 1,
      filtered_count: 1,
      truncated: false,
    })
    renderUnlinkedReferences({ pageId: 'PAGE1', pageTitle: 'Plan [2] draft' })

    await user.click(await screen.findByRole('button', { name: /^Incoming mentions/ }))
    await user.click(await screen.findByRole('button', { name: /link it/i }))

    expect(mockedEditBlock).toHaveBeenCalledWith(
      'B1',
      'the [[PAGE1|plan [2 draft]]',
      expect.any(String),
    )
  })

  // A link's label is FTS text, so a block whose label holds the
  // title surfaces here; "Link it" must not splice `[[id]]` into that token.
  it('"Link it" leaves a mention inside another link\'s label alone (#5160 D9)', async () => {
    const user = userEvent.setup()
    const resp = {
      groups: [
        makeGroup('P1', 'Page One', [
          { id: 'B1', content: 'see [[01ARZ3NDEKTSV4RRFFQ69G5FAV|My Page notes]] today' },
        ]),
      ],
      next_cursor: null,
      has_more: false,
      total_count: 1,
      filtered_count: 1,
      truncated: false,
    }
    mockedListUnlinked.mockResolvedValue(resp)

    renderUnlinkedReferences({ pageId: 'PAGE1', pageTitle: 'My Page' })

    await user.click(await screen.findByRole('button', { name: /^Incoming mentions/ }))
    await user.click(await screen.findByRole('button', { name: /link it/i }))

    expect(mockedEditBlock).not.toHaveBeenCalled()
    expect(logger.warn).toHaveBeenCalledWith(
      'UnlinkedReferences',
      'No title/alias match found for Link it',
      { blockId: 'B1', pageId: 'PAGE1' },
    )
  })

  it('"Link it" links the mention outside a link whose label also holds the title (#5160 D9)', async () => {
    const user = userEvent.setup()
    const resp = {
      groups: [
        makeGroup('P1', 'Page One', [
          { id: 'B1', content: '[[01ARZ3NDEKTSV4RRFFQ69G5FAV|My Page notes]] and My Page' },
        ]),
      ],
      next_cursor: null,
      has_more: false,
      total_count: 1,
      filtered_count: 1,
      truncated: false,
    }
    mockedListUnlinked.mockResolvedValue(resp)

    renderUnlinkedReferences({ pageId: 'PAGE1', pageTitle: 'My Page' })

    await user.click(await screen.findByRole('button', { name: /^Incoming mentions/ }))
    await user.click(await screen.findByRole('button', { name: /link it/i }))

    expect(mockedEditBlock).toHaveBeenCalledWith(
      'B1',
      '[[01ARZ3NDEKTSV4RRFFQ69G5FAV|My Page notes]] and [[PAGE1]]',
      expect.any(String),
    )
  })

  it('"Link it" leaves a table cell link\'s label alone, its pipe escaped', async () => {
    const user = userEvent.setup()
    const resp = {
      groups: [
        makeGroup('P1', 'Page One', [
          { id: 'B1', content: '| [[01ARZ3NDEKTSV4RRFFQ69G5FAV\\|My Page notes]] | My Page |' },
        ]),
      ],
      next_cursor: null,
      has_more: false,
      total_count: 1,
      filtered_count: 1,
      truncated: false,
    }
    mockedListUnlinked.mockResolvedValue(resp)

    renderUnlinkedReferences({ pageId: 'PAGE1', pageTitle: 'My Page' })

    await user.click(await screen.findByRole('button', { name: /^Incoming mentions/ }))
    await user.click(await screen.findByRole('button', { name: /link it/i }))

    expect(mockedEditBlock).toHaveBeenCalledWith(
      'B1',
      '| [[01ARZ3NDEKTSV4RRFFQ69G5FAV\\|My Page notes]] | [[PAGE1]] |',
      expect.any(String),
    )
  })

  // 9. Load more button fetches next page
  it('load more button fetches next page', async () => {
    const user = userEvent.setup()
    const page1 = {
      groups: [makeGroup('P1', 'Page One', [{ id: 'B1', content: 'block 1' }])],
      next_cursor: 'cursor_page2',
      has_more: true,
      total_count: 2,
      filtered_count: 2,
      truncated: false,
    }
    const page2 = {
      groups: [makeGroup('P2', 'Page Two', [{ id: 'B2', content: 'block 2' }])],
      next_cursor: null,
      has_more: false,
      total_count: 2,
      filtered_count: 2,
      truncated: false,
    }
    // Key the stub on the CURSOR, not on the call count. A
    // collapsed panel now issues its own cheap counts-only fetch (limit 1), and
    // expanding re-keys the query, so "page 1" is no longer literally the first
    // call.
    mockedListUnlinked.mockImplementation(async (_pageId, _filters, _sort, cursor) =>
      cursor == null ? page1 : page2,
    )

    renderUnlinkedReferences({ pageId: 'PAGE1', pageTitle: 'My Page' })

    // Expand
    await user.click(await screen.findByRole('button', { name: /^Incoming mentions/ }))

    // Wait for first page
    await screen.findByText('block 1')

    // "Load more" should be visible
    const loadMoreBtn = screen.getByRole('button', { name: /load more mentions/i })
    expect(loadMoreBtn).toBeInTheDocument()

    // Click load more
    await user.click(loadMoreBtn)

    // Should have called with cursor
    await waitFor(() => {
      expect(mockedListUnlinked).toHaveBeenCalledWith('PAGE1', null, null, 'cursor_page2', 20, {
        kind: 'active',
        space_id: 'SPACE_1',
      })
    })

    // Both groups should be rendered
    expect(await screen.findByText('block 2')).toBeInTheDocument()
    expect(screen.getByText('block 1')).toBeInTheDocument()
  })

  // Cursor-append must not mutate the prior group object.
  // The no-cursor branch does `setGroups(respGroups)`, so the page-1 response's
  // group object is the very same reference React keeps as `prev`. After a
  // cursor-append targeting the same page_id, that captured reference's
  // `.blocks` must still hold the original array (length unchanged) — otherwise
  // we are mutating shared state.
  it('cursor-append does not mutate prior group object', async () => {
    const user = userEvent.setup()
    const priorGroup = makeGroup('P1', 'Page One', [{ id: 'B1', content: 'block 1' }])
    const priorBlocks = priorGroup.blocks
    const page1 = {
      groups: [priorGroup],
      next_cursor: 'cursor_page2',
      has_more: true,
      total_count: 2,
      filtered_count: 2,
      truncated: false,
    }
    const page2 = {
      groups: [makeGroup('P1', 'Page One', [{ id: 'B2', content: 'block 2' }])],
      next_cursor: null,
      has_more: false,
      total_count: 2,
      filtered_count: 2,
      truncated: false,
    }
    // Cursor-keyed, not call-count-keyed — see the load-more test.
    mockedListUnlinked.mockImplementation(async (_pageId, _filters, _sort, cursor) =>
      cursor == null ? page1 : page2,
    )

    renderUnlinkedReferences({ pageId: 'PAGE1', pageTitle: 'My Page' })

    await user.click(await screen.findByRole('button', { name: /^Incoming mentions/ }))
    await screen.findByText('block 1')

    // Trigger the cursor-append branch.
    await user.click(screen.getByRole('button', { name: /load more mentions/i }))
    expect(await screen.findByText('block 2')).toBeInTheDocument()

    // Invariant: the captured prior group must be untouched. If the merger
    // had reassigned `existing.blocks` on the shared reference, this length
    // would now be 2 and `priorGroup.blocks` would no longer be `priorBlocks`.
    expect(priorGroup.blocks).toBe(priorBlocks)
    expect(priorGroup.blocks).toHaveLength(1)
    expect(priorGroup.blocks[0]?.id).toBe('B1')
  })

  // 10. Resets on pageId change
  it('resets on pageId change', async () => {
    const user = userEvent.setup()
    const resp1 = {
      groups: [makeGroup('P1', 'Page One', [{ id: 'B1', content: 'page 1 block' }])],
      next_cursor: null,
      has_more: false,
      total_count: 1,
      filtered_count: 1,
      truncated: false,
    }
    mockedListUnlinked.mockResolvedValue(resp1)

    const { rerender } = renderUnlinkedReferences({ pageId: 'PAGE1', pageTitle: 'My Page' })

    // Expand
    await user.click(await screen.findByRole('button', { name: /^Incoming mentions/ }))
    await screen.findByText('page 1 block')

    // Clear mocks
    mockedListUnlinked.mockClear()

    const resp2 = {
      groups: [makeGroup('P2', 'Page Two', [{ id: 'B2', content: 'page 2 block' }])],
      next_cursor: null,
      has_more: false,
      total_count: 1,
      filtered_count: 1,
      truncated: false,
    }
    mockedListUnlinked.mockResolvedValue(resp2)

    // Re-render with new pageId — component should collapse back
    rerender(
      <TooltipProvider>
        <UnlinkedReferences pageId="PAGE2" pageTitle="Other Page" />
      </TooltipProvider>,
    )

    // Should be collapsed again after pageId change
    const header = await screen.findByRole('button', { name: /^Incoming mentions/ })
    expect(header).toHaveAttribute('aria-expanded', 'false')

    // Expand again to trigger new fetch
    await user.click(header)

    await waitFor(() => {
      expect(mockedListUnlinked).toHaveBeenCalledWith('PAGE2', null, null, null, 20, {
        kind: 'active',
        space_id: 'SPACE_1',
      })
    })
  })

  // 11. Empty panels are clutter (live UX review): the panel renders nothing
  // (returns null) when totalCount is 0 — no EmptyState placeholder.
  it('renders nothing when no unlinked references', async () => {
    mockedListUnlinked.mockResolvedValue(emptyResponse)

    const { container } = renderUnlinkedReferences({ pageId: 'PAGE1', pageTitle: 'My Page' })

    // Wait for eager fetch to complete
    await waitFor(() => {
      expect(mockedCountUnlinked).toHaveBeenCalledWith('PAGE1', {
        kind: 'active',
        space_id: 'SPACE_1',
      })
    })

    // The whole panel section is suppressed — no header, no list, no EmptyState.
    await waitFor(() => {
      expect(container.querySelector('.unlinked-references')).not.toBeInTheDocument()
    })
    expect(screen.queryByRole('button', { name: /^Incoming mentions/ })).not.toBeInTheDocument()
    expect(screen.queryByText(t('unlinkedRefs.noResults'))).not.toBeInTheDocument()
  })

  // 11a. Before its count lands the panel cannot know whether anything mentions
  // the page: it renders nothing, not a header that may vanish.
  it('renders nothing until its first count lands, then the counted header', async () => {
    let release: (value: typeof emptyResponse) => void = () => {}
    mockedCountUnlinked.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = resolve
        }),
    )

    const { container } = renderUnlinkedReferences({ pageId: 'PAGE1', pageTitle: 'My Page' })

    await waitFor(() => expect(mockedCountUnlinked).toHaveBeenCalled())
    expect(container.querySelector('.unlinked-references')).not.toBeInTheDocument()

    await act(async () => {
      release({ ...emptyResponse, total_count: 3, filtered_count: 3 })
    })
    expect(await screen.findByRole('button', { name: 'Incoming mentions 3' })).toBeInTheDocument()
  })

  // 11b. Shows loading indicator when expanding and fetching
  it('shows loading indicator when fetching after expand', async () => {
    const user = userEvent.setup()
    // The collapsed count lands; the expanded page never does, to keep loading state.
    mockedListUnlinked.mockImplementation((_pageId, _filters, _sort, _cursor, limit) =>
      Number(limit) === 1
        ? Promise.resolve({ ...emptyResponse, total_count: 2, filtered_count: 2 })
        : new Promise(() => {}),
    )

    renderUnlinkedReferences({ pageId: 'PAGE1', pageTitle: 'My Page' })

    // Expand to trigger fetch
    await user.click(await screen.findByRole('button', { name: /^Incoming mentions/ }))

    // ListViewState shows skeleton (spinner) when loading with empty items
    await waitFor(() => {
      expect(document.querySelector('[aria-busy="true"]')).toBeInTheDocument()
      expect(document.querySelector('.unlinked-references-loading')).toHaveRole('status')
    })
  })

  // 12. A11y audit passes
  it('a11y: no violations', async () => {
    const user = userEvent.setup()
    const resp = {
      groups: [makeGroup('P1', 'Page One', [{ id: 'B1', content: 'accessible block' }])],
      next_cursor: null,
      has_more: false,
      total_count: 1,
      filtered_count: 1,
      truncated: false,
    }
    mockedListUnlinked.mockResolvedValue(resp)

    const { container } = renderUnlinkedReferences({ pageId: 'PAGE1', pageTitle: 'My Page' })

    // Expand
    await user.click(await screen.findByRole('button', { name: /^Incoming mentions/ }))
    await screen.findByText('accessible block')

    await waitFor(async () => {
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })

  // Bonus: group toggle collapses/expands blocks
  it('group toggle collapses/expands blocks', async () => {
    const user = userEvent.setup()
    const resp = {
      groups: [makeGroup('P1', 'Page One', [{ id: 'B1', content: 'visible block' }])],
      next_cursor: null,
      has_more: false,
      total_count: 1,
      filtered_count: 1,
      truncated: false,
    }
    mockedListUnlinked.mockResolvedValue(resp)

    renderUnlinkedReferences({ pageId: 'PAGE1', pageTitle: 'My Page' })

    // Expand main section
    await user.click(await screen.findByRole('button', { name: /^Incoming mentions/ }))
    expect(await screen.findByText('visible block')).toBeInTheDocument()

    // Click the group's chevron to collapse
    await user.click(screen.getByRole('button', { name: t('group.collapseGroup') }))

    // Block should be hidden
    expect(screen.queryByText('visible block')).not.toBeInTheDocument()

    // Click it again to expand
    await user.click(screen.getByRole('button', { name: t('group.expandGroup') }))

    // Block should be visible again
    expect(screen.getByText('visible block')).toBeInTheDocument()
  })

  // The per-group collapse overrides are cleared when the query
  // identity changes, so a group the user collapsed on one page does not come
  // back collapsed on the next. Groups default to expanded, so the override is
  // the only thing that can hide `P1` here, and the same `P1` appears in both
  // responses precisely so a surviving override would still apply.
  it('clears per-group collapse overrides when the query identity changes', async () => {
    const user = userEvent.setup()
    const respFor = (content: string) => ({
      groups: [makeGroup('P1', 'Page One', [{ id: 'B1', content }])],
      next_cursor: null,
      has_more: false,
      total_count: 1,
      filtered_count: 1,
      truncated: false,
    })
    mockedListUnlinked.mockResolvedValue(respFor('page 1 mention'))

    const { rerender } = renderUnlinkedReferences({ pageId: 'PAGE1', pageTitle: 'My Page' })

    await user.click(await screen.findByRole('button', { name: /^Incoming mentions/ }))
    expect(await screen.findByText('page 1 mention')).toBeInTheDocument()

    // Collapse the group, so an override for `P1` exists.
    await user.click(screen.getByRole('button', { name: t('group.collapseGroup') }))
    expect(screen.queryByText('page 1 mention')).not.toBeInTheDocument()

    mockedListUnlinked.mockResolvedValue(respFor('page 2 mention'))
    rerender(
      <TooltipProvider>
        <UnlinkedReferences pageId="PAGE2" pageTitle="Other Page" />
      </TooltipProvider>,
    )

    // Re-open the panel (the page change collapsed it) — `P1` is expanded again
    // because the override was dropped with the old query identity.
    await user.click(await screen.findByRole('button', { name: /^Incoming mentions/ }))
    expect(await screen.findByText('page 2 mention')).toBeInTheDocument()
  })

  // Bonus: singular count label
  it('shows singular label for 1 reference', async () => {
    const user = userEvent.setup()
    const resp = {
      groups: [makeGroup('P1', 'Page One', [{ id: 'B1', content: 'only block' }])],
      next_cursor: null,
      has_more: false,
      total_count: 1,
      filtered_count: 1,
      truncated: false,
    }
    mockedListUnlinked.mockResolvedValue(resp)

    renderUnlinkedReferences({ pageId: 'PAGE1', pageTitle: 'My Page' })

    await user.click(await screen.findByRole('button', { name: /^Incoming mentions/ }))

    expect(await screen.findByRole('button', { name: 'Incoming mentions 1' })).toBeInTheDocument()
  })

  it('shows error toast when editBlock fails and does not remove block', async () => {
    const { toast } = await import('sonner')
    const user = userEvent.setup()
    const resp = {
      groups: [makeGroup('P1', 'Page One', [{ id: 'B1', content: 'mentions My Page here' }])],
      next_cursor: null,
      has_more: false,
      total_count: 1,
      filtered_count: 1,
      truncated: false,
    }
    mockedListUnlinked.mockResolvedValue(resp)
    mockedEditBlock.mockRejectedValueOnce(new Error('backend error'))

    renderUnlinkedReferences({ pageId: 'PAGE1', pageTitle: 'My Page' })
    await user.click(await screen.findByRole('button', { name: /^Incoming mentions/ }))
    await screen.findByText('mentions My Page here')

    await user.click(screen.getByRole('button', { name: /link it/i }))

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(t('unlinkedRefs.linkFailed'))
    })
    // Block should still be in the list (not removed)
    expect(screen.getByText('mentions My Page here')).toBeInTheDocument()
  })

  it('"Link it" handles special regex characters in page title', async () => {
    const user = userEvent.setup()
    const resp = {
      groups: [makeGroup('P1', 'Page One', [{ id: 'B1', content: 'I love C++ coding' }])],
      next_cursor: null,
      has_more: false,
      total_count: 1,
      filtered_count: 1,
      truncated: false,
    }
    mockedListUnlinked.mockResolvedValue(resp)
    mockedEditBlock.mockResolvedValueOnce({
      id: 'B1',
      block_type: 'block',
      content: 'I love [[PAGE1]] coding',
      parent_id: 'P1',
      position: 0,
      deleted_at: null,
      todo_state: null,
      priority: null,
      due_date: null,
      scheduled_date: null,
      page_id: null,
      op_refs: [],
    })

    renderUnlinkedReferences({ pageId: 'PAGE1', pageTitle: 'C++' })
    await user.click(await screen.findByRole('button', { name: /^Incoming mentions/ }))
    await screen.findByText('I love C++ coding')

    await user.click(screen.getByRole('button', { name: /link it/i }))

    expect(mockedEditBlock).toHaveBeenCalledWith(
      'B1',
      'I love [[PAGE1]] coding',
      expect.any(String),
    )
  })

  it('"Link it" replaces only first occurrence of page title', async () => {
    const user = userEvent.setup()
    const resp = {
      groups: [
        makeGroup('P1', 'Page One', [{ id: 'B1', content: 'My Page mentions My Page twice' }]),
      ],
      next_cursor: null,
      has_more: false,
      total_count: 1,
      filtered_count: 1,
      truncated: false,
    }
    mockedListUnlinked.mockResolvedValue(resp)
    mockedEditBlock.mockResolvedValueOnce({
      id: 'B1',
      block_type: 'block',
      content: '[[PAGE1]] mentions My Page twice',
      parent_id: 'P1',
      position: 0,
      deleted_at: null,
      op_refs: [],
      todo_state: null,
      priority: null,
      due_date: null,
      scheduled_date: null,
      page_id: null,
    })

    renderUnlinkedReferences({ pageId: 'PAGE1', pageTitle: 'My Page' })
    await user.click(await screen.findByRole('button', { name: /^Incoming mentions/ }))
    await screen.findByText('My Page mentions My Page twice')

    await user.click(screen.getByRole('button', { name: /link it/i }))

    // Only first occurrence replaced
    expect(mockedEditBlock).toHaveBeenCalledWith(
      'B1',
      '[[PAGE1]] mentions My Page twice',
      expect.any(String),
    )
  })

  // ---------------------------------------------------------------------------
  // Group header page title navigation (#)
  // ---------------------------------------------------------------------------

  // clicking group header page title triggers navigation
  it('clicking group header page title navigates to that page', async () => {
    const user = userEvent.setup()
    const onNavigate = vi.fn()
    const resp = {
      groups: [makeGroup('P1', 'Source Page', [{ id: 'B1', content: 'mention text' }])],
      next_cursor: null,
      has_more: false,
      total_count: 1,
      filtered_count: 1,
      truncated: false,
    }
    mockedListUnlinked.mockResolvedValue(resp)

    renderUnlinkedReferences({
      pageId: 'PAGE1',
      pageTitle: 'My Page',
      onNavigateToPage: onNavigate,
    })

    // Expand
    await user.click(await screen.findByRole('button', { name: /^Incoming mentions/ }))

    // Wait for group to load — with onNavigateToPage, the split layout is active
    const pageLink = await screen.findByTestId('page-link-P1')
    expect(pageLink).toHaveTextContent('Source Page')

    await user.click(pageLink)

    expect(mockNavigateToPage).toHaveBeenCalledWith('P1', 'Source Page')
  })

  // ---------------------------------------------------------------------------
  // BacklinkFilterBuilder visibility
  // ---------------------------------------------------------------------------

  // BacklinkFilterBuilder hidden while collapsed (default state).
  it('BacklinkFilterBuilder hidden when collapsed', async () => {
    const resp = {
      groups: [makeGroup('P1', 'Page One', [{ id: 'B1', content: 'mention text' }])],
      next_cursor: null,
      has_more: false,
      total_count: 1,
      filtered_count: 1,
      truncated: false,
    }
    mockedListUnlinked.mockResolvedValue(resp)

    renderUnlinkedReferences({ pageId: 'PAGE1', pageTitle: 'My Page' })

    // Wait for eager fetch
    await waitFor(() => {
      expect(mockedCountUnlinked).toHaveBeenCalledWith('PAGE1', {
        kind: 'active',
        space_id: 'SPACE_1',
      })
    })

    // Collapsed by default — filter builder must not render.
    expect(screen.queryByTestId('backlink-filter-builder')).not.toBeInTheDocument()
    // No leftover show/hide-filters toggle exists either.
    expect(screen.queryByRole('button', { name: /show filters/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /hide filters/i })).not.toBeInTheDocument()
  })

  // BacklinkFilterBuilder visible whenever expanded — no toggle click required.
  it('shows only the list for five mentions', async () => {
    const user = userEvent.setup()
    mockedListUnlinked.mockResolvedValue({
      groups: [makeGroup('P1', 'Page One', [{ id: 'B1', content: 'mention text' }])],
      next_cursor: null,
      has_more: false,
      total_count: 5,
      filtered_count: 5,
      truncated: false,
    })

    renderUnlinkedReferences({ pageId: 'PAGE1', pageTitle: 'My Page' })
    await user.click(await screen.findByRole('button', { name: /^Incoming mentions/ }))
    await screen.findByText('mention text')
    expect(screen.queryByTestId('backlink-filter-builder')).not.toBeInTheDocument()
  })

  it('shows the filter controls of six mentions when expanded', async () => {
    const user = userEvent.setup()
    const resp = {
      groups: [makeGroup('P1', 'Page One', [{ id: 'B1', content: 'mention text' }])],
      next_cursor: null,
      has_more: false,
      total_count: 6,
      filtered_count: 1,
      truncated: false,
    }
    mockedListUnlinked.mockResolvedValue(resp)

    renderUnlinkedReferences({ pageId: 'PAGE1', pageTitle: 'My Page' })

    // Expand
    await user.click(await screen.findByRole('button', { name: /^Incoming mentions/ }))
    await screen.findByText('mention text')

    // Advanced filters visible immediately — no toggle click needed.
    expect(screen.getByTestId('backlink-filter-builder')).toBeInTheDocument()
  })

  // Filter builder hidden again when the panel collapses on pageId change.
  it('BacklinkFilterBuilder hides when collapsed on pageId change', async () => {
    const user = userEvent.setup()
    const resp = {
      groups: [makeGroup('P1', 'Page One', [{ id: 'B1', content: 'mention text' }])],
      next_cursor: null,
      has_more: false,
      total_count: 6,
      filtered_count: 1,
      truncated: false,
    }
    mockedListUnlinked.mockResolvedValue(resp)

    const { rerender } = renderUnlinkedReferences({ pageId: 'PAGE1', pageTitle: 'My Page' })

    // Expand
    await user.click(await screen.findByRole('button', { name: /^Incoming mentions/ }))
    await screen.findByText('mention text')
    expect(screen.getByTestId('backlink-filter-builder')).toBeInTheDocument()

    // Re-render with different pageId — component collapses again.
    rerender(
      <TooltipProvider>
        <UnlinkedReferences pageId="PAGE2" pageTitle="Other Page" />
      </TooltipProvider>,
    )

    // Filter builder should be gone (panel collapsed by default).
    await waitFor(() => {
      expect(screen.queryByTestId('backlink-filter-builder')).not.toBeInTheDocument()
    })
  })

  // Truncation notice
  it('shows truncation notice when response is truncated', async () => {
    const user = userEvent.setup()
    const resp = {
      groups: [makeGroup('P1', 'Page One', [{ id: 'B1', content: 'mention text' }])],
      next_cursor: null,
      has_more: false,
      total_count: 1,
      filtered_count: 1,
      truncated: true,
    }
    mockedListUnlinked.mockResolvedValue(resp)

    renderUnlinkedReferences({ pageId: 'PAGE1', pageTitle: 'My Page' })

    // Expand
    await user.click(await screen.findByRole('button', { name: /^Incoming mentions/ }))

    expect(await screen.findByText('Results truncated — refine search')).toBeInTheDocument()
  })

  it('does not show truncation notice when response is not truncated', async () => {
    const user = userEvent.setup()
    const resp = {
      groups: [makeGroup('P1', 'Page One', [{ id: 'B1', content: 'mention text' }])],
      next_cursor: null,
      has_more: false,
      total_count: 1,
      filtered_count: 1,
      truncated: false,
    }
    mockedListUnlinked.mockResolvedValue(resp)

    renderUnlinkedReferences({ pageId: 'PAGE1', pageTitle: 'My Page' })

    // Expand
    await user.click(await screen.findByRole('button', { name: /^Incoming mentions/ }))

    await screen.findByText('mention text')

    expect(screen.queryByText('Results truncated — refine search')).not.toBeInTheDocument()
  })

  // Keyboard nav container has correct aria-label resolved via t()
  it('keyboard nav container aria-label resolves via t()', async () => {
    const user = userEvent.setup()
    const resp = {
      groups: [makeGroup('P1', 'Page One', [{ id: 'B1', content: 'mention text' }])],
      next_cursor: null,
      has_more: false,
      total_count: 1,
      filtered_count: 1,
      truncated: false,
    }
    mockedListUnlinked.mockResolvedValue(resp)

    renderUnlinkedReferences({ pageId: 'PAGE1', pageTitle: 'My Page' })

    // Expand
    await user.click(await screen.findByRole('button', { name: /^Incoming mentions/ }))

    await screen.findByText('mention text')

    const container = screen.getByRole('group', { name: t('unlinkedRefs.listLabel') })
    expect(container).toBeInTheDocument()
    expect(container.className).toContain('unlinked-references-list')
  })

  // ---------------------------------------------------------------------------
  // Filter + sort are forwarded to the backend IPC call
  // ---------------------------------------------------------------------------

  it('selecting a filter triggers a refetch with filters in payload', async () => {
    const user = userEvent.setup()
    const resp = {
      groups: [makeGroup('P1', 'Page One', [{ id: 'B1', content: 'mention text' }])],
      next_cursor: null,
      has_more: false,
      total_count: 6,
      filtered_count: 1,
      truncated: false,
    }
    mockedListUnlinked.mockResolvedValue(resp)

    renderUnlinkedReferences({ pageId: 'PAGE1', pageTitle: 'My Page' })

    // Expand — BacklinkFilterBuilder is now always visible.
    await user.click(await screen.findByRole('button', { name: /^Incoming mentions/ }))
    await screen.findByText('mention text')
    expect(screen.getByTestId('backlink-filter-builder')).toBeInTheDocument()

    // Initial fetch had no filters
    expect(mockedListUnlinked).toHaveBeenCalledWith('PAGE1', null, null, null, expect.any(Number), {
      kind: 'active',
      space_id: 'SPACE_1',
    })

    mockedListUnlinked.mockClear()

    // Apply a tag filter via the mocked builder
    await user.click(screen.getByTestId('test-apply-tag-filter'))

    // Refetch should fire with the new filter list
    await waitFor(() => {
      expect(mockedListUnlinked).toHaveBeenCalledWith(
        'PAGE1',
        [{ type: 'HasTag', tag_id: 'TEST_TAG' }],
        null,
        null,
        20,
        { kind: 'active', space_id: 'SPACE_1' },
      )
    })
  })

  it('changing sort triggers a refetch with the new sort in payload', async () => {
    const user = userEvent.setup()
    const resp = {
      groups: [makeGroup('P1', 'Page One', [{ id: 'B1', content: 'mention text' }])],
      next_cursor: null,
      has_more: false,
      total_count: 6,
      filtered_count: 1,
      truncated: false,
    }
    mockedListUnlinked.mockResolvedValue(resp)

    renderUnlinkedReferences({ pageId: 'PAGE1', pageTitle: 'My Page' })

    // Expand — BacklinkFilterBuilder is now always visible.
    await user.click(await screen.findByRole('button', { name: /^Incoming mentions/ }))
    await screen.findByText('mention text')

    mockedListUnlinked.mockClear()

    // Change sort via the mocked builder
    await user.click(screen.getByTestId('test-apply-sort'))

    await waitFor(() => {
      expect(mockedListUnlinked).toHaveBeenCalledWith(
        'PAGE1',
        null,
        { type: 'Created', dir: 'Desc' },
        null,
        20,
        { kind: 'active', space_id: 'SPACE_1' },
      )
    })
  })

  it('shows error toast when the collapsed count fetch rejects (error path)', async () => {
    const { toast } = await import('sonner')
    mockedCountUnlinked.mockRejectedValueOnce(new Error('network boom'))

    const { container } = renderUnlinkedReferences({
      pageId: 'PAGE1',
      pageTitle: 'My Page',
    })

    await waitFor(() => {
      expect(mockedCountUnlinked).toHaveBeenCalledWith('PAGE1', {
        kind: 'active',
        space_id: 'SPACE_1',
      })
    })

    // Error surfaces as a toast and the component does not crash.
    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(
        t('unlinkedRefs.loadFailed'),
        expect.objectContaining({ id: 'unlinked-refs-load-failed' }),
      )
    })
    // Empty panels are clutter (live UX review): component renders nothing
    // when totalCount=0 and no filters active — that's the graceful fallback
    // behaviour when the initial fetch fails.
    expect(container.querySelector('.unlinked-references')).not.toBeInTheDocument()
  })

  // ---------------------------------------------------------------------------
  // Header row keeps flex-nowrap / min-w-0 layout primitives
  // ---------------------------------------------------------------------------

  it('outer header row and children carry flex-nowrap / min-w-0', async () => {
    const user = userEvent.setup()
    const resp = {
      groups: [makeGroup('P1', 'Page One', [{ id: 'B1', content: 'mention text' }])],
      next_cursor: null,
      has_more: false,
      total_count: 1,
      filtered_count: 1,
      truncated: false,
    }
    mockedListUnlinked.mockResolvedValue(resp)

    const { container } = renderUnlinkedReferences({
      pageId: 'PAGE1',
      pageTitle: 'My Page',
    })

    // Expand to render the full header layout (badge, etc.).
    await user.click(await screen.findByRole('button', { name: /^Incoming mentions/ }))
    await screen.findByText('mention text')

    const headerButton = container.querySelector('.unlinked-references-header')
    expect(headerButton).toBeInTheDocument()
    const outerRow = headerButton?.parentElement
    expect(outerRow).toBeInTheDocument()
    expect(outerRow).toHaveClass('flex', 'flex-nowrap', 'items-center', 'gap-1', 'min-w-0')

    // The header button itself must allow flex shrinking.
    expect(headerButton).toHaveClass('min-w-0')
    // But still render full-width as a click target.
    expect(headerButton).toHaveClass('w-full')
  })

  // ---------------------------------------------------------------------------
  // Active-filter count badge
  // ---------------------------------------------------------------------------

  it('does not render filter count badge when no filters are active', async () => {
    const user = userEvent.setup()
    const resp = {
      groups: [makeGroup('P1', 'Page One', [{ id: 'B1', content: 'mention text' }])],
      next_cursor: null,
      has_more: false,
      total_count: 1,
      filtered_count: 1,
      truncated: false,
    }
    mockedListUnlinked.mockResolvedValue(resp)

    const { container } = renderUnlinkedReferences({
      pageId: 'PAGE1',
      pageTitle: 'My Page',
    })

    // Expand — BacklinkFilterBuilder is now always visible.
    await user.click(await screen.findByRole('button', { name: /^Incoming mentions/ }))
    await screen.findByText('mention text')

    // No filter applied yet, so the count badge stays hidden.
    expect(container.querySelector('.unlinked-references-filter-count')).toBeNull()
  })

  it('renders filter count badge with active filter count', async () => {
    const user = userEvent.setup()
    const resp = {
      groups: [makeGroup('P1', 'Page One', [{ id: 'B1', content: 'mention text' }])],
      next_cursor: null,
      has_more: false,
      total_count: 6,
      filtered_count: 1,
      truncated: false,
    }
    mockedListUnlinked.mockResolvedValue(resp)

    const { container } = renderUnlinkedReferences({
      pageId: 'PAGE1',
      pageTitle: 'My Page',
    })

    // Expand — BacklinkFilterBuilder is now always visible.
    await user.click(await screen.findByRole('button', { name: /^Incoming mentions/ }))
    await screen.findByText('mention text')

    // Apply a filter via the always-visible builder.
    await user.click(screen.getByTestId('test-apply-tag-filter'))

    const badge = await waitFor(() => {
      const el = container.querySelector('.unlinked-references-filter-count')
      if (!el) throw new Error('badge not found yet')
      return el
    })
    expect(badge).toHaveTextContent('1')
    expect(badge).toHaveAttribute('aria-label', '1 filter applied')
  })

  it('hides filter count badge after filters are cleared', async () => {
    const user = userEvent.setup()
    const resp = {
      groups: [makeGroup('P1', 'Page One', [{ id: 'B1', content: 'mention text' }])],
      next_cursor: null,
      has_more: false,
      total_count: 6,
      filtered_count: 1,
      truncated: false,
    }
    mockedListUnlinked.mockResolvedValue(resp)

    const { container } = renderUnlinkedReferences({
      pageId: 'PAGE1',
      pageTitle: 'My Page',
    })

    // Expand — BacklinkFilterBuilder is now always visible.
    await user.click(await screen.findByRole('button', { name: /^Incoming mentions/ }))
    await screen.findByText('mention text')

    await user.click(screen.getByTestId('test-apply-tag-filter'))

    await waitFor(() => {
      expect(container.querySelector('.unlinked-references-filter-count')).not.toBeNull()
    })

    await user.click(screen.getByTestId('test-clear-filters'))

    await waitFor(() => {
      expect(container.querySelector('.unlinked-references-filter-count')).toBeNull()
    })
  })

  // ── alias fallback in handleLinkIt ──────────────────────────────
  //
  // The backend's `eval_unlinked_references` OR-joins the page title and
  // its aliases into the FTS5 query, so a block whose content mentions
  // ONLY an alias still surfaces here. Previously the FE's
  // `handleLinkIt` compiled `new RegExp(escapeRegExp(pageTitle))` and
  // silently no-op'd on alias-only matches while the optimistic UI told
  // the user it had "linked".
  // The four cases below pin: alias-only match rewrites, title takes
  // priority when both present, the no-match guard surfaces a toast and
  // skips the optimistic removal, and aliases are read for the clicked
  // page at the click, never at page open.

  it('"Link it" keeps an alias-only mention as the link\'s text', async () => {
    const user = userEvent.setup()
    mockedGetPageAliases.mockResolvedValue(['ProjAlpha'])
    const resp = {
      groups: [
        makeGroup('SOURCE', 'Source Page', [
          { id: 'B_ALIAS', content: 'See ProjAlpha for more info' },
        ]),
      ],
      next_cursor: null,
      has_more: false,
      total_count: 1,
      filtered_count: 1,
      truncated: false,
    }
    mockedListUnlinked.mockResolvedValue(resp)

    renderUnlinkedReferences({ pageId: 'PAGE_ALPHA', pageTitle: 'Project Alpha' })

    await user.click(await screen.findByRole('button', { name: /^Incoming mentions/ }))

    const linkBtn = await screen.findByRole('button', {
      name: /Link it: See ProjAlpha for more info/i,
    })
    await user.click(linkBtn)

    await waitFor(() => {
      expect(mockedEditBlock).toHaveBeenCalledWith(
        'B_ALIAS',
        'See [[PAGE_ALPHA|ProjAlpha]] for more info',
        expect.any(String),
      )
    })
  })

  it('"Link it" prefers the canonical title when content matches both', async () => {
    // Title takes priority — the user gave the page that name, the
    // alias is secondary. If both appear in the content, the title
    // mention is the one that gets converted.
    const user = userEvent.setup()
    mockedGetPageAliases.mockResolvedValue(['ProjAlpha'])
    const resp = {
      groups: [
        makeGroup('SOURCE', 'Source Page', [
          { id: 'B_BOTH', content: 'See Project Alpha aka ProjAlpha for the rationale' },
        ]),
      ],
      next_cursor: null,
      has_more: false,
      total_count: 1,
      filtered_count: 1,
      truncated: false,
    }
    mockedListUnlinked.mockResolvedValue(resp)

    renderUnlinkedReferences({ pageId: 'PAGE_ALPHA', pageTitle: 'Project Alpha' })

    await user.click(await screen.findByRole('button', { name: /^Incoming mentions/ }))

    await user.click(
      await screen.findByRole('button', {
        name: /Link it: See Project Alpha aka ProjAlpha/i,
      }),
    )

    await waitFor(() => {
      expect(mockedEditBlock).toHaveBeenCalledWith(
        'B_BOTH',
        'See [[PAGE_ALPHA]] aka ProjAlpha for the rationale',
        expect.any(String),
      )
    })
  })

  it('"Link it" surfaces a toast and skips edit when no candidate matches', async () => {
    // Reachable when the backend FTS5 match succeeds on a token the
    // regex literal-matcher can't see (e.g. trigram-tokenized CJK
    // alias). The FE must NOT call `editBlock` (would write a
    // duplicate-content edit op) and must NOT optimistically remove
    // the block (would tell the user "linked" while the block reappears
    // on the next refetch).
    const user = userEvent.setup()
    mockedGetPageAliases.mockResolvedValue([])
    const resp = {
      groups: [
        makeGroup('SOURCE', 'Source Page', [
          { id: 'B_GHOST', content: 'No literal match for the title here' },
        ]),
      ],
      next_cursor: null,
      has_more: false,
      total_count: 1,
      filtered_count: 1,
      truncated: false,
    }
    mockedListUnlinked.mockResolvedValue(resp)

    renderUnlinkedReferences({ pageId: 'PAGE_ALPHA', pageTitle: 'Project Alpha' })

    await user.click(await screen.findByRole('button', { name: /^Incoming mentions/ }))

    const linkBtn = await screen.findByRole('button', {
      name: /Link it: No literal match for the title here/i,
    })
    await user.click(linkBtn)

    // editBlock must not have fired.
    expect(mockedEditBlock).not.toHaveBeenCalled()
    // The block must still be in the DOM (no optimistic removal).
    expect(linkBtn).toBeInTheDocument()
    // logger.warn carries the diagnosis — pin the call so a future
    // refactor doesn't regress to a silent failure.
    expect(vi.mocked(logger.warn)).toHaveBeenCalledWith(
      'UnlinkedReferences',
      'No title/alias match found for Link it',
      expect.objectContaining({ blockId: 'B_GHOST', pageId: 'PAGE_ALPHA' }),
    )
  })

  it('"Link it" reads the aliases at the click, not at page open (#5445)', async () => {
    const user = userEvent.setup()
    mockedGetPageAliases.mockResolvedValue(['ProjBeta'])
    mockedListUnlinked.mockResolvedValue({
      groups: [makeGroup('SOURCE', 'Source Page', [{ id: 'B1', content: 'See ProjBeta' }])],
      next_cursor: null,
      has_more: false,
      total_count: 1,
      filtered_count: 1,
      truncated: false,
    })

    const { rerender } = renderUnlinkedReferences({ pageId: 'PAGE_ALPHA', pageTitle: 'Alpha' })
    rerender(
      <TooltipProvider>
        <UnlinkedReferences pageId="PAGE_BETA" pageTitle="Beta" />
      </TooltipProvider>,
    )
    await user.click(await screen.findByRole('button', { name: /^Incoming mentions/ }))
    const linkBtn = await screen.findByRole('button', { name: /Link it: See ProjBeta/i })
    expect(mockedGetPageAliases).not.toHaveBeenCalled()

    await user.click(linkBtn)

    await waitFor(() => {
      expect(mockedEditBlock).toHaveBeenCalledWith(
        'B1',
        'See [[PAGE_BETA|ProjBeta]]',
        expect.any(String),
      )
    })
    expect(mockedGetPageAliases).toHaveBeenCalledTimes(1)
    expect(mockedGetPageAliases).toHaveBeenCalledWith('PAGE_BETA')
  })

  it('"Link it" writes nothing and says so when the aliases fail to load', async () => {
    const { toast } = await import('sonner')
    const user = userEvent.setup()
    const error = new Error('aliases down')
    mockedGetPageAliases.mockRejectedValue(error)
    mockedListUnlinked.mockResolvedValue({
      groups: [makeGroup('SOURCE', 'Source Page', [{ id: 'B1', content: 'See Alpha here' }])],
      next_cursor: null,
      has_more: false,
      total_count: 1,
      filtered_count: 1,
      truncated: false,
    })

    renderUnlinkedReferences({ pageId: 'PAGE_ALPHA', pageTitle: 'Alpha' })
    await user.click(await screen.findByRole('button', { name: /^Incoming mentions/ }))
    await user.click(await screen.findByRole('button', { name: /Link it: See Alpha here/i }))

    await waitFor(() => {
      expect(vi.mocked(logger.error)).toHaveBeenCalledWith(
        'UnlinkedReferences',
        'Failed to load aliases',
        { pageId: 'PAGE_ALPHA' },
        error,
      )
    })
    expect(toast.error).toHaveBeenCalledWith(t('unlinkedRefs.linkFailed'))
    expect(mockedEditBlock).not.toHaveBeenCalled()
    expect(screen.getByText('See Alpha here')).toBeInTheDocument()
  })

  // ── #3313: unanchored substring corruption ──────────────────────────
  //
  // The old `handleLinkIt` regex was `new RegExp(escapeRegExp(term), 'i')`
  // with no word-boundary check, so a page titled `Note` corrupted
  // `Notebook shopping list` into `[[pageId]]book shopping list` — and
  // the optimistic cache-strip meant the user never saw the damage. These
  // pin the boundary-aware fix (`buildBoundaryRegex`).

  it('"Link it" does NOT corrupt a substring match and surfaces the failure toast', async () => {
    const { toast } = await import('sonner')
    const user = userEvent.setup()
    mockedGetPageAliases.mockResolvedValue([])
    const resp = {
      groups: [makeGroup('P1', 'Page One', [{ id: 'B1', content: 'Notebook shopping list' }])],
      next_cursor: null,
      has_more: false,
      total_count: 1,
      filtered_count: 1,
      truncated: false,
    }
    mockedListUnlinked.mockResolvedValue(resp)

    renderUnlinkedReferences({ pageId: 'PAGE1', pageTitle: 'Note' })
    await user.click(await screen.findByRole('button', { name: /^Incoming mentions/ }))
    await screen.findByText('Notebook shopping list')

    await user.click(screen.getByRole('button', { name: /link it/i }))

    // Must NOT rewrite/corrupt the word — no edit op is ever written.
    expect(mockedEditBlock).not.toHaveBeenCalled()
    // Block stays visible — no optimistic removal of an un-linked block.
    expect(screen.getByText('Notebook shopping list')).toBeInTheDocument()
    expect(vi.mocked(logger.warn)).toHaveBeenCalledWith(
      'UnlinkedReferences',
      'No title/alias match found for Link it',
      expect.objectContaining({ blockId: 'B1', pageId: 'PAGE1' }),
    )
    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(t('unlinkedRefs.linkFailed'))
    })
  })

  it('"Link it" rewrites a genuine standalone title mention', async () => {
    const user = userEvent.setup()
    mockedGetPageAliases.mockResolvedValue([])
    const resp = {
      groups: [makeGroup('P1', 'Page One', [{ id: 'B1', content: 'A standalone Note here' }])],
      next_cursor: null,
      has_more: false,
      total_count: 1,
      filtered_count: 1,
      truncated: false,
    }
    mockedListUnlinked.mockResolvedValue(resp)

    renderUnlinkedReferences({ pageId: 'PAGE1', pageTitle: 'Note' })
    await user.click(await screen.findByRole('button', { name: /^Incoming mentions/ }))
    await screen.findByText('A standalone Note here')

    await user.click(screen.getByRole('button', { name: /link it/i }))

    expect(mockedEditBlock).toHaveBeenCalledWith(
      'B1',
      'A standalone [[PAGE1]] here',
      expect.any(String),
    )
  })

  it.each([
    ['This is a Note.', 'This is a [[PAGE1]].'],
    ['See (Note) here', 'See ([[PAGE1]]) here'],
    ["Note's content", "[[PAGE1]]'s content"],
  ])('"Link it" still rewrites boundary-adjacent punctuation: %s', async (content, expected) => {
    const user = userEvent.setup()
    mockedGetPageAliases.mockResolvedValue([])
    const resp = {
      groups: [makeGroup('P1', 'Page One', [{ id: 'B1', content }])],
      next_cursor: null,
      has_more: false,
      total_count: 1,
      filtered_count: 1,
      truncated: false,
    }
    mockedListUnlinked.mockResolvedValue(resp)

    renderUnlinkedReferences({ pageId: 'PAGE1', pageTitle: 'Note' })
    await user.click(await screen.findByRole('button', { name: /^Incoming mentions/ }))
    await screen.findByText(content)

    await user.click(screen.getByRole('button', { name: /link it/i }))

    expect(mockedEditBlock).toHaveBeenCalledWith('B1', expected, expect.any(String))
  })

  it('"Link it" falls through to an alias when the title only matches as a substring', async () => {
    // Title `Note` is embedded inside `Notebook` (no boundary match
    // anywhere in the content), but the alias `Reminder` appears
    // standalone — the fallback loop must keep trying candidates rather
    // than giving up after the title fails to match with boundaries.
    const user = userEvent.setup()
    mockedGetPageAliases.mockResolvedValue(['Reminder'])
    const resp = {
      groups: [
        makeGroup('P1', 'Page One', [
          { id: 'B1', content: 'Notebook app, aka Reminder, is handy' },
        ]),
      ],
      next_cursor: null,
      has_more: false,
      total_count: 1,
      filtered_count: 1,
      truncated: false,
    }
    mockedListUnlinked.mockResolvedValue(resp)

    renderUnlinkedReferences({ pageId: 'PAGE1', pageTitle: 'Note' })
    await user.click(await screen.findByRole('button', { name: /^Incoming mentions/ }))
    await screen.findByText('Notebook app, aka Reminder, is handy')

    await user.click(screen.getByRole('button', { name: /link it/i }))

    expect(mockedEditBlock).toHaveBeenCalledWith(
      'B1',
      'Notebook app, aka [[PAGE1|Reminder]], is handy',
      expect.any(String),
    )
  })

  // The backend finds a mention whatever its accents, so the button must too,
  // and take the whole letter: a link that ended before a combining mark would
  // leave the mark behind.
  it.each([
    ['cafe', 'my café today', 'my [[PAGE1|café]] today'],
    ['cafe', 'my cafe\u0301 today', 'my [[PAGE1|cafe\u0301]] today'],
    ['Café', 'my cafe today', 'my [[PAGE1|cafe]] today'],
    ['Cafe\u0301', 'my CAFÉ, today', 'my [[PAGE1|CAFÉ]], today'],
    ['cafe', 'no cafés, one cafe', 'no cafés, one [[PAGE1]]'],
    ['papa', 'mi papá come una papa', 'mi papá come una [[PAGE1]]'],
    // Decomposed in the title and in the text, a letter that keeps its mark.
    ['\u0418\u0306од', 'про \u0418\u0306од', 'про [[PAGE1]]'],
    // Two marks on one letter.
    ['Vie\u0323\u0302t', 'about Viet', 'about [[PAGE1|Viet]]'],
    // The page's own accents win in capitals too, whose \u1E9E is no "SS".
    ['Straße', 'Sträße, then STRAẞE', 'Sträße, then [[PAGE1|STRAẞE]]'],
  ])('"Link it" ignores accents: page %s, text %s', async (pageTitle, content, expected) => {
    const user = userEvent.setup()
    mockedGetPageAliases.mockResolvedValue([])
    mockedListUnlinked.mockResolvedValue({
      groups: [makeGroup('P1', 'Page One', [{ id: 'B1', content }])],
      next_cursor: null,
      has_more: false,
      total_count: 1,
      filtered_count: 1,
      truncated: false,
    })

    renderUnlinkedReferences({ pageId: 'PAGE1', pageTitle })
    await user.click(await screen.findByRole('button', { name: /^Incoming mentions/ }))
    await user.click(await screen.findByRole('button', { name: /link it/i }))

    expect(mockedEditBlock).toHaveBeenCalledWith('B1', expected, expect.any(String))
  })
})

// The panel went stale after a rename or a new alias, so "Link it" on
// a row it then showed (or would have shown) failed. The fakes read the title
// and aliases live, as `eval_unlinked_references` and `get_page_aliases` do.
// `recordGraphStructureChange` stands in for the write's change-feed event
// (the `structure` arm of `invalidateDomains`).
describe('UnlinkedReferences — title and alias writes (#5249)', () => {
  const PAGE = 'PAGE_FOO'
  const SOURCE_BLOCKS = [
    { id: 'B_FOO', content: 'A note about Foo' },
    { id: 'B_BAR', content: 'A note about Bar' },
    { id: 'B_BAZ', content: 'A note about Baz' },
  ]
  let title: string
  let aliases: string[]

  beforeEach(() => {
    title = 'Foo'
    aliases = []
    mockedGetPageAliases.mockImplementation(async () => [...aliases])
    mockSetPageAliases.mockImplementation(async (_pageId: string, next: string[]) => {
      aliases = [...next]
      return { aliases: next, op_refs: [] }
    })
    mockedListUnlinked.mockImplementation(async () => {
      const terms = [title, ...aliases]
      const blocks = SOURCE_BLOCKS.filter((b) => terms.some((term) => b.content.includes(term)))
      return {
        groups: blocks.length > 0 ? [makeGroup('SOURCE', 'Source Page', blocks)] : [],
        next_cursor: null,
        has_more: false,
        total_count: blocks.length,
        filtered_count: blocks.length,
        truncated: false,
      }
    })
  })

  it('after a rename, lists mentions of the new title and links them', async () => {
    const user = userEvent.setup()
    const { rerender } = renderUnlinkedReferences({ pageId: PAGE, pageTitle: 'Foo' })
    await user.click(await screen.findByRole('button', { name: /^Incoming mentions/ }))
    await screen.findByText('A note about Foo')

    title = 'Bar'
    act(() => {
      renamePage(PAGE, 'Bar', null)
      recordGraphStructureChange()
    })
    rerender(
      <TooltipProvider>
        <UnlinkedReferences pageId={PAGE} pageTitle="Bar" />
      </TooltipProvider>,
    )

    await user.click(await screen.findByRole('button', { name: /Link it: A note about Bar/i }))

    expect(mockedEditBlock).toHaveBeenCalledWith(
      'B_BAR',
      'A note about [[PAGE_FOO]]',
      expect.any(String),
    )
    expect(screen.queryByText('A note about Foo')).not.toBeInTheDocument()
  })

  it('after an alias is added, "Link it" on an alias-only mention succeeds', async () => {
    const user = userEvent.setup()
    renderUnlinkedReferences({ pageId: PAGE, pageTitle: 'Foo' })
    await user.click(await screen.findByRole('button', { name: /^Incoming mentions/ }))
    await screen.findByText('A note about Foo')

    const header = renderHook(() => usePageAliases(PAGE, t))
    act(() => {
      header.result.current.setAliasInput('Baz')
    })
    act(() => {
      header.result.current.handleAddAlias()
    })
    await waitFor(() => {
      expect(mockSetPageAliases).toHaveBeenCalled()
    })
    act(() => {
      recordGraphStructureChange()
    })

    await user.click(await screen.findByRole('button', { name: /Link it: A note about Baz/i }))

    await waitFor(() => {
      expect(mockedEditBlock).toHaveBeenCalledWith(
        'B_BAZ',
        'A note about [[PAGE_FOO|Baz]]',
        expect.any(String),
      )
    })
  })
})

// The panel sits below the page, so its count is fetched only once the
// panel nears the viewport, never at page open.
describe('UnlinkedReferences — count waits for the viewport (#5445)', () => {
  const SCOPE = { kind: 'active', space_id: 'SPACE_1' }

  beforeEach(() => {
    vi.stubGlobal('IntersectionObserver', MockIntersectionObserver)
    mockedListUnlinked.mockResolvedValue({
      groups: [makeGroup('P1', 'Page One', [{ id: 'B1', content: 'mention' }])],
      next_cursor: null,
      has_more: false,
      total_count: 3,
      filtered_count: 3,
      truncated: false,
    })
  })

  function scrollIntoView() {
    act(() => {
      for (const observer of MockIntersectionObserver.instances) observer.reportAll(true)
    })
  }

  it('is not fetched at page open, and is fetched once the panel scrolls into view', async () => {
    renderUnlinkedReferences({ pageId: 'PAGE1', pageTitle: 'My Page' })
    expect(mockedCountUnlinked).not.toHaveBeenCalled()
    expect(screen.queryByTestId('unlinked-references')).not.toBeInTheDocument()

    scrollIntoView()

    expect(await screen.findByRole('button', { name: 'Incoming mentions 3' })).toBeInTheDocument()
    expect(mockedCountUnlinked).toHaveBeenCalledTimes(1)
    expect(mockedCountUnlinked).toHaveBeenCalledWith('PAGE1', SCOPE)
    expect(mockedListUnlinked).not.toHaveBeenCalled()
  })

  it('waits again for the next page, which reuses the same mounted panel', async () => {
    const { rerender } = renderUnlinkedReferences({ pageId: 'PAGE1', pageTitle: 'My Page' })
    scrollIntoView()
    await screen.findByRole('button', { name: 'Incoming mentions 3' })
    mockedCountUnlinked.mockClear()

    rerender(
      <TooltipProvider>
        <UnlinkedReferences pageId="PAGE2" pageTitle="Other Page" />
      </TooltipProvider>,
    )
    expect(screen.queryByTestId('unlinked-references')).not.toBeInTheDocument()
    expect(mockedCountUnlinked).not.toHaveBeenCalled()

    scrollIntoView()

    await waitFor(() => {
      expect(mockedCountUnlinked).toHaveBeenCalledWith('PAGE2', SCOPE)
    })
    expect(mockedCountUnlinked).toHaveBeenCalledTimes(1)
  })
})
