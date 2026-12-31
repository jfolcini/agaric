/**
 * Palette command registry.
 *
 * Extracted from `CommandPalette.tsx`'s in-component `useMemo` so the
 * registry is reachable from outside the palette body. The
 * "run last command" global shortcut (`runLastCommand`, `Cmd+.`)
 * needs to execute a command by id without first mounting the
 * palette dialog; this module is that bridge.
 *
 * Each command keeps a single `run(ctx)` closure rather than a flat
 * action so the same spec works from both surfaces:
 *
 *   - From inside the palette: `onClose` closes the open dialog;
 *     `onEscalate` seeds `pendingViewQuery` and flips to the
 *     find-in-files view.
 *   - From outside the palette (global shortcut): `onClose` is a
 *     no-op; `onEscalate` does the same nav-store handoff (`open$`
 *     was never called, so there's nothing to close).
 *
 */

import {
  Activity,
  ArrowLeft,
  ArrowRight,
  ArrowRightLeft,
  Bookmark,
  BookmarkX,
  Calendar,
  CalendarCheck,
  CalendarDays,
  CalendarRange,
  CheckSquare,
  Clock,
  Download,
  FileDown,
  FilePlus2,
  FileSearch,
  FileText,
  Focus,
  FolderInput,
  Funnel,
  Import,
  Keyboard,
  LayoutTemplate,
  Link,
  Link2,
  List,
  ListChevronsDownUp,
  ListChevronsUpDown,
  type LucideIcon,
  Network,
  PanelLeftIcon,
  PenLine,
  Power,
  Printer,
  RefreshCw,
  RotateCcw,
  Rows3,
  ScrollText,
  Settings as SettingsIcon,
  Settings2,
  Smile,
  SunMoon,
  Tag as TagIcon,
  TextCursorInput,
  Trash2,
  Users,
  Volume2,
  VolumeX,
} from 'lucide-react'
import { flushSync } from 'react-dom'

import { goToToday } from '@/hooks/go-to-today'
import { readOpenPageAloud } from '@/hooks/useReadAloud'
import { setPageBookmarked } from '@/hooks/useStarredPages'
import { cycleThemePreference } from '@/hooks/useTheme'
import { writeText } from '@/lib/clipboard'
import { pageMarkdownForCopy } from '@/lib/export-graph'
import { t } from '@/lib/i18n'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import {
  type PageAction,
  requestPageAction,
  openNewMeetingDialog,
  openNewPageDialog,
  openQuickCapture,
  SHOW_SHORTCUTS_EVENT,
  SYNC_NOW_EVENT,
  TOGGLE_PAGE_MODE_EVENT,
  TOGGLE_FOCUS_MODE_EVENT,
  TOGGLE_SIDEBAR_EVENT,
} from '@/lib/overlay-events'
import { isAndroid, isMobilePlatform } from '@/lib/platform'
import { quitApp } from '@/lib/platform/window'
import { acceleratorToKeys, loadQuickCaptureShortcut } from '@/lib/quick-capture-shortcut'
import { SETTINGS_INDEX, SETTINGS_TAB_LABEL_KEYS, type SettingEntry } from '@/lib/settings-index'
import { stopReading } from '@/lib/speech/read-aloud'
import { useJournalStore } from '@/stores/journal'
import { useNavigationStore } from '@/stores/navigation'
import { navigateBack, navigateForward } from '@/stores/navigation-history'
import { pageOnScreen } from '@/stores/page-on-screen'
import { showPageInGraph } from '@/stores/show-page-in-graph'
import { useSpaceStore } from '@/stores/space'
import { selectPageStack, useTabsStore } from '@/stores/tabs'
import { useCommandPaletteStore } from '@/stores/useCommandPaletteStore'
import type { SettingsTab } from '@/types/settings-tab'

/** `setting` is a row of Settings, offered only for text that finds it (`searchSettings`). */
export type PaletteCommandCategory = 'navigate' | 'action' | 'setting'

export interface PaletteCommandContext {
  /** Close the open palette. Pass a no-op when running from outside the palette. */
  onClose: () => void
  /** Escalate to the find-in-files view seeded with the given query. */
  onEscalate: (q: string) => void
}

