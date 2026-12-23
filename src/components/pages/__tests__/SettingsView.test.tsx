/**
 * Tests for SettingsView component.
 *
 * Validates:
 *  - The rail order and grouping, and the phone's section list
 *  - Each tab's panel, including the controls moved between tabs
 *  - Theme, font size, animation, week start and journal date format persist
 *  - The active tab: `?settings=`, localStorage, the deep-link handoff slot,
 *    and old tab ids (`history`) landing on their new home
 *  - axe a11y audit
 */

import { invoke } from '@tauri-apps/api/core'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { mockInvokeCommands } from '@/__tests__/helpers/invoke'
import { SettingsView } from '@/components/pages/SettingsView'
import { usePhoneLayout } from '@/hooks/usePhoneLayout'
import { runBackChain } from '@/lib/back-chain'
import type { ReconciliationReport } from '@/lib/bindings'
import { t } from '@/lib/i18n'
import { useNavigationStore } from '@/stores/navigation'

// Mock @tauri-apps/plugin-autostart so the AutostartRow's
// dynamic import (via @/lib/platform/autostart) hits a controllable stub.
// Per-test `mockResolvedValueOnce` / `mockRejectedValueOnce` overrides
// drive the desktop-available / mobile-unavailable / IPC-error paths.
const mockEnable = vi.fn()
const mockDisable = vi.fn()
const mockIsEnabled = vi.fn()
vi.mock('@tauri-apps/plugin-autostart', () => ({
  enable: mockEnable,
  disable: mockDisable,
  isEnabled: mockIsEnabled,
}))

// The rail by default; the phone tests turn on the phone layout.
vi.mock('@/hooks/usePhoneLayout', () => ({ usePhoneLayout: vi.fn(() => false) }))

// Mock child components to isolate SettingsView logic

vi.mock('@/components/properties/PropertyDefinitionsList', () => ({
  PropertyDefinitionsList: () => (
    <div data-testid="property-definitions-list">Property Definitions</div>
  ),
}))

vi.mock('@/components/peers/DeviceManagement', () => ({
  DeviceManagement: () => <div data-testid="device-management">Device Management</div>,
}))

vi.mock('@/components/settings/KeyboardTab', () => ({
  KeyboardTab: () => <div data-testid="keyboard-settings-tab">Keyboard Settings Content</div>,
}))

vi.mock('@/components/settings/SpacesTab', () => ({
  SpacesTab: () => <div data-testid="spaces-settings-tab">Spaces Settings Content</div>,
}))

vi.mock('@/components/settings/DataTab', () => ({
  DataTab: () => <div data-testid="data-settings-tab">Data Settings Content</div>,
}))

vi.mock('@/components/agenda/StatusPanel', () => ({
  StatusPanel: () => <div data-testid="status-panel">Status Content</div>,
  SyncStatusCard: () => <div data-testid="sync-status-card">Sync status</div>,
}))

// AgentAccessTab is rendered inside the "Agent access"
// tab panel. Mock it as an inert marker so the SettingsView tests stay
// focused on tab routing / theme / font-size behaviour.
vi.mock('@/components/settings/AgentAccessTab', () => ({
  AgentAccessTab: () => <div data-testid="agent-access-settings-tab">Agent Access</div>,
}))

// Radix Select is mocked globally via the shared mock in src/test-setup.ts
// (see src/__tests__/mocks/ui-select.tsx).

// The rail as #5629 lays it out, top to bottom.
const RAIL_TAB_IDS = [
  'general',
  'appearance',
  'editor',
  'keyboard',
  'notifications',
  'spaces',
  'properties',
  'agent',
  'integrations',
  'sync',
  'data',
  'help',
  'status',
] as const

// Every tab id from before #5629, and the tab it opens now: links and stored
// preferences written then must still land somewhere real.
const OLD_TAB_LANDINGS = [
  ['general', 'general'],
  ['spaces', 'spaces'],
  ['properties', 'properties'],
  ['appearance', 'appearance'],
  ['editor', 'editor'],
  ['keyboard', 'keyboard'],
  ['data', 'data'],
  ['history', 'data'],
  ['sync', 'sync'],
  ['status', 'status'],
  ['agent', 'agent'],
  ['notifications', 'notifications'],
  ['help', 'help'],
] as const

function expectTabSelected(id: string): void {
  expect(document.getElementById(`settings-tab-${id}`)).toHaveAttribute('aria-selected', 'true')
  expect(screen.getByRole('tabpanel')).toHaveAttribute('id', `settings-panel-${id}`)
}

const ALL_THEME_CLASSES = [
  'dark',
  'theme-solarized-light',
  'theme-solarized-dark',
  'theme-dracula',
  'theme-one-dark-pro',
]

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(usePhoneLayout).mockReturnValue(false)
  localStorage.removeItem('theme-preference')
  localStorage.removeItem('agaric-font-size')
  localStorage.removeItem('agaric-motion')
  localStorage.removeItem('agaric-settings-active-tab')
  localStorage.removeItem('journal-date-format')
  for (const cls of ALL_THEME_CLASSES) document.documentElement.classList.remove(cls)
  document.documentElement.style.removeProperty('--agaric-font-size')
  document.documentElement.style.removeProperty('--motion-scale')
  document.documentElement.removeAttribute('data-motion')
  // Ensure URL state from a previous test doesn't leak in via the
  // `?settings=…` deep-link param (each test that needs a specific URL
  // sets it explicitly).
  window.history.replaceState(null, '', '/')
  // Clear the pending-tab handoff slot so a value left by a prior
  // test can't flip the active tab here.
  useNavigationStore.setState({ pendingSettingsTab: null })
  // Default the autostart plugin to "unavailable" so tests
  // that don't care about the launch-on-login row don't have to mock
  // it explicitly. Tests that exercise the row override per-call with
  // `mockResolvedValueOnce(...)` / `mockRejectedValueOnce(...)`.
  mockEnable.mockReset()
  mockDisable.mockReset()
  mockIsEnabled.mockReset()
  mockIsEnabled.mockRejectedValue(new Error('autostart unavailable'))
  // The Notifications tab renders the real NotificationsTab, which loads its
  // preferences on mount.
  vi.mocked(invoke).mockImplementation(
    mockInvokeCommands({
      get_keep_running: () => false,
      get_reminder_settings: () => ({ enabled: false, time: '09:00' }),
      list_quarantined_sync_slots: () => ({ slots: [], total: 0 }),
      // The Help tab asks whether a package manager owns updates.
      self_update_disabled: () => false,
      list_integrations: () => [],
    }),
  )
})

