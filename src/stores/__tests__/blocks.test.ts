import { invoke } from '@tauri-apps/api/core'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { mockInvokeCommands } from '@/__tests__/helpers/invoke'
import { announce } from '@/lib/announcer'
import { t } from '@/lib/i18n'
import type { MountedIds, SelectAllScopeIds } from '@/lib/zoom-scope'
import { selectCursorBlockId, selectIsPicking, useBlockStore } from '@/stores/blocks'
import { useJournalStore } from '@/stores/journal'
import { useNavigationStore } from '@/stores/navigation'
import { useSpaceStore } from '@/stores/space'
import { useTabsStore } from '@/stores/tabs'

/**
 * The store's selection primitives are brand-gated (`@/lib/zoom-scope`):
 * `rangeSelect`/`extendSelection` take the mounted projection's ids,
 * `selectAll` takes Ctrl/Cmd+A's separate page-wide scope. These tests supply
 * plain fixtures rather than running the real `useBlockZoom` /
 * `useBlockMountLimit` derivation, so they stand in for it here.
 *
 * Deliberately file-local helpers: the brand's whole point is that production
 * code has no reachable way to mint one, so these must not become shared,
 * importable exports.
 */
const mountScoped = (ids: readonly string[]): MountedIds => ids as MountedIds
const selectAllScoped = (ids: readonly string[]): SelectAllScopeIds => ids as SelectAllScopeIds

// The announcer is a singleton DOM node; store tests stay DOM-free.
vi.mock('@/lib/announcer', () => ({ announce: vi.fn() }))

// Opening a page stamps it for the Pages view's "Last opened" sort.
beforeEach(() => {
  vi.mocked(invoke).mockImplementation(mockInvokeCommands({ record_page_open: () => null }))
})

