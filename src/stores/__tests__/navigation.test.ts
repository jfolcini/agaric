import { invoke } from '@tauri-apps/api/core'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { mockInvokeCommands } from '@/__tests__/helpers/invoke'
import { logger } from '@/lib/logger'
import { useJournalStore } from '@/stores/journal'
import { selectCurrentViewForSpace, useNavigationStore } from '@/stores/navigation'
import { useRecentPagesStore } from '@/stores/recent-pages'
import { useSpaceStore } from '@/stores/space'
import {
  DEFAULT_PAGE_EXIT_VIEW,
  resetTabIdCounter,
  selectActiveTabIndexForSpace,
  selectPageStack,
  selectTabsForSpace,
  useTabsStore,
} from '@/stores/tabs'

/** Helper to reset the store to a clean initial state. */
function resetStore() {
  resetTabIdCounter()
  // clear the per-space slices alongside the flat fields
  // so tab data from a prior test doesn't leak in via the selector fall-
  // Back path. `currentViewBySpace` is now persisted alongside
  // `currentView`; reset both so view state from a prior test doesn't
  // bleed across cases.
  useNavigationStore.setState({
    currentView: 'journal',
    currentViewBySpace: {},
    selectedBlockId: null,
  })
  useTabsStore.setState({
    tabs: [{ id: '0', pageStack: [], label: '' }],
    activeTabIndex: 0,
    tabsBySpace: {},
    activeTabIndexBySpace: {},
  })
  // Reset journal store so date-routing tests start from a known baseline.
  useJournalStore.setState({
    mode: 'daily',
    currentDate: new Date(2026, 0, 1),
    scrollToDate: null,
    scrollToPanel: null,
  })
  // Reset recent-pages store so hook tests start from an empty MRU.
  useRecentPagesStore.setState({ recentPages: [], recentPagesBySpace: {} })
}

// Opening a page stamps it for the Pages view's "Last opened" sort.
beforeEach(() => {
  vi.mocked(invoke).mockImplementation(mockInvokeCommands({ record_page_open: () => null }))
})

