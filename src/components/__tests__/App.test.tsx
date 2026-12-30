/**
 * Tests for App component.
 *
 * Validates:
 *  - Renders with sidebar and default view (Journal)
 *  - Clicking nav items switches views
 *  - All views render (Journal, Pages, Tags, Trash, Settings › App health)
 *  - a11y compliance
 *
 * Its time is its test count: each test boots the whole App, and the first
 * test into each lazily loaded dialog also loads that chunk.
 */

import { invoke } from '@tauri-apps/api/core'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { addDays, addMonths, addWeeks, subDays, subMonths, subWeeks } from 'date-fns'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { makePageHeading } from '@/__tests__/fixtures'
import { mockInvokeCommands } from '@/__tests__/helpers/invoke'
import { App } from '@/App'
import { getPaletteCommand } from '@/hooks/palette-commands'
import { recordOffPage } from '@/hooks/undo-message'
import { FocusModeProvider } from '@/hooks/useFocusMode'
import { _resetHardwareKeyboardLatchForTests } from '@/hooks/useHasHardwareKeyboard'
import { useIsMobile } from '@/hooks/useIsMobile'
import { useIsTouch } from '@/hooks/useIsTouch'
import { PrimaryFocusProvider } from '@/hooks/usePrimaryFocus'
import { announce } from '@/lib/announcer'
import type { BugReport } from '@/lib/bindings'
import { i18n, t } from '@/lib/i18n'
import { logger } from '@/lib/logger'
import type { NameChange } from '@/lib/name-change-bus'
import { subscribeToNameChanges } from '@/lib/name-change-bus'
import {
  CLOSE_ALL_OVERLAYS_EVENT,
  openNewMeetingDialog,
  openQuickCapture,
  TOGGLE_FOCUS_MODE_EVENT,
} from '@/lib/overlay-events'
import { setWindowTitle } from '@/lib/platform/window'
import { useBlockStore } from '@/stores/blocks'
import { useBootStore } from '@/stores/boot'
import { useJournalStore } from '@/stores/journal'
import { useNavigationStore } from '@/stores/navigation'
import { useRecentPagesStore } from '@/stores/recent-pages'
import { keyFor, useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'
import { useSyncStore } from '@/stores/sync'
import { selectPageStack, useTabsStore } from '@/stores/tabs'
import { useUndoStore } from '@/stores/undo'
import { useCommandPaletteStore } from '@/stores/useCommandPaletteStore'
import { useInPageFindStore } from '@/stores/useInPageFindStore'
import { useSearchSheetStore } from '@/stores/useSearchSheetStore'
// ViewDispatcher preloads every lazy view at idle after mount, so the first test into a
// view can wait on its chunk behind the others, past its `waitFor` under load. Loading
// them here moves that cost into the import phase, which has no timeout.
import '@/components/AdvancedQuery/AdvancedQueryView'
import '@/components/graph/GraphView'
import '@/components/history/HistoryView'
import '@/components/PageBrowser'
import '@/components/pages/PageEditor'
import '@/components/pages/SettingsView'
import '@/components/SearchPanel'
import '@/components/TagsView'
import '@/components/templates/TemplatesView'
import '@/components/TrashView'

// Replace `setWindowTitle` with a vitest spy so we can assert the
// App-level effect calls it with `"<SpaceName> · Agaric"`.
vi.mock('@/lib/platform/window', () => ({
  setWindowTitle: vi.fn().mockResolvedValue(undefined),
}))

// Controllable mobile mock so we can flip the breakpoint per-test
// without fiddling with window.innerWidth + matchMedia polyfills.
vi.mock('@/hooks/useIsMobile', () => ({
  useIsMobile: vi.fn(() => false),
}))
vi.mock('@/hooks/useIsTouch', () => ({
  useIsTouch: vi.fn(() => false),
}))

vi.mock('@/lib/announcer', () => ({
  announce: vi.fn(),
}))

vi.mock('@/lib/logger', () => ({
  logger: {
    error: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
    debug: vi.fn(),
  },
}))

// Mock DeviceManagement to prevent its own IPC calls from interfering
vi.mock('@/components/peers/DeviceManagement', () => ({
  DeviceManagement: () => <div data-testid="device-management">Device ID: mock-device</div>,
}))

// Mock LinkedReferences to prevent list_backlinks_grouped IPC calls
vi.mock('@/components/backlinks/LinkedReferences', () => ({
  LinkedReferences: () => <div data-testid="linked-references" />,
}))

// Mock PagePropertyTable to prevent get_properties/list_property_defs IPC calls
vi.mock('@/components/pages/PagePropertyTable', () => ({
  PagePropertyTable: () => <div data-testid="page-property-table" />,
}))

// Stub the three search overlays so a test can see whether App mounted them:
// each renders nothing while closed, so the real ones look the same
// mounted or not.
vi.mock('@/components/common/CommandPalette', () => ({
  CommandPalette: ({ open }: { open: boolean }) =>
    open ? <div data-testid="command-palette-stub" /> : null,
}))
// Wraps the real ViewDispatcher to capture the `onPageSelect` App hands it, so a test can
// open a page the way a view does when it has no title for it.
const { viewHandlers } = vi.hoisted(() => ({
  viewHandlers: { onPageSelect: null as null | ((pageId: string, title?: string) => void) },
}))
vi.mock('@/components/pages/ViewDispatcher', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/pages/ViewDispatcher')>()
  return {
    ...actual,
    ViewDispatcher: (props: React.ComponentProps<typeof actual.ViewDispatcher>) => {
      viewHandlers.onPageSelect = props.onPageSelect
      return <actual.ViewDispatcher {...props} />
    },
  }
})
vi.mock('@/components/query/InPageFind', () => ({
  InPageFind: ({ variant }: { variant: string }) => (
    <div data-testid="in-page-find-stub" data-variant={variant} />
  ),
}))
vi.mock('@/components/mobile/SearchSheet', () => ({
  SearchSheet: () => <div data-testid="search-sheet-stub" />,
}))

// Mock useSyncTrigger to prevent automatic sync in tests. The `syncAll`
// Spy is hoisted so individual tests can assert on it (verifies
// the non-empty-peers branch still forwards to `syncAll()` after the
// no-peers guard short-circuits the empty branch).
const { mockSyncAll } = vi.hoisted(() => ({ mockSyncAll: vi.fn() }))
vi.mock('@/hooks/useSyncTrigger', () => ({
  useSyncTrigger: () => ({ syncing: false, syncAll: mockSyncAll }),
}))

const mockedInvoke = vi.mocked(invoke)
const mockedUseIsMobile = vi.mocked(useIsMobile)
const mockedUseIsTouch = vi.mocked(useIsTouch)

const emptyPage = { items: [], next_cursor: null, has_more: false, total_count: null }
// What a command no test stubs answers: the flat-list commands an empty list, the rest an
// empty page. An object where a list belongs crashed `PageHeader` behind its error boundary.
const FLAT_LIST_COMMANDS = new Set([
  'list_all_tags_in_space',
  'get_properties',
  'list_referencing_keys',
])
const unstubbed = (cmd: string) => (FLAT_LIST_COMMANDS.has(cmd) ? [] : emptyPage)

beforeEach(() => {
  vi.clearAllMocks()
  // A page a test just made keeps the keys for its editor, which these tests stub, until a press.
  fireEvent.pointerDown(window)

  // Desktop-by-default so the TabBar + QuickAccessBar
  // render the same way they do in the app. Individual tests flip this via
  // mockedUseIsMobile.
  mockedUseIsMobile.mockReturnValue(false)
  mockedUseIsTouch.mockReturnValue(false)

  // Start with boot already completed so BootGate renders children immediately.
  // This avoids the async boot cycle on every test — boot logic is tested in boot.test.ts.
  useBootStore.setState({ state: 'ready', error: null })

  // Reset the navigation store so each test starts at the default view.
  // also clear the per-space slices so tabs from a
  // previous test don't leak into the current test's active space via
  // the per-space selector fall-back.
  useNavigationStore.setState({
    currentView: 'journal',
    selectedBlockId: null,
    // Clear the Settings-tab handoff slot so a consumed-late value
    // from a previous test can't flip the tab in an unrelated test.
    pendingSettingsTab: null,
  })
  useTabsStore.setState({
    tabs: [{ id: '0', pageStack: [], label: '' }],
    activeTabIndex: 0,
    tabsBySpace: {},
    activeTabIndexBySpace: {},
  })

  // Reset the recent-pages MRU so QuickAccessBar recents
  // Zone tests are isolated. Phase 3 — clear the per-space MRU
  // slices for the same reason.
  useRecentPagesStore.setState({ recentPages: [], recentPagesBySpace: {} })

  // reset the space store so SpaceSwitcher renders
  // deterministic state regardless of test ordering.
  //
  // seed a "Personal" space so the new-page flow (which
  // now routes through `createPageInSpace` and refuses to fire when
  // `currentSpaceId == null`) has a valid space to attach to. Tests
  // that need to exercise the unhydrated branch can override this
  // locally in their own `beforeEach`.
  useSpaceStore.setState({
    currentSpaceId: 'SPACE_PERSONAL',
    availableSpaces: [{ id: 'SPACE_PERSONAL', name: 'Personal', accent_color: 'accent-emerald' }],
    isReady: true,
  })

  // reset the resolve store so the `cache` state
  // doesn't leak between tests (and so the space-switch clear-cache
  // test can observe a deterministic starting state).
  useResolveStore.setState({
    cache: new Map(),
    version: 0,
    _preloaded: false,
  })

  // Reset the sync store so lastSyncedAt is null.
  useSyncStore.getState().reset()

  // Reset theme state.
  localStorage.removeItem('theme-preference')
  localStorage.removeItem('agaric:draft:quick-capture')
  document.documentElement.classList.remove('dark')

  // Reset the boot-applied editor font size.
  localStorage.removeItem('agaric-font-size')
  document.documentElement.style.removeProperty('--agaric-font-size')

  // Dismiss onboarding modal so it doesn't block interactions.
  localStorage.setItem('agaric-onboarding-done', 'true')

  // Default mock: all invoke calls return an empty page response.
  // This covers: boot store's list_blocks, JournalPage, PageBrowser, TagList, TrashView.
  //
  // `list_spaces` returns a flat `SpaceRow[]` rather
  // than the paginated `{items,next_cursor,has_more}` shape, so dispatch
  // by command name. Every other command keeps the empty-page default.
  //
  // return the same seeded "Personal" space so the
  // boot-time `refreshAvailableSpaces()` call reconciles against a
  // non-empty list and leaves `currentSpaceId` intact.
  //
  // `get_status` returns a complete `StatusInfo` shape so the `<StatusPanel>`
  // (mounted by the Settings › App health tab) doesn't render
  // `undefined + undefined` (NaN) for the
  // `total_ops_dispatched + total_background_dispatched` sum.
  mockedInvoke.mockImplementation(async (cmd: string) => {
    if (cmd === 'list_spaces')
      return [{ id: 'SPACE_PERSONAL', name: 'Personal', accent_color: 'accent-emerald' }]
    if (cmd === 'get_status')
      return {
        foreground_queue_depth: 0,
        background_queue_depth: 0,
        total_ops_dispatched: 0,
        total_background_dispatched: 0,
        fg_high_water: 0,
        bg_high_water: 0,
        fg_errors: 0,
        bg_errors: 0,
      }
    return unstubbed(cmd)
  })
})

/** Helper to find the sidebar element and scope queries within it. */
function getSidebar() {
  const sidebarEl = document.querySelector('[data-slot="sidebar"]')
  if (!sidebarEl) throw new Error('Sidebar not found')
  return within(sidebarEl as HTMLElement)
}

/** Waits for the New page dialog, types `title` if given, and presses Enter. */
async function createFromNewPageDialog(
  user: ReturnType<typeof userEvent.setup>,
  title = '',
): Promise<void> {
  const input = await screen.findByRole('textbox', { name: t('newPageDialog.inputLabel') })
  await waitFor(() => expect(input).toHaveFocus())
  if (title !== '') await user.type(input, title)
  await user.keyboard('{Enter}')
}

/** Every `create_page_in_space` call so far, to pin that exactly one page was made. */
function createCalls() {
  return mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'create_page_in_space')
}

