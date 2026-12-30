/**
 * SettingsView -- tabbed settings panel.
 *
 * The rail is `TAB_GROUPS`: four labelled groups in a vertical tablist.
 * A phone (`usePhoneLayout`) opens on the same groups as a list of sections
 * instead and drills into one, with Back to the list in the top bar.
 * The search field above the sections finds a single setting and lands on it.
 * Each tab's body lives in its own component; this view owns the active tab
 * (`?settings=<id>`, the deep-link handoff slot, localStorage) and the integrity
 * result that Help's Report a bug carries.
 */

import { ArrowLeft, ChevronRight } from 'lucide-react'
import type React from 'react'
import { lazy, Suspense, useEffect, useEffectEvent, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { StatusPanel, SyncStatusCard } from '@/components/agenda/StatusPanel'
import { HeaderBar } from '@/components/layout/ViewHeaderOutlet'
import { DeviceManagement } from '@/components/peers/DeviceManagement'
import { QuarantinedSyncCard } from '@/components/peers/QuarantinedSyncCard'
import { PropertyDefinitionsList } from '@/components/properties/PropertyDefinitionsList'
import { LoadingSkeleton } from '@/components/rendering/LoadingSkeleton'
import { AgentAccessTab } from '@/components/settings/AgentAccessTab'
import { AppearanceTab } from '@/components/settings/AppearanceTab'
import { EditorTab } from '@/components/settings/EditorTab'
import { GeneralTab } from '@/components/settings/GeneralTab'
import { HelpTab } from '@/components/settings/HelpTab'
import { IntegrationsTab } from '@/components/settings/IntegrationsTab'
import { IntegrityCheckSection } from '@/components/settings/IntegrityCheckSection'
import { KeyboardTab } from '@/components/settings/KeyboardTab'
import { NotificationsTab } from '@/components/settings/NotificationsTab'
import { SettingsSearch } from '@/components/settings/SettingsSearch'
import { SpacesTab } from '@/components/settings/SpacesTab'
import { Card, CardContent } from '@/components/ui/card'
import { FeaturePageHeader } from '@/components/ui/feature-page-header'
import { IconButton } from '@/components/ui/icon-button'
import { ListItem, listCardVariants, listHeaderVariants } from '@/components/ui/list-item'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useKeyboardHints } from '@/hooks/useKeyboardHints'
import { type SettingLanding, useLandOnSetting } from '@/hooks/useLandOnSetting'
import { usePhoneLayout } from '@/hooks/usePhoneLayout'
import {
  type UseReconciliationReportResult,
  useReconciliationReport,
} from '@/hooks/useReconciliationReport'
import { BACK_PRIORITY_ZOOM, registerBackHandler } from '@/lib/back-chain'
import { dispatchBugReport } from '@/lib/bug-report-events'
import { marksBack } from '@/lib/mark-above'
import { isMobilePlatform } from '@/lib/platform'
import { PREFERENCES, readPreference, removePreference, writePreference } from '@/lib/preferences'
import { SETTINGS_TAB_LABEL_KEYS, type SettingEntry } from '@/lib/settings-index'
import { getSettingsTabFromUrl, setSettingsTabInUrl } from '@/lib/url-state'
import { useNavigationStore } from '@/stores/navigation'
import type { SettingsTab } from '@/types/settings-tab'

// DataTab drags in `jszip` (~135 kB) for "Export as ZIP". The tab
// Is rarely opened, so defer the import until the user clicks it.
const DataTab = lazy(() =>
  import('@/components/settings/DataTab').then((m) => ({ default: m.DataTab })),
)

interface TabGroup {
  /** i18n key for the section header. */
  readonly labelKey: string
  /** Stable id used for the section header element + aria wiring. */
  readonly id: string
  readonly tabs: readonly SettingsTab[]
}