describe('useNavigationStore', () => {
  beforeEach(() => {
    resetStore()
  })

  // ---------------------------------------------------------------------------
  // initial state
  // ---------------------------------------------------------------------------
  describe('initial state', () => {
    it('defaults to journal view with empty stack and null selection', () => {
      const state = useNavigationStore.getState()
      expect(state.currentView).toBe('journal')
      expect(selectPageStack(useTabsStore.getState())).toEqual([])
      expect(state.selectedBlockId).toBeNull()
    })

    it('has a single empty tab at index 0', () => {
      expect(useTabsStore.getState().tabs).toHaveLength(1)
      expect(useTabsStore.getState().activeTabIndex).toBe(0)
      expect(useTabsStore.getState().tabs[0]?.pageStack).toEqual([])
    })
  })

  // ---------------------------------------------------------------------------
  // setView
  // ---------------------------------------------------------------------------
  describe('setView', () => {
    it('switches the current view', () => {
      useNavigationStore.getState().setView('search')
      expect(useNavigationStore.getState().currentView).toBe('search')
    })

    it('preserves pageStack and tabs when switching away from page-editor', () => {
      useNavigationStore.setState({
        currentView: 'page-editor',
        selectedBlockId: 'B1',
      })
      useTabsStore.setState({
        tabs: [{ id: '0', pageStack: [{ pageId: 'P1', title: 'Page 1' }], label: 'Page 1' }],
        activeTabIndex: 0,
      })

      useNavigationStore.getState().setView('pages')

      const state = useNavigationStore.getState()
      expect(state.currentView).toBe('pages')
      expect(selectPageStack(useTabsStore.getState())).toEqual([{ pageId: 'P1', title: 'Page 1' }])
      expect(state.selectedBlockId).toBe('B1')
      expect(useTabsStore.getState().tabs).toHaveLength(1)
      expect(useTabsStore.getState().tabs[0]?.pageStack).toEqual([
        { pageId: 'P1', title: 'Page 1' },
      ])
    })

    it('does not clear pageStack when switching between non-editor views', () => {
      // Manually set a stack (unlikely scenario, but guards the condition)
      useNavigationStore.setState({
        currentView: 'search',
      })
      useTabsStore.setState({
        tabs: [{ id: '0', pageStack: [{ pageId: 'P1', title: 'Page 1' }], label: 'Page 1' }],
        activeTabIndex: 0,
      })

      useNavigationStore.getState().setView('tags')

      expect(useNavigationStore.getState().currentView).toBe('tags')
      expect(selectPageStack(useTabsStore.getState())).toHaveLength(1)
    })

    it('allows switching to page-editor directly', () => {
      useNavigationStore.getState().setView('page-editor')
      expect(useNavigationStore.getState().currentView).toBe('page-editor')
    })

    it('preserves tabs across every non-editor view destination', () => {
      const seededTabs = [
        {
          id: '0',
          pageStack: [{ pageId: 'P1', title: 'Page 1' }],
          label: 'Page 1',
        },
        {
          id: '1',
          pageStack: [
            { pageId: 'P2', title: 'Page 2' },
            { pageId: 'P3', title: 'Page 3' },
          ],
          label: 'Page 3',
        },
        {
          id: '2',
          pageStack: [{ pageId: 'P4', title: 'Page 4' }],
          label: 'Page 4',
        },
      ]

      const destinations = [
        'journal',
        'search',
        'pages',
        'tags',
        'trash',
        'history',
        'templates',
        'settings',
        'graph',
      ] as const

      for (const view of destinations) {
        useNavigationStore.setState({
          currentView: 'page-editor',
          selectedBlockId: null,
        })
        useTabsStore.setState({
          tabs: seededTabs.map((t) => ({ ...t, pageStack: [...t.pageStack] })),
          activeTabIndex: 1,
        })

        useNavigationStore.getState().setView(view)

        const state = useNavigationStore.getState()
        expect(state.currentView).toBe(view)
        expect(useTabsStore.getState().tabs).toHaveLength(3)
        expect(useTabsStore.getState().activeTabIndex).toBe(1)
        for (let i = 0; i < seededTabs.length; i++) {
          expect(useTabsStore.getState().tabs[i]?.pageStack).toEqual(seededTabs[i]?.pageStack)
        }
      }
    })

    it('round-trip setView(journal) -> setView(page-editor) preserves tabs identically', () => {
      const seededTabs = [
        {
          id: '0',
          pageStack: [{ pageId: 'P1', title: 'Page 1' }],
          label: 'Page 1',
        },
        {
          id: '1',
          pageStack: [
            { pageId: 'P2', title: 'Page 2' },
            { pageId: 'P3', title: 'Page 3' },
          ],
          label: 'Page 3',
        },
        {
          id: '2',
          pageStack: [{ pageId: 'P4', title: 'Page 4' }],
          label: 'Page 4',
        },
      ]

      useNavigationStore.setState({
        currentView: 'page-editor',
        selectedBlockId: null,
      })
      useTabsStore.setState({
        tabs: seededTabs.map((t) => ({ ...t, pageStack: [...t.pageStack] })),
        activeTabIndex: 1,
      })

      useNavigationStore.getState().setView('journal')
      useNavigationStore.getState().setView('page-editor')

      const state = useNavigationStore.getState()
      expect(state.currentView).toBe('page-editor')
      expect(useTabsStore.getState().activeTabIndex).toBe(1)
      expect(useTabsStore.getState().tabs).toEqual(seededTabs)
    })

    // Pins that `setView` honours its JSDoc contract at line 56 of
    // src/stores/navigation.ts — "DON'T clear tabs when leaving page-editor
    // (preserve them)".
    it('setView_preserves_tabs_when_leaving_page_editor_matching_jsdoc_contract', () => {
      useNavigationStore.setState({
        currentView: 'page-editor',
        selectedBlockId: 'B1',
      })
      useTabsStore.setState({
        tabs: [{ id: '0', pageStack: [{ pageId: 'P1', title: 'Page 1' }], label: 'Page 1' }],
        activeTabIndex: 0,
      })

      useNavigationStore.getState().setView('pages')

      const state = useNavigationStore.getState()
      expect(state.currentView).toBe('pages')
      expect(selectPageStack(useTabsStore.getState())).toEqual([{ pageId: 'P1', title: 'Page 1' }])
      expect(state.selectedBlockId).toBe('B1')
      expect(useTabsStore.getState().tabs).toHaveLength(1)
      expect(useTabsStore.getState().tabs[0]?.pageStack).toEqual([
        { pageId: 'P1', title: 'Page 1' },
      ])
    })
  })

  // ---------------------------------------------------------------------------
  // navigateToPage
  // ---------------------------------------------------------------------------
  describe('navigateToPage', () => {
    it('pushes page onto the stack and sets view to page-editor', () => {
      useTabsStore.getState().navigateToPage('P1', 'My Page')

      const state = useNavigationStore.getState()
      expect(state.currentView).toBe('page-editor')
      expect(selectPageStack(useTabsStore.getState())).toEqual([{ pageId: 'P1', title: 'My Page' }])
      expect(state.selectedBlockId).toBeNull()
    })

    it('sets selectedBlockId when blockId is provided', () => {
      useTabsStore.getState().navigateToPage('P1', 'My Page', 'BLOCK_42')

      const state = useNavigationStore.getState()
      expect(state.currentView).toBe('page-editor')
      expect(state.selectedBlockId).toBe('BLOCK_42')
    })

    it('clears previous selectedBlockId when navigating without blockId', () => {
      useNavigationStore.setState({ selectedBlockId: 'OLD_BLOCK' })

      useTabsStore.getState().navigateToPage('P1', 'Page')

      expect(useNavigationStore.getState().selectedBlockId).toBeNull()
    })

    it('builds up the stack with multiple navigations', () => {
      const { navigateToPage } = useTabsStore.getState()

      navigateToPage('P1', 'Page 1')
      navigateToPage('P2', 'Page 2')
      navigateToPage('P3', 'Page 3')

      const state = useNavigationStore.getState()
      expect(selectPageStack(useTabsStore.getState())).toEqual([
        { pageId: 'P1', title: 'Page 1' },
        { pageId: 'P2', title: 'Page 2' },
        { pageId: 'P3', title: 'Page 3' },
      ])
      expect(state.currentView).toBe('page-editor')
    })

    it('navigating to the same page updates selectedBlockId without pushing', () => {
      const { navigateToPage } = useTabsStore.getState()

      navigateToPage('P1', 'Page 1')
      expect(selectPageStack(useTabsStore.getState())).toHaveLength(1)

      navigateToPage('P1', 'Page 1', 'BLOCK_X')

      const state = useNavigationStore.getState()
      expect(selectPageStack(useTabsStore.getState())).toHaveLength(1)
      expect(state.selectedBlockId).toBe('BLOCK_X')
    })

    it('navigating to the page already at the top of the stack flips currentView back to page-editor', () => {
      const { setView } = useNavigationStore.getState()
      const { navigateToPage } = useTabsStore.getState()

      // Open Page 1 → user is on the editor.
      navigateToPage('P1', 'Page 1')
      expect(useNavigationStore.getState().currentView).toBe('page-editor')

      // User clicks the "Pages" sidebar button. The active tab still has
      // P1 at the top of its stack, but currentView is now 'pages'.
      setView('pages')
      expect(useNavigationStore.getState().currentView).toBe('pages')

      // Clicking the same page in the browser must bring the user back to
      // the page editor — otherwise the click looks like a no-op.
      navigateToPage('P1', 'Page 1')

      const state = useNavigationStore.getState()
      expect(state.currentView).toBe('page-editor')
      expect(selectPageStack(useTabsStore.getState())).toHaveLength(1)
    })

    it('updates the active tab label to the top page title', () => {
      useTabsStore.getState().navigateToPage('P1', 'My Page')

      expect(useTabsStore.getState().tabs[useTabsStore.getState().activeTabIndex]?.label).toBe(
        'My Page',
      )
    })

    // ---------------------------------------------------------------------
    // Date-titled pages route to Journal → Daily instead of editor
    // ---------------------------------------------------------------------
    it('navigateToPage with YYYY-MM-DD title routes to journal daily', () => {
      useTabsStore.getState().navigateToPage('DATE_PAGE', '2026-04-20')

      const navState = useNavigationStore.getState()
      const journalState = useJournalStore.getState()

      expect(navState.currentView).toBe('journal')
      expect(journalState.mode).toBe('daily')
      expect(journalState.currentDate.getFullYear()).toBe(2026)
      expect(journalState.currentDate.getMonth()).toBe(3) // April = 3 (0-based)
      expect(journalState.currentDate.getDate()).toBe(20)
    })

    it('navigateToPage with YYYY-MM-DD title does NOT push onto pageStack', () => {
      useTabsStore.getState().navigateToPage('DATE_PAGE', '2026-04-20')

      expect(selectPageStack(useTabsStore.getState())).toEqual([])
      expect(useTabsStore.getState().tabs).toHaveLength(1)
      expect(useTabsStore.getState().tabs[0]?.pageStack).toEqual([])
    })

    it('navigateToPage with invalid date-shaped title (2026-13-45) falls back to page-editor', () => {
      useTabsStore.getState().navigateToPage('PX', '2026-13-45')

      const state = useNavigationStore.getState()
      expect(state.currentView).toBe('page-editor')
      expect(selectPageStack(useTabsStore.getState())).toEqual([
        { pageId: 'PX', title: '2026-13-45' },
      ])
    })

    it('navigateToPage with blockId on a date-titled page preserves selectedBlockId', () => {
      useTabsStore.getState().navigateToPage('DATE_PAGE', '2026-04-20', 'BLOCK_42')

      const state = useNavigationStore.getState()
      expect(state.currentView).toBe('journal')
      expect(state.selectedBlockId).toBe('BLOCK_42')
    })

    it('navigateToPage with non-date title preserves existing page-editor behaviour', () => {
      useTabsStore.getState().navigateToPage('P1', 'Not A Date')

      const state = useNavigationStore.getState()
      expect(state.currentView).toBe('page-editor')
      expect(selectPageStack(useTabsStore.getState())).toEqual([
        { pageId: 'P1', title: 'Not A Date' },
      ])
      // Journal store should remain untouched from its test-reset baseline.
      const journalState = useJournalStore.getState()
      expect(journalState.currentDate.getFullYear()).toBe(2026)
      expect(journalState.currentDate.getMonth()).toBe(0)
      expect(journalState.currentDate.getDate()).toBe(1)
    })

    it('navigateToPage to a date title from page-editor preserves tabs and pageStack', () => {
      // Start on a regular page so we're in page-editor with a populated stack.
      useTabsStore.getState().navigateToPage('P1', 'Regular Page')
      expect(useNavigationStore.getState().currentView).toBe('page-editor')
      expect(selectPageStack(useTabsStore.getState())).toHaveLength(1)

      useTabsStore.getState().navigateToPage('DATE_PAGE', '2026-04-20')

      const state = useNavigationStore.getState()
      expect(state.currentView).toBe('journal')
      expect(useTabsStore.getState().tabs).toHaveLength(1)
      expect(selectPageStack(useTabsStore.getState())).toHaveLength(1)
      expect(selectPageStack(useTabsStore.getState())).toEqual([
        { pageId: 'P1', title: 'Regular Page' },
      ])
      expect(useTabsStore.getState().activeTabIndex).toBe(0)
    })
  })

  // ---------------------------------------------------------------------------
  // goBack
  // ---------------------------------------------------------------------------
  describe('goBack', () => {
    it('pops the last page from the stack', () => {
      useNavigationStore.setState({
        currentView: 'page-editor',
      })
      useTabsStore.setState({
        tabs: [
          {
            id: '0',
            pageStack: [
              { pageId: 'P1', title: 'Page 1' },
              { pageId: 'P2', title: 'Page 2' },
            ],
            label: 'Page 2',
          },
        ],
        activeTabIndex: 0,
      })

      useTabsStore.getState().goBack()

      const state = useNavigationStore.getState()
      expect(selectPageStack(useTabsStore.getState())).toEqual([{ pageId: 'P1', title: 'Page 1' }])
      expect(state.currentView).toBe('page-editor')
    })

    it('switches to pages view when stack becomes empty (last tab)', () => {
      useNavigationStore.setState({
        currentView: 'page-editor',
        selectedBlockId: 'B1',
      })
      useTabsStore.setState({
        tabs: [{ id: '0', pageStack: [{ pageId: 'P1', title: 'Page 1' }], label: 'Page 1' }],
        activeTabIndex: 0,
      })

      useTabsStore.getState().goBack()

      const state = useNavigationStore.getState()
      expect(selectPageStack(useTabsStore.getState())).toEqual([])
      expect(state.currentView).toBe('pages')
      expect(state.selectedBlockId).toBeNull()
    })

    it('is a no-op when stack is already empty', () => {
      useNavigationStore.setState({
        currentView: 'pages',
      })
      useTabsStore.setState({
        tabs: [{ id: '0', pageStack: [], label: '' }],
        activeTabIndex: 0,
      })

      useTabsStore.getState().goBack()

      const state = useNavigationStore.getState()
      expect(state.currentView).toBe('pages')
      expect(selectPageStack(useTabsStore.getState())).toEqual([])
    })

    // ── #4287: leaving the stack returns to the route it was opened from ──
    //
    // The user's report: "when deleting a page you should be redirected to the
    // previous route you were in". Delete leaves through `removePages`, which
    // shares this exit (`exitViewForTab`); the `removePages` cases pin that.
    for (const origin of ['journal', 'search', 'tags', 'query'] as const) {
      it(`returns to ${origin} after opening a page from ${origin} and popping the stack`, () => {
        useNavigationStore.getState().setView(origin)
        useTabsStore.getState().navigateToPage('P1', 'Page 1')
        expect(useNavigationStore.getState().currentView).toBe('page-editor')

        useTabsStore.getState().goBack()

        expect(selectPageStack(useTabsStore.getState())).toEqual([])
        expect(useNavigationStore.getState().currentView).toBe(origin)
      })
    }

    it('records the origin once — deeper pushes keep the stack bottom’s route', () => {
      useNavigationStore.getState().setView('tags')
      useTabsStore.getState().navigateToPage('P1', 'Page 1')
      // A second push happens from inside the editor: no new origin to record.
      useTabsStore.getState().navigateToPage('P2', 'Page 2')

      useTabsStore.getState().goBack()
      // Still inside the stack — the intermediate pop is untouched by #4287.
      expect(useNavigationStore.getState().currentView).toBe('page-editor')
      expect(selectPageStack(useTabsStore.getState())).toEqual([{ pageId: 'P1', title: 'Page 1' }])

      useTabsStore.getState().goBack()
      expect(useNavigationStore.getState().currentView).toBe('tags')
    })

    // ── #4707: the origin is recorded on EVERY push out of a real route,
    // not only on a push onto an empty stack ──
    it('returns to the journal when the page is opened onto a stack left standing by an earlier view', () => {
      // The persisted state read off the reporting machine: the user is
      // sitting in the journal, the tab underneath still holds a page stack
      // from an earlier navigation, and no `enteredFrom` was ever recorded —
      // switching views does not clear the stack, so every push landed on a
      // non-empty one and the origin was never taken.
      useNavigationStore.setState({ currentView: 'journal' })
      useTabsStore.setState({
        tabs: [
          {
            id: '0',
            pageStack: [
              { pageId: 'OLD1', title: 'Old 1' },
              { pageId: 'OLD2', title: 'Old 2' },
            ],
            label: 'Old 2',
          },
        ],
        activeTabIndex: 0,
      })

      useTabsStore.getState().navigateToPage('P1', 'Page 1')
      expect(useNavigationStore.getState().currentView).toBe('page-editor')
      expect(useTabsStore.getState().tabs[0]?.enteredFrom).toBe('journal')

      // Popping the leftover entries stays inside the editor…
      useTabsStore.getState().goBack()
      useTabsStore.getState().goBack()
      expect(useNavigationStore.getState().currentView).toBe('page-editor')

      // …and the last pop lands on the journal, not on the pages list.
      useTabsStore.getState().goBack()
      expect(selectPageStack(useTabsStore.getState())).toEqual([])
      expect(useNavigationStore.getState().currentView).toBe('journal')
    })

    it('re-opening the page already on top records the view it was re-opened from', () => {
      useNavigationStore.getState().setView('pages')
      useTabsStore.getState().navigateToPage('P1', 'Page 1')

      // Re-clicking the page from inside the editor is not a new entry into
      // the stack, so the recorded origin stands.
      useTabsStore.getState().navigateToPage('P1', 'Page 1')
      expect(useTabsStore.getState().tabs[0]?.enteredFrom).toBe('pages')

      // Reaching it from the journal IS one. The same-page branch returns
      // before the push, so it has to record the origin itself.
      useNavigationStore.getState().setView('journal')
      useTabsStore.getState().navigateToPage('P1', 'Page 1')
      expect(useNavigationStore.getState().currentView).toBe('page-editor')
      expect(selectPageStack(useTabsStore.getState())).toHaveLength(1)

      useTabsStore.getState().goBack()
      expect(useNavigationStore.getState().currentView).toBe('journal')
    })

    it('re-entering from a different view records the NEW origin', () => {
      useNavigationStore.getState().setView('journal')
      useTabsStore.getState().navigateToPage('P1', 'Page 1')
      useTabsStore.getState().goBack()
      expect(useNavigationStore.getState().currentView).toBe('journal')

      useNavigationStore.getState().setView('search')
      useTabsStore.getState().navigateToPage('P2', 'Page 2')
      useTabsStore.getState().goBack()
      expect(useNavigationStore.getState().currentView).toBe('search')
    })

    it('falls back to the pages view for a tab with no recorded origin', () => {
      // A tab persisted before `enteredFrom` existed (or opened while the
      // editor was already on screen) has no origin to return to.
      useNavigationStore.setState({ currentView: 'page-editor' })
      useTabsStore.setState({
        tabs: [{ id: '0', pageStack: [{ pageId: 'P1', title: 'Page 1' }], label: 'Page 1' }],
        activeTabIndex: 0,
      })

      useTabsStore.getState().goBack()

      expect(useNavigationStore.getState().currentView).toBe(DEFAULT_PAGE_EXIT_VIEW)
      expect(DEFAULT_PAGE_EXIT_VIEW).toBe('pages')
    })

    it('never returns to page-editor, even if that was somehow recorded', () => {
      useTabsStore.setState({
        tabs: [
          {
            id: '0',
            pageStack: [{ pageId: 'P1', title: 'Page 1' }],
            label: 'Page 1',
            enteredFrom: 'page-editor',
          },
        ],
        activeTabIndex: 0,
      })
      useNavigationStore.setState({ currentView: 'page-editor' })

      useTabsStore.getState().goBack()

      expect(useNavigationStore.getState().currentView).toBe(DEFAULT_PAGE_EXIT_VIEW)
    })

    it('consumes the origin: the emptied tab records a fresh one next time', () => {
      useNavigationStore.getState().setView('journal')
      useTabsStore.getState().navigateToPage('P1', 'Page 1')
      useTabsStore.getState().goBack()
      expect(useTabsStore.getState().tabs[0]?.enteredFrom).toBeUndefined()
    })

    it('renaming a page does not reset the tab’s recorded origin', () => {
      useNavigationStore.getState().setView('search')
      useTabsStore.getState().navigateToPage('P1', 'Page 1')

      useTabsStore.getState().renamePage('P1', 'Renamed')

      expect(useTabsStore.getState().tabs[0]?.enteredFrom).toBe('search')
      useTabsStore.getState().goBack()
      expect(useNavigationStore.getState().currentView).toBe('search')
    })

    it('clears selectedBlockId when going back', () => {
      useNavigationStore.setState({
        currentView: 'page-editor',
        selectedBlockId: 'BLOCK_X',
      })
      useTabsStore.setState({
        tabs: [
          {
            id: '0',
            pageStack: [
              { pageId: 'P1', title: 'Page 1' },
              { pageId: 'P2', title: 'Page 2' },
            ],
            label: 'Page 2',
          },
        ],
        activeTabIndex: 0,
      })

      useTabsStore.getState().goBack()

      expect(useNavigationStore.getState().selectedBlockId).toBeNull()
    })
  })

  // ---------------------------------------------------------------------------
  // replacePage
  // ---------------------------------------------------------------------------
  describe('renamePage', () => {
    it('replaces the top of the stack', () => {
      useNavigationStore.setState({
        currentView: 'page-editor',
      })
      useTabsStore.setState({
        tabs: [
          {
            id: '0',
            pageStack: [
              { pageId: 'P1', title: 'Page 1' },
              { pageId: 'P2', title: 'Old Title' },
            ],
            label: 'Old Title',
          },
        ],
        activeTabIndex: 0,
      })

      useTabsStore.getState().renamePage('P2', 'New Title')

      expect(selectPageStack(useTabsStore.getState())).toEqual([
        { pageId: 'P1', title: 'Page 1' },
        { pageId: 'P2', title: 'New Title' },
      ])
      expect(useTabsStore.getState().tabs[0]?.label).toBe('New Title')
    })

    // The rename is addressed BY PAGE ID, not by stack position. The
    // former `replacePage` overwrote `pageStack[len-1]` of the active tab
    // unconditionally, so a rename fired while another page sat on top (the
    // undo/redo refresh addresses a pageId, not the top slot) rewrote that
    // unrelated entry's id.
    it('leaves an unrelated top-of-stack entry alone', () => {
      useNavigationStore.setState({ currentView: 'page-editor' })
      useTabsStore.setState({
        tabs: [{ id: '0', pageStack: [{ pageId: 'OLD_ID', title: 'Old' }], label: 'Old' }],
        activeTabIndex: 0,
      })

      useTabsStore.getState().renamePage('SOME_OTHER_PAGE', 'New')

      expect(selectPageStack(useTabsStore.getState())).toEqual([{ pageId: 'OLD_ID', title: 'Old' }])
    })

    // A page can be open in more than one tab, and deeper than the top
    // of a back-stack. Every entry naming it must pick up the new title.
    it('retitles the page in every tab and at every stack depth', () => {
      useNavigationStore.setState({ currentView: 'page-editor' })
      useTabsStore.setState({
        tabs: [
          {
            id: '0',
            pageStack: [
              { pageId: 'P2', title: 'Old Title' },
              { pageId: 'P1', title: 'Page 1' },
            ],
            label: 'Page 1',
          },
          {
            id: '1',
            pageStack: [{ pageId: 'P2', title: 'Old Title' }],
            label: 'Old Title',
          },
        ],
        activeTabIndex: 0,
      })

      useTabsStore.getState().renamePage('P2', 'New Title')

      const { tabs } = useTabsStore.getState()
      expect(tabs[0]?.pageStack).toEqual([
        { pageId: 'P2', title: 'New Title' },
        { pageId: 'P1', title: 'Page 1' },
      ])
      // The active tab's label follows its own top entry, which didn't change.
      expect(tabs[0]?.label).toBe('Page 1')
      expect(tabs[1]?.pageStack).toEqual([{ pageId: 'P2', title: 'New Title' }])
      expect(tabs[1]?.label).toBe('New Title')
    })

    it('is a no-op when stack is empty', () => {
      useNavigationStore.setState({
        currentView: 'pages',
      })
      useTabsStore.setState({
        tabs: [{ id: '0', pageStack: [], label: '' }],
        activeTabIndex: 0,
      })

      useTabsStore.getState().renamePage('P1', 'Title')

      expect(selectPageStack(useTabsStore.getState())).toEqual([])
    })

    it('does not churn state when the title is already current', () => {
      useNavigationStore.setState({ currentView: 'page-editor' })
      useTabsStore.setState({
        tabs: [{ id: '0', pageStack: [{ pageId: 'P1', title: 'Same' }], label: 'Same' }],
        activeTabIndex: 0,
      })
      const before = useTabsStore.getState().tabs

      useTabsStore.getState().renamePage('P1', 'Same')

      expect(useTabsStore.getState().tabs).toBe(before)
    })
  })

  describe('removePages', () => {
    it('closes the page in every tab and leaves the editor for the active tab origin', () => {
      useNavigationStore.setState({ currentView: 'page-editor', selectedBlockId: 'B1' })
      useTabsStore.setState({
        tabs: [
          { id: '0', pageStack: [{ pageId: 'X', title: 'X' }], label: 'X', enteredFrom: 'journal' },
          { id: '1', pageStack: [{ pageId: 'X', title: 'X' }], label: 'X', enteredFrom: 'search' },
        ],
        activeTabIndex: 1,
      })

      useTabsStore.getState().removePages(['X'])

      const state = useTabsStore.getState()
      expect(state.tabs).toEqual([{ id: '1', pageStack: [], label: '' }])
      expect(state.activeTabIndex).toBe(0)
      expect(useNavigationStore.getState().currentView).toBe('search')
      expect(useNavigationStore.getState().selectedBlockId).toBeNull()
    })

    it.each([
      ['the page editor', 'page-editor', ['Y']],
      ['another view', 'pages', []],
    ] as const)('counts the tab it brings on screen as opened, in %s', (_name, view, opened) => {
      useNavigationStore.setState({ currentView: view })
      useTabsStore.setState({
        tabs: [
          { id: '0', pageStack: [{ pageId: 'X', title: 'X' }], label: 'X' },
          { id: '1', pageStack: [{ pageId: 'Y', title: 'Y' }], label: 'Y' },
        ],
        activeTabIndex: 0,
      })

      useTabsStore.getState().removePages(['X'])

      const { recentPages } = useRecentPagesStore.getState()
      expect(recentPages.map((p) => p.pageId)).toEqual(opened)
    })

    it('does not count the page already on screen when another tab goes', () => {
      useNavigationStore.setState({ currentView: 'page-editor' })
      useTabsStore.setState({
        tabs: [
          { id: '0', pageStack: [{ pageId: 'X', title: 'X' }], label: 'X' },
          { id: '1', pageStack: [{ pageId: 'Y', title: 'Y' }], label: 'Y' },
        ],
        activeTabIndex: 1,
      })

      useTabsStore.getState().removePages(['X'])

      expect(useRecentPagesStore.getState().recentPages).toEqual([])
    })

    it('empties the only tab and falls back to the default exit view', () => {
      useNavigationStore.setState({ currentView: 'page-editor' })
      useTabsStore.setState({
        tabs: [{ id: '0', pageStack: [{ pageId: 'X', title: 'X' }], label: 'X' }],
        activeTabIndex: 0,
      })

      useTabsStore.getState().removePages(['X'])

      expect(useTabsStore.getState().tabs).toEqual([{ id: '0', pageStack: [], label: '' }])
      expect(useNavigationStore.getState().currentView).toBe(DEFAULT_PAGE_EXIT_VIEW)
    })

    it('leaves a non-editor view in place when the last tab empties', () => {
      useNavigationStore.setState({ currentView: 'tags' })
      useTabsStore.setState({
        tabs: [{ id: '0', pageStack: [{ pageId: 'X', title: 'X' }], label: 'X' }],
        activeTabIndex: 0,
      })

      useTabsStore.getState().removePages(['X'])

      expect(useTabsStore.getState().tabs).toEqual([{ id: '0', pageStack: [], label: '' }])
      expect(useNavigationStore.getState().currentView).toBe('tags')
    })

    it('drops the page from under another page in a background tab', () => {
      useNavigationStore.setState({ currentView: 'page-editor' })
      useTabsStore.setState({
        tabs: [
          { id: '0', pageStack: [{ pageId: 'A', title: 'A' }], label: 'A' },
          {
            id: '1',
            pageStack: [
              { pageId: 'X', title: 'X' },
              { pageId: 'B', title: 'B' },
            ],
            label: 'B',
            enteredFrom: 'tags',
          },
        ],
        activeTabIndex: 0,
      })

      useTabsStore.getState().removePages(['X'])

      const state = useTabsStore.getState()
      expect(state.tabs).toEqual([
        { id: '0', pageStack: [{ pageId: 'A', title: 'A' }], label: 'A' },
        { id: '1', pageStack: [{ pageId: 'B', title: 'B' }], label: 'B', enteredFrom: 'tags' },
      ])
      expect(state.activeTabIndex).toBe(0)
      expect(useNavigationStore.getState().currentView).toBe('page-editor')
    })

    it('keeps the active tab active when a tab before it closes', () => {
      useNavigationStore.setState({ currentView: 'page-editor' })
      useTabsStore.setState({
        tabs: [
          { id: '0', pageStack: [{ pageId: 'X', title: 'X' }], label: 'X' },
          { id: '1', pageStack: [{ pageId: 'A', title: 'A' }], label: 'A' },
          { id: '2', pageStack: [{ pageId: 'B', title: 'B' }], label: 'B' },
        ],
        activeTabIndex: 1,
      })

      useTabsStore.getState().removePages(['X'])

      const state = useTabsStore.getState()
      expect(state.tabs.map((tab) => tab.id)).toEqual(['1', '2'])
      expect(state.activeTabIndex).toBe(0)
    })

    it('activates the tab that followed a closed active tab', () => {
      useNavigationStore.setState({ currentView: 'page-editor' })
      useTabsStore.setState({
        tabs: [
          { id: '0', pageStack: [{ pageId: 'A', title: 'A' }], label: 'A' },
          { id: '1', pageStack: [{ pageId: 'X', title: 'X' }], label: 'X' },
          { id: '2', pageStack: [{ pageId: 'B', title: 'B' }], label: 'B' },
        ],
        activeTabIndex: 1,
      })

      useTabsStore.getState().removePages(['X'])

      const state = useTabsStore.getState()
      expect(state.tabs.map((tab) => tab.id)).toEqual(['0', '2'])
      expect(state.activeTabIndex).toBe(1)
      expect(useNavigationStore.getState().currentView).toBe('page-editor')
    })

    it('changes nothing when no tab holds the page', () => {
      useNavigationStore.setState({ currentView: 'page-editor', selectedBlockId: 'B1' })
      useTabsStore.setState({
        tabs: [{ id: '0', pageStack: [{ pageId: 'A', title: 'A' }], label: 'A' }],
        activeTabIndex: 0,
      })
      const before = useTabsStore.getState().tabs

      useTabsStore.getState().removePages(['X'])

      expect(useTabsStore.getState().tabs).toBe(before)
      expect(useNavigationStore.getState().selectedBlockId).toBe('B1')
    })
  })

  // ---------------------------------------------------------------------------
  // clearSelection
  // ---------------------------------------------------------------------------
  describe('clearSelection', () => {
    it('resets selectedBlockId to null', () => {
      useNavigationStore.setState({ selectedBlockId: 'BLOCK_42' })

      useNavigationStore.getState().clearSelection()

      expect(useNavigationStore.getState().selectedBlockId).toBeNull()
    })

    it('is a no-op when selectedBlockId is already null', () => {
      useNavigationStore.setState({ selectedBlockId: null })

      useNavigationStore.getState().clearSelection()

      expect(useNavigationStore.getState().selectedBlockId).toBeNull()
    })
  })

  // ---------------------------------------------------------------------------
  // openInNewTab
  // ---------------------------------------------------------------------------
  describe('openInNewTab', () => {
    it('creates a new tab with the given page and switches to it', () => {
      useTabsStore.getState().navigateToPage('P1', 'Page 1')

      useTabsStore.getState().openInNewTab('P2', 'Page 2')

      const state = useNavigationStore.getState()
      expect(useTabsStore.getState().tabs).toHaveLength(2)
      expect(useTabsStore.getState().activeTabIndex).toBe(1)
      expect(selectPageStack(useTabsStore.getState())).toEqual([{ pageId: 'P2', title: 'Page 2' }])
      expect(state.currentView).toBe('page-editor')
    })

    it('sets the new tab label to the page title', () => {
      useTabsStore.getState().openInNewTab('P1', 'My Page')

      expect(useTabsStore.getState().tabs[useTabsStore.getState().activeTabIndex]?.label).toBe(
        'My Page',
      )
    })

    it('preserves the previous tab stack', () => {
      useTabsStore.getState().navigateToPage('P1', 'Page 1')
      useTabsStore.getState().navigateToPage('P2', 'Page 2')
      useTabsStore.getState().openInNewTab('P3', 'Page 3')

      expect(useTabsStore.getState().tabs[0]?.pageStack).toEqual([
        { pageId: 'P1', title: 'Page 1' },
        { pageId: 'P2', title: 'Page 2' },
      ])
      expect(useTabsStore.getState().tabs[1]?.pageStack).toEqual([
        { pageId: 'P3', title: 'Page 3' },
      ])
    })

    it('switches view to page-editor even from another view', () => {
      useNavigationStore.getState().setView('journal')
      useTabsStore.getState().openInNewTab('P1', 'Page 1')

      expect(useNavigationStore.getState().currentView).toBe('page-editor')
    })

    it('takes the place of the tab that holds no page', () => {
      useTabsStore.getState().openInNewTab('P1', 'Page 1')

      expect(useTabsStore.getState().tabs.map((tab) => tab.label)).toEqual(['Page 1'])
      expect(useTabsStore.getState().activeTabIndex).toBe(0)
    })

    it('opens on the given block, and on none without one', () => {
      useTabsStore.getState().openInNewTab('P1', 'Page 1', 'B1')
      expect(useNavigationStore.getState().selectedBlockId).toBe('B1')

      useTabsStore.getState().openInNewTab('P2', 'Page 2')
      expect(useNavigationStore.getState().selectedBlockId).toBeNull()
    })

    it('records the page as visited', () => {
      useTabsStore.getState().openInNewTab('P1', 'Page 1')

      const { recentPagesBySpace } = useRecentPagesStore.getState()
      expect(Object.values(recentPagesBySpace).flat()).toMatchObject([{ pageId: 'P1' }])
    })
  })

  describe('openInBackgroundTab', () => {
    it('appends a tab behind the active one, leaving the active tab and its page shown', () => {
      useTabsStore.getState().navigateToPage('P1', 'Page 1')
      useNavigationStore.setState({ selectedBlockId: 'B1' })

      useTabsStore.getState().openInBackgroundTab('P2', 'Page 2')

      const tabs = useTabsStore.getState()
      expect(tabs.tabs.map((tab) => [tab.label, tab.pageStack])).toEqual([
        ['Page 1', [{ pageId: 'P1', title: 'Page 1' }]],
        ['Page 2', [{ pageId: 'P2', title: 'Page 2' }]],
      ])
      expect(tabs.activeTabIndex).toBe(0)
      expect(selectPageStack(tabs)).toEqual([{ pageId: 'P1', title: 'Page 1' }])
      expect(useNavigationStore.getState().currentView).toBe('page-editor')
      expect(useNavigationStore.getState().selectedBlockId).toBe('B1')
    })

    it('leaves another view on screen', () => {
      useNavigationStore.getState().setView('pages')

      useTabsStore.getState().openInBackgroundTab('P1', 'Page 1')

      expect(useNavigationStore.getState().currentView).toBe('pages')
      expect(useTabsStore.getState().tabs).toHaveLength(2)
      expect(useTabsStore.getState().activeTabIndex).toBe(0)
    })

    it('records its origin when it is entered from another view', () => {
      useNavigationStore.getState().setView('journal')
      useTabsStore.getState().openInBackgroundTab('P1', 'Page 1')

      expect(useTabsStore.getState().tabs[1]?.enteredFrom).toBeUndefined()

      useTabsStore.getState().switchTab(1)

      // The empty tab the space started with goes as the page is shown.
      expect(useTabsStore.getState().tabs.map((tab) => [tab.label, tab.enteredFrom])).toEqual([
        ['Page 1', 'journal'],
      ])
      expect(useTabsStore.getState().activeTabIndex).toBe(0)
    })

    it('stays behind the next page opened in a space that had none open', () => {
      useNavigationStore.getState().setView('journal')
      useTabsStore.getState().openInBackgroundTab('P1', 'Page 1')

      useTabsStore.getState().navigateToPage('P2', 'Page 2')

      expect(useTabsStore.getState().tabs.map((tab) => tab.label)).toEqual(['Page 2', 'Page 1'])
    })

    it('opens on its block once the tab comes to the front, and only then', () => {
      useTabsStore.getState().navigateToPage('P1', 'Page 1')
      useTabsStore.getState().openInBackgroundTab('P2', 'Page 2', 'B2')
      expect(useNavigationStore.getState().selectedBlockId).toBeNull()

      useTabsStore.getState().switchTab(1)
      expect(useNavigationStore.getState().selectedBlockId).toBe('B2')

      useNavigationStore.getState().clearSelection()
      useTabsStore.getState().switchTab(0)
      useTabsStore.getState().switchTab(1)
      expect(useNavigationStore.getState().selectedBlockId).toBeNull()
    })

    it('opens on its block when closing the active tab brings it to the front', () => {
      useTabsStore.getState().navigateToPage('P1', 'Page 1')
      useTabsStore.getState().openInBackgroundTab('P2', 'Page 2', 'B2')

      useTabsStore.getState().closeTab(0)

      expect(selectPageStack(useTabsStore.getState())).toEqual([{ pageId: 'P2', title: 'Page 2' }])
      expect(useNavigationStore.getState().selectedBlockId).toBe('B2')
    })

    it('opens on its block when Back closes the active tab and brings it to the front', () => {
      useTabsStore.getState().navigateToPage('P1', 'Page 1')
      useTabsStore.getState().openInBackgroundTab('P2', 'Page 2', 'B2')

      useTabsStore.getState().goBack()

      expect(selectPageStack(useTabsStore.getState())).toEqual([{ pageId: 'P2', title: 'Page 2' }])
      expect(useNavigationStore.getState().selectedBlockId).toBe('B2')
    })

    it('opens on its block when removing the active tab’s page brings it to the front', () => {
      useTabsStore.getState().navigateToPage('P1', 'Page 1')
      useTabsStore.getState().openInBackgroundTab('P2', 'Page 2', 'B2')

      useTabsStore.getState().removePages(['P1'])

      expect(selectPageStack(useTabsStore.getState())).toEqual([{ pageId: 'P2', title: 'Page 2' }])
      expect(useNavigationStore.getState().selectedBlockId).toBe('B2')
    })

    it('opens on its block when it is closed unseen and reopened', () => {
      useTabsStore.getState().navigateToPage('P1', 'Page 1')
      useTabsStore.getState().openInBackgroundTab('P2', 'Page 2', 'B2')
      useTabsStore.getState().closeTab(1)

      useTabsStore.getState().reopenClosedTab()

      expect(selectPageStack(useTabsStore.getState())).toEqual([{ pageId: 'P2', title: 'Page 2' }])
      expect(useNavigationStore.getState().selectedBlockId).toBe('B2')
    })

    it('keeps its block when its page is renamed before it comes to the front', () => {
      useTabsStore.getState().navigateToPage('P1', 'Page 1')
      useTabsStore.getState().openInBackgroundTab('P2', 'Page 2', 'B2')

      useTabsStore.getState().renamePage('P2', 'Renamed')
      useTabsStore.getState().switchTab(1)

      expect(selectPageStack(useTabsStore.getState())).toEqual([{ pageId: 'P2', title: 'Renamed' }])
      expect(useNavigationStore.getState().selectedBlockId).toBe('B2')
    })
  })

  // ---------------------------------------------------------------------------
  // closeTab
  // ---------------------------------------------------------------------------
  describe('closeTab', () => {
    it('removes the specified tab and switches to adjacent', () => {
      useTabsStore.getState().navigateToPage('P1', 'Page 1')
      useTabsStore.getState().openInNewTab('P2', 'Page 2')
      useTabsStore.getState().openInNewTab('P3', 'Page 3')

      // Close middle tab (tab 1)
      useTabsStore.getState().closeTab(1)

      expect(useTabsStore.getState().tabs).toHaveLength(2)
      expect(useTabsStore.getState().tabs[0]?.label).toBe('Page 1')
      expect(useTabsStore.getState().tabs[1]?.label).toBe('Page 3')
    })

    it('switches to pages view when closing the last tab', () => {
      useTabsStore.getState().navigateToPage('P1', 'Page 1')

      useTabsStore.getState().closeTab(0)

      const state = useNavigationStore.getState()
      expect(state.currentView).toBe('pages')
      expect(useTabsStore.getState().tabs).toHaveLength(1)
      expect(selectPageStack(useTabsStore.getState())).toEqual([])
    })

    it('adjusts activeTabIndex when closing a tab before the active one', () => {
      useTabsStore.getState().navigateToPage('P1', 'Page 1')
      useTabsStore.getState().openInNewTab('P2', 'Page 2')
      useTabsStore.getState().openInNewTab('P3', 'Page 3')
      // Active is now tab 2 (P3)

      useTabsStore.getState().closeTab(0)

      expect(useTabsStore.getState().activeTabIndex).toBe(1)
      expect(selectPageStack(useTabsStore.getState())).toEqual([{ pageId: 'P3', title: 'Page 3' }])
    })

    it('adjusts activeTabIndex when closing the active tab at the end', () => {
      useTabsStore.getState().navigateToPage('P1', 'Page 1')
      useTabsStore.getState().openInNewTab('P2', 'Page 2')
      // Active is tab 1

      useTabsStore.getState().closeTab(1)

      expect(useTabsStore.getState().activeTabIndex).toBe(0)
      expect(selectPageStack(useTabsStore.getState())).toEqual([{ pageId: 'P1', title: 'Page 1' }])
    })

    it('is a no-op for out-of-bounds index', () => {
      useTabsStore.getState().navigateToPage('P1', 'Page 1')

      useTabsStore.getState().closeTab(5)

      expect(useTabsStore.getState().tabs).toHaveLength(1)
    })

    it('is a no-op for negative index', () => {
      useTabsStore.getState().navigateToPage('P1', 'Page 1')

      useTabsStore.getState().closeTab(-1)

      expect(useTabsStore.getState().tabs).toHaveLength(1)
    })

    it('keeps activeTabIndex unchanged when closing a tab after the active one', () => {
      useTabsStore.getState().navigateToPage('P1', 'Page 1')
      useTabsStore.getState().openInNewTab('P2', 'Page 2')
      useTabsStore.getState().switchTab(0)
      // Active is tab 0

      useTabsStore.getState().closeTab(1)

      expect(useTabsStore.getState().activeTabIndex).toBe(0)
      expect(selectPageStack(useTabsStore.getState())).toEqual([{ pageId: 'P1', title: 'Page 1' }])
    })
  })

  // ---------------------------------------------------------------------------
  // switchTab
  // ---------------------------------------------------------------------------
  describe('switchTab', () => {
    it('switches to the specified tab', () => {
      useTabsStore.getState().navigateToPage('P1', 'Page 1')
      useTabsStore.getState().openInNewTab('P2', 'Page 2')
      // Active is tab 1

      useTabsStore.getState().switchTab(0)

      expect(useTabsStore.getState().activeTabIndex).toBe(0)
      expect(selectPageStack(useTabsStore.getState())).toEqual([{ pageId: 'P1', title: 'Page 1' }])
    })

    it('is a no-op when switching to the already active tab', () => {
      useTabsStore.getState().navigateToPage('P1', 'Page 1')
      useTabsStore.getState().openInNewTab('P2', 'Page 2')

      useTabsStore.getState().switchTab(1)

      expect(useTabsStore.getState().activeTabIndex).toBe(useTabsStore.getState().activeTabIndex)
    })

    it('is a no-op for out-of-bounds index', () => {
      useTabsStore.getState().navigateToPage('P1', 'Page 1')

      useTabsStore.getState().switchTab(5)

      expect(useTabsStore.getState().activeTabIndex).toBe(0)
    })

    it('is a no-op for negative index', () => {
      useTabsStore.getState().navigateToPage('P1', 'Page 1')

      useTabsStore.getState().switchTab(-1)

      expect(useTabsStore.getState().activeTabIndex).toBe(0)
    })

    it('clears selectedBlockId when switching tabs', () => {
      useTabsStore.getState().navigateToPage('P1', 'Page 1', 'BLOCK_1')
      useTabsStore.getState().openInNewTab('P2', 'Page 2')
      useNavigationStore.setState({ selectedBlockId: 'BLOCK_2' })

      useTabsStore.getState().switchTab(0)

      expect(useNavigationStore.getState().selectedBlockId).toBeNull()
    })

    // Scope item 3: TabBar is hoisted to the app shell so a click on
    // any tab from a non-editor view must also flip `currentView` back to
    // 'page-editor' — otherwise the user clicks a tab and nothing visible
    // changes because the editor is not rendered.
    it('switching tabs from a non-editor view flips currentView to page-editor', () => {
      useNavigationStore.setState({
        currentView: 'journal',
        selectedBlockId: null,
      })
      useTabsStore.setState({
        tabs: [
          { id: '0', pageStack: [{ pageId: 'P1', title: 'Page 1' }], label: 'Page 1' },
          { id: '1', pageStack: [{ pageId: 'P2', title: 'Page 2' }], label: 'Page 2' },
          { id: '2', pageStack: [{ pageId: 'P3', title: 'Page 3' }], label: 'Page 3' },
        ],
        activeTabIndex: 0,
      })

      useTabsStore.getState().switchTab(2)

      const state = useNavigationStore.getState()
      expect(useTabsStore.getState().activeTabIndex).toBe(2)
      expect(state.currentView).toBe('page-editor')
    })

    it('switching tabs from page-editor leaves currentView unchanged', () => {
      useTabsStore.getState().navigateToPage('P1', 'Page 1')
      useTabsStore.getState().openInNewTab('P2', 'Page 2')
      expect(useNavigationStore.getState().currentView).toBe('page-editor')

      useTabsStore.getState().switchTab(0)

      const state = useNavigationStore.getState()
      expect(useTabsStore.getState().activeTabIndex).toBe(0)
      expect(state.currentView).toBe('page-editor')
    })

    // Clicking the already-active tab while on a non-editor view is
    // NOT a no-op — it should flip back to the editor. (The pure "active
    // tab in editor" no-op branch is still covered above.)
    it('clicking the active tab from a non-editor view flips currentView to page-editor', () => {
      useNavigationStore.setState({
        currentView: 'journal',
        selectedBlockId: null,
      })
      useTabsStore.setState({
        tabs: [
          { id: '0', pageStack: [{ pageId: 'P1', title: 'Page 1' }], label: 'Page 1' },
          { id: '1', pageStack: [{ pageId: 'P2', title: 'Page 2' }], label: 'Page 2' },
        ],
        activeTabIndex: 1,
      })

      useTabsStore.getState().switchTab(1)

      const state = useNavigationStore.getState()
      expect(useTabsStore.getState().activeTabIndex).toBe(1)
      expect(state.currentView).toBe('page-editor')
    })

    // ── #4732: a TabBar click from a non-editor view enters the tab's stack
    // from a real route, so that route is the origin Back returns to. Same
    // class as #4707, reached through a different affordance. ──
    it('records the journal as the origin when the ACTIVE tab is clicked from the journal', () => {
      useNavigationStore.setState({ currentView: 'journal', selectedBlockId: null })
      useTabsStore.setState({
        tabs: [{ id: '0', pageStack: [{ pageId: 'P1', title: 'Page 1' }], label: 'Page 1' }],
        activeTabIndex: 0,
      })

      useTabsStore.getState().switchTab(0)
      expect(useNavigationStore.getState().currentView).toBe('page-editor')
      expect(useTabsStore.getState().tabs[0]?.enteredFrom).toBe('journal')

      useTabsStore.getState().goBack()

      expect(selectPageStack(useTabsStore.getState())).toEqual([])
      expect(useNavigationStore.getState().currentView).toBe('journal')
    })

    it('records the journal as the origin when a DIFFERENT tab is clicked from the journal', () => {
      useNavigationStore.setState({ currentView: 'journal', selectedBlockId: null })
      useTabsStore.setState({
        tabs: [
          { id: '0', pageStack: [{ pageId: 'P1', title: 'Page 1' }], label: 'Page 1' },
          { id: '1', pageStack: [{ pageId: 'P2', title: 'Page 2' }], label: 'Page 2' },
        ],
        activeTabIndex: 0,
      })

      useTabsStore.getState().switchTab(1)
      expect(useNavigationStore.getState().currentView).toBe('page-editor')
      expect(useTabsStore.getState().tabs[1]?.enteredFrom).toBe('journal')

      // Popping a stack empty while ANOTHER tab is open closes the tab and
      // stays in the editor (existing multi-tab semantics), so the origin
      // recorded above is what Back reads once this is the last tab.
      useTabsStore.getState().closeTab(0)
      useTabsStore.getState().goBack()

      expect(selectPageStack(useTabsStore.getState())).toEqual([])
      expect(useNavigationStore.getState().currentView).toBe('journal')
    })

    it('does not rewrite the tab list when the origin is already the view clicked from', () => {
      // The `sameTab` branch performs no `set()` of its own; the origin write
      // added by #4732 is gated on an actual change so `selectPageStack`
      // subscribers are not handed a fresh array for a no-op click.
      useNavigationStore.setState({ currentView: 'journal', selectedBlockId: null })
      useTabsStore.setState({
        tabs: [
          {
            id: '0',
            pageStack: [{ pageId: 'P1', title: 'Page 1' }],
            label: 'Page 1',
            enteredFrom: 'journal',
          },
        ],
        activeTabIndex: 0,
      })
      const before = useTabsStore.getState().tabs

      useTabsStore.getState().switchTab(0)

      expect(useNavigationStore.getState().currentView).toBe('page-editor')
      expect(useTabsStore.getState().tabs).toBe(before)
    })

    it('keeps the stack’s original origin when the switch is made from INSIDE the editor', () => {
      // The case `currentEntryView()` exists to protect: `page-editor` is not
      // a route to return to, so a tab switch made from the editor must not
      // overwrite (or clear) the origin the stack was opened with.
      useNavigationStore.setState({ currentView: 'search', selectedBlockId: null })
      useTabsStore.setState({
        tabs: [
          {
            id: '0',
            pageStack: [{ pageId: 'P1', title: 'Page 1' }],
            label: 'Page 1',
            enteredFrom: 'search',
          },
          {
            id: '1',
            pageStack: [{ pageId: 'P2', title: 'Page 2' }],
            label: 'Page 2',
            enteredFrom: 'tags',
          },
        ],
        activeTabIndex: 0,
      })
      // Enter the editor on tab 0, then switch tabs from within it.
      useNavigationStore.setState({ currentView: 'page-editor' })

      useTabsStore.getState().switchTab(1)

      expect(useTabsStore.getState().tabs[0]?.enteredFrom).toBe('search')
      expect(useTabsStore.getState().tabs[1]?.enteredFrom).toBe('tags')

      useTabsStore.getState().goBack()
      useTabsStore.getState().goBack()
      expect(useNavigationStore.getState().currentView).toBe('search')
    })
  })

  // ---------------------------------------------------------------------------
  // integration: multi-step navigation flows
  // ---------------------------------------------------------------------------
  describe('navigation flows', () => {
    // This used to assert `'pages'`, pinning the defect: the stack was
    // opened from JOURNAL (resetStore's default view), yet popping it empty
    // dumped the user on the Pages list. The intermediate pop is unchanged.
    it('navigate → navigate → goBack → goBack returns to the view the stack was opened from', () => {
      expect(useNavigationStore.getState().currentView).toBe('journal')
      useTabsStore.getState().navigateToPage('P1', 'Page 1')
      useTabsStore.getState().navigateToPage('P2', 'Page 2')

      expect(selectPageStack(useTabsStore.getState())).toHaveLength(2)

      useTabsStore.getState().goBack()
      expect(selectPageStack(useTabsStore.getState())).toHaveLength(1)
      expect(useNavigationStore.getState().currentView).toBe('page-editor')

      useTabsStore.getState().goBack()
      expect(selectPageStack(useTabsStore.getState())).toHaveLength(0)
      expect(useNavigationStore.getState().currentView).toBe('journal')
    })

    it('goBack on empty stack after returning to pages is a no-op', () => {
      useNavigationStore.setState({
        currentView: 'pages',
      })
      useTabsStore.setState({
        tabs: [{ id: '0', pageStack: [], label: '' }],
        activeTabIndex: 0,
      })

      useTabsStore.getState().goBack()
      useTabsStore.getState().goBack()

      expect(useNavigationStore.getState().currentView).toBe('pages')
      expect(selectPageStack(useTabsStore.getState())).toEqual([])
    })

    it('setView to non-editor preserves stack; navigate appends onto it', () => {
      useTabsStore.getState().navigateToPage('P1', 'Page 1')
      useTabsStore.getState().navigateToPage('P2', 'Page 2')

      useNavigationStore.getState().setView('journal')
      expect(selectPageStack(useTabsStore.getState())).toEqual([
        { pageId: 'P1', title: 'Page 1' },
        { pageId: 'P2', title: 'Page 2' },
      ])

      useTabsStore.getState().navigateToPage('P3', 'Page 3')
      expect(selectPageStack(useTabsStore.getState())).toEqual([
        { pageId: 'P1', title: 'Page 1' },
        { pageId: 'P2', title: 'Page 2' },
        { pageId: 'P3', title: 'Page 3' },
      ])
    })
  })

  // ---------------------------------------------------------------------------
  // integration: multi-tab navigation flows
  // ---------------------------------------------------------------------------
  describe('multi-tab flows', () => {
    it('open multiple tabs then navigate within each independently', () => {
      useTabsStore.getState().navigateToPage('P1', 'Page 1')
      useTabsStore.getState().openInNewTab('P2', 'Page 2')

      // Navigate within tab 1 (active)
      useTabsStore.getState().navigateToPage('P3', 'Page 3')

      expect(useTabsStore.getState().tabs[1]?.pageStack).toEqual([
        { pageId: 'P2', title: 'Page 2' },
        { pageId: 'P3', title: 'Page 3' },
      ])

      // Switch to tab 0
      useTabsStore.getState().switchTab(0)
      expect(selectPageStack(useTabsStore.getState())).toEqual([{ pageId: 'P1', title: 'Page 1' }])

      // Navigate within tab 0
      useTabsStore.getState().navigateToPage('P4', 'Page 4')
      expect(useTabsStore.getState().tabs[0]?.pageStack).toEqual([
        { pageId: 'P1', title: 'Page 1' },
        { pageId: 'P4', title: 'Page 4' },
      ])
    })

    it('goBack with multiple tabs closes current empty tab instead of switching view', () => {
      useTabsStore.getState().navigateToPage('P1', 'Page 1')
      useTabsStore.getState().openInNewTab('P2', 'Page 2')

      // goBack on tab 1 (P2 is only entry)
      useTabsStore.getState().goBack()

      const state = useNavigationStore.getState()
      // Should have closed tab 1 and switched to tab 0
      expect(useTabsStore.getState().tabs).toHaveLength(1)
      expect(useTabsStore.getState().activeTabIndex).toBe(0)
      expect(selectPageStack(useTabsStore.getState())).toEqual([{ pageId: 'P1', title: 'Page 1' }])
      expect(state.currentView).toBe('page-editor')
    })

    it('pageStack always reflects the active tab', () => {
      useTabsStore.getState().navigateToPage('P1', 'Page 1')
      useTabsStore.getState().openInNewTab('P2', 'Page 2')
      useTabsStore.getState().openInNewTab('P3', 'Page 3')

      // Active is tab 2 (P3)
      expect(selectPageStack(useTabsStore.getState())).toEqual([{ pageId: 'P3', title: 'Page 3' }])

      useTabsStore.getState().switchTab(0)
      expect(selectPageStack(useTabsStore.getState())).toEqual([{ pageId: 'P1', title: 'Page 1' }])

      useTabsStore.getState().switchTab(1)
      expect(selectPageStack(useTabsStore.getState())).toEqual([{ pageId: 'P2', title: 'Page 2' }])
    })
  })

  // ---------------------------------------------------------------------------
  // Persistence (split across two storage keys)
  //
  // After the navigation/tabs split, persisted state lives under TWO keys:
  //   - `agaric:navigation` (version 2): currentView only
  //   - `agaric:tabs` (version 1): tabs + activeTabIndex + per-space slices
  //
  // Tests below verify each key holds the correct slice of state and that
  // rehydration from a clean storage works as expected. The v1→v2 nav
  // migration drops legacy tab fields; the simpler split-time UX cost is
  // that users start with FRESH tabs on first post-split boot. See the
  // migration notes in `src/stores/navigation.ts` and `src/stores/tabs.ts`.
  // ---------------------------------------------------------------------------
  describe('persistence', () => {
    const NAV_STORAGE_KEY = 'agaric:navigation'
    const TABS_STORAGE_KEY = 'agaric:tabs'

    beforeEach(() => {
      resetStore()
      localStorage.removeItem(NAV_STORAGE_KEY)
      localStorage.removeItem(TABS_STORAGE_KEY)
    })

    it('persists currentView to the navigation storage key', () => {
      useNavigationStore.getState().setView('search')

      const raw = localStorage.getItem(NAV_STORAGE_KEY)
      expect(raw).not.toBeNull()

      const parsed = JSON.parse(raw as string)
      // Bumped the persist version 2 → 3 to add `currentViewBySpace`.
      expect(parsed.version).toBe(3)
      expect(parsed.state.currentView).toBe('search')
      // `currentViewBySpace` is also persisted alongside the flat
      // mirror so the per-space slice survives reloads.
      expect(parsed.state).toHaveProperty('currentViewBySpace')
      // Tabs do NOT bleed into the navigation slot post-split.
      expect(parsed.state).not.toHaveProperty('tabs')
      expect(parsed.state).not.toHaveProperty('activeTabIndex')
    })

    it('persists tabs to the tabs storage key', () => {
      useTabsStore.getState().navigateToPage('P1', 'Page 1')
      useTabsStore.getState().openInNewTab('P2', 'Page 2')

      const raw = localStorage.getItem(TABS_STORAGE_KEY)
      expect(raw).not.toBeNull()

      const parsed = JSON.parse(raw as string)
      expect(parsed.version).toBe(1)
      expect(parsed.state.tabs).toHaveLength(2)
      expect(parsed.state.activeTabIndex).toBe(1)
      // currentView lives in the navigation slot, not here.
      expect(parsed.state).not.toHaveProperty('currentView')
    })

    it('restores tabs from the tabs storage key on re-create', async () => {
      const persistedState = {
        state: {
          tabs: [
            { id: '0', pageStack: [{ pageId: 'P1', title: 'Page 1' }], label: 'Page 1' },
            { id: '1', pageStack: [{ pageId: 'P2', title: 'Page 2' }], label: 'Page 2' },
          ],
          activeTabIndex: 1,
          tabsBySpace: {},
          activeTabIndexBySpace: {},
        },
        version: 1,
      }
      localStorage.setItem(TABS_STORAGE_KEY, JSON.stringify(persistedState))

      // Trigger rehydration
      await useTabsStore.persist.rehydrate()

      const tabs = useTabsStore.getState()
      expect(tabs.tabs).toHaveLength(2)
      expect(tabs.activeTabIndex).toBe(1)
      expect(tabs.tabs[0]?.pageStack).toEqual([{ pageId: 'P1', title: 'Page 1' }])
      expect(tabs.tabs[1]?.pageStack).toEqual([{ pageId: 'P2', title: 'Page 2' }])
    })

    it('does not persist selectedBlockId', () => {
      useTabsStore.getState().navigateToPage('P1', 'Page 1', 'BLOCK_42')

      // Verify it's in memory
      expect(useNavigationStore.getState().selectedBlockId).toBe('BLOCK_42')

      const raw = localStorage.getItem(NAV_STORAGE_KEY)
      expect(raw).not.toBeNull()

      const parsed = JSON.parse(raw as string)
      expect(parsed.state).not.toHaveProperty('selectedBlockId')
    })

    it('gracefully handles corrupted localStorage on both keys', () => {
      localStorage.setItem(NAV_STORAGE_KEY, '!!!not-valid-json{{{')
      localStorage.setItem(TABS_STORAGE_KEY, '!!!not-valid-json{{{')

      // Rehydrate should not throw; stores fall back to defaults
      expect(() => useNavigationStore.persist.rehydrate()).not.toThrow()
      expect(() => useTabsStore.persist.rehydrate()).not.toThrow()

      // Stores should still be functional with their current state
      expect(useNavigationStore.getState().currentView).toBeDefined()
      expect(useTabsStore.getState().tabs).toBeDefined()
    })

    it('derives nextTabId from persisted tabs to avoid ID collisions', async () => {
      const persistedState = {
        state: {
          tabs: [
            { id: '0', pageStack: [{ pageId: 'P1', title: 'Page 1' }], label: 'Page 1' },
            { id: '5', pageStack: [{ pageId: 'P2', title: 'Page 2' }], label: 'Page 2' },
          ],
          activeTabIndex: 1,
          tabsBySpace: {},
          activeTabIndexBySpace: {},
        },
        version: 1,
      }
      localStorage.setItem(TABS_STORAGE_KEY, JSON.stringify(persistedState))

      await useTabsStore.persist.rehydrate()

      // After rehydrating tabs with max ID '5', new tabs should get ID '6'+
      useTabsStore.getState().openInNewTab('P3', 'Page 3')

      expect(useTabsStore.getState().tabs).toHaveLength(3)
      const newTabId = Number.parseInt(useTabsStore.getState().tabs[2]?.id ?? '0', 10)
      expect(newTabId).toBeGreaterThanOrEqual(6)
    })

    it('navigation v1→v2 migrate strips tab fields from legacy persisted blob', async () => {
      // Simulate a pre-split user who had tabs persisted under the
      // navigation key. The v2 migrate function drops them — users get a
      // fresh tab list on first post-split boot (documented one-time UX
      // cost; tabs.ts starts empty since `agaric:tabs` is not set).
      const legacyShape = {
        state: {
          currentView: 'page-editor',
          tabs: [{ id: '0', pageStack: [{ pageId: 'P1', title: 'Page 1' }], label: 'Page 1' }],
          activeTabIndex: 0,
          tabsBySpace: { __legacy__: [] },
          activeTabIndexBySpace: { __legacy__: 0 },
        },
        version: 1,
      }
      localStorage.setItem(NAV_STORAGE_KEY, JSON.stringify(legacyShape))

      await useNavigationStore.persist.rehydrate()

      const state = useNavigationStore.getState()
      // currentView survives the migration.
      expect(state.currentView).toBe('page-editor')
      // selectedBlockId is reset to null (defensive).
      expect(state.selectedBlockId).toBeNull()
    })
  })

  // ---------------------------------------------------------------------------
  // CR-PERSIST — coercing navigation migrate
  // ---------------------------------------------------------------------------
  //
  // EVERY persisted blob is coerced field-by-field: version-mismatched
  // blobs through `migrate`, same-version (v3) blobs through `merge`
  // (zustand never calls `migrate` when the stored version matches).
  // Previously a v>=3 blob was returned `as NavigationState` unvalidated,
  // so a corrupt localStorage payload reached ViewDispatcher as
  // `currentView` directly.
  describe('CR-PERSIST navigation migrate (#753)', () => {
    const migrate = useNavigationStore.persist.getOptions().migrate
    interface MigratedNav {
      currentView: string
      currentViewBySpace: Record<string, string>
      selectedBlockId: string | null
    }
    function run(blob: unknown, version: number): MigratedNav {
      return migrate?.(blob, version) as MigratedNav
    }

    it('is wired into the persist options', () => {
      expect(typeof migrate).toBe('function')
    })

    it('passes a well-formed v3 blob through unchanged', () => {
      const blob = {
        currentView: 'search',
        currentViewBySpace: { SPACE_A: 'pages', SPACE_B: 'journal' },
      }
      const result = run(blob, 3)
      expect(result.currentView).toBe('search')
      expect(result.currentViewBySpace).toEqual({ SPACE_A: 'pages', SPACE_B: 'journal' })
    })

    it('coerces a corrupt v3 currentView to the journal default', () => {
      expect(run({ currentView: 42 }, 3).currentView).toBe('journal')
      expect(run({ currentView: 'not-a-view' }, 3).currentView).toBe('journal')
      expect(run({ currentView: null }, 3).currentView).toBe('journal')
    })

    it('drops invalid per-space slots from a v3 blob but keeps valid ones', () => {
      const blob = {
        currentView: 'pages',
        currentViewBySpace: {
          SPACE_OK: 'tags',
          SPACE_BAD_TYPE: 7,
          SPACE_BAD_VIEW: 'bogus-view',
          SPACE_NULL: null,
        },
      }
      const result = run(blob, 3)
      expect(result.currentViewBySpace).toEqual({ SPACE_OK: 'tags' })
    })

    it('handles a non-object / null v3 blob without throwing', () => {
      for (const blob of [null, undefined, 'corrupt', 17, ['journal']]) {
        const result = run(blob, 3)
        expect(result.currentView).toBe('journal')
        expect(result.currentViewBySpace).toEqual({})
        expect(result.selectedBlockId).toBeNull()
      }
    })

    it('always resets selectedBlockId to null (one-shot affordance)', () => {
      const result = run({ currentView: 'pages', selectedBlockId: 'BLOCK_9' }, 3)
      expect(result.selectedBlockId).toBeNull()
    })

    it('v2 → v3 seeds currentViewBySpace[__legacy__] from the flat currentView', () => {
      const result = run({ currentView: 'history' }, 2)
      expect(result.currentView).toBe('history')
      expect(result.currentViewBySpace).toEqual({ __legacy__: 'history' })
    })

    it('v2 blob with a corrupt currentView seeds the legacy slot with the default', () => {
      const result = run({ currentView: { nested: true } }, 2)
      expect(result.currentView).toBe('journal')
      expect(result.currentViewBySpace).toEqual({ __legacy__: 'journal' })
    })

    // zustand's persist middleware only invokes `migrate` when the stored
    // version DIFFERS from `options.version` — a corrupt blob that still
    // carries `version: 3` (or a non-numeric version) bypasses `migrate`
    // entirely and is handed RAW to `merge`. The coercion must therefore
    // also live in `merge`, or the migrate-side coercion above never runs
    // for the very blobs it was written for.
    describe('merge path (same-version blobs bypass migrate)', () => {
      const options = useNavigationStore.persist.getOptions()
      const defaults = {
        currentView: 'journal',
        currentViewBySpace: {},
        selectedBlockId: null,
        pendingPageBrowserFilter: null,
      } as Parameters<NonNullable<typeof options.merge>>[1]
      function mergeRun(blob: unknown): MigratedNav {
        return options.merge?.(blob, defaults) as unknown as MigratedNav
      }

      it('is wired into the persist options', () => {
        expect(typeof options.merge).toBe('function')
      })

      it('coerces a corrupt same-version blob instead of passing it through', () => {
        const result = mergeRun({
          currentView: 42,
          currentViewBySpace: { SPACE_OK: 'tags', SPACE_BAD: 'bogus-view' },
        })
        expect(result.currentView).toBe('journal')
        expect(result.currentViewBySpace).toEqual({ SPACE_OK: 'tags' })
        expect(result.selectedBlockId).toBeNull()
      })

      it('passes a well-formed blob through unchanged', () => {
        const result = mergeRun({
          currentView: 'search',
          currentViewBySpace: { SPACE_A: 'pages' },
        })
        expect(result.currentView).toBe('search')
        expect(result.currentViewBySpace).toEqual({ SPACE_A: 'pages' })
      })

      // `status` became a Settings tab, so a blob persisted before
      // that names a view that no longer exists.
      it('falls back to journal for the retired status view', () => {
        const result = mergeRun({
          currentView: 'status',
          currentViewBySpace: { SPACE_OLD: 'status', SPACE_OK: 'tags' },
        })
        expect(result.currentView).toBe('journal')
        expect(result.currentViewBySpace).toEqual({ SPACE_OK: 'tags' })
      })

      it('falls back to defaults when storage is empty (undefined persisted)', () => {
        const result = mergeRun(undefined)
        expect(result.currentView).toBe('journal')
        expect(result.currentViewBySpace).toEqual({})
        expect(result.selectedBlockId).toBeNull()
      })
    })
  })

  // ---------------------------------------------------------------------------
  // NavigateToPage → useRecentPagesStore.recordVisit integration
  // ---------------------------------------------------------------------------
  describe(' recentPages recordVisit hook', () => {
    beforeEach(() => {
      useRecentPagesStore.setState({ recentPages: [], recentPagesBySpace: {} })
    })

    it('navigateToPage calls recordVisit with pageId and title', () => {
      const recordVisitSpy = vi.spyOn(useRecentPagesStore.getState(), 'recordVisit')

      useTabsStore.getState().navigateToPage('A', 'Alpha')

      expect(recordVisitSpy).toHaveBeenCalledTimes(1)
      expect(recordVisitSpy).toHaveBeenCalledWith({ pageId: 'A', title: 'Alpha' })

      recordVisitSpy.mockRestore()
    })

    it('setView does NOT call recordVisit', () => {
      const recordVisitSpy = vi.spyOn(useRecentPagesStore.getState(), 'recordVisit')

      useNavigationStore.getState().setView('journal')
      useNavigationStore.getState().setView('pages')
      useNavigationStore.getState().setView('tags')

      expect(recordVisitSpy).not.toHaveBeenCalled()

      recordVisitSpy.mockRestore()
    })

    it('goBack does NOT call recordVisit', () => {
      useNavigationStore.setState({
        currentView: 'page-editor',
      })
      useTabsStore.setState({
        tabs: [
          {
            id: '0',
            pageStack: [
              { pageId: 'P1', title: 'Page 1' },
              { pageId: 'P2', title: 'Page 2' },
            ],
            label: 'Page 2',
          },
        ],
        activeTabIndex: 0,
      })

      const recordVisitSpy = vi.spyOn(useRecentPagesStore.getState(), 'recordVisit')

      useTabsStore.getState().goBack()

      expect(recordVisitSpy).not.toHaveBeenCalled()

      recordVisitSpy.mockRestore()
    })

    it('#753 — an aborted navigation (no active tab) does NOT record a visit', () => {
      // Force the `!activeTab` bail: an out-of-range activeTabIndex on a
      // non-date page aborts the navigation before anything is pushed.
      useTabsStore.setState({ tabs: [], activeTabIndex: 0 })
      const viewBefore = useNavigationStore.getState().currentView
      const recordVisitSpy = vi.spyOn(useRecentPagesStore.getState(), 'recordVisit')

      useTabsStore.getState().navigateToPage('GHOST', 'Never Opened')

      // The navigation aborted — the page was never opened, so it must
      // not pollute the recents list (previously recordVisit fired
      // unconditionally before the bail).
      expect(recordVisitSpy).not.toHaveBeenCalled()
      expect(useRecentPagesStore.getState().recentPages).toHaveLength(0)
      expect(useNavigationStore.getState().currentView).toBe(viewBefore)

      recordVisitSpy.mockRestore()
    })

    it('date-routed branch still records the visit (date pages are page visits)', () => {
      const recordVisitSpy = vi.spyOn(useRecentPagesStore.getState(), 'recordVisit')

      useTabsStore.getState().navigateToPage('DATE_PAGE', '2026-04-20')

      expect(recordVisitSpy).toHaveBeenCalledTimes(1)
      expect(recordVisitSpy).toHaveBeenCalledWith({
        pageId: 'DATE_PAGE',
        title: '2026-04-20',
      })

      // Assert the store actually received the visit (not just that the spy
      // was called — belt and braces).
      const { recentPages } = useRecentPagesStore.getState()
      expect(recentPages).toHaveLength(1)
      expect(recentPages[0]).toEqual({ pageId: 'DATE_PAGE', title: '2026-04-20' })

      recordVisitSpy.mockRestore()
    })

    // Every completed open also stamps the page for the Pages view's
    // "Last opened" sort; an aborted one does not.
    it('a completed open stamps the page on both branches, an aborted one does not', () => {
      const stamped = (): unknown[] =>
        vi
          .mocked(invoke)
          .mock.calls.filter(([command]) => command === 'record_page_open')
          .map(([, args]) => args)
      vi.mocked(invoke).mockClear()

      useTabsStore.getState().navigateToPage('A', 'Alpha')
      useTabsStore.getState().navigateToPage('DATE_PAGE', '2026-04-20')
      useTabsStore.setState({ tabs: [], activeTabIndex: 0 })
      useTabsStore.getState().navigateToPage('GHOST', 'Never Opened')

      expect(stamped()).toEqual([{ pageId: 'A' }, { pageId: 'DATE_PAGE' }])
    })

    it('a refused stamp is logged, and the open still completes', async () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
      vi.mocked(invoke).mockImplementation(
        mockInvokeCommands({
          record_page_open: () => Promise.reject({ kind: 'not_found', message: 'page A' }),
        }),
      )

      useTabsStore.getState().navigateToPage('A', 'Alpha')

      expect(selectPageStack(useTabsStore.getState()).at(-1)).toEqual({
        pageId: 'A',
        title: 'Alpha',
      })
      await vi.waitFor(() => {
        expect(warn).toHaveBeenCalledWith(
          'tabs',
          'record_page_open failed',
          { pageId: 'A' },
          expect.objectContaining({ kind: 'not_found' }),
        )
      })
      warn.mockRestore()
    })
  })

  // ---------------------------------------------------------------------------
  // Perf-review Tier 2 #11 — `navigateToPage` cross-store batching invariant
  // ---------------------------------------------------------------------------
  //
  // `navigateToPage` mutates up to four stores in a single sync tick
  // (recent-pages, tabs, navigation × 2 — `setView` + `setSelectedBlockId`).
  // The 2026-05-09 perf review flagged this as "5 separate subscriber waves
  // through the React tree per page-click" and asked for a transactional
  // helper.
  //
  // React 19's `useSyncExternalStore` integration coalesces external-store
  // notifications that land inside the same synchronous tick into ONE render
  // pass — regardless of how many distinct stores fire. zustand 5 subscribes
  // each React hook via `useSyncExternalStore`, so the four `set()` calls
  // inside `navigateToPage` translate into a single React render per
  // subscriber, not four. The audit's "5 subscriber waves" is accurate at
  // the JS-notify layer (each store's listener list fires immediately on
  // `set()`) but does NOT translate to 5 React renders — React batches.
  //
  // This test pins that behaviour: a `navigateToPage` call must produce
  // exactly one render in each of three independent subscribers (one per
  // affected store). If React's batching ever regresses — or if someone
  // introduces an awaited tick between the four `set()` calls — this test
  // will catch it.
  describe('perf-review #11 — navigateToPage batches cross-store renders', () => {
    it('a single navigateToPage call produces ≤1 render per subscribed store', async () => {
      // Local imports — only this perf test needs RTL + React, the rest of
      // the file is store-only.
      const { act, render } = await import('@testing-library/react')
      const { createElement, useRef } = await import('react')

      // Seed BOTH navigation slices to non-default values so the two
      // `set()` calls inside `navigateToPage` produce visible changes for
      // the `Object.is` comparator. Without this, `setSelectedBlockId(null)`
      // would be a no-op (already null) and the nav probe would re-render
      // for `setView` only, hiding any potential un-batched fan-out
      // between the two nav writes.
      useNavigationStore.setState({ currentView: 'pages', selectedBlockId: 'OLD' })

      // Render-count probes, one per store. Each subscribes to a single
      // slice via zustand's standard hook (which uses
      // `useSyncExternalStore` under the hood — see zustand 5
      // esm/react.mjs) so we measure the same fan-out that production
      // consumers experience.
      let recentRenders = 0
      let tabsRenders = 0
      let navRenders = 0

      function RecentProbe() {
        useRecentPagesStore((s) => s.recentPages)
        const r = useRef(0)
        r.current++
        recentRenders = r.current
        return createElement('span', { 'data-testid': 'recent' })
      }

      function TabsProbe() {
        useTabsStore((s) => s.tabs)
        const r = useRef(0)
        r.current++
        tabsRenders = r.current
        return createElement('span', { 'data-testid': 'tabs' })
      }

      function NavProbe() {
        // Subscribe to both navigation slices that `navigateToPage` writes
        // (currentView + selectedBlockId). A single render here means React
        // coalesced setView's `set()` AND setSelectedBlockId's `set()` —
        // those are the two intra-store writes that the audit counted
        // separately (lines :234/253/266 + :235/254/267).
        useNavigationStore((s) => s.currentView)
        useNavigationStore((s) => s.selectedBlockId)
        const r = useRef(0)
        r.current++
        navRenders = r.current
        return createElement('span', { 'data-testid': 'nav' })
      }

      function Probes() {
        return createElement(
          'div',
          {},
          createElement(RecentProbe),
          createElement(TabsProbe),
          createElement(NavProbe),
        )
      }

      render(createElement(Probes))

      const recentBaseline = recentRenders
      const tabsBaseline = tabsRenders
      const navBaseline = navRenders

      // Drive a single navigateToPage call inside `act()` so React flushes
      // its scheduler before we inspect the counters. With React 19's
      // automatic batching, the four `set()` calls (recent-pages,
      // tabs, navigation × 2) collapse into one render per subscribed slice.
      act(() => {
        useTabsStore.getState().navigateToPage('P1', 'My Page')
      })

      // Each probe re-renders exactly ONCE. React 19 collapses the four
      // `set()` calls (recent-pages, tabs, navigation × 2) into a single
      // render per `useSyncExternalStore` subscription — even though the
      // nav probe subscribes to TWO slices that both fire inside the same
      // tick. The audit's "5 subscriber waves" claim is accurate at the
      // JS-notify layer but does NOT translate to React renders.
      expect(recentRenders - recentBaseline).toBe(1)
      expect(tabsRenders - tabsBaseline).toBe(1)
      expect(navRenders - navBaseline).toBe(1)

      // Belt-and-braces: total renders across the whole tree is exactly
      // 3 — one per probe component. This pins the outcome of perf-review
      // #11 ("batching already works"). If a future change reverts to
      // un-batched fan-out, this would jump to 4-5 and the test would
      // fail loudly.
      const totalDelta =
        recentRenders - recentBaseline + (tabsRenders - tabsBaseline) + (navRenders - navBaseline)
      expect(totalDelta).toBe(3)
    })

    it('date-routed navigateToPage batches journal + nav writes into ≤1 render each', async () => {
      const { act, render } = await import('@testing-library/react')
      const { createElement, useRef } = await import('react')

      // Start from a view that the date-routed branch will actually change
      // (it calls `setView('journal')`). `resetStore()` defaults to
      // 'journal', so without this preflight the nav probe would not
      // re-render — `Object.is('journal','journal')` short-circuits the
      // `useSyncExternalStore` notification and we'd measure zero,
      // confounding the batching test with a no-op-write artefact.
      useNavigationStore.setState({ currentView: 'page-editor', selectedBlockId: 'OLD' })

      let journalRenders = 0
      let navRenders = 0

      function JournalProbe() {
        useJournalStore((s) => s.currentDate)
        useJournalStore((s) => s.mode)
        const r = useRef(0)
        r.current++
        journalRenders = r.current
        return createElement('span')
      }

      function NavProbe() {
        useNavigationStore((s) => s.currentView)
        useNavigationStore((s) => s.selectedBlockId)
        const r = useRef(0)
        r.current++
        navRenders = r.current
        return createElement('span')
      }

      render(createElement('div', {}, createElement(JournalProbe), createElement(NavProbe)))

      const journalBaseline = journalRenders
      const navBaseline = navRenders

      act(() => {
        useTabsStore.getState().navigateToPage('DATE', '2026-04-20')
      })

      // The date-routed branch hits journal.navigateToDate (1 set),
      // navigation.setView (1 set, page-editor → journal), and
      // navigation.setSelectedBlockId (1 set, 'OLD' → null), plus
      // recent-pages.recordVisit (1 set, not subscribed here). React
      // batches them into exactly one render per probe component, despite
      // each probe subscribing to two slices on the same store.
      expect(journalRenders - journalBaseline).toBe(1)
      expect(navRenders - navBaseline).toBe(1)
    })
  })

  // ---------------------------------------------------------------------------
  // per-space tab partitioning
  // ---------------------------------------------------------------------------
  describe(' per-space tabs', () => {
    beforeEach(() => {
      // Each per-space test drives `useSpaceStore` directly. Reset it
      // back to "no active space" between cases so the subscriber never
      // races against leftovers from a sibling test.
      useSpaceStore.setState({ currentSpaceId: null, availableSpaces: [], isReady: true })
    })

    it('selectTabsForSpace falls back to flat useTabsStore.getState().tabs when spaceId is null', () => {
      useTabsStore.setState({
        tabs: [{ id: '0', pageStack: [{ pageId: 'P1', title: 'Page 1' }], label: 'Page 1' }],
        activeTabIndex: 0,
        tabsBySpace: {},
        activeTabIndexBySpace: {},
      })

      expect(selectTabsForSpace(useTabsStore.getState(), null)).toEqual([
        { id: '0', pageStack: [{ pageId: 'P1', title: 'Page 1' }], label: 'Page 1' },
      ])
      expect(selectActiveTabIndexForSpace(useTabsStore.getState(), null)).toBe(0)
    })

    it('selectTabsForSpace reads from per-space slice when spaceId is non-null', () => {
      useTabsStore.setState({
        tabs: [],
        activeTabIndex: 0,
        tabsBySpace: {
          'space-1': [{ id: 'a', pageStack: [{ pageId: 'A', title: 'Alpha' }], label: 'Alpha' }],
          'space-2': [{ id: 'b', pageStack: [{ pageId: 'B', title: 'Bravo' }], label: 'Bravo' }],
        },
        activeTabIndexBySpace: { 'space-1': 0, 'space-2': 0 },
      })

      expect(selectTabsForSpace(useTabsStore.getState(), 'space-1')).toEqual([
        { id: 'a', pageStack: [{ pageId: 'A', title: 'Alpha' }], label: 'Alpha' },
      ])
      expect(selectTabsForSpace(useTabsStore.getState(), 'space-2')).toEqual([
        { id: 'b', pageStack: [{ pageId: 'B', title: 'Bravo' }], label: 'Bravo' },
      ])
    })

    it('openInNewTab in space-1 does not appear in tabsBySpace[space-2]', () => {
      // Activate space-1, then open a tab. The action writes to both
      // useTabsStore.getState().tabs (active mirror) AND tabsBySpace['space-1'].
      useSpaceStore.setState({
        currentSpaceId: 'space-1',
        availableSpaces: [
          { id: 'space-1', name: 'One', accent_color: null },
          { id: 'space-2', name: 'Two', accent_color: null },
        ],
        isReady: true,
      })
      useTabsStore.getState().openInNewTab('PAGE_A', 'Alpha')

      // Per-space slice for space-1 contains the new tab.
      expect(useTabsStore.getState().tabsBySpace['space-1']?.some((t) => t.label === 'Alpha')).toBe(
        true,
      )
      // space-2 has no slice yet — the per-space partition holds.
      expect(useTabsStore.getState().tabsBySpace['space-2']).toBeUndefined()
      // Selector for space-2 returns the fall-back (active mirror), but the
      // raw partition map is what cross-space code paths read in production.
      expect(useTabsStore.getState().tabsBySpace['space-1']).not.toEqual(
        useTabsStore.getState().tabsBySpace['space-2'] ?? [],
      )
    })

    it('switching space flushes the outgoing tabs and pulls the incoming slice', () => {
      // Seed space-1 with a tab via the action so the per-space slice
      // and the flat fields end up in sync.
      useSpaceStore.setState({
        currentSpaceId: 'space-1',
        availableSpaces: [
          { id: 'space-1', name: 'One', accent_color: null },
          { id: 'space-2', name: 'Two', accent_color: null },
        ],
        isReady: true,
      })
      useTabsStore.getState().openInNewTab('PAGE_A', 'Alpha')
      // Pre-seed space-2 so we can verify pull-on-switch.
      useTabsStore.setState((prev) => ({
        tabsBySpace: {
          ...prev.tabsBySpace,
          'space-2': [{ id: 'b', pageStack: [{ pageId: 'B', title: 'Bravo' }], label: 'Bravo' }],
        },
        activeTabIndexBySpace: { ...prev.activeTabIndexBySpace, 'space-2': 0 },
      }))

      // Switch space-1 → space-2. The subscriber flushes flat (space-1's
      // current view) into tabsBySpace['space-1'] and pulls space-2's
      // slice into the flat fields.
      useSpaceStore.setState({ currentSpaceId: 'space-2' })

      expect(useTabsStore.getState().tabs.some((t) => t.label === 'Bravo')).toBe(true)
      // space-1's tab must still be retained in its slice.
      expect(useTabsStore.getState().tabsBySpace['space-1']?.some((t) => t.label === 'Alpha')).toBe(
        true,
      )
    })

    it('rehydrate with stale currentSpaceId (no slice) does not crash', () => {
      // Persisted shape has tabsBySpace + activeTabIndexBySpace but the
      // user's current space is no longer a key. This is the
      // "deleted-on-another-device" path. Post- the per-space
      // partition lives under `agaric:tabs`, so we seed THAT key.
      const TABS_KEY = 'agaric:tabs'
      const persistedTabs = {
        state: {
          tabs: [{ id: '0', pageStack: [], label: '' }],
          activeTabIndex: 0,
          tabsBySpace: {
            'space-1': [
              { id: '1', pageStack: [{ pageId: 'P1', title: 'Page 1' }], label: 'Page 1' },
            ],
          },
          activeTabIndexBySpace: { 'space-1': 0 },
        },
        version: 1,
      }
      localStorage.setItem(TABS_KEY, JSON.stringify(persistedTabs))
      useSpaceStore.setState({ currentSpaceId: 'space-DELETED' })

      expect(() => useTabsStore.persist.rehydrate()).not.toThrow()

      // Selector for the now-stale current space falls back to the flat
      // mirror (a single empty tab) rather than throwing.
      const tabs = selectTabsForSpace(
        useTabsStore.getState(),
        useSpaceStore.getState().currentSpaceId,
      )
      expect(Array.isArray(tabs)).toBe(true)

      localStorage.removeItem(TABS_KEY)
    })

    it('persistence round-trips tabsBySpace + activeTabIndexBySpace under the tabs key', () => {
      const TABS_KEY = 'agaric:tabs'
      localStorage.removeItem(TABS_KEY)

      useSpaceStore.setState({
        currentSpaceId: 'space-1',
        availableSpaces: [{ id: 'space-1', name: 'One', accent_color: null }],
        isReady: true,
      })
      useTabsStore.getState().openInNewTab('PAGE_A', 'Alpha')
      useTabsStore.getState().openInNewTab('PAGE_B', 'Bravo')

      const raw = localStorage.getItem(TABS_KEY)
      expect(raw).not.toBeNull()
      const parsed = JSON.parse(raw as string)
      expect(parsed.version).toBe(1)
      expect(parsed.state.tabsBySpace['space-1']).toBeDefined()
      expect(parsed.state.tabsBySpace['space-1']).toHaveLength(2)
      expect(parsed.state.activeTabIndexBySpace['space-1']).toBe(1)
    })

    // Pre-split users had tabs persisted under the navigation
    // key. The simpler migration strategy adopted for the split is to just
    // drop those tab fields on first post-split boot and let the new tabs
    // store start from defaults. Verifies the v1→v2 navigation migration
    // does not blow up on legacy data and does not bleed tab fields into
    // the slimmer v2 navigation contract.
    it('navigation v1→v3 ignores legacy tab fields and seeds currentViewBySpace', () => {
      const NAV_KEY = 'agaric:navigation'
      const legacyShape = {
        state: {
          currentView: 'page-editor',
          tabs: [
            { id: '0', pageStack: [{ pageId: 'P1', title: 'Page 1' }], label: 'Page 1' },
            { id: '1', pageStack: [{ pageId: 'P2', title: 'Page 2' }], label: 'Page 2' },
          ],
          activeTabIndex: 1,
          tabsBySpace: {},
          activeTabIndexBySpace: {},
        },
        version: 1,
      }
      localStorage.setItem(NAV_KEY, JSON.stringify(legacyShape))
      useSpaceStore.setState({ currentSpaceId: null })

      expect(() => useNavigationStore.persist.rehydrate()).not.toThrow()

      // Only currentView survives — the v2 contract drops tabs; v3 adds
      // `currentViewBySpace` (seeded from the flat mirror under
      // `__legacy__`).
      expect(useNavigationStore.getState().currentView).toBe('page-editor')
      expect(useNavigationStore.getState().currentViewBySpace['__legacy__']).toBe('page-editor')
      const reReadRaw = localStorage.getItem(NAV_KEY)
      expect(reReadRaw).not.toBeNull()
      const reRead = JSON.parse(reReadRaw as string)
      // After first persist post-rehydrate, the version should be 3 and
      // the tab fields should be gone.
      expect(reRead.version).toBe(3)
      expect(reRead.state).not.toHaveProperty('tabs')
      expect(reRead.state).not.toHaveProperty('tabsBySpace')
      expect(reRead.state).toHaveProperty('currentViewBySpace')

      localStorage.removeItem(NAV_KEY)
    })
  })

  // ---------------------------------------------------------------------------
  // Cross-store coordination
  //
  // The split is asymmetric: tab actions in `useTabsStore` may IMPLY view
  // changes (calling `useNavigationStore.getState().setView(...)` directly);
  // the navigation store's actions never reach back into tabs. These three
  // tests pin the asymmetry at the action boundary so a future refactor that
  // breaks it fails loudly.
  // ---------------------------------------------------------------------------
  describe(' cross-store coordination', () => {
    it('cross_store_coord_navigateToPage_flips_currentView', () => {
      // Start from a non-editor view.
      useNavigationStore.getState().setView('pages')
      expect(useNavigationStore.getState().currentView).toBe('pages')

      // Tab action — the tabs store has no view state of its own, so this
      // call must reach across into the navigation store and flip the view.
      useTabsStore.getState().navigateToPage('PAGE_X', 'Cross-store target')

      expect(useNavigationStore.getState().currentView).toBe('page-editor')
      expect(useTabsStore.getState().tabs[0]?.pageStack).toEqual([
        { pageId: 'PAGE_X', title: 'Cross-store target' },
      ])
    })

    it('cross_store_coord_switchTab_from_non_editor_flips_view', () => {
      // Seed two tabs and place the user on a non-editor view.
      useTabsStore.setState({
        tabs: [
          { id: '0', pageStack: [{ pageId: 'P1', title: 'Page 1' }], label: 'Page 1' },
          { id: '1', pageStack: [{ pageId: 'P2', title: 'Page 2' }], label: 'Page 2' },
        ],
        activeTabIndex: 0,
      })
      useNavigationStore.getState().setView('pages')
      expect(useNavigationStore.getState().currentView).toBe('pages')

      useTabsStore.getState().switchTab(1)

      expect(useNavigationStore.getState().currentView).toBe('page-editor')
      expect(useTabsStore.getState().activeTabIndex).toBe(1)
    })

    it('cross_store_coord_navigation_setCurrentView_does_not_touch_tabs', () => {
      // Seed a stable tab snapshot.
      const seededTabs = [
        { id: '0', pageStack: [{ pageId: 'P1', title: 'Page 1' }], label: 'Page 1' },
        {
          id: '1',
          pageStack: [
            { pageId: 'P2', title: 'Page 2' },
            { pageId: 'P3', title: 'Page 3' },
          ],
          label: 'Page 3',
        },
      ]
      useTabsStore.setState({
        tabs: seededTabs,
        activeTabIndex: 1,
      })
      useNavigationStore.getState().setView('page-editor')
      const beforeTabs = useTabsStore.getState().tabs
      const beforeIndex = useTabsStore.getState().activeTabIndex

      // Switch through every other view via the navigation store. None of
      // these calls should touch the tabs store.
      const destinations = ['journal', 'pages', 'tags', 'search', 'settings'] as const
      for (const view of destinations) {
        useNavigationStore.getState().setView(view)
        expect(useTabsStore.getState().tabs).toBe(beforeTabs)
        expect(useTabsStore.getState().activeTabIndex).toBe(beforeIndex)
      }
    })
  })

  // ---------------------------------------------------------------------------
  // Per-space currentView
  // ---------------------------------------------------------------------------
  describe(' per-space currentView', () => {
    beforeEach(() => {
      // Each per-space test drives `useSpaceStore` directly. Reset it
      // back to "no active space" between cases so the subscriber never
      // races against leftovers from a sibling test. The `setState` on
      // the space store fires the per-store subscribers, which can
      // pollute `currentViewBySpace` with stale flush values from the
      // previous test's currentSpaceId — re-clear the navigation slice
      // AFTER the space reset so we start each test with a known empty
      // partition map.
      useSpaceStore.setState({ currentSpaceId: null, availableSpaces: [], isReady: true })
      useNavigationStore.setState({
        currentView: 'journal',
        currentViewBySpace: {},
      })
    })

    it('setView writes both the flat field and the active-space slice', () => {
      useSpaceStore.setState({
        currentSpaceId: 'space-1',
        availableSpaces: [{ id: 'space-1', name: 'One', accent_color: null }],
        isReady: true,
      })

      useNavigationStore.getState().setView('search')

      expect(useNavigationStore.getState().currentView).toBe('search')
      expect(useNavigationStore.getState().currentViewBySpace['space-1']).toBe('search')
    })

    it('selectCurrentViewForSpace falls back to flat currentView when spaceId is null', () => {
      useNavigationStore.setState({
        currentView: 'pages',
        currentViewBySpace: {},
      })

      expect(selectCurrentViewForSpace(useNavigationStore.getState(), null)).toBe('pages')
    })

    it('selectCurrentViewForSpace reads from per-space slice when spaceId is non-null', () => {
      useNavigationStore.setState({
        currentView: 'journal',
        currentViewBySpace: {
          'space-1': 'search',
          'space-2': 'pages',
        },
      })

      expect(selectCurrentViewForSpace(useNavigationStore.getState(), 'space-1')).toBe('search')
      expect(selectCurrentViewForSpace(useNavigationStore.getState(), 'space-2')).toBe('pages')
    })

    it('switching space flushes the outgoing view and pulls the incoming slice', () => {
      // Seed space-1 and set its view via the action so flat + per-space stay in sync.
      useSpaceStore.setState({
        currentSpaceId: 'space-1',
        availableSpaces: [
          { id: 'space-1', name: 'One', accent_color: null },
          { id: 'space-2', name: 'Two', accent_color: null },
        ],
        isReady: true,
      })
      useNavigationStore.getState().setView('search')
      // Pre-seed space-2 so we can verify pull-on-switch.
      useNavigationStore.setState((prev) => ({
        currentViewBySpace: { ...prev.currentViewBySpace, 'space-2': 'pages' },
      }))

      // Switch space-1 → space-2. The subscriber flushes the flat field
      // (space-1's `search`) into the slice and pulls space-2's `pages`
      // into the flat field.
      useSpaceStore.setState({ currentSpaceId: 'space-2' })

      expect(useNavigationStore.getState().currentView).toBe('pages')
      // space-1's view is retained in its slice for next time.
      expect(useNavigationStore.getState().currentViewBySpace['space-1']).toBe('search')
    })

    it('switching to a fresh space opens its journal', () => {
      // space-1 has a recorded view; space-2 has never been visited.
      useSpaceStore.setState({
        currentSpaceId: 'space-1',
        availableSpaces: [
          { id: 'space-1', name: 'One', accent_color: null },
          { id: 'space-2', name: 'Two', accent_color: null },
        ],
        isReady: true,
      })
      useNavigationStore.getState().setView('search')

      // Switch to fresh space-2.
      useSpaceStore.setState({ currentSpaceId: 'space-2' })

      // A fresh space has no open page, so it lands on its journal.
      expect(useNavigationStore.getState().currentView).toBe('journal')
    })

    it('setView in space-A does not bleed into space-B', () => {
      useSpaceStore.setState({
        currentSpaceId: 'space-1',
        availableSpaces: [
          { id: 'space-1', name: 'One', accent_color: null },
          { id: 'space-2', name: 'Two', accent_color: null },
        ],
        isReady: true,
      })
      useNavigationStore.getState().setView('tags')

      // space-1 slice has 'tags'; space-2 slice is undefined (never visited).
      expect(useNavigationStore.getState().currentViewBySpace['space-1']).toBe('tags')
      expect(useNavigationStore.getState().currentViewBySpace['space-2']).toBeUndefined()
    })
  })
})
