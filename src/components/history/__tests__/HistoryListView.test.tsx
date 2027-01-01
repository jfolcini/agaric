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
  list = 'all',
  rowHeld = false,
  onCursorRowMoved = vi.fn(),
  groups = NO_GROUPS,
  focusedIndex = -1,
}: {
  entries: HistoryEntry[]
  list?: string
  rowHeld?: boolean
  onCursorRowMoved?: (index: number) => void
  groups?: ReadonlyMap<string, EditGroup>
  focusedIndex?: number
}) {
  const listRef = useRef<HTMLDivElement | null>(null)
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
      list={list}
      rowHeld={rowHeld}
      onCursorRowMoved={onCursorRowMoved}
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

  it('keeps its place and the cursor its row when changes come in on top', () => {
    const onCursorRowMoved = vi.fn()
    const all = makeEntries(5)
    const shown = { focusedIndex: 1, onCursorRowMoved }
    const { rerender } = render(<Harness entries={all.slice(2)} {...shown} />)
    const list = screen.getByRole('grid')
    list.scrollTop = 100

    rerender(<Harness entries={all} {...shown} />)
    expect(onCursorRowMoved).toHaveBeenCalledExactlyOnceWith(3)
    expect(list.scrollTop).toBe(100 + 2 * 64)
    expect(screen.getByRole('status')).toHaveTextContent('')

    // The same rows read again move nothing.
    rerender(<Harness entries={[...all]} {...shown} focusedIndex={3} />)
    expect(onCursorRowMoved).toHaveBeenCalledTimes(1)
    expect(list.scrollTop).toBe(100 + 2 * 64)
    // Nor does the list jump to a cursor out of view.
    expect(scrollToIndex).not.toHaveBeenCalled()
  })

  it('at the top shows what comes in, but under a row in use', () => {
    const all = makeEntries(5)
    const { rerender } = render(<Harness entries={all.slice(2)} focusedIndex={0} />)
    const list = screen.getByRole('grid')
    rerender(<Harness entries={all.slice(1)} focusedIndex={0} />)
    expect(list.scrollTop).toBe(0)
    rerender(<Harness entries={all} focusedIndex={0} rowHeld />)
    expect(list.scrollTop).toBe(64)
  })

  it('starts another filter’s rows where they are, moving neither scroll nor cursor', () => {
    const onCursorRowMoved = vi.fn()
    const all = makeEntries(5)
    const shown = { focusedIndex: 1, onCursorRowMoved }
    const { rerender } = render(<Harness entries={all.slice(2)} {...shown} />)
    const list = screen.getByRole('grid')
    list.scrollTop = 100
    rerender(<Harness entries={all} list="edits" {...shown} />)
    expect(list.scrollTop).toBe(100)
    expect(onCursorRowMoved).not.toHaveBeenCalled()
  })

  it('stays where it is on Load more, once a re-read no longer holds its old newest row', () => {
    const onCursorRowMoved = vi.fn()
    const all = makeEntries(6)
    const { rerender } = render(<Harness entries={all.slice(4)} {...{ onCursorRowMoved }} />)
    rerender(<Harness entries={all.slice(0, 3)} {...{ onCursorRowMoved }} />)
    expect(screen.getByRole('status')).toHaveTextContent('')
    rerender(<Harness entries={all} {...{ onCursorRowMoved }} />)
    expect(onCursorRowMoved).not.toHaveBeenCalled()
  })

  it('counts what Load more brings after a change came in over a full first page', () => {
    const all = makeEntries(6)
    const { rerender } = render(<Harness entries={all.slice(1, 4)} />)
    rerender(<Harness entries={all.slice(0, 3)} />)
    rerender(<Harness entries={all} />)
    expect(screen.getByRole('status')).toHaveTextContent('Loaded 3 more entries')
  })

  it('finds the cursor’s edit in the row of several that it joined', () => {
    const onCursorRowMoved = vi.fn()
    const all = makeEntries(5)
    const shown = { focusedIndex: 1, onCursorRowMoved }
    const { rerender } = render(<Harness entries={all.slice(2)} {...shown} />)
    // 1 alone, then 2, 3 and 4 in one row.
    const groups = new Map([['DEVICE01:2', { parts: all.slice(1, 4), open: false }]])
    rerender(
      <Harness entries={[all[0], all[1], all[4]] as HistoryEntry[]} groups={groups} {...shown} />,
    )
    expect(onCursorRowMoved).not.toHaveBeenCalled()
    rerender(
      <Harness entries={[all[4], all[0], all[1]] as HistoryEntry[]} groups={groups} {...shown} />,
    )
    expect(onCursorRowMoved).toHaveBeenCalledExactlyOnceWith(2)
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
