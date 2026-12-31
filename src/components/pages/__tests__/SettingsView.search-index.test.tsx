/**
 * Every `SettingRow` a Settings section shows is in the search list, and the
 * list names no row that is gone. The sections are the real ones here, each with
 * all its rows: with a sync address and the Markdown mirror off.
 */

import { invoke } from '@tauri-apps/api/core'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { mockInvokeCommands } from '@/__tests__/helpers/invoke'
import { SettingsView } from '@/components/pages/SettingsView'
import { KeyboardTab } from '@/components/settings/KeyboardTab'
import { useIsTouch } from '@/hooks/useIsTouch'
import { settingRowLabel } from '@/hooks/useLandOnSetting'
import type { MirrorStatus } from '@/lib/bindings'
import { t } from '@/lib/i18n'
import { DEFAULT_SHORTCUTS } from '@/lib/keyboard-config/catalog'
import { isMobilePlatform } from '@/lib/platform'
import { queryClient } from '@/lib/query-client'
import { SETTINGS_INDEX, SETTINGS_TAB_LABEL_KEYS } from '@/lib/settings-index'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { seedBlocks } from '@/lib/tauri-mock/seed'
import { useNavigationStore } from '@/stores/navigation'
import type { SettingsTab } from '@/types/settings-tab'

vi.mock('@tauri-apps/plugin-autostart', () => ({
  // A phone's build has no such plugin.
  isEnabled: async () => {
    if (isMobilePlatform()) throw new Error('plugin autostart not found')
    return false
  },
}))

vi.mock('@/hooks/useIsTouch', () => ({ useIsTouch: vi.fn(() => false) }))

vi.mock('@/lib/platform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/platform')>()),
  isMobilePlatform: vi.fn(() => false),
}))

beforeEach(() => {
  localStorage.clear()
  queryClient.clear()
  vi.mocked(useIsTouch).mockReturnValue(false)
  vi.mocked(isMobilePlatform).mockReturnValue(false)
  seedBlocks()
  vi.mocked(invoke).mockImplementation(
    mockInvokeCommands(
      {
        get_local_sync_address: () => ({ address: '192.168.1.20:5000', loopback: false }),
        get_mirror_status: () => ({
          ...(dispatch('get_mirror_status', {}) as MirrorStatus),
          supported: !isMobilePlatform(),
        }),
      },
      { fallback: async (command, args) => dispatch(command, args) },
    ),
  )
})

const TABS = Object.keys(SETTINGS_TAB_LABEL_KEYS) as SettingsTab[]

const SECTIONS: Array<[SettingsTab, string]> = [
  ...TABS.map((tab): [SettingsTab, string] => [tab, 'desktop']),
  // The sections with a row that only a desktop has.
  ['general', 'phone'],
  ['appearance', 'phone'],
  ['editor', 'phone'],
  ['keyboard', 'phone'],
  ['data', 'phone'],
]

/** Open section `tab` as `device` shows it, and wait until its rows are the ones the search lists. */
async function openSection(tab: SettingsTab, device: string) {
  vi.mocked(isMobilePlatform).mockReturnValue(device === 'phone')
  localStorage.setItem('agaric-settings-active-tab', tab)
  const { container } = render(<SettingsView />)
  await screen.findByTestId(`settings-panel-${tab}`)
  const expectSameRows = () => {
    const shown = [...document.querySelectorAll('[data-slot="setting-row"]')].map(settingRowLabel)
    const listed = SETTINGS_INDEX.filter((entry) => entry.tab === tab)
      .filter((entry) => entry.labelKey !== SETTINGS_TAB_LABEL_KEYS[tab])
      .filter((entry) => entry.keyboardHints !== false)
      .filter((entry) => device === 'desktop' || !entry.desktopOnly)
      .map((entry) => t(entry.labelKey))
    expect(new Set(shown)).toEqual(new Set(listed))
  }
  await waitFor(expectSameRows)
  return { container, expectSameRows }
}

