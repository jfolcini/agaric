/**
 * Component-level tests for the Cmd/Ctrl+K palette (
 * `CommandPalette`, successor to `SearchPalette`).
 *
 * Port matrix (vs `SearchPalette.test.tsx`):
 *  - visibility ……………………………… verbatim, renamed test ids.
 *  - empty state (recent pages) ……………… verbatim, renamed test ids.
 *  - parallel queries → partitioned …… switched mock from `searchBlocks`
 *    to `searchBlocksPartitioned`. Single IPC per keystroke now.
 *  - caps + surplus pill (`mergeAndRankGroups`) …… verbatim (imported
 *    from `components/palette/ranking`).
 *  - keyboard navigation ……………………… relaxed: cmdk owns
 *    `aria-activedescendant`, so we assert the side effect (Enter fires
 *    `navigateToPage` with the correct args) rather than the
 *    intermediate descendant id.
 *  - click semantics (plain Enter + Cmd/Ctrl+Enter) …… port. The
 *    modifier flow goes through the wrapper's `onKeyDown` so we fire
 *    KeyDown on the list (not on the input).
 *  - escalation footer ……………………… verbatim.
 *  - `[[page]]` autocomplete …………… verbatim.
 *  - a11y (axe + IPC error path) …………… verbatim; axe now scans BOTH
 *    search mode and commands mode.
 *  - NEW: commands mode (typing `>` flips mode, mode chip toggles modes,
 *    6 cmd items rendered, `go-settings` + `search-everywhere` side
 *    effects).
 */

import { invoke } from '@tauri-apps/api/core'
import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { Editor } from '@tiptap/react'
import type React from 'react'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { bookmarkInvokeHandlers, seedBookmarks } from '@/__tests__/helpers/bookmarks'
import { mockInvokeCommands } from '@/__tests__/helpers/invoke'
import { type NamedPage, pageNameHandlers } from '@/__tests__/helpers/page-names'
import { CommandPalette as Palette } from '@/components/common/CommandPalette'
import { PALETTE_DEBOUNCE_MS } from '@/components/palette/constants'
import { mergeAndRankGroups } from '@/components/palette/ranking'
import { setActiveEditor } from '@/editor/active-editor'
import { useAppKeyboardShortcuts } from '@/hooks/useAppKeyboardShortcuts'
import { useViewChangeAnnouncer } from '@/hooks/useViewChangeAnnouncer'
import { announce } from '@/lib/announcer'
import type { TagCacheRow } from '@/lib/bindings'
import { writeText as clipboardWriteText } from '@/lib/clipboard'
import { formatDate } from '@/lib/date-utils'
import { i18n, t } from '@/lib/i18n'
import { loadLocale, setLocale } from '@/lib/i18n/set-locale'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import {
  type NewPageRequest,
  OPEN_NEW_PAGE_DIALOG_EVENT,
  TOGGLE_SIDEBAR_EVENT,
} from '@/lib/overlay-events'
import { __resetPlatformCacheForTests } from '@/lib/platform'
import { queryClient } from '@/lib/query-client'
import { type SavedView, savedViewsQueryKey } from '@/lib/saved-views'
import { typedDay } from '@/lib/typed-day'
import { selectAdvancedQueryControlsForSpace, useAdvancedQueryStore } from '@/stores/advancedQuery'
import { useJournalStore } from '@/stores/journal'
import { useNavigationStore } from '@/stores/navigation'
import { selectPageFiltersForSpace, usePageBrowserFiltersStore } from '@/stores/pageBrowserFilters'
import { type PageRef, useRecentPagesStore } from '@/stores/recent-pages'
import { getRecentSearches } from '@/stores/recent-searches'
import { useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'
import { useSyncStore } from '@/stores/sync'
import { useTabsStore } from '@/stores/tabs'
import { useCommandPaletteStore } from '@/stores/useCommandPaletteStore'

// A palette `go-<view>` command must produce exactly one
// view-switch announcement via the central `useViewChangeAnnouncer`
// subscriber, not a bespoke announce call in the palette itself.
vi.mock('@/lib/announcer', () => ({ announce: vi.fn() }))

// `go-to-today` / `export-page-markdown` call
// through `notify.error`/`notify.success` on their guard/error/success paths.
vi.mock('@/lib/notify', () => ({
  notify: { error: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn() },
}))

// All palette copy actions write through the Tauri-aware clipboard wrapper.
vi.mock('@/lib/clipboard', () => ({ writeText: vi.fn().mockResolvedValue(undefined) }))

// Mock the partitioned IPC so we can drive its responses deterministically
// from tests. Spread the actual module so the rest of the IPC floor
// (`withAbort`, `cancelledError`, …) stays real.
vi.mock('@/lib/ipc-helpers', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/ipc-helpers')>()
  return {
    ...actual,
    // LinkMode now fires `searchBlocks({blockTypeFilter:
    // 'page'})` for the page-only guarantee; non-linkMode still fires
    // `searchBlocksPartitioned`. Both must be mocked.
    searchBlocks: vi.fn(),
    searchBlocksPartitioned: vi.fn(),
  }
})

// `export-page-markdown` palette command.
const mockExportPageMarkdown = vi.hoisted(() => vi.fn())
vi.mock('@/lib/bindings', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/bindings')>()
  return {
    ...actual,
    commands: {
      ...actual.commands,
      exportPageMarkdown: (...args: unknown[]) =>
        mockExportPageMarkdown(...args).then((data: unknown) => ({ status: 'ok', data })),
    },
  }
})

// Pin the viewport boolean so mobile-escalation tests
// can flip it. Default `false` matches jsdom's 1024px innerWidth, so
// the desktop suite keeps the query-gated inline cmdk footer.
vi.mock('@/hooks/useIsMobile', () => ({
  useIsMobile: vi.fn(() => false),
}))
// Tabs hide only on a touch phone: touch and a phone's width together.
let touch = false
vi.mock('@/hooks/useIsTouch', () => ({ useIsTouch: () => touch }))

import { _resetHardwareKeyboardLatchForTests } from '@/hooks/useHasHardwareKeyboard'
import { useIsMobile } from '@/hooks/useIsMobile'
import { searchBlocks, searchBlocksPartitioned } from '@/lib/ipc-helpers'

/** The palette as App shows it: open while the store says so. */
function CommandPalette() {
  return <Palette open={useCommandPaletteStore((state) => state.open)} />
}

const mockedSearchBlocksPartitioned = vi.mocked(searchBlocksPartitioned)
const mockedSearchBlocks = vi.mocked(searchBlocks)
const mockedUseIsMobile = vi.mocked(useIsMobile)
const mockedExportPageMarkdown = mockExportPageMarkdown
const mockedNotify = vi.mocked(notify)
const mockedWriteText = vi.mocked(clipboardWriteText)

type PartitionedResp = Awaited<ReturnType<typeof searchBlocksPartitioned>>
type SearchRow = PartitionedResp['pages']['items'][number]

function resetStore(): void {
  useCommandPaletteStore.setState({
    open: false,
    mode: 'search',
    query: '',
    pendingViewQuery: null,
    previousFocusedElement: null,
  })
}

/** One tab, on the page the palette is opened over. */
function seedOneTab(): void {
  useTabsStore.setState({
    tabs: [{ id: '0', pageStack: [{ pageId: 'CUR', title: 'Current' }], label: 'Current' }],
    activeTabIndex: 0,
    tabsBySpace: {},
    activeTabIndexBySpace: {},
  })
}

/** A second tab holds the page, and the first, still on screen, stays active. */
function expectOpenedBehind(pageId: string, title: string): void {
  const { tabs, activeTabIndex } = useTabsStore.getState()
  expect(tabs.map((tab) => tab.pageStack)).toEqual([
    [{ pageId: 'CUR', title: 'Current' }],
    [{ pageId, title }],
  ])
  expect(activeTabIndex).toBe(0)
}

function makePageRow(id: string, content: string): SearchRow {
  return {
    id,
    block_type: 'page',
    content,
    parent_id: null,
    page_id: null,
    position: 0,
    deleted_at: null,
    todo_state: null,
    priority: null,
    due_date: null,
    scheduled_date: null,
    snippet: null,
    match_offsets: [],
  } as SearchRow
}

function makeBlockRow(id: string, content: string, pageId: string, snippet?: string): SearchRow {
  return {
    id,
    block_type: 'content',
    content,
    parent_id: null,
    page_id: pageId,
    position: 0,
    deleted_at: null,
    todo_state: null,
    priority: null,
    due_date: null,
    scheduled_date: null,
    snippet: snippet ?? null,
    match_offsets: [],
  } as SearchRow
}

function emptyPartition(): PartitionedResp['pages'] {
  return { items: [], next_cursor: null, has_more: false, total_count: null }
}

function partitionedResp(
  pages: ReadonlyArray<SearchRow>,
  blocks: ReadonlyArray<SearchRow>,
): PartitionedResp {
  return {
    pages: { items: [...pages], next_cursor: null, has_more: false, total_count: null },
    blocks: { items: [...blocks], next_cursor: null, has_more: false, total_count: null },
  }
}

let tagsOfSpace: TagCacheRow[] = []

function makeTag(id: string, name: string): TagCacheRow {
  return { tag_id: id, name, usage_count: 0, updated_at: '2026-01-01T00:00:00Z' }
}

beforeEach(() => {
  touch = false
  vi.clearAllMocks()
  // `clearAllMocks` wipes the mock implementation, so re-pin the
  // Default desktop viewport. Mobile tests override.
  mockedUseIsMobile.mockReturnValue(false)
  localStorage.clear()
  resetStore()
  // Recents now live in the zustand store (was `lib/recent-pages`).
  // Reset its in-memory state per test; `rawKeysMerged: true` skips the
  // raw-key migration during these renders.
  useRecentPagesStore.setState({
    recentPages: [],
    recentPagesBySpace: {},
    rawKeysMerged: true,
  })
  useTabsStore.setState({
    tabs: [{ id: '0', pageStack: [], label: '' }],
    activeTabIndex: 0,
  })
  useSpaceStore.setState({
    currentSpaceId: 'SPACE_TEST',
    availableSpaces: [{ id: 'SPACE_TEST', name: 'Test', accent_color: null }],
    isReady: true,
  })
  held.clear()
  seedBookmarks('SPACE_TEST', held)
  tagsOfSpace = []
  vi.mocked(invoke).mockImplementation(
    mockInvokeCommands({
      ...bookmarkInvokeHandlers(held),
      ...pageNameHandlers(),
      list_all_tags_in_space: () => tagsOfSpace,
      // A page row that stays chosen for a moment is read ahead.
      load_page_subtree: () => ({ blocks: [], truncated: false, total: 0 }),
      record_page_open: () => null,
      // Android's palette asks for it once.
      get_speech_status: () => 'Unsupported',
    }),
  )
  useNavigationStore.setState({ currentView: 'pages', selectedBlockId: null })
  // Default: empty partitions so tests that don't care about results still
  // render a non-crashing palette body.
  mockedSearchBlocksPartitioned.mockResolvedValue({
    pages: emptyPartition(),
    blocks: emptyPartition(),
  })
  mockedSearchBlocks.mockResolvedValue({
    items: [],
    next_cursor: null,
    has_more: false,
    total_count: null,
  })
})

afterEach(() => {
  resetStore()
  // #82 — the active-editor registry is a module singleton; clear it so
  // a registered mock can't leak into an unrelated test.
  setActiveEditor(null)
  localStorage.clear()
})

function openPalette(): void {
  act(() => {
    useCommandPaletteStore.getState().open$()
  })
}

const ORIGINAL_PLATFORM = navigator.platform

/** Have the palette open on Android for the rest of the test. */
function onAndroid(): void {
  const agent = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Android')
  __resetPlatformCacheForTests()
  onTestFinished(() => {
    agent.mockRestore()
    __resetPlatformCacheForTests()
  })
}

/** Force what `isMac()` reads; the describes that call it restore `ORIGINAL_PLATFORM`. */
function setPlatform(value: string): void {
  Object.defineProperty(navigator, 'platform', { value, configurable: true })
  __resetPlatformCacheForTests()
}

/** The mod key each platform's chips show for the catalog's `Ctrl`. */
const MOD_BY_PLATFORM = [
  ['Linux x86_64', 'Ctrl'],
  ['Win32', 'Ctrl'],
  ['MacIntel', '⌘'],
] as const

describe('CommandPalette — visibility', () => {
  it('renders nothing when the store is closed', () => {
    render(<CommandPalette />)
    expect(screen.queryByTestId('command-palette')).toBeNull()
  })

  it('mounts the dialog when the store flag opens', () => {
    render(<CommandPalette />)
    openPalette()
    expect(screen.getByTestId('command-palette')).toBeInTheDocument()
    expect(screen.getByTestId('command-palette-input')).toBeInTheDocument()
  })

  it('closes via Escape', async () => {
    render(<CommandPalette />)
    openPalette()
    await userEvent.keyboard('{Escape}')
    expect(useCommandPaletteStore.getState().open).toBe(false)
  })
})

/**
 * Recents are sourced from the zustand store (active space
 * `SPACE_TEST` in this suite), no longer raw `recent_pages:SPACE_TEST`
 * localStorage. Seed the per-space slice and read it back via the store.
 */
function seedRecentPagesStore(entries: PageRef[]): void {
  useRecentPagesStore.setState((s) => ({
    recentPagesBySpace: { ...s.recentPagesBySpace, SPACE_TEST: entries },
  }))
}

function readRecentPagesStore(): Array<{ id: string }> {
  const slice = useRecentPagesStore.getState().recentPagesBySpace['SPACE_TEST'] ?? []
  return slice.map((p) => ({ id: p.pageId }))
}

/**
 * The one bookmark list, the `bookmark` page property, as the backend
 * holds it: page id → sidebar number. The palette writes it through
 * `useStarredPages`, as the page header's button and the sidebar section do,
 * so this is what "bookmarked" means here — not a field on the recent entry.
 */
const held = new Map<string, number>()

describe('CommandPalette — empty state', () => {
  it('shows recent pages when no query is typed', () => {
    // Recents come from the store; seed the active SPACE_TEST slice.
    seedRecentPagesStore([
      { pageId: 'PAGE_RECENT', title: 'Recent Project', visitedAt: '2026-05-01T00:00:00Z' },
    ])
    render(<CommandPalette />)
    openPalette()
    expect(screen.getByText('Recent Project')).toBeInTheDocument()
    expect(screen.getByTestId('palette-recents-group')).toBeInTheDocument()
  })

  // A first open has no recents; the Navigate commands fill the panel.
  // Under the input's placeholder and the mode row's hint, with no third hint between.
  it('lists the Navigate commands, with no hint copy above them, when there are no recents', () => {
    render(<CommandPalette />)
    openPalette()
    expect(useCommandPaletteStore.getState().mode).toBe('search')
    expect(screen.getByTestId('palette-commands-navigate')).toBeInTheDocument()
    expect(screen.getByTestId('palette-cmd-go-pages')).toBeInTheDocument()
    expect(screen.queryByTestId('palette-commands-action')).toBeNull()
    // The sections of Settings would push it past the panel.
    expect(screen.queryByTestId('palette-cmd-settings-general')).toBeNull()
  })

  it('leaves the Navigate commands out once a recent page exists', () => {
    seedRecentPagesStore([
      { pageId: 'PAGE_RECENT', title: 'Recent Project', visitedAt: '2026-05-01T00:00:00Z' },
    ])
    render(<CommandPalette />)
    openPalette()
    expect(screen.getByTestId('palette-recents-group')).toBeInTheDocument()
    expect(screen.queryByTestId('palette-commands-navigate')).toBeNull()
  })

  it('leaves the phone search sheet empty below its input on a cold open', () => {
    mockedUseIsMobile.mockReturnValue(true)
    render(<CommandPalette />)
    openPalette()
    expect(screen.queryByTestId('palette-commands-navigate')).toBeNull()
  })

  // The one hint left names every prefix, the [[ link one included.
  it('names the [[ link prefix only where text is being edited', () => {
    render(<CommandPalette />)
    openPalette()
    const row = screen.getByTestId('palette-mode-row')
    expect(row).toHaveTextContent('>')
    expect(row).not.toHaveTextContent('[[')
    const focused = document.createElement('input')
    act(() => useCommandPaletteStore.setState({ previousFocusedElement: focused }))
    expect(row).toHaveTextContent('[[')
    const checkbox = Object.assign(document.createElement('input'), { type: 'checkbox' })
    act(() => useCommandPaletteStore.setState({ previousFocusedElement: checkbox }))
    expect(row).not.toHaveTextContent('[[')
  })

  it('runs a Navigate command from the welcome state', async () => {
    render(<CommandPalette />)
    openPalette()
    await userEvent.click(screen.getByTestId('palette-cmd-go-settings'))
    expect(useNavigationStore.getState().currentView).toBe('settings')
    expect(useCommandPaletteStore.getState().open).toBe(false)
  })

  it('passes a vitest-axe scan in the welcome state', async () => {
    const { container } = render(<CommandPalette />)
    openPalette()
    expect(screen.getByTestId('palette-commands-navigate')).toBeInTheDocument()
    expect(await axe(container)).toHaveNoViolations()
  })
})