// The rail, top to bottom. Tab ids are deep-link targets, so a tab keeps its
// id when it moves or is relabelled (`notifications` is Tasks & reminders).
const TAB_GROUPS: readonly TabGroup[] = [
  {
    id: 'workspace',
    labelKey: 'settings.groupWorkspace',
    tabs: ['general', 'appearance', 'editor', 'keyboard', 'notifications', 'spaces', 'properties'],
  },
  {
    id: 'integrations',
    labelKey: 'settings.groupIntegrations',
    tabs: ['agent', 'integrations'],
  },
  {
    id: 'data',
    labelKey: 'settings.groupData',
    tabs: ['sync', 'data'],
  },
  {
    id: 'help',
    labelKey: 'settings.groupHelp',
    tabs: ['help', 'status'],
  },
]

const TAB_IDS: readonly string[] = TAB_GROUPS.flatMap((group) => group.tabs)

/**
 * The tabs this device can use. No Keyboard tab where no keyboard has shown
 * itself (`useKeyboardHints`); no Agent access on a phone or tablet, where no
 * other app can reach the agent socket. A group left empty goes too.
 */
function hiddenTabs(keyboardHints: boolean): ReadonlySet<SettingsTab> {
  const hidden = new Set<SettingsTab>()
  if (!keyboardHints) hidden.add('keyboard')
  if (isMobilePlatform()) hidden.add('agent')
  return hidden
}

function visibleTabGroups(hidden: ReadonlySet<SettingsTab>): readonly TabGroup[] {
  return TAB_GROUPS.map(({ id, labelKey, tabs }) => ({
    id,
    labelKey,
    tabs: tabs.filter((tab) => !hidden.has(tab)),
  })).filter((group) => group.tabs.length > 0)
}

/** The Edit history tab is gone, and its old links land on Data. */
const RETIRED_HISTORY_TAB = 'history'

/** A tab id from a URL, localStorage or a deep link, or `null` if no tab has it. */
function resolveTab(id: string): SettingsTab | null {
  if (id === RETIRED_HISTORY_TAB) return 'data'
  return TAB_IDS.includes(id) ? (id as SettingsTab) : null
}

/**
 * The tab asked for, or `null`. Resolution order:
 *   1. `?settings=<tab>` query param — enables shareable deep links.
 *   2. localStorage (`agaric-settings-active-tab`) — restores the user's
 *      last-visited tab across navigations within the app.
 * With neither, the rail opens on General and a phone on its section list.
 *
 * Every layer goes through `resolveTab`, so a removed tab or a hand-crafted
 * URL can't leave the panel in an inconsistent state.
 */
function readRequestedTab(): SettingsTab | null {
  const fromUrl = getSettingsTabFromUrl([...TAB_IDS, RETIRED_HISTORY_TAB])
  return resolveTab(fromUrl ?? readPreference(PREFERENCES.settingsActiveTab))
}

