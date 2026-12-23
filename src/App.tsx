import type { TFunction } from 'i18next'
import {
  lazy,
  type ReactElement,
  Suspense,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react'
import { useTranslation } from 'react-i18next'

import { reloadMeetingLink } from '@/components/attachments/meeting-link'
import { FeatureErrorBoundary } from '@/components/common/FeatureErrorBoundary'
import { HeaderSearchButton } from '@/components/common/HeaderSearchButton'
import { HistoryNavButtons } from '@/components/common/HistoryNavButtons'
import { StorageFailureBanner } from '@/components/common/StorageFailureBanner'
import { NoPeersPairing } from '@/components/dialogs/NoPeersPairing'
import { RepeatCancelDialog } from '@/components/dialogs/RepeatCancelDialog'
import { usePinnedToolbarShown } from '@/components/FormattingToolbar/pinned-toolbar'
import { ViewToolbarSlot } from '@/components/FormattingToolbar/view-toolbar'
import { GlobalDateControls, JournalControls } from '@/components/JournalPage'
import { AppSidebar, syncDotClass } from '@/components/layout/AppSidebar'
import { QuickAccessBar } from '@/components/layout/QuickAccessBar'
import { SidePane } from '@/components/layout/SidePane'
import { SpaceTopStripe } from '@/components/layout/SpaceTopStripe'
import { TabBar } from '@/components/layout/TabBar'
import {
  HeaderBarSlot,
  ViewHeaderOutletProvider,
  ViewHeaderOutletSlot,
} from '@/components/layout/ViewHeaderOutlet'
import { QuickCaptureFab } from '@/components/mobile/QuickCaptureFab'
import { SearchSheetTrigger } from '@/components/mobile/SearchSheetTrigger'
import { BootGate } from '@/components/pages/BootGate'
import { useHeaderLabel, ViewDispatcher } from '@/components/pages/ViewDispatcher'
import { useHasImported } from '@/components/settings/useImportRunner'
import { ScrollArea } from '@/components/ui/scroll-area'
import { useBottomSheetOpen } from '@/components/ui/sheet'
import { SidebarInset, SidebarProvider, SidebarTrigger, useSidebar } from '@/components/ui/sidebar'
import { Toaster } from '@/components/ui/sonner'
import { useAccent } from '@/hooks/useAccent'
import { useAndroidBackButton } from '@/hooks/useAndroidBackButton'
import { useAndroidShareTarget } from '@/hooks/useAndroidShareTarget'
import { useAppBootRecovery } from '@/hooks/useAppBootRecovery'
import { useAppDialogs } from '@/hooks/useAppDialogs'
import { useAppKeyboardShortcuts } from '@/hooks/useAppKeyboardShortcuts'
import { useAppSpaceLifecycle } from '@/hooks/useAppSpaceLifecycle'
import { useCustomCss } from '@/hooks/useCustomCss'
import { useDeepLinkRouter } from '@/hooks/useDeepLinkRouter'
import { useFontSize } from '@/hooks/useFontSize'
import { useInterfaceZoom } from '@/hooks/useInterfaceZoom'
import { useIsTouch } from '@/hooks/useIsTouch'
import { useLanguage } from '@/hooks/useLanguage'
import { useMinuteClock } from '@/hooks/useMinuteClock'
import { useMirrorIngestEvents } from '@/hooks/useMirrorIngestEvents'
import { useMotionPreference } from '@/hooks/useMotionPreference'
import { useNoteFont } from '@/hooks/useNoteFont'
import { useOnlineStatus } from '@/hooks/useOnlineStatus'
import { usePageRenameNotices } from '@/hooks/usePageRenameNotices'
import { usePhoneLayout } from '@/hooks/usePhoneLayout'
import { usePrimaryFocusRegistry } from '@/hooks/usePrimaryFocus'
import { useQuickCaptureShortcut } from '@/hooks/useQuickCaptureShortcut'
import { useRecoveryStatus } from '@/hooks/useRecoveryStatus'
import { useReminderText } from '@/hooks/useReminderText'
import { useScrollRestore } from '@/hooks/useScrollRestore'
import { useShouldShowMobileChrome } from '@/hooks/useShouldShowMobileChrome'
import { useSyncEvents } from '@/hooks/useSyncEvents'
import { useSyncExportRefused } from '@/hooks/useSyncExportRefused'
import { useSyncLocalTextKept } from '@/hooks/useSyncLocalTextKept'
import { useSyncTrigger } from '@/hooks/useSyncTrigger'
import { useTheme } from '@/hooks/useTheme'
import { useTray } from '@/hooks/useTray'
import { useUndoShortcuts } from '@/hooks/useUndoShortcuts'
import { useUpdateCheck } from '@/hooks/useUpdateCheck'
import { useViewChangeAnnouncer } from '@/hooks/useViewChangeAnnouncer'
import { useWelcomeGate } from '@/hooks/useWelcomeGate'
import { unwrap } from '@/lib/app-error'
import { commands, type PeerRef } from '@/lib/bindings'
import { lazyWithPreload } from '@/lib/lazy-with-preload'
import { logger } from '@/lib/logger'
import { openNewPageDialog, SYNC_NOW_EVENT } from '@/lib/overlay-events'
import { shouldReduceMotion } from '@/lib/preferences'
import { waitingForPeerLabel } from '@/lib/sync-waiting-label'
import { cn } from '@/lib/utils'
import { useNavigationStore, type View } from '@/stores/navigation'
import { type PeerInfo, type SyncState, useSyncStore } from '@/stores/sync'
import { selectPageStack, useTabsStore } from '@/stores/tabs'
import { useCommandPaletteStore } from '@/stores/useCommandPaletteStore'
import { useInPageFindStore } from '@/stores/useInPageFindStore'
import { useSearchSheetStore } from '@/stores/useSearchSheetStore'

// `KeyboardShortcuts` and `WelcomeModal` are top-level overlays mounted
// outside the view dispatcher; the rest of the lazy-loaded view chunks
// And the shared `<ViewFallback>` Suspense skeleton live in
// `./components/ViewDispatcher`.
const KeyboardShortcuts = lazyWithPreload(() =>
  import('@/components/common/KeyboardShortcuts').then((m) => ({ default: m.KeyboardShortcuts })),
)
const WelcomeModal = lazy(() =>
  import('@/components/pages/WelcomeModal').then((m) => ({ default: m.WelcomeModal })),
)
// First-run mobile gesture coach-mark. Lazy + self-gating on
// `useShouldShowMobileChrome()` so the chunk is fetched only on
// mobile/touch sessions; the component reads its own one-time flag.
const GestureCoachMark = lazy(() =>
  import('@/components/mobile/GestureCoachMark').then((m) => ({ default: m.GestureCoachMark })),
)
// PERF (design-system review tier-2 #12): the shell-level dialogs
// below are mounted unconditionally near the bottom of `App` but only
// render content when their `open` boolean flips true. Code-splitting
// them keeps `BugReportDialog → bug-report-zip.ts → jszip` (≈96 KB
// `export-graph` chunk) and the `QuickCaptureDialog` editor surface off
// the critical path until the user actually triggers each one. Each
// component is a named export, so the dynamic-import re-export shape is
// required for `React.lazy`.
const BugReportDialog = lazy(() =>
  import('@/components/dialogs/BugReportDialog').then((m) => ({ default: m.BugReportDialog })),
)
const QuickCaptureDialog = lazyWithPreload(() =>
  import('@/components/dialogs/QuickCaptureDialog').then((m) => ({
    default: m.QuickCaptureDialog,
  })),
)
const NewPageDialog = lazyWithPreload(() =>
  import('@/components/dialogs/NewPageDialog').then((m) => ({ default: m.NewPageDialog })),
)
const ImportQuestions = lazy(() =>
  import('@/components/settings/ImportQuestions').then((m) => ({ default: m.ImportQuestions })),
)
const MeetingDialog = lazy(() =>
  import('@/components/attachments/MeetingDialog').then((m) => ({ default: m.MeetingDialog })),
)
// The three search overlays (`SearchOverlays` below mounts them): the
// in-page find toolbar (Ctrl+F), the Cmd/Ctrl+K command palette, and the
// mobile unified search sheet. The sheet's header trigger
// (`<SearchSheetTrigger />`) is the touch-only entry point; keyboard users
// still go through Ctrl+F / Cmd+K / Ctrl+Shift+F.
const InPageFind = lazyWithPreload(() =>
  import('@/components/query/InPageFind').then((m) => ({ default: m.InPageFind })),
)
const CommandPalette = lazyWithPreload(() =>
  import('@/components/common/CommandPalette').then((m) => ({ default: m.CommandPalette })),
)
const SearchSheet = lazyWithPreload(() =>
  import('@/components/mobile/SearchSheet').then((m) => ({ default: m.SearchSheet })),
)

/**
 * Loads the chunks of the overlays a shortcut opens for typing, so the first
 * open renders without suspending: a key pressed before a held-back overlay
 * has the focus goes to whatever had it.
 */
function preloadTypedOverlays(): void {
  for (const overlay of [
    InPageFind,
    CommandPalette,
    SearchSheet,
    NewPageDialog,
    QuickCaptureDialog,
    KeyboardShortcuts,
  ]) {
    overlay.preload().catch((err: unknown) => {
      logger.warn('App', 'overlay preload failed', undefined, err)
    })
  }
}

/**
 * A phone shows toasts at the bottom, in thumb reach and clear of the header
 * and the search field under it, on the floating capture button's
 * line and ending 0.5rem left of it (1rem from the edge, 3.5rem wide), so a
 * toast costs width instead of height; with the button off screen it takes the
 * full width (`index.css`). With the formatting toolbar pinned on
 * the soft keyboard the button hides and a toast sits 1rem above the toolbar
 * instead: the screen's foot is then the keyboard's top.
 *
 * While a bottom sheet is open the toasts move to the top, over the header the
 * sheet's scrim already covers, full width: at the bottom they would lie on the
 * sheet's own buttons, where a retry is tapped.
 */
function AppToaster({ isDark }: { isDark: boolean }): ReactElement {
  const phoneLayout = usePhoneLayout()
  const toolbarPinned = usePinnedToolbarShown()
  const bottomSheetOpen = useBottomSheetOpen()
  const toTop = phoneLayout && bottomSheetOpen
  const mobile = toTop
    ? { top: 'calc(0.5rem + var(--safe-area-top))', left: '1rem', right: '1rem' }
    : {
        bottom: `calc(${toolbarPinned ? '5rem' : '1rem'} + var(--safe-area-bottom))`,
        left: '1rem',
        right: '5rem',
      }
  return (
    <Toaster
      position={toTop ? 'top-left' : phoneLayout ? 'bottom-left' : 'bottom-right'}
      // `mobileOffset` applies up to sonner's own 600 px breakpoint, `offset`
      // above it: both, so the placement follows `usePhoneLayout` alone.
      {...(phoneLayout ? { offset: mobile, mobileOffset: mobile } : {})}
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
 * The App-level search overlays, each mounted only while its store's `open`
 * flag is set — the `KeyboardShortcuts` gate. All three render nothing
 * while closed, so mounting them at boot fetched and evaluated their chunks on
 * the boot path. They load on the first idle period instead, so the first
 * Cmd+K or sheet tap does not wait on the chunk.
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
  const paletteOpen = useCommandPaletteStore((s) => s.open)
  const sheetSegment = useSearchSheetStore((s) => (s.open ? s.mode : null))
  useEffect(() => {
    if (typeof requestIdleCallback === 'function') requestIdleCallback(preloadTypedOverlays)
    else setTimeout(preloadTypedOverlays, 0)
  }, [])
  return (
    <>
      <FindBar variant="overlay" />
      {paletteOpen && sheetSegment !== 'all-pages' && (
        <FeatureErrorBoundary name="Command palette" nameKey="errorBoundary.section.commandPalette">
          <Suspense fallback={null}>
            <CommandPalette />
          </Suspense>
        </FeatureErrorBoundary>
      )}
      {sheetSegment !== null && (
        <FeatureErrorBoundary name="Search sheet" nameKey="errorBoundary.section.searchSheet">
          <Suspense fallback={null}>
            <SearchSheet />
          </Suspense>
        </FeatureErrorBoundary>
      )}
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
 * so it covers nothing; a phone's header has no room for it, so there it floats
 * below. Each placement mounts its own, and neither while the search sheet
 * shows its own find.
 */
function FindBar({ variant }: { variant: 'header' | 'overlay' }): ReactElement | null {
  const findOpen = useInPageFindStore((s) => s.open)
  const sheetShowsFind = useSearchSheetStore((s) => s.open && s.mode === 'in-page')
  const phoneLayout = usePhoneLayout()
  if (!findOpen || sheetShowsFind || phoneLayout !== (variant === 'overlay')) return null
  return (
    <FeatureErrorBoundary name="Find in page" nameKey="errorBoundary.section.findInPage">
      <Suspense fallback={null}>
        <InPageFind variant={variant} />
      </Suspense>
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
    'flex min-w-0 flex-1 flex-row flex-wrap items-center gap-2',
    isJournalView && 'max-sm:gap-1',
  )
}

/**
 * Whether the scroll keeps room at its foot for `QuickCaptureFab`. Settings has
 * no button, and Graph's canvas fills the viewport and runs under it, its zoom
 * controls on the far side. Module-level for `App`'s complexity budget.
 */
function keepsCaptureRoom(view: View): boolean {
  return view !== 'graph' && view !== 'settings'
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
    setBugReportPrefill,
    quickCaptureOpen,
    quickCaptureOpened,
    setQuickCaptureOpen,
    quickCapturePrefill,
    setQuickCapturePrefill,
    showNoPeersDialog,
    setShowNoPeersDialog,
    shortcutsOpen,
    setShortcutsOpen,
    newPage,
    setNewPage,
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
  const { show: showWelcome, remountKey: welcomeRemountKey } = useWelcomeGate()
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

  // ── Desktop auto-update check (FEAT: updater wire-up) ─────────────
  // Fires at most once per 24 h to ask the Tauri updater plugin whether
  // a new release is available. Surfaces an "update available" sonner
  // toast with Install & restart + Later actions. Mobile is a no-op —
  // Android updates by installing a newer APK from the releases page. Empty-deps;
  // safe to slot adjacent to the other boot hooks.
  useUpdateCheck()

  // ── Android system back button ─────────────────────────────
  // Bridges hardware/gesture back into the in-app priority chain:
  // overlay-close → zoom-out → page-stack/view back → background at root.
  // No-op on desktop and in browser dev (guards on Android + Tauri).
  useAndroidBackButton()

  // ── Focus main content when view changes ──────────────────────────
  // Each view can register its preferred primary-focus element (search
  // input, first list item, first block, etc.) via `useRegisterPrimaryFocus`.
  // We defer one rAF so the new view has mounted and registered its ref
  // before we attempt `focus()`; if nothing registered, fall back to the
  // generic main-content container.
  const focusRegistry = usePrimaryFocusRegistry()
  useEffect(() => {
    // Small delay to let the new view render before moving focus
    const id = requestAnimationFrame(() => {
      const focusedPrimary = focusRegistry?.focus() ?? false
      if (!focusedPrimary) {
        mainContentRef.current?.focus({ preventScroll: true, focusVisible: false })
      }
    })
    return () => cancelAnimationFrame(id)
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- currentView IS the trigger; focusRegistry is a provider-lifetime-stable ref-registry whose focus() reads live state, so omitting it cannot stale
  }, [currentView])

  // ── Op-level undo/redo shortcuts (Ctrl+Z / Ctrl+Y) ─────────────────
  useUndoShortcuts()

  // ── Sync event listeners (Tauri → store) ───────────────────────────
  useSyncEvents()
  useSyncExportRefused()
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

  const activePage = pageStack.at(-1) ?? null

  // ── View key for scroll restore + transition ──────────────────────
  const viewKey =
    currentView === 'page-editor' && activePage ? `page-editor:${activePage.pageId}` : currentView

  // ── Scroll position restoration ──────────────────────────────────
  // Pass the viewport ELEMENT (state) so the hook attaches as
  // soon as the boot-gated viewport mounts, not on the first navigation.
  useScrollRestore(mainContentEl, viewKey)

  // ── View transition fade ─────────────────────────────────────────
  // The pane hides synchronously when the view key changes and fades back in
  // via CSS once the new view has had a beat to load.
  //
  // `fadeVisible` is DERIVED from which view key has been faded in, never held
  // as its own boolean. The boolean version re-armed the fade-in from
  // `useEffect(…, [fadeVisible])`, and an effect only sees values React
  // COMMITS: when a second view change coalesced with the pending
  // `setFadeVisible(true)`, the committed value went `false → false`, the
  // effect was skipped, no timer was re-armed, and the pane stayed `opacity-0`
  // until the next navigation — a blank app under a correct header and
  // sidebar. Keying on `viewKey` removes the class rather than narrowing the
  // window, since the deps provably change on every switch however React
  // batches. Computing it during render keeps the hide in the same commit as
  // the view change.
  //
  // Keying on the view has two consequences that the boolean did not have.
  // Both are deliberate and both are pinned in `viewTransition.test.tsx`:
  //
  //  1. The beat is measured from the LAST switch, not the first. The effect
  //     clears and re-arms whenever `viewKey` changes, so clicking through
  //     views faster than 150ms keeps the pane blank until the user pauses.
  //     That is the intent: the view that ends up on screen is the
  //     one that gets its load beat. The boolean armed a single timer on the
  //     first switch and then revealed whichever view happened to be current
  //     when it fired, typically one that had had far less than 150ms.
  //  2. Re-entering a view inside its own fade window (A → B → A) skips the
  //     hide: B's timer never fired, so `visibleKey` is still A and
  //     `fadeVisible` is true on the return render. Note this is NOT
  //     "the DOM still holds A" — `ViewDispatcher` switches on `currentView`,
  //     so A is genuinely unmounted and remounted, and views that load into
  //     local state (TagList, PageBrowser, TrashView) re-fetch and can show a
  //     skeleton frame. We take that over 150ms more blankness: the pane is
  //     already `opacity-0` at that instant so nothing is flashed away, A has
  //     already earned one beat, and this is what BOUNDS (1) — an oscillating
  //     user always has a view that comes back at once instead of a pane that
  //     stays blank for as long as they keep clicking.
  //
  // With motion off there is no fade for content to land in the middle of, so
  // the pane shows at once instead of standing blank for the beat. The effect
  // still records the key, so turning motion back on cannot strand a hidden pane.
  const [visibleKey, setVisibleKey] = useState(viewKey)
  const fadeVisible = visibleKey === viewKey || shouldReduceMotion()

  useEffect(() => {
    if (visibleKey === viewKey) return undefined
    // Delay fade-in by 150ms to allow page content to load from SQLite
    // before the opacity transition begins, preventing CLS from skeleton
    // placeholders being replaced by actual content mid-fade.
    const id = setTimeout(() => {
      setVisibleKey(viewKey)
    }, 150)
    return () => clearTimeout(id)
  }, [viewKey, visibleKey])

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
          onSyncClick={handleSyncClick}
        />
        <NoPeersPairing open={showNoPeersDialog} onOpenChange={setShowNoPeersDialog} />
        <SidebarInset>
          <ViewHeaderOutletProvider>
            <header
              className={cn(
                'flex min-h-12 shrink-0 items-center gap-2 border-b bg-background px-4 max-md:gap-1',
                // Room for the 44 px touch targets; a mouse window has none.
                isTouch && phoneLayout && 'min-h-(--phone-header-h) py-1.5',
                // A view that names itself in the bar brings its own Back.
                'has-[[data-slot=header-bar]:not(:empty)]:[&>:not(:last-child)]:hidden',
              )}
            >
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
                    {/* The journal's row has no room left, so find takes a
                        line of its own under it. */}
                    <div className="order-last flex basis-full justify-end empty:hidden">
                      <FindBar variant="header" />
                    </div>
                  </>
                ) : (
                  <>
                    <HeaderBarSlot />
                    {/* A phone's bar names the view. From `md` up the view's
                        `FeaturePageHeader` shows its title in the content, so the
                        bar leaves it out; at every width that h1 is the view's
                        heading, so this stays a plain span (S3, #7040).
                        `max-sm:` block sizing puts the name's optical centre on
                        the 44 px hamburger beside it. */}
                    <span
                      className="font-medium md:hidden max-sm:flex max-sm:min-h-(--touch-target) max-sm:items-center peer-not-empty:hidden!"
                      data-testid="header-label"
                    >
                      {headerLabel}
                    </span>
                    <div className="flex flex-1 justify-end peer-not-empty:flex-none">
                      <FindBar variant="header" />
                    </div>
                    <GlobalDateControls />
                  </>
                )}
                {/* One search trigger per chrome. Mobile chrome — touch phone OR
                    (touch tablet AND no hardware keyboard), per
                    `useShouldShowMobileChrome()` — gets the sheet trigger;
                    every other session gets the button that opens the same
                    Ctrl+K palette the shortcut does. */}
                {shouldShowMobileChrome ? <SearchSheetTrigger /> : <HeaderSearchButton />}
              </div>
            </header>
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
             * visible while the view scrolls. A touch phone cannot spare that
             * height: there the slot inside the scroller serves instead, and
             * the header scrolls away with the content.
             */}
            {/* The hairline is the header's own (each is a centred column), so it runs
                the column's width, not the window's. */}
            <ViewHeaderOutletSlot className="pl-(--pane-gutter) pr-[calc(var(--pane-gutter)+var(--side-room))] pt-3 [&>*]:border-b [&>*]:border-border/40 [&>*]:pb-2" />
            <ScrollArea
              viewportRef={setMainContentViewport}
              className="flex-1"
              // Re-apply the bottom safe-area inset to the scroll
              // viewport so the last block of a long scroll doesn't sit
              // under the iPhone home indicator / Android gesture bar.
              // `scroll-pb-[env(…)]` extends the scroll end so keyboard
              // scroll-into-view stops short of the inset as well.
              // Where `QuickCaptureFab` shows, `--fab-clearance` keeps the last
              // control clear of it, except where `keepsCaptureRoom` says not.
              viewportClassName={cn(
                'p-(--pane-gutter) focus-ring-visible pb-[calc(var(--pane-gutter)+var(--safe-area-bottom))] scroll-pb-[var(--safe-area-bottom)]',
                shouldShowMobileChrome &&
                  keepsCaptureRoom(currentView) &&
                  'pb-[calc(var(--fab-clearance)+var(--safe-area-bottom))]',
              )}
              data-slot="main-content"
            >
              {/* The negative margins cancel the viewport's padding so the
                  header spans the pane as it does on desktop. A header holding
                  the view's search field (`data-sticky-search`) keeps it at the
                  top; sticky offsets count from inside that padding, hence the
                  negative `top`. */}
              <ViewHeaderOutletSlot
                insideScroller
                className="-mx-(--pane-gutter) -mt-(--pane-gutter) mb-4 border-b border-border/40 px-(--pane-gutter) py-3 space-y-2 has-[[data-sticky-search]]:sticky has-[[data-sticky-search]]:-top-(--pane-gutter) has-[[data-sticky-search]]:z-10"
              />
              <ViewToolbarSlot room={currentView === 'journal' || currentView === 'page-editor'} />
              <div
                className={cn(
                  'flex flex-1 min-h-0 flex-col pr-(--side-room)',
                  fadeVisible
                    ? 'opacity-100 transition-opacity duration-normal ease-smooth'
                    : 'opacity-0',
                )}
                data-testid="view-transition-wrapper"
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
      {/* #754 — both overlays are gate-mounted so their lazy chunks stay
          off the boot path. The `?` / palette open path lives in
          `useAppDialogs` (the sheet can't open itself while unmounted);
          the welcome gate reads the onboarding flag once per session. */}
      {shortcutsOpen && (
        <FeatureErrorBoundary
          name="Keyboard shortcuts"
          nameKey="errorBoundary.section.keyboardShortcuts"
        >
          <Suspense fallback={null}>
            <KeyboardShortcuts open={shortcutsOpen} onOpenChange={setShortcutsOpen} />
          </Suspense>
        </FeatureErrorBoundary>
      )}
      {showWelcome && (
        <FeatureErrorBoundary name="Welcome" nameKey="errorBoundary.section.welcome">
          <Suspense fallback={null}>
            <WelcomeModal key={welcomeRemountKey} />
          </Suspense>
        </FeatureErrorBoundary>
      )}
      {/* #1422 — first-run mobile gesture coach-mark. Gated at the JSX
          level on BOTH `!showWelcome` (so the two first-run overlays never
          stack on a brand-new install — welcome shows first, the coach-mark
          only once it's dismissed) AND `shouldShowMobileChrome` (so the
          lazy chunk is fetched ONLY on mobile/touch sessions — without this
          gate every desktop session that has finished onboarding would mount
          the component and pull the chunk over the wire just to render null).
          The component still self-gates on `useShouldShowMobileChrome()` and
          its own one-time localStorage flag as defense-in-depth. */}
      {!showWelcome && shouldShowMobileChrome && (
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
       * PERF (design-system review tier-2 #12): gated on `bugReportOpen`
       * and wrapped in `<Suspense fallback={null}>` so the jszip-heavy
       * `export-graph` chunk only loads when the user actually opens the
       * dialog. `useAppDialogs` sets the prefill payload *before*
       * flipping `bugReportOpen=true`, so by the time the gate evaluates
       * truthy the prefill is already in place.
       */}
      {bugReportOpen && (
        <FeatureErrorBoundary name="Bug report" nameKey="errorBoundary.section.bugReport">
          <Suspense fallback={null}>
            <BugReportDialog
              open={bugReportOpen}
              onOpenChange={(open) => {
                setBugReportOpen(open)
                if (!open) setBugReportPrefill(null)
              }}
              {...(bugReportPrefill != null
                ? {
                    initialTitle: bugReportPrefill.message,
                    initialDescription: bugReportPrefill.stack ?? '',
                    integrityReport: bugReportPrefill.integrityReport,
                  }
                : {})}
            />
          </Suspense>
        </FeatureErrorBoundary>
      )}
      {/* #920: mobile/touch entry point for quick-capture. The OS chord
          (`useQuickCaptureShortcut`) is a no-op on phones, so this FAB is
          the only reachable way to open the dialog there. Reuses the same
          `setQuickCaptureOpen` setter; self-gates on
          `useShouldShowMobileChrome()` and renders nothing on desktop. */}
      <FeatureErrorBoundary
        name="Quick capture button"
        nameKey="errorBoundary.section.quickCaptureButton"
      >
        {/* Keyed by view: a new screen shows it again after a scroll down hid it. */}
        <QuickCaptureFab key={viewKey} setQuickCaptureOpen={setQuickCaptureOpen} />
      </FeatureErrorBoundary>
      {/* Quick-capture dialog — driven by the global hotkey
          registered in App's startup effect, the floating button, and
          `agaric://capture` links (#6555). Lazy-loaded on its first open, so
          the editor surface stays off the critical path until the chord
          fires, and mounted from then on: it holds the unsaved text. */}
      {quickCaptureOpened && (
        <FeatureErrorBoundary name="Quick capture" nameKey="errorBoundary.section.quickCapture">
          <Suspense fallback={null}>
            <QuickCaptureDialog
              open={quickCaptureOpen}
              onOpenChange={(open) => {
                setQuickCaptureOpen(open)
                if (!open) setQuickCapturePrefill(null)
              }}
              prefill={quickCapturePrefill}
            />
          </Suspense>
        </FeatureErrorBoundary>
      )}
      {/* Asked by `setTodoState` from any view when a repeating task is cancelled. */}
      <RepeatCancelDialog />
      {/* The New page dialog (#5637): every new-page entry point opens it
          through `openNewPageDialog`. Keyed by the pre-filled title so a
          second open with another title starts fresh. */}
      {newPage !== null && (
        <FeatureErrorBoundary name="New page" nameKey="errorBoundary.section.newPage">
          <Suspense fallback={null}>
            <NewPageDialog
              key={newPage.title}
              open
              onOpenChange={(open) => {
                if (!open) setNewPage(null)
              }}
              initialTitle={newPage.title}
              onOpenPage={newPage.newTab ? openInNewTab : handlePageSelect}
            />
          </Suspense>
        </FeatureErrorBoundary>
      )}
      {/* The palette's New meeting (#5364): no block to link from, so the
          meeting is linked from its day's journal. */}
      {newMeetingOpen && (
        <FeatureErrorBoundary name="New meeting" nameKey="errorBoundary.section.newMeeting">
          <Suspense fallback={null}>
            <MeetingDialog
              onClose={() => setNewMeetingOpen(false)}
              onCreated={(created) => void reloadMeetingLink(created)}
            />
          </Suspense>
        </FeatureErrorBoundary>
      )}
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
