/**
 * Tabs store persistence tests.
 *
 * CR-PERSIST — covers the coercing `migrate` seam wired into the persist
 * middleware. The migrate is the safety net for a future `version` bump
 * (without it zustand silently discards the persisted blob to defaults,
 * losing every open tab) and doubles as corruption defense for a
 * malformed `localStorage` payload. We reach it through the same public
 * seam zustand uses on rehydrate.
 */

import { invoke } from '@tauri-apps/api/core'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { mockInvokeCommands } from '@/__tests__/helpers/invoke'
import { useNavigationStore } from '@/stores/navigation'
import { useRecentPagesStore } from '@/stores/recent-pages'
import { useSpaceStore } from '@/stores/space'
import {
  MAX_CLOSED_TABS,
  MAX_PAGE_STACK_DEPTH,
  selectPageStack,
  type Tab,
  useTabsStore,
} from '@/stores/tabs'

const migrate = useTabsStore.persist.getOptions().migrate

interface PersistedTabs {
  tabs: Array<{ id: string; pageStack: Array<{ pageId: string; title: string }>; label: string }>
  activeTabIndex: number
  tabsBySpace: Record<string, unknown[]>
  activeTabIndexBySpace: Record<string, number>
}

function run(blob: unknown): PersistedTabs {
  return migrate?.(blob, 0) as PersistedTabs
}

// Opening a page stamps it for the Pages view's "Last opened" sort.
beforeEach(() => {
  vi.mocked(invoke).mockImplementation(mockInvokeCommands({ record_page_open: () => null }))
})

describe('tabs persist migrate', () => {
  it('is wired into the persist options', () => {
    expect(typeof migrate).toBe('function')
  })

  it('falls back to a single empty tab when the blob is null/undefined', () => {
    const result = run(undefined)
    expect(result.tabs).toEqual([{ id: '0', pageStack: [], label: '' }])
    expect(result.activeTabIndex).toBe(0)
    expect(result.tabsBySpace).toEqual({})
    expect(result.activeTabIndexBySpace).toEqual({})
  })

  it('preserves a well-formed persisted blob round-trip', () => {
    const blob = {
      tabs: [{ id: '3', pageStack: [{ pageId: 'P1', title: 'One' }], label: 'One' }],
      activeTabIndex: 0,
      tabsBySpace: {
        SPACE_A: [{ id: '3', pageStack: [{ pageId: 'P1', title: 'One' }], label: 'One' }],
      },
      activeTabIndexBySpace: { SPACE_A: 0 },
    }
    const result = run(blob)
    expect(result.tabs).toEqual(blob.tabs)
    expect(result.tabsBySpace).toEqual(blob.tabsBySpace)
    expect(result.activeTabIndexBySpace).toEqual({ SPACE_A: 0 })
  })

  it('drops tabs missing a string id and invalid pageStack entries', () => {
    const blob = {
      tabs: [
        { id: 7, pageStack: [], label: 'bad-id' },
        {
          id: '1',
          pageStack: [
            { pageId: 'P1', title: 'ok' },
            { pageId: 5, title: 'bad' },
            { title: 'no-id' },
            'garbage',
          ],
          label: 'kept',
        },
      ],
    }
    const result = run(blob)
    expect(result.tabs).toHaveLength(1)
    expect(result.tabs[0]?.id).toBe('1')
    expect(result.tabs[0]?.pageStack).toEqual([{ pageId: 'P1', title: 'ok' }])
  })

  it('defaults a missing label to empty string', () => {
    const result = run({ tabs: [{ id: '2', pageStack: [] }] })
    expect(result.tabs[0]?.label).toBe('')
  })

  it('coerces a negative or non-integer activeTabIndex to 0', () => {
    expect(run({ activeTabIndex: -1 }).activeTabIndex).toBe(0)
    expect(run({ activeTabIndex: 1.5 }).activeTabIndex).toBe(0)
    expect(run({ activeTabIndex: 'x' }).activeTabIndex).toBe(0)
    // An in-range integer is preserved. Index 2 needs a 3-tab list to stay in
    // range — against the default single tab it would clamp to 0.
    const tabs = [
      { id: '1', pageStack: [], label: '' },
      { id: '2', pageStack: [], label: '' },
      { id: '3', pageStack: [], label: '' },
    ]
    expect(run({ tabs, activeTabIndex: 2 }).activeTabIndex).toBe(2)
  })

  it('drops empty / non-array per-space tab slices and invalid indices', () => {
    const blob = {
      tabsBySpace: {
        SPACE_A: [{ id: '1', pageStack: [], label: '' }],
        SPACE_EMPTY: [],
        SPACE_BAD: 'not-an-array',
      },
      activeTabIndexBySpace: { SPACE_A: 0, SPACE_BAD: -2, SPACE_X: 'y' },
    }
    const result = run(blob)
    expect(Object.keys(result.tabsBySpace)).toEqual(['SPACE_A'])
    expect(result.activeTabIndexBySpace).toEqual({ SPACE_A: 0 })
  })

  it('ignores a non-object blob', () => {
    const result = run('corrupt')
    expect(result.tabs).toEqual([{ id: '0', pageStack: [], label: '' }])
    expect(result.tabsBySpace).toEqual({})
  })

  it('drops a non-integer per-space index', () => {
    const result = run({ activeTabIndexBySpace: { SPACE_A: 0, SPACE_FLOAT: 1.5 } })
    expect(result.activeTabIndexBySpace).toEqual({ SPACE_A: 0 })
  })

  it('does not pollute Object.prototype via a __proto__ key', () => {
    const malicious = JSON.parse('{"tabsBySpace": {"__proto__": [{"id": "x", "pageStack": []}]}}')
    const result = run(malicious)
    expect(({} as Record<string, unknown>)['id']).toBeUndefined()
    expect(Object.hasOwn(result.tabsBySpace, '__proto__')).toBe(false)
  })

  it('is idempotent — coercing an already-valid blob is a no-op', () => {
    const blob = {
      tabs: [{ id: '3', pageStack: [{ pageId: 'P1', title: 'One' }], label: 'One' }],
      activeTabIndex: 0,
      tabsBySpace: {
        SPACE_A: [{ id: '3', pageStack: [{ pageId: 'P1', title: 'One' }], label: 'One' }],
      },
      activeTabIndexBySpace: { SPACE_A: 0 },
    }
    const once = run(blob)
    const twice = run(once)
    expect(twice).toEqual(once)
  })
})