export function SettingsView(): React.ReactElement {
  const { t } = useTranslation()
  const [requestedTab] = useState(readRequestedTab)
  const [chosenTab, setActiveTab] = useState<SettingsTab>(requestedTab ?? 'general')
  // A phone shows its section list until a section is picked or asked for.
  const [listOpen, setListOpen] = useState(requestedTab === null)
  const phoneLayout = usePhoneLayout()
  const showList = phoneLayout && listOpen
  const hidden = hiddenTabs(useKeyboardHints())
  const tabGroups = visibleTabGroups(hidden)
  const activeTab = hidden.has(chosenTab) ? 'general' : chosenTab
  // Held here, not in the App health tab that runs it, so Help's Report a bug
  // can carry the latest result.
  const integrity = useReconciliationReport('SettingsView')
  // Where focus goes once a drill in or out has rendered: the list or the section
  // that replaced the focused row or Back button is a new subtree.
  const focusAfterSwitch = useRef<string | null>(null)

  const openSection = (tab: SettingsTab) => {
    focusAfterSwitch.current = 'settings-section-title'
    setActiveTab(tab)
    setListOpen(false)
  }
  const openList = () => {
    focusAfterSwitch.current = `settings-section-${activeTab}`
    setListOpen(true)
  }

  useEffect(() => {
    if (focusAfterSwitch.current === null) return
    document.getElementById(focusAfterSwitch.current)?.focus()
    focusAfterSwitch.current = null
  }, [showList])

  const [landing, setLanding] = useState<SettingLanding | null>(null)
  useLandOnSetting(landing)
  const chooseSetting = ({ tab, labelKey }: SettingEntry) => {
    setActiveTab(tab)
    setListOpen(false)
    setLanding({ tab, label: t(labelKey) })
  }

  const pendingSetting = useNavigationStore((s) => s.pendingSetting)
  const takeSetting = useEffectEvent(chooseSetting)
  useEffect(() => {
    if (pendingSetting === null) return
    // oxlint-disable-next-line react/set-state-in-effect -- consumes the navigation store's one-shot handoff slot, as `pendingSettingsTab` below; see #4407
    takeSetting(pendingSetting)
    useNavigationStore.getState().setPendingSetting(null)
  }, [pendingSetting])

  // Android's system back leaves a section for the list before it leaves Settings.
  useEffect(() => {
    if (!phoneLayout || listOpen) return
    return registerBackHandler(() => {
      focusAfterSwitch.current = `settings-section-${activeTab}`
      setListOpen(true)
      return true
    }, BACK_PRIORITY_ZOOM)
  }, [phoneLayout, listOpen, activeTab])

  // Consume the pending-tab handoff slot. The deep-link router and
  // the welcome modal's actions write it before flipping the view to
  // `'settings'`; subscribing (rather than reading once in the useState
  // initializer like localStorage / the URL param) means an
  // `agaric://settings/<tab>` link still lands while Settings is ALREADY
  // the current view. Unknown tab names are dropped; the slot is cleared
  // either way so a stale request can't re-fire on the next mount.
  const pendingSettingsTab = useNavigationStore((s) => s.pendingSettingsTab)
  useEffect(() => {
    if (pendingSettingsTab === null) return
    const requested = resolveTab(pendingSettingsTab)
    if (requested !== null) {
      // oxlint-disable-next-line react/set-state-in-effect -- consumes the navigation store's one-shot deep-link handoff slot; the tab is also user-driven, so it cannot be derived from `pendingSettingsTab`; see #4407
      setActiveTab(requested)
      setListOpen(false)
    }
    // Clear only if the slot still holds the value this effect consumed —
    // passive effects flush asynchronously after commit, so a SECOND deep
    // link can write the slot in between; an unconditional null here would
    // swallow it before its own effect run ever sees it.
    const store = useNavigationStore.getState()
    if (store.pendingSettingsTab === pendingSettingsTab) {
      store.setPendingSettingsTab(null)
    }
  }, [pendingSettingsTab])

  // Persist active tab so navigating away and back restores the user's place
  // Validation happens on read in `readRequestedTab` — stored values
  // that no longer match a known tab fall back to `'general'`.
  //
  // We also mirror the active tab into the URL query string (`?settings=…`)
  // via `replaceState` so support / users can share deep links to a
  // specific tab. localStorage covers cross-window restoration; the URL
  // covers per-window deep links. A phone back on its section list holds no
  // tab, so it reopens on the list.
  useEffect(() => {
    if (showList) {
      removePreference(PREFERENCES.settingsActiveTab)
      setSettingsTabInUrl(null)
      return
    }
    writePreference(PREFERENCES.settingsActiveTab, activeTab)
    setSettingsTabInUrl(activeTab)
  }, [activeTab, showList])

  // When SettingsView unmounts (user navigates away from Settings) clear
  // the `?settings=…` query param so the URL no longer claims the user is
  // on a specific Settings tab. Without this, the param would linger and
  // a refresh would yank the user back into Settings unexpectedly.
  useEffect(
    () => () => {
      setSettingsTabInUrl(null)
    },
    [],
  )

  const panel = (
    <SettingsPanel
      tab={activeTab}
      integrity={integrity}
      onReportBugClick={() =>
        dispatchBugReport({ message: '', integrityReport: integrity.report ?? undefined })
      }
    />
  )

  const title = <FeaturePageHeader title={t('sidebar.settings')} />

  if (showList) {
    return (
      <div className="settings-view">
        {title}
        <SettingsSearch hidden={hidden} onChoose={chooseSetting}>
          <nav aria-label={t('sidebar.settings')} className="space-y-4">
            {tabGroups.map((group) => (
              <div key={group.id} className={listCardVariants()}>
                <h2 id={`settings-group-${group.id}`} className={listHeaderVariants()}>
                  {t(group.labelKey)}
                </h2>
                <ul
                  aria-labelledby={`settings-group-${group.id}`}
                  className="[&>:last-child]:rounded-b-[inherit]"
                >
                  {group.tabs.map((tab) => (
                    // The row is one button, so the whole 44 px row takes the tap.
                    <ListItem key={tab} className="p-0">
                      <button
                        type="button"
                        id={`settings-section-${tab}`}
                        className="flex min-h-(--touch-target) w-full items-center gap-3 rounded-[inherit] p-3 text-left text-sm focus-ring-visible"
                        onClick={() => openSection(tab)}
                      >
                        <span className="min-w-0 flex-1">{t(SETTINGS_TAB_LABEL_KEYS[tab])}</span>
                        <ChevronRight aria-hidden="true" className="size-4 text-muted-foreground" />
                      </button>
                    </ListItem>
                  ))}
                </ul>
              </div>
            ))}
          </nav>
        </SettingsSearch>
      </div>
    )
  }

  if (phoneLayout) {
    return (
      <div className="settings-view">
        {title}
        <HeaderBar>
          {/* The margin hangs the button's padding outside, so the arrow sits on
                the section's text edge. */}
          <IconButton
            ref={marksBack}
            data-bar-back
            variant="ghost"
            size="icon-sm"
            className="-ml-2 coarse:-ml-3"
            ariaLabel={t('settings.backToSections')}
            tooltip={t('settings.backToSections')}
            onClick={openList}
          >
            <ArrowLeft />
          </IconButton>
          {/* Takes focus on a drill in, so a screen reader names the section;
                the Back button would open its tooltip. */}
          <h2
            id="settings-section-title"
            tabIndex={-1}
            className="truncate font-medium outline-hidden"
          >
            {t(SETTINGS_TAB_LABEL_KEYS[activeTab])}
          </h2>
        </HeaderBar>
        <section
          id={`settings-panel-${activeTab}`}
          aria-labelledby="settings-section-title"
          data-testid={`settings-panel-${activeTab}`}
          className="min-w-0"
        >
          {panel}
        </section>
      </div>
    )
  }

  return (
    <div className="settings-view settings-column">
      {/* #1108 — grouped settings layout. A vertical rail on the left holds
          the tabs bucketed into labeled sections (Workspace / Integrations /
          Data & Sync / Help); the title and the active tab's panel take the
          column to its right. */}
      <div className="flex items-start gap-4">
        {/* The whole rail is one tablist; each section is a labeled group of
            tabs so screen-reader users hear the grouping without the tabs
            losing their flat `role="tab"` membership. Arrow keys select as
            they move, as in the app sidebar. The rail stays in view while the
            panel scrolls, where the window is tall enough to hold all of it:
            a touch rail's 44 px tabs need a taller window. */}
        <div
          data-testid="settings-rail"
          className="-ml-2 w-52 shrink-0 not-coarse:[@media(min-height:47.5rem)]:sticky [@media(min-height:54.5rem)]:sticky top-0"
        >
          <SettingsSearch hidden={hidden} onChoose={chooseSetting}>
            <Tabs
              variant="vertical"
              value={activeTab}
              onValueChange={(tab) => {
                setActiveTab(tab as SettingsTab)
                // A window made narrow, or zoomed, keeps the section open.
                setListOpen(false)
                // The sections share the view's scroller, and each opens at its title.
                document.getElementById('main-content')?.scrollTo({ top: 0 })
              }}
            >
              <TabsList
                aria-label={t('sidebar.settings')}
                className="gap-4"
                data-testid="settings-tab-rail"
              >
                {tabGroups.map((group) => (
                  // role="presentation" makes the group wrapper transparent to the
                  // accessibility tree so the `tab` buttons remain DIRECT children
                  // of the `tablist` (WAI-ARIA requires tablist→tab parentage —
                  // a real role="group" between them is a violation). The visible
                  // section header still groups the tabs for sighted users; it
                  // also carries role="presentation" so it isn't announced as a
                  // heading sitting illegally inside the tablist. The grouping is
                  // surfaced to assistive tech instead via each tab's
                  // `aria-describedby` pointing at the (hidden) header text.
                  <div key={group.id} role="presentation" className="flex flex-col gap-0.5">
                    <span
                      id={`settings-group-${group.id}`}
                      role="presentation"
                      className="px-3 pb-1 text-sm font-semibold text-foreground"
                    >
                      {t(group.labelKey)}
                    </span>
                    {group.tabs.map((tab) => (
                      <TabsTrigger
                        key={tab}
                        value={tab}
                        // One panel element serves every tab, so the ids are ours.
                        id={`settings-tab-${tab}`}
                        aria-controls={`settings-panel-${tab}`}
                        aria-describedby={`settings-group-${group.id}`}
                      >
                        {t(SETTINGS_TAB_LABEL_KEYS[tab])}
                      </TabsTrigger>
                    ))}
                  </div>
                ))}
              </TabsList>
            </Tabs>
          </SettingsSearch>
        </div>

        {/* #1731 — the column owns the one width decision (`max-w-settings`), so
            every tab shares the same content cap; panes that stack several
            Cards (Data, Help) space them with `space-y-6`. */}
        <div className="min-w-0 flex-1 max-w-settings space-y-4">
          {title}
          {/* Takes focus when a search opens the section. */}
          <h2
            id="settings-section-title"
            tabIndex={-1}
            className="text-lg font-semibold outline-hidden"
          >
            {t(SETTINGS_TAB_LABEL_KEYS[activeTab])}
          </h2>
          <div
            role="tabpanel"
            id={`settings-panel-${activeTab}`}
            aria-labelledby={`settings-tab-${activeTab}`}
            data-testid={`settings-panel-${activeTab}`}
          >
            {panel}
          </div>
        </div>
      </div>
    </div>
  )
}

