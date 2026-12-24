/**
 * PageBrowserRowRenderer tests.
 *
 * `PageBrowserRowRenderer` is the per-row dispatcher inside the
 * `PageBrowser` virtualizer. It branches on `row.kind`:
 *
 *   - `header` → `HeaderRow`     (section header: Starred / Pages)
 *   - `folder` → `PureFolderRow` (a folder that is no page)
 *   - `page`   → `FlatPageRow`   (metadata-aware `PageRow`)
 *
 * These tests drive each branch.
 *
 * Rows are never rendered standalone in the app — the real viewport is a
 * `role="grid"`. We wrap every render in a `role="grid"` scaffold so the
 * row's `role="row"` satisfies axe's `aria-required-parent` rule.
 */

import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import {
  PageBrowserRowRenderer,
  type PageBrowserRowRendererProps,
} from '@/components/PageBrowser/PageBrowserRowRenderer'
import type { PageBrowserRow } from '@/hooks/usePageBrowserGrouping'
import type { ViewportObserver } from '@/hooks/useViewportObserver'
import type { BlockRow } from '@/lib/bindings'

/** #2850 — no-op `ViewportObserver` stub (see `PageRow.test.tsx`). */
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

/** Minimal `VirtualItem` — only `key`/`index`/`start` are read by the renderer. */
function virtualRow(index = 0): PageBrowserRowRendererProps['virtualRow'] {
  return { key: `row-${index}`, index, start: index * 44, end: index * 44 + 44, size: 44, lane: 0 }
}

/** Minimal `BlockRow` page payload. */
function blockRow(overrides: Partial<BlockRow> = {}): BlockRow {
  return {
    id: 'page-1',
    block_type: 'page',
    content: 'Project Alpha',
    parent_id: null,
    position: 0,
    deleted_at: null,
    todo_state: null,
    priority: null,
    due_date: null,
    scheduled_date: null,
    page_id: null,
    ...overrides,
  }
}

/**
 * Encode a millisecond timestamp as a ULID's 10-char Crockford base32
 * time prefix, so a fixture id decodes to a known creation date
 * (#4709 disambiguation cue).
 */
function ulidPrefixForMs(ms: number): string {
  const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
  let out = ''
  let rest = ms
  for (let i = 0; i < 10; i++) {
    out = (ALPHABET[rest % 32] as string) + out
    rest = Math.floor(rest / 32)
  }
  return out
}

/**
 * Build the full prop bag. `row` is required (it drives the branch); the
 * rest default to inert values and can be overridden per-test.
 */
function baseProps(
  row: PageBrowserRow,
  overrides: Partial<PageBrowserRowRendererProps> = {},
): PageBrowserRowRendererProps {
  return {
    virtualRow: virtualRow(0),
    row,
    measureElement: vi.fn(),
    focusedIndex: -1,
    sectionLabelId: 'section-label',
    filterText: '',
    isFiltering: false,
    aliasMatchId: null,
    isStarred: () => false,
    toggleStar: vi.fn(),
    onPageSelect: vi.fn(),
    onCreateUnder: vi.fn(),
    folderCounts: new Map(),
    onToggleFolder: vi.fn(),
    menuItems: () => [],
    selectedIds: new Set<string>(),
    onToggleMultiSelect: vi.fn(),
    viewport: makeMockViewport(),
    ...overrides,
  }
}

/** Render a single row inside a `role="grid"` scaffold (mirrors the viewport). */
function renderRow(props: PageBrowserRowRendererProps) {
  return render(
    <div role="grid" aria-label="pages">
      <PageBrowserRowRenderer {...props} />
    </div>,
  )
}