// ---------------------------------------------------------------------------
// CR-PERSIST — coercing `merge`. zustand's persist middleware only
// invokes `migrate` when the stored version DIFFERS from `options.version`.
// A corrupt blob that still carries the CURRENT `version: 1` (or a
// non-numeric version) bypasses `migrate` entirely and is handed RAW to the
// default shallow `merge`, letting a malformed `localStorage` payload reach
// the tab reducers / selectors. The coercion therefore also lives in a
// custom `merge` — this block pins that seam (mirrors navigation.test.ts).
// ---------------------------------------------------------------------------
describe('tabs persist merge (#823 — same-version blobs bypass migrate)', () => {
  const options = useTabsStore.persist.getOptions()
  const defaults = {
    tabs: [{ id: '0', pageStack: [], label: '' }],
    activeTabIndex: 0,
    tabsBySpace: {},
    activeTabIndexBySpace: {},
  } as unknown as Parameters<NonNullable<typeof options.merge>>[1]

  function mergeRun(blob: unknown): PersistedTabs {
    return options.merge?.(blob, defaults) as unknown as PersistedTabs
  }

  it('is wired into the persist options', () => {
    expect(typeof options.merge).toBe('function')
  })

  // The headline #823 case: a same-version (v1) blob carrying garbage
  // fields. Previously this flowed raw through the default shallow merge.
  it('coerces a corrupt same-version blob instead of passing it through', () => {
    const result = mergeRun({
      tabs: [
        { id: 7, pageStack: [], label: 'bad-id' },
        {
          id: '1',
          pageStack: [{ pageId: 'P1', title: 'ok' }, { pageId: 5, title: 'bad' }, 'garbage'],
          label: 'kept',
        },
      ],
      activeTabIndex: -3,
      tabsBySpace: { SPACE_OK: [{ id: '1', pageStack: [], label: '' }], SPACE_BAD: 'not-an-array' },
      activeTabIndexBySpace: { SPACE_OK: 0, SPACE_FLOAT: 1.5 },
    })
    // garbage tab dropped, bad pageStack entries dropped
    expect(result.tabs).toHaveLength(1)
    expect(result.tabs[0]?.id).toBe('1')
    expect(result.tabs[0]?.pageStack).toEqual([{ pageId: 'P1', title: 'ok' }])
    // negative index repaired to 0
    expect(result.activeTabIndex).toBe(0)
    // invalid per-space slots dropped
    expect(Object.keys(result.tabsBySpace)).toEqual(['SPACE_OK'])
    expect(result.activeTabIndexBySpace).toEqual({ SPACE_OK: 0 })
  })

  it('passes a well-formed blob through unchanged', () => {
    const blob = {
      tabs: [{ id: '3', pageStack: [{ pageId: 'P1', title: 'One' }], label: 'One' }],
      activeTabIndex: 0,
      tabsBySpace: {
        SPACE_A: [{ id: '3', pageStack: [{ pageId: 'P1', title: 'One' }], label: 'One' }],
      },
      activeTabIndexBySpace: { SPACE_A: 0 },
    }
    const result = mergeRun(blob)
    expect(result.tabs).toEqual(blob.tabs)
    expect(result.tabsBySpace).toEqual(blob.tabsBySpace)
    expect(result.activeTabIndexBySpace).toEqual({ SPACE_A: 0 })
  })

  it('falls back to a single empty tab when storage is empty (undefined persisted)', () => {
    const result = mergeRun(undefined)
    expect(result.tabs).toEqual([{ id: '0', pageStack: [], label: '' }])
    expect(result.activeTabIndex).toBe(0)
    expect(result.tabsBySpace).toEqual({})
    expect(result.activeTabIndexBySpace).toEqual({})
  })

  it('does not throw on a wholly non-object blob', () => {
    expect(() => mergeRun('corrupt')).not.toThrow()
    expect(mergeRun('corrupt').tabs).toEqual([{ id: '0', pageStack: [], label: '' }])
  })

  // The corrupt-blob path actually demonstrated end-to-end: seed
  // localStorage with a same-version blob and rehydrate the live store.
  it('end-to-end: rehydrating a same-version corrupt blob repairs the store', () => {
    const STORAGE_KEY = 'agaric:tabs'
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        state: {
          tabs: [{ id: 9, pageStack: [{ pageId: 5, title: 'bad' }], label: 'x' }],
          activeTabIndex: -1,
          tabsBySpace: { SPACE_BAD: 'not-an-array' },
          activeTabIndexBySpace: { SPACE_BAD: 'y' },
        },
        version: 1,
      }),
    )

    expect(() => useTabsStore.persist.rehydrate()).not.toThrow()

    const state = useTabsStore.getState()
    // The bad tab (numeric id) was dropped → fell back to a single empty tab.
    expect(state.tabs).toEqual([{ id: '0', pageStack: [], label: '' }])
    expect(state.activeTabIndex).toBe(0)
    expect(state.tabsBySpace).toEqual({})
    expect(state.activeTabIndexBySpace).toEqual({})

    localStorage.removeItem(STORAGE_KEY)
  })
})