export interface PaletteCommandSpec {
  /** Stable id used as cmdk `value`, recent-commands key, and lookup key. */
  id: string
  /** i18n key — the palette resolves this via `t()` before rendering. */
  labelKey: string
  /** The `{{name}}` in the label. */
  labelName?: () => string
  /** i18n key of everyday words that find the command, separated by spaces. Never shown. */
  keywordsKey?: string
  category: PaletteCommandCategory
  /** Lucide glyph rendered as the leading row icon. */
  icon: LucideIcon
  /** Optional `keyboard-config/catalog.ts` id surfaced as an inline chord chip. */
  shortcutId?: string
  /** Keys the system holds for it, which the catalog has not. */
  keys?: () => string
  /** The section or the row of Settings it opens. */
  setting?: SettingEntry
  /** Side-effect for the command. Receives a context so the same spec works in/outside the palette. */
  run: (ctx: PaletteCommandContext) => void
  /**
   * Offered only where *Read aloud* can speak (`speech`), only while it reads (`reading`), or only
   * where there is a keyboard (`keyboard`, `useKeyboardHints`) or an agent can reach the app
   * (`desktop`), or only online with no sync running (`canSync`), or only while the page on screen
   * has a bookmark or lacks one.
   */
  requires?:
    | 'speech'
    | 'reading'
    | 'keyboard'
    | 'desktop'
    | 'notPhone'
    | 'canSync'
    | 'pageWithBookmark'
    | 'pageWithoutBookmark'
}

function openSettingsSection(tab: SettingsTab): void {
  const navigation = useNavigationStore.getState()
  navigation.setPendingSettingsTab(tab)
  navigation.setView('settings')
}

/** Offered only on a page, but "run last command" can run it anywhere. */
function bookmarkPageOnScreen(starred: boolean): void {
  const page = pageOnScreen()
  if (page === undefined) notify.error(t('palette.noPageToBookmark'))
  else setPageBookmarked(page.pageId, starred)
}