describe('CommandPalette — recents bookmarking (Phase 4)', () => {
  it('clicking the bookmark button toggles the state without navigating', async () => {
    seedRecentPagesStore([{ pageId: 'PAGE_A', title: 'Alpha', visitedAt: '2026-05-19T00:00:00Z' }])
    render(<CommandPalette />)
    openPalette()
    const bookmark = await screen.findByTestId('palette-recent-bookmark-PAGE_A')
    fireEvent.click(bookmark)
    // Persisted to the shared bookmark list, not to the recent entry.
    await waitFor(() => expect([...held]).toEqual([['PAGE_A', 1]]))
    // The palette did NOT navigate away on the bookmark click.
    expect(useCommandPaletteStore.getState().open).toBe(true)
  })

  it('marks the bookmarked recent without reordering the list', async () => {
    seedRecentPagesStore([
      { pageId: 'PAGE_OLD', title: 'Older', visitedAt: '2026-01-01T00:00:00Z' },
      { pageId: 'PAGE_NEW', title: 'Newer', visitedAt: '2026-05-19T00:00:00Z' },
    ])
    held.set('PAGE_OLD', 1)
    seedBookmarks('SPACE_TEST', held)
    render(<CommandPalette />)
    openPalette()
    const old = await screen.findByTestId('palette-recent-PAGE_OLD')
    const fresh = await screen.findByTestId('palette-recent-PAGE_NEW')
    // Recents stay in MRU order — bookmarking no longer promotes a row
    // (compareDocumentPosition: 4 == DOCUMENT_POSITION_FOLLOWING).
    expect(old.compareDocumentPosition(fresh) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(old.getAttribute('data-bookmarked')).toBe('true')
    expect(fresh.getAttribute('data-bookmarked')).toBeNull()
  })
})

describe('CommandPalette — action menu (Phase 5)', () => {
  function seedRecents() {
    seedRecentPagesStore([{ pageId: 'PAGE_R', title: 'Recent', visitedAt: '2026-05-19T00:00:00Z' }])
  }

  it('names a recent journal day as the rest of the app does', async () => {
    seedRecentPagesStore([{ pageId: 'DAY', title: '2026-11-04', visitedAt: '' }])
    render(<CommandPalette />)
    openPalette()
    expect(await screen.findByTestId('palette-recent-DAY')).toHaveTextContent('Wed, Nov 4, 2026')
    expect(screen.getByTestId('palette-recent-bookmark-DAY')).toHaveAccessibleName(
      t('palette.bookmarkPage', { title: 'Wed, Nov 4, 2026' }),
    )
  })

  it('Tab on a focused recent row opens the action menu', async () => {
    seedRecents()
    render(<CommandPalette />)
    openPalette()
    await screen.findByTestId('palette-recent-PAGE_R')
    fireEvent.keyDown(screen.getByTestId('command-palette-input'), { key: 'Tab' })
    expect(await screen.findByTestId('palette-action-menu')).toBeInTheDocument()
    expect(screen.getByTestId('palette-action-open')).toBeInTheDocument()
    expect(screen.getByTestId('palette-action-open-new-tab')).toBeInTheDocument()
    expect(screen.getByTestId('palette-action-bookmark')).toBeInTheDocument()
  })

  it('Escape closes the action menu without closing the palette', async () => {
    seedRecents()
    render(<CommandPalette />)
    openPalette()
    await screen.findByTestId('palette-recent-PAGE_R')
    fireEvent.keyDown(screen.getByTestId('command-palette-input'), { key: 'Tab' })
    const menu = await screen.findByTestId('palette-action-menu')
    fireEvent.keyDown(menu, { key: 'Escape' })
    expect(screen.queryByTestId('palette-action-menu')).toBeNull()
    expect(useCommandPaletteStore.getState().open).toBe(true)
  })

  it('selecting "Open in new tab" opens the page in a background tab and closes', async () => {
    seedRecents()
    seedOneTab()
    render(<CommandPalette />)
    openPalette()
    await screen.findByTestId('palette-recent-PAGE_R')
    fireEvent.keyDown(screen.getByTestId('command-palette-input'), { key: 'Tab' })
    fireEvent.click(await screen.findByTestId('palette-action-open-new-tab'))
    expectOpenedBehind('PAGE_R', 'Recent')
    expect(useCommandPaletteStore.getState().open).toBe(false)
  })

  it('selecting "Bookmark" toggles the state', async () => {
    seedRecents()
    render(<CommandPalette />)
    openPalette()
    await screen.findByTestId('palette-recent-PAGE_R')
    fireEvent.keyDown(screen.getByTestId('command-palette-input'), { key: 'Tab' })
    fireEvent.click(await screen.findByTestId('palette-action-bookmark'))
    await waitFor(() => expect([...held]).toEqual([['PAGE_R', 1]]))
    // Action ran, menu closed; the palette stays open — bookmarking is not a nav action.
    expect(screen.queryByTestId('palette-action-menu')).toBeNull()
    expect(useCommandPaletteStore.getState().open).toBe(true)
  })

  it('Tab on a command-row is a no-op (no menu for command rows in v1)', async () => {
    render(<CommandPalette />)
    openPalette()
    fireEvent.click(screen.getByTestId('palette-mode-chip'))
    const cmd = await screen.findByTestId('palette-cmd-go-pages')
    cmd.setAttribute('aria-selected', 'true')
    fireEvent.keyDown(screen.getByTestId('command-palette-input'), { key: 'Tab' })
    expect(screen.queryByTestId('palette-action-menu')).toBeNull()
  })

  it('selecting "Copy page link" writes a pasteable [[ULID]] page link to clipboard (#1521)', async () => {
    seedRecents()
    render(<CommandPalette />)
    openPalette()
    await screen.findByTestId('palette-recent-PAGE_R')
    fireEvent.keyDown(screen.getByTestId('command-palette-input'), { key: 'Tab' })
    fireEvent.click(await screen.findByTestId('palette-action-copy-page-link'))
    // Must be the `[[ULID]]` link form, not the bare ULID (which
    // pastes as dead text).
    await waitFor(() => {
      expect(mockedWriteText).toHaveBeenCalledWith('[[PAGE_R]]')
      expect(mockedNotify.success).toHaveBeenCalledWith(t('palette.copyPageLinkSuccess'))
    })
  })

  it('shows a copy error when the clipboard wrapper rejects, and logs why', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
    seedRecents()
    const unavailable = new Error('clipboard unavailable')
    mockedWriteText.mockRejectedValueOnce(unavailable)
    render(<CommandPalette />)
    openPalette()
    await screen.findByTestId('palette-recent-PAGE_R')
    fireEvent.keyDown(screen.getByTestId('command-palette-input'), { key: 'Tab' })
    fireEvent.click(await screen.findByTestId('palette-action-copy-page-link'))
    await waitFor(() => {
      expect(mockedWriteText).toHaveBeenCalledWith('[[PAGE_R]]')
      expect(mockedNotify.error).toHaveBeenCalledWith(t('palette.copyFailed'))
    })
    expect(mockedNotify.success).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledWith(
      'CommandPalette',
      'clipboard write failed',
      { value: '[[PAGE_R]]' },
      unavailable,
    )
    warn.mockRestore()
  })

  it('selecting "Remove from recents" deletes the entry (Phase 5 expansion)', async () => {
    seedRecents()
    render(<CommandPalette />)
    openPalette()
    await screen.findByTestId('palette-recent-PAGE_R')
    fireEvent.keyDown(screen.getByTestId('command-palette-input'), { key: 'Tab' })
    fireEvent.click(await screen.findByTestId('palette-action-remove-from-recents'))
    expect(readRecentPagesStore().length).toBe(0)
    // Action ran, menu closed; palette stays open (not a navigation).
    expect(useCommandPaletteStore.getState().open).toBe(true)
  })

  it('selecting "Reveal in Pages view" seeds the filter and flips the view (Phase 5 expansion)', async () => {
    usePageBrowserFiltersStore.setState({ filtersBySpace: {}, nextAddId: 0 })
    seedRecents()
    render(<CommandPalette />)
    openPalette()
    await screen.findByTestId('palette-recent-PAGE_R')
    fireEvent.keyDown(screen.getByTestId('command-palette-input'), { key: 'Tab' })
    fireEvent.click(await screen.findByTestId('palette-action-reveal-in-pages'))
    expect(useNavigationStore.getState().pendingPageBrowserFilter).toBe('Recent')
    expect(useNavigationStore.getState().currentView).toBe('pages')
    expect(useCommandPaletteStore.getState().open).toBe(false)
    // Not a journal page, so the default "Exclude journal pages" chip stays.
    expect(
      selectPageFiltersForSpace(usePageBrowserFiltersStore.getState(), 'SPACE_TEST'),
    ).toHaveLength(1)
  })

  it('revealing a journal page drops the "Exclude journal pages" chip so it shows (#5370)', async () => {
    usePageBrowserFiltersStore.setState({ filtersBySpace: {}, nextAddId: 0 })
    seedRecentPagesStore([
      { pageId: 'PAGE_J', title: '2026-10-08', visitedAt: '2026-05-19T00:00:00Z' },
    ])
    render(<CommandPalette />)
    openPalette()
    await screen.findByTestId('palette-recent-PAGE_J')
    fireEvent.keyDown(screen.getByTestId('command-palette-input'), { key: 'Tab' })
    fireEvent.click(await screen.findByTestId('palette-action-reveal-in-pages'))
    expect(useNavigationStore.getState().pendingPageBrowserFilter).toBe('2026-10-08')
    expect(selectPageFiltersForSpace(usePageBrowserFiltersStore.getState(), 'SPACE_TEST')).toEqual(
      [],
    )
  })

  it('block-row menu surfaces "Copy block link" with the Roam syntax (Phase 5 expansion)', async () => {
    mockedSearchBlocksPartitioned.mockResolvedValue(
      partitionedResp(
        [makePageRow('PAGE_X', 'Alpha')],
        [makeBlockRow('BLOCK_42', 'alpha note', 'PAGE_X', 'alpha <mark>note</mark>')],
      ),
    )
    render(<CommandPalette />)
    openPalette()
    fireEvent.change(screen.getByTestId('command-palette-input'), { target: { value: 'alpha' } })
    // Wait for the IPC to fire AND the search results to render before
    // looking for the block row — without this the findByTestId can
    // time out on a cold mock pipeline.
    await waitFor(() => {
      expect(mockedSearchBlocksPartitioned).toHaveBeenCalled()
    })
    const blockRow = await waitFor(() => screen.getByTestId('palette-block-BLOCK_42'), {
      timeout: 2000,
    })
    fireEvent.pointerMove(blockRow)
    fireEvent.keyDown(screen.getByTestId('command-palette-input'), { key: 'Tab' })
    fireEvent.click(await screen.findByTestId('palette-action-copy-block-link'))
    await waitFor(() => {
      expect(mockedWriteText).toHaveBeenCalledWith('((BLOCK_42))')
      expect(mockedNotify.success).toHaveBeenCalledWith(t('palette.copyLinkSuccess'))
    })
  })

  it('arrow-down inside the menu advances focus through the actions', async () => {
    seedRecents()
    render(<CommandPalette />)
    openPalette()
    await screen.findByTestId('palette-recent-PAGE_R')
    fireEvent.keyDown(screen.getByTestId('command-palette-input'), { key: 'Tab' })
    // First action is auto-focused on mount.
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByTestId('palette-action-open'))
    })
    fireEvent.keyDown(screen.getByTestId('palette-action-open'), { key: 'ArrowDown' })
    expect(document.activeElement).toBe(screen.getByTestId('palette-action-open-new-tab'))
  })

  it('Enter in the menu runs the action and not the lit row behind it', async () => {
    seedRecents()
    seedOneTab()
    render(<CommandPalette />)
    openPalette()
    await screen.findByTestId('palette-recent-PAGE_R')
    await userEvent.keyboard('{Tab}{End}')
    expect(screen.getByTestId('palette-action-remove-from-recents')).toHaveFocus()
    await userEvent.keyboard('{Enter}')
    expect(screen.queryByTestId('palette-recent-PAGE_R')).toBeNull()
    expect(screen.getByTestId('command-palette-input')).toHaveFocus()
    expect(useTabsStore.getState().tabs[0]?.pageStack.at(-1)?.pageId).toBe('CUR')
    expect(useCommandPaletteStore.getState().open).toBe(true)
  })

  it('Enter held on an action does not go on to the lit row', async () => {
    seedRecentPagesStore([
      { pageId: 'PAGE_R', title: 'Recent', visitedAt: '2026-05-19T00:00:00Z' },
      { pageId: 'PAGE_S', title: 'Second', visitedAt: '2026-05-18T00:00:00Z' },
    ])
    seedOneTab()
    render(<CommandPalette />)
    openPalette()
    await screen.findByTestId('palette-recent-PAGE_R')
    await userEvent.keyboard('{Tab}{End}{Enter}')
    const input = screen.getByTestId('command-palette-input')
    expect(input).toHaveFocus()
    fireEvent.keyDown(input, { key: 'Enter', repeat: true })
    expect(useTabsStore.getState().tabs[0]?.pageStack.at(-1)?.pageId).toBe('CUR')
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(useTabsStore.getState().tabs[0]?.pageStack.at(-1)?.pageId).toBe('PAGE_S')
  })

  it.each(['o', 't'])('Ctrl+%s, which goes back to the search, closes the menu', async (key) => {
    seedRecents()
    renderHook(() => useAppKeyboardShortcuts({ t, isTouchPhone: false }))
    render(<CommandPalette />)
    openPalette()
    await screen.findByTestId('palette-recent-PAGE_R')
    await userEvent.keyboard('{Tab}')
    expect(screen.getByRole('menu')).toBeInTheDocument()
    await userEvent.keyboard(`{Control>}${key}{/Control}`)
    expect(screen.queryByRole('menu')).toBeNull()
    expect(screen.getByTestId('command-palette-input')).toHaveFocus()
  })

  it('a right click opens the menu of the row under it, which it lights', async () => {
    seedRecentPagesStore([
      { pageId: 'PAGE_R', title: 'Recent', visitedAt: '2026-05-19T00:00:00Z' },
      { pageId: 'PAGE_S', title: 'Second', visitedAt: '2026-05-18T00:00:00Z' },
    ])
    seedOneTab()
    render(<CommandPalette />)
    openPalette()
    const rows = await screen.findAllByTestId(/^palette-recent-PAGE_/)
    const unlit = rows.find((row) => row.getAttribute('aria-selected') !== 'true')
    expect(fireEvent.contextMenu(unlit as HTMLElement)).toBe(false)
    expect(unlit).toHaveAttribute('aria-selected', 'true')
    fireEvent.click(await screen.findByTestId('palette-action-open'))
    expect(useTabsStore.getState().tabs[0]?.pageStack.at(-1)?.title).toBe(
      unlit?.dataset['testid'] === 'palette-recent-PAGE_R' ? 'Recent' : 'Second',
    )
  })

  it('a hold on a touch phone offers no new tab, which it does not show', async () => {
    touch = true
    mockedUseIsMobile.mockReturnValue(true)
    seedRecents()
    render(<CommandPalette />)
    openPalette()
    fireEvent.contextMenu(await screen.findByTestId('palette-recent-PAGE_R'))
    expect(await screen.findByTestId('palette-action-open')).toBeInTheDocument()
    expect(screen.queryByTestId('palette-action-open-new-tab')).toBeNull()
  })

  it('leaves a right click on a command, which has no menu, to the browser', () => {
    render(<CommandPalette />)
    openPalette()
    expect(fireEvent.contextMenu(screen.getByTestId('palette-cmd-go-settings'))).toBe(true)
    expect(screen.queryByTestId('palette-action-menu')).toBeNull()
  })
})

describe('CommandPalette — partitioned query', () => {
  it('fires a single searchBlocksPartitioned call per keystroke', async () => {
    mockedSearchBlocksPartitioned.mockResolvedValue(
      partitionedResp(
        [makePageRow('PAGE_A', 'Alpha')],
        [makeBlockRow('B1', 'alpha mention', 'PAGE_A')],
      ),
    )

    render(<CommandPalette />)
    openPalette()
    const input = screen.getByTestId('command-palette-input')
    fireEvent.change(input, { target: { value: 'alpha' } })

    await waitFor(() => {
      // Only ONE IPC per debounce window — the old design fired two
      // Parallel calls; collapses them.
      expect(mockedSearchBlocksPartitioned).toHaveBeenCalled()
      const call = mockedSearchBlocksPartitioned.mock.calls.at(-1)?.[0]
      expect(call).toBeDefined()
      expect(call?.query).toBe('alpha')
      // The wrapper sets a page/block split with both partitions populated.
      expect(call?.pageLimit).toBeGreaterThan(0)
      expect(call?.blockLimit).toBeGreaterThan(0)
    })

    await waitFor(() => {
      expect(screen.getByTestId('palette-page-header-PAGE_A')).toBeInTheDocument()
    })
  })

  it('shows a journal page result in the journal date format (#6544)', async () => {
    localStorage.setItem('journal-date-format', 'dd/MM/yyyy')
    mockedSearchBlocksPartitioned.mockResolvedValue(
      partitionedResp([makePageRow('DAY', '2026-11-11')], []),
    )

    render(<CommandPalette />)
    openPalette()
    fireEvent.change(screen.getByTestId('command-palette-input'), {
      target: { value: '2026-11' },
    })

    expect(await screen.findByTestId('palette-page-header-DAY')).toHaveTextContent('11/11/2026')
  })

  // A block row carries only its page's id: the title comes from the resolve cache.
  it("titles a page that matched by its blocks alone with the page's title", async () => {
    const navigateToPage = vi.fn()
    useTabsStore.setState({ navigateToPage })
    useResolveStore.setState({ cache: new Map(), version: 0 })
    useResolveStore.getState().batchSet([{ id: 'DAY', title: '2026-11-11', deleted: false }])
    localStorage.setItem('journal-date-format', 'dd/MM/yyyy')
    mockedSearchBlocksPartitioned.mockResolvedValue(
      partitionedResp([], [makeBlockRow('B1', 'Buy groceries', 'DAY')]),
    )

    render(<CommandPalette />)
    openPalette()
    fireEvent.change(screen.getByTestId('command-palette-input'), {
      target: { value: 'groceries' },
    })

    const header = await screen.findByTestId('palette-page-header-DAY')
    expect(header).toHaveTextContent(/^11\/11\/2026$/)
    await userEvent.click(header)
    expect(navigateToPage).toHaveBeenCalledWith('DAY', '2026-11-11', undefined)
  })

  // With no snippet, a row shows the text its block renders, not the Markdown.
  it("shows a snippet-less block row as the block's plain text", async () => {
    useResolveStore.setState({ cache: new Map(), version: 0 })
    const linked = '00000000000000000000GARDEN'
    useResolveStore.getState().batchSet([{ id: linked, title: 'Garden', deleted: false }])
    mockedSearchBlocksPartitioned.mockResolvedValue(
      partitionedResp(
        [makePageRow('PAGE_A', 'Alpha')],
        [makeBlockRow('B1', `**Use the search** panel, see [[${linked}]]`, 'PAGE_A')],
      ),
    )

    render(<CommandPalette />)
    openPalette()
    fireEvent.change(screen.getByTestId('command-palette-input'), {
      target: { value: 'search' },
    })

    expect(await screen.findByTestId('palette-block-B1')).toHaveTextContent(
      /^Use the search panel, see Garden$/,
    )
  })

  it('discards stale responses via the generation counter', async () => {
    // Use fake timers so we can manually drive both debounce windows —
    // without this, the second `fireEvent.change` simply replaces the
    // in-flight debounce and only ONE IPC fires.
    vi.useFakeTimers()

    let firstResolve: (v: PartitionedResp) => void = () => {}
    const firstPromise = new Promise<PartitionedResp>((resolve) => {
      firstResolve = resolve
    })
    mockedSearchBlocksPartitioned
      // First debounce window's call hangs on `firstPromise`, simulating
      // an in-flight backend that doesn't resolve before the user types
      // again.
      .mockImplementationOnce(() => firstPromise)
      // Subsequent calls resolve immediately to the fresh result set.
      .mockResolvedValue(partitionedResp([makePageRow('PAGE_FRESH', 'Fresh')], []))

    render(<CommandPalette />)
    openPalette()
    const input = screen.getByTestId('command-palette-input')

    // Stale keystroke — flush the 80 ms debounce so the IPC fires
    // (hanging on `firstPromise`).
    fireEvent.change(input, { target: { value: 'stale' } })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100)
    })

    // Fresh keystroke — flush the 80 ms debounce so the second IPC
    // fires (resolving via `mockResolvedValue`).
    fireEvent.change(input, { target: { value: 'fresh' } })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100)
    })

    vi.useRealTimers()
    await waitFor(() => {
      expect(screen.getByTestId('palette-page-header-PAGE_FRESH')).toBeInTheDocument()
    })

    // Release the stale promise. Anchor the flush to the promise the guard
    // itself awaits — `await firstPromise` settles the response chain
    // deterministically — instead of a fixed real-timer window that could pass
    // for the wrong reason if a reintroduced stale render flushed later. Its
    // response carries the older generation counter and must NOT appear.
    await act(async () => {
      firstResolve(partitionedResp([makePageRow('PAGE_STALE', 'Stale')], []))
      await firstPromise
    })
    await act(async () => {})
    // Positive settle signal: the FRESH result is still the one shown…
    expect(screen.getByTestId('palette-page-header-PAGE_FRESH')).toBeInTheDocument()
    // …and the stale response never rendered.
    expect(screen.queryByTestId('palette-page-header-PAGE_STALE')).toBeNull()
  })

  it('stops loading when the space goes while a search is on its way, whose answer comes too late', async () => {
    let answer: (found: ReturnType<typeof partitionedResp>) => void = () => {}
    mockedSearchBlocksPartitioned.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve
      }),
    )
    render(<CommandPalette />)
    openPalette()
    fireEvent.change(screen.getByTestId('command-palette-input'), { target: { value: 'plan' } })
    await waitFor(() => expect(mockedSearchBlocksPartitioned).toHaveBeenCalled())
    expect(screen.getByTestId('palette-loading-shimmer')).toBeInTheDocument()

    act(() => {
      useSpaceStore.setState({ currentSpaceId: null })
    })
    expect(screen.queryByTestId('palette-loading-shimmer')).toBeNull()

    await act(async () => answer(partitionedResp([makePageRow('PAGE_LATE', 'Plan')], [])))
    expect(screen.queryByTestId('palette-page-header-PAGE_LATE')).toBeNull()
  })

  it('does not repopulate stale results after the input is cleared mid-flight (#736)', async () => {
    // The empty-query early-return must bump the generation guard and
    // drop `loading`: clearing the input does NOT fire a new IPC, so
    // without the bump the previous keystroke's in-flight response still
    // passes `isCurrent` and repopulates results UNDER the recents /
    // welcome empty state.
    vi.useFakeTimers()

    let firstResolve: (v: PartitionedResp) => void = () => {}
    const firstPromise = new Promise<PartitionedResp>((resolve) => {
      firstResolve = resolve
    })
    mockedSearchBlocksPartitioned.mockImplementationOnce(() => firstPromise)

    render(<CommandPalette />)
    openPalette()
    const input = screen.getByTestId('command-palette-input')

    // Keystroke — flush the 80 ms debounce so the IPC fires (hanging).
    fireEvent.change(input, { target: { value: 'stale' } })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100)
    })
    expect(mockedSearchBlocksPartitioned).toHaveBeenCalledTimes(1)
    // The hung IPC keeps the loading shimmer up…
    expect(screen.getByTestId('palette-loading-shimmer')).toBeInTheDocument()

    // …until the user clears the input mid-flight: the empty-query path
    // is synchronous (no debounce), clears results, and must drop the
    // shimmer immediately.
    fireEvent.change(input, { target: { value: '' } })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100)
    })
    vi.useRealTimers()
    expect(screen.queryByTestId('palette-loading-shimmer')).toBeNull()

    // The cleared keystroke fired no new IPC.
    expect(mockedSearchBlocksPartitioned).toHaveBeenCalledTimes(1)

    // Release the in-flight response. Anchor the flush to the promise the guard
    // awaits (`await firstPromise`) rather than a fixed real-timer window that
    // could pass for the wrong reason if a reintroduced stale render flushed
    // later. Its generation was invalidated by the clear, so it must NOT
    // repopulate the list.
    await act(async () => {
      firstResolve(partitionedResp([makePageRow('PAGE_STALE', 'Stale')], []))
      await firstPromise
    })
    await act(async () => {})
    // Positive settle signal: the cleared empty-state stays stable (no shimmer)
    // and the stale response never repopulated the list.
    expect(screen.queryByTestId('palette-loading-shimmer')).toBeNull()
    expect(screen.queryByTestId('palette-page-header-PAGE_STALE')).toBeNull()
  })

  it('does not repopulate stale results after a mid-flight mode switch (#736)', async () => {
    // Same race, different exit: leaving search mode (mode chip / `>`
    // prefix) fires no new IPC either, so the `mode !== 'search'`
    // early-return must also bump the generation guard. Without it the
    // in-flight response lands silently while the commands body is
    // shown, then flashes as stale groups when the user toggles back
    // to search.
    vi.useFakeTimers()

    let firstResolve: (v: PartitionedResp) => void = () => {}
    const firstPromise = new Promise<PartitionedResp>((resolve) => {
      firstResolve = resolve
    })
    mockedSearchBlocksPartitioned.mockImplementationOnce(() => firstPromise)

    render(<CommandPalette />)
    openPalette()
    const input = screen.getByTestId('command-palette-input')

    // Keystroke — flush the 80 ms debounce so the IPC fires (hanging).
    fireEvent.change(input, { target: { value: 'stale' } })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100)
    })
    expect(mockedSearchBlocksPartitioned).toHaveBeenCalledTimes(1)

    // Toggle to commands mode mid-flight (no new search IPC fires)…
    fireEvent.click(screen.getByTestId('palette-mode-chip'))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100)
    })

    // …and let the in-flight response land while the commands body is
    // shown. Its generation was invalidated by the mode switch, so it
    // must NOT update pages/blocks behind the commands view.
    await act(async () => {
      firstResolve(partitionedResp([makePageRow('PAGE_STALE', 'Stale')], []))
      await vi.advanceTimersByTimeAsync(10)
    })

    // Toggling back to search must not flash the stale group — assert
    // BEFORE flushing the debounce, i.e. before any new fetch could
    // overwrite a (buggy) stale repopulation.
    fireEvent.click(screen.getByTestId('palette-mode-chip'))
    expect(screen.queryByTestId('palette-page-header-PAGE_STALE')).toBeNull()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(200)
    })
    vi.useRealTimers()
    expect(screen.queryByTestId('palette-page-header-PAGE_STALE')).toBeNull()
  })
})

