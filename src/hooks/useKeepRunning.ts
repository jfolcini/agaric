/**
 * useKeepRunning — *Keep running when I close the window*, the switch behind
 * the tray icon (`src-tauri/src/tray.rs`).
 *
 * One cached answer feeds its row in Settings › General and the line under the
 * reminders switch. Turning it on takes the menu's words along, because the
 * translations live here.
 */

import { useQuery } from '@tanstack/react-query'
import type { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'

import { unwrap } from '@/lib/app-error'
import { commands } from '@/lib/bindings'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { isMobilePlatform } from '@/lib/platform'
import { queryClient } from '@/lib/query-client'

const keepRunningQuery = {
  queryKey: ['keepRunning'],
  queryFn: async () => unwrap(await commands.getKeepRunning()),
}

/** The stored switch, from the cache or the backend. */
export function readKeepRunning(): Promise<boolean> {
  return queryClient.query(keepRunningQuery)
}

/**
 * Turn the switch on or off; on again puts the words of `t` on the menu. A
 * failure is said, and the switch shows what the backend has stored: off when
 * the icon could not be made.
 */
export async function setKeepRunning(enabled: boolean, t: TFunction): Promise<void> {
  queryClient.setQueryData(keepRunningQuery.queryKey, enabled)
  try {
    unwrap(
      await commands.setKeepRunning(enabled, {
        open: t('tray.open'),
        capture: t('quickCapture.dialogTitle'),
        today: t('journal.today'),
        quit: t('tray.quit'),
      }),
    )
  } catch (err) {
    logger.error('useKeepRunning', 'setting up the tray icon failed', { enabled }, err)
    await queryClient.invalidateQueries({
      queryKey: keepRunningQuery.queryKey,
      refetchType: 'all',
    })
    notify.error(t('settings.keepRunning.failed'))
  }
}

/** `enabled` is `undefined` until the backend answers, and on a phone. */
export function useKeepRunning(): {
  enabled: boolean | undefined
  setEnabled: (enabled: boolean) => Promise<void>
} {
  const { t } = useTranslation()
  const { data } = useQuery({ ...keepRunningQuery, enabled: !isMobilePlatform() }, queryClient)
  return { enabled: data, setEnabled: (enabled) => setKeepRunning(enabled, t) }
}