// The `go-<view>` entries mirror every `NAV_ITEMS` destination
// (`nav-items.ts`) EXCEPT `search`: `search-everywhere` below already routes
// to the search view (with the added value of seeding the escalation query),
// so a second plain `go-search` would just be a same-destination duplicate
// with a different label. `go-agenda` is the sidebar's Agenda row, a Journal
// mode, as are `go-week`, `go-month` and `go-stream`.
export const PALETTE_COMMANDS: readonly PaletteCommandSpec[] = [
  {
    id: 'go-journal',
    labelKey: 'palette.cmdGoJournal',
    category: 'navigate',
    icon: Calendar,
    run: ({ onClose }) => {
      // The Agenda has its own command, so this one opens a dated mode, as the sidebar row does.
      const journal = useJournalStore.getState()
      if (journal.mode === 'agenda') journal.setMode('daily')
      useNavigationStore.getState().setView('journal')
      onClose()
    },
  },
  {
    id: 'go-agenda',
    labelKey: 'palette.cmdGoAgenda',
    category: 'navigate',
    icon: CheckSquare,
    shortcutId: 'journalAgenda',
    run: ({ onClose }) => {
      useJournalStore.getState().setMode('agenda')
      useNavigationStore.getState().setView('journal')
      onClose()
    },
  },
  {
    id: 'go-week',
    labelKey: 'palette.cmdGoWeek',
    category: 'navigate',
    icon: CalendarDays,
    shortcutId: 'journalWeek',
    run: ({ onClose }) => {
      useJournalStore.getState().openMode('weekly')
      useNavigationStore.getState().setView('journal')
      onClose()
    },
  },
  {
    id: 'go-month',
    labelKey: 'palette.cmdGoMonth',
    keywordsKey: 'palette.keywords.month',
    category: 'navigate',
    icon: CalendarRange,
    shortcutId: 'journalMonth',
    run: ({ onClose }) => {
      useJournalStore.getState().setMode('monthly')
      useNavigationStore.getState().setView('journal')
      onClose()
    },
  },
  {
    id: 'go-stream',
    labelKey: 'palette.cmdGoStream',
    category: 'navigate',
    icon: ScrollText,
    shortcutId: 'journalStream',
    run: ({ onClose }) => {
      useJournalStore.getState().setMode('stream')
      useNavigationStore.getState().setView('journal')
      onClose()
    },
  },
  {
    id: 'go-pages',
    labelKey: 'palette.cmdGoPages',
    category: 'navigate',
    icon: FileText,
    run: ({ onClose }) => {
      useNavigationStore.getState().setView('pages')
      onClose()
    },
  },
  {
    id: 'go-tags',
    labelKey: 'palette.cmdGoTags',
    category: 'navigate',
    icon: TagIcon,
    run: ({ onClose }) => {
      useNavigationStore.getState().setView('tags')
      onClose()
    },
  },
  {
    id: 'go-graph',
    labelKey: 'palette.cmdGoGraph',
    category: 'navigate',
    icon: Network,
    run: ({ onClose }) => {
      useNavigationStore.getState().setView('graph')
      onClose()
    },
  },
  {
    id: 'show-page-in-graph',
    labelKey: 'palette.cmdShowPageInGraph',
    category: 'navigate',
    icon: Network,
    shortcutId: 'showPageInGraph',
    run: ({ onClose }) => {
      onClose()
      showPageInGraph()
    },
  },
  {
    id: 'go-templates',
    labelKey: 'palette.cmdGoTemplates',
    category: 'navigate',
    icon: LayoutTemplate,
    run: ({ onClose }) => {
      useNavigationStore.getState().setView('templates')
      onClose()
    },
  },
  {
    id: 'go-query',
    labelKey: 'palette.cmdGoQuery',
    category: 'navigate',
    icon: Funnel,
    run: ({ onClose }) => {
      useNavigationStore.getState().setView('query')
      onClose()
    },
  },
  {
    id: 'go-history',
    labelKey: 'palette.cmdGoHistory',
    keywordsKey: 'palette.keywords.history',
    category: 'navigate',
    icon: Clock,
    run: ({ onClose }) => {
      useNavigationStore.getState().setView('history')
      onClose()
    },
  },
  {
    id: 'go-trash',
    labelKey: 'palette.cmdGoTrash',
    keywordsKey: 'palette.keywords.trash',
    category: 'navigate',
    icon: Trash2,
    run: ({ onClose }) => {
      useNavigationStore.getState().setView('trash')
      onClose()
    },
  },
  {
    id: 'go-settings',
    labelKey: 'palette.cmdGoSettings',
    shortcutId: 'openSettings',
    category: 'navigate',
    icon: SettingsIcon,
    run: ({ onClose }) => {
      useNavigationStore.getState().setView('settings')
      onClose()
    },
  },
  {
    id: 'navigate-back',
    labelKey: 'palette.cmdNavigateBack',
    category: 'navigate',
    icon: ArrowLeft,
    shortcutId: 'navigateBack',
    run: ({ onClose }) => {
      onClose()
      navigateBack()
    },
  },
  {
    id: 'navigate-forward',
    labelKey: 'palette.cmdNavigateForward',
    category: 'navigate',
    icon: ArrowRight,
    shortcutId: 'navigateForward',
    run: ({ onClose }) => {
      onClose()
      navigateForward()
    },
  },
  {
    id: 'reopen-closed-tab',
    labelKey: 'palette.cmdReopenClosedTab',
    category: 'navigate',
    icon: RotateCcw,
    shortcutId: 'reopenClosedTab',
    run: ({ onClose }) => {
      onClose()
      useTabsStore.getState().reopenClosedTab()
    },
  },
  {
    id: 'search-everywhere',
    labelKey: 'palette.cmdSearchEverywhere',
    category: 'action',
    icon: FileSearch,
    // `focusSearch` is the find-in-files chord
    // (Ctrl+Shift+F by default). This command produces the same
    // outcome from the palette.
    shortcutId: 'focusSearch',
    run: ({ onEscalate }) => {
      // Escalate with an empty seed — SearchPanel mounts with its
      // input ready for the user to type, same as Ctrl+Shift+F.
      onEscalate('')
    },
  },
  {
    id: 'create-new-page',
    labelKey: 'palette.cmdCreateNewPage',
    category: 'action',
    icon: FilePlus2,
    // Same as the `createNewPage` chord (`tryCreateNewPage`): open the New
    // page dialog.
    shortcutId: 'createNewPage',
    run: ({ onClose }) => {
      // *Repeat last command* runs it with the palette closed, for this tab.
      const { open, newTab } = useCommandPaletteStore.getState()
      onClose()
      openNewPageDialog('', { newTab: open && newTab })
    },
  },
  {
    id: 'quick-capture',
    labelKey: 'quickCapture.openButton',
    category: 'action',
    icon: PenLine,
    keys: () => (isMobilePlatform() ? '' : acceleratorToKeys(loadQuickCaptureShortcut())),
    run: ({ onClose }) => {
      onClose()
      openQuickCapture('')
    },
  },
  {
    id: 'new-meeting',
    labelKey: 'palette.cmdNewMeeting',
    category: 'action',
    icon: Users,
    run: ({ onClose }) => {
      onClose()
      openNewMeetingDialog()
    },
  },
  {
    id: 'quit',
    labelKey: 'palette.cmdQuit',
    category: 'action',
    icon: Power,
    shortcutId: 'quitApp',
    requires: 'desktop',
    run: ({ onClose }) => {
      onClose()
      quitApp()
    },
  },
  {
    id: 'go-to-today',
    labelKey: 'palette.cmdGoToToday',
    category: 'action',
    icon: CalendarCheck,
    shortcutId: 'goToToday',
    run: ({ onClose }) => {
      onClose()
      useNavigationStore.getState().setView('journal')
      goToToday()
    },
  },
  {
    id: 'toggle-sidebar',
    labelKey: 'palette.cmdToggleSidebar',
    category: 'action',
    icon: PanelLeftIcon,
    // Sidebar open/closed state lives in `SidebarProvider`'s local React
    // context (`use-sidebar-state.ts`), not a store this plain module can
    // reach — `TOGGLE_SIDEBAR_EVENT` is the editor-agnostic bridge
    // `use-sidebar-keyboard.ts` listens for (mirrors the `showShortcuts`
    // event bridge above).
    shortcutId: 'toggleSidebar',
    run: ({ onClose }) => {
      window.dispatchEvent(new CustomEvent(TOGGLE_SIDEBAR_EVENT))
      onClose()
    },
  },
  {
    id: 'toggle-focus-mode',
    labelKey: 'palette.cmdToggleFocusMode',
    keywordsKey: 'palette.keywords.focusMode',
    category: 'action',
    icon: Focus,
    shortcutId: 'toggleFocusMode',
    requires: 'notPhone',
    run: ({ onClose }) => {
      onClose()
      window.dispatchEvent(new CustomEvent(TOGGLE_FOCUS_MODE_EVENT))
    },
  },
  {
    // The quick auto/dark/light cycle; Settings › Appearance picks
    // any theme.
    id: 'toggle-theme',
    labelKey: 'palette.cmdToggleTheme',
    keywordsKey: 'palette.keywords.theme',
    category: 'action',
    icon: SunMoon,
    run: ({ onClose }) => {
      cycleThemePreference()
      onClose()
    },
  },
  {
    // The page on screen acts on it (`useEditModeShortcut`): a page, the journal's day.
    id: 'toggle-page-mode',
    labelKey: 'palette.cmdTogglePageMode',
    category: 'action',
    icon: Rows3,
    shortcutId: 'togglePageMode',
    run: ({ onClose }) => {
      onClose()
      window.dispatchEvent(new CustomEvent(TOGGLE_PAGE_MODE_EVENT))
    },
  },
  {
    id: 'bookmark-page',
    labelKey: 'pageHeader.addBookmark',
    category: 'action',
    icon: Bookmark,
    requires: 'pageWithoutBookmark',
    run: ({ onClose }) => {
      onClose()
      bookmarkPageOnScreen(true)
    },
  },
  {
    id: 'unbookmark-page',
    labelKey: 'pageHeader.removeBookmark',
    category: 'action',
    icon: BookmarkX,
    requires: 'pageWithBookmark',
    run: ({ onClose }) => {
      onClose()
      bookmarkPageOnScreen(false)
    },
  },
  {
    id: 'sync-now',
    labelKey: 'device.syncNowButton',
    category: 'action',
    icon: RefreshCw,
    requires: 'canSync',
    run: ({ onClose }) => {
      onClose()
      window.dispatchEvent(new CustomEvent(SYNC_NOW_EVENT))
    },
  },
  {
    id: 'import',
    labelKey: 'palette.cmdImport',
    category: 'action',
    icon: Import,
    run: ({ onClose }) => {
      openSettingsSection('data')
      onClose()
    },
  },
  {
    id: 'export-page-markdown',
    labelKey: 'palette.cmdExportPageMarkdown',
    keywordsKey: 'palette.keywords.copyMarkdown',
    category: 'action',
    icon: Download,
    // Mirrors `PageHeader.tsx`'s `exportPageMarkdown` shortcut
    // (Ctrl+Shift+E by default), reading the active page off the tab's
    // page stack instead of a component-scoped `pageId` prop. No-ops with
    // a toast when no page is open (e.g. journal/pages/settings views).
    shortcutId: 'exportPageMarkdown',
    run: ({ onClose }) => {
      onClose()
      const activePage = selectPageStack(useTabsStore.getState()).at(-1)
      if (!activePage) {
        notify.error(t('palette.noActivePage'))
        return
      }
      pageMarkdownForCopy(activePage.pageId)
        .then(async (markdown) => {
          await writeText(markdown)
          notify.success(t('pageHeader.exportCopied'))
        })
        .catch((err: unknown) => {
          logger.error(
            'palette-commands',
            'Failed to export page markdown via palette',
            { pageId: activePage.pageId },
            err,
          )
          notify.error(t('pageHeader.exportFailed'))
        })
    },
  },
  {
    id: 'read-page-aloud',
    labelKey: 'palette.cmdReadPageAloud',
    category: 'action',
    icon: Volume2,
    requires: 'speech',
    run: ({ onClose }) => {
      onClose()
      readOpenPageAloud()
    },
  },
  {
    id: 'stop-reading',
    labelKey: 'palette.cmdStopReading',
    category: 'action',
    icon: VolumeX,
    requires: 'reading',
    run: ({ onClose }) => {
      onClose()
      stopReading()
    },
  },
  {
    id: 'keyboard-shortcuts',
    labelKey: 'palette.cmdKeyboardShortcuts',
    keywordsKey: 'palette.keywords.shortcuts',
    category: 'action',
    icon: Keyboard,
    // The `?` chord is suppressed while an editor is focused (so a
    // literal `?` types during outlining), leaving the cheatsheet unreachable
    // mid-outline. This command opens it via the editor-agnostic
    // `SHOW_SHORTCUTS_EVENT`, so it works whether or not an editor is focused.
    // The chip still advertises the `?` chord for the non-editing case.
    shortcutId: 'showShortcuts',
    requires: 'keyboard',
    run: ({ onClose }) => {
      window.dispatchEvent(new CustomEvent(SHOW_SHORTCUTS_EVENT))
      onClose()
    },
  },
]