describe('CommandPalette — caps and surplus pill', () => {
  it('caps groups at 8 and matches per group at 2', () => {
    // Use the pure helper so we don't have to drive 12 simultaneous
    // FTS-mock responses. The cap logic is the same as what the
    // component invokes per render.
    const pages = Array.from({ length: 12 }).map((_, i) => makePageRow(`PAGE_${i}`, `Page ${i}`))
    const blocks: SearchRow[] = []
    for (let i = 0; i < 12; i++) {
      // Three matches per page → cap to 2 + surplus 1.
      blocks.push(
        makeBlockRow(`B${i}_0`, 'm0', `PAGE_${i}`),
        makeBlockRow(`B${i}_1`, 'm1', `PAGE_${i}`),
        makeBlockRow(`B${i}_2`, 'm2', `PAGE_${i}`),
      )
    }
    const groups = mergeAndRankGroups(pages, blocks, 'page', {})
    expect(groups.length).toBe(8)
    for (const g of groups) {
      expect(g.matches.length).toBeLessThanOrEqual(2)
      expect(g.surplus).toBeGreaterThanOrEqual(1)
    }
  })
})

describe('CommandPalette — keyboard navigation', () => {
  it('Enter fires navigateToPage on the first result (cmdk owns the active descendant)', async () => {
    // cmdk owns the `aria-activedescendant` value and updates it as
    // the user arrows through the list. We don't pin a specific
    // descendant id (that's an implementation detail of cmdk); instead
    // we verify the side effect: Enter triggers `navigateToPage` with
    // the highlighted item's args. The first item is auto-selected by
    // cmdk on render.
    const navigateToPage = vi.fn()
    useTabsStore.setState({ navigateToPage })
    mockedSearchBlocksPartitioned.mockResolvedValue(
      partitionedResp([makePageRow('PAGE_A', 'Alpha'), makePageRow('PAGE_B', 'Bravo')], []),
    )
    render(<CommandPalette />)
    openPalette()
    const input = screen.getByTestId('command-palette-input')
    fireEvent.change(input, { target: { value: 'zzz' } })
    await waitFor(() => {
      expect(screen.getByTestId('palette-page-header-PAGE_A')).toBeInTheDocument()
      expect(screen.getByTestId('palette-page-header-PAGE_B')).toBeInTheDocument()
    })
    await userEvent.keyboard('{Enter}')
    expect(navigateToPage).toHaveBeenCalledTimes(1)
    // First item is auto-highlighted; arrow nav is cmdk-owned but we
    // don't assert the specific order here (the 4-band ranking ties
    // Alpha + Bravo at the same score and either may sort first).
    const call = navigateToPage.mock.calls[0]
    if (call == null) throw new Error('navigateToPage was not called')
    const [pageId, title] = call
    expect(['PAGE_A', 'PAGE_B']).toContain(pageId)
    expect(['Alpha', 'Bravo']).toContain(title)
  })
})

describe('CommandPalette — click semantics', () => {
  it('plain Enter navigates the active tab', async () => {
    const navigateToPage = vi.fn()
    useTabsStore.setState({ navigateToPage })
    mockedSearchBlocksPartitioned.mockResolvedValue(
      partitionedResp([makePageRow('PAGE_A', 'Alpha')], []),
    )
    render(<CommandPalette />)
    openPalette()
    const input = screen.getByTestId('command-palette-input')
    fireEvent.change(input, { target: { value: 'alpha' } })
    await waitFor(() => {
      expect(screen.getByTestId('palette-page-header-PAGE_A')).toBeInTheDocument()
    })
    await userEvent.keyboard('{Enter}')
    expect(navigateToPage).toHaveBeenCalledWith('PAGE_A', 'Alpha', undefined)
  })

  it.each([{ metaKey: true }, { ctrlKey: true }])(
    'Enter with %o opens the page in a background tab, leaving the active one',
    async (modifier) => {
      seedOneTab()
      mockedSearchBlocksPartitioned.mockResolvedValue(
        partitionedResp([makePageRow('PAGE_A', 'Alpha')], []),
      )
      render(<CommandPalette />)
      openPalette()
      const input = screen.getByTestId('command-palette-input')
      fireEvent.change(input, { target: { value: 'alpha' } })
      await waitFor(() => {
        expect(screen.getByTestId('palette-page-header-PAGE_A')).toBeInTheDocument()
      })
      // The component's new-tab detector lives on the `<CommandList>` /
      // `<CommandInput>` wrappers (cmdk's `onSelect` doesn't expose
      // modifier keys). Firing keyDown on the input bubbles up through
      // the wrapper handler before cmdk's internal Enter handler fires.
      fireEvent.keyDown(input, { key: 'Enter', ...modifier })
      expectOpenedBehind('PAGE_A', 'Alpha')
      expect(useCommandPaletteStore.getState().open).toBe(false)
    },
  )

  it('a middle click on a page or a block opens it behind', async () => {
    seedOneTab()
    mockedSearchBlocksPartitioned.mockResolvedValue(
      partitionedResp(
        [makePageRow('PAGE_A', 'Alpha')],
        [makeBlockRow('BLOCK_42', 'alpha note', 'PAGE_A')],
      ),
    )
    render(<CommandPalette />)
    openPalette()
    fireEvent.change(screen.getByTestId('command-palette-input'), { target: { value: 'alpha' } })
    const block = await screen.findByTestId('palette-block-BLOCK_42')
    fireEvent(block, new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 }))
    expectOpenedBehind('PAGE_A', 'Alpha')
    expect(useCommandPaletteStore.getState().open).toBe(false)
  })

  it('a finger that scrolls the results takes the focus off the field', async () => {
    mockedSearchBlocksPartitioned.mockResolvedValue(
      partitionedResp([makePageRow('PAGE_A', 'Alpha')], []),
    )
    render(<CommandPalette />)
    openPalette()
    const input = screen.getByTestId('command-palette-input')
    act(() => input.focus())
    fireEvent.change(input, { target: { value: 'alpha' } })
    fireEvent.touchMove(await screen.findByTestId('palette-page-header-PAGE_A'), {
      changedTouches: [{ clientX: 0, clientY: 0 }],
    })
    expect(input).not.toHaveFocus()
  })

  describe('opened for a new tab (Ctrl+T)', () => {
    /** The palette with one page and one block on screen, over one open tab. */
    async function openForNewTab(newTab = true) {
      seedOneTab()
      mockedSearchBlocksPartitioned.mockResolvedValue(
        partitionedResp(
          [makePageRow('PAGE_A', 'Alpha')],
          [makeBlockRow('BLOCK_42', 'alpha note', 'PAGE_A')],
        ),
      )
      render(<CommandPalette />)
      openPalette()
      act(() => useCommandPaletteStore.setState({ newTab }))
      fireEvent.change(screen.getByTestId('command-palette-input'), { target: { value: 'alpha' } })
      await screen.findByTestId('palette-block-BLOCK_42')
    }
    const openTabs = () => useTabsStore.getState().tabs.map((tab) => tab.pageStack.at(-1)?.pageId)

    it('opens the page in front, in a new tab', async () => {
      await openForNewTab()
      fireEvent.click(screen.getByTestId('palette-page-header-PAGE_A'))

      expect(openTabs()).toEqual(['CUR', 'PAGE_A'])
      expect(useTabsStore.getState().activeTabIndex).toBe(1)
      expect(useCommandPaletteStore.getState().open).toBe(false)
    })

    it('opens a block result in front, on the block', async () => {
      await openForNewTab()
      fireEvent.click(screen.getByTestId('palette-block-BLOCK_42'))

      expect(openTabs()).toEqual(['CUR', 'PAGE_A'])
      expect(useTabsStore.getState().activeTabIndex).toBe(1)
      expect(useNavigationStore.getState().selectedBlockId).toBe('BLOCK_42')
    })

    it.each([
      ['palette-block-BLOCK_42', ['alpha']],
      ['palette-page-header-PAGE_A', []],
    ])('remembers the words a block was found by, not a page’s name: %s', async (row, words) => {
      await openForNewTab()
      fireEvent.click(screen.getByTestId(row))
      expect(getRecentSearches()).toEqual(words)
    })

    it('leaves Ctrl+click opening behind', async () => {
      await openForNewTab()
      fireEvent.click(screen.getByTestId('palette-page-header-PAGE_A'), { ctrlKey: true })

      expect(openTabs()).toEqual(['CUR', 'PAGE_A'])
      expect(useTabsStore.getState().activeTabIndex).toBe(0)
    })

    it.each([
      { newTab: true, footer: t('palette.footerHintOpenNewTab'), hints: 0 },
      { newTab: false, footer: t('palette.footerHintNewTab'), hints: 2 },
    ])('names its keys with newTab $newTab', async ({ newTab, footer, hints }) => {
      await openForNewTab(newTab)
      expect(screen.getByTestId('palette-footer-hint')).toHaveTextContent(footer)

      screen.getByTestId('palette-page-header-PAGE_A').setAttribute('aria-selected', 'true')
      fireEvent.keyDown(screen.getByTestId('command-palette-input'), { key: 'Tab' })
      const menu = await screen.findByTestId('palette-action-menu')
      expect(within(menu).queryAllByText(/↵|Enter/)).toHaveLength(hints)
    })

    it('passes the new tab on to the New page dialog', async () => {
      const asked: NewPageRequest[] = []
      const listener = (e: Event) => asked.push((e as CustomEvent<NewPageRequest>).detail)
      window.addEventListener(OPEN_NEW_PAGE_DIALOG_EVENT, listener)
      try {
        render(<CommandPalette />)
        openPalette()
        act(() => useCommandPaletteStore.setState({ newTab: true }))
        fireEvent.change(screen.getByTestId('command-palette-input'), {
          target: { value: 'Harbour' },
        })
        fireEvent.click(await screen.findByTestId('palette-create-page'))

        openPalette()
        act(() => useCommandPaletteStore.setState({ newTab: true, mode: 'commands' }))
        fireEvent.click(await screen.findByTestId('palette-cmd-create-new-page'))
      } finally {
        window.removeEventListener(OPEN_NEW_PAGE_DIALOG_EVENT, listener)
      }
      expect(asked).toEqual([
        { title: 'Harbour', newTab: true },
        { title: '', newTab: true },
      ])
    })
  })

  it('a Ctrl+click on a recent page opens it in a background tab', async () => {
    seedRecentPagesStore([{ pageId: 'PAGE_R', title: 'Recent', visitedAt: '2026-05-19T00:00:00Z' }])
    seedOneTab()
    render(<CommandPalette />)
    openPalette()

    fireEvent.click(await screen.findByTestId('palette-recent-PAGE_R'), { ctrlKey: true })

    expectOpenedBehind('PAGE_R', 'Recent')
  })

  it('a Ctrl+click on a block result opens its page behind, on the block once in front', async () => {
    seedOneTab()
    mockedSearchBlocksPartitioned.mockResolvedValue(
      partitionedResp(
        [makePageRow('PAGE_X', 'Alpha')],
        [makeBlockRow('BLOCK_42', 'alpha note', 'PAGE_X')],
      ),
    )
    render(<CommandPalette />)
    openPalette()
    fireEvent.change(screen.getByTestId('command-palette-input'), { target: { value: 'alpha' } })

    fireEvent.click(await screen.findByTestId('palette-block-BLOCK_42'), { ctrlKey: true })

    expect(useTabsStore.getState().activeTabIndex).toBe(0)
    expect(useTabsStore.getState().tabs[1]?.pageStack.map((entry) => entry.pageId)).toEqual([
      'PAGE_X',
    ])
    useTabsStore.getState().switchTab(1)
    expect(useNavigationStore.getState().selectedBlockId).toBe('BLOCK_42')
  })

  it('on a touch phone, which shows no tabs, Ctrl+Enter opens the page in place', async () => {
    mockedUseIsMobile.mockReturnValue(true)
    touch = true
    seedOneTab()
    const navigateToPage = vi.fn()
    useTabsStore.setState({ navigateToPage })
    mockedSearchBlocksPartitioned.mockResolvedValue(
      partitionedResp([makePageRow('PAGE_A', 'Alpha')], []),
    )
    render(<CommandPalette />)
    openPalette()
    const input = screen.getByTestId('command-palette-input')
    fireEvent.change(input, { target: { value: 'alpha' } })
    await waitFor(() => {
      expect(screen.getByTestId('palette-page-header-PAGE_A')).toBeInTheDocument()
    })
    // The component's new-tab detector lives on the `<CommandList>` /
    // `<CommandInput>` wrappers (cmdk's `onSelect` doesn't expose
    // modifier keys). Firing keyDown on the input bubbles up through
    // the wrapper handler before cmdk's internal Enter handler fires.
    fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true })
    expect(navigateToPage).toHaveBeenCalledWith('PAGE_A', 'Alpha', undefined)
    expect(useTabsStore.getState().tabs).toHaveLength(1)
  })
})

describe('CommandPalette — escalation footer', () => {
  it('hands off pendingViewQuery and flips the view', async () => {
    render(<CommandPalette />)
    openPalette()
    const input = screen.getByTestId('command-palette-input')
    fireEvent.change(input, { target: { value: 'escalate' } })
    await waitFor(() => {
      expect(screen.getByTestId('palette-escalation-footer')).toBeInTheDocument()
    })
    fireEvent.click(screen.getByTestId('palette-escalation-footer'))
    expect(useCommandPaletteStore.getState().pendingViewQuery).toBe('escalate')
    expect(useNavigationStore.getState().currentView).toBe('search')
    expect(useCommandPaletteStore.getState().open).toBe(false)
  })

  // A touch tablet (not a phone's sheet) with no hardware keyboard.
  it('shows no keys on a touch tablet with no hardware keyboard', async () => {
    touch = true
    _resetHardwareKeyboardLatchForTests()
    render(<CommandPalette />)
    openPalette()
    fireEvent.change(screen.getByTestId('command-palette-input'), {
      target: { value: 'escalate' },
    })
    const escalate = await screen.findByTestId('palette-escalation-footer')
    expect(escalate.querySelector('kbd')).toBeNull()
    expect(screen.queryByTestId('palette-footer-hint')).not.toBeInTheDocument()
  })
})

// ───────────────────────────────────────────────────────────────────
// Mobile "Filters & regex" escalation CTA
// ───────────────────────────────────────────────────────────────────

describe('CommandPalette — mobile escalation CTA ', () => {
  it('renders the always-visible CTA in the all-pages sheet with an EMPTY query', async () => {
    mockedUseIsMobile.mockReturnValue(true)
    render(<CommandPalette />)
    openPalette()
    // No keystroke — the query is empty (cold open). The CTA must
    // still surface so touch users discover filters / regex / history.
    const cta = await screen.findByTestId('palette-escalation-footer')
    expect(cta).toBeInTheDocument()
    expect(screen.getByText('Filters & regex')).toBeInTheDocument()
    expect(screen.getByText('Open full search')).toBeInTheDocument()
    expect(cta).toHaveAttribute('aria-label', 'Open full search for filters, regex, and history')
  })

  it('tapping the CTA hands off the (possibly empty) query, flips the view, and closes', async () => {
    mockedUseIsMobile.mockReturnValue(true)
    const user = userEvent.setup()
    render(<CommandPalette />)
    openPalette()
    const cta = await screen.findByTestId('palette-escalation-footer')
    await user.click(cta)
    expect(useCommandPaletteStore.getState().pendingViewQuery).toBe('')
    expect(useNavigationStore.getState().currentView).toBe('search')
    expect(useCommandPaletteStore.getState().open).toBe(false)
  })

  it('forwards a typed query when the CTA is tapped on mobile', async () => {
    mockedUseIsMobile.mockReturnValue(true)
    render(<CommandPalette />)
    openPalette()
    const input = screen.getByTestId('command-palette-input')
    fireEvent.change(input, { target: { value: 'todo' } })
    const cta = await screen.findByTestId('palette-escalation-footer')
    fireEvent.click(cta)
    expect(useCommandPaletteStore.getState().pendingViewQuery).toBe('todo')
    expect(useNavigationStore.getState().currentView).toBe('search')
  })

  it.each(['todo', 'todo '])('comes once for %j, with the results', async (value) => {
    mockedUseIsMobile.mockReturnValue(true)
    let answer = (): void => {}
    mockedSearchBlocksPartitioned.mockImplementation(async () => {
      await new Promise<void>((resolve) => (answer = resolve))
      return { pages: emptyPartition(), blocks: emptyPartition() }
    })
    render(<CommandPalette />)
    openPalette()
    fireEvent.change(screen.getByTestId('command-palette-input'), { target: { value } })
    const shown: Element[] = []
    const observer = new MutationObserver((records) => {
      for (const node of records.flatMap(({ addedNodes }) => [...addedNodes])) {
        if (node instanceof Element && node.matches('[data-testid="palette-escalation-footer"]'))
          shown.push(node)
      }
    })
    observer.observe(document.body, { childList: true, subtree: true })
    onTestFinished(() => observer.disconnect())

    await waitFor(() => expect(mockedSearchBlocksPartitioned).toHaveBeenCalled())
    await act(async () => answer())

    expect(shown).toEqual([await screen.findByTestId('palette-escalation-footer')])
  })

  it('does NOT leak the mobile CTA onto desktop — the inline footer stays query-gated', async () => {
    // Desktop default (useIsMobile=false). With an empty query there is
    // no escalation affordance at all; the inline cmdk footer only
    // appears once a query yields results / a no-results state.
    render(<CommandPalette />)
    openPalette()
    expect(screen.queryByTestId('palette-escalation-footer')).toBeNull()
    expect(screen.queryByText('Filters & regex')).toBeNull()
    // Type a query → the desktop inline footer (the muted cmdk row,
    // NOT the mobile two-line box) appears.
    const input = screen.getByTestId('command-palette-input')
    fireEvent.change(input, { target: { value: 'escalate' } })
    await waitFor(() => {
      expect(screen.getByTestId('palette-escalation-footer')).toBeInTheDocument()
    })
    // The desktop footer never renders the mobile CTA title/hint.
    expect(screen.queryByText('Filters & regex')).toBeNull()
    expect(screen.queryByText('Open full search')).toBeNull()
  })

  it('passes a vitest-axe scan with the mobile CTA rendered (empty query)', async () => {
    mockedUseIsMobile.mockReturnValue(true)
    const { container } = render(<CommandPalette />)
    openPalette()
    await screen.findByTestId('palette-escalation-footer')
    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })
})

