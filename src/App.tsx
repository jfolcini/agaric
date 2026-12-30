import type { TFunction } from 'i18next'
import {
  lazy,
  type ReactElement,
  type ReactNode,
  Suspense,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { useTranslation } from 'react-i18next'

import { reloadMeetingLink } from '@/components/attachments/meeting-link'
import { FeatureErrorBoundary } from '@/components/common/FeatureErrorBoundary'
import { HeaderSearchButton } from '@/components/common/HeaderSearchButton'
import { HistoryNavButtons } from '@/components/common/HistoryNavButtons'
import { KeyboardShortcuts } from '@/components/common/KeyboardShortcuts'
import { LazyOverlay } from '@/components/common/LazyOverlay'
import { StorageFailureBanner } from '@/components/common/StorageFailureBanner'
import { NestedRenameDialog } from '@/components/dialogs/NestedRenameDialog'
import { NewPageDialog } from '@/components/dialogs/NewPageDialog'
import { NoPeersPairing } from '@/components/dialogs/NoPeersPairing'
import { QuickCaptureDialog } from '@/components/dialogs/QuickCaptureDialog'
import { RepeatCancelDialog } from '@/components/dialogs/RepeatCancelDialog'
import { uncoverCursor, usePinnedToolbarShown } from '@/components/FormattingToolbar/pinned-toolbar'
import { ViewToolbarSlot } from '@/components/FormattingToolbar/view-toolbar'
import { GlobalDateControls, JournalControls } from '@/components/JournalPage'
import { AppSidebar, syncDotClass } from '@/components/layout/AppSidebar'
import { FocusModeExit } from '@/components/layout/FocusModeExit'
import { QuickAccessBar } from '@/components/layout/QuickAccessBar'
import { SidePane } from '@/components/layout/SidePane'
import { SpaceTopStripe } from '@/components/layout/SpaceTopStripe'
import { TabBar } from '@/components/layout/TabBar'
import {
  HeaderBarSlot,
  ViewHeaderOutletProvider,
  ViewHeaderOutletSlot,
} from '@/components/layout/ViewHeaderOutlet'
import { PhoneNavBar } from '@/components/mobile/PhoneNavBar'
import { SearchSheetTrigger } from '@/components/mobile/SearchSheetTrigger'
import { BootGate } from '@/components/pages/BootGate'
import { useHeaderLabel, ViewDispatcher } from '@/components/pages/ViewDispatcher'
import { InPageFind } from '@/components/query/InPageFind'
import { useHasImported } from '@/components/settings/useImportRunner'
import { ScrollArea } from '@/components/ui/scroll-area'
import { useBottomSheetOpen } from '@/components/ui/sheet'
import { SidebarInset, SidebarProvider, SidebarTrigger, useSidebar } from '@/components/ui/sidebar'
import { Toaster } from '@/components/ui/sonner'
import { useAccent } from '@/hooks/useAccent'
import { useAndroidBackButton } from '@/hooks/useAndroidBackButton'
import { useAndroidReminders } from '@/hooks/useAndroidReminders'
import { useAndroidShareTarget } from '@/hooks/useAndroidShareTarget'
import { useAppBootRecovery } from '@/hooks/useAppBootRecovery'
import { useAppDialogs } from '@/hooks/useAppDialogs'
import { useAppKeyboardShortcuts } from '@/hooks/useAppKeyboardShortcuts'
import { useAppSpaceLifecycle } from '@/hooks/useAppSpaceLifecycle'
import { useCustomCss } from '@/hooks/useCustomCss'
import { useDeepLinkRouter } from '@/hooks/useDeepLinkRouter'
import { useFocusMode } from '@/hooks/useFocusMode'
import { useFontSize } from '@/hooks/useFontSize'
import { useInterfaceZoom } from '@/hooks/useInterfaceZoom'
import { useIsTouch } from '@/hooks/useIsTouch'
import { useJournalFollowsToday } from '@/hooks/useJournalFollowsToday'
import { useLanguage } from '@/hooks/useLanguage'
import { useLeftOutNotices } from '@/hooks/useLeftOutNotices'
import { useMinuteClock } from '@/hooks/useMinuteClock'
import { useMirrorIngestEvents } from '@/hooks/useMirrorIngestEvents'
import { useMotionPreference } from '@/hooks/useMotionPreference'
import { useNoteFont } from '@/hooks/useNoteFont'
import { useOnlineStatus } from '@/hooks/useOnlineStatus'
import { usePageRenameNotices } from '@/hooks/usePageRenameNotices'
import { useIsShortScreen, usePhoneLayout } from '@/hooks/usePhoneLayout'
import { usePrimaryFocusRegistry } from '@/hooks/usePrimaryFocus'
import { useQuickCaptureShortcut } from '@/hooks/useQuickCaptureShortcut'
import { useRecoveryStatus } from '@/hooks/useRecoveryStatus'
import { useReminderText } from '@/hooks/useReminderText'
import { journalPlaceKey, useScrollRestore } from '@/hooks/useScrollRestore'
import { useShouldShowMobileChrome } from '@/hooks/useShouldShowMobileChrome'
import { useSpellCheckLanguage } from '@/hooks/useSpellCheckLanguage'
import { useSyncEvents } from '@/hooks/useSyncEvents'
import { useSyncLocalTextKept } from '@/hooks/useSyncLocalTextKept'
import { useSyncTrigger } from '@/hooks/useSyncTrigger'
import { useTheme } from '@/hooks/useTheme'
import { useTray } from '@/hooks/useTray'
import { useTyping } from '@/hooks/useTyping'
import { useUndoShortcuts } from '@/hooks/useUndoShortcuts'
import { useUpdateCheck } from '@/hooks/useUpdateCheck'
import { useViewChangeAnnouncer } from '@/hooks/useViewChangeAnnouncer'
import { useWelcomeGate } from '@/hooks/useWelcomeGate'
import { unwrap } from '@/lib/app-error'
import { commands, type PeerRef } from '@/lib/bindings'
import { isEditableTarget } from '@/lib/keyboard-config/match'
import { lazyWithPreload } from '@/lib/lazy-with-preload'
import { logger } from '@/lib/logger'
import { openNewPageDialog, SYNC_NOW_EVENT } from '@/lib/overlay-events'
import { shouldReduceMotion } from '@/lib/preferences'
import { waitingForPeerLabel } from '@/lib/sync-waiting-label'
import { cn } from '@/lib/utils'
import { isOverlayOpen } from '@/stores/back-handlers'
import { selectIsPicking, useBlockStore } from '@/stores/blocks'
import { useJournalStore } from '@/stores/journal'
import { useNavigationStore } from '@/stores/navigation'
import { type PeerInfo, type SyncState, useSyncStore } from '@/stores/sync'
import { selectPageStack, useTabsStore } from '@/stores/tabs'
import { newestInView } from '@/stores/undo'
import { useCommandPaletteStore } from '@/stores/useCommandPaletteStore'
import { useInPageFindStore } from '@/stores/useInPageFindStore'
import { useSearchSheetStore } from '@/stores/useSearchSheetStore'

// The overlays loaded apart from the app. Until its chunk has run, an overlay has
// no field, and the keys that follow its shortcut are lost, so the ones a shortcut
// opens for typing are plain imports. The palette, and the search sheet that shows
// it, are too large for the boot path: they load once the app is idle.
const CommandPalette = lazyWithPreload(() =>
  import('@/components/common/CommandPalette').then((m) => ({ default: m.CommandPalette })),
)
const SearchSheet = lazyWithPreload(() =>
  import('@/components/mobile/SearchSheet').then((m) => ({ default: m.SearchSheet })),
)
const WelcomeModal = lazy(() =>
  import('@/components/pages/WelcomeModal').then((m) => ({ default: m.WelcomeModal })),
)
// Mounted once a phone's first line is written (`useWelcomeGate`).
const GestureCoachMark = lazy(() =>
  import('@/components/mobile/GestureCoachMark').then((m) => ({ default: m.GestureCoachMark })),
)
// Keeps `BugReportDialog → bug-report-zip.ts → jszip` off the critical path.
const BugReportDialog = lazy(() =>
  import('@/components/dialogs/BugReportDialog').then((m) => ({ default: m.BugReportDialog })),
)
const ImportQuestions = lazy(() =>
  import('@/components/settings/ImportQuestions').then((m) => ({ default: m.ImportQuestions })),
)
const MeetingDialog = lazy(() =>
  import('@/components/attachments/MeetingDialog').then((m) => ({ default: m.MeetingDialog })),
)

/** Loads the palette's chunks, so that its first open renders without suspending. */
function preloadPalette(): void {
  for (const overlay of [CommandPalette, SearchSheet]) {
    overlay.preload().catch((err: unknown) => {
      logger.warn('App', 'overlay preload failed', undefined, err)
    })
  }
}

/**
 * A phone shows toasts at the bottom, in thumb reach and clear of the header
 * and the search field under it: 0.5rem above the bottom bar, or 1rem above
 * the formatting toolbar while that is pinned on the soft keyboard (the
 * screen's foot is then the keyboard's top), as on a tablet too. One that
 * comes up over the line being written scrolls that line out from under it.
 *
 * While a bottom sheet is open the toasts move to the top, over the header the
 * sheet's scrim already covers: at the bottom they would lie on the sheet's own
 * buttons, where a retry is tapped.
 */
function AppToaster({ isDark }: { isDark: boolean }): ReactElement {
  const phoneLayout = usePhoneLayout()
  const toolbarPinned = usePinnedToolbarShown()
  const bottomSheetOpen = useBottomSheetOpen()
  // The bar for selected blocks stands where a toast would, and is needed again after each change.
  const pickingBlocks = useBlockStore(selectIsPicking)
  const toTop = phoneLayout && (bottomSheetOpen || pickingBlocks)
  const mobile = toTop
    ? { top: 'calc(0.5rem + var(--safe-area-top))', left: '1rem', right: '1rem' }
    : {
        bottom: `calc(max(${toolbarPinned ? '5rem' : '1rem'}, var(--phone-nav-h) + 0.5rem) + var(--safe-area-bottom))`,
        left: '1rem',
        right: '1rem',
      }
  return (
    <Toaster
      position={toTop ? 'top-left' : phoneLayout ? 'bottom-left' : 'bottom-right'}
      // `mobileOffset` applies up to sonner's own 600 px breakpoint, `offset`
      // above it: both, so the placement follows `usePhoneLayout` alone.
      // Wide, they stand above a pinned toolbar and the bar for picked rows (`SelectionBar`).
      {...(phoneLayout
        ? { offset: mobile, mobileOffset: mobile }
        : {
            offset: {
              bottom: toolbarPinned
                ? 'calc(5rem + var(--safe-area-bottom))'
                : 'calc(1.5rem + var(--phone-nav-h))',
            },
          })}
      onShown={uncoverCursor}
      theme={isDark ? 'dark' : 'light'}
      richColors
      closeButton
    />
  )
}

/**
 * The mobile entry point to the nav sidebar.
 *
 * When the sidebar is a Sheet (`usePhoneLayout`) it has NO persistent rail (see
 * `Sidebar`'s mobile branch), so this button is the way in; Ctrl+B remains as a
 * secondary.
 * Gated on the sidebar's own `isMobile`, the predicate the Sheet branch uses,
 * so the affordance can never be absent while the rail is, and can never
 * appear next to the desktop sidebar.
 *
 * Self-gating in its own component rather than an inline `isMobile && …` in
 * App: App is already at its cyclomatic-complexity ceiling, and a render
 * condition is not what that budget is for.
 *
 * Once a device is paired it carries the Sync button's status dot,
 * since that button sits in the closed drawer, and any state but idle as its
 * description, so the dot is never colour alone.
 */
function MobileSidebarTrigger(): ReactElement | null {
  const { isMobile } = useSidebar()
  // The sync subscriptions and the minute clock live in the button, so a
  // desktop window, which renders none, does not re-render every minute.
  return isMobile ? <MobileSidebarTriggerButton /> : null
}

function MobileSidebarTriggerButton(): ReactElement {
  const { t } = useTranslation()
  const syncState = useSyncStore((s) => s.state)
  const syncPeers = useSyncStore((s) => s.peers)
  const syncError = useSyncStore((s) => s.error)
  const waitingFor = useSyncStore((s) => s.waitingFor)
  const now = useMinuteClock()
  const syncStatusId = useId()
  const paired = syncPeers.length > 0
  const syncStatus = paired
    ? syncStateLine(t, syncState, syncError, syncPeers, waitingFor, now)
    : null
  return (
    <>
      <SidebarTrigger
        data-testid="mobile-sidebar-trigger"
        aria-label={t('sidebar.openMenu')}
        aria-haspopup="dialog"
        aria-describedby={syncStatus === null ? undefined : syncStatusId}
        // On touch, `self-start` keeps the 44px target on the first row of a
        // header whose content stacks (a long title above its controls); the
        // header's padding makes that row the whole header when it does not
        // stack. A mouse header has no such padding, so there the trigger
        // centres like the controls beside it. The negative margin puts the
        // icon, not the button, on the header's 16px content edge.
        className="relative -ml-1.5 shrink-0 self-center coarse:-ml-3 coarse:self-start"
      >
        {paired && (
          // On the icon's top-right corner.
          <span
            className={cn(
              'pointer-events-none absolute top-0.5 right-0.5 h-2 w-2 rounded-full coarse:top-2 coarse:right-2',
              syncDotClass(syncState),
            )}
            data-testid="mobile-sync-status-dot"
            data-sync-state={syncState}
            aria-hidden="true"
          />
        )}
      </SidebarTrigger>
      {syncStatus !== null && (
        <span id={syncStatusId} className="sr-only">
          {syncStatus}
        </span>
      )}
    </>
  )
}

/** The words for a sync state the dot alone would carry; none for idle. */
function syncStateLine(
  t: TFunction,
  state: SyncState,
  error: string | null,
  peers: readonly PeerInfo[],
  waitingFor: string | null,
  now: number,
): string | null {
  switch (state) {
    case 'error': {
      return t('sync.failed', { message: error ?? '' })
    }
    case 'syncing': {
      return t('sidebar.syncing')
    }
    case 'offline': {
      return t('sidebar.offline')
    }
    case 'waiting': {
      return waitingFor === null ? null : waitingForPeerLabel(peers, waitingFor, t, now)
    }
    case 'idle': {
      return null
    }
  }
}

/**
 * The App-level search overlays, each mounted once its store's `open` flag is
 * set: the in-page find toolbar (Ctrl+F), the Ctrl+K palette and the phone's
 * search sheet, which `<SearchSheetTrigger />` opens.
 *
 * Mutual exclusion: when the mobile search sheet shows a segment it mounts that
 * segment's body itself, so the matching App-level overlay hides rather than
 * run the matcher / debounced IPC twice. Reading the sheet state here keeps the
 * leaves (`InPageFind`, `CommandPalette`) decoupled from the sheet.
 *
 * Its own component so these subscriptions re-render this leaf, not the shell,
 * and because App sits at its cyclomatic-complexity ceiling.
 */
function SearchOverlays(): ReactElement {
  // The palette the sheet opened is the sheet's until it closes, not this one
  // for the moment between the two.
  const paletteOpen = useCommandPaletteStore((s) => s.open && !s.inSheet)
  const sheetOpen = useSearchSheetStore((s) => s.open)
  const sheetShowsPalette = useSearchSheetStore((s) => s.open && s.mode === 'all-pages')
  useEffect(() => {
    if (typeof requestIdleCallback === 'function') requestIdleCallback(preloadPalette)
    else setTimeout(preloadPalette, 0)
  }, [])
  return (
    <>
      <FindBar variant="overlay" />
      <LazyOverlay
        open={paletteOpen && !sheetShowsPalette}
        name="Command palette"
        nameKey="errorBoundary.section.commandPalette"
      >
        <CommandPalette open={paletteOpen && !sheetShowsPalette} />
      </LazyOverlay>
      <LazyOverlay open={sheetOpen} name="Search sheet" nameKey="errorBoundary.section.searchSheet">
        <SearchSheet />
      </LazyOverlay>
    </>
  )
}

/**
 * The questions an import asks, wherever the user is once it runs. Its own
 * component because App sits at its cyclomatic-complexity ceiling.
 */
function ImportQuestionsHost(): ReactElement | null {
  if (!useHasImported()) return null
  return (
    <FeatureErrorBoundary name="Import" nameKey="data.importTitle">
      <Suspense fallback={null}>
        <ImportQuestions />
      </Suspense>
    </FeatureErrorBoundary>
  )
}

/**
 * Find in page, while its store is open. On desktop it sits in the App header,
 * so it covers nothing; a phone's header has no room for it and Focus mode hides
 * the header, so there it floats below. Each placement mounts its own, and
 * neither while the search sheet shows its own find.
 */
function FindBar({ variant }: { variant: 'header' | 'overlay' }): ReactElement | null {
  const findOpen = useInPageFindStore((s) => s.open)
  const sheetShowsFind = useSearchSheetStore((s) => s.open && s.mode === 'in-page')
  const phoneLayout = usePhoneLayout()
  const focusMode = useFocusMode().on
  const floats = phoneLayout || focusMode
  if (!findOpen || sheetShowsFind || floats !== (variant === 'overlay')) return null
  return (
    <FeatureErrorBoundary name="Find in page" nameKey="errorBoundary.section.findInPage">
      <InPageFind variant={variant} />
    </FeatureErrorBoundary>
  )
}

/**
 * Layout classes for the header's content wrapper (everything right of the
 * hamburger).
 *
 * The journal's controls never stack: they (mode tabs, date stepper,
 * calendar) plus the search trigger are all "always on", and they belong on
 * ONE line on a phone rather than the three rows the stack produced. The
 * fitting is done inside `JournalControls` (a mode menu + a truncating date
 * chip), which grows from no width, so it never pushes the search trigger
 * onto a line of its own. The one line the journal wraps onto is find's.
 *
 * Every other view's items wrap freely, so a title too long for the row
 * pushes the controls onto a second row rather than overflowing the screen.
 *
 * Module-level rather than an inline ternary in `App`: that function sits at
 * the repo's cyclomatic-complexity ceiling, and a layout choice is not what
 * that budget is for (same reasoning as `MobileSidebarTrigger` above).
 */
function headerContentClass(isJournalView: boolean): string {
  return cn(
    '@container flex min-w-0 flex-1 flex-row flex-wrap items-center gap-2',
    // A touch phone's journal has no room between its targets, nor before the first.
    isJournalView && 'max-sm:gap-1 coarse:max-sm:-ml-1 coarse:max-sm:gap-0',
  )
}

/**
 * The top bar. On a phone on its side it goes while a block is typed in, and the text has its
 * height.
 */
function AppHeader({ children }: { children: ReactNode }): ReactElement {
  const isTouch = useIsTouch()
  const phoneLayout = usePhoneLayout()
  const phone = isTouch && phoneLayout
  const short = useIsShortScreen()
  const typing = useTyping('.ProseMirror')
  return (
    <header
      data-slot="app-header"
      hidden={phone && short && typing}
      className={cn(
        'flex min-h-12 shrink-0 items-center gap-2 border-b bg-background px-4 max-md:gap-1',
        // Room for the 44 px touch targets, which end 4 px from the edge with their icons
        // further in; a mouse window has none.
        phone && 'min-h-(--phone-header-h) py-1.5 pr-1',
        // A page's Back stands in the menu button's place.
        'data-has-back:[&>:not(:last-child)]:hidden',
      )}
    >
      {children}
    </header>
  )
}

function App() {
  const { t } = useTranslation()
  // (design-system perf review tier-3 #19) — App subscribes
  // ONLY to the routing / view-shell zustand slices it actually uses:
  //   • `currentView`      — drives view routing, header switch, viewKey,
  //                           and the focus-on-view-change effect.
  //   • `setView`          — forwarded to AppSidebar as `onSelectView`.
  //   • `navigateToPage`   — used by `handlePageSelect`
  //                           and forwarded to ViewDispatcher.
  //   • `pageStack`        — derives `activePage` for both `viewKey` and
  //                           the ViewDispatcher page-editor branch.
  // Everything that the sidebar alone consumed (sync state, peers,
  // last-synced timestamp, space roster, current space id) is subscribed
  // directly inside `AppSidebar` now — the leaf owns the
  // subscription. `goBack` lives inside `ViewDispatcher`, the sole
  // consumer of the back action. `setView` and `navigateToPage` are
  // stable zustand actions, so subscribing here is a zero-rerender cost.
  const currentView = useNavigationStore((s) => s.currentView)
  const setView = useNavigationStore((s) => s.setView)
  const navigateToPage = useTabsStore((s) => s.navigateToPage)
  const openInNewTab = useTabsStore((s) => s.openInNewTab)
  const pageStack = useTabsStore(selectPageStack)
  const headerLabel = useHeaderLabel()
  const { isDark } = useTheme()
  // Apply the editor font-size preference from boot, before Settings mounts.
  useFontSize()
  // Apply the note typeface from boot.
  useNoteFont()
  useAccent()
  // Apply the interface zoom from boot.
  useInterfaceZoom()
  // Apply the user stylesheet from boot, unless its switch is off.
  useCustomCss()
  // Apply the global animation-speed preference app-wide from boot (the Settings
  // Select mounts the same hook for the control). #animation-speed-tuning
  useMotionPreference()
  // Apply the UI-language preference app-wide. `main.tsx` already
  // resolved it before first paint; mounting the hook here is what picks up
  // a change made in ANOTHER window, where no Settings tab is mounted.
  useLanguage()
  // Hand the reminder job its notification words in the shown language.
  useReminderText()
  // Mark misspelt words in the shown language too, where the web view has to be told.
  useSpellCheckLanguage()
  // While the app is not on screen, Android announces the due tasks.
  useAndroidReminders()
  // The tray icon, while closing the window keeps the app running.
  useTray()
  const { syncing, syncAll } = useSyncTrigger()
  const isOnline = useOnlineStatus()
  const phoneLayout = usePhoneLayout()
  const isTouch = useIsTouch()
  const shouldShowMobileChrome = useShouldShowMobileChrome()
  // Shell-level dialog state (the dialogs' open flags + their
  // event listeners) lives in `useAppDialogs`. The dialog JSX stays in
  // this file — the hook only owns the open/closed booleans, the
  // bug-report prefill payload, and the `BUG_REPORT_EVENT` /
  // `CLOSE_ALL_OVERLAYS_EVENT` listeners that drive them.
  const {
    bugReportOpen,
    setBugReportOpen,
    bugReportPrefill,
    quickCaptureOpen,
    quickCaptureOpened,
    setQuickCaptureOpen,
    quickCapturePrefill,
    showNoPeersDialog,
    setShowNoPeersDialog,
    shortcutsOpen,
    setShortcutsOpen,
    newPageOpen,
    setNewPageOpen,
    newPage,
    newMeetingOpen,
    setNewMeetingOpen,
  } = useAppDialogs()
  // First-run gate for the lazy `WelcomeModal`. Read once per
  // session: when onboarding is already done the modal (and its chunk)
  // never mounts; when it isn't, the modal owns its own open/dismiss
  // lifecycle after mount.
  // The gate is STATE now, so Settings → "Show the welcome
  // again" (`resetOnboarding()`) can re-open it mid-session;
  // `welcomeRemountKey` forces the remount that re-runs the modal's own
  // `open` initializer. See `useWelcomeGate`.
  const { show: showWelcome, remountKey: welcomeRemountKey, showGestures } = useWelcomeGate()
  const mainContentRef = useRef<HTMLDivElement | null>(null)
  // The scroll viewport as STATE (alongside the ref) so effects
  // that must re-run when the viewport mounts late (it only attaches
  // after the boot gate resolves) actually re-fire. `useScrollRestore`
  // consumes this; the ref alone never re-runs an effect, which left the
  // very first view without a scroll listener until the first navigation.
  const [mainContentEl, setMainContentEl] = useState<HTMLDivElement | null>(null)

  // The main content scroller is a `ScrollArea`; `mainContentRef` points at
  // the scrollable viewport. We need `id="main-content"` and `tabIndex=-1`
  // on that viewport so the skip link (`href="#main-content"`) and the
  // drag-to-auto-scroll logic in `BlockTree` (which does
  // `document.getElementById('main-content')`) operate on the real scroll
  // container, not a non-scrolling ancestor. A callback ref runs every
  // time the DOM node is attached, which is important because the viewport
  // only mounts after the boot gate resolves.
  const setMainContentViewport = useCallback((el: HTMLDivElement | null) => {
    mainContentRef.current = el
    setMainContentEl(el)
    if (el) {
      el.id = 'main-content'
      el.tabIndex = -1
    }
  }, [])

  // ── (stretch): space-driven side-effects ─────────
  // Resolve-cache preload, cross-space link enforcement
  // And visual identity — all driven by
  // `currentSpaceId` / `availableSpaces` — live in a single hook so
  // App.tsx no longer carries the inline `useEffect` clusters.
  useAppSpaceLifecycle()

  // Single subscriber that announces every `currentView` switch
  // (palette `go-<view>` commands, sidebar clicks, and the `focusSearch`
  // keyboard shortcut all funnel through `setView`) so screen-reader users
  // hear where they landed regardless of which route they used.
  useViewChangeAnnouncer()

  // ── (stretch): mount-only IPC hydration ──────────
  // Boot recovery (orphan-draft flush) runs once at app start, an
  // empty-deps effect with no React state coupling.
  useAppBootRecovery()

  // ── Degraded-boot signal ──────────────────────────────────
  // When the backend's boot op-log replay failed wholesale, the
  // materialized view may be stale. Listen for the `recovery:degraded`
  // event (and backfill via `getRecoveryStatus` on mount, since boot
  // emits before this listener registers) and show a persistent warning
  // banner. No-op outside Tauri / on a healthy boot.
  useRecoveryStatus()

  // ── Name-tie renames ───────────────────────────────────────
  // After a sync, this device renames a newer page it made that shares a
  // name with another page of its space (`Foo (2)`); say so.
  usePageRenameNotices()

  // ── Template values a day or a meeting leaves out ───────────
  useLeftOutNotices()

  // ── Desktop auto-update check (FEAT: updater wire-up) ─────────────
  // Fires at most once per 24 h to ask the Tauri updater plugin whether
  // a new release is available. Surfaces an "update available" sonner
  // toast with Install & restart + Later actions. Mobile is a no-op —
  // Android updates by installing a newer APK from the releases page. Empty-deps;
  // safe to slot adjacent to the other boot hooks.
  useUpdateCheck()

  // The journal left open on today goes to the new today.
  useJournalFollowsToday()

  // ── Android system back button ─────────────────────────────
  // Bridges hardware/gesture back into the in-app priority chain:
  // overlay-close → zoom-out → page-stack/view back → background at root.
  // No-op on desktop and in browser dev (guards on Android + Tauri).
  useAndroidBackButton()

  const activePage = pageStack.at(-1) ?? null

  // ── View key for scroll restore, transition + focus ───────────────
  const viewKey =
    currentView === 'page-editor' && activePage ? `page-editor:${activePage.pageId}` : currentView

  // ── Focus main content when the view or its page changes ──────────
  // Each view can register its preferred primary-focus element (search
  // input, first list item, first block, etc.) via `useRegisterPrimaryFocus`.
  // We defer one rAF so the new view has mounted and registered its ref
  // before we attempt `focus()`; if nothing registered, fall back to the
  // generic main-content container. A sheet or dialog open over the new view
  // keeps the focus.
  const focusRegistry = usePrimaryFocusRegistry()
  const lastView = useRef(currentView)
  useEffect(() => {
    const viewChanged = lastView.current !== currentView
    lastView.current = currentView
    const before = document.activeElement
    // Small delay to let the new view render before moving focus
    const id = requestAnimationFrame(() => {
      if (isOverlayOpen()) return
      // What was pressed in the new view, its editor, or a field opened over it (find in page) has
      // it by now. A button outside it has not: the palette gives its opener the focus as it closes.
      const main = mainContentRef.current
      const focused = document.activeElement
      const taken = focused !== before && isEditableTarget(focused)
      if (focused !== main && (taken || main?.contains(focused))) return
      // The arrow keys go on from tab to tab; after a click that left another view, they are the page's.
      const byPointer = document.documentElement.hasAttribute('data-pointer')
      if (!(byPointer && viewChanged) && focused?.closest('[role="tablist"]')) return
      // The change that brought the view up, a page delete, is the next Ctrl+Z's: a search field
      // would keep that key.
      const undoIsNext = newestInView('undo') !== null
      const focusedPrimary = !undoIsNext && (focusRegistry?.focus() ?? false)
      if (!focusedPrimary) {
        main?.focus({ preventScroll: true, focusVisible: false })
      }
    })
    return () => cancelAnimationFrame(id)
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- viewKey IS the trigger; focusRegistry is a provider-lifetime-stable ref-registry whose focus() reads live state, so omitting it cannot stale
  }, [viewKey])

  // ── Op-level undo/redo shortcuts (Ctrl+Z / Ctrl+Y) ─────────────────
  useUndoShortcuts()

  // ── Sync event listeners (Tauri → store) ───────────────────────────
  useSyncEvents()
  useSyncLocalTextKept()

  // ── Markdown mirror ingests: onto the page's undo stack ────
  useMirrorIngestEvents()

  // ── Deep-link router ─────────────────────────────────────
  // Listens for `deeplink:navigate-to-{block,page}` / `deeplink:open-settings`
  // events emitted by the Rust router and feeds them into the
  // navigation store / settings localStorage key.  Also backfills the
  // launch URL on mount (Linux / Windows deliver the deep-link as a
  // CLI argument BEFORE the React listener registers).  No-op outside
  // Tauri.
  useDeepLinkRouter()
  // Text from another Android app and the shortcuts behind the app's icon;
  // after `useAppDialogs`, whose listener opens Quick Capture.
  useAndroidShareTarget(setQuickCaptureOpen)

  // ── App-level keyboard shortcuts ────────────────
  // All five in-app keydown listeners (journal, global, space,
  // close-overlays, tab) live inside `useAppKeyboardShortcuts`. The
  // OS-level chord (`registerGlobalShortcut`) below stays here
  // because it interacts with Tauri APIs and the local
  // `quickCaptureChord` state.
  useAppKeyboardShortcuts({ t, isTouchPhone: isTouch && phoneLayout })

  // ── register the quick-capture global hotkey ─────────────
  // Chord state, the storage-event re-bind listener, and the SEQUENCED
  // register/unregister IPC chain live in `useQuickCaptureShortcut`
  // (extracted so StrictMode / HMR mount cycles can't interleave
  // the async register/unregister calls and leave the chord dead).
  useQuickCaptureShortcut(setQuickCaptureOpen)

  const handlePageSelect = useCallback(
    (pageId: string, title?: string, blockId?: string) => {
      navigateToPage(pageId, title ?? t('tabs.untitled'), blockId)
    },
    [navigateToPage, t],
  )

  // Sidebar Sync click guard. The hook itself short-circuits on
  // `peers.length === 0` silently (see `useSyncTrigger`) — this
  // wrapper opens a discoverable dialog instead, whose CTA opens the
  // pairing dialog (`NoPeersPairing`).
  //
  // Offline state is intentionally not handled here — the existing
  // `disabled={syncing || !isOnline}` on the button + the offline
  // tooltip already cover that case. This wrapper only fires when the
  // button is enabled (online + not currently syncing), so the only
  // remaining branch is "online but no peers".
  //
  // We swallow `listPeerRefs` failures to a `syncAll()` call: the hook
  // performs the same lookup itself and will surface a proper error
  // toast via its own try/catch, so we don't double-report here.
  const handleSyncClick = useCallback(async () => {
    let peers: PeerRef[]
    try {
      peers = unwrap(await commands.listPeerRefs())
    } catch (err) {
      logger.warn(
        'App',
        'listPeerRefs failed during sidebar sync click; falling through',
        undefined,
        err,
      )
      void syncAll({ userInitiated: true })
      return
    }
    if (peers.length === 0) {
      setShowNoPeersDialog(true)
      return
    }
    // A button press is a question, so it gets an answer. The hook's
    // own 60 s tick calls `syncAll()` with no options and stays silent on
    // success; only this path may raise the "Sync complete" toast.
    void syncAll({ userInitiated: true })
  }, [syncAll, setShowNoPeersDialog])

  useEffect(() => {
    const onSyncNow = () => void handleSyncClick()
    window.addEventListener(SYNC_NOW_EVENT, onSyncNow)
    return () => window.removeEventListener(SYNC_NOW_EVENT, onSyncNow)
  }, [handleSyncClick])

  // ── Scroll position restoration ──────────────────────────────────
  // Pass the viewport ELEMENT (state) so the hook attaches as
  // soon as the boot-gated viewport mounts, not on the first navigation.
  // Each journal mode has a place of its own, and in Day, Week and Month each period.
  const journalKey = useJournalStore((s) => journalPlaceKey(s.mode, s.currentDate))
  const landsOnBlock = useNavigationStore((s) => s.selectedBlockId !== null)
  const landsInJournal = useJournalStore((s) => (s.scrollToDate ?? s.scrollToPanel) !== null)
  useScrollRestore(
    mainContentEl,
    currentView === 'journal' ? journalKey : viewKey,
    landsOnBlock || (currentView === 'journal' && landsInJournal),
  )

  // ── View change fade ─────────────────────────────────────────────
  // Started by hand: one page after another changes no element here, and a `key`
  // on the pane would remount the page editor.
  const viewRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const view = viewRef.current
    if (!view || shouldReduceMotion()) return
    view.classList.remove('view-enter')
    view.getBoundingClientRect() // Without a layout between the two, nothing starts again.
    view.classList.add('view-enter')
  }, [viewKey])

  // The second press of a double click lands in the view its first one opened, where it would tick
  // a task or open a line for writing. The first can be on anything, a menu or the palette too.
  const pressedView = useRef(viewKey)
  useEffect(() => {
    const noteFirstPress = (e: MouseEvent) => {
      if (e.detail === 1) pressedView.current = viewKey
    }
    window.addEventListener('mousedown', noteFirstPress, true)
    window.addEventListener('click', noteFirstPress, true)
    return () => {
      window.removeEventListener('mousedown', noteFirstPress, true)
      window.removeEventListener('click', noteFirstPress, true)
    }
  }, [viewKey])
  const dropPressOnNextView = (e: React.MouseEvent) => {
    if (e.detail > 1 && pressedView.current !== viewKey) {
      e.preventDefault()
      e.stopPropagation()
    }
  }

  return (
    <BootGate>
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-4 focus:left-4 focus:z-50 focus:rounded-md focus:bg-background focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:shadow-(--shadow-overlay) focus-ring-visible"
      >
        {t('accessibility.skipToMain')}
      </a>
      {/*
       * Full-width 2px accent stripe pinned to the top of
       * the viewport. Sits above the sidebar/content so it remains
       * visible regardless of sidebar state. Decorative; identity
       * is announced by the SpaceSwitcher / OS title.
       */}
      <SpaceTopStripe />
      <SidebarProvider>
        <AppSidebar
          currentView={currentView}
          onSelectView={setView}
          syncing={syncing}
          isOnline={isOnline}
          onNewPage={openNewPageDialog}
          setQuickCaptureOpen={setQuickCaptureOpen}
          onSyncClick={handleSyncClick}
        />
        <NoPeersPairing open={showNoPeersDialog} onOpenChange={setShowNoPeersDialog} />
        <SidebarInset>
          <ViewHeaderOutletProvider>
            <FocusModeExit />
            <AppHeader>
              {/* Leads the header row, before the view title, because that
                  is where a navigation-drawer trigger is looked for. Renders
                  nothing on desktop. */}
              <MobileSidebarTrigger />
              <HistoryNavButtons />
              {/* The header's own content wraps below `sm` for the non-journal
                  views (controls drop under a long title). The wrapping is
                  scoped to this wrapper so the hamburger stays on the leading
                  edge of the row instead of becoming a row of its own.
                  See `headerContentClass` for why journal is the exception. */}
              <div className={headerContentClass(currentView === 'journal')}>
                {currentView === 'journal' ? (
                  <>
                    <JournalControls />
                    <HeaderBarSlot className="flex-none gap-0" />
                    {/* The journal's row has no room left, so find takes a
                        line of its own under it. */}
                    <div className="order-last flex basis-full justify-end empty:hidden">
                      <FindBar variant="header" />
                    </div>
                  </>
                ) : (
                  <>
                    <HeaderBarSlot />
                    {/* A phone's bar names the view. Elsewhere the view's
                        `FeaturePageHeader` shows its title in the content, so the
                        bar leaves it out; at every width that h1 is the view's
                        heading, so this stays a plain span (S3, #7040).
                        `max-sm:` block sizing puts the name's optical centre on
                        the 44 px hamburger beside it. */}
                    <span
                      className={cn(
                        'font-medium max-sm:flex max-sm:min-h-(--touch-target) max-sm:items-center peer-not-empty:hidden!',
                        !phoneLayout && 'hidden',
                      )}
                      data-testid="header-label"
                    >
                      {headerLabel}
                    </span>
                    {/* Beside a page's own part find needs this much room, or a line of its own. */}
                    <div className="flex flex-1 justify-end peer-not-empty:flex-none peer-not-empty:empty:hidden @max-[45rem]:peer-not-empty:order-last @max-[45rem]:peer-not-empty:basis-full">
                      <FindBar variant="header" />
                    </div>
                    <GlobalDateControls />
                  </>
                )}
                {/* One search trigger per chrome. A touch tablet without a
                    hardware keyboard gets the sheet trigger (a touch phone has
                    Search in its bottom bar, and the trigger renders nothing);
                    every other session gets the button that opens the same
                    Ctrl+K palette the shortcut does. */}
                {shouldShowMobileChrome ? <SearchSheetTrigger /> : <HeaderSearchButton />}
              </div>
            </AppHeader>
            <StorageFailureBanner />
            {/*
             * TabBar is hoisted out of the page-editor view router
             * case and rendered at shell level so tabs stay visible across
             * every sidebar destination (journal, pages, search, …). The
             * autohide guard on `tabs.length <= 1` and the touch-phone gate
             * live inside the component itself.
             *
             * Boundary so a TabBar render crash degrades to an
             * inline panel instead of bubbling to the root boundary and
             * blanking the entire app (same for every shell-chrome wrap
             * below: QuickAccessBar, the overlays, the dialogs, Toaster).
             */}
            <FeatureErrorBoundary name="Tab bar" nameKey="errorBoundary.section.tabBar">
              <TabBar />
            </FeatureErrorBoundary>
            {/*
             * Part B (#83 recents-only): the MRU recents strip, between the
             * hoisted TabBar above and the ViewHeaderOutletSlot below. It
             * gives way to the tab bar (the chips would repeat the open tabs)
             * and to a touch phone, and returns null with no recents or on
             * Settings.
             */}
            <FeatureErrorBoundary name="Quick access" nameKey="errorBoundary.section.quickAccess">
              <QuickAccessBar />
            </FeatureErrorBoundary>
            {/*
             * The view header sits outside the scroll container, so it stays
             * visible while the view scrolls. A page's title and a touch phone's
             * headers scroll away with the content: there the slot inside the
             * scroller serves instead.
             */}
            <ViewHeaderOutletSlot />
            <ScrollArea
              viewportRef={setMainContentViewport}
              className="flex-1"
              // Re-apply the bottom safe-area inset to the scroll
              // viewport so the last block of a long scroll doesn't sit
              // under the iPhone home indicator / Android gesture bar.
              // `scroll-pb-[env(…)]` extends the scroll end so keyboard
              // scroll-into-view stops short of the inset as well.
              // `--phone-nav-h` keeps both clear of the phone's bottom bar.
              // No ring: the pane is where the focus lands, not a control.
              viewportClassName="p-(--pane-gutter) pr-(--pane-end) focus-visible:outline-none pb-[calc(var(--pane-gutter)+var(--phone-nav-h)+var(--safe-area-bottom))] scroll-pb-[calc(var(--phone-nav-h)+var(--safe-area-bottom))]"
              data-slot="main-content"
            >
              <ViewHeaderOutletSlot insideScroller />
              <ViewToolbarSlot room={currentView === 'journal' || currentView === 'page-editor'} />
              <div
                ref={viewRef}
                className="flex flex-1 min-h-0 flex-col pr-(--side-room)"
                data-testid="view-transition-wrapper"
                onMouseDownCapture={dropPressOnNextView}
                onClickCapture={dropPressOnNextView}
                onDoubleClickCapture={dropPressOnNextView}
              >
                <ViewDispatcher
                  currentView={currentView}
                  activePage={activePage}
                  onPageSelect={handlePageSelect}
                  navigateToPage={navigateToPage}
                />
              </div>
            </ScrollArea>
          </ViewHeaderOutletProvider>
        </SidebarInset>
        <SidePane onClosed={() => mainContentRef.current?.focus({ preventScroll: true })} />
      </SidebarProvider>
      {/* Find, palette and search sheet — mounted at App level so they
          float above every view without each view having to participate. */}
      <SearchOverlays />
      <ImportQuestionsHost />
      {/* The `?` / palette open path lives in `useAppDialogs`: the sheet
          can't open itself while unmounted. */}
      <LazyOverlay
        open={shortcutsOpen}
        name="Keyboard shortcuts"
        nameKey="errorBoundary.section.keyboardShortcuts"
      >
        <KeyboardShortcuts open={shortcutsOpen} onOpenChange={setShortcutsOpen} />
      </LazyOverlay>
      {/* Gate-mounted, so its chunk stays off the boot path; the gate reads
          the onboarding flag once per session. */}
      {showWelcome && (
        <FeatureErrorBoundary name="Welcome" nameKey="errorBoundary.section.welcome">
          <Suspense fallback={null}>
            <WelcomeModal key={welcomeRemountKey} />
          </Suspense>
        </FeatureErrorBoundary>
      )}
      {showGestures && (
        <FeatureErrorBoundary
          name="Gesture coach-mark"
          nameKey="errorBoundary.section.gestureCoachMark"
        >
          <Suspense fallback={null}>
            <GestureCoachMark />
          </Suspense>
        </FeatureErrorBoundary>
      )}
      {/*
       * Top-level BugReportDialog driven by `BUG_REPORT_EVENT`.
       * `initialTitle` / `initialDescription` are conditionally spread so
       * the dialog only sees them once a prefill payload exists, keeping
       * `exactOptionalPropertyTypes` happy.
       *
       * `useAppDialogs` sets the payload with `bugReportOpen`, so it is in
       * place when the dialog mounts.
       */}
      <LazyOverlay open={bugReportOpen} name="Bug report" nameKey="errorBoundary.section.bugReport">
        <BugReportDialog
          open={bugReportOpen}
          onOpenChange={setBugReportOpen}
          {...(bugReportPrefill != null
            ? {
                initialTitle: bugReportPrefill.message,
                initialDescription: bugReportPrefill.stack ?? '',
                integrityReport: bugReportPrefill.integrityReport,
              }
            : {})}
        />
      </LazyOverlay>
      <FeatureErrorBoundary name="Bottom bar" nameKey="errorBoundary.section.bottomBar">
        {/* Keyed by view: a new screen shows it again after a scroll down hid it. */}
        <PhoneNavBar key={viewKey} setQuickCaptureOpen={setQuickCaptureOpen} />
      </FeatureErrorBoundary>
      {/* Quick-capture dialog — driven by the global hotkey
          registered in App's startup effect, the phone's bottom bar, the
          sidebar's row on a tablet, and `agaric://capture` links (#6555).
          Mounted from its first open on: a remount would take the last
          link's text again. */}
      {quickCaptureOpened && (
        <FeatureErrorBoundary name="Quick capture" nameKey="errorBoundary.section.quickCapture">
          <QuickCaptureDialog
            open={quickCaptureOpen}
            onOpenChange={setQuickCaptureOpen}
            prefill={quickCapturePrefill}
          />
        </FeatureErrorBoundary>
      )}
      {/* Asked by `setTodoState` from any view when a repeating task is cancelled. */}
      <RepeatCancelDialog />
      {/* Asked by `renameNested` after a rename; the renamed page may be gone by then. */}
      <NestedRenameDialog />
      {/* The New page dialog (#5637): every new-page entry point opens it
          through `openNewPageDialog`. Keyed by the pre-filled title so that
          asking for another one while it is open starts fresh. */}
      <LazyOverlay open={newPageOpen} name="New page" nameKey="errorBoundary.section.newPage">
        <NewPageDialog
          key={newPage.title}
          open={newPageOpen}
          onOpenChange={setNewPageOpen}
          initialTitle={newPage.title}
          onOpenPage={newPage.newTab ? openInNewTab : handlePageSelect}
        />
      </LazyOverlay>
      {/* The palette's New meeting (#5364): no block to link from, so the
          meeting is linked from its day's journal. */}
      <LazyOverlay
        open={newMeetingOpen}
        name="New meeting"
        nameKey="errorBoundary.section.newMeeting"
      >
        <MeetingDialog
          open={newMeetingOpen}
          onClose={() => setNewMeetingOpen(false)}
          onCreated={(created) => void reloadMeetingLink(created)}
          onOpenPage={handlePageSelect}
        />
      </LazyOverlay>
      {/* #754 — sonner defaults `theme` to 'light', so without the prop
          `richColors` toasts rendered the light palette in dark themes.
          #733 — `isDark` comes from the now-module-level theme store, so
          a Settings theme change reaches the toaster without a reload. */}
      <FeatureErrorBoundary name="Notifications" nameKey="errorBoundary.section.notifications">
        <AppToaster isDark={isDark} />
      </FeatureErrorBoundary>
    </BootGate>
  )
}

export { App }
