/**
 * KeepRunningRow — the *Keep running when I close the window* switch in
 * Settings › General. Desktop only: hidden while `useKeepRunning` has no answer.
 */

import type React from 'react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ToggleRow } from '@/components/ui/toggle-row'
import { useKeepRunning } from '@/hooks/useKeepRunning'

export function KeepRunningRow(): React.ReactElement | null {
  const { t } = useTranslation()
  const { enabled, setEnabled } = useKeepRunning()
  const [pending, setPending] = useState(false)

  if (enabled === undefined) return null

  return (
    <ToggleRow
      id="keep-running-toggle"
      label={t('settings.keepRunning.label')}
      description={t('settings.keepRunning.description')}
      info={t('settings.keepRunning.info')}
      checked={enabled}
      onCheckedChange={(next) => {
        setPending(true)
        void setEnabled(next).finally(() => setPending(false))
      }}
      disabled={pending}
    />
  )
}