describe('CommandPalette — [[page]] autocomplete', () => {
  it('fires a single partitioned IPC with blockLimit=0 in link mode (two-scan guarantees page coverage)', async () => {
    // The partitioned IPC now runs two parallel SQL
    // scans (page-only + unrestricted) each with its own `limit + 1`
    // probe, so the pages partition is guaranteed to surface matching
    // pages regardless of content-row rank. Link mode no longer needs
    // a dedicated `searchBlocks({blockTypeFilter: 'page'})` round-trip
    // — it asks for zero blocks and reads the pages partition.
    render(<CommandPalette />)
    openPalette()
    const input = screen.getByTestId('command-palette-input')
    fireEvent.change(input, { target: { value: '[[a' } })
    // With no text being edited there is nowhere to insert a link, so none is promised.
    expect(screen.queryByTestId('palette-link-mode-badge')).toBeNull()
    await waitFor(() => {
      const calls = mockedSearchBlocksPartitioned.mock.calls
      expect(calls.length).toBeGreaterThan(0)
      for (const call of calls) {
        expect(call[0].blockLimit).toBe(0)
      }
      // The legacy page-only searchBlocks workaround must NOT fire.
      expect(mockedSearchBlocks).not.toHaveBeenCalled()
    })
  })

  it('surfaces a "no page matches" hint when the query has no hits', async () => {
    mockedSearchBlocks.mockResolvedValue({
      items: [],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })
    render(<CommandPalette />)
    openPalette()
    const input = screen.getByTestId('command-palette-input')
    fireEvent.change(input, { target: { value: '[[unknown' } })
    await waitFor(() => {
      expect(screen.getByTestId('palette-no-link-match')).toBeInTheDocument()
    })
  })

  const mockPageA = () =>
    mockedSearchBlocksPartitioned.mockResolvedValue({
      pages: {
        items: [makePageRow('PAGE_A', 'Alpha')],
        next_cursor: null,
        has_more: false,
        total_count: null,
      },
      blocks: { items: [], next_cursor: null, has_more: false, total_count: null },
    })

  describe('while an <input> waits for the link', () => {
    let field: HTMLInputElement
    beforeEach(() => {
      setActiveEditor(null)
      seedOneTab()
      field = document.createElement('input')
      document.body.append(field)
      field.focus()
      mockPageA()
      openPalette()
      render(<CommandPalette />)
      fireEvent.change(screen.getByTestId('command-palette-input'), { target: { value: '[[a' } })
    })
    afterEach(() => field.remove())

    async function openRowMenu(): Promise<void> {
      await screen.findByTestId('palette-page-header-PAGE_A')
      fireEvent.keyDown(screen.getByTestId('command-palette-input'), { key: 'Tab' })
      await screen.findByTestId('palette-action-menu')
    }

    it('the menu\'s "Open" opens the page and inserts nothing', async () => {
      const navigateToPage = vi.fn()
      useTabsStore.setState({ navigateToPage })
      await openRowMenu()
      fireEvent.click(screen.getByTestId('palette-action-open'))
      expect(navigateToPage.mock.calls).toEqual([['PAGE_A', 'Alpha', undefined]])
      expect(useRecentPagesStore.getState().recentPages.map((page) => page.pageId)).toEqual([
        'PAGE_A',
      ])
      expect(field.value).toBe('')
      expect(useCommandPaletteStore.getState().open).toBe(false)
    })

    it('the menu\'s "Open in new tab" opens the page behind and inserts nothing', async () => {
      await openRowMenu()
      fireEvent.click(screen.getByTestId('palette-action-open-new-tab'))
      expectOpenedBehind('PAGE_A', 'Alpha')
      expect(field.value).toBe('')
      expect(useCommandPaletteStore.getState().open).toBe(false)
    })

    it('the menu does not name the row keys for opening, as those insert the link', async () => {
      await openRowMenu()
      expect(screen.getByTestId('palette-action-open')).toHaveTextContent(/^Open$/)
      expect(screen.getByTestId('palette-action-open-new-tab')).toHaveTextContent(
        /^Open in new tab$/,
      )
    })

    it('says that Enter inserts the link', () => {
      expect(screen.getByTestId('palette-link-mode-badge')).toBeInTheDocument()
    })

    it('a plain click still inserts the link and stays on the page', async () => {
      const navigateToPage = vi.fn()
      useTabsStore.setState({ navigateToPage })
      fireEvent.click(await screen.findByTestId('palette-page-header-PAGE_A'))
      expect(field.value).toBe('[[Alpha]]')
      expect(navigateToPage).not.toHaveBeenCalled()
    })
  })

  describe('search debounce', () => {
    beforeEach(() => {
      vi.useFakeTimers()
      openPalette()
      render(<CommandPalette />)
    })
    afterEach(() => vi.useRealTimers())

    const type = (value: string) =>
      fireEvent.change(screen.getByTestId('command-palette-input'), { target: { value } })
    const wait = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms))
    const searched = () =>
      mockedSearchBlocksPartitioned.mock.calls.map(([request]) => request.query)

    it('searches once, 300 ms after the last key, and says "none" only for that answer', async () => {
      type('[[a')
      await wait(200)
      type('[[al')
      await wait(299)
      expect(searched()).toEqual([])
      expect(screen.queryByTestId('palette-no-link-match')).not.toBeInTheDocument()

      await wait(1)
      expect(searched()).toEqual(['al'])
      expect(screen.getByTestId('palette-no-link-match')).toBeInTheDocument()

      type('[[alp')
      expect(screen.queryByTestId('palette-no-link-match')).not.toBeInTheDocument()
    })

    it('keeps only the rows the typed text is in while it waits, as Enter inserts the first', async () => {
      const untitled = { ...makePageRow('PAGE_U', ''), content: null }
      mockedSearchBlocksPartitioned.mockResolvedValue(
        partitionedResp([makePageRow('PAGE_A', 'Alpha'), untitled], []),
      )
      const shown = () =>
        screen.queryAllByTestId(/^palette-page-header-/).map((row) => row.dataset['testid'])
      type('[[al')
      await wait(300)
      expect(shown()).toEqual(['palette-page-header-PAGE_A', 'palette-page-header-PAGE_U'])
      expect(screen.queryByTestId('palette-no-link-match')).not.toBeInTheDocument()

      type('[[alp')
      expect(shown()).toEqual(['palette-page-header-PAGE_A'])
      type('[[e')
      expect(shown()).toEqual([])
    })

    it('lists what the search answered even where the typed text is not in the title', async () => {
      mockPageA()
      type('[[bet')
      await wait(300)
      expect(screen.getByTestId('palette-page-header-PAGE_A')).toBeInTheDocument()

      type('[[')
      expect(screen.queryByTestId('palette-page-header-PAGE_A')).not.toBeInTheDocument()
    })

    it('searches the title without the spaces around it, and nothing for spaces alone', async () => {
      type('[[ al ')
      await wait(300)
      expect(searched()).toEqual(['al'])

      type('[[ ')
      await wait(300)
      expect(searched()).toEqual(['al'])
      expect(screen.queryByTestId('palette-no-link-match')).not.toBeInTheDocument()
    })

    it('drops a waiting link search when something else sets the query', async () => {
      type('[[a')
      mockPageA()
      act(() => useCommandPaletteStore.getState().setQuery('alpha'))
      await wait(300)
      expect(searched()).toEqual(['alpha'])
      expect(screen.getByTestId('palette-page-header-PAGE_A')).toBeInTheDocument()
    })

    it('drops a waiting link search when the text turns into a plain search', async () => {
      type('[[a')
      await wait(100)
      type('beta')
      await wait(400)
      expect(searched()).toEqual(['beta'])
    })

    it('drops a waiting plain search when the text turns into a link search', async () => {
      type('beta')
      await wait(PALETTE_DEBOUNCE_MS - 1)
      type('[[a')
      await wait(400)
      expect(searched()).toEqual(['a'])
    })
  })

  it('inserts a link chip into a TipTap block via the editor command (#82, undo-safe)', async () => {
    // The block editor renders inside a `.ProseMirror` node. #82 routes
    // that case through the active-editor registry + `insertBlockLink` so
    // the insert joins the undo history (replacing the deprecated
    // `execCommand`). We register a fluent-chain mock and assert it is
    // driven with the link payload.
    const chainCalls = { focus: vi.fn(), insertBlockLink: vi.fn(), run: vi.fn() }
    const chainObj: any = {
      focus: (...a: unknown[]) => {
        chainCalls.focus(...a)
        return chainObj
      },
      insertBlockLink: (...a: unknown[]) => {
        chainCalls.insertBlockLink(...a)
        return chainObj
      },
      run: (...a: unknown[]) => {
        chainCalls.run(...a)
        return true
      },
    }
    const state = { selection: { $from: { parent: { type: { spec: {} } } } } }
    setActiveEditor({ state, chain: () => chainObj } as unknown as Editor)

    // A `.ProseMirror` contenteditable host stands in for the focused block.
    const pm = document.createElement('div')
    pm.className = 'ProseMirror'
    pm.contentEditable = 'true'
    document.body.append(pm)
    pm.focus()

    mockPageA()
    openPalette()
    render(<CommandPalette />)
    fireEvent.change(screen.getByTestId('command-palette-input'), { target: { value: '[[a' } })
    await waitFor(() => {
      expect(screen.getByTestId('palette-page-header-PAGE_A')).toBeInTheDocument()
    })
    await userEvent.keyboard('{Enter}')

    expect(chainCalls.focus).toHaveBeenCalled()
    expect(chainCalls.insertBlockLink).toHaveBeenCalledWith('PAGE_A')
    expect(chainCalls.run).toHaveBeenCalled()

    setActiveEditor(null)
    pm.remove()
  })

  it('inserts into a non-TipTap contenteditable via the Selection/Range fallback (#82 Path A)', async () => {
    // No active editor + not a `.ProseMirror` node → the forward-compatible
    // Selection/Range fallback (undo loss accepted, documented in #82).
    setActiveEditor(null)
    const host = document.createElement('div')
    host.contentEditable = 'true'
    host.textContent = 'x'
    document.body.append(host)
    host.focus()
    // Plant a collapsed caret at the end so the store snapshots a range
    // and the fallback has somewhere to insert.
    const range = document.createRange()
    range.selectNodeContents(host)
    range.collapse(false)
    const sel = document.getSelection()
    sel?.removeAllRanges()
    sel?.addRange(range)

    mockPageA()
    openPalette()
    render(<CommandPalette />)
    fireEvent.change(screen.getByTestId('command-palette-input'), { target: { value: '[[a' } })
    await waitFor(() => {
      expect(screen.getByTestId('palette-page-header-PAGE_A')).toBeInTheDocument()
    })
    await userEvent.keyboard('{Enter}')

    expect(host.textContent).toContain('[[Alpha]]')
    host.remove()
  })

  it('inserts [[Page Title]] into a previously focused <input> (#82 native branch)', async () => {
    setActiveEditor(null)
    const field = document.createElement('input')
    field.type = 'text'
    field.value = 'pre '
    document.body.append(field)
    field.focus()
    field.setSelectionRange(field.value.length, field.value.length)

    mockPageA()
    openPalette()
    render(<CommandPalette />)
    fireEvent.change(screen.getByTestId('command-palette-input'), { target: { value: '[[a' } })
    await waitFor(() => {
      expect(screen.getByTestId('palette-page-header-PAGE_A')).toBeInTheDocument()
    })
    await userEvent.keyboard('{Enter}')

    expect(field.value).toBe('pre [[Alpha]]')
    field.remove()
  })
})

describe('CommandPalette — commands mode', () => {
  it('switches store mode to "commands" when the user types ">"', async () => {
    render(<CommandPalette />)
    openPalette()
    const input = screen.getByTestId('command-palette-input')
    expect(useCommandPaletteStore.getState().mode).toBe('search')
    fireEvent.change(input, { target: { value: '>' } })
    await waitFor(() => {
      expect(useCommandPaletteStore.getState().mode).toBe('commands')
    })
  })

  it('renders the mode chip in both modes and clicking it toggles modes', async () => {
    render(<CommandPalette />)
    openPalette()
    const chip = screen.getByTestId('palette-mode-chip')
    expect(chip).toBeInTheDocument()
    fireEvent.click(chip)
    await waitFor(() => {
      expect(useCommandPaletteStore.getState().mode).toBe('commands')
    })
    // Chip is still rendered in commands mode.
    expect(screen.getByTestId('palette-mode-chip')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('palette-mode-chip'))
    await waitFor(() => {
      expect(useCommandPaletteStore.getState().mode).toBe('search')
    })
  })

  it('renders the commands with navigate / action group containers (#2942)', async () => {
    render(<CommandPalette />)
    openPalette()
    fireEvent.click(screen.getByTestId('palette-mode-chip'))
    await waitFor(() => {
      expect(screen.getByTestId('palette-commands-navigate')).toBeInTheDocument()
    })
    expect(screen.getByTestId('palette-commands-action')).toBeInTheDocument()
    for (const id of [
      // navigate — one per NAV_ITEMS destination except `search` (see
      // `search-everywhere` below), plus `go-agenda` (a Journal mode) and
      // `go-status` (a Settings tab).
      'go-journal',
      'go-agenda',
      'go-pages',
      'go-tags',
      'go-graph',
      'go-templates',
      'go-query',
      'go-status',
      'go-history',
      'go-trash',
      'go-settings',
      // action
      'search-everywhere',
      'create-new-page',
      'go-to-today',
      'toggle-sidebar',
      'toggle-theme',
      'export-page-markdown',
      'keyboard-shortcuts',
    ]) {
      expect(screen.getByTestId(`palette-cmd-${id}`)).toBeInTheDocument()
    }
  })

  it('selecting "go-settings" calls setView("settings") and closes the palette', async () => {
    render(<CommandPalette />)
    openPalette()
    fireEvent.click(screen.getByTestId('palette-mode-chip'))
    await waitFor(() => {
      expect(screen.getByTestId('palette-cmd-go-settings')).toBeInTheDocument()
    })
    fireEvent.click(screen.getByTestId('palette-cmd-go-settings'))
    expect(useNavigationStore.getState().currentView).toBe('settings')
    expect(useCommandPaletteStore.getState().open).toBe(false)
  })

  it('selecting "search-everywhere" seeds pendingViewQuery="" and flips the view to "search"', async () => {
    render(<CommandPalette />)
    openPalette()
    fireEvent.click(screen.getByTestId('palette-mode-chip'))
    await waitFor(() => {
      expect(screen.getByTestId('palette-cmd-search-everywhere')).toBeInTheDocument()
    })
    fireEvent.click(screen.getByTestId('palette-cmd-search-everywhere'))
    expect(useCommandPaletteStore.getState().pendingViewQuery).toBe('')
    expect(useNavigationStore.getState().currentView).toBe('search')
    expect(useCommandPaletteStore.getState().open).toBe(false)
  })

  // One setView-only assertion per newly-added `go-<view>` command,
  // mirroring the `go-settings` pattern above (each is a plain
  // `useNavigationStore.getState().setView(...)` + close, so a single
  // representative shape suffices per command).
  it.each([
    ['go-journal', 'journal'],
    ['go-graph', 'graph'],
    ['go-templates', 'templates'],
    ['go-query', 'query'],
  ] as const)('selecting "%s" calls setView("%s") and closes the palette', async (id, view) => {
    render(<CommandPalette />)
    openPalette()
    fireEvent.click(screen.getByTestId('palette-mode-chip'))
    await waitFor(() => {
      expect(screen.getByTestId(`palette-cmd-${id}`)).toBeInTheDocument()
    })
    fireEvent.click(screen.getByTestId(`palette-cmd-${id}`))
    expect(useNavigationStore.getState().currentView).toBe(view)
    expect(useCommandPaletteStore.getState().open).toBe(false)
  })

  // The command opens the New page dialog; the page is made there.
  it('selecting "create-new-page" closes the palette and opens the New page dialog', async () => {
    const opened: string[] = []
    const listener = (e: Event) => opened.push((e as CustomEvent<NewPageRequest>).detail.title)
    window.addEventListener(OPEN_NEW_PAGE_DIALOG_EVENT, listener)
    try {
      render(<CommandPalette />)
      openPalette()
      fireEvent.click(screen.getByTestId('palette-mode-chip'))
      await waitFor(() => {
        expect(screen.getByTestId('palette-cmd-create-new-page')).toBeInTheDocument()
      })
      fireEvent.click(screen.getByTestId('palette-cmd-create-new-page'))
    } finally {
      window.removeEventListener(OPEN_NEW_PAGE_DIALOG_EVENT, listener)
    }
    expect(useCommandPaletteStore.getState().open).toBe(false)
    expect(opened).toEqual([''])
  })

  it('selecting "go-to-today" switches to the journal view, and sets today\'s date (#2942)', async () => {
    const before = useJournalStore.getState().currentDate
    render(<CommandPalette />)
    openPalette()
    fireEvent.click(screen.getByTestId('palette-mode-chip'))
    await waitFor(() => {
      expect(screen.getByTestId('palette-cmd-go-to-today')).toBeInTheDocument()
    })
    fireEvent.click(screen.getByTestId('palette-cmd-go-to-today'))
    expect(useNavigationStore.getState().currentView).toBe('journal')
    expect(useCommandPaletteStore.getState().open).toBe(false)
    const after = useJournalStore.getState().currentDate
    expect(after.toDateString()).toBe(new Date().toDateString())
    expect(after).not.toBe(before)
  })

  it('selecting "go-to-today" from stream mode lands on today\'s daily page, like the Today button (#5260)', async () => {
    useNavigationStore.setState({ currentView: 'journal' })
    useJournalStore.setState({ mode: 'stream', currentDate: new Date(2020, 0, 1) })
    render(<CommandPalette />)
    openPalette()
    fireEvent.click(screen.getByTestId('palette-mode-chip'))
    await waitFor(() => {
      expect(screen.getByTestId('palette-cmd-go-to-today')).toBeInTheDocument()
    })
    fireEvent.click(screen.getByTestId('palette-cmd-go-to-today'))
    expect(useJournalStore.getState().mode).toBe('daily')
    expect(useJournalStore.getState().currentDate.toDateString()).toBe(new Date().toDateString())
  })

  it('selecting "toggle-sidebar" dispatches TOGGLE_SIDEBAR_EVENT on window and closes the palette (#2942)', async () => {
    const listener = vi.fn()
    window.addEventListener(TOGGLE_SIDEBAR_EVENT, listener)
    try {
      render(<CommandPalette />)
      openPalette()
      fireEvent.click(screen.getByTestId('palette-mode-chip'))
      await waitFor(() => {
        expect(screen.getByTestId('palette-cmd-toggle-sidebar')).toBeInTheDocument()
      })
      fireEvent.click(screen.getByTestId('palette-cmd-toggle-sidebar'))
      expect(listener).toHaveBeenCalledTimes(1)
      expect(useCommandPaletteStore.getState().open).toBe(false)
    } finally {
      window.removeEventListener(TOGGLE_SIDEBAR_EVENT, listener)
    }
  })

  it('selecting "export-page-markdown" copies the exported markdown and toasts (#2942)', async () => {
    useTabsStore.setState({
      tabs: [{ id: '0', pageStack: [{ pageId: 'PAGE_OPEN', title: 'Open Page' }], label: '' }],
      activeTabIndex: 0,
    })
    mockedExportPageMarkdown.mockResolvedValue('# Open Page\n\ncontent')
    render(<CommandPalette />)
    openPalette()
    fireEvent.click(screen.getByTestId('palette-mode-chip'))
    await waitFor(() => {
      expect(screen.getByTestId('palette-cmd-export-page-markdown')).toBeInTheDocument()
    })
    fireEvent.click(screen.getByTestId('palette-cmd-export-page-markdown'))
    expect(useCommandPaletteStore.getState().open).toBe(false)
    await waitFor(() => {
      expect(mockedExportPageMarkdown).toHaveBeenCalledWith('PAGE_OPEN')
    })
    await waitFor(() => {
      expect(mockedWriteText).toHaveBeenCalledWith('# Open Page\n\ncontent')
    })
    expect(mockedNotify.success).toHaveBeenCalledWith(t('pageHeader.exportCopied'))
    // The toast is announced by the toaster's live region; nothing else is.
    expect(announce).not.toHaveBeenCalled()
  })

  it('selecting "export-page-markdown" with no page open shows an error toast and does not call the IPC (#2942)', async () => {
    // beforeEach seeds an empty pageStack (no active page).
    render(<CommandPalette />)
    openPalette()
    fireEvent.click(screen.getByTestId('palette-mode-chip'))
    await waitFor(() => {
      expect(screen.getByTestId('palette-cmd-export-page-markdown')).toBeInTheDocument()
    })
    fireEvent.click(screen.getByTestId('palette-cmd-export-page-markdown'))
    expect(mockedNotify.error).toHaveBeenCalledWith(t('palette.noActivePage'))
    expect(mockedExportPageMarkdown).not.toHaveBeenCalled()
  })
})