describe('PageBrowserRowRenderer — page leaf (PageRow)', () => {
  const pageRow: Extract<PageBrowserRow, { kind: 'page' }> = {
    kind: 'page',
    page: blockRow({ id: 'leaf-1', content: 'Project Alpha' }),
    pageIndex: 0,
    depth: 0,
  }

  it('renders the PageRow leaf variant', () => {
    const { container } = renderRow(baseProps(pageRow))
    expect(container.querySelector('[data-page-item]')).not.toBeNull()
    // The PageRow uses a stable id derived from the page id.
    expect(container.querySelector('#page-row-leaf-1')).not.toBeNull()
    expect(screen.getByText('Project Alpha')).toBeInTheDocument()
  })
})

describe('PageBrowserRowRenderer — header rows', () => {
  it('renders the Starred section header (not a page leaf)', () => {
    const headerRow: PageBrowserRow = { kind: 'header', section: 'starred', count: 3 }
    const { container } = renderRow(baseProps(headerRow))
    const section = container.querySelector('[data-page-section="starred"]')
    expect(section).not.toBeNull()
    // Visible label + count.
    expect(screen.getByText('Bookmarks')).toBeInTheDocument()
    expect(screen.getByText('3')).toBeInTheDocument()
    // Accessible label carries the count via the labelledby span.
    expect(screen.getByText('Bookmarks, 3 pages')).toBeInTheDocument()
    // Not a page row, not a folder row.
    expect(container.querySelector('[data-page-item]')).toBeNull()
    expect(container.querySelector('[data-page-folder]')).toBeNull()
  })

  // The section break is the row divider of the row above (`list-row`); the
  // header adding its own top border stacked a second line on it.
  it('renders the Pages section header as a header row with no top border of its own', () => {
    const headerRow: PageBrowserRow = { kind: 'header', section: 'pages', count: 7 }
    const { container } = renderRow(baseProps(headerRow))
    const section = container.querySelector('[data-page-section="pages"]')
    expect(section).not.toBeNull()
    expect(screen.getByText('Pages')).toBeInTheDocument()
    expect(section).toHaveClass('list-row')
    expect(section?.className).not.toContain('border-t')
  })
})

describe('PageBrowserRowRenderer — folder rows', () => {
  const folderRow = (expanded = true): PageBrowserRow => ({
    kind: 'folder',
    name: 'garden',
    folder: { path: 'projects/garden', expanded },
    pageIndex: 2,
    depth: 1,
  })

  it('is one button that says whether the folder is open and how many pages it holds', async () => {
    const onToggleFolder = vi.fn()
    const user = userEvent.setup()
    const folderCounts = new Map([['projects/garden', 3]])
    const { rerender } = renderRow(baseProps(folderRow(), { onToggleFolder, folderCounts }))
    const button = screen.getByRole('button', { name: /^garden\s*3 pages$/ })
    expect(button).toHaveAttribute('aria-expanded', 'true')
    await user.click(button)
    expect(onToggleFolder.mock.calls).toEqual([['projects/garden']])
    rerender(
      <div role="grid" aria-label="pages">
        <PageBrowserRowRenderer {...baseProps(folderRow(false))} />
      </div>,
    )
    // The number shows once it is known.
    expect(screen.getByRole('button', { name: 'garden' })).toHaveAttribute('aria-expanded', 'false')
  })

  it('marks what the filter matched, whatever blanks are typed around it', () => {
    const { container } = renderRow(baseProps(folderRow(), { filterText: ' den ' }))
    expect(container.querySelector('mark')).toHaveTextContent('den')
  })

  it('creates a page in the folder', async () => {
    const onCreateUnder = vi.fn()
    const user = userEvent.setup()
    renderRow(baseProps(folderRow(), { onCreateUnder }))
    await user.click(screen.getByRole('button', { name: 'Create page under projects/garden' }))
    expect(onCreateUnder.mock.calls).toEqual([['projects/garden']])
  })

  it('does not fold while a filter shows every folder', () => {
    renderRow(baseProps(folderRow(), { isFiltering: true }))
    expect(screen.getByRole('button', { name: 'garden' })).toBeDisabled()
  })

  // `list-cursor` is a tint and edge bar at rest whose ring is gated in CSS on the grid
  // holding keyboard focus; jsdom cannot evaluate that gate, so the class
  // contract is the assertion: the cursor never carries an inline ring.
  it('marks the row under the cursor with list-cursor, not an inline ring', () => {
    const { container } = renderRow(baseProps(folderRow(), { focusedIndex: 2 }))
    const row = container.querySelector('#page-row-folder\\:projects\\/garden')
    expect(row).toHaveClass('list-cursor')
    expect(row).toHaveAttribute('aria-selected', 'true')
    expect(row?.className).not.toContain('ring-2')
  })

  it('leaves any other row unmarked', () => {
    const { container } = renderRow(baseProps(folderRow(), { focusedIndex: 0 }))
    const row = container.querySelector('[data-page-folder]')
    expect(row).not.toHaveClass('list-cursor')
    expect(row).toHaveAttribute('aria-selected', 'false')
  })

  it('has no a11y violations', async () => {
    const { container } = renderRow(baseProps(folderRow()))
    expect(await axe(container)).toHaveNoViolations()
  }, 20_000)
})

