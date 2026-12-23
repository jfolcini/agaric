/**
 * LookCards — the *Look* choice, each card a small page in that look, light or dark
 * as the app is.
 */

import type React from 'react'
import { useTranslation } from 'react-i18next'

import { NOTE_FONT_CARDS } from '@/components/settings/NoteFontCards'
import { SettingRow } from '@/components/ui/setting-row'
import { ToggleGroup, ToggleGroupCard } from '@/components/ui/toggle-group'
import { useLook } from '@/hooks/useLook'
import { useTheme } from '@/hooks/useTheme'
import { LOOKS } from '@/lib/looks'
import { LOOK_NAMES, type Look } from '@/lib/preferences'
import { cn } from '@/lib/utils'

/** A spore print at a tile's size, where the day's own drawing would be noise. */
const PRINT = Array.from({ length: 72 }, (_, i) => {
  const angle = (i / 72) * Math.PI * 2
  const at = (radius: number) =>
    `${(Math.cos(angle) * radius).toFixed(1)} ${(Math.sin(angle) * radius).toFixed(1)}`
  return `M${at(i % 2 === 0 ? 6 : 22)}L${at(44)}`
}).join('')

const CORNER = 'absolute top-0 right-0 size-12'

/** Each look's own small drawing, and how it sets a title. */
const CARDS: Record<Look, { drawing: React.ReactNode; title: string }> = {
  plain: { drawing: null, title: 'font-semibold' },
  spore: {
    drawing: (
      <svg
        viewBox="-46 0 46 46"
        className={cn(CORNER, 'stroke-date-due-foreground opacity-60')}
        strokeWidth="0.9"
      >
        <path d={PRINT} />
      </svg>
    ),
    title: 'font-semibold',
  },
  'fly-agaric': {
    drawing: (
      <svg viewBox="-46 -46 46 46" className={cn(CORNER, 'top-auto bottom-0 fill-brand')}>
        <circle r="42" />
        <path
          d="M-14-9h.01M-27-6h.01M-20-22h.01M-6-24h.01M-34-16h.01M-12-35h.01M-28-27h.01M-3-9h.01"
          className="stroke-background dark:stroke-foreground"
          strokeWidth="6"
          strokeLinecap="round"
        />
      </svg>
    ),
    title: 'font-bricolage font-extrabold',
  },
  foxfire: {
    drawing: (
      <svg viewBox="0 0 46 46" className={cn(CORNER, 'top-auto bottom-0 fill-brand stroke-brand')}>
        <path
          d="M13 46Q16 34 14 24M29 46Q25 28 29 13M39 46Q37 38 39 32"
          fill="none"
          strokeWidth="1.5"
        />
        <path
          stroke="none"
          d="M6 25Q7 15 14 15T22 25Q14 28 6 25ZM18 14Q19 2 29 2T40 14Q29 18 18 14ZM33 33Q34 26 39 26T45 33Q39 35 33 33Z"
        />
      </svg>
    ),
    title: 'font-normal tracking-tight',
  },
}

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
                NOTE_FONT_CARDS.find(({ value }) => value === LOOKS[name].noteFont)?.face,
              )}
            >
              {CARDS[name].drawing}
              <span className={cn('text-2xl leading-none', CARDS[name].title)}>Aa</span>
              <span className="text-sm font-normal">{t('settings.noteFontSample')}</span>
            </span>
          </ToggleGroupCard>
        ))}
      </ToggleGroup>
    </SettingRow>
  )
}