// The palette's `go-<view>` commands funnel through
// `setView`/`currentView` exactly like the sidebar and keyboard-shortcut
// routes, so mounting the central `useViewChangeAnnouncer` subscriber
// alongside the palette (mirroring where `App.tsx` actually mounts it)
// must announce the destination exactly once, with no palette-local
// announce call duplicating it.
function PaletteWithAnnouncer(): React.ReactElement {
  useViewChangeAnnouncer()
  return <CommandPalette />
}

describe('CommandPalette — view-switch announcement (#2944)', () => {
  it('selecting "go-settings" announces the destination exactly once', async () => {
    // beforeEach seeds currentView='pages'; settings is a real transition.
    render(<PaletteWithAnnouncer />)
    openPalette()
    fireEvent.click(screen.getByTestId('palette-mode-chip'))
    await waitFor(() => {
      expect(screen.getByTestId('palette-cmd-go-settings')).toBeInTheDocument()
    })
    fireEvent.click(screen.getByTestId('palette-cmd-go-settings'))
    await waitFor(() => {
      expect(announce).toHaveBeenCalledWith(
        t('announce.navigatedTo', { view: t('sidebar.settings') }),
      )
    })
    expect(announce).toHaveBeenCalledTimes(1)
  })
})

describe('CommandPalette — commands mode and the settings', () => {
  it.each([
    // The commands first, the command that is lit among them.
    ['quick capture', ['quick-capture', 'setting-settings.quickCapture.label']],
    ['dark mode', ['toggle-theme', 'setting-settings.themeLabel']],
    // A section found by another word than its name is no better than a row.
    ['hotkeys', ['settings-keyboard']],
    ['calendar', ['go-month']],
    ['help', ['keyboard-shortcuts', 'setting-help.referenceTitle']],
  ])('">%s" lists %j first', (typed, ids) => {
    openPalette()
    render(<CommandPalette />)
    const input = screen.getByTestId('command-palette-input')
    fireEvent.change(input, { target: { value: '>' } })
    fireEvent.change(input, { target: { value: typed } })
    const rows = screen.getAllByRole('option')
    expect(rows.slice(0, ids.length).map((row) => row.dataset['testid'])).toEqual(
      ids.map((id) => `palette-cmd-${id}`),
    )
    expect(rows[0]).toHaveAttribute('aria-selected', 'true')
  })

  it('lists no setting that a phone does not have', () => {
    onAndroid()
    openPalette()
    render(<CommandPalette />)
    const input = screen.getByTestId('command-palette-input')
    fireEvent.change(input, { target: { value: '>' } })
    fireEvent.change(input, { target: { value: 'quick capture' } })
    expect(screen.getAllByRole('option').map((row) => row.dataset['testid'])).toEqual([
      'palette-cmd-quick-capture',
    ])
  })

  it('puts what it does with the open page before the section of Settings of that name', () => {
    useNavigationStore.setState({ currentView: 'page-editor' })
    seedOneTab()
    openPalette()
    render(<CommandPalette />)
    const input = screen.getByTestId('command-palette-input')
    fireEvent.change(input, { target: { value: '>' } })
    fireEvent.change(input, { target: { value: 'properties' } })
    const names = screen.getAllByRole('option').map((row) => row.textContent)
    expect(names[0]).toBe('Properties…')
    expect(names).toContain('Settings › Properties')
  })

  it('lists no single setting before anything is typed', () => {
    openPalette()
    render(<CommandPalette />)
    fireEvent.change(screen.getByTestId('command-palette-input'), { target: { value: '>' } })
    expect(screen.getByTestId('palette-cmd-settings-appearance')).toBeInTheDocument()
    expect(screen.queryAllByTestId(/^palette-cmd-setting-/)).toHaveLength(0)
  })
})

describe('CommandPalette — commands mode recent commands (Phase 2)', () => {
  afterEach(() => {
    setPlatform(ORIGINAL_PLATFORM)
  })

  it('does NOT render the Recent group on a cold open with no run history', async () => {
    render(<CommandPalette />)
    openPalette()
    fireEvent.click(screen.getByTestId('palette-mode-chip'))
    await waitFor(() => {
      expect(screen.getByTestId('palette-commands-navigate')).toBeInTheDocument()
    })
    expect(screen.queryByTestId('palette-commands-recent')).toBeNull()
  })

  it('records run history under the active space and surfaces it on re-open', async () => {
    // Seed: act as if go-settings was previously run in SPACE_TEST.
    localStorage.setItem(
      'recent_commands:SPACE_TEST',
      JSON.stringify([{ id: 'go-settings', runAt: '2026-05-19T00:00:00Z' }]),
    )
    render(<CommandPalette />)
    openPalette()
    fireEvent.click(screen.getByTestId('palette-mode-chip'))
    await waitFor(() => {
      expect(screen.getByTestId('palette-commands-recent')).toBeInTheDocument()
    })
    expect(screen.getByTestId('palette-cmd-recent-go-settings')).toBeInTheDocument()
  })

  it('hides the Recent group while the user is filtering (non-empty input)', async () => {
    localStorage.setItem(
      'recent_commands:SPACE_TEST',
      JSON.stringify([{ id: 'go-settings', runAt: '2026-05-19T00:00:00Z' }]),
    )
    render(<CommandPalette />)
    openPalette()
    fireEvent.click(screen.getByTestId('palette-mode-chip'))
    await waitFor(() => {
      expect(screen.getByTestId('palette-commands-recent')).toBeInTheDocument()
    })
    fireEvent.change(screen.getByTestId('command-palette-input'), { target: { value: 'tag' } })
    await waitFor(() => {
      expect(screen.queryByTestId('palette-commands-recent')).toBeNull()
    })
  })

  it('writes to the active-space slot when a command runs', async () => {
    render(<CommandPalette />)
    openPalette()
    fireEvent.click(screen.getByTestId('palette-mode-chip'))
    await waitFor(() => {
      expect(screen.getByTestId('palette-cmd-go-tags')).toBeInTheDocument()
    })
    fireEvent.click(screen.getByTestId('palette-cmd-go-tags'))
    const raw = localStorage.getItem('recent_commands:SPACE_TEST') ?? '[]'
    const parsed = JSON.parse(raw) as Array<{ id: string }>
    expect(parsed[0]?.id).toBe('go-tags')
  })

  it('preserves the search query when chip-toggling to commands and back (Phase 6)', async () => {
    render(<CommandPalette />)
    openPalette()
    const input = screen.getByTestId('command-palette-input') as HTMLInputElement

    fireEvent.change(input, { target: { value: 'alpha' } })
    await waitFor(() => {
      expect(useCommandPaletteStore.getState().query).toBe('alpha')
    })

    // Toggle to commands — query slot for commands is empty.
    fireEvent.click(screen.getByTestId('palette-mode-chip'))
    await waitFor(() => {
      expect(useCommandPaletteStore.getState().mode).toBe('commands')
    })
    expect(useCommandPaletteStore.getState().query).toBe('')

    // Type something in commands mode.
    fireEvent.change(input, { target: { value: 'set' } })
    await waitFor(() => {
      expect(useCommandPaletteStore.getState().query).toBe('set')
    })

    // Toggle back — search query restored, commands query preserved
    // in the per-mode slot.
    fireEvent.click(screen.getByTestId('palette-mode-chip'))
    await waitFor(() => {
      expect(useCommandPaletteStore.getState().mode).toBe('search')
    })
    expect(useCommandPaletteStore.getState().query).toBe('alpha')

    // Toggle to commands again — its slot still has "set".
    fireEvent.click(screen.getByTestId('palette-mode-chip'))
    await waitFor(() => {
      expect(useCommandPaletteStore.getState().mode).toBe('commands')
    })
    expect(useCommandPaletteStore.getState().query).toBe('set')
  })

  it('numeric prefix 1-9 jumps to the Nth visible item (Phase 7)', async () => {
    render(<CommandPalette />)
    openPalette()
    fireEvent.click(screen.getByTestId('palette-mode-chip'))
    await waitFor(() => {
      expect(screen.getByTestId('palette-cmd-go-journal')).toBeInTheDocument()
    })
    // The first visible cmdk-item with no recents is now go-journal
    // (NAV_ITEMS order: journal, pages, tags, …).
    fireEvent.keyDown(screen.getByTestId('command-palette-input'), { key: '1' })
    expect(useNavigationStore.getState().currentView).toBe('journal')
    expect(useCommandPaletteStore.getState().open).toBe(false)
  })

  it('a digit is left to the input where pages are searched', () => {
    seedRecentPagesStore([
      { pageId: 'PAGE_RECENT', title: '2026 goals', visitedAt: '2026-05-01T00:00:00Z' },
    ])
    render(<CommandPalette />)
    openPalette()
    expect(screen.getByText('2026 goals')).toBeInTheDocument()
    // `true`: not default-prevented, so the browser types it.
    expect(fireEvent.keyDown(screen.getByTestId('command-palette-input'), { key: '1' })).toBe(true)
    expect(useCommandPaletteStore.getState().open).toBe(true)
  })

  it('numeric prefix is ignored when the input has content (Phase 7)', async () => {
    render(<CommandPalette />)
    openPalette()
    fireEvent.click(screen.getByTestId('palette-mode-chip'))
    const input = screen.getByTestId('command-palette-input') as HTMLInputElement
    await waitFor(() => {
      expect(screen.getByTestId('palette-cmd-go-pages')).toBeInTheDocument()
    })
    fireEvent.change(input, { target: { value: 'tag' } })
    // The row the digit would run.
    expect(screen.getByTestId('palette-cmd-go-tags')).toBeInTheDocument()
    const navBefore = useNavigationStore.getState().currentView
    expect(fireEvent.keyDown(input, { key: '1' })).toBe(true)
    // No view change, palette still open.
    expect(useNavigationStore.getState().currentView).toBe(navBefore)
    expect(useCommandPaletteStore.getState().open).toBe(true)
  })

  it('numeric prefix 0 does nothing (Phase 7)', async () => {
    render(<CommandPalette />)
    openPalette()
    fireEvent.click(screen.getByTestId('palette-mode-chip'))
    await waitFor(() => {
      expect(screen.getByTestId('palette-cmd-go-pages')).toBeInTheDocument()
    })
    const navBefore = useNavigationStore.getState().currentView
    fireEvent.keyDown(screen.getByTestId('command-palette-input'), { key: '0' })
    expect(useNavigationStore.getState().currentView).toBe(navBefore)
    expect(useCommandPaletteStore.getState().open).toBe(true)
  })

  it('typing `#alpha` flips to tags mode, strips prefix, fires IPC (Phase 3)', async () => {
    mockedSearchBlocks.mockResolvedValue({
      items: [makePageRow('TAG_ALPHA', 'alpha')],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })
    render(<CommandPalette />)
    openPalette()
    const input = screen.getByTestId('command-palette-input')
    fireEvent.change(input, { target: { value: '#alpha' } })
    await waitFor(() => {
      expect(useCommandPaletteStore.getState().mode).toBe('tags')
    })
    expect(useCommandPaletteStore.getState().query).toBe('alpha')
    await waitFor(() => {
      const call = mockedSearchBlocks.mock.calls.at(-1)?.[0]
      expect(call?.query).toBe('alpha')
      expect(call?.blockTypeFilter).toBe('tag')
    })
  })

  it('selecting a tag escalates with `tag:#<name>` to the search view (Phase 3)', async () => {
    mockedSearchBlocks.mockResolvedValue({
      items: [makePageRow('TAG_URGENT', 'urgent')],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })
    render(<CommandPalette />)
    openPalette()
    fireEvent.change(screen.getByTestId('command-palette-input'), { target: { value: '#u' } })
    await waitFor(() => {
      expect(screen.getByTestId('palette-tag-TAG_URGENT')).toBeInTheDocument()
    })
    fireEvent.click(screen.getByTestId('palette-tag-TAG_URGENT'))
    expect(useCommandPaletteStore.getState().pendingViewQuery).toBe('tag:#urgent')
    expect(useNavigationStore.getState().currentView).toBe('search')
    expect(useCommandPaletteStore.getState().open).toBe(false)
  })

  it('typing `?` flips to help mode and renders the shortcut catalog (Phase 3)', async () => {
    render(<CommandPalette />)
    openPalette()
    fireEvent.change(screen.getByTestId('command-palette-input'), { target: { value: '?' } })
    await waitFor(() => {
      expect(useCommandPaletteStore.getState().mode).toBe('help')
    })
    // `focusSearch` is one of the seeded catalog ids and should render.
    expect(screen.getByTestId('palette-help-focusSearch')).toBeInTheDocument()
  })

  it('help mode filters by description text (Phase 3)', async () => {
    render(<CommandPalette />)
    openPalette()
    fireEvent.change(screen.getByTestId('command-palette-input'), {
      target: { value: '?palette' },
    })
    await waitFor(() => {
      expect(useCommandPaletteStore.getState().mode).toBe('help')
    })
    expect(useCommandPaletteStore.getState().query).toBe('palette')
    // `paletteOpen` (description "Open quick search palette") survives.
    expect(screen.getByTestId('palette-help-paletteOpen')).toBeInTheDocument()
    // `focusSearch` (description "Search across all pages") does not.
    expect(screen.queryByTestId('palette-help-focusSearch')).toBeNull()
  })

  it('mode chip returns to search from tags / help in one click (Phase 3)', async () => {
    render(<CommandPalette />)
    openPalette()
    fireEvent.change(screen.getByTestId('command-palette-input'), { target: { value: '?' } })
    await waitFor(() => {
      expect(useCommandPaletteStore.getState().mode).toBe('help')
    })
    fireEvent.click(screen.getByTestId('palette-mode-chip'))
    expect(useCommandPaletteStore.getState().mode).toBe('search')
  })

  it('numeric prefix is ignored with modifier keys (Phase 7)', async () => {
    render(<CommandPalette />)
    openPalette()
    fireEvent.click(screen.getByTestId('palette-mode-chip'))
    await waitFor(() => {
      expect(screen.getByTestId('palette-cmd-go-pages')).toBeInTheDocument()
    })
    const navBefore = useNavigationStore.getState().currentView
    fireEvent.keyDown(screen.getByTestId('command-palette-input'), {
      key: '1',
      ctrlKey: true,
    })
    // Modifier-decorated digits stay free for OS / browser handlers.
    expect(useNavigationStore.getState().currentView).toBe(navBefore)
    expect(useCommandPaletteStore.getState().open).toBe(true)
  })

  it('does not loop when the `>` prefix routes to commands mode (Phase 6)', async () => {
    render(<CommandPalette />)
    openPalette()
    const input = screen.getByTestId('command-palette-input')

    // Typing `>set` flips to commands mode with stripped query "set"
    // AND clears the search slot so chip-toggle back does not re-fire
    // the mode router.
    fireEvent.change(input, { target: { value: '>set' } })
    await waitFor(() => {
      expect(useCommandPaletteStore.getState().mode).toBe('commands')
    })
    expect(useCommandPaletteStore.getState().query).toBe('set')

    fireEvent.click(screen.getByTestId('palette-mode-chip'))
    await waitFor(() => {
      expect(useCommandPaletteStore.getState().mode).toBe('search')
    })
    // Search slot is empty — no `>set` leftover, no router loop.
    expect(useCommandPaletteStore.getState().query).toBe('')
  })

  it('shows no keys for Quick capture where no system key opens it', async () => {
    onAndroid()
    render(<CommandPalette />)
    openPalette()
    fireEvent.click(screen.getByTestId('palette-mode-chip'))
    const row = await screen.findByTestId('palette-cmd-quick-capture')
    expect(within(row).queryByTestId('palette-cmd-shortcut-quick-capture')).toBeNull()
    expect(screen.getByTestId('palette-cmd-shortcut-focusSearch')).toBeInTheDocument()
  })

  it.each(MOD_BY_PLATFORM)(
    'renders an inline shortcut chip for commands with a shortcutId (Phase 1) on %s',
    async (platform, mod) => {
      setPlatform(platform)
      render(<CommandPalette />)
      openPalette()
      fireEvent.click(screen.getByTestId('palette-mode-chip'))
      await waitFor(() => {
        expect(screen.getByTestId('palette-cmd-search-everywhere')).toBeInTheDocument()
      })
      // search-everywhere is wired to `focusSearch` (Ctrl+Shift+F): one keycap.
      const chip = screen.getByTestId('palette-cmd-shortcut-focusSearch')
      // `Ctrl` is the platform mod key.
      expect(chip.tagName).toBe('KBD')
      expect(chip).toHaveTextContent(mod === '⌘' ? '⌘⇧F' : 'Ctrl+Shift+F')
      // The system holds Quick capture's.
      expect(screen.getByTestId('palette-cmd-shortcut-quick-capture')).toHaveTextContent(
        mod === '⌘' ? '⌘⌥N' : 'Ctrl+Alt+N',
      )
    },
  )

  it('omits the chord chip for commands without a shortcutId', async () => {
    render(<CommandPalette />)
    openPalette()
    fireEvent.click(screen.getByTestId('palette-mode-chip'))
    await waitFor(() => {
      expect(screen.getByTestId('palette-cmd-go-pages')).toBeInTheDocument()
    })
    // go-pages has no shortcutId — no chord chip should render.
    expect(screen.queryByTestId('palette-cmd-shortcut-go-pages')).toBeNull()
  })

  it.each(MOD_BY_PLATFORM)(
    'picks up a rebound shortcut on the next render (Phase 1) on %s',
    async (platform, mod) => {
      setPlatform(platform)
      // Seed an override BEFORE the palette opens — `getShortcutKeys`
      // reads localStorage on every call, so a rebind takes effect on
      // the next render without forcing a remount.
      localStorage.setItem(
        'agaric-keyboard-shortcuts',
        JSON.stringify({ focusSearch: 'Ctrl + Alt + K' }),
      )
      render(<CommandPalette />)
      openPalette()
      fireEvent.click(screen.getByTestId('palette-mode-chip'))
      await waitFor(() => {
        expect(screen.getByTestId('palette-cmd-shortcut-focusSearch')).toBeInTheDocument()
      })
      expect(screen.getByTestId('palette-cmd-shortcut-focusSearch')).toHaveTextContent(
        mod === '⌘' ? '⌘⌥K' : 'Ctrl+Alt+K',
      )
    },
  )

  it('silently skips stale command ids that no longer exist in the registry', async () => {
    localStorage.setItem(
      'recent_commands:SPACE_TEST',
      JSON.stringify([
        { id: 'go-vanished', runAt: '2026-05-19T00:00:00Z' },
        { id: 'go-pages', runAt: '2026-05-19T00:01:00Z' },
      ]),
    )
    render(<CommandPalette />)
    openPalette()
    fireEvent.click(screen.getByTestId('palette-mode-chip'))
    await waitFor(() => {
      expect(screen.getByTestId('palette-commands-recent')).toBeInTheDocument()
    })
    expect(screen.getByTestId('palette-cmd-recent-go-pages')).toBeInTheDocument()
    expect(screen.queryByTestId('palette-cmd-recent-go-vanished')).toBeNull()
  })
})

