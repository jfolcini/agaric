/**
 * ThemeCards — the *Theme* choice, one card per theme, each a small page in that
 * theme's own colours.
 *
 * A card wears its theme's classes, and Light's and Dark's the look, so its colours
 * are `src/index.css`'s. A token
 * a theme defines through another (`--ring`, `--icon`) reaches the card as
 * computed on `<html>`, so the preview uses only tokens every theme block sets
 * itself, and no `dark:` utility, which follows `<html>`.
 */

import { Check } from 'lucide-react'
import type React from 'react'
import { useTranslation } from 'react-i18next'

import { SettingRow } from '@/components/ui/setting-row'
import { ToggleGroup, ToggleGroupCard } from '@/components/ui/toggle-group'
import { useLook } from '@/hooks/useLook'
import { type ResolvedTheme, THEME_CLASSES, type ThemePreference, useTheme } from '@/hooks/useTheme'
import { cn } from '@/lib/utils'

const THEMES = [
  { value: 'light', label: 'settings.themeLight' },
  { value: 'dark', label: 'settings.themeDark' },
  { value: 'auto', label: 'settings.themeSystem' },
  { value: 'solarized-light', label: 'settings.themeSolarizedLight' },
  { value: 'solarized-dark', label: 'settings.themeSolarizedDark' },
  { value: 'dracula', label: 'settings.themeDracula' },
  { value: 'one-dark-pro', label: 'settings.themeOneDarkPro' },
] as const satisfies readonly { value: ThemePreference; label: string }[]

export function ThemeCards(): React.ReactElement {
  const { t } = useTranslation()
  const { theme, setTheme } = useTheme()
  return (
    <SettingRow stacked label={<span id="theme-label">{t('settings.themeLabel')}</span>}>
      <ToggleGroup
        type="single"
        variant="cards"
        aria-labelledby="theme-label"
        value={theme}
        onValueChange={(next) => {
          const picked = THEMES.find(({ value }) => value === next)
          if (picked !== undefined) setTheme(picked.value)
        }}
      >
        {THEMES.map(({ value, label }) => (
          <ToggleGroupCard key={value} value={value} label={t(label)}>
            {value === 'auto' ? (
              <span className="relative block">
                <ThemePreview theme="light" />
                <ThemePreview
                  theme="dark"
                  className="absolute inset-0 [clip-path:polygon(62%_0,100%_0,100%_100%,38%_100%)]"
                />
              </span>
            ) : (
              <ThemePreview theme={value} />
            )}
          </ToggleGroupCard>
        ))}
      </ToggleGroup>
    </SettingRow>
  )
}

function ThemePreview({
  theme,
  className,
}: {
  theme: ResolvedTheme
  className?: string
}): React.ReactElement {
  const { look } = useLook()
  const classes = THEME_CLASSES[theme]
  return (
    <span
      data-slot="theme-preview"
      data-look={theme === 'light' || theme === 'dark' ? look : undefined}
      className={cn(
        'flex h-20 w-full overflow-hidden rounded-md border border-border bg-background forced-color-adjust-none',
        // Solarized Light leaves some tokens to the light theme's.
        !classes.includes('dark') && 'theme-light',
        classes,
        className,
      )}
    >
      <span className="flex w-1/4 flex-col gap-1 border-e border-sidebar-border bg-sidebar p-1.5">
        <span className="h-1.5 rounded-full bg-sidebar-accent" />
        <span className="h-1 w-3/4 rounded-full bg-sidebar-foreground/40" />
        <span className="h-1 w-3/4 rounded-full bg-sidebar-foreground/40" />
      </span>
      <span className="flex flex-1 flex-col gap-2 p-2">
        <span className="h-1.5 w-1/2 rounded-full bg-foreground" />
        <span className="h-1 rounded-full bg-muted-foreground/60" />
        <span className="h-1 w-4/5 rounded-full bg-muted-foreground/60" />
        <span className="h-1 w-2/5 rounded-full bg-link" />
        <span className="flex items-center gap-1">
          <span className="flex size-2.5 items-center justify-center rounded-[2px] bg-task-done text-task-done-foreground">
            <Check className="size-2" strokeWidth={4} />
          </span>
          <span className="h-1 w-1/3 rounded-full bg-muted-foreground/60" />
          <span className="flex h-2.5 w-1/4 items-center rounded-[2px] bg-muted px-1">
            <span className="h-0.5 w-full rounded-full bg-muted-foreground" />
          </span>
        </span>
      </span>
    </span>
  )
}