describe('PageBrowserRowRenderer — a page with pages under it', () => {
  it('shows how many, by its title', () => {
    renderRow(
      baseProps(
        {
          kind: 'page',
          page: blockRow({ content: 'work/plans' }),
          pageIndex: 0,
          depth: 1,
          name: 'plans',
          folder: { path: 'work/plans', expanded: false },
        },
        { folderCounts: new Map([['work/plans', 1]]) },
      ),
    )
    expect(screen.getByText('1 page')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Pages in work/plans' })).toHaveAttribute(
      'aria-expanded',
      'false',
    )
  })
})

describe('PageBrowserRowRenderer — duplicate titles (#4709)', () => {
  /** The cue of the row of a page created at `ms`, if it has one. */
  const cue = (ms: number, duplicateTitle = true): string | null | undefined => {
    const id = `${ulidPrefixForMs(ms)}0123456789ABCDEF`
    const { container } = renderRow(
      baseProps({
        kind: 'page',
        page: blockRow({ id, content: 'Agaric' }),
        pageIndex: 0,
        depth: 0,
        ...(duplicateTitle && { duplicateTitle }),
      }),
    )
    return container.querySelector('[data-duplicate-title-cue]')?.textContent
  }

  it('shows the creation date and time on a row whose title another page has', () => {
    // Asserted structurally, not as an absolute string: `formatTimestamp`
    // renders in the runner's local zone, so a literal like '02:00 PM' passes
    // in CEST and fails in CI's UTC. What matters is that the cue carries a
    // TIME as well as a date.
    expect(cue(Date.UTC(2026, 4, 5, 12))).toMatch(/May 5, 2026, \d{1,2}:\d{2}\s?(AM|PM)/)
  })

  it('separates two duplicates created on the SAME DAY', () => {
    // The reason the cue carries a time and not just a date. The vault this
    // was built against holds 15 pages titled `2026-05-05`; a date-only cue
    // gave at most a handful of distinct labels across all 15, which is a cue
    // that looks like an answer and is not one. ULIDs are ms-precision, so
    // two pages minted hours apart on one day are distinguishable.
    const morning = cue(Date.UTC(2026, 4, 5, 8))
    const evening = cue(Date.UTC(2026, 4, 5, 19))
    expect(morning).toBeTruthy()
    expect(evening).toBeTruthy()
    expect(morning).not.toBe(evening)
  })

  it('leaves a row with a title of its own without the cue', () => {
    expect(cue(Date.UTC(2026, 4, 5, 12), false)).toBeUndefined()
  })
})

describe('PageBrowserRowRenderer — a11y', () => {
  it('has no a11y violations for a page leaf row', async () => {
    const pageRow: PageBrowserRow = {
      kind: 'page',
      page: blockRow({ id: 'leaf-axe', content: 'Roadmap' }),
      pageIndex: 0,
      depth: 0,
    }
    const { container } = renderRow(baseProps(pageRow))
    await waitFor(async () => {
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  }, 20_000)
})
