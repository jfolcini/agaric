/** The space Agaric opens in: Last used (the default), or one space. Per device. */

import type React from 'react'
import { useTranslation } from 'react-i18next'

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { SettingRow, settingDescriptionId } from '@/components/ui/setting-row'
import { PREFERENCES, usePreference } from '@/lib/preferences'
import { useSpaceStore } from '@/stores/space'

/** `SelectItem` needs a non-empty value; this one stands for the stored `null`. */
const LAST_USED = '__last_used__'

const DEFAULT_SPACE_SELECT_ID = 'default-space-select'

export function OpenOnLaunchRow(): React.ReactElement {
  const { t } = useTranslation()
  const spaces = useSpaceStore((s) => s.availableSpaces)
  const [defaultSpace, setDefaultSpace] = usePreference(PREFERENCES.defaultSpace)
  return (
    <SettingRow
      label={t('settings.spaces.openOnLaunchLabel')}
      controlId={DEFAULT_SPACE_SELECT_ID}
      description={t('settings.spaces.openOnLaunchHelp')}
    >
      <Select
        value={defaultSpace ?? LAST_USED}
        onValueChange={(value) => setDefaultSpace(value === LAST_USED ? null : value)}
      >
        <SelectTrigger
          id={DEFAULT_SPACE_SELECT_ID}
          className="sm:w-48"
          aria-describedby={settingDescriptionId(DEFAULT_SPACE_SELECT_ID)}
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={LAST_USED}>{t('settings.spaces.lastUsed')}</SelectItem>
          {spaces.map((space) => (
            <SelectItem key={space.id} value={space.id}>
              {space.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </SettingRow>
  )
}