describe('CommandPalette — a11y', () => {
  it('does not crash when searchBlocksPartitioned rejects', async () => {
    // IPC error-path coverage per AGENTS.md § Testing › Conventions — the palette must
    // survive a rejected partitioned call without throwing or leaking
    // a console error. The empty state should render (no page-group,
    // no error toast within the palette).
    mockedSearchBlocksPartitioned.mockRejectedValue(new Error('Database busy'))
    render(<CommandPalette />)
    openPalette()
    const input = screen.getByTestId('command-palette-input')
    fireEvent.change(input, { target: { value: 'alpha' } })
    // The rejection resolves; the palette should render no result
    // groups and stay open without crashing.
    await waitFor(() => {
      expect(screen.queryByTestId('palette-page-header-PAGE_A')).toBeNull()
    })
    expect(screen.getByTestId('command-palette-input')).toBeInTheDocument()
  })

  it('passes a vitest-axe scan with search-mode results rendered', async () => {
    mockedSearchBlocksPartitioned.mockResolvedValue(
      partitionedResp([makePageRow('PAGE_A', 'Alpha')], []),
    )
    const { container } = render(<CommandPalette />)
    openPalette()
    const input = screen.getByTestId('command-palette-input')
    fireEvent.change(input, { target: { value: 'alpha' } })
    await waitFor(() => {
      expect(screen.getByTestId('palette-page-header-PAGE_A')).toBeInTheDocument()
    })
    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })

  it('passes a vitest-axe scan in commands mode', async () => {
    const { container } = render(<CommandPalette />)
    openPalette()
    fireEvent.click(screen.getByTestId('palette-mode-chip'))
    await waitFor(() => {
      expect(screen.getByTestId('palette-commands-navigate')).toBeInTheDocument()
    })
    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })
})

// ───────────────────────────────────────────────────────────────────
// External-query sync (search-sheet bridge seed)
// ───────────────────────────────────────────────────────────────────

describe('CommandPalette —  external query sync', () => {
  it('fires the IPC immediately when the store query is set externally', async () => {
    // Simulates the mobile search sheet seeding the palette on
    // segment switch: write to the store AFTER PaletteBody mounts,
    // and expect the partitioned IPC to fire without a user keystroke.
    render(<CommandPalette />)
    openPalette()
    expect(screen.getByTestId('command-palette-input')).toBeInTheDocument()
    mockedSearchBlocksPartitioned.mockClear()
    act(() => {
      useCommandPaletteStore.getState().setQuery('seedme')
    })
    await waitFor(() => {
      expect(mockedSearchBlocksPartitioned).toHaveBeenCalled()
      const firstCall = mockedSearchBlocksPartitioned.mock.calls[0]?.[0]
      expect(firstCall?.query).toBe('seedme')
    })
  })

  it('respects the 80 ms debounce for user typing (no immediate fire per keystroke)', async () => {
    // Sync effect must NOT short-circuit the debounce when
    // changes come from the input. Type three characters synchronously
    // via fireEvent; without the lastUserQueryRef guard the sync
    // effect would fire setDebouncedQuery on every render and bypass
    // the debounce entirely. With the guard, only the final
    // debounced value fires the IPC after the timer elapses.
    vi.useFakeTimers()
    try {
      render(<CommandPalette />)
      openPalette()
      const input = screen.getByTestId('command-palette-input')
      mockedSearchBlocksPartitioned.mockClear()
      fireEvent.change(input, { target: { value: 'a' } })
      fireEvent.change(input, { target: { value: 'ab' } })
      fireEvent.change(input, { target: { value: 'abc' } })
      // Before the debounce timer fires, no IPC should have run.
      expect(mockedSearchBlocksPartitioned).not.toHaveBeenCalled()
      // Advance past the 80 ms debounce.
      act(() => {
        vi.advanceTimersByTime(200)
      })
      // Exactly one IPC fires, with the final value.
      expect(mockedSearchBlocksPartitioned).toHaveBeenCalledTimes(1)
      const firstCall = mockedSearchBlocksPartitioned.mock.calls[0]?.[0]
      expect(firstCall?.query).toBe('abc')
    } finally {
      vi.useRealTimers()
    }
  })
})

// ───────────────────────────────────────────────────────────────────
// Regression tests
// ───────────────────────────────────────────────────────────────────

describe('CommandPalette —  regressions', () => {
  it('linkMode page-only guarantee — page surfaces even when many content rows outrank it', async () => {
    // The partitioned IPC's two-scan shape guarantees
    // per-partition page coverage. linkMode now uses the same IPC
    // with `blockLimit: 0`; the pages partition is filled by the
    // dedicated page-only SQL scan, independent of content-row rank.
    mockedSearchBlocksPartitioned.mockResolvedValue({
      pages: {
        items: [makePageRow('PAGE_LINK', 'Linkable')],
        next_cursor: null,
        has_more: false,
        total_count: null,
      },
      blocks: {
        items: [],
        next_cursor: null,
        has_more: false,
        total_count: null,
      },
    })
    render(<CommandPalette />)
    openPalette()
    const input = screen.getByTestId('command-palette-input')
    fireEvent.change(input, { target: { value: '[[link' } })
    await waitFor(() => {
      expect(screen.getByTestId('palette-page-header-PAGE_LINK')).toBeInTheDocument()
    })
    // linkMode asks for zero blocks so the IPC short-circuits the
    // unrestricted scan.
    const call = mockedSearchBlocksPartitioned.mock.calls.at(-1)?.[0]
    expect(call?.blockLimit).toBe(0)
  })

  it('cold-open [[page]] Enter falls through to plain navigation when no editor focus was captured', async () => {
    // (UX-must-3): cold-open `[[page]]` (no previously
    // focused element) used to silently close. Fall through to
    // `navigateToPage` so the user gets something.
    const navigateToPage = vi.fn()
    useTabsStore.setState({ navigateToPage })
    // LinkMode now uses the partitioned IPC (blockLimit=0).
    mockedSearchBlocksPartitioned.mockResolvedValue({
      pages: {
        items: [makePageRow('PAGE_X', 'Xenial')],
        next_cursor: null,
        has_more: false,
        total_count: null,
      },
      blocks: {
        items: [],
        next_cursor: null,
        has_more: false,
        total_count: null,
      },
    })
    render(<CommandPalette />)
    // openPalette() opens with `document.activeElement === <body>`, so
    // previousFocusedElement is null — the cold-open case.
    openPalette()
    expect(useCommandPaletteStore.getState().previousFocusedElement).toBeNull()
    const input = screen.getByTestId('command-palette-input')
    fireEvent.change(input, { target: { value: '[[xen' } })
    await waitFor(() => {
      expect(screen.getByTestId('palette-page-header-PAGE_X')).toBeInTheDocument()
    })
    await userEvent.keyboard('{Enter}')
    expect(navigateToPage).toHaveBeenCalledWith('PAGE_X', 'Xenial', undefined)
    expect(useCommandPaletteStore.getState().open).toBe(false)
  })

  it('gives the focus back on Escape to what opened it', async () => {
    const user = userEvent.setup()
    const opener = document.createElement('button')
    document.body.append(opener)
    onTestFinished(() => opener.remove())
    render(<CommandPalette />)

    opener.focus()
    openPalette()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(opener).toHaveFocus())
  })

  it('says a link was not inserted, and stays on the page, when the block being edited is gone', async () => {
    const navigateToPage = vi.fn()
    useTabsStore.setState({ navigateToPage })
    mockedSearchBlocksPartitioned.mockResolvedValue({
      pages: { ...emptyPartition(), items: [makePageRow('PAGE_X', 'Xenial')] },
      blocks: emptyPartition(),
    })
    render(<CommandPalette />)
    openPalette()
    act(() => useCommandPaletteStore.setState({ reopenHeldCaret: () => null }))
    fireEvent.change(screen.getByTestId('command-palette-input'), { target: { value: '[[xen' } })
    await screen.findByTestId('palette-page-header-PAGE_X')

    await userEvent.keyboard('{Enter}')

    expect(vi.mocked(notify.error)).toHaveBeenCalledExactlyOnceWith(
      t('palette.linkNotInserted', { title: 'Xenial' }),
    )
    expect(navigateToPage).not.toHaveBeenCalled()
    expect(useCommandPaletteStore.getState().open).toBe(false)
  })

  it('shows a "no results for query" copy when the typed query has zero matches', async () => {
    // (UX-should-2): typed query → empty partitions →
    // dedicated copy (not the generic welcome message).
    mockedSearchBlocksPartitioned.mockResolvedValue({
      pages: emptyPartition(),
      blocks: emptyPartition(),
    })
    render(<CommandPalette />)
    openPalette()
    const input = screen.getByTestId('command-palette-input')
    fireEvent.change(input, { target: { value: 'nothingmatches' } })
    await waitFor(() => {
      expect(screen.getByTestId('palette-no-results')).toBeInTheDocument()
    })
  })

  it('mode chip click flips mode WITHOUT writing a literal "> " into the input', async () => {
    // (UX-should-6): toggling via the chip used to fake-
    // type `'> '` into the user-visible input. The mode flag is
    // authoritative now; the prefix is only an entry shortcut.
    render(<CommandPalette />)
    openPalette()
    fireEvent.click(screen.getByTestId('palette-mode-chip'))
    await waitFor(() => {
      expect(useCommandPaletteStore.getState().mode).toBe('commands')
    })
    // Input is clean — no leading ">" or space.
    expect(useCommandPaletteStore.getState().query).toBe('')
  })

  it('renders the footer hint with new-tab affordance copy in search mode', () => {
    // (UX-should-3): the new footer hint surfaces the
    // open, new-tab and close shortcuts.
    render(<CommandPalette />)
    openPalette()
    expect(screen.getByTestId('palette-footer-hint')).toBeInTheDocument()
  })

  // ─────────────────────────────────────────────────────────────────
  // Regressions
  // ─────────────────────────────────────────────────────────────────

  it('commands-mode filter does NOT double-strip ">" — typing ">set" matches go-settings', async () => {
    // (tech-must-1): the mode router already strips the
    // leading ">" from the store query when typed as the entry
    // shortcut, so CommandsModeBody must filter by `query` directly
    // (not `commandsModeQuery(query)`). Previously typing `>set`
    // filtered as `et` and missed `go-settings`.
    render(<CommandPalette />)
    openPalette()
    const input = screen.getByTestId('command-palette-input')
    fireEvent.change(input, { target: { value: '>set' } })
    await waitFor(() => {
      expect(useCommandPaletteStore.getState().mode).toBe('commands')
    })
    // `go-settings` is the only command whose label contains "set"
    // (case-insensitive). It must render.
    expect(screen.getByTestId('palette-cmd-go-settings')).toBeInTheDocument()

    fireEvent.change(screen.getByTestId('command-palette-input'), { target: { value: 'tra' } })
    expect(screen.getByTestId('palette-cmd-go-trash')).toBeInTheDocument()
    expect(screen.queryByTestId('palette-cmd-go-settings')).toBeNull()
  })

  it.each([
    ['en', ['dark', 'light', 'colours'], ['bin', 'deleted', 'restore'], ['versions', 'changes']],
    ['de', ['dunkel', 'hell', 'Farben'], ['gelöscht'], ['Versionen']],
    ['es', ['oscuro', 'claro', 'colores'], ['eliminado'], ['cambios']],
    ['fr', ['sombre', 'clair', 'couleurs'], ['supprime'], ['versions']],
    ['pt', ['escuro', 'claro', 'cores'], ['excluido'], ['versoes']],
  ] as const)('finds a command by its other names in %s', async (locale, theme, trash, history) => {
    await setLocale(locale)
    render(<CommandPalette />)
    openPalette()
    act(() => useCommandPaletteStore.getState().setMode('commands'))
    const input = screen.getByTestId('command-palette-input')
    const rows = [
      ...theme.map((word) => [word, 'toggle-theme']),
      ...trash.map((word) => [word, 'go-trash']),
      ...history.map((word) => [word, 'go-history']),
    ]
    for (const [word, id] of rows) {
      fireEvent.change(input, { target: { value: word } })
      expect(await screen.findByTestId(`palette-cmd-${id}`)).toBeInTheDocument()
    }
    // The middle of a word is no beginning.
    fireEvent.change(input, { target: { value: theme[0].slice(1) } })
    expect(screen.queryByTestId('palette-cmd-toggle-theme')).toBeNull()
    await setLocale('en')
  })

  it.each([
    ['search', 'Type to search a page or a block…'],
    ['commands', 'Run a command…'],
    ['tags', 'Type to find a tag…'],
    ['help', 'Type to find a shortcut…'],
  ] as const)('the grey text of %s mode says what it looks for', (mode, text) => {
    render(<CommandPalette />)
    openPalette()
    act(() => useCommandPaletteStore.getState().setMode(mode))
    expect(screen.getByPlaceholderText(text)).toBeInTheDocument()
  })

  /** Which of these rows `>` lists: a way to the two sections some devices lack, and the bookmark. */
  async function offered(): Promise<string[]> {
    const { unmount } = render(<CommandPalette />)
    openPalette()
    act(() => useCommandPaletteStore.getState().setMode('commands'))
    await screen.findByTestId('palette-cmd-go-status')
    const rows = ['settings-keyboard', 'settings-agent', 'bookmark-page', 'unbookmark-page']
    const shown = rows.filter((id) => screen.queryByTestId(`palette-cmd-${id}`) !== null)
    unmount()
    return shown
  }

  it('leaves out the Settings sections a phone or tablet does not have', async () => {
    expect(await offered()).toEqual(['settings-keyboard', 'settings-agent'])
    _resetHardwareKeyboardLatchForTests()
    touch = true
    onAndroid()
    expect(await offered()).toEqual([])
  })

  it('offers to bookmark the page on screen, or to take its bookmark away', async () => {
    useTabsStore.setState({
      tabs: [{ id: '0', pageStack: [{ pageId: 'PAGE_A', title: 'Alpha' }], label: 'Alpha' }],
      activeTabIndex: 0,
    })
    useNavigationStore.setState({ currentView: 'page-editor' })
    expect((await offered()).slice(2)).toEqual(['bookmark-page'])
    held.set('PAGE_A', 1)
    seedBookmarks('SPACE_TEST', held)
    expect((await offered()).slice(2)).toEqual(['unbookmark-page'])
  })

  it('bookmarks the page on screen, and takes its bookmark away, closing each time', async () => {
    useTabsStore.setState({
      tabs: [{ id: '0', pageStack: [{ pageId: 'PAGE_A', title: 'Alpha' }], label: 'Alpha' }],
      activeTabIndex: 0,
    })
    useNavigationStore.setState({ currentView: 'page-editor' })
    render(<CommandPalette />)
    const choose = async (id: string): Promise<void> => {
      openPalette()
      act(() => useCommandPaletteStore.getState().setMode('commands'))
      fireEvent.click(await screen.findByTestId(`palette-cmd-${id}`))
      expect(useCommandPaletteStore.getState().open).toBe(false)
    }
    await choose('bookmark-page')
    await waitFor(() => expect([...held]).toEqual([['PAGE_A', 1]]))
    await choose('unbookmark-page')
    await waitFor(() => expect([...held]).toEqual([]))
  })

  it.each([
    ['>', 'commands'],
    ['#', 'tags'],
    ['?', 'help'],
  ])('Backspace on the empty input after %s returns to search mode', async (prefix, mode) => {
    render(<CommandPalette />)
    openPalette()
    fireEvent.change(screen.getByTestId('command-palette-input'), { target: { value: prefix } })
    await waitFor(() => {
      expect(useCommandPaletteStore.getState().mode).toBe(mode)
    })
    expect(useCommandPaletteStore.getState().query).toBe('')
    const input = screen.getByTestId('command-palette-input')
    fireEvent.keyDown(input, { key: 'Backspace' })
    expect(useCommandPaletteStore.getState().mode).toBe('search')
  })

  it('renders the loading status (sr-only) while the IPC is in flight', async () => {
    // (UX-should-9): visible loading affordance during
    // the debounce → IPC window. The shimmer is decorative; SR users
    // get the polite live-region announcement.
    let resolve: (v: Awaited<ReturnType<typeof searchBlocksPartitioned>>) => void = () => {}
    mockedSearchBlocksPartitioned.mockImplementation(
      () =>
        new Promise<Awaited<ReturnType<typeof searchBlocksPartitioned>>>((r) => {
          resolve = r
        }),
    )
    render(<CommandPalette />)
    openPalette()
    const input = screen.getByTestId('command-palette-input')
    fireEvent.change(input, { target: { value: 'pending' } })
    await waitFor(() => {
      expect(screen.getByTestId('palette-loading-status')).toHaveTextContent('Searching…')
      expect(screen.getByTestId('palette-loading-shimmer')).toBeInTheDocument()
    })
    // Resolve the IPC; the loading affordance clears.
    resolve(partitionedResp([], []))
    await waitFor(() => {
      expect(screen.getByTestId('palette-loading-status')).toHaveTextContent('')
      expect(screen.queryByTestId('palette-loading-shimmer')).toBeNull()
    })
  })

  it('command-mode rows render a leading Lucide icon (not plain text)', async () => {
    // (UX-should-2): every command row carries a leading
    // glyph so power-user scan-ability matches Raycast/Linear. We
    // verify the SVG presence inside the CommandItem rather than
    // pinning a specific icon (which would couple the test to
    // copy-tweaks).
    render(<CommandPalette />)
    openPalette()
    fireEvent.click(screen.getByTestId('palette-mode-chip'))
    await waitFor(() => {
      expect(screen.getByTestId('palette-cmd-go-settings')).toBeInTheDocument()
    })
    const row = screen.getByTestId('palette-cmd-go-settings')
    expect(row.querySelector('svg')).not.toBeNull()
  })

  it('page-header row renders Lucide FileText (not the legacy 📄 emoji)', async () => {
    mockedSearchBlocksPartitioned.mockResolvedValue(
      partitionedResp([makePageRow('PAGE_ICON', 'Iconic')], []),
    )
    render(<CommandPalette />)
    openPalette()
    const input = screen.getByTestId('command-palette-input')
    fireEvent.change(input, { target: { value: 'icon' } })
    await waitFor(() => {
      expect(screen.getByTestId('palette-page-header-PAGE_ICON')).toBeInTheDocument()
    })
    const row = screen.getByTestId('palette-page-header-PAGE_ICON')
    expect(row.querySelector('svg')).not.toBeNull()
    expect(row.textContent ?? '').not.toContain('📄')
  })
})

// ───────────────────────────────────────────────────────────────────
// Instant local rendering (decoupled from the debounced IPC)
// ───────────────────────────────────────────────────────────────────