describe('useBlockStore', () => {
  beforeEach(() => {
    useBlockStore.setState({
      focusedBlockId: null,
      selectedBlockIds: [],
    })
    vi.clearAllMocks()
  })

  // ---------------------------------------------------------------------------
  // setFocused
  // ---------------------------------------------------------------------------
  describe('setFocused', () => {
    it('sets the focused block id', () => {
      useBlockStore.getState().setFocused('BLOCK_A')
      expect(useBlockStore.getState().focusedBlockId).toBe('BLOCK_A')
    })

    it('clears the focused block id', () => {
      useBlockStore.setState({ focusedBlockId: 'BLOCK_A' })
      useBlockStore.getState().setFocused(null)
      expect(useBlockStore.getState().focusedBlockId).toBeNull()
    })
  })

  // ---------------------------------------------------------------------------
  // block selection
  // ---------------------------------------------------------------------------
  describe('block selection', () => {
    beforeEach(() => {
      useBlockStore.setState({
        selectedBlockIds: [],
        focusedBlockId: null,
      })
    })

    it('toggleSelected adds and removes block IDs', () => {
      useBlockStore.getState().toggleSelected('A')
      expect(useBlockStore.getState().selectedBlockIds).toEqual(['A'])
      useBlockStore.getState().toggleSelected('B')
      expect(useBlockStore.getState().selectedBlockIds).toEqual(['A', 'B'])
      useBlockStore.getState().toggleSelected('A')
      expect(useBlockStore.getState().selectedBlockIds).toEqual(['B'])
    })

    it('rangeSelect selects contiguous blocks', () => {
      useBlockStore.getState().toggleSelected('A')
      useBlockStore.getState().rangeSelect('C', mountScoped(['A', 'B', 'C', 'D']))
      expect(useBlockStore.getState().selectedBlockIds).toEqual(['A', 'B', 'C'])
    })

    it('rangeSelect with empty selection starts from clicked block', () => {
      useBlockStore.getState().rangeSelect('B', mountScoped(['A', 'B', 'C']))
      expect(useBlockStore.getState().selectedBlockIds).toEqual(['B'])
    })

    it.each([
      ['down', 'B', 'D', ['B', 'C', 'D']],
      ['up', 'D', 'B', ['B', 'C', 'D']],
      ['from a block that is not on screen', 'GONE', 'B', ['B']],
    ])('rangeSelect starts from the block being edited: %s', (_name, edited, to, ids) => {
      useBlockStore.setState({ focusedBlockId: edited })
      useBlockStore.getState().rangeSelect(to, mountScoped(['A', 'B', 'C', 'D']))
      expect(useBlockStore.getState().selectedBlockIds).toEqual(ids)
      expect(useBlockStore.getState().focusedBlockId).toBeNull()
    })

    it('rangeSelect handles missing last selected block gracefully', () => {
      useBlockStore.setState({ selectedBlockIds: ['DELETED_BLOCK'] })
      useBlockStore.getState().rangeSelect('B', mountScoped(['A', 'B', 'C']))
      expect(useBlockStore.getState().selectedBlockIds).toEqual(['B'])
    })

    // Shift+Click adopts the anchor/focus REPLACE model (matches
    // Shift+Arrow in the same tree and Shift+Click in the list views) so the
    // gesture can SHRINK as well as grow, instead of the old union-only path.
    describe('rangeSelect anchor/focus model (#1729)', () => {
      const visible = mountScoped(['A', 'B', 'C', 'D', 'E'])

      it('seeds the anchor on a first click into an empty selection', () => {
        useBlockStore.getState().rangeSelect('C', visible)
        expect(useBlockStore.getState().selectedBlockIds).toEqual(['C'])
        expect(useBlockStore.getState().selectionAnchorId).toBe('C')
        expect(useBlockStore.getState().selectionFocusId).toBe('C')
      })

      it('SHRINKS the range when a second click lands nearer the anchor', () => {
        useBlockStore.getState().rangeSelect('A', visible) // anchor A
        useBlockStore.getState().rangeSelect('D', visible) // A..D
        expect(useBlockStore.getState().selectedBlockIds).toEqual(['A', 'B', 'C', 'D'])
        useBlockStore.getState().rangeSelect('B', visible) // shrink to A..B
        expect(useBlockStore.getState().selectedBlockIds).toEqual(['A', 'B'])
        // Anchor stays fixed; focus follows the click.
        expect(useBlockStore.getState().selectionAnchorId).toBe('A')
        expect(useBlockStore.getState().selectionFocusId).toBe('B')
      })

      it('REPLACES rather than unions a prior range (clicking the other side of the anchor)', () => {
        useBlockStore.getState().rangeSelect('C', visible) // anchor C
        useBlockStore.getState().rangeSelect('E', visible) // C..E
        expect(useBlockStore.getState().selectedBlockIds).toEqual(['C', 'D', 'E'])
        useBlockStore.getState().rangeSelect('A', visible) // flip below anchor
        // Union-only would have kept C,D,E; replace model yields A..C only.
        expect(useBlockStore.getState().selectedBlockIds).toEqual(['A', 'B', 'C'])
        expect(useBlockStore.getState().selectionAnchorId).toBe('C')
      })

      it('persists anchor + focus so a following Shift+Arrow continues from the click', () => {
        useBlockStore.getState().rangeSelect('B', visible) // anchor B
        useBlockStore.getState().rangeSelect('D', visible) // B..D, focus D
        useBlockStore.getState().extendSelection('down', visible) // → B..E
        expect(useBlockStore.getState().selectedBlockIds).toEqual(['B', 'C', 'D', 'E'])
        expect(useBlockStore.getState().selectionAnchorId).toBe('B')
        expect(useBlockStore.getState().selectionFocusId).toBe('E')
      })

      it('falls back to the last selected block when no anchor is set (legacy state)', () => {
        // No selectionAnchorId (e.g. selection seeded via toggle/Ctrl+Click).
        useBlockStore.setState({
          selectedBlockIds: ['A'],
          selectionAnchorId: null,
          selectionFocusId: null,
        })
        useBlockStore.getState().rangeSelect('C', visible)
        expect(useBlockStore.getState().selectedBlockIds).toEqual(['A', 'B', 'C'])
        expect(useBlockStore.getState().selectionAnchorId).toBe('A')
      })
    })

    it('selectAll selects all blocks', () => {
      useBlockStore.getState().selectAll(selectAllScoped(['A', 'B', 'C']))
      expect(useBlockStore.getState().selectedBlockIds).toEqual(['A', 'B', 'C'])
    })

    it('clearSelected empties selection', () => {
      useBlockStore.getState().selectAll(selectAllScoped(['A', 'B', 'C']))
      useBlockStore.getState().clearSelected()
      expect(useBlockStore.getState().selectedBlockIds).toEqual([])
    })

    it('setSelected replaces current selection', () => {
      useBlockStore.getState().setSelected(['B', 'C'])
      expect(useBlockStore.getState().selectedBlockIds).toEqual(['B', 'C'])
    })

    it('setFocused clears selection', () => {
      useBlockStore.getState().selectAll(selectAllScoped(['A', 'B', 'C']))
      useBlockStore.getState().setFocused('A')
      expect(useBlockStore.getState().selectedBlockIds).toEqual([])
    })

    // The reverse direction of the same exclusivity rule: selecting
    // must clear an in-progress edit, not just the other way around. See
    // `src/stores/__tests__/store-invariants.test.ts` for the general,
    // action-set-wide version of this contract.
    describe('selecting clears an in-progress edit (#2465)', () => {
      beforeEach(() => {
        useBlockStore.setState({ focusedBlockId: 'EDITING_BLOCK' })
      })

      it('toggleSelected clears focusedBlockId', () => {
        useBlockStore.getState().toggleSelected('A')
        expect(useBlockStore.getState().focusedBlockId).toBeNull()
      })

      it('rangeSelect clears focusedBlockId', () => {
        useBlockStore.getState().rangeSelect('B', mountScoped(['A', 'B', 'C']))
        expect(useBlockStore.getState().focusedBlockId).toBeNull()
      })

      it('selectAll clears focusedBlockId', () => {
        useBlockStore.getState().selectAll(selectAllScoped(['A', 'B', 'C']))
        expect(useBlockStore.getState().focusedBlockId).toBeNull()
      })

      it('setSelected with a non-empty selection clears focusedBlockId', () => {
        useBlockStore.getState().setSelected(['A'])
        expect(useBlockStore.getState().focusedBlockId).toBeNull()
      })

      it('setSelected([]) (empty) does NOT disturb an unrelated in-progress edit', () => {
        useBlockStore.getState().setSelected([])
        expect(useBlockStore.getState().focusedBlockId).toBe('EDITING_BLOCK')
      })

      it('selectAll([]) (empty page) does NOT disturb an unrelated in-progress edit', () => {
        useBlockStore.getState().selectAll(selectAllScoped([]))
        expect(useBlockStore.getState().focusedBlockId).toBe('EDITING_BLOCK')
      })

      it('extendSelection clears focusedBlockId when it actually extends', () => {
        useBlockStore.setState({ focusedBlockId: 'EDITING_BLOCK', selectedBlockIds: ['B'] })
        useBlockStore.getState().extendSelection('down', mountScoped(['A', 'B', 'C']))
        expect(useBlockStore.getState().focusedBlockId).toBeNull()
      })
    })
  })

  // ---------------------------------------------------------------------------
  // Selection is page-scoped: navigating away must clear it.
  //
  // `selectedBlockIds` is a GLOBAL array while blocks render per-page; nothing
  // in the navigation path cleared it, so ids selected on page A survived a
  // navigation to page B — the batch toolbar showed a stale count and a batch
  // delete hit invisible blocks on another page.
  // ---------------------------------------------------------------------------
  describe('selection cleared on page navigation (finding 34)', () => {
    beforeEach(() => {
      useNavigationStore.setState({ currentView: 'page-editor' })
      useTabsStore.setState({
        tabs: [{ id: '0', pageStack: [{ pageId: 'PAGE_A', title: 'Page A' }], label: 'Page A' }],
        activeTabIndex: 0,
      })
      useBlockStore.getState().clearSelected()
    })

    it('clears the multi-selection when the active page changes', () => {
      useBlockStore.getState().toggleSelected('A1')
      useBlockStore.getState().toggleSelected('A2')
      expect(useBlockStore.getState().selectedBlockIds).toEqual(['A1', 'A2'])

      useTabsStore.getState().navigateToPage('PAGE_B', 'Page B')

      expect(useBlockStore.getState().selectedBlockIds).toEqual([])
    })

    it('clears the selection (and keyboard anchor) when the view changes away from the page editor', () => {
      useBlockStore.setState({
        selectedBlockIds: ['A1', 'A2'],
        selectionAnchorId: 'A1',
        selectionFocusId: 'A2',
      })

      useNavigationStore.getState().setView('search')

      expect(useBlockStore.getState().selectedBlockIds).toEqual([])
      expect(useBlockStore.getState().selectionAnchorId).toBeNull()
      expect(useBlockStore.getState().selectionFocusId).toBeNull()
    })

    it('clears a cursor left on a block toggled out of the selection (#5734)', () => {
      useBlockStore.getState().toggleSelected('A1')
      useBlockStore.getState().toggleSelected('A1')
      expect(selectCursorBlockId(useBlockStore.getState())).toBe('A1')

      useTabsStore.getState().navigateToPage('PAGE_B', 'Page B')

      expect(selectCursorBlockId(useBlockStore.getState())).toBeNull()
    })

    it('clears the selection when navigating back up the page stack', () => {
      useTabsStore.setState({
        tabs: [
          {
            id: '0',
            pageStack: [
              { pageId: 'PAGE_A', title: 'Page A' },
              { pageId: 'PAGE_B', title: 'Page B' },
            ],
            label: 'Page B',
          },
        ],
        activeTabIndex: 0,
      })
      useBlockStore.getState().toggleSelected('B1')
      expect(useBlockStore.getState().selectedBlockIds).toEqual(['B1'])

      useTabsStore.getState().goBack()

      expect(useBlockStore.getState().selectedBlockIds).toEqual([])
    })

    it('keeps the selection across unrelated navigation-store changes on the same page', () => {
      useBlockStore.getState().toggleSelected('A1')

      // Same view, same page — only the transient scroll-target changed.
      useNavigationStore.getState().setSelectedBlockId('A1')

      expect(useBlockStore.getState().selectedBlockIds).toEqual(['A1'])
    })

    // Journal days share the view and the tab's top page, so a day
    // change or a space switch must clear on its own.
    it('clears the selection when the journal day changes', () => {
      useNavigationStore.setState({ currentView: 'journal' })
      useJournalStore.getState().navigateToDate(new Date(2026, 0, 10), 'daily')
      useBlockStore.getState().toggleSelected('D1')

      useJournalStore.getState().setCurrentDate(new Date(2026, 0, 9))

      expect(useBlockStore.getState().selectedBlockIds).toEqual([])
    })

    it('clears the selection when the journal mode changes', () => {
      useNavigationStore.setState({ currentView: 'journal' })
      useJournalStore.getState().navigateToDate(new Date(2026, 0, 10), 'daily')
      useBlockStore.getState().toggleSelected('D1')

      useJournalStore.getState().setMode('weekly')

      expect(useBlockStore.getState().selectedBlockIds).toEqual([])
    })

    it('keeps the selection when the journal day changes outside the journal view', () => {
      useBlockStore.getState().toggleSelected('A1')

      useJournalStore.getState().setCurrentDate(new Date(2026, 0, 9))

      expect(useBlockStore.getState().selectedBlockIds).toEqual(['A1'])
    })

    it('clears the selection when the space changes', () => {
      useSpaceStore.setState({ currentSpaceId: 'SPACE_A' })
      useBlockStore.getState().toggleSelected('A1')

      useSpaceStore.setState({ currentSpaceId: 'SPACE_B' })

      expect(useBlockStore.getState().selectedBlockIds).toEqual([])
    })
  })

  // ---------------------------------------------------------------------------
  // keyboard range extension (Shift+Arrow)
  // ---------------------------------------------------------------------------
  describe('extendSelection (#922)', () => {
    const visible = mountScoped(['A', 'B', 'C', 'D'])

    beforeEach(() => {
      useBlockStore.setState({
        selectedBlockIds: [],
        focusedBlockId: null,
        selectionAnchorId: null,
        selectionFocusId: null,
      })
    })

    it('seeds the anchor from a single selected block and extends down', () => {
      useBlockStore.setState({ selectedBlockIds: ['B'] })
      useBlockStore.getState().extendSelection('down', visible)
      expect(useBlockStore.getState().selectedBlockIds).toEqual(['B', 'C'])
      expect(useBlockStore.getState().selectionAnchorId).toBe('B')
      expect(useBlockStore.getState().selectionFocusId).toBe('C')
    })

    it('extends further down on a second press, keeping the anchor fixed', () => {
      useBlockStore.setState({ selectedBlockIds: ['A'] })
      const { extendSelection } = useBlockStore.getState()
      extendSelection('down', visible)
      extendSelection('down', visible)
      expect(useBlockStore.getState().selectedBlockIds).toEqual(['A', 'B', 'C'])
      expect(useBlockStore.getState().selectionAnchorId).toBe('A')
      expect(useBlockStore.getState().selectionFocusId).toBe('C')
    })

    it('shrinks back toward the anchor when the opposite direction is pressed', () => {
      useBlockStore.setState({ selectedBlockIds: ['A'] })
      const { extendSelection } = useBlockStore.getState()
      extendSelection('down', visible) // A,B
      extendSelection('down', visible) // A,B,C
      extendSelection('up', visible) // back to A,B
      expect(useBlockStore.getState().selectedBlockIds).toEqual(['A', 'B'])
      expect(useBlockStore.getState().selectionFocusId).toBe('B')
    })

    it('crosses the anchor — extending up past the start flips the range below→above', () => {
      useBlockStore.setState({ selectedBlockIds: ['C'] })
      const { extendSelection } = useBlockStore.getState()
      extendSelection('up', visible) // anchor C, focus B → B,C
      extendSelection('up', visible) // focus A → A,B,C
      expect(useBlockStore.getState().selectedBlockIds).toEqual(['A', 'B', 'C'])
      expect(useBlockStore.getState().selectionAnchorId).toBe('C')
      expect(useBlockStore.getState().selectionFocusId).toBe('A')
    })

    it('clamps at the bottom edge (no wrap, state unchanged)', () => {
      useBlockStore.setState({ selectedBlockIds: ['D'] })
      useBlockStore.getState().extendSelection('down', visible)
      expect(useBlockStore.getState().selectedBlockIds).toEqual(['D'])
    })

    it('clamps at the top edge (no wrap, state unchanged)', () => {
      useBlockStore.setState({ selectedBlockIds: ['A'] })
      useBlockStore.getState().extendSelection('up', visible)
      expect(useBlockStore.getState().selectedBlockIds).toEqual(['A'])
    })

    it('is a no-op when there is no selection to anchor on', () => {
      useBlockStore.getState().extendSelection('down', visible)
      expect(useBlockStore.getState().selectedBlockIds).toEqual([])
    })

    it('re-seeds the anchor at the cursor after a toggle resets the keyboard range', () => {
      useBlockStore.setState({ selectedBlockIds: ['A'] })
      useBlockStore.getState().extendSelection('down', visible) // anchor A, focus B
      // A discrete toggle clears the keyboard anchor; the cursor stays on B.
      useBlockStore.getState().toggleSelected('B') // now ['A'] (B removed)
      expect(useBlockStore.getState().selectionAnchorId).toBeNull()
      // Next Shift+Arrow re-seeds from the cursor (B), not the last selected (A).
      useBlockStore.getState().extendSelection('down', visible)
      expect(useBlockStore.getState().selectionAnchorId).toBe('B')
      expect(useBlockStore.getState().selectedBlockIds).toEqual(['B', 'C'])
    })

    it('setFocused / clearSelected / setSelected reset the keyboard anchor', () => {
      useBlockStore.setState({ selectedBlockIds: ['A'] })
      useBlockStore.getState().extendSelection('down', visible)
      expect(useBlockStore.getState().selectionAnchorId).not.toBeNull()

      useBlockStore.getState().clearSelected()
      expect(useBlockStore.getState().selectionAnchorId).toBeNull()
      expect(useBlockStore.getState().selectionFocusId).toBeNull()

      useBlockStore.setState({ selectedBlockIds: ['B'] })
      useBlockStore.getState().extendSelection('down', visible)
      useBlockStore.getState().setSelected(['C'])
      expect(useBlockStore.getState().selectionAnchorId).toBeNull()

      useBlockStore.setState({ selectedBlockIds: ['B'] })
      useBlockStore.getState().extendSelection('down', visible)
      useBlockStore.getState().setFocused('B')
      expect(useBlockStore.getState().selectionAnchorId).toBeNull()
    })
  })

  // ---------------------------------------------------------------------------
  // block-select cursor (Ctrl+Arrow / Ctrl+Space)
  // ---------------------------------------------------------------------------
  describe('block-select cursor (#5734)', () => {
    const visible = mountScoped(['A', 'B', 'C', 'D'])
    const cursor = () => selectCursorBlockId(useBlockStore.getState())

    beforeEach(() => {
      useBlockStore.setState({
        selectedBlockIds: [],
        focusedBlockId: null,
        selectionAnchorId: null,
        selectionFocusId: null,
      })
    })

    it('falls back to the last selected block until a key or click places it', () => {
      expect(cursor()).toBeNull()
      useBlockStore.getState().setSelected(['A', 'C'])
      expect(cursor()).toBe('C')
    })

    it('moveCursor moves the cursor without changing the selection', () => {
      useBlockStore.getState().setSelected(['A'])
      useBlockStore.getState().moveCursor('down', visible)
      useBlockStore.getState().moveCursor('down', visible)
      expect(cursor()).toBe('C')
      expect(useBlockStore.getState().selectedBlockIds).toEqual(['A'])
      useBlockStore.getState().moveCursor('up', visible)
      expect(cursor()).toBe('B')
      expect(useBlockStore.getState().selectedBlockIds).toEqual(['A'])
    })

    it('moveCursor clamps at both list edges', () => {
      useBlockStore.getState().setSelected(['D'])
      useBlockStore.getState().moveCursor('down', visible)
      expect(cursor()).toBe('D')
      useBlockStore.getState().setSelected(['A'])
      useBlockStore.getState().moveCursor('up', visible)
      expect(cursor()).toBe('A')
    })

    it('moveCursor is a no-op with no cursor or a cursor outside the visible list', () => {
      useBlockStore.getState().moveCursor('down', visible)
      expect(cursor()).toBeNull()
      useBlockStore.getState().setSelected(['HIDDEN'])
      useBlockStore.getState().moveCursor('down', visible)
      expect(cursor()).toBe('HIDDEN')
    })

    it('toggling the cursor block adds then removes it, and the cursor stays put', () => {
      useBlockStore.getState().setSelected(['A'])
      useBlockStore.getState().moveCursor('down', visible)
      useBlockStore.getState().toggleSelected(cursor() as string)
      expect(useBlockStore.getState().selectedBlockIds).toEqual(['A', 'B'])
      useBlockStore.getState().toggleSelected(cursor() as string)
      expect(useBlockStore.getState().selectedBlockIds).toEqual(['A'])
      expect(cursor()).toBe('B')
    })

    it('keeps the cursor on a block toggled out of an emptied selection', () => {
      useBlockStore.getState().toggleSelected('B')
      useBlockStore.getState().toggleSelected('B')
      expect(useBlockStore.getState().selectedBlockIds).toEqual([])
      expect(cursor()).toBe('B')
      useBlockStore.getState().toggleSelected(cursor() as string)
      expect(useBlockStore.getState().selectedBlockIds).toEqual(['B'])
    })

    it('Shift+Arrow ranges from a moved cursor, replacing the selection', () => {
      useBlockStore.getState().setSelected(['A'])
      useBlockStore.getState().moveCursor('down', visible)
      useBlockStore.getState().moveCursor('down', visible) // cursor C
      useBlockStore.getState().extendSelection('down', visible)
      expect(useBlockStore.getState().selectedBlockIds).toEqual(['C', 'D'])
      expect(cursor()).toBe('D')
    })

    it('Shift+Click ranges from the cursor when no range is in progress', () => {
      useBlockStore.getState().toggleSelected('A')
      useBlockStore.getState().toggleSelected('C')
      useBlockStore.getState().toggleSelected('C') // ['A'], cursor C
      useBlockStore.getState().rangeSelect('D', visible)
      expect(useBlockStore.getState().selectedBlockIds).toEqual(['C', 'D'])
    })

    it('clearSelected and setFocused drop the cursor', () => {
      useBlockStore.getState().toggleSelected('B')
      useBlockStore.getState().clearSelected()
      expect(cursor()).toBeNull()
      useBlockStore.getState().toggleSelected('B')
      useBlockStore.getState().setFocused('B')
      expect(cursor()).toBeNull()
    })

    it('selectAll keeps the cursor where it was, else lands on the first block', () => {
      const all = selectAllScoped(['A', 'B', 'C', 'D'])
      useBlockStore.getState().setSelected(['B'])
      useBlockStore.getState().selectAll(all)
      expect(useBlockStore.getState().selectedBlockIds).toEqual(['A', 'B', 'C', 'D'])
      expect(cursor()).toBe('B')

      useBlockStore.getState().setSelected(['ELSEWHERE'])
      useBlockStore.getState().selectAll(all)
      expect(cursor()).toBe('A')

      useBlockStore.getState().clearSelected()
      useBlockStore.getState().selectAll(all)
      expect(cursor()).toBe('A')
    })

    it('announces each change of the selection count once, the first and the clear included', () => {
      const { toggleSelected, moveCursor, clearSelected, setFocused } = useBlockStore.getState()
      vi.mocked(announce).mockClear()

      toggleSelected('A')
      toggleSelected('B')
      moveCursor('down', visible)
      clearSelected()
      setFocused('A')

      expect(vi.mocked(announce).mock.calls).toEqual([
        [t('announce.blocksSelected', { count: 1 })],
        [t('announce.blocksSelected', { count: 2 })],
        [t('announce.selectionCleared')],
      ])
      expect(t('announce.blocksSelected', { count: 1 })).toBe('1 block selected')
      expect(t('announce.blocksSelected', { count: 2 })).toBe('2 blocks selected')
    })
  })
})

describe('selectIsPicking', () => {
  const picking = () => selectIsPicking(useBlockStore.getState())

  it('is off for the block Escape selects, and on from the first pick to the last', () => {
    const { setFocused, setSelected, toggleSelected } = useBlockStore.getState()
    setFocused(null)
    expect(picking()).toBe(false)
    setSelected(['A'])
    expect(picking()).toBe(false)
    toggleSelected('B')
    expect(picking()).toBe(true)
    toggleSelected('A')
    expect(picking()).toBe(true)
    toggleSelected('B')
    expect(picking()).toBe(false)
  })

  it('is on for several blocks however they were selected', () => {
    useBlockStore.getState().setSelected(['A', 'B'])
    expect(picking()).toBe(true)
  })
})
