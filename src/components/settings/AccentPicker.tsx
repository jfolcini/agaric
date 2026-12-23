/**
 * AccentPicker — the *Accent* choice: the theme's own colours, the active
 * space's colour, or one of the seven.
 */

import type React from 'react'
import { useTranslation } from 'react-i18next'

import { ColorSwatchPicker } from '@/components/ui/color-swatch-picker'
import { SettingRow } from '@/components/ui/setting-row'
import { useAccent } from '@/hooks/useAccent'
import { ACCENTS } from '@/lib/preferences'
import { TAG_COLOR_PRESETS } from '@/lib/tag-colors'

export function AccentPicker(): React.ReactElement {
  const { t } = useTranslation()
  const { accent, setAccent } = useAccent()
  return (
    <SettingRow stacked label={t('settings.accentLabel')} description={t('settings.accentHelp')}>
      <ColorSwatchPicker
        aria-label={t('settings.accentLabel')}
        namedChoices={[
          { value: 'default', label: t('settings.accentDefault') },
          { value: 'space', label: t('settings.accentSpace') },
        ]}
        swatches={TAG_COLOR_PRESETS.map(({ name, value }) => ({
          value,
          label: t(`tagList.color.${name}`),
          color: `var(--${value})`,
        }))}
        tooltips
        value={accent}
        onValueChange={(next) => {
          const picked = ACCENTS.find((a) => a === next)
          if (picked !== undefined) setAccent(picked)
        }}
      />
    </SettingRow>
  )
}
