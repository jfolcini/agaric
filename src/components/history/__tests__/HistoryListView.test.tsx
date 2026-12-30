/**
 * HistoryListView: the polite live region that announces newly-loaded
 * history pages. This a11y branch (grow → announce delta, shrink → clear) was
 * previously untested. The presentational list is exercised in isolation:
 * HistoryListItem is stubbed and the virtualizer is the shared render-all mock,
 * so the assertions target only the announcement contract.
 */

import { render, screen, waitFor } from '@testing-library/react'
import { useRef } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { makeHistoryEntry } from '@/__tests__/fixtures'
import { mockReactVirtual } from '@/__tests__/mocks/react-virtual'
import { HistoryListView } from '@/components/history/HistoryListView'
import type { EditGroup } from '@/components/HistoryListItem/HistoryItemCore'
import type { HistoryEntry } from '@/lib/bindings'
import { t } from '@/lib/i18n'

const { scrollToIndex } = vi.hoisted(() => ({ scrollToIndex: vi.fn() }))
vi.mock('@tanstack/react-virtual', () => mockReactVirtual({ scrollToIndex }))

// Stub the row: the live-region contract depends only on `entries.length`
// changing across renders, not on row internals.
vi.mock('@/components/HistoryListItem', () => ({
  HistoryListItem: ({ index }: { index: number }) => <div data-testid={`row-${index}`} />,
}))

function makeEntries(n: number): HistoryEntry[] {
  return Array.from({ length: n }, (_, i) => makeHistoryEntry(i + 1, 'insert_block', { i }))
}

const NO_GROUPS: ReadonlyMap<string, EditGroup> = new Map()

/** Wrapper owning the list ref so `entries` can be driven via `rerender`. */
function Harness({
  entries,
  newestBefore = null,
  onRowsAdded = vi.fn(),
  groups = NO_GROUPS,
  focusedIndex = -1,
}: {
  entries: HistoryEntry[]
  newestBefore?: string | null
  onRowsAdded?: (added: number) => void
  groups?: ReadonlyMap<string, EditGroup>
  focusedIndex?: number
}) {
  const listRef = useRef<HTMLDivElement | null>(null)
  const newestBeforeRef = useRef(newestBefore)
  return (
    <HistoryListView
      entries={entries}
      blocks={new Map()}
      showPages={false}
      groups={groups}
      onToggleGroup={vi.fn()}
      selectedIds={new Set()}
      focusedIndex={focusedIndex}
      expandedKeys={new Set()}
      diffCache={new Map()}
      loadingDiffs={new Set()}
      listRef={listRef}
      newestBefore={newestBeforeRef}
      onRowsAdded={onRowsAdded}
      hasMore={false}
      loading={false}
      onLoadMore={vi.fn()}
      onRowClick={vi.fn()}
      onToggleSelection={vi.fn()}
      onToggleDiff={vi.fn()}
      onRestoreToHere={vi.fn()}
    />
  )
}