describe('App', () => {
  it('applies the stored font size at boot without opening Settings', async () => {
    localStorage.setItem('agaric-font-size', 'large')

    render(<App />)

    await waitFor(() => {
      expect(document.documentElement.style.getPropertyValue('--agaric-font-size')).toBe('18px')
    })
    expect(useNavigationStore.getState().currentView).toBe('journal')
  })

  it('renders with sidebar navigation items', async () => {
    render(<App />)

    // Wait for boot to complete and UI to render
    await waitFor(() => {
      expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
    })

    // The daily surfaces, Graph and Trash and Settings;
    // the rest open elsewhere, Templates from Settings.
    const sidebar = getSidebar()
    for (const key of [
      'sidebar.journal',
      'sidebar.pages',
      'sidebar.search',
      'sidebar.tags',
      'sidebar.graph',
      'sidebar.trash',
      'sidebar.settings',
    ]) {
      expect(sidebar.getByRole('button', { name: t(key) })).toBeInTheDocument()
    }
    expect(sidebar.queryByText(t('sidebar.templates'))).not.toBeInTheDocument()
    expect(sidebar.queryByText(t('sidebar.query'))).not.toBeInTheDocument()
    expect(sidebar.queryByText(t('sidebar.history'))).not.toBeInTheDocument()
  })

  it('renders the app branding', async () => {
    render(<App />)

    await waitFor(() => {
      expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
    })
  })

  it('defaults to Journal view', async () => {
    render(<App />)

    // JournalPage renders tri-mode view with Day/Week/Month tabs and Add block
    await waitFor(() => {
      expect(screen.getByRole('tab', { name: /daily view/i })).toBeInTheDocument()
    })
    expect(
      (await screen.findAllByRole('button', { name: /add.*block/i })).length,
    ).toBeGreaterThanOrEqual(1)
  })

  // View-transition-wrapper must be a flex column with height
  // propagation so the height chain (SidebarInset → ScrollArea viewport →
  // wrapper → GraphView) resolves correctly. jsdom can't verify the
  // computed height, so this is a class-list regression guard matching
  // The pattern used in PageBrowser tests.
  it('view-transition-wrapper is a flex column with height propagation', async () => {
    render(<App />)

    await waitFor(() => {
      expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
    })

    const wrapper = screen.getByTestId('view-transition-wrapper')
    expect(wrapper).toHaveClass('flex')
    expect(wrapper).toHaveClass('flex-1')
    expect(wrapper).toHaveClass('min-h-0')
    expect(wrapper).toHaveClass('flex-col')
  })

  it('switches to Pages view', async () => {
    const user = userEvent.setup()
    render(<App />)

    // Wait for boot
    await waitFor(() => {
      expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
    })

    // Click Pages in sidebar
    const sidebar = getSidebar()
    await user.click(sidebar.getByText(t('sidebar.pages')))

    // PageBrowser should render its header
    await waitFor(() => {
      expect(document.querySelector('.page-browser-header')).not.toBeNull()
    })
  })

  it('sidebar view switches announce the destination exactly once (#2944)', async () => {
    const user = userEvent.setup()
    render(<App />)

    await waitFor(() => {
      expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
    })

    const sidebar = getSidebar()
    await user.click(sidebar.getByText(t('sidebar.pages')))

    await waitFor(() => {
      expect(announce).toHaveBeenCalledWith(t('announce.navigatedTo', { view: t('sidebar.pages') }))
    })
    expect(announce).toHaveBeenCalledTimes(1)
  })

  it('switches to Tags view', async () => {
    const user = userEvent.setup()
    render(<App />)

    await waitFor(() => {
      expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
    })

    // Click Tags in sidebar
    const sidebar = getSidebar()
    await user.click(sidebar.getByText(t('sidebar.tags')))

    // TagList should render
    await waitFor(() => {
      expect(screen.getByPlaceholderText(t('tagList.fieldLabel'))).toBeInTheDocument()
    })
  })

  it('switches to Trash view', async () => {
    render(<App />)

    await waitFor(() => {
      expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
    })

    // Trash left the sidebar; the palette is one of its ways in.
    act(() => {
      getPaletteCommand('go-trash')?.run({ onClose: vi.fn(), onEscalate: vi.fn() })
    })

    // TrashView should render its empty state
    await waitFor(() => {
      expect(screen.getByText(t('trash.emptyMessage'))).toBeInTheDocument()
    })
  })

  it('opens Status from the Settings tab rail (#5269)', async () => {
    const user = userEvent.setup()

    // Use mockImplementation to return appropriate data based on command
    mockedInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'get_status') {
        return {
          foreground_queue_depth: 0,
          background_queue_depth: 0,
          total_ops_dispatched: 0,
          total_background_dispatched: 0,
        }
      }
      return unstubbed(cmd)
    })

    render(<App />)

    await waitFor(() => {
      expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
    })

    await user.click(getSidebar().getByRole('button', { name: t('sidebar.settings') }))
    await user.click(await screen.findByRole('tab', { name: t('settings.tabStatus') }))

    await waitFor(() => {
      expect(screen.getByText(t('status.details'))).toBeInTheDocument()
    })
  })

  it('the go-status palette command lands on the Settings Status tab (#5269)', async () => {
    // A tab persisted by an earlier test would open on Status without the handoff.
    localStorage.removeItem('agaric-settings-active-tab')
    render(<App />)
    await waitFor(() => {
      expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
    })

    act(() => {
      getPaletteCommand('go-status')?.run({ onClose: vi.fn(), onEscalate: vi.fn() })
    })

    expect(await screen.findByTestId('settings-panel-status')).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: t('settings.tabStatus') })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    expect(await screen.findByText(t('status.details'))).toBeInTheDocument()
  })

  it('switches back to Journal from another view', async () => {
    const user = userEvent.setup()
    render(<App />)

    await waitFor(() => {
      expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
    })

    const sidebar = getSidebar()

    // Go to Pages
    await user.click(sidebar.getByText(t('sidebar.pages')))
    await waitFor(() => {
      expect(document.querySelector('.page-browser-header')).not.toBeNull()
    })

    // Go back to Journal
    await user.click(sidebar.getByText(t('sidebar.journal')))

    // Journal should render again with tri-mode tabs
    await waitFor(() => {
      expect(screen.getByRole('tab', { name: /daily view/i })).toBeInTheDocument()
    })
  })

  it('has no a11y violations', async () => {
    const { container } = render(<App />)

    await waitFor(async () => {
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })

  it('active sidebar item has data-active=true attribute', async () => {
    const user = userEvent.setup()
    render(<App />)
    await waitFor(() => {
      expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
    })
    const sidebar = getSidebar()
    const journalBtn = sidebar
      .getByText(t('sidebar.journal'))
      .closest('[data-sidebar="menu-button"]')
    expect(journalBtn).toHaveAttribute('data-active', 'true')
    const pagesBtn = sidebar.getByText(t('sidebar.pages')).closest('[data-sidebar="menu-button"]')
    expect(pagesBtn).toHaveAttribute('data-active', 'false')
    await user.click(sidebar.getByText(t('sidebar.pages')))
    await waitFor(() => {
      expect(document.querySelector('.page-browser-header')).not.toBeNull()
    })
    const journalBtnAfter = sidebar
      .getByText(t('sidebar.journal'))
      .closest('[data-sidebar="menu-button"]')
    const pagesBtnAfter = sidebar
      .getByText(t('sidebar.pages'))
      .closest('[data-sidebar="menu-button"]')
    expect(pagesBtnAfter).toHaveAttribute('data-active', 'true')
    expect(journalBtnAfter).toHaveAttribute('data-active', 'false')
  })

  it('shows empty header label for page-editor view (title is in PageEditor)', async () => {
    // Navigate to page-editor via the navigation store
    useNavigationStore.setState({
      currentView: 'page-editor',
      selectedBlockId: null,
    })
    useTabsStore.setState({
      tabs: [
        {
          id: '0',
          pageStack: [{ pageId: 'PAGE_1', title: 'My Test Page' }],
          label: 'My Test Page',
        },
      ],
      activeTabIndex: 0,
    })

    render(<App />)

    // Wait for boot
    await waitFor(() => {
      expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
    })

    // The header should NOT show the page title (it's shown in PageEditor itself)
    const headerLabel = screen.getByTestId('header-label')
    expect(headerLabel.textContent).toBe('')
  })

  it('Ctrl+Shift+F switches to search view (rebind)', async () => {
    render(<App />)

    // Wait for boot
    await waitFor(() => {
      expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
    })

    // The global search view is now Ctrl+Shift+F; Ctrl+F
    // reclaimed for the in-page-find toolbar (browser convention).
    fireEvent.keyDown(window, { key: 'F', ctrlKey: true, shiftKey: true })

    // Should switch to search view
    await waitFor(() => {
      expect(useNavigationStore.getState().currentView).toBe('search')
    })
  })

  // Every "new page" entry point opens the New page dialog; a blank
  // title then creates the first free Untitled page.
  it('Ctrl+N opens the New page dialog, and Enter creates one page and opens it', async () => {
    const user = userEvent.setup()
    mockedInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'list_spaces')
        return [{ id: 'SPACE_PERSONAL', name: 'Personal', accent_color: null }]
      if (cmd === 'list_all_pages_in_space') return []
      if (cmd === 'resolve_page_title') return { title: 'Untitled', page_id: null }
      if (cmd === 'create_page_in_space') return 'NEW_PAGE_ID_00000000000000'
      return unstubbed(cmd)
    })

    render(<App />)
    await waitFor(() => {
      expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
    })

    fireEvent.keyDown(window, { key: 'n', ctrlKey: true })
    await createFromNewPageDialog(user)

    await waitFor(() => {
      const state = useNavigationStore.getState()
      expect(state.currentView).toBe('page-editor')
      expect(selectPageStack(useTabsStore.getState())).toContainEqual(
        expect.objectContaining({ pageId: 'NEW_PAGE_ID_00000000000000', title: 'Untitled' }),
      )
    })
    expect(createCalls()).toEqual([
      ['create_page_in_space', { parentId: null, content: 'Untitled', spaceId: 'SPACE_PERSONAL' }],
    ])
    expect(announce).toHaveBeenCalledWith(t('announce.newPageCreated'))
  })

  // `create_page_in_space` resolves an existing title to that page, so
  // a blank create must pick the first free Untitled title.
  it('the sidebar New Page button opens the dialog, which creates the first free Untitled title', async () => {
    const user = userEvent.setup()
    mockedInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'list_spaces')
        return [{ id: 'SPACE_PERSONAL', name: 'Personal', accent_color: null }]
      if (cmd === 'list_all_pages_in_space')
        return [{ id: 'P_OLD_0000000000000000000', content: 'Untitled' }]
      if (cmd === 'resolve_page_title') return { title: 'Untitled 2', page_id: null }
      if (cmd === 'create_page_in_space') return 'NEW_PAGE_ID_00000000000000'
      return unstubbed(cmd)
    })

    render(<App />)
    await waitFor(() => {
      expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
    })

    await user.click(getSidebar().getByText(t('sidebar.newPage')))
    await createFromNewPageDialog(user)

    await waitFor(() => {
      expect(selectPageStack(useTabsStore.getState())).toContainEqual(
        expect.objectContaining({ pageId: 'NEW_PAGE_ID_00000000000000', title: 'Untitled 2' }),
      )
    })
    expect(createCalls()).toEqual([
      [
        'create_page_in_space',
        { parentId: null, content: 'Untitled 2', spaceId: 'SPACE_PERSONAL' },
      ],
    ])
  })

  // The dialog is App-level: no `useBlockResolve()` in reach, so the
  // bus is its only route to a warm `pagesListRef`. Driven through the real
  // sidebar button so the wiring is pinned at the surface a user clicks.
  it("a page created from the sidebar's New Page publishes an 'added' event", async () => {
    const user = userEvent.setup()
    mockedInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'list_spaces')
        return [{ id: 'SPACE_PERSONAL', name: 'Personal', accent_color: null }]
      if (cmd === 'list_all_pages_in_space') return []
      if (cmd === 'resolve_page_title') return { title: 'Quarterly review', page_id: null }
      if (cmd === 'create_page_in_space') return 'NEW_PAGE_ID_00000000000000'
      return unstubbed(cmd)
    })

    const changes: NameChange[] = []
    const unsubscribe = subscribeToNameChanges((change) => changes.push(change))
    try {
      render(<App />)
      await waitFor(() => {
        expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
      })

      await user.click(getSidebar().getByText(t('sidebar.newPage')))
      await createFromNewPageDialog(user, 'Quarterly review')

      await waitFor(() =>
        expect(changes).toContainEqual({
          kind: 'added',
          entity: 'page',
          id: 'NEW_PAGE_ID_00000000000000',
          name: 'Quarterly review',
          spaceId: 'SPACE_PERSONAL',
        }),
      )
    } finally {
      unsubscribe()
    }
  })

  it('the palette New page command opens the dialog, which creates one page', async () => {
    const user = userEvent.setup()
    mockedInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'list_spaces')
        return [{ id: 'SPACE_PERSONAL', name: 'Personal', accent_color: null }]
      if (cmd === 'list_all_pages_in_space') return []
      if (cmd === 'resolve_page_title') return { title: 'From the palette', page_id: null }
      if (cmd === 'create_page_in_space') return 'NEW_PAGE_ID_00000000000000'
      return unstubbed(cmd)
    })

    render(<App />)
    await waitFor(() => {
      expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
    })

    act(() => {
      getPaletteCommand('create-new-page')?.run({ onClose: () => {}, onEscalate: () => {} })
    })
    await createFromNewPageDialog(user, 'From the palette')

    await waitFor(() => {
      expect(selectPageStack(useTabsStore.getState())).toContainEqual(
        expect.objectContaining({
          pageId: 'NEW_PAGE_ID_00000000000000',
          title: 'From the palette',
        }),
      )
    })
    expect(createCalls()).toEqual([
      [
        'create_page_in_space',
        { parentId: null, content: 'From the palette', spaceId: 'SPACE_PERSONAL' },
      ],
    ])
  })

  it('Ctrl+Shift+F announces the destination view via the central view-change announcer (#2944)', async () => {
    render(<App />)

    await waitFor(() => {
      expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
    })

    fireEvent.keyDown(window, { key: 'F', ctrlKey: true, shiftKey: true })

    await waitFor(() => {
      expect(announce).toHaveBeenCalledWith(
        t('announce.navigatedTo', { view: t('sidebar.search') }),
      )
    })
    // `tryFocusSearch` no longer announces itself; the central
    // `useViewChangeAnnouncer` subscriber is the only source, so the
    // transition to 'search' must announce exactly once.
    expect(announce).toHaveBeenCalledTimes(1)
  })

  // ── Journal navigation shortcuts (Alt+Arrow, Alt+T) ─────────────────

  describe('journal navigation shortcuts', () => {
    it('Alt+ArrowLeft navigates to previous day in daily mode', async () => {
      const startDate = new Date(2025, 5, 15) // Jun 15, 2025
      useJournalStore.setState({ mode: 'daily', currentDate: startDate })

      render(<App />)
      await waitFor(() => {
        expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
      })

      fireEvent.keyDown(document, { key: 'ArrowLeft', altKey: true })

      await waitFor(() => {
        const state = useJournalStore.getState()
        expect(state.currentDate.getTime()).toBe(subDays(startDate, 1).getTime())
      })
      expect(announce).toHaveBeenCalledWith(t('announce.navigatedToPrevious'))
    })

    it('Alt+ArrowRight navigates to next day in daily mode', async () => {
      const startDate = new Date(2025, 5, 15)
      useJournalStore.setState({ mode: 'daily', currentDate: startDate })

      render(<App />)
      await waitFor(() => {
        expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
      })

      fireEvent.keyDown(document, { key: 'ArrowRight', altKey: true })

      await waitFor(() => {
        const state = useJournalStore.getState()
        expect(state.currentDate.getTime()).toBe(addDays(startDate, 1).getTime())
      })
      expect(announce).toHaveBeenCalledWith(t('announce.navigatedToNext'))
    })

    it('Alt+ArrowLeft navigates to previous week in weekly mode', async () => {
      const startDate = new Date(2025, 5, 15)
      useJournalStore.setState({ mode: 'weekly', currentDate: startDate })

      render(<App />)
      await waitFor(() => {
        expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
      })

      fireEvent.keyDown(document, { key: 'ArrowLeft', altKey: true })

      await waitFor(() => {
        const state = useJournalStore.getState()
        expect(state.currentDate.getTime()).toBe(subWeeks(startDate, 1).getTime())
      })
      expect(announce).toHaveBeenCalledWith(t('announce.navigatedToPrevious'))
    })

    it('Alt+ArrowRight navigates to next week in weekly mode', async () => {
      const startDate = new Date(2025, 5, 15)
      useJournalStore.setState({ mode: 'weekly', currentDate: startDate })

      render(<App />)
      await waitFor(() => {
        expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
      })

      fireEvent.keyDown(document, { key: 'ArrowRight', altKey: true })

      await waitFor(() => {
        const state = useJournalStore.getState()
        expect(state.currentDate.getTime()).toBe(addWeeks(startDate, 1).getTime())
      })
      expect(announce).toHaveBeenCalledWith(t('announce.navigatedToNext'))
    })

    it('Alt+ArrowLeft navigates to previous month in monthly mode', async () => {
      const startDate = new Date(2025, 5, 15)
      useJournalStore.setState({ mode: 'monthly', currentDate: startDate })

      render(<App />)
      await waitFor(() => {
        expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
      })

      fireEvent.keyDown(document, { key: 'ArrowLeft', altKey: true })

      await waitFor(() => {
        const state = useJournalStore.getState()
        expect(state.currentDate.getTime()).toBe(subMonths(startDate, 1).getTime())
      })
      expect(announce).toHaveBeenCalledWith(t('announce.navigatedToPrevious'))
    })

    it('Alt+ArrowRight navigates to next month in monthly mode', async () => {
      const startDate = new Date(2025, 5, 15)
      useJournalStore.setState({ mode: 'monthly', currentDate: startDate })

      render(<App />)
      await waitFor(() => {
        expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
      })

      fireEvent.keyDown(document, { key: 'ArrowRight', altKey: true })

      await waitFor(() => {
        const state = useJournalStore.getState()
        expect(state.currentDate.getTime()).toBe(addMonths(startDate, 1).getTime())
      })
      expect(announce).toHaveBeenCalledWith(t('announce.navigatedToNext'))
    })

    it('Alt+T jumps to today', async () => {
      const pastDate = new Date(2024, 0, 1)
      useJournalStore.setState({ mode: 'daily', currentDate: pastDate })

      render(<App />)
      await waitFor(() => {
        expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
      })

      const beforePress = new Date()
      fireEvent.keyDown(document, { key: 't', altKey: true })

      await waitFor(() => {
        const state = useJournalStore.getState()
        // The date should be "today" — within a few seconds of now
        const diff = Math.abs(state.currentDate.getTime() - beforePress.getTime())
        expect(diff).toBeLessThan(5000)
      })
      expect(announce).toHaveBeenCalledWith(t('announce.jumpedToToday'))
    })

    it('Alt+T (uppercase) also jumps to today', async () => {
      const pastDate = new Date(2024, 0, 1)
      useJournalStore.setState({ mode: 'daily', currentDate: pastDate })

      render(<App />)
      await waitFor(() => {
        expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
      })

      fireEvent.keyDown(document, { key: 'T', altKey: true })

      await waitFor(() => {
        expect(announce).toHaveBeenCalledWith(t('announce.jumpedToToday'))
      })
    })

    it('Alt+Arrow does nothing when not on journal view', async () => {
      useNavigationStore.setState({
        currentView: 'pages',
        selectedBlockId: null,
      })
      useTabsStore.setState({
        tabs: [{ id: '0', pageStack: [], label: '' }],
        activeTabIndex: 0,
      })
      const startDate = new Date(2025, 5, 15)
      useJournalStore.setState({ mode: 'daily', currentDate: startDate })

      render(<App />)
      await waitFor(() => {
        expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
      })

      fireEvent.keyDown(document, { key: 'ArrowLeft', altKey: true })

      // Date should not change
      expect(useJournalStore.getState().currentDate.getTime()).toBe(startDate.getTime())
      expect(announce).not.toHaveBeenCalled()
    })

    // Holding Alt+Arrow generates repeat=true keydown events
    // every ~30ms — without the e.repeat guard each one would shift
    // setCurrentDate and emit a SR announcement. Verify the guard skips
    // them.
    it('ignores auto-repeat keydown events (e.repeat=true)', async () => {
      const startDate = new Date(2025, 5, 15)
      useJournalStore.setState({ mode: 'daily', currentDate: startDate })

      render(<App />)
      await waitFor(() => {
        expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
      })

      fireEvent.keyDown(document, { key: 'ArrowLeft', altKey: true, repeat: true })
      // Allow any microtasks to flush.
      await Promise.resolve()

      expect(useJournalStore.getState().currentDate.getTime()).toBe(startDate.getTime())
      expect(announce).not.toHaveBeenCalled()
    })
  })

  // ── shortcut rebinding (keyboard-config integration) ──────

  describe('shortcut rebinding', () => {
    // localStorage is cleared here because `useUndoShortcuts` and other
    // stores share state; the outer beforeEach clears mocks but not this
    // key specifically.
    beforeEach(() => {
      localStorage.removeItem('agaric-keyboard-shortcuts')
    })

    afterEach(() => {
      localStorage.removeItem('agaric-keyboard-shortcuts')
    })

    it('rebinding focusSearch: new keys fire, old default does not', async () => {
      localStorage.setItem(
        'agaric-keyboard-shortcuts',
        JSON.stringify({ focusSearch: 'Ctrl + Shift + Q' }),
      )
      render(<App />)
      await waitFor(() => {
        expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
      })

      // The old default (Ctrl+Shift+F after) does NOT fire after rebind.
      fireEvent.keyDown(window, { key: 'F', ctrlKey: true, shiftKey: true })
      await Promise.resolve()
      expect(useNavigationStore.getState().currentView).toBe('journal')

      // New Ctrl+Shift+Q fires
      fireEvent.keyDown(window, { key: 'q', ctrlKey: true, shiftKey: true })
      await waitFor(() => {
        expect(useNavigationStore.getState().currentView).toBe('search')
      })
    })

    it('rebinding createNewPage: new keys open the New page dialog, old Ctrl+N does not', async () => {
      localStorage.setItem(
        'agaric-keyboard-shortcuts',
        JSON.stringify({ createNewPage: 'Ctrl + Alt + M' }),
      )

      render(<App />)
      await waitFor(() => {
        expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
      })

      // Old Ctrl+N does NOT open the dialog
      fireEvent.keyDown(window, { key: 'n', ctrlKey: true })
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0))
      })
      expect(screen.queryByRole('dialog', { name: t('newPageDialog.title') })).toBeNull()

      // New Ctrl+Alt+M does
      fireEvent.keyDown(window, { key: 'm', ctrlKey: true, altKey: true })
      expect(
        await screen.findByRole('dialog', { name: t('newPageDialog.title') }),
      ).toBeInTheDocument()
    })

    it('rebinding goToToday: new keys fire, old Alt+T does not', async () => {
      localStorage.setItem(
        'agaric-keyboard-shortcuts',
        JSON.stringify({ goToToday: 'Ctrl + Home' }),
      )
      const pastDate = new Date(2024, 0, 1)
      useJournalStore.setState({ mode: 'daily', currentDate: pastDate })

      render(<App />)
      await waitFor(() => {
        expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
      })

      // Old Alt+T does NOT fire
      fireEvent.keyDown(document, { key: 't', altKey: true })
      await Promise.resolve()
      expect(useJournalStore.getState().currentDate.getTime()).toBe(pastDate.getTime())

      // New Ctrl+Home fires
      const beforePress = new Date()
      fireEvent.keyDown(document, { key: 'Home', ctrlKey: true })
      await waitFor(() => {
        const state = useJournalStore.getState()
        const diff = Math.abs(state.currentDate.getTime() - beforePress.getTime())
        expect(diff).toBeLessThan(5000)
      })
    })

    it('rebinding prevDayWeekMonth: new keys fire, old Alt+← does not', async () => {
      localStorage.setItem(
        'agaric-keyboard-shortcuts',
        JSON.stringify({ prevDayWeekMonth: 'Ctrl + PageUp' }),
      )
      const startDate = new Date(2025, 5, 15)
      useJournalStore.setState({ mode: 'daily', currentDate: startDate })

      render(<App />)
      await waitFor(() => {
        expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
      })

      // Old Alt+← does NOT fire
      fireEvent.keyDown(document, { key: 'ArrowLeft', altKey: true })
      await Promise.resolve()
      expect(useJournalStore.getState().currentDate.getTime()).toBe(startDate.getTime())

      // New Ctrl+PageUp fires
      fireEvent.keyDown(document, { key: 'PageUp', ctrlKey: true })
      await waitFor(() => {
        expect(useJournalStore.getState().currentDate.getTime()).toBe(
          subDays(startDate, 1).getTime(),
        )
      })
    })

    it('default bindings still fire when no custom overrides are set', async () => {
      render(<App />)
      await waitFor(() => {
        expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
      })

      // Ctrl+Shift+F switches to search (Ctrl+F was reclaimed
      // for the in-page find toolbar).
      fireEvent.keyDown(window, { key: 'F', ctrlKey: true, shiftKey: true })
      await waitFor(() => {
        expect(useNavigationStore.getState().currentView).toBe('search')
      })
    })
  })

  // ── Theme toggle ────────────────────────────────────────────────────────

  // The sidebar's theme row became the palette's `toggle-theme`;
  // App's `useTheme` instance is what applies the class.
  it('the toggle-theme palette command switches the document theme', async () => {
    render(<App />)
    await waitFor(() => {
      expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
    })
    expect(document.documentElement.classList.contains('dark')).toBe(false)

    act(() => {
      getPaletteCommand('toggle-theme')?.run({ onClose: vi.fn(), onEscalate: vi.fn() })
    })

    // auto (light system) → dark
    expect(document.documentElement.classList.contains('dark')).toBe(true)
  })

  // ── Sync status display ─────────────────────────────────────────────────

  describe('sync status display', () => {
    it('shows "Never synced" when lastSyncedAt is null', async () => {
      render(<App />)
      await waitFor(() => {
        expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
      })

      expect(screen.getByTestId('last-synced')).toHaveTextContent(t('sidebar.lastSyncedNever'))
    })

    it('shows last synced time when lastSyncedAt is set', async () => {
      useSyncStore.setState({ lastSyncedAt: new Date().toISOString() })
      render(<App />)
      await waitFor(() => {
        expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
      })

      expect(screen.getByTestId('last-synced')).toHaveTextContent(/Last synced/)
    })

    // Sub-fix 1: the sidebar-footer Sync button surfaces a
    // glanceable colored dot so the user has a sync signal regardless
    // of whether the StatusPanel view is open.
    // The sidebar's Sync row names its state in words.
    describe('sidebar Sync row state', () => {
      it('says nothing when online but there are no peers', async () => {
        useSyncStore.setState({ state: 'idle', peers: [] })
        render(<App />)
        expect(await screen.findByTestId('sync-state')).toBeEmptyDOMElement()
      })

      it('says it is syncing while syncing with peers', async () => {
        useSyncStore.setState({
          state: 'syncing',
          peers: [{ peerId: 'P1', lastSyncedAt: null, resetCount: 0, name: null }],
        })
        render(<App />)
        const state = await screen.findByTestId('sync-state')
        expect(state).toHaveTextContent(t('sidebar.syncing'))
        expect(state).toHaveAttribute('data-sync-state', 'syncing')
      })

      it('says the sync failed, in the destructive tone, on sync error', async () => {
        useSyncStore.setState({
          state: 'error',
          error: 'connection lost',
          peers: [{ peerId: 'P1', lastSyncedAt: null, resetCount: 0, name: null }],
        })
        render(<App />)
        const state = await screen.findByTestId('sync-state')
        expect(state).toHaveTextContent(t('sidebar.syncStateFailed'))
        expect(state).toHaveClass('text-destructive')
      })
    })

    // Clicking the sidebar Sync button when no devices are paired
    // used to silently no-op (the hook's `peers.length === 0` short-circuit
    // returned `'idle'` with no toast / dialog / log). The shell now
    // wraps the click in `handleSyncClick` — if `listPeerRefs()` is empty
    // we open `NoPeersDialog` instead of forwarding to `syncAll()`. The
    // hook itself is unchanged.
    describe('sidebar Sync button — no-peers guard', () => {
      // Reset the `?settings=...` query param + the persisted Settings
      // tab so each test starts on a known surface.
      beforeEach(() => {
        window.history.replaceState(window.history.state, '', window.location.pathname)
        localStorage.removeItem('agaric-settings-active-tab')
      })

      it('opens NoPeersDialog when sidebar Sync is clicked with zero peers', async () => {
        const user = userEvent.setup()
        mockedInvoke.mockImplementation(async (cmd: string) => {
          if (cmd === 'list_spaces')
            return [{ id: 'SPACE_PERSONAL', name: 'Personal', accent_color: null }]
          if (cmd === 'list_peer_refs') return []
          return unstubbed(cmd)
        })

        render(<App />)
        await waitFor(() => {
          expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
        })

        // Click the sidebar Sync button, scoped to the sidebar.
        const sidebar = getSidebar()
        await user.click(sidebar.getByRole('button', { name: t('sidebar.sync') }))

        // Dialog opens with the i18n-keyed title + body + actions.
        const dialog = await screen.findByRole('alertdialog')
        expect(within(dialog).getByText(t('sync.noPeersTitle'))).toBeInTheDocument()
        expect(within(dialog).getByText(t('sync.noPeersBody'))).toBeInTheDocument()
        expect(
          within(dialog).getByRole('button', { name: t('sync.noPeersCta') }),
        ).toBeInTheDocument()
        expect(
          within(dialog).getByRole('button', { name: t('sync.noPeersCancel') }),
        ).toBeInTheDocument()
      })

      it('does NOT open NoPeersDialog when at least one peer is paired', async () => {
        const user = userEvent.setup()
        mockedInvoke.mockImplementation(async (cmd: string) => {
          if (cmd === 'list_spaces')
            return [{ id: 'SPACE_PERSONAL', name: 'Personal', accent_color: null }]
          if (cmd === 'list_peer_refs') {
            return [
              {
                peer_id: 'PEER_1',
                last_hash: null,
                last_sent_hash: null,
                streamed_at: null,
                synced_at: null,
                reset_count: 0,
                last_reset_at: null,
                cert_hash: null,
                device_name: 'Laptop',
                last_address: null,
              },
            ]
          }
          return unstubbed(cmd)
        })

        render(<App />)
        await waitFor(() => {
          expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
        })

        const sidebar = getSidebar()
        await user.click(sidebar.getByRole('button', { name: t('sidebar.sync') }))

        // Give the async listPeerRefs round-trip a tick to settle, then
        // assert the dialog never mounted. We check the dialog's test id (its
        // title is also the Sync button's no-peers line) rather than
        // `queryByRole('alertdialog')` because Radix may briefly
        // mount-then-unmount; `findByRole`-with-timeout would mask a
        // genuine regression here, so we use a microtask flush + assert
        // absence.
        await waitFor(() => {
          // listPeerRefs invocation completed.
          expect(mockedInvoke).toHaveBeenCalledWith('list_peer_refs')
        })
        expect(screen.queryByTestId('no-peers-dialog')).not.toBeInTheDocument()
        // The original sync flow still fires when peers are paired —
        // i.e. the no-peers guard didn't accidentally suppress the
        // happy path.
        await waitFor(() => {
          expect(mockSyncAll).toHaveBeenCalled()
        })
      })

      it('falls through to syncAll() when listPeerRefs() rejects', async () => {
        const user = userEvent.setup()
        mockedInvoke.mockImplementation(async (cmd: string) => {
          if (cmd === 'list_spaces')
            return [{ id: 'SPACE_PERSONAL', name: 'Personal', accent_color: null }]
          if (cmd === 'list_peer_refs') throw new Error('IPC unavailable')
          return unstubbed(cmd)
        })

        render(<App />)
        await waitFor(() => {
          expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
        })

        const sidebar = getSidebar()
        await user.click(sidebar.getByRole('button', { name: t('sidebar.sync') }))

        // The listPeerRefs IPC was attempted, so the guard ran. Failure
        // falls through to syncAll() — the user still gets a sync
        // attempt rather than a silent no-op.
        await waitFor(() => {
          expect(mockedInvoke).toHaveBeenCalledWith('list_peer_refs')
        })
        await waitFor(() => {
          expect(mockSyncAll).toHaveBeenCalled()
        })
        // No dialog appeared — the rejection branch must NOT spuriously
        // open the no-peers dialog.
        expect(screen.queryByTestId('no-peers-dialog')).not.toBeInTheDocument()
      })

      // The CTA is the pairing itself, not a detour through Settings.
      it('opens the pairing dialog directly when the CTA is clicked, staying on the current view', async () => {
        const user = userEvent.setup()
        mockedInvoke.mockImplementation(async (cmd: string) => {
          if (cmd === 'list_spaces')
            return [{ id: 'SPACE_PERSONAL', name: 'Personal', accent_color: null }]
          if (cmd === 'list_peer_refs') return []
          return unstubbed(cmd)
        })

        render(<App />)
        await waitFor(() => {
          expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
        })
        const viewBefore = useNavigationStore.getState().currentView

        const sidebar = getSidebar()
        await user.click(sidebar.getByRole('button', { name: t('sidebar.sync') }))

        const dialog = await screen.findByRole('alertdialog')
        await user.click(within(dialog).getByRole('button', { name: t('sync.noPeersCta') }))

        expect(
          await screen.findByRole('dialog', { name: t('pairing.dialogTitle') }),
        ).toBeInTheDocument()
        expect(screen.queryByTestId('no-peers-dialog')).not.toBeInTheDocument()
        expect(useNavigationStore.getState().currentView).toBe(viewBefore)
      })

      it('closes the dialog and stays on the current view when Cancel is clicked', async () => {
        const user = userEvent.setup()
        mockedInvoke.mockImplementation(async (cmd: string) => {
          if (cmd === 'list_spaces')
            return [{ id: 'SPACE_PERSONAL', name: 'Personal', accent_color: null }]
          if (cmd === 'list_peer_refs') return []
          return unstubbed(cmd)
        })

        render(<App />)
        await waitFor(() => {
          expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
        })

        const sidebar = getSidebar()
        await user.click(sidebar.getByRole('button', { name: t('sidebar.sync') }))

        const dialog = await screen.findByRole('alertdialog')
        await user.click(within(dialog).getByRole('button', { name: t('sync.noPeersCancel') }))

        // Dialog tears down, navigation stays on journal, the URL stays
        // clean (no `settings=sync` was set on the cancel path).
        await waitFor(() => {
          expect(screen.queryByTestId('no-peers-dialog')).not.toBeInTheDocument()
        })
        expect(useNavigationStore.getState().currentView).toBe('journal')
        expect(window.location.search).not.toContain('settings=sync')
      })
    })
  })

  // ── GlobalDateControls in non-journal views ──────────────────────────

  describe('GlobalDateControls in non-journal views', () => {
    it('shows Today button in pages view', async () => {
      useNavigationStore.setState({
        currentView: 'pages',
        selectedBlockId: null,
      })
      useTabsStore.setState({
        tabs: [{ id: '0', pageStack: [], label: '' }],
        activeTabIndex: 0,
      })
      render(<App />)
      await waitFor(() => {
        expect(screen.getByRole('button', { name: /today/i })).toBeInTheDocument()
      })
    })

    // Today alone outside the journal, on Pages as everywhere else.
    it('does not show the calendar button in pages view', async () => {
      useNavigationStore.setState({
        currentView: 'pages',
        selectedBlockId: null,
      })
      useTabsStore.setState({
        tabs: [{ id: '0', pageStack: [], label: '' }],
        activeTabIndex: 0,
      })
      render(<App />)
      await waitFor(() => {
        expect(screen.getByRole('button', { name: /go to today/i })).toBeInTheDocument()
      })
      expect(screen.queryByRole('button', { name: /calendar/i })).not.toBeInTheDocument()
    })

    it('clicking Today in non-journal view navigates to journal daily', async () => {
      useNavigationStore.setState({
        currentView: 'pages',
        selectedBlockId: null,
      })
      useTabsStore.setState({
        tabs: [{ id: '0', pageStack: [], label: '' }],
        activeTabIndex: 0,
      })
      const user = userEvent.setup()
      render(<App />)

      await waitFor(() => {
        expect(screen.getByRole('button', { name: /today/i })).toBeInTheDocument()
      })

      await user.click(screen.getByRole('button', { name: /today/i }))

      await waitFor(() => {
        expect(useNavigationStore.getState().currentView).toBe('journal')
        expect(useJournalStore.getState().mode).toBe('daily')
      })
    })

    // Today is on every header and alone outside the journal.
    it('shows Today but not the calendar in trash view', async () => {
      useNavigationStore.setState({
        currentView: 'trash',
        selectedBlockId: null,
      })
      useTabsStore.setState({
        tabs: [{ id: '0', pageStack: [], label: '' }],
        activeTabIndex: 0,
      })
      render(<App />)
      await waitFor(() => {
        expect(screen.getByText(t('trash.emptyMessage'))).toBeInTheDocument()
      })
      expect(screen.getByRole('button', { name: /go to today/i })).toBeInTheDocument()
      expect(
        screen.queryByRole('button', { name: /open calendar picker/i }),
      ).not.toBeInTheDocument()
    })
  })

  // ── Keyboard shortcuts modal ─────────────────────────────────────────

  describe('keyboard shortcuts modal', () => {
    it('pressing "?" opens the shortcuts panel', async () => {
      render(<App />)
      await waitFor(() => {
        expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
      })

      fireEvent.keyDown(document, { key: '?' })

      await waitFor(() => {
        expect(screen.getByText(t('shortcuts.title'))).toBeInTheDocument()
      })
    })

    it('shortcuts panel shows shortcut categories', async () => {
      render(<App />)
      await waitFor(() => {
        expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
      })

      fireEvent.keyDown(document, { key: '?' })

      await waitFor(() => {
        expect(screen.getByText(t('shortcuts.title'))).toBeInTheDocument()
      })

      // Scope to the shortcuts table to avoid collisions with sidebar nav items
      const shortcutsTable = screen.getByTestId('shortcuts-table')
      expect(
        within(shortcutsTable).getByText(t('keyboard.category.navigation')),
      ).toBeInTheDocument()
      expect(within(shortcutsTable).getByText(t('keyboard.category.editing'))).toBeInTheDocument()
      expect(within(shortcutsTable).getByText(t('keyboard.category.global'))).toBeInTheDocument()
      expect(within(shortcutsTable).getByText(t('keyboard.category.journal'))).toBeInTheDocument()
    })

    // The sheet is mounted on its first opening; the `?` listener that opens
    // it lives in `useAppDialogs` (an unmounted sheet can't open itself).
    it('keeps the sheet unmounted until opened, then opens via "?" (#754 gate)', async () => {
      render(<App />)
      await waitFor(() => {
        expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
      })

      expect(screen.queryByText(t('shortcuts.title'))).not.toBeInTheDocument()

      fireEvent.keyDown(document, { key: '?' })

      await waitFor(() => {
        expect(screen.getByText(t('shortcuts.title'))).toBeInTheDocument()
      })
    })

    // Same gate for the search overlays: the palette's and the sheet's chunks load
    // at idle, and the first open renders without suspending. An open that suspends commits
    // the fallback, and React holds the overlay back 300 ms after it. The first
    // open in this file is the one that can suspend, so this test opens them first.
    it('mounts each search overlay once its store is open, and the first open does not suspend', async () => {
      render(<App />)
      await waitFor(() => {
        expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
      })
      // Let the idle preload (a 0 ms timeout where `requestIdleCallback` is missing) settle.
      await act(async () => {
        await Promise.all([
          import('@/components/common/CommandPalette'),
          import('@/components/mobile/SearchSheet'),
        ])
        await new Promise((resolve) => setTimeout(resolve, 0))
      })

      expect(screen.queryByTestId('command-palette-stub')).not.toBeInTheDocument()
      expect(screen.queryByTestId('in-page-find-stub')).not.toBeInTheDocument()
      expect(screen.queryByTestId('search-sheet-stub')).not.toBeInTheDocument()

      // Synchronous: an overlay that suspends is still absent right after the opening act.
      act(() => useCommandPaletteStore.getState().open$())
      expect(screen.getByTestId('command-palette-stub')).toBeInTheDocument()
      act(() => useInPageFindStore.getState().open$())
      expect(screen.getByTestId('in-page-find-stub')).toBeInTheDocument()

      // The sheet's segment hides the matching App-level overlay.
      act(() => useSearchSheetStore.getState().open$('all-pages'))
      expect(screen.getByTestId('search-sheet-stub')).toBeInTheDocument()
      expect(screen.queryByTestId('command-palette-stub')).not.toBeInTheDocument()
      expect(screen.getByTestId('in-page-find-stub')).toBeInTheDocument()
      act(() => useSearchSheetStore.getState().setMode('in-page'))
      expect(screen.queryByTestId('in-page-find-stub')).not.toBeInTheDocument()
      expect(screen.getByTestId('command-palette-stub')).toBeInTheDocument()

      act(() => {
        useSearchSheetStore.getState().close()
        useCommandPaletteStore.getState().close()
        useInPageFindStore.getState().close()
      })
      expect(screen.queryByTestId('command-palette-stub')).not.toBeInTheDocument()
      expect(screen.queryByTestId('in-page-find-stub')).not.toBeInTheDocument()
      // Kept, to play its exit.
      expect(screen.getByTestId('search-sheet-stub')).toBeInTheDocument()
    })

    it('does not show the palette for the one the sheet opened, closed after the sheet', async () => {
      render(<App />)
      await screen.findByRole('combobox', { name: /Switch space/ })
      // Loaded, the palette shows as it opens.
      act(() => useCommandPaletteStore.getState().open$())
      await screen.findByTestId('command-palette-stub')
      act(() => useCommandPaletteStore.getState().close())

      act(() => {
        useSearchSheetStore.getState().open$('all-pages')
        useCommandPaletteStore.getState().open$()
        useCommandPaletteStore.setState({ inSheet: true })
      })
      act(() => useSearchSheetStore.getState().close())
      expect(screen.queryByTestId('command-palette-stub')).not.toBeInTheDocument()

      act(() => {
        useCommandPaletteStore.getState().close()
        useCommandPaletteStore.getState().open$()
      })
      expect(screen.getByTestId('command-palette-stub')).toBeInTheDocument()
      act(() => useCommandPaletteStore.getState().close())
    })
  })

  // ── #754: WelcomeModal boot gating ───────────────────────────────────

  describe('welcome modal boot gating (#754)', () => {
    it('does NOT mount the welcome modal when onboarding is already done', async () => {
      // beforeEach sets `agaric-onboarding-done` — the App-level gate
      // must skip mounting the lazy chunk entirely.
      render(<App />)
      await waitFor(() => {
        expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
      })

      expect(screen.queryByTestId('welcome-modal')).not.toBeInTheDocument()
    })

    it('mounts and shows the welcome modal on first run', async () => {
      localStorage.removeItem('agaric-onboarding-done')
      render(<App />)

      expect(await screen.findByTestId('welcome-modal')).toBeInTheDocument()
    })
  })

  // ── #754: Toaster theme ──────────────────────────────────────────────
  // sonner defaults `theme` to 'light', so without the prop `richColors`
  // toasts rendered the light palette in dark themes. The shared sonner
  // mock surfaces the prop as `data-sonner-theme` — the same attribute
  // the real sonner (2.x) stamps on its toaster element.

  describe('Toaster theme (#754)', () => {
    it('passes the dark theme to the Toaster when the app theme is dark', async () => {
      localStorage.setItem('theme-preference', 'dark')
      render(<App />)
      await waitFor(() => {
        expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
      })

      expect(screen.getByTestId('sonner-toaster-mock')).toHaveAttribute('data-sonner-theme', 'dark')
    })

    it('passes the light theme to the Toaster by default', async () => {
      render(<App />)
      await waitFor(() => {
        expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
      })

      expect(screen.getByTestId('sonner-toaster-mock')).toHaveAttribute(
        'data-sonner-theme',
        'light',
      )
    })
  })

  describe('where a toast shows', () => {
    const position = () =>
      screen.getByTestId('sonner-toaster-mock').getAttribute('data-sonner-position')
    const onPhone = () => {
      mockedUseIsMobile.mockReturnValue(true)
      mockedUseIsTouch.mockReturnValue(true)
    }
    const pick = (ids: string[]) => act(() => useBlockStore.getState().setSelected(ids))
    afterEach(() => useBlockStore.setState({ selectedBlockIds: [], selectionFocusId: null }))

    it('is the foot of a phone, but the top while blocks are picked', async () => {
      onPhone()
      render(<App />)
      await screen.findByTestId('phone-nav-bar')
      expect(position()).toBe('bottom-left')
      pick(['A', 'B'])
      expect(position()).toBe('top-left')
      pick([])
      expect(position()).toBe('bottom-left')
    })

    it('is the top of a phone while a bottom sheet is open', async () => {
      onPhone()
      render(<App />)
      await screen.findByTestId('phone-nav-bar')
      act(() => openQuickCapture('text'))
      await screen.findByTestId('quick-capture-textarea')
      await waitFor(() => expect(position()).toBe('top-left'))
    })

    it('is the foot of a desktop, whatever is picked', async () => {
      render(<App />)
      await screen.findByRole('combobox', { name: /Switch space/ })
      pick(['A', 'B'])
      expect(position()).toBe('bottom-right')
    })
  })

  describe('where find in page shows', () => {
    const variant = () => screen.getByTestId('in-page-find-stub').getAttribute('data-variant')
    afterEach(() => act(() => useInPageFindStore.getState().close()))

    it('is the header on a desktop, over the page in focus mode', async () => {
      render(<App />, { wrapper: FocusModeProvider })
      await screen.findByRole('combobox', { name: /Switch space/ })
      act(() => useInPageFindStore.getState().open$())
      expect(variant()).toBe('header')
      act(() => void window.dispatchEvent(new Event(TOGGLE_FOCUS_MODE_EVENT)))
      expect(variant()).toBe('overlay')
    })

    it('is over the page on a phone', async () => {
      mockedUseIsMobile.mockReturnValue(true)
      mockedUseIsTouch.mockReturnValue(true)
      render(<App />)
      await screen.findByTestId('phone-nav-bar')
      act(() => useInPageFindStore.getState().open$())
      expect(variant()).toBe('overlay')
    })
  })

  describe('the focus once the view changes', () => {
    // The focus moves a frame after the view.
    const aFrame = () =>
      act(async () => {
        await new Promise((resolve) => requestAnimationFrame(resolve))
      })
    const toTrash = async () => {
      act(() => useNavigationStore.getState().setView('trash'))
      await aFrame()
    }

    it('goes to the new view', async () => {
      render(<App />)
      const switcher = await screen.findByRole('combobox', { name: /Switch space/ })
      switcher.focus()
      await toTrash()
      expect(document.getElementById('main-content')).toContainElement(
        document.activeElement as HTMLElement,
      )
    })

    it('goes to the new view from a field outside it, scrolling nothing', async () => {
      render(<App />)
      await screen.findByRole('combobox', { name: /Switch space/ })
      const main = document.getElementById('main-content') as HTMLElement
      const focus = vi.spyOn(main, 'focus')
      const field = document.createElement('input')
      document.body.append(field)
      field.focus()
      await toTrash()
      expect(main).toHaveFocus()
      expect(focus).toHaveBeenCalledWith({ preventScroll: true, focusVisible: false })
      field.remove()
    })

    it('goes on from the pane to what the new view focuses first', async () => {
      render(
        <PrimaryFocusProvider>
          <App />
        </PrimaryFocusProvider>,
      )
      await screen.findByRole('combobox', { name: /Switch space/ })
      await toTrash()
      expect(document.getElementById('main-content')).toHaveFocus()
      act(() => useNavigationStore.getState().setView('pages'))
      await waitFor(() =>
        expect(screen.getByLabelText(t('pageBrowser.searchPlaceholder'))).toHaveFocus(),
      )
    })

    it('keeps out of the search field when a page delete brought the view up', async () => {
      render(
        <PrimaryFocusProvider>
          <App />
        </PrimaryFocusProvider>,
      )
      await screen.findByRole('combobox', { name: /Switch space/ })
      onTestFinished(() => useUndoStore.setState({ pages: new Map(), undone: new Set() }))
      // Loaded, the view has its field as it comes up.
      act(() => useNavigationStore.getState().setView('pages'))
      await screen.findByLabelText(t('pageBrowser.searchPlaceholder'))
      await toTrash()
      act(() => {
        useNavigationStore.getState().setView('pages')
        recordOffPage(['DELETED'], [{ device_id: 'dev', seq: 1 }])
      })
      await aFrame()
      // Ctrl+Z is to bring the page back, and a field keeps that key.
      expect(document.getElementById('main-content')).toHaveFocus()
      expect(screen.getByLabelText(t('pageBrowser.searchPlaceholder'))).not.toHaveFocus()
    })

    it('stays in a menu open over it', async () => {
      render(<App />)
      await screen.findByRole('combobox', { name: /Switch space/ })
      // Not a modal one, whose focus trap would take the focus back.
      const menu = render(
        <div role="menu">
          <button type="button" role="menuitem">
            in the menu
          </button>
        </div>,
      )
      const button = menu.getByRole('menuitem')
      button.focus()
      await toTrash()
      expect(button).toHaveFocus()
    })
  })

  it('the New meeting dialog closes on Cancel', async () => {
    const user = userEvent.setup()
    render(<App />)
    await screen.findByRole('combobox', { name: /Switch space/ })
    act(() => openNewMeetingDialog())
    const dialog = await screen.findByRole('dialog', { name: t('meeting.title') })
    await user.click(within(dialog).getByRole('button', { name: t('action.cancel') }))
    await waitFor(() => expect(dialog).not.toBeInTheDocument())
  })

  // ── close-all-overlays shortcut ─────────────────────────────

  describe('closeOverlays shortcut', () => {
    it('Escape on window dispatches agaric:closeAllOverlays event', async () => {
      render(<App />)
      await waitFor(() => {
        expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
      })

      const spy = vi.fn()
      window.addEventListener(CLOSE_ALL_OVERLAYS_EVENT, spy)
      try {
        fireEvent.keyDown(window, { key: 'Escape' })
        expect(spy).toHaveBeenCalledTimes(1)
      } finally {
        window.removeEventListener(CLOSE_ALL_OVERLAYS_EVENT, spy)
      }
    })

    it('an Escape something else has used, or a held one, does not dispatch the event', async () => {
      render(<App />)
      await waitFor(() => {
        expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
      })

      const spy = vi.fn()
      window.addEventListener(CLOSE_ALL_OVERLAYS_EVENT, spy)
      const use = (e: Event) => e.preventDefault()
      document.addEventListener('keydown', use)
      try {
        fireEvent.keyDown(document.body, { key: 'Escape' })
        document.removeEventListener('keydown', use)
        fireEvent.keyDown(document.body, { key: 'Escape', repeat: true })
        expect(spy).not.toHaveBeenCalled()
      } finally {
        document.removeEventListener('keydown', use)
        window.removeEventListener(CLOSE_ALL_OVERLAYS_EVENT, spy)
      }
    })

    it('Escape inside an <input> does NOT dispatch the event', async () => {
      render(<App />)
      await waitFor(() => {
        expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
      })

      const spy = vi.fn()
      window.addEventListener(CLOSE_ALL_OVERLAYS_EVENT, spy)
      const input = document.createElement('input')
      document.body.append(input)
      try {
        fireEvent.keyDown(input, { key: 'Escape' })
        await Promise.resolve()
        expect(spy).not.toHaveBeenCalled()
      } finally {
        document.body.removeChild(input)
        window.removeEventListener(CLOSE_ALL_OVERLAYS_EVENT, spy)
      }
    })

    it('Escape inside a <textarea> does NOT dispatch the event', async () => {
      render(<App />)
      await waitFor(() => {
        expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
      })

      const spy = vi.fn()
      window.addEventListener(CLOSE_ALL_OVERLAYS_EVENT, spy)
      const textarea = document.createElement('textarea')
      document.body.append(textarea)
      try {
        fireEvent.keyDown(textarea, { key: 'Escape' })
        await Promise.resolve()
        expect(spy).not.toHaveBeenCalled()
      } finally {
        document.body.removeChild(textarea)
        window.removeEventListener(CLOSE_ALL_OVERLAYS_EVENT, spy)
      }
    })

    it('Escape inside a [contenteditable] element does NOT dispatch the event', async () => {
      render(<App />)
      await waitFor(() => {
        expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
      })

      const spy = vi.fn()
      window.addEventListener(CLOSE_ALL_OVERLAYS_EVENT, spy)
      const editable = document.createElement('div')
      editable.setAttribute('contenteditable', 'true')
      document.body.append(editable)
      try {
        fireEvent.keyDown(editable, { key: 'Escape' })
        await Promise.resolve()
        expect(spy).not.toHaveBeenCalled()
      } finally {
        document.body.removeChild(editable)
        window.removeEventListener(CLOSE_ALL_OVERLAYS_EVENT, spy)
      }
    })

    it('Escape closes the shortcuts sheet when it is open', async () => {
      render(<App />)
      await waitFor(() => {
        expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
      })

      // Open the sheet
      fireEvent.keyDown(document, { key: '?' })
      await waitFor(() => {
        expect(screen.getByText(t('shortcuts.title'))).toBeInTheDocument()
      })

      // Dispatch the global close event directly to avoid depending on
      // Radix's internal Escape handling (which fires regardless).
      window.dispatchEvent(new CustomEvent(CLOSE_ALL_OVERLAYS_EVENT))

      await waitFor(() => {
        expect(screen.queryByText(t('shortcuts.title'))).not.toBeInTheDocument()
      })
    })

    it('plain "a" key does NOT dispatch closeAllOverlays', async () => {
      render(<App />)
      await waitFor(() => {
        expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
      })

      const spy = vi.fn()
      window.addEventListener(CLOSE_ALL_OVERLAYS_EVENT, spy)
      try {
        fireEvent.keyDown(window, { key: 'a' })
        await Promise.resolve()
        expect(spy).not.toHaveBeenCalled()
      } finally {
        window.removeEventListener(CLOSE_ALL_OVERLAYS_EVENT, spy)
      }
    })

    // Holding Escape generates auto-repeat keydown events
    // (e.repeat=true). Without the guard each one would dispatch the
    // closeAllOverlays event + announce, spamming SR users.
    it('ignores auto-repeat Escape (e.repeat=true)', async () => {
      render(<App />)
      await waitFor(() => {
        expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
      })

      const spy = vi.fn()
      window.addEventListener(CLOSE_ALL_OVERLAYS_EVENT, spy)
      try {
        fireEvent.keyDown(window, { key: 'Escape', repeat: true })
        await Promise.resolve()
        expect(spy).not.toHaveBeenCalled()
      } finally {
        window.removeEventListener(CLOSE_ALL_OVERLAYS_EVENT, spy)
      }
    })
  })

  // ── Error paths ─────────────────────────────────────────────────────────

  describe('error paths', () => {
    it('renders error screen when boot store is externally placed in error state', async () => {
      // startup-latency Phase 2: boot() no longer does an `invoke` health
      // check (Tauri guarantees backend readiness by the time IPC can
      // return). The error surface is preserved for external triggers
      // (e.g., a future fatal-IPC-outage path) — render it via direct
      // setState plus a no-op `boot` so BootGate's mount-effect doesn't
      // immediately transition back to 'ready'.
      const noopBoot = async () => {}
      useBootStore.setState({ state: 'error', error: 'Database corrupted', boot: noopBoot })

      render(<App />)

      await waitFor(() => {
        expect(screen.getByText(t('boot.failedToStart'))).toBeInTheDocument()
      })
      expect(screen.getByText(t('boot.failedToStartHint'))).toBeInTheDocument()
      expect(screen.getByRole('button', { name: t('action.retry') })).toBeInTheDocument()
    })

    it('a failed create from Ctrl+N shows the error in the dialog and does not navigate', async () => {
      const user = userEvent.setup()
      mockedInvoke.mockImplementation(async (cmd: string) => {
        if (cmd === 'list_spaces')
          return [{ id: 'SPACE_PERSONAL', name: 'Personal', accent_color: null }]
        if (cmd === 'list_all_pages_in_space') return []
        if (cmd === 'resolve_page_title') return { title: 'Untitled', page_id: null }
        if (cmd === 'create_page_in_space') {
          throw new Error('Disk full')
        }
        return unstubbed(cmd)
      })

      render(<App />)

      await waitFor(() => {
        expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
      })

      fireEvent.keyDown(window, { key: 'n', ctrlKey: true })
      await createFromNewPageDialog(user)

      expect(await screen.findByRole('alert')).toHaveTextContent(
        t('pageBrowser.createFailed', { error: 'Disk full' }),
      )
      expect(screen.getByRole('dialog', { name: t('newPageDialog.title') })).toBeInTheDocument()
      // Navigation should NOT have changed
      expect(useNavigationStore.getState().currentView).toBe('journal')
      expect(selectPageStack(useTabsStore.getState())).toHaveLength(0)
    })

    it('a failed create from the sidebar New Page shows the error in the dialog', async () => {
      const user = userEvent.setup()
      mockedInvoke.mockImplementation(async (cmd: string) => {
        if (cmd === 'list_spaces')
          return [{ id: 'SPACE_PERSONAL', name: 'Personal', accent_color: null }]
        if (cmd === 'list_all_pages_in_space') return []
        if (cmd === 'resolve_page_title') return { title: 'Untitled', page_id: null }
        if (cmd === 'create_page_in_space') {
          throw new Error('Disk full')
        }
        return unstubbed(cmd)
      })

      render(<App />)

      await waitFor(() => {
        expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
      })

      await user.click(getSidebar().getByText(t('sidebar.newPage')))
      await createFromNewPageDialog(user)

      expect(await screen.findByRole('alert')).toHaveTextContent(
        t('pageBrowser.createFailed', { error: 'Disk full' }),
      )
      // Navigation should NOT have changed
      expect(useNavigationStore.getState().currentView).toBe('journal')
      expect(selectPageStack(useTabsStore.getState())).toHaveLength(0)
    })

    it('logs warning when flushAllDrafts fails during boot recovery', async () => {
      mockedInvoke.mockImplementation(async (cmd: string) => {
        if (cmd === 'flush_all_drafts') {
          throw new Error('Draft table locked')
        }
        return unstubbed(cmd)
      })

      render(<App />)

      // App should still render normally
      await waitFor(() => {
        expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
      })

      await waitFor(() => {
        expect(vi.mocked(logger.warn)).toHaveBeenCalledWith(
          'App',
          'Failed to flush orphaned drafts during boot recovery',
          undefined,
          expect.any(Error),
        )
      })
    })
  })

  describe('skip-to-main link', () => {
    it('renders a skip-to-main link', async () => {
      render(<App />)
      await waitFor(() => {
        expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
      })
      const skipLink = screen.getByText(t('accessibility.skipToMain'))
      expect(skipLink).toBeInTheDocument()
      expect(skipLink.tagName).toBe('A')
      expect(skipLink).toHaveAttribute('href', '#main-content')
    })

    it('skip link is sr-only by default', async () => {
      render(<App />)
      await waitFor(() => {
        expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
      })
      const skipLink = screen.getByText(t('accessibility.skipToMain'))
      expect(skipLink).toHaveClass('sr-only')
    })

    it('main content has id="main-content"', async () => {
      render(<App />)
      await waitFor(() => {
        expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
      })
      const main = document.getElementById('main-content')
      expect(main).toBeInTheDocument()
    })

    // The main content scroller uses ScrollArea (no bare overflow).
    // `id="main-content"` + `tabIndex=-1` land on the scroll viewport so the
    // skip link focuses the real scrollable element and BlockTree's
    // drag-to-auto-scroll (`document.getElementById('main-content')` +
    // `.scrollTop +=`) still drives actual scrolling.
    it('main content scroller is a ScrollArea viewport', async () => {
      render(<App />)
      await waitFor(() => {
        expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
      })
      const main = document.getElementById('main-content')
      expect(main).toBeInTheDocument()
      expect(main?.getAttribute('data-slot')).toBe('scroll-area-viewport')
      expect(main?.getAttribute('tabindex')).toBe('-1')
    })

    it.each([
      { opens: 'a block', land: () => useNavigationStore.setState({ selectedBlockId: 'B1' }) },
      { opens: 'a day', land: () => useJournalStore.setState({ scrollToDate: '2026-01-02' }) },
    ])(
      'starts the journal, last left scrolled down, at the top as it opens on $opens',
      async ({ land }) => {
        render(<App />)
        await screen.findByRole('combobox', { name: /Switch space/ })
        const main = document.querySelector('#main-content') as HTMLElement
        act(() => {
          main.scrollTop = 300
          main.dispatchEvent(new Event('scroll'))
          useNavigationStore.getState().setView('tags')
        })
        act(() => {
          useNavigationStore.getState().setView('journal')
          land()
        })
        expect(main.scrollTop).toBe(0)
      },
    )

    describe('the place a view was last left at', () => {
      const scrollTo = (main: HTMLElement, top: number) => {
        main.scrollTop = top
        main.dispatchEvent(new Event('scroll'))
      }
      const mountApp = async (): Promise<HTMLElement> => {
        useJournalStore.setState({ mode: 'daily', scrollToDate: null, scrollToPanel: null })
        render(<App />)
        await screen.findByRole('combobox', { name: /Switch space/ })
        return document.getElementById('main-content') as HTMLElement
      }
      const setView = (view: 'journal' | 'tags' | 'trash') =>
        act(() => useNavigationStore.getState().setView(view))
      const setMode = (mode: 'daily' | 'agenda') =>
        act(() => useJournalStore.getState().setMode(mode))

      it('comes back with it, for the Agenda apart from the rest of the journal', async () => {
        const main = await mountApp()
        act(() => scrollTo(main, 300))
        setMode('agenda')
        expect(main.scrollTop).toBe(0)
        act(() => scrollTo(main, 200))
        setMode('daily')
        expect(main.scrollTop).toBe(300)
        setMode('agenda')
        expect(main.scrollTop).toBe(200)
        // No other view shares the Agenda's.
        setView('tags')
        expect(main.scrollTop).toBe(0)
      })

      it('stays that of a view a day waiting in the journal is not for', async () => {
        const main = await mountApp()
        setView('tags')
        act(() => scrollTo(main, 300))
        setView('trash')
        act(() => {
          useJournalStore.setState({ scrollToDate: '2026-01-02' })
        })
        setView('tags')
        expect(main.scrollTop).toBe(300)
      })
    })

    it('leaves the focus with what a new view has given it to by the next frame', async () => {
      render(<App />)
      await screen.findByRole('combobox', { name: /Switch space/ })
      act(() => useNavigationStore.getState().setView('trash'))
      const main = document.getElementById('main-content') as HTMLElement
      const inView = document.createElement('button')
      main.append(inView)
      inView.focus()
      await act(() => new Promise((resolve) => requestAnimationFrame(resolve)))
      expect(inView).toHaveFocus()

      // Or to a field that opened over it, as find in page's.
      act(() => useNavigationStore.getState().setView('pages'))
      const over = document.createElement('input')
      document.body.append(over)
      over.focus()
      await act(() => new Promise((resolve) => requestAnimationFrame(resolve)))
      expect(over).toHaveFocus()

      over.remove()
      inView.remove()
      // Not with the button a closing palette gives it back to.
      act(() => useNavigationStore.getState().setView('tags'))
      const opener = document.createElement('button')
      document.body.append(opener)
      opener.focus()
      await act(() => new Promise((resolve) => requestAnimationFrame(resolve)))
      expect(main).toContainElement(document.activeElement as HTMLElement)
      opener.remove()
    })

    // The main content scroller re-applies the bottom safe-area
    // inset so the last block of a long scroll doesn't sit under the
    // iPhone home indicator / Android gesture bar. Body-level padding is
    // not enough because the `overflow-y-auto` scroller *contains* the
    // scrollable content — the inset must live on the viewport itself.
    it('main content viewport applies the bottom safe-area inset padding', async () => {
      render(<App />)
      await waitFor(() => {
        expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
      })
      const main = document.getElementById('main-content')
      expect(main).toBeInTheDocument()
      // The class is rendered statically; check the className string so
      // the test does not depend on runtime CSS resolution (jsdom does
      // not compute `env()` values).
      const cls = main?.getAttribute('class') ?? ''
      // The VARIABLE, not `env()` directly: `index.css` declares
      // `--safe-area-*` as the one definition site for these insets, and
      // every consumer — this scroller, `SpaceTopStripe`, `PhoneNavBar`
      // — reads the variable rather than `env()`
      // directly, so a future override point never has to hunt call sites.
      expect(cls).toContain('var(--safe-area-bottom)')
      expect(cls).toContain(
        'pb-[calc(var(--pane-gutter)+var(--phone-nav-h)+var(--safe-area-bottom))]',
      )
      expect(cls).not.toContain('env(safe-area-inset-bottom)')
    })
  })

  // TabBar is now mounted at the app-shell level, so multi-tab state
  // makes the tablist visible across every sidebar destination — not just
  // inside page-editor.
  describe(' shell-level TabBar hoist', () => {
    const shellViews: Array<import('@/stores/navigation').View> = [
      'journal',
      'pages',
      'tags',
      'search',
      'graph',
      'trash',
      'history',
      'templates',
      'settings',
    ]

    for (const view of shellViews) {
      it(`TabBar is visible at shell level while currentView === "${view}"`, async () => {
        useNavigationStore.setState({
          currentView: view,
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

        render(<App />)

        await waitFor(() => {
          expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
        })

        const tablist = screen.getByRole('tablist', { name: t('tabs.tabList') })
        expect(tablist).toBeInTheDocument()
        expect(within(tablist).getAllByRole('tab')).toHaveLength(3)
      })
    }

    it('TabBar is visible at shell level while currentView === "page-editor"', async () => {
      useNavigationStore.setState({
        currentView: 'page-editor',
        selectedBlockId: null,
      })
      useTabsStore.setState({
        tabs: [
          {
            id: '0',
            pageStack: [{ pageId: 'PAGE_1', title: 'Page One' }],
            label: 'Page One',
          },
          {
            id: '1',
            pageStack: [{ pageId: 'PAGE_2', title: 'Page Two' }],
            label: 'Page Two',
          },
        ],
        activeTabIndex: 0,
      })

      render(<App />)

      await waitFor(() => {
        expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
      })

      const tablist = screen.getByRole('tablist', { name: t('tabs.tabList') })
      expect(tablist).toBeInTheDocument()
    })

    // The page made from a name nothing carries opens in the new tab too, and
    // the tab that held no page is not left beside it.
    it('Ctrl+T in a space with no page open makes a page in the one tab there is', async () => {
      const user = userEvent.setup()
      mockedInvoke.mockImplementation(
        mockInvokeCommands(
          {
            resolve_page_title: () => ({ title: 'Harbour walk', page_id: null }),
            create_page_in_space: () => 'NEW_PAGE_ID_00000000000000',
          },
          { fallback: mockedInvoke.getMockImplementation() as (cmd: string) => Promise<unknown> },
        ),
      )
      render(<App />)
      await waitFor(() => {
        expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
      })

      fireEvent.keyDown(window, { key: 't', ctrlKey: true })
      act(() => {
        getPaletteCommand('create-new-page')?.run({
          onClose: () => useCommandPaletteStore.getState().close(),
          onEscalate: () => {},
        })
      })
      await createFromNewPageDialog(user, 'Harbour walk')

      await waitFor(() => {
        expect(useTabsStore.getState().tabs.map((tab) => tab.label)).toEqual(['Harbour walk'])
      })
      expect(createCalls()).toHaveLength(1)
      expect(useNavigationStore.getState().currentView).toBe('page-editor')
    })
  })

  // Part B (#83 recents-only): the QuickAccessBar mounts between the
  // hoisted TabBar and the ViewHeaderOutletSlot. It renders while the recents
  // zone is non-empty and at most one tab is open (the tab bar takes over from
  // the second), and not on a touch phone; with no recents it returns null.
  describe(' quick-access bar', () => {
    it('mounts between TabBar and ViewHeaderOutletSlot in the shell', async () => {
      // Seed two recent pages and render from a non-editor view so the
      // currently-open page filter doesn't hide every chip.
      useRecentPagesStore.setState({
        recentPages: [
          { pageId: 'A', title: 'Alpha' },
          { pageId: 'B', title: 'Bravo' },
        ],
        recentPagesBySpace: {
          SPACE_PERSONAL: [
            { pageId: 'A', title: 'Alpha' },
            { pageId: 'B', title: 'Bravo' },
          ],
        },
      })

      render(<App />)
      await waitFor(() => {
        expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
      })

      const bar = screen.getByTestId('quick-access-bar')
      expect(bar).toBeInTheDocument()

      // DOM-tree ordering: TabBar is not rendered with 1 tab, but the bar
      // must still be a descendant of the SidebarInset and appear BEFORE the
      // view-header outlet so it sits above the scroll area.
      const outlet = screen.getByTestId('view-header-outlet')
      const position = bar.compareDocumentPosition(outlet)
      expect(position & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    })

    // S4: the open tabs already list these pages.
    it('gives way to the TabBar when a second tab is open', async () => {
      useNavigationStore.setState({
        currentView: 'page-editor',
        selectedBlockId: null,
      })
      useTabsStore.setState({
        tabs: [
          { id: '0', pageStack: [{ pageId: 'A', title: 'Alpha' }], label: 'Alpha' },
          { id: '1', pageStack: [{ pageId: 'B', title: 'Bravo' }], label: 'Bravo' },
        ],
        activeTabIndex: 0,
      })
      useRecentPagesStore.setState({
        recentPages: [
          { pageId: 'C', title: 'Charlie' },
          { pageId: 'D', title: 'Delta' },
        ],
        recentPagesBySpace: {
          SPACE_PERSONAL: [
            { pageId: 'C', title: 'Charlie' },
            { pageId: 'D', title: 'Delta' },
          ],
        },
      })

      render(<App />)
      await waitFor(() => {
        expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
      })

      expect(screen.getByRole('tablist', { name: t('tabs.tabList') })).toBeInTheDocument()
      expect(screen.queryByTestId('quick-access-bar')).toBeNull()
    })

    // A narrow mouse window keeps its tab bar and, at one tab, its strip.
    it('renders in a narrow mouse window', async () => {
      mockedUseIsMobile.mockReturnValue(true)

      useRecentPagesStore.setState({
        recentPages: [
          { pageId: 'A', title: 'Alpha' },
          { pageId: 'B', title: 'Bravo' },
        ],
        recentPagesBySpace: {
          SPACE_PERSONAL: [
            { pageId: 'A', title: 'Alpha' },
            { pageId: 'B', title: 'Bravo' },
          ],
        },
      })

      render(<App />)
      // The mobile shell's boot signal: the header hamburger (the sidebar's
      // SpaceSwitcher is not mounted while its Sheet is closed).
      await screen.findByTestId('mobile-sidebar-trigger')

      expect(screen.getByTestId('quick-access-bar')).toBeInTheDocument()
    })

    it('is gone on a touch phone', async () => {
      mockedUseIsMobile.mockReturnValue(true)
      mockedUseIsTouch.mockReturnValue(true)

      useRecentPagesStore.setState({
        recentPages: [
          { pageId: 'A', title: 'Alpha' },
          { pageId: 'B', title: 'Bravo' },
        ],
        recentPagesBySpace: {
          SPACE_PERSONAL: [
            { pageId: 'A', title: 'Alpha' },
            { pageId: 'B', title: 'Bravo' },
          ],
        },
      })

      render(<App />)
      await screen.findByTestId('mobile-sidebar-trigger')

      expect(screen.queryByTestId('quick-access-bar')).toBeNull()
    })

    // #83 recents-only render gate: with no recents the bar returns null
    // (the former always-present destinations zone was removed).
    it('does not render on desktop when recentPages is empty', async () => {
      useRecentPagesStore.setState({ recentPages: [], recentPagesBySpace: {} })

      render(<App />)
      await waitFor(() => {
        expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
      })

      expect(screen.queryByTestId('quick-access-bar')).toBeNull()
    })
  })

  // View-level sticky headers didn't stick because the nearest
  // scroll ancestor was the ScrollArea viewport, not the view component.
  // The fix hoists headers into a <ViewHeaderOutletSlot /> rendered
  // between App's fixed app-shell <header> and the main <ScrollArea>, so
  // portaled headers live outside the scroll container entirely.
  describe('ViewHeaderOutlet', () => {
    it('renders the view-header outlet above the main scroll area', async () => {
      render(<App />)
      await waitFor(() => {
        expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
      })

      const outlet = screen.getByTestId('view-header-outlet')
      const scrollAreaRoot = document.querySelector('[data-slot="main-content"]')
      expect(outlet).toBeInTheDocument()
      expect(scrollAreaRoot).not.toBeNull()

      // The slot must be a *preceding* sibling of the scroll-area root
      // (both live inside the SidebarInset). Using compareDocumentPosition
      // gives a deterministic ordering check that doesn't depend on the
      // exact wrapper structure.
      const position = outlet.compareDocumentPosition(scrollAreaRoot as Node)
      expect(position & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    })
  })

  // Cross-space link enforcement. When the active space
  // changes, the App-level subscriber must flush every cache entry
  // keyed under the previous space (so a stale chip resolution can't
  // leak across the boundary — foreign chips fall through to the
  // broken-link UX instead).
  //
  // The previous Phase 2 behaviour kept the cache intact and relied
  // on the chip resolver to render foreign titles "for continuity";
  // The locked-in policy inverts this — no live links
  // between spaces, ever. (The dead `pagesList` store mirror
  // that was also flushed here has been deleted; the picker's
  // short-query cache is the hook-local ref in `useBlockResolve`.)
  describe('cross-space cache flush on space switch', () => {
    it('flushes the previous space cache when currentSpaceId changes', async () => {
      // Override the default mock so `preload()` lands the ULID→title
      // `cache` entry keyed under SPACE_A.
      mockedInvoke.mockImplementation(async (cmd: string) => {
        if (cmd === 'list_spaces') {
          return [
            { id: 'SPACE_A', name: 'A', accent_color: null },
            { id: 'SPACE_B', name: 'B', accent_color: null },
          ]
        }
        if (cmd === 'list_all_pages_in_space') {
          return [makePageHeading({ id: 'PAGE_A1', content: 'Page A1' })]
        }
        return unstubbed(cmd)
      })
      useSpaceStore.setState({
        currentSpaceId: 'SPACE_A',
        availableSpaces: [
          { id: 'SPACE_A', name: 'A', accent_color: null },
          { id: 'SPACE_B', name: 'B', accent_color: null },
        ],
        isReady: true,
      })

      render(<App />)

      // Wait for `preload()` to resolve and populate the cache for
      // SPACE_A. composite keys: SPACE_A's preload writes
      // `${SPACE_A}::PAGE_A1`.
      await waitFor(() => {
        expect(useResolveStore.getState().cache.get(keyFor('SPACE_A', 'PAGE_A1'))).toEqual({
          title: 'Page A1',
          deleted: false,
          resolved: true,
        })
      })

      act(() => {
        useSpaceStore.setState({ currentSpaceId: 'SPACE_B' })
      })

      // `clearAllForSpace('SPACE_A')` flushes every
      // `${SPACE_A}::*` entry so a foreign-space chip doesn't
      // continue resolving to its old title from a stale cache hit.
      await waitFor(() => {
        expect(useResolveStore.getState().cache.get(keyFor('SPACE_A', 'PAGE_A1'))).toBeUndefined()
      })
    })

    it('invokes clearAllForSpace with the OUTGOING space id on switch', async () => {
      // Spy on the resolve store action so we can assert exactly which
      // space id the App-level subscriber forwarded. The spy must be
      // installed BEFORE `render(<App />)` because the subscriber
      // captures `clearAllForSpace` via `useResolveStore.getState()`
      // and we want every call (including the boot pass) observable.
      const clearAllForSpaceSpy = vi.spyOn(useResolveStore.getState(), 'clearAllForSpace')

      mockedInvoke.mockImplementation(async (cmd: string) => {
        if (cmd === 'list_spaces') {
          return [
            { id: 'SPACE_A', name: 'A', accent_color: null },
            { id: 'SPACE_B', name: 'B', accent_color: null },
          ]
        }
        if (cmd === 'list_all_pages_in_space') return []
        return unstubbed(cmd)
      })
      useSpaceStore.setState({
        currentSpaceId: 'SPACE_A',
        availableSpaces: [
          { id: 'SPACE_A', name: 'A', accent_color: null },
          { id: 'SPACE_B', name: 'B', accent_color: null },
        ],
        isReady: true,
      })

      render(<App />)

      // First pass (App mount with currentSpaceId === SPACE_A): no
      // outgoing space yet, so `clearAllForSpace` should NOT have been
      // called. Wait for the App tree to settle.
      await waitFor(() => {
        expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
      })
      expect(clearAllForSpaceSpy).not.toHaveBeenCalled()

      // Switch to SPACE_B — the subscriber must fire
      // `clearAllForSpace('SPACE_A')` with the OUTGOING id.
      act(() => {
        useSpaceStore.setState({ currentSpaceId: 'SPACE_B' })
      })

      await waitFor(() => {
        expect(clearAllForSpaceSpy).toHaveBeenCalledWith('SPACE_A')
      })

      clearAllForSpaceSpy.mockRestore()
    })
  })

  // Shell-level BugReportDialog mount that listens for the
  // `BUG_REPORT_EVENT` global event from FeatureErrorBoundary's "Report
  // bug" button. The dialog must open with the supplied detail
  // (message → initialTitle, stack → initialDescription) pre-filled.
  describe('bug-report event listener', () => {
    // Typed, not inferred: the shape is an IPC contract, and an untyped
    // literal lets the fixture go stale silently.
    const sampleMetadata: BugReport = {
      app_version: '0.1.0',
      os: 'linux',
      arch: 'x86_64',
      device_id: 'DEV-XYZ',
      recent_errors: [],
      retry_queue: { depth: 0, oldest_age_ms: null, max_attempts: 0, task_kinds: [] },
    }

    beforeEach(() => {
      // Override the default mock so `collect_bug_report_metadata`
      // resolves with a stable payload (otherwise BugReportDialog logs
      // a warning and keeps the form blank, which obscures the prefill
      // assertion below). Everything else keeps the empty-page default.
      mockedInvoke.mockImplementation(async (cmd: string) => {
        if (cmd === 'list_spaces')
          return [{ id: 'SPACE_PERSONAL', name: 'Personal', accent_color: null }]
        if (cmd === 'collect_bug_report_metadata') return sampleMetadata
        if (cmd === 'read_logs_for_report') return []
        return unstubbed(cmd)
      })
    })

    it('does not render the BugReportDialog by default', async () => {
      render(<App />)
      await waitFor(() => {
        expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
      })

      // The shell-level dialog stays closed until the event fires.
      expect(screen.queryByRole('dialog', { name: t('bugReport.title') })).not.toBeInTheDocument()
    })

    it('opens the BugReportDialog with prefilled message + stack on agaric:report-bug', async () => {
      render(<App />)
      await waitFor(() => {
        expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
      })

      act(() => {
        window.dispatchEvent(
          new CustomEvent('agaric:report-bug', {
            detail: { message: 'view crashed', stack: 'at Bomb (file.tsx:1:1)' },
          }),
        )
      })

      // Dialog opens with the prefilled values applied to the form.
      const titleInput = (await screen.findByLabelText(
        t('bugReport.fieldTitleLabel'),
      )) as HTMLInputElement
      expect(titleInput.value).toBe('view crashed')

      const descInput = screen.getByLabelText(
        t('bugReport.fieldDescriptionLabel'),
      ) as HTMLTextAreaElement
      expect(descInput.value).toBe('at Bomb (file.tsx:1:1)')
    })

    it('opens with empty description when the event detail has no stack', async () => {
      render(<App />)
      await waitFor(() => {
        expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
      })

      act(() => {
        window.dispatchEvent(
          new CustomEvent('agaric:report-bug', {
            detail: { message: 'no-stack crash' },
          }),
        )
      })

      const titleInput = (await screen.findByLabelText(
        t('bugReport.fieldTitleLabel'),
      )) as HTMLInputElement
      expect(titleInput.value).toBe('no-stack crash')

      const descInput = screen.getByLabelText(
        t('bugReport.fieldDescriptionLabel'),
      ) as HTMLTextAreaElement
      expect(descInput.value).toBe('')
    })
  })

  // ── digit hotkeys for instant space switching ──────────────
  //
  // `Alt+1` … `Alt+9` jump directly to the Nth space in the
  // alphabetical `availableSpaces` order. Out-of-range digits are silent
  // no-ops, and the handler is suppressed while the user is typing in an
  // input/textarea/contenteditable so it never steals keystrokes.
  describe('space digit hotkeys', () => {
    const PERSONAL = { id: 'SPACE_PERSONAL', name: 'Personal', accent_color: null }
    const WORK = { id: 'SPACE_WORK', name: 'Work', accent_color: null }

    beforeEach(() => {
      // Two seeded spaces in alphabetical order matches the v1 onboarding
      // shape: `Personal` first, `Work` second. Default
      // `currentSpaceId === Personal` means `Alt+2` is the observable
      // change for "first switch", and `Alt+5` is unambiguously
      // out-of-range without depending on test ordering.
      useSpaceStore.setState({
        currentSpaceId: PERSONAL.id,
        availableSpaces: [PERSONAL, WORK],
        isReady: true,
      })
    })

    it('Alt+1 switches to first space alphabetically', async () => {
      render(<App />)
      await waitFor(() => {
        expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
      })

      // Start on the second space so the Alt+1 chord causes an
      // observable change to the first alphabetical entry.
      useSpaceStore.getState().setCurrentSpace(WORK.id)
      expect(useSpaceStore.getState().currentSpaceId).toBe(WORK.id)

      fireEvent.keyDown(window, { key: '1', altKey: true })

      await waitFor(() => {
        expect(useSpaceStore.getState().currentSpaceId).toBe(PERSONAL.id)
      })
    })

    it('Alt+5 with only 2 spaces is a silent no-op (no toast, no error)', async () => {
      const mockedToastError = vi.mocked(toast.error)
      render(<App />)
      await waitFor(() => {
        expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
      })

      // Clear any toast.error / logger.error calls fired during the
      // App's mount-time effects (e.g. JournalPage auto-create using
      // a default-mocked `create_page_in_space` result) so the
      // assertions below scope cleanly to the Alt+5 keydown alone.
      // intent is "Alt+5 is a silent no-op" — not "the
      // App shell never fires any toast at any point during its
      // boot-time auto-create wiring".
      mockedToastError.mockClear()
      vi.mocked(logger.error).mockClear()

      // Capture the active id so we can assert it never moved.
      const before = useSpaceStore.getState().currentSpaceId

      fireEvent.keyDown(window, { key: '5', altKey: true })
      // Let the synchronous handler + any microtasks settle.
      await Promise.resolve()

      expect(useSpaceStore.getState().currentSpaceId).toBe(before)
      expect(mockedToastError).not.toHaveBeenCalled()
      expect(vi.mocked(logger.error)).not.toHaveBeenCalled()
    })

    it('Alt with the number pad inside a textarea does NOT switch space (typing is preserved)', async () => {
      render(<App />)
      await waitFor(() => {
        expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
      })

      // Pin the active space to Work so the would-be Alt+1 fallback to
      // Personal is the observable signal that the handler fired
      // erroneously.
      useSpaceStore.getState().setCurrentSpace(WORK.id)

      const textarea = document.createElement('textarea')
      document.body.append(textarea)
      try {
        fireEvent.keyDown(textarea, { key: '1', code: 'Numpad1', altKey: true })
        await Promise.resolve()
        expect(useSpaceStore.getState().currentSpaceId).toBe(WORK.id)
      } finally {
        document.body.removeChild(textarea)
      }
    })
  })

  // Visual identity. On every space change:
  //   1. The `--accent-current` CSS variable on
  //      `document.documentElement` is rebound to the active space's
  //      accent token.
  //   2. The OS window title is updated to `"<SpaceName> · Agaric"`
  //      via the `setWindowTitle` wrapper (mocked at file scope).
  //
  // Falls back to plain `Agaric` when no space is active.
  describe('visual identity (accent + window title)', () => {
    const PERSONAL = { id: 'SPACE_PERSONAL', name: 'Personal', accent_color: 'accent-emerald' }
    const WORK = { id: 'SPACE_WORK', name: 'Work', accent_color: 'accent-blue' }

    beforeEach(() => {
      // Hand the store a deterministic starting set so the assertions
      // don't race the boot-time `refreshAvailableSpaces()`.
      useSpaceStore.setState({
        currentSpaceId: PERSONAL.id,
        availableSpaces: [PERSONAL, WORK],
        isReady: true,
      })
      // Override the mocked `list_spaces` so the boot-time refresh
      // returns BOTH spaces (the outer beforeEach only seeds Personal).
      // Without this, switching to Work would leave `availableSpaces`
      // missing the row and `find()` would return undefined.
      mockedInvoke.mockImplementation(async (cmd: string) => {
        if (cmd === 'list_spaces') return [PERSONAL, WORK]
        return unstubbed(cmd)
      })
      // Reset any stray inline style left over from prior tests so the
      // assertion that runs immediately after mount is meaningful.
      document.documentElement.style.removeProperty('--accent-current')
      vi.mocked(setWindowTitle).mockClear()
    })

    it('sets --accent-current to the active space accent on initial mount', async () => {
      render(<App />)

      await waitFor(() => {
        expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
      })

      // The effect runs synchronously on mount; the inline-style
      // setter pushes `var(--<token>)` onto the documentElement.
      expect(document.documentElement.style.getPropertyValue('--accent-current')).toBe(
        'var(--accent-emerald)',
      )
    })

    it('calls setWindowTitle("Journal · Personal · Agaric") on initial mount (#2944)', async () => {
      render(<App />)

      await waitFor(() => {
        expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
      })

      await waitFor(() => {
        expect(vi.mocked(setWindowTitle)).toHaveBeenCalledWith(
          'Journal \u00B7 Personal \u00B7 Agaric',
        )
      })
    })

    it('rebinds --accent-current and re-stamps the title when the active space changes', async () => {
      // Seed a per-space view mapping for Work, so the title below
      // does not depend on the (unrelated) space-change reconcile in
      // `navigation.ts` and its default view for a never-visited space.
      useNavigationStore.setState({
        currentView: 'journal',
        currentViewBySpace: { [PERSONAL.id]: 'journal', [WORK.id]: 'journal' },
      })

      render(<App />)
      await waitFor(() => {
        expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
      })

      // Initial assert so we know the baseline call landed.
      await waitFor(() => {
        expect(vi.mocked(setWindowTitle)).toHaveBeenCalledWith(
          'Journal \u00B7 Personal \u00B7 Agaric',
        )
      })
      vi.mocked(setWindowTitle).mockClear()

      // Switch to Work — the effect re-runs because currentSpaceId is
      // a useSpaceStore subscription dep.
      act(() => {
        useSpaceStore.getState().setCurrentSpace(WORK.id)
      })

      await waitFor(() => {
        expect(document.documentElement.style.getPropertyValue('--accent-current')).toBe(
          'var(--accent-blue)',
        )
      })
      await waitFor(() => {
        expect(vi.mocked(setWindowTitle)).toHaveBeenCalledWith('Journal \u00B7 Work \u00B7 Agaric')
      })
    })

    it('falls back to plain "Agaric" when no space is active', async () => {
      // Override the boot mock so list_spaces returns an empty array;
      // that pushes the store into the unhydrated state.
      mockedInvoke.mockImplementation(async (cmd: string) => {
        if (cmd === 'list_spaces') return []
        return unstubbed(cmd)
      })
      useSpaceStore.setState({
        currentSpaceId: null,
        availableSpaces: [],
        isReady: true,
      })

      render(<App />)
      await waitFor(() => {
        expect(vi.mocked(setWindowTitle)).toHaveBeenCalledWith('Agaric')
      })
    })

    // The SpaceTopStripe is mounted at App level (above the
    // SidebarProvider) so it stays visible regardless of sidebar state.
    // Smoke-test that the App-level mount renders the stripe with the
    // active space's id when a space is active.
    it('mounts SpaceTopStripe at App level with the active space id', async () => {
      render(<App />)

      await waitFor(() => {
        expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
      })

      const stripe = screen.getByTestId('space-top-stripe')
      expect(stripe).toBeInTheDocument()
      expect(stripe).toHaveAttribute('data-space-id', PERSONAL.id)
    })
  })

  // #1740 scoped the Today/Agenda/calendar trio to a few views; #6548 replaced
  // that allowlist with Today alone on every view outside the journal.
  describe('GlobalDateControls header scoping (#1740)', () => {
    const NON_JOURNAL_VIEWS = [
      'pages',
      'search',
      'tags',
      'query',
      'settings',
      'history',
      'graph',
      'trash',
      'templates',
    ] as const

    it.each(NON_JOURNAL_VIEWS)('shows Today alone in the header on the %s view', async (view) => {
      useNavigationStore.setState({ currentView: view, selectedBlockId: null })

      render(<App />)

      await waitFor(() => {
        expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
      })

      const header = document.querySelector('header') as HTMLElement
      expect(within(header).getByRole('button', { name: /go to today/i })).toBeInTheDocument()
      expect(within(header).queryByRole('button', { name: /go to agenda/i })).toBeNull()
      expect(within(header).queryByRole('button', { name: /calendar/i })).toBeNull()
    })

    it('does NOT show GlobalDateControls on the journal view (it uses JournalControls)', async () => {
      useNavigationStore.setState({ currentView: 'journal', selectedBlockId: null })

      render(<App />)

      await waitFor(() => {
        expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
      })

      // The journal header renders <JournalControls>, not the global trio;
      // it still has its own calendar affordance, so we assert via the
      // header-label testid being absent (journal branch omits it).
      expect(screen.queryByTestId('header-label')).not.toBeInTheDocument()
    })
  })
})

describe('App — opening a page with no known title', () => {
  it('stores the localized Untitled label, not an English literal, in the tab', async () => {
    // A distinct string stands in for another locale's label.
    const english = t('tabs.untitled')
    i18n.addResource('en', 'translation', 'tabs.untitled', 'Sin nombre')
    try {
      render(<App />)
      await waitFor(() => expect(viewHandlers.onPageSelect).not.toBeNull())

      act(() => viewHandlers.onPageSelect?.('P_NO_TITLE_000000000000'))

      await waitFor(() => {
        expect(selectPageStack(useTabsStore.getState())).toContainEqual(
          expect.objectContaining({ pageId: 'P_NO_TITLE_000000000000', title: 'Sin nombre' }),
        )
      })
    } finally {
      i18n.addResource('en', 'translation', 'tabs.untitled', english)
    }
  })
})

// S3 — every view titles itself with its own `<h1>` in the content, so
// the shell label is never a heading, and it shows only below `md`, where the
// view's title is visually hidden.
describe('App shell label', () => {
  it("is a plain span hidden off a phone, beside the view's own <h1>", async () => {
    useNavigationStore.setState({ currentView: 'pages', selectedBlockId: null })

    render(<App />)

    await waitFor(() => {
      expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
    })

    const headerLabel = screen.getByTestId('header-label')
    expect(headerLabel.tagName).toBe('SPAN')
    expect(headerLabel).toHaveTextContent(t('sidebar.pages'))
    expect(headerLabel).toHaveClass('hidden')
    expect(await screen.findByRole('heading', { level: 1, name: t('sidebar.pages') })).not.toBe(
      headerLabel,
    )
  })

  it('is empty on the page editor, whose title is its own', async () => {
    useNavigationStore.setState({ currentView: 'page-editor', selectedBlockId: null })
    useTabsStore.setState({
      tabs: [
        {
          id: '0',
          pageStack: [{ pageId: 'PAGE_1', title: 'My Test Page' }],
          label: 'My Test Page',
        },
      ],
      activeTabIndex: 0,
    })

    render(<App />)

    await waitFor(() => {
      expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
    })

    expect(screen.getByTestId('header-label').textContent).toBe('')
  })
})

// ---------------------------------------------------------------------------
// Mobile navigation entry point (hamburger)
// ---------------------------------------------------------------------------
//
// Below the 768px breakpoint the sidebar is a Sheet with no persistent icon
// rail — the 48px that rail reserved now goes to content. That trade is only
// safe if the header carries a visible way back into navigation, so these
// tests pin the hamburger's presence on mobile and its absence on desktop.
// Without them, a regression that drops the trigger leaves phone users with
// no nav affordance at all.
describe('App — mobile sidebar trigger', () => {
  it('renders a labelled hamburger in the header on mobile', async () => {
    mockedUseIsMobile.mockReturnValue(true)

    render(<App />)

    const trigger = await screen.findByTestId('mobile-sidebar-trigger')
    // Accessible name is the drawer-specific string, not "Toggle Sidebar":
    // there is no visible sidebar on a phone to toggle.
    expect(trigger).toHaveAccessibleName(t('sidebar.openMenu'))
    expect(trigger.tagName).toBe('BUTTON')
    // It leads the header row, before the view title / journal controls.
    const header = trigger.closest('header')
    expect(header).not.toBeNull()
    expect(header?.firstElementChild).toBe(trigger)
  })

  it('opens the sidebar Sheet when tapped', async () => {
    mockedUseIsMobile.mockReturnValue(true)
    const user = userEvent.setup()

    render(<App />)
    const trigger = await screen.findByTestId('mobile-sidebar-trigger')

    // Closed Sheet mounts nothing — there is no rail fallback any more.
    expect(document.querySelector('[data-mobile="true"]')).toBeNull()

    await user.click(trigger)

    await waitFor(() => {
      expect(document.querySelector('[data-mobile="true"]')).not.toBeNull()
    })
    // The nav is now reachable: the sidebar destinations render inside it.
    expect(screen.getByRole('button', { name: t('sidebar.pages') })).toBeInTheDocument()
  })

  // The Sync button and its dot sit in the closed drawer, so the
  // hamburger carries the dot once a device is paired.
  it('carries the sync dot once a device is paired, with words for any state but idle', async () => {
    mockedUseIsMobile.mockReturnValue(true)

    render(<App />)
    const trigger = await screen.findByTestId('mobile-sidebar-trigger')
    expect(screen.queryByTestId('mobile-sync-status-dot')).toBeNull()

    act(() => {
      useSyncStore.setState({
        state: 'idle',
        peers: [{ peerId: 'PEER_1', lastSyncedAt: null, resetCount: 0, name: 'Pixel 8' }],
      })
    })
    const dot = within(trigger).getByTestId('mobile-sync-status-dot')
    expect(dot).toHaveClass('bg-sync-idle')
    expect(trigger).toHaveAccessibleDescription('')

    act(() => {
      useSyncStore.setState({ state: 'error', error: 'Connection refused' })
    })
    expect(dot).toHaveClass('bg-destructive')
    expect(trigger).toHaveAccessibleName(t('sidebar.openMenu'))
    expect(trigger).toHaveAccessibleDescription('Sync failed: Connection refused')

    act(() => {
      useSyncStore.setState({ state: 'syncing', error: null })
    })
    expect(dot).toHaveClass('bg-sync-active')
    expect(trigger).toHaveAccessibleDescription(t('sidebar.syncing'))
  })

  it('does not render the hamburger on desktop (sidebar is already visible)', async () => {
    mockedUseIsMobile.mockReturnValue(false)

    render(<App />)
    await waitFor(() => {
      expect(screen.getByRole('combobox', { name: /Switch space/ })).toBeInTheDocument()
    })

    expect(screen.queryByTestId('mobile-sidebar-trigger')).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// One search trigger per chrome
// ---------------------------------------------------------------------------
//
// Mobile chrome opens the search sheet, desktop opens the Ctrl+K palette.
// Rendering both would put two "Search" buttons in the header.
describe('App — header search trigger', () => {
  it('shows only the palette button on desktop', async () => {
    mockedUseIsMobile.mockReturnValue(false)

    render(<App />)

    expect(await screen.findByTestId('header-search-button')).toBeInTheDocument()
    expect(screen.queryByTestId('search-sheet-trigger')).toBeNull()
  })

  it('shows only the sheet trigger on a touch tablet', async () => {
    mockedUseIsTouch.mockReturnValue(true)
    _resetHardwareKeyboardLatchForTests()
    vi.stubGlobal('innerWidth', 900)
    try {
      render(<App />)

      expect(await screen.findByTestId('search-sheet-trigger')).toBeInTheDocument()
      expect(screen.queryByTestId('header-search-button')).toBeNull()
      expect(screen.queryByTestId('phone-nav-bar')).toBeNull()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('shows neither on a touch phone, whose bottom bar has Search', async () => {
    mockedUseIsMobile.mockReturnValue(true)
    mockedUseIsTouch.mockReturnValue(true)

    render(<App />)

    const bar = await screen.findByTestId('phone-nav-bar')
    expect(within(bar).getByRole('button', { name: t('sidebar.search') })).toBeInTheDocument()
    expect(screen.queryByTestId('search-sheet-trigger')).toBeNull()
    expect(screen.queryByTestId('header-search-button')).toBeNull()
  })

  it('keeps the palette button and no bottom bar in a narrow mouse window', async () => {
    mockedUseIsMobile.mockReturnValue(true)

    render(<App />)

    expect(await screen.findByTestId('header-search-button')).toBeInTheDocument()
    expect(screen.queryByTestId('search-sheet-trigger')).toBeNull()
    expect(screen.queryByTestId('phone-nav-bar')).toBeNull()
  })
})

// Cancel drops a capture link's text: Quick Capture opened afterwards by the
// phone's bottom bar (or the hotkey, the same setter) starts empty.
describe('App — Quick Capture after a capture link', () => {
  it('opens empty from the bottom bar after a link-filled capture was cancelled', async () => {
    mockedUseIsMobile.mockReturnValue(true)
    mockedUseIsTouch.mockReturnValue(true)
    render(<App />)
    const capture = await screen.findByTestId('phone-nav-capture')

    act(() => openQuickCapture('from a link'))
    expect(await screen.findByTestId('quick-capture-textarea')).toHaveValue('from a link')
    // `fireEvent`: the Sheet ignores pointer events while it animates in.
    fireEvent.click(screen.getByTestId('quick-capture-cancel'))
    await waitFor(() => expect(screen.queryByTestId('quick-capture-textarea')).toBeNull())

    fireEvent.click(capture)
    expect(await screen.findByTestId('quick-capture-textarea')).toHaveValue('')
  })
})
