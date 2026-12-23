/**
 * LookCards — the *Look* choice, each card a small page in that look, light or dark
 * as the app is.
 */

import type React from 'react'
import { useTranslation } from 'react-i18next'

import { NOTE_FONTS } from '@/components/settings/NoteFontCards'
import { SettingRow } from '@/components/ui/setting-row'
import { ToggleGroup, ToggleGroupCard } from '@/components/ui/toggle-group'
import { useLook } from '@/hooks/useLook'
import { useTheme } from '@/hooks/useTheme'
import { LOOKS } from '@/lib/looks'
import type { Look } from '@/lib/preferences'
import { cn } from '@/lib/utils'

const LOOK_NAMES = ['plain', 'spore'] as const satisfies readonly Look[]

/** A spore print at a tile's size, where the day's own drawing would be noise. */
const PRINT = Array.from({ length: 72 }, (_, i) => {
  const angle = (i / 72) * Math.PI * 2
  const at = (radius: number) =>
    `${(Math.cos(angle) * radius).toFixed(1)} ${(Math.sin(angle) * radius).toFixed(1)}`
  return `M${at(i % 2 === 0 ? 6 : 22)}L${at(44)}`
}).join('')

export function LookCards(): React.ReactElement {
  const { t } = useTranslation()
  const { picked, plainOnly, setLook } = useLook()
  const { theme, isDark } = useTheme()
  const themed = theme === 'light' || theme === 'dark' || theme === 'auto'
  let help = t('settings.lookHelp')
  if (!themed) help = t('settings.lookUnavailable')
  else if (plainOnly) help = t('settings.lookPlainOnly')
  return (
    <SettingRow
      stacked
      label={<span id="look-label">{t('settings.lookLabel')}</span>}
      description={<span id="look-description">{help}</span>}
    >
      <ToggleGroup
        type="single"
        variant="cards"
        aria-labelledby="look-label"
        aria-describedby="look-description"
        disabled={!themed || plainOnly}
        value={picked}
        onValueChange={(next) => {
          const look = LOOK_NAMES.find((name) => name === next)
          if (look !== undefined) setLook(look)
        }}
      >
        {LOOK_NAMES.map((name) => (
          <ToggleGroupCard
            key={name}
            value={name}
            label={t(LOOKS[name].label)}
            description={t(LOOKS[name].description)}
          >
            <span
              data-look={name}
              className={cn(
                'relative flex h-20 flex-col justify-center gap-1 overflow-hidden rounded-md border border-border bg-background px-3 text-start text-foreground forced-color-adjust-none',
                isDark ? 'dark' : 'theme-light',
                NOTE_FONTS.find(({ value }) => value === LOOKS[name].noteFont)?.face,
              )}
            >
              {name === 'spore' && (
                <svg
                  viewBox="-46 -46 92 92"
                  className="absolute top-3 -right-5 size-20 stroke-date-due-foreground opacity-60"
                  strokeWidth="0.9"
                >
                  <path d={PRINT} />
                </svg>
              )}
              <span className="text-2xl leading-none font-semibold">Aa</span>
              <span className="text-sm font-normal">{t('settings.noteFontSample')}</span>
            </span>
          </ToggleGroupCard>
        ))}
      </ToggleGroup>
    </SettingRow>
  )
}