describe('HistoryListView live region (#2245)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('stays silent on initial mount (no prior length to compare)', () => {
    render(<Harness entries={makeEntries(3)} />)
    // The <output> (implicit role=status) exists but announces nothing yet.
    expect(screen.getByRole('status')).toHaveTextContent('')
  })

  it('announces the pluralized delta when entries grow', async () => {
    const { rerender } = render(<Harness entries={makeEntries(3)} />)
    expect(screen.getByRole('status')).toHaveTextContent('')

    // Load 3 more (3 → 6): the polite region announces the delta.
    rerender(<Harness entries={makeEntries(6)} />)
    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent(
        t('history.loadedMoreEntries', { count: 3 }),
      )
    })
  })

  // `history.loadedMoreEntries` interpolated {{count}} with no
  // _one/_other plural forms, so a 1-entry delta announced "Loaded 1 more
  // entries". Hardcoded literal (not re-derived via t()) so a regression in
  // the catalog's plural forms reddens this.
  it('uses singular wording when exactly 1 entry loads', async () => {
    const { rerender } = render(<Harness entries={makeEntries(3)} />)
    rerender(<Harness entries={makeEntries(4)} />)
    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent('Loaded 1 more entry')
    })
  })

  it('clears the announcement when entries shrink', async () => {
    const { rerender } = render(<Harness entries={makeEntries(3)} />)
    rerender(<Harness entries={makeEntries(6)} />)
    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent(
        t('history.loadedMoreEntries', { count: 3 }),
      ),
    )

    // Shrink (6 → 2, e.g. a filter change) clears the stale announcement.
    rerender(<Harness entries={makeEntries(2)} />)
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(''))
  })

  it('keeps its place when a revert adds its own changes on top', () => {
    const onRowsAdded = vi.fn()
    const all = makeEntries(5)
    const shown = { newestBefore: 'DEVICE01:3', onRowsAdded }
    const { rerender } = render(<Harness entries={all.slice(2)} {...shown} />)
    const list = screen.getByRole('grid')
    list.scrollTop = 100

    rerender(<Harness entries={all} {...shown} />)
    expect(onRowsAdded).toHaveBeenCalledExactlyOnceWith(2)
    expect(list.scrollTop).toBeGreaterThan(100)
    expect(screen.getByRole('status')).toHaveTextContent('')

    // Only the reload after the revert moves the list, not every later one.
    rerender(<Harness entries={[...all]} {...shown} />)
    expect(onRowsAdded).toHaveBeenCalledTimes(1)
  })

  it('stays where it is on Load more, once a revert’s reload no longer holds its old newest row', () => {
    const onRowsAdded = vi.fn()
    const all = makeEntries(6)
    const shown = { newestBefore: 'DEVICE01:5', onRowsAdded }
    const { rerender } = render(<Harness entries={all.slice(4)} {...shown} />)
    rerender(<Harness entries={all.slice(0, 3)} {...shown} />)
    expect(screen.getByRole('status')).toHaveTextContent('')
    rerender(<Harness entries={all} {...shown} />)
    expect(onRowsAdded).not.toHaveBeenCalled()
  })

  it('counts what Load more brings after a revert under a full first page', () => {
    const all = makeEntries(6)
    const shown = { newestBefore: 'DEVICE01:2' }
    const { rerender } = render(<Harness entries={all.slice(1, 4)} {...shown} />)
    rerender(<Harness entries={all.slice(0, 3)} {...shown} />)
    rerender(<Harness entries={all} {...shown} />)
    expect(screen.getByRole('status')).toHaveTextContent('Loaded 3 more entries')
  })

  it('counts the rows added above an edit of an open group, not above the group', () => {
    const onRowsAdded = vi.fn()
    const all = makeEntries(4)
    const groups = new Map([['DEVICE01:1', { parts: all.slice(0, 3), open: true }]])
    const shown = { newestBefore: 'DEVICE01:2', onRowsAdded, groups }
    const { rerender } = render(<Harness entries={all.slice(1)} {...shown} />)
    rerender(<Harness entries={all} {...shown} />)
    expect(onRowsAdded).toHaveBeenCalledWith(1)
  })

  it('says nothing of a load when a row of several edits opens', () => {
    const all = makeEntries(4)
    const parts = all.slice(0, 3)
    const closed = [...all.slice(0, 1), ...all.slice(3)]
    const group = (open: boolean) => new Map([['DEVICE01:1', { parts, open }]])
    const { rerender } = render(<Harness entries={closed} groups={group(false)} />)
    rerender(<Harness entries={all} groups={group(true)} />)
    expect(screen.getByRole('status')).toHaveTextContent('')
  })

  it('scrolls to where the cursor moves, not to a last row it stands on as the list got shorter', () => {
    const all = makeEntries(4)
    const { rerender } = render(<Harness entries={all} focusedIndex={3} />)
    rerender(<Harness entries={all.slice(0, 3)} focusedIndex={3} />)
    rerender(<Harness entries={all.slice(0, 3)} focusedIndex={2} />)
    expect(scrollToIndex).not.toHaveBeenCalled()

    rerender(<Harness entries={all.slice(0, 3)} focusedIndex={1} />)
    expect(scrollToIndex).toHaveBeenCalledExactlyOnceWith(1, { align: 'auto' })
  })

  it('has no a11y violations', async () => {
    const { container } = render(<Harness entries={makeEntries(3)} />)
    expect(await axe(container)).toHaveNoViolations()
  })
})
