/**
 * Every `SettingRow` a Settings section shows is in the search list, and the
 * list names no row that is gone. The sections are the real ones here, each with
 * all its rows: a desktop, with a sync address and the Markdown mirror off.
 */

import { invoke } from '@tauri-apps/api/core'
import { render, screen, waitFor } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { mockInvokeCommands } from '@/__tests__/helpers/invoke'
import { SettingsView } from '@/components/pages/SettingsView'
import { t } from '@/lib/i18n'
import { SETTINGS_INDEX, SETTINGS_TAB_LABEL_KEYS } from '@/lib/settings-index'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { seedBlocks } from '@/lib/tauri-mock/seed'
import type { SettingsTab } from '@/types/settings-tab'

vi.mock('@tauri-apps/plugin-autostart', () => ({ isEnabled: async () => false }))

beforeEach(() => {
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
    const shown = [...document.querySelectorAll('[data-slot="setting-row"]')].map(
      (row) => row.querySelector('label, p')?.textContent,
    )
    const listed = SETTINGS_INDEX.filter((entry) => entry.tab === tab)
      .filter((entry) => entry.labelKey !== SETTINGS_TAB_LABEL_KEYS[tab])
      .map((entry) => t(entry.labelKey))
    expect(new Set(shown)).toEqual(new Set(listed))
  })
  expect(await axe(container)).toHaveNoViolations()
})