describe('SettingsView', () => {
  // ── title, and no breadcrumb naming the active tab ────────
  // The rail marks the active tab, so the view does not repeat it.
  it('titles its column with its own h1 and no breadcrumb (S3, #7040)', () => {
    render(<SettingsView />)

    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(t('sidebar.settings'))
    expect(screen.queryByRole('navigation', { name: t('sidebar.settings') })).toBeNull()
    expect(screen.getByRole('tab', { name: t('settings.tabGeneral') })).toHaveAttribute(
      'aria-selected',
      'true',
    )
  })

  // The rail order is `TAB_GROUPS`.
  it('lists the tabs in rail order', () => {
    render(<SettingsView />)

    expect(screen.getAllByRole('tab').map((tab) => tab.id)).toEqual(
      RAIL_TAB_IDS.map((id) => `settings-tab-${id}`),
    )
  })

  // ── #1108: grouped tab navigation ─────────────────────────────────────
  describe('grouped tab rail (#1108)', () => {
    it('renders a single vertical tablist labelled with the Settings section', () => {
      render(<SettingsView />)

      const tablists = screen.getAllByRole('tablist')
      expect(tablists).toHaveLength(1)
      const rail = tablists[0]
      expect(rail).toHaveAccessibleName(t('sidebar.settings'))
      expect(rail).toHaveAttribute('aria-orientation', 'vertical')
    })

    it('renders the four section headers', () => {
      render(<SettingsView />)

      // Headers are role="presentation" (a real heading can't live inside a
      // WAI-ARIA tablist), so assert on the known header element ids.
      expect(document.getElementById('settings-group-workspace')).toHaveTextContent(
        t('settings.groupWorkspace'),
      )
      expect(document.getElementById('settings-group-integrations')).toHaveTextContent(
        t('settings.groupIntegrations'),
      )
      expect(document.getElementById('settings-group-data')).toHaveTextContent(
        t('settings.groupData'),
      )
      expect(document.getElementById('settings-group-help')).toHaveTextContent(
        t('settings.groupHelp'),
      )
    })

    it('groups each tab under its labeled section', () => {
      render(<SettingsView />)

      // Each section is a presentation wrapper whose header span has a known
      // id; the tabs it owns resolve within that wrapper and point back at
      // the header via aria-describedby.
      const expectations: ReadonlyArray<readonly [string, string, readonly string[]]> = [
        [
          'settings-group-workspace',
          t('settings.groupWorkspace'),
          [
            t('settings.tabGeneral'),
            t('settings.tabAppearance'),
            t('settings.tabEditor'),
            t('settings.tabKeyboard'),
            t('settings.tabNotifications'),
            t('settings.tabSpaces'),
            t('settings.tabProperties'),
          ],
        ],
        [
          'settings-group-integrations',
          t('settings.groupIntegrations'),
          [t('settings.tabAgentAccess'), t('settings.tabIntegrations')],
        ],
        [
          'settings-group-data',
          t('settings.groupData'),
          [t('settings.tabSync'), t('settings.tabData')],
        ],
        [
          'settings-group-help',
          t('settings.groupHelp'),
          [t('settings.tabHelp'), t('settings.tabStatus')],
        ],
      ]

      for (const [headerId, headerText, tabNames] of expectations) {
        const header = document.getElementById(headerId)
        expect(header).not.toBeNull()
        expect(header).toHaveTextContent(headerText)
        // The presentation wrapper holds the header + this group's tabs.
        const wrapper = header?.parentElement as HTMLElement
        const tabsInGroup = within(wrapper)
          .getAllByRole('tab')
          .map((tab) => tab.textContent)
        expect(tabsInGroup).toEqual([...tabNames])
        // Each tab in the group references the header for screen readers.
        for (const tab of within(wrapper).getAllByRole('tab')) {
          expect(tab).toHaveAttribute('aria-describedby', headerId)
        }
      }
    })

    it('names the help-group tab "About" and no tab "Help"', () => {
      render(<SettingsView />)

      const group = document.getElementById('settings-group-help')?.parentElement as HTMLElement
      expect(document.getElementById('settings-group-help')).toHaveTextContent('Help')
      expect(within(group).getByRole('tab', { name: 'About' })).toBeInTheDocument()
      expect(screen.queryByRole('tab', { name: 'Help' })).not.toBeInTheDocument()
    })

    it('every tab is reachable and selectable from its group', async () => {
      const user = userEvent.setup()
      render(<SettingsView />)

      const allTabNames = [
        t('settings.tabGeneral'),
        t('settings.tabAppearance'),
        t('settings.tabEditor'),
        t('settings.tabKeyboard'),
        t('settings.tabNotifications'),
        t('settings.tabSpaces'),
        t('settings.tabProperties'),
        t('settings.tabAgentAccess'),
        t('settings.tabIntegrations'),
        t('settings.tabSync'),
        t('settings.tabData'),
        t('settings.tabHelp'),
        t('settings.tabStatus'),
      ]

      for (const name of allTabNames) {
        const tab = screen.getByRole('tab', { name })
        await user.click(tab)
        expect(tab).toHaveAttribute('aria-selected', 'true')
      }
    })

    // The rail is one tab stop after the search field; the arrow keys move along it.
    it('is one tab stop, and ArrowDown, End and Home move along the rail', async () => {
      const user = userEvent.setup()
      render(<SettingsView />)

      await user.tab()
      expect(screen.getByRole('combobox', { name: t('settings.search.label') })).toHaveFocus()
      await user.tab()
      const general = screen.getByRole('tab', { name: t('settings.tabGeneral') })
      expect(general).toHaveFocus()

      await user.keyboard('{ArrowDown}')
      const appearance = screen.getByRole('tab', { name: t('settings.tabAppearance') })
      expect(appearance).toHaveFocus()
      expect(appearance).toHaveAttribute('aria-selected', 'true')
      expect(screen.getByRole('tabpanel')).toHaveAttribute('id', 'settings-panel-appearance')
      expect(screen.getAllByRole('tab').filter((tab) => tab.tabIndex === 0)).toEqual([appearance])

      await user.keyboard('{End}')
      expect(screen.getByRole('tab', { name: t('settings.tabStatus') })).toHaveFocus()
      await user.keyboard('{Home}')
      expect(general).toHaveFocus()

      await user.tab()
      expect(document.activeElement).not.toHaveAttribute('role', 'tab')
    })

    it('does not render the old horizontal-overflow scroll viewport', () => {
      render(<SettingsView />)
      // The wheel-scroll workaround lived on a ScrollArea viewport; the
      // grouped rail wraps instead, so no such viewport should exist.
      expect(document.querySelector('[data-radix-scroll-area-viewport]')).toBeNull()
    })
  })

  describe('finding a setting (#7604)', () => {
    const field = () => screen.getByRole('combobox', { name: t('settings.search.label') })
    // The rows' own Selects render their options too, so look in the search's list only.
    const found = () => within(screen.getByRole('listbox', { name: t('settings.search.label') }))
    const themeRow = () =>
      screen.getByText(t('settings.themeLabel')).closest('[data-slot="setting-row"]')

    it('names the open section above its panel', async () => {
      const user = userEvent.setup()
      render(<SettingsView />)
      expect(
        screen.getByRole('heading', { level: 2, name: t('settings.tabGeneral') }),
      ).toBeVisible()

      await user.click(screen.getByRole('tab', { name: t('settings.tabEditor') }))
      expect(screen.getByRole('heading', { level: 2, name: t('settings.tabEditor') })).toBeVisible()
    })

    it('lists the settings found, each over its section, in place of the rail', async () => {
      const user = userEvent.setup()
      const { container } = render(<SettingsView />)

      await user.type(field(), 'dark')

      expect(
        found()
          .getAllByRole('option')
          .map((option) => option.textContent),
      ).toEqual([`${t('settings.themeLabel')}${t('settings.tabAppearance')}`])
      expect(screen.queryByRole('tablist')).toBeNull()
      expect(await axe(container)).toHaveNoViolations()

      await user.click(screen.getByRole('button', { name: t('action.clear') }))
      expect(screen.getByRole('tablist')).toBeVisible()
      expect(screen.queryByRole('listbox', { name: t('settings.search.label') })).toBeNull()
      expect(await axe(container)).toHaveNoViolations()
    })

    it('Enter opens the section and lands on the row, with the rail back', async () => {
      const user = userEvent.setup()
      render(<SettingsView />)

      await user.type(field(), 'dark{Enter}')

      expectTabSelected('appearance')
      expect(themeRow()).toHaveFocus()
      expect(themeRow()).toHaveAttribute('data-landed')
      expect(field()).toHaveValue('')
    })

    it('a click on a section opens it with the focus on its title, not on a row', async () => {
      const user = userEvent.setup()
      render(<SettingsView />)

      await user.type(field(), t('settings.tabAppearance'))
      const section = found().getByRole('option', { name: t('settings.tabAppearance') })
      await user.click(section)

      expectTabSelected('appearance')
      expect(
        screen.getByRole('heading', { level: 2, name: t('settings.tabAppearance') }),
      ).toHaveFocus()
      expect(document.querySelector('[data-landed]')).toBeNull()
    })

    it('says so when nothing is called that', async () => {
      const user = userEvent.setup()
      const { container } = render(<SettingsView />)

      await user.type(field(), ' fnt ')

      expect(screen.getByRole('status')).toHaveTextContent('No setting called “fnt”.')
      expect(await axe(container)).toHaveNoViolations()
    })

    it('a phone finds from its list and lands in the section', async () => {
      vi.mocked(usePhoneLayout).mockReturnValue(true)
      const user = userEvent.setup()
      render(<SettingsView />)

      await user.type(field(), 'dark{Enter}')

      expect(screen.getByTestId('settings-panel-appearance')).toBeInTheDocument()
      expect(themeRow()).toHaveFocus()
    })
  })

  // A phone opens on the rail's groups as a list of sections and drills
  // into one, with Back to the list in the top bar.
  describe('phone section list (#7040)', () => {
    beforeEach(() => {
      vi.mocked(usePhoneLayout).mockReturnValue(true)
    })

    const sections = () => screen.getByRole('navigation', { name: t('sidebar.settings') })
    const back = () => screen.getByRole('button', { name: t('settings.backToSections') })

    it('opens on every section in rail order, with no rail, Select or panel', async () => {
      const { container } = render(<SettingsView />)

      expect(
        within(sections())
          .getAllByRole('button')
          .map((row) => row.id),
      ).toEqual(RAIL_TAB_IDS.map((id) => `settings-section-${id}`))
      expect(within(sections()).getAllByRole('heading', { level: 2 })).toHaveLength(4)
      expect(screen.queryByRole('tablist')).toBeNull()
      expect(screen.queryByTestId(/^settings-panel-/)).toBeNull()
      expect(await axe(container)).toHaveNoViolations()
    })

    it('a section opens under its title and Back, and Back returns to its row', async () => {
      const user = userEvent.setup()
      const { container } = render(<SettingsView />)

      await user.click(within(sections()).getByRole('button', { name: t('settings.tabStatus') }))

      const title = screen.getByRole('heading', { level: 2, name: t('settings.tabStatus') })
      expect(title).toHaveFocus()
      expect(screen.getByRole('region', { name: t('settings.tabStatus') })).toHaveAttribute(
        'data-testid',
        'settings-panel-status',
      )
      expect(screen.getByTestId('status-panel')).toBeInTheDocument()
      expect(screen.queryByRole('navigation', { name: t('sidebar.settings') })).toBeNull()
      expect(localStorage.getItem('agaric-settings-active-tab')).toBe('status')
      expect(await axe(container)).toHaveNoViolations()

      await user.click(back())

      expect(screen.queryByTestId('settings-panel-status')).toBeNull()
      expect(
        within(sections()).getByRole('button', { name: t('settings.tabStatus') }),
      ).toHaveFocus()
      expect(localStorage.getItem('agaric-settings-active-tab')).toBeNull()
      expect(window.location.search).toBe('')
    })

    it('a stored section opens straight away, and Back still leads to the list', async () => {
      const user = userEvent.setup()
      localStorage.setItem('agaric-settings-active-tab', 'sync')
      render(<SettingsView />)

      expect(screen.getByTestId('settings-panel-sync')).toBeInTheDocument()
      await user.click(back())
      expect(within(sections()).getByRole('button', { name: t('settings.tabSync') })).toBeVisible()
    })

    it('a deep link opens its section from the list', async () => {
      render(<SettingsView />)
      expect(sections()).toBeInTheDocument()

      useNavigationStore.getState().setPendingSettingsTab('data')

      expect(await screen.findByTestId('data-settings-tab')).toBeInTheDocument()
      expect(back()).toBeInTheDocument()
    })

    it("Android's back leaves a section for the list, and the list for the app", async () => {
      const user = userEvent.setup()
      render(<SettingsView />)
      expect(runBackChain()).toBe(false)

      await user.click(within(sections()).getByRole('button', { name: t('settings.tabEditor') }))
      expect(screen.getByTestId('settings-panel-editor')).toBeInTheDocument()

      await act(async () => {
        expect(runBackChain()).toBe(true)
      })
      expect(sections()).toBeInTheDocument()
      expect(screen.queryByTestId('settings-panel-editor')).toBeNull()
      expect(
        within(sections()).getByRole('button', { name: t('settings.tabEditor') }),
      ).toHaveFocus()
      expect(runBackChain()).toBe(false)
    })
  })

  // No other app on a phone or tablet can reach the agent socket.
  describe('on a phone or tablet platform', () => {
    let userAgent: MockInstance<() => string>

    beforeEach(() => {
      userAgent = vi
        .spyOn(navigator, 'userAgent', 'get')
        .mockReturnValue('Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Mobile')
    })

    afterEach(() => {
      userAgent.mockRestore()
    })

    it('the search leaves out the sections and rows it does not have', async () => {
      const user = userEvent.setup()
      render(<SettingsView />)
      const field = screen.getByRole('combobox', { name: t('settings.search.label') })
      const list = () => screen.queryByRole('listbox', { name: t('settings.search.label') })

      await user.type(field, t('settings.tabAgentAccess'))
      expect(list()).toBeNull()
      await user.clear(field)
      await user.type(field, t('settings.zoomLabel'))
      expect(list()).toBeNull()
      await user.clear(field)
      await user.type(field, t('settings.themeLabel'))
      expect(list()).toBeVisible()
    })

    const withoutAgent = RAIL_TAB_IDS.filter((id) => id !== 'agent')

    it('the rail has no Agent access tab and keeps GitHub & GitLab under Integrations', () => {
      render(<SettingsView />)

      expect(screen.getAllByRole('tab').map((tab) => tab.id)).toEqual(
        withoutAgent.map((id) => `settings-tab-${id}`),
      )
      expect(screen.getByRole('tab', { name: t('settings.tabIntegrations') })).toHaveAttribute(
        'aria-describedby',
        'settings-group-integrations',
      )
    })

    it('the section list has no Agent access row and keeps the Integrations group', () => {
      vi.mocked(usePhoneLayout).mockReturnValue(true)
      render(<SettingsView />)

      const sections = screen.getByRole('navigation', { name: t('sidebar.settings') })
      expect(
        within(sections)
          .getAllByRole('button')
          .map((row) => row.id),
      ).toEqual(withoutAgent.map((id) => `settings-section-${id}`))
      expect(within(sections).getAllByRole('heading', { level: 2 })).toHaveLength(4)
    })

    it('a link to Agent access opens General', async () => {
      render(<SettingsView />)
      expectTabSelected('general')

      useNavigationStore.getState().setPendingSettingsTab('agent')

      await waitFor(() => {
        expect(useNavigationStore.getState().pendingSettingsTab).toBeNull()
      })
      expectTabSelected('general')
      expect(screen.queryByTestId('agent-access-settings-tab')).toBeNull()
    })
  })

  it('Tasks & reminders tab holds the reminders', async () => {
    const user = userEvent.setup()
    render(<SettingsView />)

    const notificationsTab = screen.getByRole('tab', { name: t('settings.tabNotifications') })
    await user.click(notificationsTab)
    expect(notificationsTab).toHaveAttribute('aria-selected', 'true')
    const panel = within(screen.getByTestId('settings-panel-notifications'))
    expect(panel.getByTestId('notifications-enabled-switch')).toBeInTheDocument()
  })

  it('?settings=integrations opens the GitHub & GitLab tab on its two cards', async () => {
    window.history.replaceState(null, '', '/?settings=integrations')
    render(<SettingsView />)

    expectTabSelected('integrations')
    const panel = within(screen.getByTestId('settings-panel-integrations'))
    expect(
      await panel.findByRole('heading', { level: 2, name: t('integrations.github.title') }),
    ).toBeInTheDocument()
    expect(
      panel.getByRole('heading', { level: 2, name: t('integrations.gitlab.title') }),
    ).toBeInTheDocument()
  })

  it('About tab dispatches BUG_REPORT_EVENT on click', async () => {
    const user = userEvent.setup()
    const listener = vi.fn()
    window.addEventListener('agaric:report-bug', listener)
    try {
      render(<SettingsView />)

      const helpTab = screen.getByRole('tab', { name: t('settings.tabHelp') })
      await user.click(helpTab)
      expect(helpTab).toHaveAttribute('aria-selected', 'true')

      expect(listener).not.toHaveBeenCalled()

      const reportBtn = screen.getByRole('button', { name: t('help.reportBugButton') })
      await user.click(reportBtn)

      expect(listener).toHaveBeenCalledTimes(1)
      // No check has run, so the report carries no integrity section.
      expect(listener.mock.calls[0]?.[0].detail).toEqual({
        message: '',
        integrityReport: undefined,
      })
    } finally {
      window.removeEventListener('agaric:report-bug', listener)
    }
  })

  // The check runs in App health and Help's Report a bug carries its
  // result: SettingsView holds it across the tab switch.
  it('a check run in App health rides along with a bug report from Help', async () => {
    const report: ReconciliationReport = {
      blocks_scanned: 3,
      today: '2026-10-08',
      total_divergences: 0,
      artefacts: [],
    }
    vi.mocked(invoke).mockImplementation(
      mockInvokeCommands({
        get_keep_running: () => false,
        compute_reconciliation_report: () => report,
        self_update_disabled: () => false,
      }),
    )
    const user = userEvent.setup()
    const listener = vi.fn()
    window.addEventListener('agaric:report-bug', listener)
    try {
      render(<SettingsView />)
      await user.click(screen.getByRole('tab', { name: t('settings.tabStatus') }))
      await user.click(screen.getByTestId('integrity-run-button'))
      await screen.findByText(t('integrity.cleanTitle'))

      await user.click(screen.getByRole('tab', { name: t('settings.tabHelp') }))
      await user.click(screen.getByRole('button', { name: t('help.reportBugButton') }))

      expect(listener).toHaveBeenCalledTimes(1)
      expect(listener.mock.calls[0]?.[0].detail).toEqual({ message: '', integrityReport: report })
    } finally {
      window.removeEventListener('agaric:report-bug', listener)
    }
  })

  it('General tab shows language, week start, and journal date format by default', () => {
    render(<SettingsView />)

    const panel = within(screen.getByTestId('settings-panel-general'))
    expect(panel.getByLabelText(t('settings.languageLabel'))).toBeInTheDocument()
    expect(panel.getByLabelText(t('settings.weekStartLabel'))).toBeInTheDocument()
    expect(panel.getByLabelText(t('settings.journalDateFormatLabel'))).toBeInTheDocument()
  })

  it('Properties tab shows property definitions', async () => {
    const user = userEvent.setup()
    render(<SettingsView />)

    const propertiesTab = screen.getByRole('tab', { name: t('settings.tabProperties') })
    await user.click(propertiesTab)

    expect(screen.getByTestId('property-definitions-list')).toBeInTheDocument()
  })

  it('Appearance tab shows theme toggle', async () => {
    const user = userEvent.setup()
    render(<SettingsView />)

    const appearanceTab = screen.getByRole('tab', { name: t('settings.tabAppearance') })
    await user.click(appearanceTab)

    // Theme select should be present
    const themeSelect = screen.getByLabelText(t('settings.themeLabel'))
    expect(themeSelect).toBeInTheDocument()

    // Font size select should be present
    const fontSizeSelect = screen.getByLabelText(t('settings.fontSizeLabel'))
    expect(fontSizeSelect).toBeInTheDocument()
  })

  it.each([
    ['settings.tabGeneral', () => screen.getByLabelText(t('settings.languageLabel'))],
    ['settings.tabAppearance', () => screen.getByLabelText(t('settings.themeLabel'))],
    ['settings.tabEditor', () => screen.getByTestId('emoji-picker-toggle')],
    ['settings.tabProperties', () => screen.getByTestId('property-definitions-list')],
  ] as const)('%s content sits on a card surface like the other tabs', async (tabKey, control) => {
    const user = userEvent.setup()
    render(<SettingsView />)

    await user.click(screen.getByRole('tab', { name: t(tabKey) }))

    expect(control().closest('[data-slot="card-content"]')).not.toBeNull()
  })

  it('Sync tab shows the sync status card, then device management', async () => {
    const user = userEvent.setup()
    render(<SettingsView />)

    const syncTab = screen.getByRole('tab', { name: t('settings.tabSync') })
    await user.click(syncTab)

    const panel = within(screen.getByTestId('settings-panel-sync'))
    const status = panel.getByTestId('sync-status-card')
    expect(
      status.compareDocumentPosition(panel.getByTestId('device-management')) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
  })

  // The quarantine card leads the tab and sits outside SyncStatusCard,
  // which hides when nothing is paired.
  it('Sync tab shows quarantined sync changes first, outside the sync status card', async () => {
    vi.mocked(invoke).mockImplementation(
      mockInvokeCommands({
        get_keep_running: () => false,
        list_quarantined_sync_slots: () => ({
          slots: [
            {
              id: 1,
              inbox_id: 1,
              space_id: 'SPACE_PERSONAL',
              byte_len: 64,
              declared_end_vv: '[]',
              last_reason: 'replay failed',
              unresolved_boots: 5,
              first_seen_at_ms: Date.now(),
              quarantined_at_ms: Date.now(),
            },
          ],
          total: 1,
        }),
      }),
    )
    const user = userEvent.setup()
    render(<SettingsView />)

    await user.click(screen.getByRole('tab', { name: t('settings.tabSync') }))

    const panel = within(screen.getByTestId('settings-panel-sync'))
    const card = await panel.findByRole('region', {
      name: t('sync.quarantineTitle', { count: 1 }),
    })
    const status = panel.getByTestId('sync-status-card')
    expect(status.contains(card)).toBe(false)
    expect(card.compareDocumentPosition(status) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    )
  })

  // The former Status view is a Settings tab. The tab is App
  // health, in the Help group, with no enable switch: Run is the opt-in.
  // The integrity check leads, and sync status moved to Sync & devices.
  it('App health tab shows the integrity check, then the status panel', async () => {
    const user = userEvent.setup()
    const { container } = render(<SettingsView />)

    await user.click(screen.getByRole('tab', { name: t('settings.tabStatus') }))

    const panel = within(screen.getByTestId('settings-panel-status'))
    const statusPanel = panel.getByTestId('status-panel')
    const run = panel.getByTestId('integrity-run-button')
    expect(run.compareDocumentPosition(statusPanel) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    )
    expect(panel.queryByTestId('sync-status-card')).not.toBeInTheDocument()
    expect(run).toBeEnabled()
    expect(panel.queryByRole('switch')).not.toBeInTheDocument()
    expect(vi.mocked(invoke)).not.toHaveBeenCalledWith('compute_reconciliation_report')
    expect(await axe(container)).toHaveNoViolations()
  })

  it('tab switching works', async () => {
    const user = userEvent.setup()
    render(<SettingsView />)

    // Default: General tab is active
    const generalTab = screen.getByRole('tab', { name: t('settings.tabGeneral') })
    expect(generalTab).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByLabelText(t('settings.languageLabel'))).toBeInTheDocument()

    // Switch to Properties
    const propertiesTab = screen.getByRole('tab', { name: t('settings.tabProperties') })
    await user.click(propertiesTab)
    expect(propertiesTab).toHaveAttribute('aria-selected', 'true')
    expect(generalTab).toHaveAttribute('aria-selected', 'false')
    expect(screen.getByTestId('property-definitions-list')).toBeInTheDocument()
    expect(screen.queryByLabelText(t('settings.languageLabel'))).not.toBeInTheDocument()

    // Switch to Appearance
    const appearanceTab = screen.getByRole('tab', { name: t('settings.tabAppearance') })
    await user.click(appearanceTab)
    expect(appearanceTab).toHaveAttribute('aria-selected', 'true')
    expect(screen.queryByTestId('property-definitions-list')).not.toBeInTheDocument()

    // Switch to Sync
    const syncTab = screen.getByRole('tab', { name: t('settings.tabSync') })
    await user.click(syncTab)
    expect(syncTab).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByTestId('device-management')).toBeInTheDocument()
  })

  it('theme toggle changes localStorage and document class', async () => {
    const user = userEvent.setup()
    render(<SettingsView />)

    // Navigate to Appearance tab
    const appearanceTab = screen.getByRole('tab', { name: t('settings.tabAppearance') })
    await user.click(appearanceTab)

    const themeSelect = screen.getByLabelText(t('settings.themeLabel'))

    // Default should be system/auto
    expect(themeSelect).toHaveValue('system')

    // Change to dark
    await user.selectOptions(themeSelect, 'dark')

    await waitFor(() => {
      expect(localStorage.getItem('theme-preference')).toBe('dark')
    })
    expect(document.documentElement.classList.contains('dark')).toBe(true)

    // Change to light
    await user.selectOptions(themeSelect, 'light')

    await waitFor(() => {
      expect(localStorage.getItem('theme-preference')).toBe('light')
    })
    expect(document.documentElement.classList.contains('dark')).toBe(false)
  })

  // ── VSCode-inspired themes ─────────────────────────────────

  describe('VSCode-inspired theme options', () => {
    async function openAppearance() {
      const user = userEvent.setup()
      render(<SettingsView />)
      const appearanceTab = screen.getByRole('tab', { name: t('settings.tabAppearance') })
      await user.click(appearanceTab)
      return { user, themeSelect: screen.getByLabelText(t('settings.themeLabel')) }
    }

    it('renders all 7 theme options', async () => {
      const { themeSelect } = await openAppearance()
      const options = Array.from((themeSelect as HTMLSelectElement).options).map((o) => o.value)
      expect(options).toEqual([
        'light',
        'dark',
        'system',
        'solarized-light',
        'solarized-dark',
        'dracula',
        'one-dark-pro',
      ])
    })

    it('shows translated labels for each new theme', async () => {
      await openAppearance()
      expect(
        screen.getByRole('option', { name: t('settings.themeSolarizedLight') }),
      ).toBeInTheDocument()
      expect(
        screen.getByRole('option', { name: t('settings.themeSolarizedDark') }),
      ).toBeInTheDocument()
      expect(screen.getByRole('option', { name: t('settings.themeDracula') })).toBeInTheDocument()
      expect(
        screen.getByRole('option', { name: t('settings.themeOneDarkPro') }),
      ).toBeInTheDocument()
    })

    it('selecting solarized-light persists and applies only the theme class', async () => {
      const { user, themeSelect } = await openAppearance()
      await user.selectOptions(themeSelect, 'solarized-light')

      await waitFor(() => {
        expect(localStorage.getItem('theme-preference')).toBe('solarized-light')
      })
      const cls = document.documentElement.classList
      expect(cls.contains('theme-solarized-light')).toBe(true)
      expect(cls.contains('dark')).toBe(false)
      expect(themeSelect).toHaveValue('solarized-light')
    })

    it('selecting solarized-dark persists and applies .dark + theme-solarized-dark', async () => {
      const { user, themeSelect } = await openAppearance()
      await user.selectOptions(themeSelect, 'solarized-dark')

      await waitFor(() => {
        expect(localStorage.getItem('theme-preference')).toBe('solarized-dark')
      })
      const cls = document.documentElement.classList
      expect(cls.contains('dark')).toBe(true)
      expect(cls.contains('theme-solarized-dark')).toBe(true)
      expect(cls.contains('theme-solarized-light')).toBe(false)
      expect(themeSelect).toHaveValue('solarized-dark')
    })

    it('selecting dracula persists and applies .dark + theme-dracula', async () => {
      const { user, themeSelect } = await openAppearance()
      await user.selectOptions(themeSelect, 'dracula')

      await waitFor(() => {
        expect(localStorage.getItem('theme-preference')).toBe('dracula')
      })
      const cls = document.documentElement.classList
      expect(cls.contains('dark')).toBe(true)
      expect(cls.contains('theme-dracula')).toBe(true)
      expect(themeSelect).toHaveValue('dracula')
    })

    it('selecting one-dark-pro persists and applies .dark + theme-one-dark-pro', async () => {
      const { user, themeSelect } = await openAppearance()
      await user.selectOptions(themeSelect, 'one-dark-pro')

      await waitFor(() => {
        expect(localStorage.getItem('theme-preference')).toBe('one-dark-pro')
      })
      const cls = document.documentElement.classList
      expect(cls.contains('dark')).toBe(true)
      expect(cls.contains('theme-one-dark-pro')).toBe(true)
      expect(themeSelect).toHaveValue('one-dark-pro')
    })

    it('switching from one custom theme to another removes the previous theme class', async () => {
      const { user, themeSelect } = await openAppearance()
      await user.selectOptions(themeSelect, 'dracula')
      await waitFor(() => {
        expect(document.documentElement.classList.contains('theme-dracula')).toBe(true)
      })

      await user.selectOptions(themeSelect, 'solarized-light')
      await waitFor(() => {
        expect(localStorage.getItem('theme-preference')).toBe('solarized-light')
      })
      const cls = document.documentElement.classList
      expect(cls.contains('theme-dracula')).toBe(false)
      expect(cls.contains('dark')).toBe(false)
      expect(cls.contains('theme-solarized-light')).toBe(true)
    })

    it('initialises the select value from a persisted custom theme', async () => {
      localStorage.setItem('theme-preference', 'dracula')
      const user = userEvent.setup()
      render(<SettingsView />)
      const appearanceTab = screen.getByRole('tab', { name: t('settings.tabAppearance') })
      await user.click(appearanceTab)

      const themeSelect = screen.getByLabelText(t('settings.themeLabel'))
      expect(themeSelect).toHaveValue('dracula')
      expect(document.documentElement.classList.contains('theme-dracula')).toBe(true)
      expect(document.documentElement.classList.contains('dark')).toBe(true)
    })
  })

  // ── week-start preference Select ─────────────────────────────
  describe('week-start preference', () => {
    beforeEach(() => {
      localStorage.removeItem('week-start-preference')
    })

    async function openGeneral() {
      const user = userEvent.setup()
      render(<SettingsView />)
      await user.click(screen.getByRole('tab', { name: t('settings.tabGeneral') }))
      return user
    }

    it('renders a week-start Select labelled and defaulting to Monday', async () => {
      await openGeneral()

      const select = screen.getByLabelText(t('settings.weekStartLabel'))
      expect(select).toBeInTheDocument()
      // Hook default is 1 (Monday). Coerced to '1' for the Select.
      expect(select).toHaveValue('1')
    })

    it('renders both Monday and Sunday options', async () => {
      await openGeneral()
      expect(
        screen.getByRole('option', { name: t('settings.weekStartMonday') }),
      ).toBeInTheDocument()
      expect(
        screen.getByRole('option', { name: t('settings.weekStartSunday') }),
      ).toBeInTheDocument()
    })

    it('changing the value writes "0" to localStorage when Sunday is picked', async () => {
      const user = await openGeneral()
      const select = screen.getByLabelText(t('settings.weekStartLabel'))

      await user.selectOptions(select, '0')

      await waitFor(() => {
        expect(localStorage.getItem('week-start-preference')).toBe('0')
      })
      // Hook re-reads via the synthetic storage event — the select
      // reflects the new value.
      expect(select).toHaveValue('0')
    })

    it('changing the value writes "1" to localStorage when Monday is picked', async () => {
      // Pre-seed Sunday so we can assert the round-trip back to Monday.
      localStorage.setItem('week-start-preference', '0')
      const user = await openGeneral()
      const select = screen.getByLabelText(t('settings.weekStartLabel'))
      expect(select).toHaveValue('0')

      await user.selectOptions(select, '1')

      await waitFor(() => {
        expect(localStorage.getItem('week-start-preference')).toBe('1')
      })
      expect(select).toHaveValue('1')
    })

    it('initialises the select value from a persisted Sunday preference', async () => {
      localStorage.setItem('week-start-preference', '0')
      await openGeneral()
      expect(screen.getByLabelText(t('settings.weekStartLabel'))).toHaveValue('0')
    })

    it('changing the day shows it in the select and raises no toast', async () => {
      const user = await openGeneral()
      const select = screen.getByLabelText(t('settings.weekStartLabel'))

      await user.selectOptions(select, '0')
      await waitFor(() => {
        expect(select).toHaveValue('0')
      })

      await user.selectOptions(select, '1')
      await waitFor(() => {
        expect(select).toHaveValue('1')
      })
      expect(toast.success).not.toHaveBeenCalled()
    })
  })

  // DISPLAY-ONLY journal date format picker.
  describe('journal date format (#1448)', () => {
    beforeEach(() => {
      localStorage.removeItem('journal-date-format')
    })

    async function openGeneral() {
      const user = userEvent.setup()
      render(<SettingsView />)
      await user.click(screen.getByRole('tab', { name: t('settings.tabGeneral') }))
      return user
    }

    it('renders a journal-date-format Select defaulting to the localized preset', async () => {
      await openGeneral()
      const select = screen.getByLabelText(t('settings.journalDateFormatLabel'))
      expect(select).toBeInTheDocument()
      // Default is the existing localized rendering — the no-change baseline.
      expect(select).toHaveValue('locale')
    })

    it('changing the value persists the chosen format token to localStorage', async () => {
      const user = await openGeneral()
      const select = screen.getByLabelText(t('settings.journalDateFormatLabel'))

      await user.selectOptions(select, 'MMMM d, yyyy')

      await waitFor(() => {
        expect(localStorage.getItem('journal-date-format')).toBe('MMMM d, yyyy')
      })
      expect(select).toHaveValue('MMMM d, yyyy')
    })

    it('initialises the select value from a persisted preference', async () => {
      localStorage.setItem('journal-date-format', 'dd/MM/yyyy')
      await openGeneral()
      expect(screen.getByLabelText(t('settings.journalDateFormatLabel'))).toHaveValue('dd/MM/yyyy')
    })

    it('changing the format shows it in the select and raises no toast', async () => {
      const user = await openGeneral()
      const select = screen.getByLabelText(t('settings.journalDateFormatLabel'))

      await user.selectOptions(select, 'MMMM d, yyyy')
      await waitFor(() => {
        expect(select).toHaveValue('MMMM d, yyyy')
      })
      expect(toast.success).not.toHaveBeenCalled()
    })

    it('the journal-date-format control is accessibly labelled (no a11y violations)', async () => {
      const user = userEvent.setup()
      const { container } = render(<SettingsView />)
      await user.click(screen.getByRole('tab', { name: t('settings.tabGeneral') }))
      // The control must be reachable by its accessible name.
      expect(screen.getByLabelText(t('settings.journalDateFormatLabel'))).toBeInTheDocument()
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })

  it('font size selector updates localStorage and CSS variable', async () => {
    const user = userEvent.setup()
    render(<SettingsView />)

    // Navigate to Appearance tab
    const appearanceTab = screen.getByRole('tab', { name: t('settings.tabAppearance') })
    await user.click(appearanceTab)

    const fontSizeSelect = screen.getByLabelText(t('settings.fontSizeLabel'))

    // Default should be medium
    expect(fontSizeSelect).toHaveValue('medium')

    // Change to large
    await user.selectOptions(fontSizeSelect, 'large')

    expect(localStorage.getItem('agaric-font-size')).toBe('large')
    expect(document.documentElement.style.getPropertyValue('--agaric-font-size')).toBe('18px')

    // Change to small
    await user.selectOptions(fontSizeSelect, 'small')

    expect(localStorage.getItem('agaric-font-size')).toBe('small')
    expect(document.documentElement.style.getPropertyValue('--agaric-font-size')).toBe('14px')
  })

  it('animation-speed selector updates localStorage and the motion scale', async () => {
    const user = userEvent.setup()
    render(<SettingsView />)

    const appearanceTab = screen.getByRole('tab', { name: t('settings.tabAppearance') })
    await user.click(appearanceTab)

    const motionSelect = screen.getByLabelText(t('settings.motionLabel'))

    // Default is "system" — no inline scale override is written.
    expect(motionSelect).toHaveValue('system')
    expect(document.documentElement.style.getPropertyValue('--motion-scale')).toBe('')
    expect(document.documentElement.getAttribute('data-motion')).toBeNull()

    // Fast → half-speed scale.
    await user.selectOptions(motionSelect, 'fast')
    expect(localStorage.getItem('agaric-motion')).toBe('fast')
    expect(document.documentElement.style.getPropertyValue('--motion-scale')).toBe('0.5')
    expect(document.documentElement.getAttribute('data-motion')).toBeNull()

    // Off → zero scale plus the hard-kill attribute.
    await user.selectOptions(motionSelect, 'off')
    expect(localStorage.getItem('agaric-motion')).toBe('off')
    expect(document.documentElement.style.getPropertyValue('--motion-scale')).toBe('0')
    expect(document.documentElement.getAttribute('data-motion')).toBe('off')

    // Back to System → the inline override and attribute are removed again.
    await user.selectOptions(motionSelect, 'system')
    expect(localStorage.getItem('agaric-motion')).toBe('system')
    expect(document.documentElement.style.getPropertyValue('--motion-scale')).toBe('')
    expect(document.documentElement.getAttribute('data-motion')).toBeNull()
  })

  // ── active tab persistence ─────────────────────────────────

  describe('active tab persistence', () => {
    it('renders with the persisted active tab on first render', () => {
      localStorage.setItem('agaric-settings-active-tab', 'keyboard')
      render(<SettingsView />)

      const keyboardTab = screen.getByRole('tab', { name: t('settings.tabKeyboard') })
      expect(keyboardTab).toHaveAttribute('aria-selected', 'true')
      expect(screen.getByTestId('keyboard-settings-tab')).toBeInTheDocument()

      const generalTab = screen.getByRole('tab', { name: t('settings.tabGeneral') })
      expect(generalTab).toHaveAttribute('aria-selected', 'false')
    })

    it('switching tab writes the new value to localStorage', async () => {
      const user = userEvent.setup()
      render(<SettingsView />)

      // Initial render persists the default tab.
      await waitFor(() => {
        expect(localStorage.getItem('agaric-settings-active-tab')).toBe('general')
      })

      const propertiesTab = screen.getByRole('tab', { name: t('settings.tabProperties') })
      await user.click(propertiesTab)

      await waitFor(() => {
        expect(localStorage.getItem('agaric-settings-active-tab')).toBe('properties')
      })

      const syncTab = screen.getByRole('tab', { name: t('settings.tabSync') })
      await user.click(syncTab)

      await waitFor(() => {
        expect(localStorage.getItem('agaric-settings-active-tab')).toBe('sync')
      })
    })

    it('falls back to general when the persisted value is not a known tab', () => {
      localStorage.setItem('agaric-settings-active-tab', 'not-a-real-tab')
      render(<SettingsView />)

      const generalTab = screen.getByRole('tab', { name: t('settings.tabGeneral') })
      expect(generalTab).toHaveAttribute('aria-selected', 'true')
      expect(screen.getByLabelText(t('settings.languageLabel'))).toBeInTheDocument()
    })
  })

  // ── URL deep-link support ─────────────────────────────────

  describe('URL deep-link support', () => {
    it('initialises the active tab from the ?settings= query param', async () => {
      window.history.replaceState(null, '', '/?settings=keyboard')
      render(<SettingsView />)

      const keyboardTab = screen.getByRole('tab', { name: t('settings.tabKeyboard') })
      expect(keyboardTab).toHaveAttribute('aria-selected', 'true')
      expect(screen.getByTestId('keyboard-settings-tab')).toBeInTheDocument()
    })

    it.each(OLD_TAB_LANDINGS)('?settings=%s lands on the %s tab', (oldId, landing) => {
      window.history.replaceState(null, '', `/?settings=${oldId}`)
      render(<SettingsView />)

      expectTabSelected(landing)
      expect(new URLSearchParams(window.location.search).get('settings')).toBe(landing)
    })

    it.each(OLD_TAB_LANDINGS)('a stored %s tab reopens on the %s tab', (oldId, landing) => {
      localStorage.setItem('agaric-settings-active-tab', oldId)
      render(<SettingsView />)

      expectTabSelected(landing)
    })

    it('URL value takes precedence over localStorage', () => {
      localStorage.setItem('agaric-settings-active-tab', 'sync')
      window.history.replaceState(null, '', '/?settings=keyboard')
      render(<SettingsView />)

      const keyboardTab = screen.getByRole('tab', { name: t('settings.tabKeyboard') })
      expect(keyboardTab).toHaveAttribute('aria-selected', 'true')
    })

    it('falls back to localStorage when the URL value is invalid', () => {
      localStorage.setItem('agaric-settings-active-tab', 'sync')
      window.history.replaceState(null, '', '/?settings=not-a-real-tab')
      render(<SettingsView />)

      const syncTab = screen.getByRole('tab', { name: t('settings.tabSync') })
      expect(syncTab).toHaveAttribute('aria-selected', 'true')
    })

    it('falls back to general when both URL and localStorage are invalid', () => {
      localStorage.setItem('agaric-settings-active-tab', 'still-not-real')
      window.history.replaceState(null, '', '/?settings=garbage')
      render(<SettingsView />)

      const generalTab = screen.getByRole('tab', { name: t('settings.tabGeneral') })
      expect(generalTab).toHaveAttribute('aria-selected', 'true')
    })

    it('switching tabs writes the new value into the URL via replaceState', async () => {
      const user = userEvent.setup()
      const initialHistoryLength = window.history.length
      render(<SettingsView />)

      // Initial render mirrors the default tab into the URL.
      await waitFor(() => {
        expect(window.location.search).toBe('?settings=general')
      })

      const propertiesTab = screen.getByRole('tab', { name: t('settings.tabProperties') })
      await user.click(propertiesTab)

      await waitFor(() => {
        expect(window.location.search).toBe('?settings=properties')
      })

      const syncTab = screen.getByRole('tab', { name: t('settings.tabSync') })
      await user.click(syncTab)

      await waitFor(() => {
        expect(window.location.search).toBe('?settings=sync')
      })

      // History length should not grow — every tab click is a replaceState,
      // never a pushState. Otherwise the user has to mash Back N times to
      // escape Settings.
      expect(window.history.length).toBe(initialHistoryLength)
    })

    it('removes the ?settings= query param on unmount', () => {
      window.history.replaceState(null, '', '/?settings=keyboard&foo=bar')
      const { unmount } = render(<SettingsView />)

      // While mounted the param is still there.
      expect(new URLSearchParams(window.location.search).get('settings')).toBe('keyboard')

      unmount()

      const params = new URLSearchParams(window.location.search)
      expect(params.has('settings')).toBe(false)
      // Other params are preserved.
      expect(params.get('foo')).toBe('bar')
    })

    it('has no a11y violations when initialised from a URL deep link', async () => {
      window.history.replaceState(null, '', '/?settings=keyboard')
      const { container } = render(<SettingsView />)

      await waitFor(
        async () => {
          const results = await axe(container)
          expect(results).toHaveNoViolations()
        },
        { timeout: 5000 },
      )
    })
  })

  // ── #734: pending-tab handoff slot ───────────────────────────────────
  // `agaric://settings/<tab>` (and the welcome modal's actions) write
  // `useNavigationStore.pendingSettingsTab` BEFORE flipping the view. The
  // panel subscribes while mounted, so the request lands even when
  // Settings is already open — the localStorage / `?settings=` mechanisms
  // only run in the useState initializer and need a remount.

  describe('pending settings tab (deep link while already open, #734)', () => {
    it('switches the active tab when the slot is written while mounted', async () => {
      render(<SettingsView />)
      expect(screen.getByTestId('settings-panel-general')).toBeInTheDocument()

      useNavigationStore.getState().setPendingSettingsTab('sync')

      await waitFor(() => {
        expect(screen.getByTestId('settings-panel-sync')).toBeInTheDocument()
      })
      expect(screen.getByTestId('device-management')).toBeInTheDocument()
      // One-shot: consumed and cleared.
      expect(useNavigationStore.getState().pendingSettingsTab).toBeNull()
    })

    it('two deep links in quick succession both land — the LAST one wins', async () => {
      // The consume effect clears the slot only when it still holds the
      // value that effect run consumed, so a second request written while
      // the first is in flight is processed by its own effect run instead
      // of being swallowed by an unconditional null write.
      render(<SettingsView />)

      useNavigationStore.getState().setPendingSettingsTab('sync')
      useNavigationStore.getState().setPendingSettingsTab('keyboard')

      await waitFor(() => {
        expect(screen.getByTestId('settings-panel-keyboard')).toBeInTheDocument()
      })
      expect(useNavigationStore.getState().pendingSettingsTab).toBeNull()
    })

    it('consumes a slot written BEFORE mount, outranking a stale URL param', async () => {
      // A lingering `?settings=general` param (the open view mirrors its
      // own tab into the URL) must not swallow the deep-link request.
      window.history.replaceState(null, '', '/?settings=general')
      useNavigationStore.getState().setPendingSettingsTab('keyboard')

      render(<SettingsView />)

      await waitFor(() => {
        expect(screen.getByTestId('settings-panel-keyboard')).toBeInTheDocument()
      })
      expect(useNavigationStore.getState().pendingSettingsTab).toBeNull()
    })

    it('lands on the Spaces tab, as the space switcher requests (#5362)', async () => {
      render(<SettingsView />)

      useNavigationStore.getState().setPendingSettingsTab('spaces')

      await waitFor(() => {
        expect(screen.getByTestId('settings-panel-spaces')).toBeInTheDocument()
      })
      expect(screen.getByTestId('spaces-settings-tab')).toBeInTheDocument()
      expect(screen.getByRole('tab', { name: t('settings.tabSpaces') })).toHaveAttribute(
        'aria-selected',
        'true',
      )
    })

    it.each(OLD_TAB_LANDINGS)(
      'a deep link to %s while Settings is open lands on the %s tab',
      async (oldId, landing) => {
        // Start elsewhere so a link that lands on General still has to move.
        localStorage.setItem('agaric-settings-active-tab', landing === 'help' ? 'keyboard' : 'help')
        render(<SettingsView />)

        useNavigationStore.getState().setPendingSettingsTab(oldId)

        await waitFor(() => {
          expectTabSelected(landing)
        })
        expect(useNavigationStore.getState().pendingSettingsTab).toBeNull()
      },
    )

    it('drops unknown tab names but still clears the slot', async () => {
      render(<SettingsView />)

      useNavigationStore.getState().setPendingSettingsTab('not-a-tab')

      await waitFor(() => {
        expect(useNavigationStore.getState().pendingSettingsTab).toBeNull()
      })
      // Still on the default tab — no crash, no bogus panel.
      expect(screen.getByTestId('settings-panel-general')).toBeInTheDocument()
    })

    it('mirrors the consumed tab into localStorage + URL like a user click', async () => {
      render(<SettingsView />)

      useNavigationStore.getState().setPendingSettingsTab('sync')

      await waitFor(() => {
        expect(screen.getByTestId('settings-panel-sync')).toBeInTheDocument()
      })
      expect(localStorage.getItem('agaric-settings-active-tab')).toBe('sync')
      expect(new URLSearchParams(window.location.search).get('settings')).toBe('sync')
    })

    it('has no a11y violations after a pending-tab switch', async () => {
      const { container } = render(<SettingsView />)

      useNavigationStore.getState().setPendingSettingsTab('sync')
      await waitFor(() => {
        expect(screen.getByTestId('settings-panel-sync')).toBeInTheDocument()
      })

      await waitFor(
        async () => {
          const results = await axe(container)
          expect(results).toHaveNoViolations()
        },
        { timeout: 5000 },
      )
    })
  })

  it('has no a11y violations', async () => {
    const { container } = render(<SettingsView />)

    await waitFor(async () => {
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })

  it('renders Keyboard tab', () => {
    render(<SettingsView />)

    const keyboardTab = screen.getByRole('tab', { name: t('settings.tabKeyboard') })
    expect(keyboardTab).toBeInTheDocument()
  })

  it('shows KeyboardTab when keyboard tab is clicked', async () => {
    const user = userEvent.setup()
    render(<SettingsView />)

    const keyboardTab = screen.getByRole('tab', { name: t('settings.tabKeyboard') })
    await user.click(keyboardTab)

    expect(keyboardTab).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByTestId('keyboard-settings-tab')).toBeInTheDocument()
    expect(screen.getByText('Keyboard Settings Content')).toBeInTheDocument()
  })

  // ── Launch-on-login toggle (General tab) ──────────────────

  describe('Launch-on-login toggle', () => {
    it('hides the toggle on mobile / browser-dev when the plugin rejects', async () => {
      // Default `beforeEach` already rejects `isEnabled()` with
      // "autostart unavailable", simulating Android / iOS where the
      // plugin is `#[cfg(desktop)]`-gated out of the build, or browser
      // dev with no `__TAURI_INTERNALS__`.
      render(<SettingsView />)

      // The General tab is the default — no click required.
      await waitFor(() => {
        expect(mockIsEnabled).toHaveBeenCalled()
      })
      // Toggle row must not render — the user can't talk to the plugin.
      expect(
        screen.queryByRole('switch', { name: t('settings.autostart.label') }),
      ).not.toBeInTheDocument()
      // The sibling rows stay visible — only the autostart row is hidden.
      expect(screen.getByLabelText(t('settings.languageLabel'))).toBeInTheDocument()
    })

    it('renders the toggle on desktop and reads the initial state (disabled)', async () => {
      mockIsEnabled.mockReset()
      mockIsEnabled.mockResolvedValue(false)
      render(<SettingsView />)

      const toggle = await screen.findByRole('switch', {
        name: t('settings.autostart.label'),
      })
      expect(toggle).toBeInTheDocument()
      // Radix Switch surfaces state via aria-checked.
      expect(toggle).toHaveAttribute('aria-checked', 'false')
      // The description copy lands alongside the label.
      expect(screen.getByText(t('settings.autostart.description'))).toBeInTheDocument()
    })

    it('renders the toggle on desktop and reads the initial state (enabled)', async () => {
      mockIsEnabled.mockReset()
      mockIsEnabled.mockResolvedValue(true)
      render(<SettingsView />)

      const toggle = await screen.findByRole('switch', {
        name: t('settings.autostart.label'),
      })
      expect(toggle).toHaveAttribute('aria-checked', 'true')
    })

    it('calls enable() when the user flips the toggle on', async () => {
      mockIsEnabled.mockReset()
      mockIsEnabled.mockResolvedValue(false)
      mockEnable.mockResolvedValue(undefined)
      const user = userEvent.setup()
      render(<SettingsView />)

      const toggle = await screen.findByRole('switch', {
        name: t('settings.autostart.label'),
      })
      await user.click(toggle)

      await waitFor(() => {
        expect(mockEnable).toHaveBeenCalledOnce()
      })
      expect(mockDisable).not.toHaveBeenCalled()
      // Optimistic update — the toggle reflects the new state.
      expect(toggle).toHaveAttribute('aria-checked', 'true')
    })

    it('calls disable() when the user flips the toggle off', async () => {
      mockIsEnabled.mockReset()
      mockIsEnabled.mockResolvedValue(true)
      mockDisable.mockResolvedValue(undefined)
      const user = userEvent.setup()
      render(<SettingsView />)

      const toggle = await screen.findByRole('switch', {
        name: t('settings.autostart.label'),
      })
      await user.click(toggle)

      await waitFor(() => {
        expect(mockDisable).toHaveBeenCalledOnce()
      })
      expect(mockEnable).not.toHaveBeenCalled()
      expect(toggle).toHaveAttribute('aria-checked', 'false')
    })

    it('reverts the optimistic update and toasts the failure when enable() rejects', async () => {
      mockIsEnabled.mockReset()
      mockIsEnabled.mockResolvedValue(false)
      // Ipc-error-path-coverage: the new component test must
      // include at least one mockRejectedValue* path.
      mockEnable.mockRejectedValueOnce(new Error('IPC denied'))
      const user = userEvent.setup()
      render(<SettingsView />)

      const toggle = await screen.findByRole('switch', {
        name: t('settings.autostart.label'),
      })
      await user.click(toggle)

      await waitFor(() => {
        expect(toast.error).toHaveBeenCalledWith(t('settings.autostart.toggleFailed'))
      })
      // Toggle must revert to the previous state — never lie about
      // the underlying setting.
      expect(toggle).toHaveAttribute('aria-checked', 'false')
    })

    it('reverts and toasts the failure when disable() rejects', async () => {
      mockIsEnabled.mockReset()
      mockIsEnabled.mockResolvedValue(true)
      mockDisable.mockRejectedValueOnce(new Error('IPC denied'))
      const user = userEvent.setup()
      render(<SettingsView />)

      const toggle = await screen.findByRole('switch', {
        name: t('settings.autostart.label'),
      })
      await user.click(toggle)

      await waitFor(() => {
        expect(toast.error).toHaveBeenCalledWith(t('settings.autostart.toggleFailed'))
      })
      expect(toggle).toHaveAttribute('aria-checked', 'true')
    })
  })
})