function settingsCommand(tab: SettingsTab): PaletteCommandSpec {
  const labelKey = SETTINGS_TAB_LABEL_KEYS[tab]
  const command: PaletteCommandSpec = {
    id: `settings-${tab}`,
    labelKey: 'palette.cmdSettingsSection',
    labelName: () => t(labelKey),
    category: 'navigate',
    icon: SettingsIcon,
    run: ({ onClose }) => {
      openSettingsSection(tab)
      onClose()
    },
  }
  const setting = SETTINGS_INDEX.find((entry) => entry.labelKey === labelKey)
  if (setting !== undefined) command.setting = setting
  if (tab === 'keyboard') command.requires = 'keyboard'
  if (tab === 'agent') command.requires = 'desktop'
  // The name, and the id recent commands are kept under, that it has always had here.
  if (tab === 'status') {
    command.id = 'go-status'
    command.labelKey = 'palette.cmdGoStatus'
    command.icon = Activity
  }
  return command
}

function settingCommand(setting: SettingEntry): PaletteCommandSpec {
  const { requires } = settingsCommand(setting.tab)
  return {
    id: `setting-${setting.labelKey}`,
    labelKey: 'palette.cmdSettingsSection',
    labelName: () => t(setting.labelKey),
    category: 'setting',
    icon: SettingsIcon,
    setting,
    ...(requires && { requires }),
    run: ({ onClose }) => {
      const navigation = useNavigationStore.getState()
      navigation.setPendingSetting(setting)
      navigation.setView('settings')
      onClose()
    },
  }
}

