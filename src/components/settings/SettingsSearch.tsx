/**
 * SettingsSearch — the field above the Settings sections. The settings it finds
 * take the sections' place while something is typed; the sections (`children`)
 * stay outside the `Command`, so they keep their own arrow keys.
 */

import type React from 'react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Command, CommandItem, CommandList, CommandSearchInput } from '@/components/ui/command'
import { useKeyboardHints } from '@/hooks/useKeyboardHints'
import { isMobilePlatform } from '@/lib/platform'
import { searchSettings, SETTINGS_TAB_LABEL_KEYS, type SettingEntry } from '@/lib/settings-index'
import type { SettingsTab } from '@/types/settings-tab'

interface SettingsSearchProps {
  readonly hidden: ReadonlySet<SettingsTab>
  readonly onChoose: (entry: SettingEntry) => void
  readonly children: React.ReactNode
}

export function SettingsSearch({
  hidden,
  onChoose,
  children,
}: SettingsSearchProps): React.ReactElement {
  const { t } = useTranslation()
  const keyboardHints = useKeyboardHints()
  const [query, setQuery] = useState('')
  const typed = query.trim()
  const searching = typed !== ''
  const found = searchSettings(typed).filter(
    (entry) =>
      !hidden.has(entry.tab) &&
      !(entry.desktopOnly && isMobilePlatform()) &&
      (entry.keyboardHints ?? keyboardHints) === keyboardHints,
  )

  return (
    <div className="space-y-4">
      <Command
        shouldFilter={false}
        label={t('settings.search.label')}
        className="h-auto gap-2 overflow-visible bg-transparent"
      >
        <CommandSearchInput
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t('settings.search.label')}
          aria-label={t('settings.search.label')}
          aria-expanded={found.length > 0}
        />
        {searching && found.length === 0 && (
          <output className="block py-2 text-sm text-muted-foreground">
            {t('settings.search.empty', { query: typed })}
          </output>
        )}
        {/* A desktop's rail is pinned, so a list longer than the window scrolls by itself. */}
        {found.length > 0 && (
          <CommandList
            label={t('settings.search.label')}
            className="max-h-none md:max-h-[calc(100dvh-10rem)]"
          >
            {found.map((entry) => {
              const section = SETTINGS_TAB_LABEL_KEYS[entry.tab]
              return (
                <CommandItem
                  key={entry.labelKey}
                  value={entry.labelKey}
                  onSelect={() => {
                    setQuery('')
                    onChoose(entry)
                  }}
                  className="flex-col items-start justify-center"
                >
                  <span>{t(entry.labelKey)}</span>
                  {entry.labelKey !== section && (
                    <span className="text-xs text-muted-foreground">{t(section)}</span>
                  )}
                </CommandItem>
              )
            })}
          </CommandList>
        )}
      </Command>
      {!searching && children}
    </div>
  )
}
