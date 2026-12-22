/**
 * NoteFontCards — the *Note typeface* choice, each card a sample in its own face.
 */

import type React from 'react'
import { useTranslation } from 'react-i18next'

import { settingDescriptionId } from '@/components/ui/setting-row'
import { ToggleGroup, ToggleGroupCard } from '@/components/ui/toggle-group'
import { useNoteFont } from '@/hooks/useNoteFont'
import { cn } from '@/lib/utils'

// `default` shows as Inter, today's look; picking Inter goes back to it.
const FONTS = [
  { value: 'default', label: 'settings.noteFontInter', face: 'font-sans' },
  { value: 'literata', label: 'settings.noteFontLiterata', face: 'font-literata' },
  { value: 'hyperlegible', label: 'settings.noteFontHyperlegible', face: 'font-hyperlegible' },
  { value: 'system', label: 'settings.noteFontSystem', face: 'font-system' },
] as const

export function NoteFontCards(): React.ReactElement {
  const { t } = useTranslation()
  const { noteFont, setNoteFont } = useNoteFont()
  return (
    <div className="@container space-y-3">
      <div className="space-y-1">
        <p id="note-font-label" className="text-sm font-medium">
          {t('settings.noteFontLabel')}
        </p>
        <p id={settingDescriptionId('note-font')} className="text-xs text-muted-foreground">
          {t('settings.noteFontHelp')}
        </p>
      </div>
      <ToggleGroup
        type="single"
        variant="cards"
        aria-labelledby="note-font-label"
        aria-describedby={settingDescriptionId('note-font')}
        value={noteFont}
        onValueChange={(next) => {
          const picked = FONTS.find(({ value }) => value === next)
          if (picked !== undefined) setNoteFont(picked.value)
        }}
      >
        {FONTS.map(({ value, label, face }) => (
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
    </div>
  )
}