// ---------------------------------------------------------------------------
// pageStack depth cap. `navigateToPage` appends one entry per HOP, so
// a long browsing session grows the stack (and the persisted blob) without
// bound. The cap drops the OLDEST entry.
// ---------------------------------------------------------------------------

describe('pageStack depth cap (#754)', () => {
  beforeEach(() => {
    useTabsStore.setState({
      tabs: [{ id: '0', pageStack: [], label: '' }],
      activeTabIndex: 0,
      tabsBySpace: {},
      activeTabIndexBySpace: {},
    })
    useNavigationStore.setState({ currentView: 'pages', selectedBlockId: null })
    useRecentPagesStore.setState({ recentPages: [], recentPagesBySpace: {} })
  })

  it('caps the active tab stack at MAX_PAGE_STACK_DEPTH by dropping the oldest entries', () => {
    const overshoot = 5
    for (let i = 0; i < MAX_PAGE_STACK_DEPTH + overshoot; i++) {
      useTabsStore.getState().navigateToPage(`PAGE_${i}`, `Title ${i}`)
    }

    const stack = selectPageStack(useTabsStore.getState())
    expect(stack).toHaveLength(MAX_PAGE_STACK_DEPTH)
    // Newest entry stays on top…
    const last = MAX_PAGE_STACK_DEPTH + overshoot - 1
    expect(stack.at(-1)).toEqual({ pageId: `PAGE_${last}`, title: `Title ${last}` })
    // …and the oldest entries were dropped (drop-oldest, not drop-newest).
    expect(stack[0]).toEqual({ pageId: `PAGE_${overshoot}`, title: `Title ${overshoot}` })
  })

  it('keeps the tab label pointing at the top of the capped stack', () => {
    for (let i = 0; i < MAX_PAGE_STACK_DEPTH + 1; i++) {
      useTabsStore.getState().navigateToPage(`PAGE_${i}`, `Title ${i}`)
    }
    const state = useTabsStore.getState()
    expect(state.tabs[state.activeTabIndex]?.label).toBe(`Title ${MAX_PAGE_STACK_DEPTH}`)
  })

  it('does not truncate a stack below the cap', () => {
    useTabsStore.getState().navigateToPage('PAGE_A', 'A')
    useTabsStore.getState().navigateToPage('PAGE_B', 'B')

    const stack = selectPageStack(useTabsStore.getState())
    expect(stack).toEqual([
      { pageId: 'PAGE_A', title: 'A' },
      { pageId: 'PAGE_B', title: 'B' },
    ])
  })
})