describe('CommandPalette — instant local rendering (#2853)', () => {
  it('re-ranks already-loaded rows against the LIVE query before the debounced IPC for the new query resolves', async () => {
    vi.useFakeTimers()
    try {
      // Both pages are already loaded (from the first keystroke's
      // resolved IPC) before the ranking-sensitive second keystroke.
      mockedSearchBlocksPartitioned.mockResolvedValue(
        partitionedResp(
          [makePageRow('PAGE_ALLY', 'Ally'), makePageRow('PAGE_ALLYSON', 'Allyson')],
          [],
        ),
      )
      render(<CommandPalette />)
      openPalette()
      const input = screen.getByTestId('command-palette-input')

      // First keystroke: let the debounce + IPC round-trip settle so
      // `pages`/`blocks` are populated with both rows.
      fireEvent.change(input, { target: { value: 'ally' } })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100)
      })
      // `waitFor` polls via real timers internally, which deadlocks
      // under `vi.useFakeTimers()` — the state is already flushed
      // synchronously by the `act` above, so assert directly.
      expect(screen.getByTestId('palette-page-header-PAGE_ALLY')).toBeInTheDocument()
      expect(screen.getByTestId('palette-page-header-PAGE_ALLYSON')).toBeInTheDocument()
      // "ally" exact-matches "Ally" (band 4) and only prefix-matches
      // "Allyson" (band 3) — Ally ranks first.
      const allyHeaderBefore = screen.getByTestId('palette-page-header-PAGE_ALLY')
      const allysonHeaderBefore = screen.getByTestId('palette-page-header-PAGE_ALLYSON')
      expect(
        allyHeaderBefore.compareDocumentPosition(allysonHeaderBefore) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy()

      mockedSearchBlocksPartitioned.mockClear()
      // Second keystroke — type past "ally" to "allyson" WITHOUT
      // advancing the fake timers. The debounced IPC for "allyson" has
      // not fired yet (still inside the 80ms window), so `pages`/
      // `blocks` still hold the "ally"-fetched rows.
      fireEvent.change(input, { target: { value: 'allyson' } })
      expect(mockedSearchBlocksPartitioned).not.toHaveBeenCalled()

      // The already-loaded rows must have re-ranked SYNCHRONOUSLY
      // against the live "allyson" query: "Allyson" is now the exact
      // match (band 4) and "Ally" no longer matches at all (band 1) —
      // the order flips before any new IPC response exists.
      const allyHeaderAfter = screen.getByTestId('palette-page-header-PAGE_ALLY')
      const allysonHeaderAfter = screen.getByTestId('palette-page-header-PAGE_ALLYSON')
      expect(
        allysonHeaderAfter.compareDocumentPosition(allyHeaderAfter) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy()
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps the recents, whole, until the first answer, and that answer until the next one', async () => {
    vi.useFakeTimers()
    try {
      seedRecentPagesStore([
        { pageId: 'PAGE_APPLE', title: 'Apple Notes', visitedAt: '2026-05-01T00:00:00Z' },
        { pageId: 'PAGE_BANANA', title: 'Banana Bread', visitedAt: '2026-05-02T00:00:00Z' },
      ])
      let resolveIpc: (v: PartitionedResp) => void = () => {}
      mockedSearchBlocksPartitioned.mockImplementation(
        () =>
          new Promise<PartitionedResp>((resolve) => {
            resolveIpc = resolve
          }),
      )
      render(<CommandPalette />)
      openPalette()
      // Cold open — unfiltered recents.
      expect(screen.getByTestId('palette-recents-group')).toBeInTheDocument()
      expect(screen.getByTestId('palette-recent-PAGE_APPLE')).toBeInTheDocument()
      expect(screen.getByTestId('palette-recent-PAGE_BANANA')).toBeInTheDocument()

      const recents = () =>
        screen.queryAllByTestId(/^palette-recent-PAGE_/).map((row) => row.dataset['testid'])
      const input = screen.getByTestId('command-palette-input')
      fireEvent.change(input, { target: { value: 'app' } })
      expect(recents()).toEqual(['palette-recent-PAGE_APPLE', 'palette-recent-PAGE_BANANA'])
      // Flush the debounce so the IPC fires (and hangs on `resolveIpc`),
      // flipping `loading` true with no groups yet.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100)
      })
      // `waitFor` polls via real timers internally, which deadlocks
      // under `vi.useFakeTimers()` — the state is already flushed
      // synchronously by the `act` above, so assert directly.
      expect(screen.getByTestId('palette-loading-status')).toHaveTextContent('Searching…')
      expect(recents()).toEqual(['palette-recent-PAGE_APPLE', 'palette-recent-PAGE_BANANA'])

      // The FTS response lands — real groups supersede the local
      // recents. Switch to real timers before `waitFor` (which polls
      // via `setTimeout`) so it can actually settle.
      vi.useRealTimers()
      resolveIpc(partitionedResp([makePageRow('PAGE_APP', 'App Store')], []))
      await waitFor(() => {
        expect(screen.getByTestId('palette-page-header-PAGE_APP')).toBeInTheDocument()
      })
      expect(screen.queryByTestId('palette-recents-group')).not.toBeInTheDocument()
      expect(screen.getByTestId('palette-escalation-footer')).toBeInTheDocument()

      // The next letter's search runs: neither its rows nor the last row blinks.
      fireEvent.change(input, { target: { value: 'appl' } })
      await waitFor(() =>
        expect(screen.getByTestId('palette-loading-status')).toHaveTextContent('Searching…'),
      )
      expect(screen.getByTestId('palette-page-header-PAGE_APP')).toBeInTheDocument()
      expect(screen.getByTestId('palette-escalation-footer')).toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it('passes a vitest-axe scan while recents render during the loading window', async () => {
    vi.useFakeTimers()
    try {
      seedRecentPagesStore([
        { pageId: 'PAGE_APPLE', title: 'Apple Notes', visitedAt: '2026-05-01T00:00:00Z' },
      ])
      mockedSearchBlocksPartitioned.mockImplementation(() => new Promise(() => {}))
      const { container } = render(<CommandPalette />)
      openPalette()
      const input = screen.getByTestId('command-palette-input')
      fireEvent.change(input, { target: { value: 'app' } })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100)
      })
      // Assert directly — `waitFor` polls via real timers and deadlocks
      // under `vi.useFakeTimers()`; the state above is already flushed.
      expect(screen.getByTestId('palette-recent-PAGE_APPLE')).toBeInTheDocument()
      // `axe` relies on real async scheduling internally — switch back
      // before invoking it.
      vi.useRealTimers()
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    } finally {
      vi.useRealTimers()
    }
  })
})

// Obsidian's quick switcher: a query nothing matches offers to create
// the page, through the New page dialog every new-page entry point opens.
describe('CommandPalette — Create page', () => {
  async function typeQuery(query: string): Promise<void> {
    render(<CommandPalette />)
    openPalette()
    fireEvent.change(screen.getByTestId('command-palette-input'), { target: { value: query } })
    await screen.findByTestId('palette-create-page')
  }

  it('closes the palette and opens the New page dialog holding the query', async () => {
    const opened: string[] = []
    const listener = (e: Event) => opened.push((e as CustomEvent<NewPageRequest>).detail.title)
    window.addEventListener(OPEN_NEW_PAGE_DIALOG_EVENT, listener)
    try {
      await typeQuery('  Roadmap 2027 ')
      const row = screen.getByRole('option', {
        name: t('pageBrowser.createPageNamed', { name: 'Roadmap 2027' }),
      })
      fireEvent.click(row)
    } finally {
      window.removeEventListener(OPEN_NEW_PAGE_DIALOG_EVENT, listener)
    }
    expect(opened).toEqual(['Roadmap 2027'])
    expect(useCommandPaletteStore.getState().open).toBe(false)
  })

  const commandIds = () =>
    screen.queryAllByTestId(/^palette-cmd-(?!shortcut-)/).map((row) => row.dataset['testid'])

  it.each([
    ['trash', ['go-trash']],
    ['open TRASH', ['go-trash']],
    ['agen', ['go-agenda', 'settings-agent']],
    // Another name it has finds it as well, and so does a setting's.
    [
      'back',
      ['navigate-back', 'setting-settings.keepRunning.label', 'setting-settings.themeLabel'],
    ],
    ['theme', ['toggle-theme', 'setting-settings.themeLabel']],
    ['dark mode', ['toggle-theme', 'setting-settings.themeLabel']],
    ['restore', ['go-trash', 'setting-data.snapshotLabel']],
    ['backup', ['setting-data.snapshotLabel']],
    ['zoom', ['setting-settings.zoomLabel', 'setting-settings.fontSizeLabel']],
    ['calendar', ['go-month', 'setting-settings.weekStartLabel']],
    [
      'export',
      [
        'export-page-markdown',
        'setting-data.importFolderLabel',
        'setting-data.exportCurrentSpaceLabel',
      ],
    ],
    ['help', ['keyboard-shortcuts', 'setting-help.referenceTitle', 'setting-help.howToTitle']],
  ])('lists the commands %j names above Create page', async (query, ids) => {
    await typeQuery(query)
    expect(commandIds()).toEqual(ids.map((id) => `palette-cmd-${id}`))
    const rows = screen.getAllByRole('option')
    expect(rows[0]).toHaveAttribute('data-testid', `palette-cmd-${ids[0]}`)
    expect(rows[ids.length]).toHaveAttribute('data-testid', 'palette-create-page')
    await waitFor(() => expect(rows[0]).toHaveAttribute('aria-selected', 'true'))
    expect(await axe(screen.getByTestId('command-palette'))).toHaveNoViolations()
  })

  it.each([
    ['fr', 'historique', 'go-history'],
    ['fr', "l'agenda", 'go-agenda'],
    ['de', 'zustand', 'go-status'],
  ] as const)(
    'finds, in %s, the word %j after an apostrophe or a hyphen',
    async (language, query, id) => {
      await loadLocale(language)
      await i18n.changeLanguage(language)
      onTestFinished(async () => {
        await i18n.changeLanguage('en')
      })
      await typeQuery(query)
      expect(commandIds()).toEqual([`palette-cmd-${id}`])
    },
  )

  // "pen" is inside "Open", and "tr" and the one letter of "C++" are too short: Enter must not run
  // a command.
  it.each(['Roadmap', 'pen', 'tr', 'C++'])(
    'offers only Create page for %j, which names no command',
    async (query) => {
      await typeQuery(query)
      expect(commandIds()).toEqual([])
      expect(screen.queryByTestId('palette-commands-empty')).toBeNull()
      expect(screen.getAllByRole('option')[0]).toHaveAttribute('data-testid', 'palette-create-page')
    },
  )

  it('lists no more than three commands', async () => {
    await typeQuery('open')
    expect(commandIds()).toHaveLength(3)
  })

  it.each([
    [
      'a page of the very name typed',
      'Settings',
      ['palette-page-header-P', 'palette-cmd-go-settings'],
    ],
    [
      'the page of a tag of that name',
      'Tag/Settings',
      ['palette-page-header-P', 'palette-cmd-go-settings'],
    ],
    [
      'no page of that name',
      'Settings of old',
      ['palette-cmd-go-settings', 'palette-cmd-settings-general'],
    ],
  ])(
    'puts the commands, for %s, where Enter opens the better match',
    async (_case, title, first) => {
      let resolve!: (r: ReturnType<typeof partitionedResp>) => void
      mockedSearchBlocksPartitioned.mockReturnValue(
        new Promise((r) => {
          resolve = r
        }),
      )
      render(<CommandPalette />)
      openPalette()
      fireEvent.change(screen.getByTestId('command-palette-input'), {
        target: { value: 'settings' },
      })
      // Neither before the search starts nor while it runs.
      expect(screen.queryByTestId('palette-matching-commands')).toBeNull()
      await waitFor(() => expect(mockedSearchBlocksPartitioned).toHaveBeenCalled())
      expect(screen.queryByTestId('palette-matching-commands')).toBeNull()
      await act(async () => resolve(partitionedResp([makePageRow('P', title)], [])))
      const rows = screen.getAllByRole('option')
      expect(rows.slice(0, 2).map((row) => row.dataset['testid'])).toEqual(first)
      await waitFor(() => expect(rows[0]).toHaveAttribute('aria-selected', 'true'))
      expect(screen.getByTestId('palette-page-header-P')).toBeInTheDocument()
    },
  )

  it('puts a tag of the very name first, which has no page, and lists what has it', async () => {
    tagsOfSpace = [makeTag('T1', 'settings'), makeTag('T2', 'settings/old')]
    mockedSearchBlocksPartitioned.mockResolvedValue(
      partitionedResp([makePageRow('OLD', 'Settings of old')], []),
    )
    render(<CommandPalette />)
    openPalette()
    fireEvent.change(screen.getByTestId('command-palette-input'), { target: { value: 'settings' } })
    await screen.findByTestId('palette-page-header-OLD')
    const rows = screen.getAllByRole('option')
    expect(rows.slice(0, 2).map((row) => row.dataset['testid'])).toEqual([
      'palette-tag-T1',
      'palette-cmd-go-settings',
    ])
    expect(screen.queryByTestId('palette-tag-T2')).toBeNull()
    await waitFor(() => expect(rows[0]).toHaveAttribute('aria-selected', 'true'))
    fireEvent.click(rows[0] as HTMLElement)
    expect(useCommandPaletteStore.getState().pendingViewQuery).toBe('tag:#settings')
  })

  it.each([
    ['tomorrow', 'palette-day'],
    ['settings', 'palette-cmd-go-settings'],
    ['garden', 'palette-tag-T1'],
  ])('does not say that nothing matches %j above the row for it', async (query, row) => {
    tagsOfSpace = [makeTag('T1', 'garden')]
    await typeQuery(query)
    expect(await screen.findByTestId(row)).toBeInTheDocument()
    expect(screen.getByTestId('palette-create-page')).toBeInTheDocument()
    expect(screen.queryByTestId('palette-no-results')).toBeNull()
  })

  it('puts the day’s own page first where a block in it is what matched', async () => {
    useResolveStore.setState({ cache: new Map(), version: 0 })
    useResolveStore
      .getState()
      .batchSet([{ id: 'DAY', title: typedDay('tomorrow') as string, deleted: false }])
    mockedSearchBlocksPartitioned.mockResolvedValue(
      partitionedResp(
        [makePageRow('IDEAS', 'Tomorrow ideas')],
        [makeBlockRow('B', 'do it tomorrow', 'DAY')],
      ),
    )
    render(<CommandPalette />)
    openPalette()
    fireEvent.change(screen.getByTestId('command-palette-input'), { target: { value: 'tomorrow' } })
    const page = await screen.findByTestId('palette-page-header-DAY')
    expect(screen.getAllByRole('option')[0]).toBe(page)
    await waitFor(() => expect(page).toHaveAttribute('aria-selected', 'true'))
    expect(screen.queryByTestId('palette-day')).toBeNull()
  })

  it('offers Sync now only online, while no sync runs', async () => {
    await typeQuery('sync')
    expect(commandIds()).toContain('palette-cmd-sync-now')
    act(() => useSyncStore.setState({ state: 'syncing' }))
    onTestFinished(() => useSyncStore.setState({ state: 'idle' }))
    expect(commandIds()).not.toContain('palette-cmd-sync-now')
    act(() => useSyncStore.setState({ state: 'idle' }))
    expect(commandIds()).toContain('palette-cmd-sync-now')
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    act(() => void window.dispatchEvent(new Event('offline')))
    expect(commandIds()).not.toContain('palette-cmd-sync-now')
  })

  it('puts a tag of the very name first, once, though other pages rank before it', async () => {
    mockedSearchBlocksPartitioned.mockResolvedValue(
      partitionedResp(
        [makePageRow('OLD', 'Settings of old'), makePageRow('T', 'Tag/settings')],
        [],
      ),
    )
    render(<CommandPalette />)
    openPalette()
    fireEvent.change(screen.getByTestId('command-palette-input'), { target: { value: 'settings' } })
    await screen.findByTestId('palette-page-header-T')
    const pages = screen.getAllByTestId(/^palette-page-header-/).map((row) => row.dataset['testid'])
    expect(pages).toEqual(['palette-page-header-T', 'palette-page-header-OLD'])
  })

  it('moves the choice from a command to the page of the very name when that page arrives', async () => {
    mockedSearchBlocksPartitioned.mockResolvedValue(
      partitionedResp([makePageRow('OLD', 'Settings of old')], []),
    )
    render(<CommandPalette />)
    openPalette()
    const input = screen.getByTestId('command-palette-input')
    fireEvent.change(input, { target: { value: 'setting' } })
    await screen.findByTestId('palette-page-header-OLD')
    const command = screen.getByTestId('palette-cmd-go-settings')
    await waitFor(() => expect(command).toHaveAttribute('aria-selected', 'true'))
    mockedSearchBlocksPartitioned.mockResolvedValue(
      partitionedResp([makePageRow('P', 'Settings'), makePageRow('OLD', 'Settings of old')], []),
    )
    fireEvent.change(input, { target: { value: 'settings' } })
    const page = await screen.findByTestId('palette-page-header-P')
    expect(screen.getAllByRole('option')[0]).toBe(page)
    await waitFor(() => expect(page).toHaveAttribute('aria-selected', 'true'))
  })

  it('moves the choice from a command to the tag of the very name when the tags arrive', async () => {
    let answer!: (tags: TagCacheRow[]) => void
    vi.mocked(invoke).mockImplementation(
      mockInvokeCommands({
        ...bookmarkInvokeHandlers(held),
        ...pageNameHandlers(),
        list_all_tags_in_space: () =>
          new Promise<TagCacheRow[]>((resolve) => {
            answer = resolve
          }),
      }),
    )
    await typeQuery('settings')
    const command = screen.getByTestId('palette-cmd-go-settings')
    await waitFor(() => expect(command).toHaveAttribute('aria-selected', 'true'))
    await act(async () => answer([makeTag('T1', 'settings')]))
    await waitFor(() =>
      expect(screen.getByTestId('palette-tag-T1')).toHaveAttribute('aria-selected', 'true'),
    )
  })

  it('puts the day a text names first, above Create page, and opens it without making a page', async () => {
    useJournalStore.setState({ mode: 'agenda' })
    await typeQuery('tomorrow')
    const rows = screen.getAllByRole('option')
    expect(rows.map((row) => row.dataset['testid'])).toEqual([
      'palette-day',
      'palette-create-page',
      'palette-escalation-footer',
    ])
    await waitFor(() => expect(rows[0]).toHaveAttribute('aria-selected', 'true'))
    expect(await axe(screen.getByTestId('command-palette'))).toHaveNoViolations()
    fireEvent.click(screen.getByTestId('palette-day'))
    const { currentDate, mode } = useJournalStore.getState()
    expect(mode).toBe('daily')
    expect(formatDate(currentDate)).toBe(typedDay('tomorrow'))
    expect(useNavigationStore.getState().currentView).toBe('journal')
    expect(useCommandPaletteStore.getState().open).toBe(false)
  })

  it.each([
    ['fri', ['Fri'], ['palette-page-header-P0', 'palette-day']],
    ['fri', ['Friday plans'], ['palette-day', 'palette-page-header-P0']],
    // The day's own page is among the results: it is listed once.
    ['2027-01-02', ['2027-01-02'], ['palette-page-header-P0', 'palette-escalation-footer']],
  ])(
    'for %j with the page %j, lists the day after a page of the very name',
    async (query, titles, first) => {
      mockedSearchBlocksPartitioned.mockResolvedValue(
        partitionedResp(
          titles.map((title, i) => makePageRow(`P${i}`, title)),
          [],
        ),
      )
      render(<CommandPalette />)
      openPalette()
      fireEvent.change(screen.getByTestId('command-palette-input'), { target: { value: query } })
      await screen.findByTestId('palette-page-header-P0')
      const rows = screen.getAllByRole('option')
      expect(rows.slice(0, 2).map((row) => row.dataset['testid'])).toEqual(first)
      await waitFor(() => expect(rows[0]).toHaveAttribute('aria-selected', 'true'))
    },
  )

  it('stands below the matches, unlit, where no page has that very name', async () => {
    mockedSearchBlocksPartitioned.mockResolvedValue(
      partitionedResp([makePageRow('PAGE_T', 'Travel ideas')], []),
    )
    await typeQuery('Travel')
    const rows = screen.getAllByRole('option').map((row) => row.dataset['testid'])
    expect(rows.slice(-3)).toEqual([
      'palette-page-header-PAGE_T',
      'palette-create-page',
      'palette-escalation-footer',
    ])
    expect(screen.getByTestId('palette-page-header-PAGE_T')).toHaveAttribute(
      'aria-selected',
      'true',
    )
  })

  it('is not offered for the name of a page there is', async () => {
    mockedSearchBlocksPartitioned.mockResolvedValue(
      partitionedResp([makePageRow('PAGE_R', 'Roadmap')], []),
    )
    render(<CommandPalette />)
    openPalette()
    fireEvent.change(screen.getByTestId('command-palette-input'), { target: { value: 'Roadmap' } })
    await screen.findByTestId('palette-page-header-PAGE_R')
    expect(screen.queryByTestId('palette-create-page')).toBeNull()
  })

  it('has no a11y violations with the Create page row shown', async () => {
    await typeQuery('Roadmap 2027')
    expect(screen.getByTestId('palette-create-page')).toBeInTheDocument()
    expect(await axe(screen.getByTestId('command-palette'))).toHaveNoViolations()
  })
})

