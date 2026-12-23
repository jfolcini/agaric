/**
 * NoteFontCards — the *Note typeface* choice, each card a sample in its own face.
 * Until one is picked, the look's is the chosen one.
 */

import type React from 'react'
import { useTranslation } from 'react-i18next'

import { SettingRow } from '@/components/ui/setting-row'
import { ToggleGroup, ToggleGroupCard } from '@/components/ui/toggle-group'
import { useNoteFont } from '@/hooks/useNoteFont'
import { useTheme } from '@/hooks/useTheme'
import { LOOKS } from '@/lib/looks'
import { cn } from '@/lib/utils'

export const NOTE_FONT_CARDS = [
  { value: 'inter', label: 'settings.noteFontInter', face: 'font-sans' },
  { value: 'literata', label: 'settings.noteFontLiterata', face: 'font-literata' },
  { value: 'hyperlegible', label: 'settings.noteFontHyperlegible', face: 'font-hyperlegible' },
  { value: 'system', label: 'settings.noteFontSystem', face: 'font-system' },
] as const

export function NoteFontCards(): React.ReactElement {
  const { t } = useTranslation()
  const { noteFont, setNoteFont } = useNoteFont()
  const { look } = useTheme()
  return (
    <SettingRow
      stacked
      label={<span id="note-font-label">{t('settings.noteFontLabel')}</span>}
      description={<span id="note-font-description">{t('settings.noteFontHelp')}</span>}
    >
      <ToggleGroup
        type="single"
        variant="cards"
        aria-labelledby="note-font-label"
        aria-describedby="note-font-description"
        value={noteFont === 'default' ? LOOKS[look].noteFont : noteFont}
        onValueChange={(next) => {
          const picked = NOTE_FONT_CARDS.find(({ value }) => value === next)
          if (picked !== undefined) setNoteFont(picked.value)
        }}
      >
        {NOTE_FONT_CARDS.map(({ value, label, face }) => (
          <ToggleGroupCard key={value} value={value} label={t(label)}>
            <span
              className={cn(
                'flex h-20 flex-col justify-center gap-1 rounded-md border bg-background px-3 text-start text-foreground',
                face,
              )}
            >
              <span className="text-2xl leading-none font-semibold">Aa</span>
              <span className="text-sm font-normal">{t('settings.noteFontSample')}</span>
            </span>
          </ToggleGroupCard>
        ))}
      </ToggleGroup>
    </SettingRow>
  )
}