// ---------------------------------------------------------------------------
// Out-of-range activeTabIndex clamp. `coerceIndex` only checks
// integer && `>= 0`, so a corrupt blob could persist an index PAST the end of
// `tabs`. `navigateToPage` reads `tabs[activeTabIndex]`, gets `undefined`, and
// silently bails — every page click becomes a no-op until a tab action
// rewrites the index. The clamp repairs the index at the persist boundary and
// on read so a stale index self-heals.
// ---------------------------------------------------------------------------

describe('activeTabIndex out-of-range clamp (#1608)', () => {
  it('clamps a flat index past the end of tabs to the last tab (migrate)', () => {
    const blob = {
      tabs: [
        { id: '1', pageStack: [], label: 'A' },
        { id: '2', pageStack: [], label: 'B' },
      ],
      activeTabIndex: 9,
    }
    expect(run(blob).activeTabIndex).toBe(1)
  })

  it('clamps a flat index equal to tabs.length to the last tab (migrate)', () => {
    const blob = {
      tabs: [
        { id: '1', pageStack: [], label: 'A' },
        { id: '2', pageStack: [], label: 'B' },
      ],
      activeTabIndex: 2,
    }
    expect(run(blob).activeTabIndex).toBe(1)
  })

  it('clamps a per-space index past the end of its slice to the last tab (migrate)', () => {
    const blob = {
      tabsBySpace: {
        SPACE_A: [
          { id: '1', pageStack: [], label: 'A' },
          { id: '2', pageStack: [], label: 'B' },
        ],
      },
      activeTabIndexBySpace: { SPACE_A: 7 },
    }
    expect(run(blob).activeTabIndexBySpace).toEqual({ SPACE_A: 1 })
  })

  it('clamps a per-space index with no dedicated slice against the flat tabs (migrate)', () => {
    const blob = {
      tabs: [{ id: '1', pageStack: [], label: 'A' }],
      activeTabIndexBySpace: { SPACE_X: 5 },
    }
    // SPACE_X has no tabsBySpace slice → falls back to flat tabs (length 1) → 0.
    expect(run(blob).activeTabIndexBySpace).toEqual({ SPACE_X: 0 })
  })

  it('leaves an in-range index untouched (migrate)', () => {
    const blob = {
      tabs: [
        { id: '1', pageStack: [], label: 'A' },
        { id: '2', pageStack: [], label: 'B' },
        { id: '3', pageStack: [], label: 'C' },
      ],
      activeTabIndex: 1,
      tabsBySpace: {
        SPACE_A: [
          { id: '1', pageStack: [], label: 'A' },
          { id: '2', pageStack: [], label: 'B' },
        ],
      },
      activeTabIndexBySpace: { SPACE_A: 1 },
    }
    const result = run(blob)
    expect(result.activeTabIndex).toBe(1)
    expect(result.activeTabIndexBySpace).toEqual({ SPACE_A: 1 })
  })

  it('repairs an out-of-range index end-to-end on rehydrate', () => {
    const STORAGE_KEY = 'agaric:tabs'
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        state: {
          tabs: [
            { id: '1', pageStack: [], label: 'A' },
            { id: '2', pageStack: [], label: 'B' },
          ],
          activeTabIndex: 9,
          tabsBySpace: {},
          activeTabIndexBySpace: {},
        },
        version: 1,
      }),
    )

    expect(() => useTabsStore.persist.rehydrate()).not.toThrow()
    expect(useTabsStore.getState().activeTabIndex).toBe(1)

    localStorage.removeItem(STORAGE_KEY)
  })

  it('self-heals a stale flat index on read so navigateToPage is not a silent no-op', () => {
    useNavigationStore.setState({ currentView: 'pages', selectedBlockId: null })
    useRecentPagesStore.setState({ recentPages: [], recentPagesBySpace: {} })
    // A stale index pointing past the single tab — readActiveSlice clamps to 0.
    useTabsStore.setState({
      tabs: [{ id: '0', pageStack: [], label: '' }],
      activeTabIndex: 9,
      tabsBySpace: {},
      activeTabIndexBySpace: {},
    })

    useTabsStore.getState().navigateToPage('PAGE_A', 'A')

    // Before the clamp `tabs[9]` was undefined → navigateToPage bailed and the
    // page was never pushed. With the clamp the page lands on tab 0.
    const stack = selectPageStack(useTabsStore.getState())
    expect(stack).toEqual([{ pageId: 'PAGE_A', title: 'A' }])
  })

  it('does not produce a negative index for an empty tabs slice', () => {
    useTabsStore.setState({
      tabs: [],
      activeTabIndex: 9,
      tabsBySpace: {},
      activeTabIndexBySpace: {},
    })
    // navigateToPage reads through readActiveSlice → clampIndex(9, 0) === 0,
    // never -1. With no tab to push onto, it bails cleanly (no throw).
    expect(() => useTabsStore.getState().navigateToPage('PAGE_A', 'A')).not.toThrow()
    expect(selectPageStack(useTabsStore.getState())).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// The closed-tab stack behind `reopenClosedTab` (Ctrl+Shift+T).
// ---------------------------------------------------------------------------

describe('reopenClosedTab', () => {
  function tab(id: string, ...pages: string[]): Tab {
    const pageStack = pages.map((p) => ({ pageId: `P_${p}`, title: p }))
    return { id, pageStack, label: pages.at(-1) ?? '' }
  }

  function seed(tabs: Tab[], activeTabIndex = 0): void {
    useTabsStore.setState({
      tabs,
      activeTabIndex,
      tabsBySpace: {},
      activeTabIndexBySpace: {},
      closedTabs: [],
    })
  }

  const labels = () => useTabsStore.getState().tabs.map((t) => t.label)

  beforeEach(() => {
    useSpaceStore.setState({ currentSpaceId: null })
    useNavigationStore.setState({ currentView: 'page-editor', selectedBlockId: null })
  })

  it('puts the tab back at its place with its whole page stack, and switches to it', () => {
    seed([tab('1', 'A'), tab('2', 'B1', 'B2'), tab('3', 'C')])
    useTabsStore.getState().closeTab(1)
    useNavigationStore.setState({ currentView: 'journal' })

    useTabsStore.getState().reopenClosedTab()

    const { tabs, activeTabIndex, closedTabs } = useTabsStore.getState()
    expect(labels()).toEqual(['A', 'B2', 'C'])
    expect(tabs[1]?.pageStack).toEqual([
      { pageId: 'P_B1', title: 'B1' },
      { pageId: 'P_B2', title: 'B2' },
    ])
    expect(activeTabIndex).toBe(1)
    expect(useNavigationStore.getState().currentView).toBe('page-editor')
    expect(closedTabs).toEqual([])
  })

  it('counts the page it brings back as opened', () => {
    seed([tab('1', 'A'), tab('2', 'B')])
    useTabsStore.getState().closeTab(1)
    useRecentPagesStore.setState({ recentPages: [], recentPagesBySpace: {} })
    useTabsStore.getState().reopenClosedTab()
    expect(useRecentPagesStore.getState().recentPages.map((p) => p.pageId)).toEqual(['P_B'])
  })

  it('reopens a tab under the titles its pages were given while it was closed', () => {
    seed([tab('1', 'A'), tab('2', 'B1', 'B2'), tab('3', 'C')])
    useTabsStore.getState().closeTab(1)
    useTabsStore.getState().closeTab(1)

    useTabsStore.getState().renamePage('P_B1', 'Renamed under')
    useTabsStore.getState().renamePage('P_B2', 'Renamed')
    useTabsStore.getState().reopenClosedTab()
    useTabsStore.getState().reopenClosedTab()

    expect(labels()).toEqual(['A', 'Renamed', 'C'])
    expect(useTabsStore.getState().tabs[1]?.pageStack).toEqual([
      { pageId: 'P_B1', title: 'Renamed under' },
      { pageId: 'P_B2', title: 'Renamed' },
    ])
  })

  it('a rename retitles only the open tab that holds the page', () => {
    seed([tab('1', 'A'), tab('2', 'B')])
    useTabsStore.getState().renamePage('P_A', 'Renamed')
    expect(labels()).toEqual(['Renamed', 'B'])
  })

  it('a rename to the titles the open and closed tabs hold changes nothing', () => {
    seed([tab('1', 'A'), tab('2', 'B')])
    useTabsStore.getState().closeTab(1)
    const before = useTabsStore.getState()

    before.renamePage('P_A', 'A')
    before.renamePage('P_B', 'B')

    expect(useTabsStore.getState()).toBe(before)
  })

  it('reopens the most recently closed first', () => {
    seed([tab('1', 'A'), tab('2', 'B'), tab('3', 'C')])
    useTabsStore.getState().closeTab(0)
    useTabsStore.getState().closeTab(1)
    useTabsStore.getState().reopenClosedTab()
    expect(labels()).toEqual(['B', 'C'])
    useTabsStore.getState().reopenClosedTab()
    expect(labels()).toEqual(['A', 'B', 'C'])
  })

  it('puts each of the tabs closed at once in its old place', () => {
    seed([tab('0', 'A'), tab('1', 'B'), tab('2', 'C'), tab('3', 'D')], 0)
    useTabsStore.getState().closeOtherTabs(2)
    expect(labels()).toEqual(['C'])
    expect(useTabsStore.getState().activeTabIndex).toBe(0)

    for (let n = 0; n < 3; n++) useTabsStore.getState().reopenClosedTab()
    expect(labels()).toEqual(['A', 'B', 'C', 'D'])
  })

  it('closes those to the right alone, the open one with them only if it is there', () => {
    const { closeOtherTabs } = useTabsStore.getState()
    seed([tab('0', 'A'), tab('1', 'B'), tab('2', 'C'), tab('3', 'D')], 0)
    closeOtherTabs(1, 'right')
    expect(labels()).toEqual(['A', 'B'])
    expect(useTabsStore.getState().activeTabIndex).toBe(0)

    seed([tab('0', 'A'), tab('1', 'B'), tab('2', 'C')], 2)
    closeOtherTabs(1, 'right')
    expect(labels()).toEqual(['A', 'B'])
    expect(useTabsStore.getState().activeTabIndex).toBe(1)
  })

  it('replaces the empty tab closing the last tab leaves, and is the tab it was', () => {
    seed([tab('0', 'A')])
    useTabsStore.getState().closeTab(0)
    const [empty] = useTabsStore.getState().tabs
    expect(empty).toEqual({ id: expect.any(String), pageStack: [], label: '' })
    expect(empty?.id).not.toBe('0')

    useTabsStore.getState().reopenClosedTab()

    const { tabs } = useTabsStore.getState()
    expect(labels()).toEqual(['A'])
    expect(tabs[0]?.id).toBe('0')
  })

  it('puts a tab back at its place when an empty tab stood before it', () => {
    seed([tab('1'), tab('2', 'A'), tab('3', 'B'), tab('4', 'C')])
    useTabsStore.getState().closeTab(1)
    useTabsStore.getState().reopenClosedTab()
    expect(labels()).toEqual(['A', 'B', 'C'])
  })

  it('keeps no empty tab, and does nothing with none closed', () => {
    seed([tab('1', 'A'), tab('2')])
    useTabsStore.getState().closeTab(1)
    expect(useTabsStore.getState().closedTabs).toEqual([])
    useTabsStore.getState().reopenClosedTab()
    expect(labels()).toEqual(['A'])
  })

  it(`keeps the last ${MAX_CLOSED_TABS} closed tabs, dropping the oldest`, () => {
    seed(Array.from({ length: MAX_CLOSED_TABS + 2 }, (_, i) => tab(String(i + 1), `T${i}`)))
    for (let i = 0; i < MAX_CLOSED_TABS + 1; i++) useTabsStore.getState().closeTab(0)

    const { closedTabs } = useTabsStore.getState()
    expect(closedTabs).toHaveLength(MAX_CLOSED_TABS)
    expect(closedTabs[0]?.tab.label).toBe('T1')
    expect(closedTabs.at(-1)?.tab.label).toBe(`T${MAX_CLOSED_TABS}`)
  })

  it("reopens only the active space's tabs", () => {
    useSpaceStore.setState({ currentSpaceId: 'SPACE_A' })
    seed([tab('1', 'A1'), tab('2', 'A2')])
    useTabsStore.getState().closeTab(1)

    useSpaceStore.setState({ currentSpaceId: 'SPACE_B' })
    useTabsStore.getState().reopenClosedTab()
    expect(labels()).toEqual([''])

    useSpaceStore.setState({ currentSpaceId: 'SPACE_A' })
    useTabsStore.getState().reopenClosedTab()
    expect(labels()).toEqual(['A1', 'A2'])
  })

  it('is not persisted: each window keeps its own', () => {
    seed([tab('1', 'A'), tab('2', 'B')])
    useTabsStore.getState().closeTab(1)
    const persisted = useTabsStore.persist.getOptions().partialize?.(useTabsStore.getState())
    expect(persisted).not.toHaveProperty('closedTabs')
  })
})

// ---------------------------------------------------------------------------
// `moveTab`, the TabBar's drag and keyboard reorder.
// ---------------------------------------------------------------------------

// A page counts as opened once its tab is shown, in the recent pages and on the backend's
// "Last opened" stamp alike.
describe('a tab shown counts its page as opened', () => {
  const tab = (id: string, ...pages: string[]): Tab => ({
    id,
    pageStack: pages.map((pageId) => ({ pageId, title: `Title ${pageId}` })),
    label: pages.at(-1) ?? '',
  })
  const recents = () => useRecentPagesStore.getState().recentPages.map((page) => page.pageId)
  const stamped = () =>
    vi
      .mocked(invoke)
      .mock.calls.filter(([cmd]) => cmd === 'record_page_open')
      .map(([, args]) => (args as { pageId: string }).pageId)

  beforeEach(() => {
    vi.mocked(invoke).mockClear()
    useSpaceStore.setState({ currentSpaceId: null })
    useRecentPagesStore.setState({ recentPages: [], recentPagesBySpace: {} })
    useNavigationStore.setState({ currentView: 'page-editor', selectedBlockId: null })
    useTabsStore.setState({
      tabs: [tab('0', 'A'), tab('1', 'DEEP', 'B')],
      activeTabIndex: 0,
      tabsBySpace: {},
      activeTabIndexBySpace: {},
      closedTabs: [],
    })
  })

  it('when it is switched to, once, and not when it is opened in the background', () => {
    useTabsStore.getState().openInBackgroundTab('C', 'Title C')
    expect(stamped()).toEqual([])
    expect(recents()).toEqual([])

    useTabsStore.getState().switchTab(1)
    useTabsStore.getState().switchTab(1)
    expect(stamped()).toEqual(['C'])
    expect(recents()).toEqual(['C'])

    useTabsStore.getState().switchTab(2)
    expect(stamped()).toEqual(['C', 'B'])
    expect(recents()).toEqual(['B', 'C'])
  })

  it('when its own tab brings it back from another view', () => {
    useNavigationStore.setState({ currentView: 'journal' })
    useTabsStore.getState().switchTab(0)
    expect(stamped()).toEqual(['A'])
  })

  it('not for a stored tab that holds no page, which still opens', () => {
    useTabsStore.setState({ tabs: [tab('0', 'A'), { id: '1', pageStack: [], label: '' }] })
    useTabsStore.getState().switchTab(1)
    expect(useTabsStore.getState().activeTabIndex).toBe(1)
    expect(stamped()).toEqual([])
    expect(recents()).toEqual([])
  })

  it('when the tabs beside it close with the open one among them', () => {
    useTabsStore.getState().closeOtherTabs(1)
    expect(stamped()).toEqual(['B'])
  })

  it('when the tab over it closes, and not while another view is on screen', () => {
    useTabsStore.getState().closeTab(0)
    expect(stamped()).toEqual(['B'])

    useTabsStore.setState({ tabs: [tab('0', 'A'), tab('1', 'B')], activeTabIndex: 0 })
    useNavigationStore.setState({ currentView: 'journal' })
    useTabsStore.getState().closeTab(0)
    expect(stamped()).toEqual(['B'])
  })

  it('when Back leaves the tab before it, and not when a background tab closes', () => {
    useTabsStore.getState().closeTab(1)
    expect(stamped()).toEqual([])

    useTabsStore.setState({ tabs: [tab('0', 'A'), tab('1', 'B')], activeTabIndex: 0 })
    useTabsStore.getState().goBack()
    expect(stamped()).toEqual(['B'])
  })
})

describe('moveTab', () => {
  function tab(id: string, label: string): Tab {
    return { id, pageStack: [{ pageId: `P_${label}`, title: label }], label }
  }

  function seed(activeTabIndex: number): void {
    useTabsStore.setState({
      tabs: [tab('1', 'A'), tab('2', 'B'), tab('3', 'C'), tab('4', 'D')],
      activeTabIndex,
      tabsBySpace: {},
      activeTabIndexBySpace: {},
    })
  }

  const labels = () => useTabsStore.getState().tabs.map((t) => t.label)
  const activeLabel = () => {
    const { tabs, activeTabIndex } = useTabsStore.getState()
    return tabs[activeTabIndex]?.label
  }

  beforeEach(() => {
    useSpaceStore.setState({ currentSpaceId: null })
  })

  it('moves a tab right, shifting the tabs between left, and the active tab follows itself', () => {
    seed(0)
    useTabsStore.getState().moveTab(0, 2)
    expect(labels()).toEqual(['B', 'C', 'A', 'D'])
    expect(activeLabel()).toBe('A')
  })

  it('moves a tab left, past the active one, and the active one stays active', () => {
    seed(1)
    useTabsStore.getState().moveTab(3, 0)
    expect(labels()).toEqual(['D', 'A', 'B', 'C'])
    expect(activeLabel()).toBe('B')
  })

  it('persists the new order', () => {
    seed(0)
    useTabsStore.getState().moveTab(1, 3)
    const persisted = useTabsStore.persist.getOptions().partialize?.(useTabsStore.getState()) as {
      tabs: Tab[]
    }
    expect(persisted.tabs.map((t) => t.label)).toEqual(['A', 'C', 'D', 'B'])
  })

  it('ignores an index outside the strip', () => {
    seed(0)
    useTabsStore.getState().moveTab(0, 4)
    useTabsStore.getState().moveTab(-1, 2)
    expect(labels()).toEqual(['A', 'B', 'C', 'D'])
  })
})

describe('zoom on a page entry (#7455)', () => {
  function seed(): void {
    useTabsStore.setState({
      tabs: [
        {
          id: '1',
          pageStack: [
            { pageId: 'P1', title: 'One' },
            { pageId: 'P2', title: 'Two' },
          ],
          label: 'Two',
        },
      ],
      activeTabIndex: 0,
      tabsBySpace: {},
      activeTabIndexBySpace: {},
      closedTabs: [],
    })
  }

  const top = () => selectPageStack(useTabsStore.getState()).at(-1)

  beforeEach(() => {
    useSpaceStore.setState({ currentSpaceId: null })
    useNavigationStore.setState({ currentView: 'page-editor', selectedBlockId: null })
    seed()
  })

  it('zooms the top entry of the active tab, and only when it shows that page', () => {
    useTabsStore.getState().setZoom('P2', 'B1')
    expect(top()).toEqual({ pageId: 'P2', title: 'Two', zoomedBlockId: 'B1' })

    useTabsStore.getState().setZoom('P1', 'B9')
    expect(top()?.zoomedBlockId).toBe('B1')

    useTabsStore.getState().setZoom('P2', null)
    expect(top()).toEqual({ pageId: 'P2', title: 'Two' })
  })

  it('survives a persist round-trip and drops a malformed zoom', () => {
    const result = run({
      tabs: [
        {
          id: '1',
          pageStack: [
            { pageId: 'P1', title: 'One', zoomedBlockId: 'B1' },
            { pageId: 'P2', title: 'Two', zoomedBlockId: 7 },
          ],
          label: 'Two',
        },
      ],
    })
    expect(result.tabs[0]?.pageStack).toEqual([
      { pageId: 'P1', title: 'One', zoomedBlockId: 'B1' },
      { pageId: 'P2', title: 'Two' },
    ])
  })

  it('survives a rename and a reopened tab', () => {
    useTabsStore.getState().setZoom('P2', 'B1')
    useTabsStore.getState().renamePage('P2', 'Renamed')
    expect(top()).toEqual({ pageId: 'P2', title: 'Renamed', zoomedBlockId: 'B1' })

    useTabsStore.getState().closeTab(0)
    useTabsStore.getState().reopenClosedTab()
    expect(top()).toEqual({ pageId: 'P2', title: 'Renamed', zoomedBlockId: 'B1' })
  })
})

describe('a tab opened in the background', () => {
  it('stands after the active one and those it opened, not at the end', () => {
    const page = (id: string): Tab => ({ id, pageStack: [{ pageId: id, title: id }], label: id })
    useTabsStore.setState({ tabs: [page('A'), page('B')], activeTabIndex: 0 })
    const { openInBackgroundTab, renamePage, switchTab } = useTabsStore.getState()
    const order = () => useTabsStore.getState().tabs.map((tab) => tab.label)

    openInBackgroundTab('A1', 'A1')
    renamePage('A1', 'A1 renamed')
    openInBackgroundTab('A2', 'A2')
    expect(order()).toEqual(['A', 'A1 renamed', 'A2', 'B'])

    switchTab(3)
    openInBackgroundTab('B1', 'B1')
    expect(order()).toEqual(['A', 'A1 renamed', 'A2', 'B', 'B1'])

    // One opened from A1 stays beside it.
    switchTab(1)
    openInBackgroundTab('A1x', 'A1x')
    switchTab(0)
    openInBackgroundTab('A3', 'A3')
    expect(order()).toEqual(['A', 'A1 renamed', 'A1x', 'A2', 'A3', 'B', 'B1'])
  })
})