it.each(SECTIONS)(
  'the search list holds every row of %s on a %s, and no other',
  async (tab, device) => {
    const { expectSameRows } = await openSection(tab, device)
    // Again, now that the rows that wait for an answer are in: *Keep running* is one.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expectSameRows()
  },
)

it.each(SECTIONS)('%s on a %s has no a11y violations', async (tab, device) => {
  const { container, expectSameRows } = await openSection(tab, device)
  if (tab === 'keyboard') {
    // One shortcut stands for the list, which is audited below, a category at a time.
    fireEvent.change(screen.getByRole('textbox', { name: t('keyboard.filterLabel') }), {
      target: { value: t('keyboard.undoLastPageOp') },
    })
    expect(screen.getAllByTestId('kbd-keys-column')).toHaveLength(1)
  }
  expect(await axe(container)).toHaveNoViolations()
  expectSameRows()
})

it.each([...new Set(DEFAULT_SHORTCUTS.map(({ category }) => category))])(
  'the shortcuts of %s have no a11y violations',
  async (category) => {
    const { container } = render(<KeyboardTab />)
    fireEvent.change(screen.getByRole('textbox', { name: t('keyboard.filterLabel') }), {
      target: { value: t(category) },
    })
    const listed = DEFAULT_SHORTCUTS.filter((shortcut) => shortcut.category === category)
    const group = screen.getByRole('heading', { name: t(category) }).parentElement as HTMLElement
    expect(within(group).getAllByTestId('kbd-keys-column')).toHaveLength(listed.length)
    expect(await axe(container)).toHaveNoViolations()
  },
)

it('lands on the row the command palette asks for, before it is open and while it is', async () => {
  onTestFinished(() => void vi.unstubAllGlobals())
  // The test DOM has no layout: new content stands in for the resize it makes.
  vi.stubGlobal(
    'ResizeObserver',
    class {
      private readonly content: MutationObserver
      constructor(resized: ResizeObserverCallback) {
        this.content = new MutationObserver(() => resized([], this))
      }
      observe(el: Element) {
        this.content.observe(el, { childList: true, subtree: true })
      }
      unobserve() {}
      disconnect() {
        this.content.disconnect()
      }
    },
  )
  const landed = () => {
    const rows = [...document.querySelectorAll('[data-slot="setting-row"][data-landed]')]
    return rows.map(settingRowLabel)
  }
  const ask = (key: string) => {
    const setting = SETTINGS_INDEX.find(({ labelKey }) => labelKey === key)
    act(() => useNavigationStore.getState().setPendingSetting(setting ?? null))
  }
  ask('data.snapshotLabel')
  render(<SettingsView />)
  await waitFor(() => expect(landed()).toEqual([t('data.snapshotLabel')]))
  expect(useNavigationStore.getState().pendingSetting).toBeNull()
  ask('settings.zoomLabel')
  await waitFor(() => expect(landed()).toEqual([t('settings.zoomLabel')]))
})

it.each([
  ['Shortcuts and syntax', false],
  ['Writing guide', true],
])(
  '"cheat sheet" finds the reference as %s, the name it has on the device',
  async (label, touch) => {
    vi.mocked(useIsTouch).mockReturnValue(touch)
    const user = userEvent.setup()
    render(<SettingsView />)

    // Not typed: a key press shows the device has a keyboard (`useHasHardwareKeyboard`).
    fireEvent.change(await screen.findByRole('combobox', { name: t('settings.search.label') }), {
      target: { value: 'cheat sheet' },
    })
    const list = screen.getByRole('listbox', { name: t('settings.search.label') })
    const found = within(list).getAllByRole('option')
    expect(found).toHaveLength(1)
    expect(found[0]).toHaveTextContent(label)
    await user.click(found[0] as HTMLElement)

    expect(await screen.findByText(label)).toBeVisible()
  },
)