/** The body of one tab, the same in the rail's panel and a phone's section. */
function SettingsPanel({
  tab,
  integrity,
  onReportBugClick,
}: {
  tab: SettingsTab
  integrity: UseReconciliationReportResult
  onReportBugClick: () => void
}): React.ReactElement {
  switch (tab) {
    case 'general': {
      return <GeneralTab />
    }
    case 'appearance': {
      return <AppearanceTab />
    }
    case 'editor': {
      return <EditorTab />
    }
    case 'keyboard': {
      return <KeyboardTab />
    }
    case 'notifications': {
      return <NotificationsTab />
    }
    case 'spaces': {
      return <SpacesTab />
    }
    case 'properties': {
      return (
        <Card>
          <CardContent>
            <PropertyDefinitionsList />
          </CardContent>
        </Card>
      )
    }
    case 'agent': {
      return <AgentAccessTab />
    }
    case 'integrations': {
      return <IntegrationsTab />
    }
    case 'sync': {
      return (
        <div className="space-y-6">
          <QuarantinedSyncCard />
          <SyncStatusCard />
          <DeviceManagement />
        </div>
      )
    }
    case 'data': {
      return (
        <Suspense fallback={<LoadingSkeleton count={4} height="h-6" />}>
          <DataTab />
        </Suspense>
      )
    }
    case 'help': {
      return <HelpTab onReportBugClick={onReportBugClick} />
    }
    case 'status': {
      return (
        <StatusPanel>
          <IntegrityCheckSection {...integrity} />
        </StatusPanel>
      )
    }
  }
}