describe('CommandPalette — the row Enter takes', () => {
  /** Each search waits until the test answers it, by its text. */
  function holdSearches(): (query: string, pages: SearchRow[]) => Promise<void> {
    const waiting = new Map<string, (r: PartitionedResp) => void>()
    mockedSearchBlocksPartitioned.mockImplementation(
      ({ query }) => new Promise((resolve) => waiting.set(query, resolve)),
    )
    return async (query, pages) => {
      await waitFor(() => expect(waiting.has(query)).toBe(true))
      await act(async () => waiting.get(query)?.(partitionedResp(pages, [])))
    }
  }
  const input = () => screen.getByTestId('command-palette-input')
  const type = (value: string) => fireEvent.change(input(), { target: { value } })
  const lit = () =>
    screen
      .queryAllByRole('option')
      .filter((row) => row.getAttribute('aria-selected') === 'true')
      .map((row) => row.dataset['testid'])
  const openPageTitle = () => {
    const { tabs, activeTabIndex } = useTabsStore.getState()
    return tabs[activeTabIndex]?.pageStack.at(-1)?.title
  }

  let rerender: (ui: React.ReactElement) => void
  beforeEach(() => {
    seedOneTab()
    // Tests above put a spy in its place.
    useTabsStore.setState({ navigateToPage: useTabsStore.getInitialState().navigateToPage })
    openPalette()
    ;({ rerender } = render(<CommandPalette />))
  })

  it('waits for the answer to the typed text, never the rows of the one before', async () => {
    const answer = holdSearches()
    type('roadmap')
    await answer('roadmap', [makePageRow('ROAD', 'Roadmap')])
    type('recipes')
    fireEvent.keyDown(input(), { key: 'Enter' })
    expect(openPageTitle()).toBe('Current')
    await answer('recipes', [makePageRow('REC', 'Recipes')])
    expect(openPageTitle()).toBe('Recipes')
    expect(useCommandPaletteStore.getState().open).toBe(false)
  })

  it('waits from an empty field too, and opens behind for Ctrl+Enter', async () => {
    const answer = holdSearches()
    type('recipes')
    fireEvent.keyDown(input(), { key: 'Enter', ctrlKey: true })
    await answer('recipes', [makePageRow('REC', 'Recipes')])
    expectOpenedBehind('REC', 'Recipes')
  })

  it('leaves Home and End to the typed text, and to the list in an empty field', async () => {
    const answer = holdSearches()
    type('recipes')
    await answer('recipes', [makePageRow('A', 'Recipes A'), makePageRow('B', 'Recipes B')])
    const first = lit()
    expect(first).toEqual(['palette-page-header-A'])
    expect(fireEvent.keyDown(input(), { key: 'End' })).toBe(true)
    expect(lit()).toEqual(first)
    type('')
    await screen.findByTestId('palette-commands-navigate')
    fireEvent.keyDown(input(), { key: 'End' })
    expect(screen.getAllByRole('option').at(-1)).toHaveAttribute('aria-selected', 'true')
  })

  it('goes ten rows with Page Down, and no further than the ends', async () => {
    const answer = holdSearches()
    type('recipes')
    const ids = Array.from({ length: 8 }, (_, i) => `R${i}`)
    await answer(
      'recipes',
      ids.map((id) => makePageRow(id, `Recipes ${id}`)),
    )
    const rows = screen.getAllByRole('option')
    expect(rows).toHaveLength(10)
    fireEvent.keyDown(input(), { key: 'ArrowDown' })
    fireEvent.keyDown(input(), { key: 'PageDown' })
    expect(lit()).toEqual(['palette-escalation-footer'])
    fireEvent.keyDown(input(), { key: 'PageUp' })
    expect(lit()).toEqual(['palette-page-header-R0'])
  })

  it('the Search shortcut takes the typed words to Search', () => {
    type('recipes')
    fireEvent.keyDown(input(), { key: 'F', ctrlKey: true, shiftKey: true })
    expect(useCommandPaletteStore.getState()).toMatchObject({
      open: false,
      pendingViewQuery: 'recipes',
    })
    expect(useNavigationStore.getState().currentView).toBe('search')
  })

  it('looks for the words not, and, or as words', async () => {
    type('not today')
    await waitFor(() => expect(mockedSearchBlocksPartitioned).toHaveBeenCalled())
    expect(mockedSearchBlocksPartitioned.mock.calls[0]?.[0].query).toBe('"not" today')
  })

  it('is forgotten when the text changes', async () => {
    const answer = holdSearches()
    type('recipe')
    fireEvent.keyDown(input(), { key: 'Enter' })
    type('recipes')
    await answer('recipes', [makePageRow('REC', 'Recipes')])
    expect(lit()).toEqual(['palette-page-header-REC'])
    expect(openPageTitle()).toBe('Current')
  })

  it('is taken back by Escape, though the palette is still on its way out', async () => {
    const answer = holdSearches()
    rerender(<Palette open />)
    type('recipes')
    fireEvent.keyDown(input(), { key: 'Enter' })
    await waitFor(() => expect(mockedSearchBlocksPartitioned).toHaveBeenCalled())
    act(() => useCommandPaletteStore.getState().close())
    await answer('recipes', [makePageRow('REC', 'Recipes')])
    expect(openPageTitle()).toBe('Current')
  })

  it.each([
    { isComposing: true },
    // WebKit ends the composition before the Enter that confirms it.
    { keyCode: 229 },
  ])('is no answer while an input method composes (%j)', async (composing) => {
    const answer = holdSearches()
    type('recipes')
    fireEvent.keyDown(input(), { key: 'Enter', ...composing })
    await answer('recipes', [makePageRow('REC', 'Recipes')])
    expect(openPageTitle()).toBe('Current')
  })

  it('runs the tag in # mode once the typed text is answered', async () => {
    type('#')
    await waitFor(() => expect(useCommandPaletteStore.getState().mode).toBe('tags'))
    let resolve!: (r: Awaited<ReturnType<typeof searchBlocks>>) => void
    mockedSearchBlocks.mockReturnValue(
      new Promise((r) => {
        resolve = r
      }),
    )
    type('garde')
    fireEvent.keyDown(input(), { key: 'Enter' })
    await waitFor(() => expect(mockedSearchBlocks).toHaveBeenCalled())
    await act(async () =>
      resolve({
        items: [{ ...makePageRow('T1', 'garden'), block_type: 'tag' }],
        next_cursor: null,
        has_more: false,
        total_count: null,
      }),
    )
    await waitFor(() =>
      expect(useCommandPaletteStore.getState().pendingViewQuery).toBe('tag:#garden'),
    )
  })

  it.each([
    ['the row menu opened', '{Tab}'],
    ['Page Down', '{PageDown}'],
    ['an arrow', '{ArrowUp}'],
  ])('is not opened by an Enter that waited once %s followed it', async (_, key) => {
    const answer = holdSearches()
    type('r')
    await answer('r', [makePageRow('RA', 'Ra')])
    type('rec')
    fireEvent.keyDown(input(), { key: 'Enter' })
    await userEvent.keyboard(key)
    await answer('rec', [makePageRow('REC', 'Recipes')])
    expect(openPageTitle()).toBe('Current')
    expect(useCommandPaletteStore.getState()).toMatchObject({ open: true, pendingViewQuery: null })
  })

  it('has its menu closed when an answer takes the row away', async () => {
    const answer = holdSearches()
    type('r')
    await answer('r', [makePageRow('RA', 'Ra')])
    type('rec')
    await userEvent.keyboard('{Tab}')
    expect(screen.getByRole('menu')).toBeInTheDocument()
    await answer('rec', [makePageRow('REC', 'Recipes')])
    expect(screen.queryByRole('menu')).toBeNull()
    expect(input()).toHaveFocus()
  })

  it('is the first row of an answer in which none of the last rows is left', async () => {
    const answer = holdSearches()
    type('r')
    await answer(
      'r',
      ['Ra', 'Ruby notes', 'Rust notes'].map((title) => makePageRow(title, title)),
    )
    expect(lit()).toEqual(['palette-page-header-Ra'])
    type('rec')
    await answer(
      'rec',
      ['Recipes', 'Records'].map((title) => makePageRow(title, title)),
    )
    expect(lit()).toEqual([screen.getAllByRole('option')[0]?.dataset['testid']])
  })

  it.each([
    { key: 'ArrowDown' },
    { key: 'j', ctrlKey: true },
    { key: 'о', code: 'KeyJ', ctrlKey: true },
  ])('stays the one %j chose while the answer lands, if it is still there', async (move) => {
    const answer = holdSearches()
    const [road, ruby, rust] = ['Ra', 'Rab', 'Raby'].map((title) => makePageRow(title, title))
    type('r')
    await answer('r', [road, ruby, rust] as SearchRow[])
    type('ra')
    fireEvent.keyDown(input(), move)
    expect(lit()).toEqual(['palette-page-header-Rab'])
    await answer('ra', [road, ruby] as SearchRow[])
    expect(lit()).toEqual(['palette-page-header-Rab'])
    fireEvent.keyDown(input(), { key: 'Enter' })
    expect(openPageTitle()).toBe('Rab')
  })

  it('waits for the tags again when # mode is entered a second time', async () => {
    const tags = {
      items: [Object.assign(makePageRow('T1', 'garden'), { block_type: 'tag' })],
      next_cursor: null,
      has_more: false,
      total_count: null,
    }
    mockedSearchBlocks.mockResolvedValueOnce(tags)
    type('#')
    type('garden')
    await screen.findByTestId('palette-tag-T1')
    act(() => useCommandPaletteStore.getState().setMode('search'))
    let resolve!: (r: typeof tags) => void
    mockedSearchBlocks.mockReturnValue(
      new Promise((r) => {
        resolve = r
      }),
    )
    type('#')
    type('garde')
    fireEvent.keyDown(input(), { key: 'Enter' })
    await waitFor(() => expect(mockedSearchBlocks).toHaveBeenCalledTimes(2))
    await act(async () => resolve(tags))
    expect(useCommandPaletteStore.getState().pendingViewQuery).toBe('tag:#garden')
  })

  it('is the lit tag also while the typed text is not answered', async () => {
    act(() => useCommandPaletteStore.getState().close())
    tagsOfSpace = [{ ...makeTag('T1', 'gardening'), usage_count: 9 }, makeTag('T2', 'garden')]
    mockedSearchBlocks.mockReturnValue(new Promise(() => {}))
    openPalette()
    type('#')
    await screen.findByTestId('palette-tag-T1')
    type('gar')
    expect(lit()).toEqual(['palette-tag-T1'])
    fireEvent.keyDown(input(), { key: 'Enter' })
    expect(useCommandPaletteStore.getState().pendingViewQuery).toBe('tag:#gardening')
  })

  it('is the tag of the very name, also while that name is not answered', async () => {
    act(() => useCommandPaletteStore.getState().close())
    tagsOfSpace = [{ ...makeTag('T1', 'gardening'), usage_count: 9 }, makeTag('T2', 'garden')]
    mockedSearchBlocks.mockReturnValue(new Promise(() => {}))
    openPalette()
    type('#')
    await screen.findByTestId('palette-tag-T1')
    type('garde')
    expect(lit()).toEqual(['palette-tag-T1'])
    type('garden')
    expect(lit()).toEqual(['palette-tag-T2'])
    fireEvent.keyDown(input(), { key: 'Enter' })
    expect(useCommandPaletteStore.getState().pendingViewQuery).toBe('tag:#garden')
  })

  it('is the first row after each change of mode', async () => {
    act(() => {
      seedRecentPagesStore(
        ['One', 'Two', 'Three'].map((title) => ({
          pageId: title,
          title,
          visitedAt: '2026-05-01T00:00:00Z',
        })),
      )
    })
    act(() => useCommandPaletteStore.getState().close())
    tagsOfSpace = ['garden', 'grass'].map((name) => makeTag(name, name))
    openPalette()
    const first = () => [screen.getAllByRole('option')[0]?.dataset['testid']]
    for (const prefix of ['>', '#', '?', '#']) {
      type(prefix)
      await waitFor(() => expect(useCommandPaletteStore.getState().query).toBe(''))
      if (prefix === '#') await screen.findByTestId('palette-tag-garden')
      expect([prefix, lit()]).toEqual([prefix, first()])
      act(() => useCommandPaletteStore.getState().setMode('search'))
      expect(screen.getByTestId('palette-recents-group')).toBeInTheDocument()
      expect([`${prefix} left`, lit()]).toEqual([`${prefix} left`, first()])
    }
  })

  it('is the page to link, after [[ typed where Ctrl+O opened the palette', async () => {
    act(() => useCommandPaletteStore.setState({ pagesFirst: true }))
    const answer = holdSearches()
    type('[[rec')
    await answer('rec', [makePageRow('REC', 'Recipes')])
    expect(lit()).toEqual(['palette-page-header-REC'])
  })

  it('is the first recent page that is not on screen', async () => {
    act(() => {
      useCommandPaletteStore.getState().close()
      useNavigationStore.setState({ currentView: 'page-editor' })
      seedRecentPagesStore([
        { pageId: 'BEFORE', title: 'Before', visitedAt: '2026-05-01T00:00:00Z' },
        { pageId: 'CUR', title: 'Current', visitedAt: '2026-05-02T00:00:00Z' },
      ])
      openPalette()
    })
    expect(screen.queryByTestId('palette-recent-CUR')).toBeNull()
    fireEvent.keyDown(input(), { key: 'Enter' })
    expect(openPageTitle()).toBe('Before')
  })

  it.each([
    [true, 'palette-page-header-MEET'],
    [false, 'palette-cmd-new-meeting'],
  ])('with pagesFirst %j, "meet" lights %s', async (pagesFirst, row) => {
    act(() => useCommandPaletteStore.setState({ pagesFirst }))
    const answer = holdSearches()
    type('meet')
    await answer('meet', [makePageRow('MEET', 'Team meetings'), makePageRow('IN', 'Unmeetable')])
    expect(lit()).toEqual([row])
    const rows = screen.getAllByRole('option').map((option) => option.dataset['testid'])
    expect(rows.filter((id) => id === 'palette-page-header-MEET')).toHaveLength(1)
    // "meet" begins no word of this one, so it stays below the commands.
    expect(rows.indexOf('palette-page-header-IN')).toBeGreaterThan(
      rows.indexOf('palette-cmd-new-meeting'),
    )
  })
})

describe('CommandPalette — pages by name', () => {
  function withPages(pages: NamedPage[]): void {
    vi.mocked(invoke).mockImplementation(
      mockInvokeCommands({
        ...bookmarkInvokeHandlers(held),
        ...pageNameHandlers(pages),
        list_all_tags_in_space: () => [],
        load_page_subtree: () => ({ blocks: [], truncated: false, total: 0 }),
      }),
    )
  }
  const type = (value: string) =>
    fireEvent.change(screen.getByTestId('command-palette-input'), { target: { value } })

  it('puts a page with a short name first, though the search does not return it', async () => {
    withPages([
      { id: 'HR', title: 'HR' },
      // Its letters are in order, but apart: no match for a palette row.
      { id: 'FAR', title: 'House repairs' },
    ])
    mockedSearchBlocksPartitioned.mockResolvedValue(
      partitionedResp([makePageRow('CHRIS', 'Chris')], []),
    )
    openPalette()
    render(<CommandPalette />)
    type('hr')
    const row = await screen.findByTestId('palette-page-header-HR')
    expect(screen.getAllByRole('option')[0]).toBe(row)
    expect(screen.getByTestId('palette-page-header-CHRIS')).toBeInTheDocument()
    expect(screen.queryByTestId('palette-page-header-FAR')).toBeNull()
  })

  it('finds a page typed without the marks in its title', async () => {
    withPages([
      { id: 'NEXT', title: "What's next?" },
      { id: 'NODE', title: 'Node.js' },
    ])
    mockedSearchBlocksPartitioned.mockResolvedValue(partitionedResp([], []))
    openPalette()
    render(<CommandPalette />)
    type('whats next')
    expect(await screen.findByTestId('palette-page-header-NEXT')).toBeInTheDocument()
    expect(screen.queryByTestId('palette-page-header-NODE')).toBeNull()
  })

  it('finds such a page behind more than a list of others', async () => {
    withPages([
      ...Array.from({ length: 9 }, (_, n) => ({ id: `N${n}`, title: `Node.js ${n}` })),
      { id: 'NODE', title: 'Node.js' },
    ])
    mockedSearchBlocksPartitioned.mockResolvedValue(partitionedResp([], []))
    openPalette()
    render(<CommandPalette />)
    type('nodejs')
    const row = await screen.findByTestId('palette-page-header-NODE')
    expect(screen.getAllByRole('option')[0]).toBe(row)
  })

  it('reads the marks between digits: a version is in no day', async () => {
    withPages([
      { id: 'DAY', title: '2025-12-01' },
      { id: 'COSTS', title: 'Costs 5.12' },
    ])
    openPalette()
    render(<CommandPalette />)
    type('5.12')
    expect(await screen.findByTestId('palette-page-header-COSTS')).toBeInTheDocument()
    expect(screen.queryByTestId('palette-page-header-DAY')).toBeNull()
  })

  it('puts a page of the recent ones first, but not the one on screen', async () => {
    act(() => {
      useNavigationStore.setState({ currentView: 'page-editor' })
      useTabsStore.setState({
        tabs: [{ id: '0', pageStack: [{ pageId: 'MAP', title: 'Roadmap' }], label: 'Roadmap' }],
        activeTabIndex: 0,
      })
      seedRecentPagesStore(
        ['Roadmap', 'Road trip to the sea'].map((title) => ({
          pageId: title === 'Roadmap' ? 'MAP' : 'TRIP',
          title,
          visitedAt: '2026-05-01T00:00:00Z',
        })),
      )
    })
    mockedSearchBlocksPartitioned.mockResolvedValue(
      partitionedResp(
        [
          makePageRow('MAP', 'Roadmap'),
          makePageRow('ROADS', 'Roads'),
          makePageRow('TRIP', 'Road trip to the sea'),
        ],
        [],
      ),
    )
    openPalette()
    render(<CommandPalette />)
    type('road')
    await screen.findByTestId('palette-page-header-MAP')
    expect(
      screen
        .getAllByRole('option')
        .slice(0, 3)
        .map((row) => row.dataset['testid']),
    ).toEqual(['TRIP', 'ROADS', 'MAP'].map((id) => `palette-page-header-${id}`))
  })

  it('finds a page by its alias, names the alias, and puts it first when typed whole', async () => {
    withPages([{ id: 'GIFTS', title: 'Christmas presents', aliases: ['Xmas'] }])
    mockedSearchBlocksPartitioned.mockResolvedValue(
      partitionedResp([makePageRow('PARTY', 'Xmas party')], []),
    )
    openPalette()
    render(<CommandPalette />)
    type('xmas')
    const row = await screen.findByTestId('palette-page-header-GIFTS')
    expect(row).toHaveTextContent('Christmas presents')
    expect(within(row).getByTestId('palette-alias-match-tag')).toHaveTextContent('alias: Xmas')
    expect(screen.getAllByRole('option')[0]).toBe(row)
    expect(await axe(screen.getByTestId('command-palette'))).toHaveNoViolations()
  })

  it('keeps the search’s own rows when matching the names fails', async () => {
    const fail = () => {
      throw new Error('no names')
    }
    vi.mocked(invoke).mockImplementation(
      mockInvokeCommands({
        ...bookmarkInvokeHandlers(held),
        list_all_tags_in_space: () => [],
        load_page_subtree: () => ({ blocks: [], truncated: false, total: 0 }),
        list_all_pages_in_space: fail,
        search_blocks: fail,
        list_page_aliases_by_prefix: fail,
      }),
    )
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
    mockedSearchBlocksPartitioned.mockResolvedValue(
      partitionedResp([makePageRow('REC', 'Recipes')], []),
    )
    openPalette()
    render(<CommandPalette />)
    type('recipes')
    expect(await screen.findByTestId('palette-page-header-REC')).toBeInTheDocument()
    expect(warn).toHaveBeenCalledWith(
      'CommandPalette',
      'matching page names failed',
      undefined,
      expect.any(Error),
    )
    warn.mockRestore()
  })
})

describe('CommandPalette — saved views', () => {
  const view = (id: string, name: string, kind: 'query' | 'pages'): SavedView => ({
    id,
    name,
    payload:
      kind === 'query'
        ? { kind, spec: { filter: { type: 'And', children: [] }, sort: [], fulltext: 'budget' } }
        : { kind, filters: [], sort: 'alphabetical' },
  })

  it('opens a view of Advanced Query by its name', async () => {
    queryClient.setQueryData(savedViewsQueryKey('SPACE_TEST'), [
      view('V1', 'Weekly review', 'query'),
      view('V2', 'Weekly pages', 'pages'),
    ])
    const user = userEvent.setup()
    render(<CommandPalette />)
    openPalette()
    await user.type(screen.getByTestId('command-palette-input'), 'weekly')
    const group = await screen.findByTestId('palette-saved-views')
    expect(within(group).getAllByRole('option')).toHaveLength(1)
    await user.click(await screen.findByRole('option', { name: 'Weekly review' }))
    expect(useCommandPaletteStore.getState().open).toBe(false)
    expect(useNavigationStore.getState().currentView).toBe('query')
    const controls = selectAdvancedQueryControlsForSpace(
      useAdvancedQueryStore.getState(),
      'SPACE_TEST',
    )
    expect(controls.fulltext).toBe('budget')
  })
})