/** Every section of Settings, then every row in one. */
const SETTINGS_COMMANDS: readonly PaletteCommandSpec[] = [
  ...(Object.keys(SETTINGS_TAB_LABEL_KEYS) as SettingsTab[]).map(settingsCommand),
  ...SETTINGS_INDEX.filter(({ tab, labelKey }) => labelKey !== SETTINGS_TAB_LABEL_KEYS[tab]).map(
    settingCommand,
  ),
]

/** One per space but the active one. */
function spaceCommands(): PaletteCommandSpec[] {
  const { availableSpaces, currentSpaceId } = useSpaceStore.getState()
  return availableSpaces
    .filter((space) => space.id !== currentSpaceId)
    .map((space) => ({
      id: `switch-space-${space.id}`,
      labelKey: 'palette.cmdSwitchSpace',
      labelName: () => space.name,
      category: 'action',
      icon: ArrowRightLeft,
      run: ({ onClose }) => {
        useSpaceStore.getState().setCurrentSpace(space.id)
        onClose()
      },
    }))
}

/** The rows of the page menu, while a page is on screen to answer them. */
function pageCommands(): PaletteCommandSpec[] {
  const page = pageOnScreen()
  if (page === undefined) return []
  const command = (
    action: PageAction,
    labelKey: string,
    icon: LucideIcon,
    space?: { id: string; name: string },
  ): PaletteCommandSpec => ({
    id: space === undefined ? `page-${action}` : `page-${action}-${space.id}`,
    labelKey,
    ...(space && { labelName: () => space.name }),
    category: 'action',
    icon,
    run: ({ onClose }) => {
      // Closed first: an open palette takes the focus back from the title and the dialogs.
      flushSync(onClose)
      requestPageAction(action, space?.id)
    },
  })
  const { availableSpaces, currentSpaceId } = useSpaceStore.getState()
  const isSpace = availableSpaces.some((space) => space.id === page.pageId)
  const targets = isSpace ? [] : availableSpaces.filter((space) => space.id !== currentSpaceId)
  // `PageHeader` marks a page as it shows its menu's two rows.
  const foldsHeadings = document.querySelector('[data-folds-headings="true"]') !== null
  return [
    command('rename', 'palette.cmdRenamePage', TextCursorInput),
    command('add-alias', 'pageHeader.menuAddAlias', Link),
    command('add-tag', 'pageHeader.menuAddTag', TagIcon),
    command('properties', 'pageHeader.menuProperties', Settings2),
    command('set-icon', 'pageHeader.setIcon', Smile),
    command('outline', 'pageHeader.openOutline', List),
    ...(foldsHeadings
      ? [
          command('fold-headings', 'pageHeader.foldHeadings', ListChevronsDownUp),
          command('unfold-headings', 'pageHeader.unfoldHeadings', ListChevronsUpDown),
        ]
      : []),
    command('history', 'pageHeader.pageHistory', Clock),
    command('copy-app-link', 'pageHeader.copyAppLink', Link2),
    command('save-markdown', 'pageHeader.saveMarkdownFile', FileDown),
    // As in the menu: printing on Android is out of scope.
    ...(isAndroid() ? [] : [command('print', 'pageHeader.print', Printer)]),
    ...targets.map((space) => command('move', 'palette.cmdMovePage', FolderInput, space)),
    {
      ...command('delete', 'pageHeader.deletePage', Trash2),
      keywordsKey: 'palette.keywords.deletePage',
    },
  ]
}

/**
 * Every command there is right now, in the order the palette lists them. A space's name means
 * going there before it means moving the page there.
 */
export function allPaletteCommands(): PaletteCommandSpec[] {
  return [...PALETTE_COMMANDS, ...spaceCommands(), ...pageCommands(), ...SETTINGS_COMMANDS]
}

/** Lookup a command by id. Returns undefined for ids that are no longer there. */
export function getPaletteCommand(id: string): PaletteCommandSpec | undefined {
  return allPaletteCommands().find((c) => c.id === id)
}
