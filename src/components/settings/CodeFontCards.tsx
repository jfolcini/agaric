/**
 * CodeFontCards — the *Code typeface* choice, each card a sample in its own face;
 * *Other…* has a field for the name of a font on the device.
 */

import type React from 'react'
import { useTranslation } from 'react-i18next'

import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { SettingRow, settingDescriptionId } from '@/components/ui/setting-row'
import { ToggleGroup, ToggleGroupCard } from '@/components/ui/toggle-group'
import { codeFontFamily, useCodeFont } from '@/hooks/useCodeFont'
import { isMobilePlatform } from '@/lib/platform'

const CODE_FONT_CARDS = [
  { value: 'default', label: 'settings.noteFontSystem' },
  { value: 'jetbrains-mono', label: 'settings.codeFontJetBrainsMono' },
  { value: 'other', label: 'settings.codeFontOther' },
] as const

const NAME_ID = 'code-font-name'

export function CodeFontCards(): React.ReactElement {
  const { t } = useTranslation()
  const { codeFont, setCodeFont } = useCodeFont()
  // Nobody installs a font on Android, so there is none to name.
  const cards = isMobilePlatform()
    ? CODE_FONT_CARDS.filter(({ value }) => value !== 'other')
    : CODE_FONT_CARDS
  return (
    <SettingRow
      stacked
      label={<span id="code-font-label">{t('settings.codeFontLabel')}</span>}
      description={<span id="code-font-description">{t('settings.codeFontHelp')}</span>}
    >
      <ToggleGroup
        type="single"
        variant="cards"
        aria-labelledby="code-font-label"
        aria-describedby="code-font-description"
        value={codeFont.face}
        onValueChange={(next) => {
          const picked = cards.find(({ value }) => value === next)
          if (picked !== undefined) setCodeFont({ ...codeFont, face: picked.value })
        }}
      >
        {cards.map(({ value, label }) => (
          <ToggleGroupCard key={value} value={value} label={t(label)}>
            <span
              className="flex h-20 flex-col justify-center gap-1 overflow-hidden rounded-md border bg-background px-3 text-start text-foreground"
              style={{ fontFamily: codeFontFamily({ ...codeFont, face: value }) }}
            >
              <span className="text-2xl leading-none font-semibold">Aa</span>
              {/* The letters a code font keeps apart. */}
              <span className="text-sm font-normal whitespace-nowrap">{'{ 0O 1lI }'}</span>
            </span>
          </ToggleGroupCard>
        ))}
      </ToggleGroup>
      {codeFont.face === 'other' && (
        <div className="mt-3 max-w-sm space-y-1.5">
          <Label htmlFor={NAME_ID} muted={false} className="block">
            {t('settings.codeFontNameLabel')}
          </Label>
          <Input
            id={NAME_ID}
            aria-describedby={settingDescriptionId(NAME_ID)}
            autoComplete="off"
            spellCheck={false}
            value={codeFont.name}
            onChange={(e) => setCodeFont({ face: 'other', name: e.target.value })}
          />
          <p id={settingDescriptionId(NAME_ID)} className="text-xs text-muted-foreground">
            {t('settings.codeFontNameHelp')}
          </p>
        </div>
      )}
    </SettingRow>
  )
}
