/**
 * Every `SettingRow` a Settings section shows is in the search list, and the
 * list names no row that is gone. The sections are the real ones here, each with
 * all its rows: a desktop, with a sync address and the Markdown mirror off.
 */

import { invoke } from '@tauri-apps/api/core'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { mockInvokeCommands } from '@/__tests__/helpers/invoke'
import { SettingsView } from '@/components/pages/SettingsView'
import { useIsTouch } from '@/hooks/useIsTouch'
import { settingRowLabel } from '@/hooks/useLandOnSetting'
import { t } from '@/lib/i18n'
import { SETTINGS_INDEX, SETTINGS_TAB_LABEL_KEYS } from '@/lib/settings-index'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { seedBlocks } from '@/lib/tauri-mock/seed'
import type { SettingsTab } from '@/types/settings-tab'

vi.mock('@tauri-apps/plugin-autostart', () => ({ isEnabled: async () => false }))

vi.mock('@/hooks/useIsTouch', () => ({ useIsTouch: vi.fn(() => false) }))

beforeEach(() => {
  localStorage.clear()
  vi.mocked(useIsTouch).mockReturnValue(false)
  seedBlocks()
  vi.mocked(invoke).mockImplementation(
    mockInvokeCommands(
      { get_local_sync_address: () => ({ address: '192.168.1.20:5000', loopback: false }) },
      { fallback: async (command, args) => dispatch(command, args) },
    ),
  )
})

const TABS = Object.keys(SETTINGS_TAB_LABEL_KEYS) as SettingsTab[]

it.each(TABS)('the search list holds every row of %s, and no other', async (tab) => {
  localStorage.setItem('agaric-settings-active-tab', tab)
  const { container } = render(<SettingsView />)
  await screen.findByTestId(`settings-panel-${tab}`)
  await waitFor(() => {
    const shown = [...document.querySelectorAll('[data-slot="setting-row"]')].map(settingRowLabel)
    const listed = SETTINGS_INDEX.filter((entry) => entry.tab === tab)
      .filter((entry) => entry.labelKey !== SETTINGS_TAB_LABEL_KEYS[tab])
      .filter((entry) => entry.keyboardHints !== false)
      .map((entry) => t(entry.labelKey))
    expect(new Set(shown)).toEqual(new Set(listed))
  })
  expect(await axe(container)).toHaveNoViolations()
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
