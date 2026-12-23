/**
 * Takes the user to a setting they searched for: once its section has rendered,
 * its row is scrolled into view, focused and tinted (`SettingRow` styles
 * `data-landed`). Until the row is there the section's title holds the focus, and
 * it keeps it when the section itself was chosen, whose name no row has.
 */

import { useEffect } from 'react'

import type { SettingsTab } from '@/types/settings-tab'

export interface SettingLanding {
  readonly tab: SettingsTab
  /** What the search listed: a row's label, or the section's name. */
  readonly label: string
}

const TINT_MS = 2000
/** A row whose data never loads, or that this device does not have. */
const GIVE_UP_MS = 5000

export function settingRowLabel(row: Element): string | undefined {
  return row.querySelector('label, p')?.textContent
}

function findRow(panel: HTMLElement, label: string): HTMLElement | undefined {
  return [...panel.querySelectorAll<HTMLElement>('[data-slot="setting-row"]')].find(
    (row) => settingRowLabel(row) === label,
  )
}

export function useLandOnSetting(landing: SettingLanding | null): void {
  useEffect(() => {
    if (landing === null) return
    document.getElementById('settings-section-title')?.focus()
    const { tab, label } = landing
    const panel = document.getElementById(`settings-panel-${tab}`)
    if (panel === null) return

    let landed: HTMLElement | undefined
    let timer = setTimeout(() => observer.disconnect(), GIVE_UP_MS)
    const land = () => {
      const row = findRow(panel, label)
      if (row === undefined) return
      row.scrollIntoView({ block: 'center' })
      if (row === landed) return
      landed = row
      row.tabIndex = -1
      row.focus()
      row.dataset['landed'] = ''
      clearTimeout(timer)
      timer = setTimeout(stop, TINT_MS)
    }
    // Rows that load late bring the row in, or push it on.
    const observer = new ResizeObserver(land)
    const stop = () => {
      clearTimeout(timer)
      observer.disconnect()
      if (landed !== undefined) delete landed.dataset['landed']
    }
    observer.observe(panel)
    land()
    return stop
  }, [landing])
}
