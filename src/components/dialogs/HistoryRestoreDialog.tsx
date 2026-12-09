/**
 * HistoryRestoreDialog — confirmation dialog wrapping the
 * `restorePageToOp` IPC. Owns the in-flight `restoring` state plus
 * the toast surface for the call. The parent supplies the
 * `restoreTarget` (the entry the user picked) and an `onSuccess`
 * callback that reloads the list.
 *
 * Extracted from `HistoryView`.
 */

import type React from 'react'
import { useCallback, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ConfirmDialog } from '@/components/dialogs/ConfirmDialog'
import { unwrap } from '@/lib/app-error'
import { commands } from '@/lib/bindings'
import type { HistoryEntry } from '@/lib/bindings'
import { takenNameReason } from '@/lib/error-display'
import { formatTimestamp } from '@/lib/format'
import { ALL_PAGES_HISTORY_ID } from '@/lib/history-utils'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { reportIpcError } from '@/lib/report-ipc-error'

export interface HistoryRestoreDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** The page to restore, or every page (the default). */
  pageId?: string | undefined
  /** The entry the user clicked "Restore to here" on. */
  restoreTarget: HistoryEntry | null
  /** Called after the IPC resolves successfully. Parent reloads the list. */
  onSuccess: () => void | Promise<void>
}

export function HistoryRestoreDialog({
  open,
  onOpenChange,
  pageId = ALL_PAGES_HISTORY_ID,
  restoreTarget,
  onSuccess,
}: HistoryRestoreDialogProps): React.ReactElement {
  const { t } = useTranslation()
  const [restoring, setRestoring] = useState(false)

  const handleAction = useCallback(async () => {
    if (!restoreTarget) return
    setRestoring(true)
    try {
      const result = unwrap(
        await commands.restorePageToOp(pageId, restoreTarget.device_id, restoreTarget.seq),
      )
      notify.success(t('history.restoreSuccess', { count: result.ops_reverted }))
      if (result.non_reversible_skipped > 0) {
        notify.warning(t('history.restoreSkipped', { count: result.non_reversible_skipped }))
      }
      await onSuccess()
    } catch (err) {
      const context = { pageId, deviceId: restoreTarget.device_id, seq: restoreTarget.seq }
      const takenName = takenNameReason(err)
      if (takenName === null) {
        reportIpcError('HistoryView', 'history.restoreFailed', err, t, context)
      } else {
        logger.warn('HistoryView', 'restore refused: a name is taken', context, err)
        notify.error(takenName)
      }
    }
    setRestoring(false)
    onOpenChange(false)
  }, [pageId, restoreTarget, onSuccess, onOpenChange, t])

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      titleKey="history.restoreToTitle"
      descriptionKey="history.restoreToDescription"
      cancelKey="history.cancelButton"
      confirmKey="history.restoreButton"
      values={{
        timestamp: restoreTarget ? formatTimestamp(restoreTarget.created_at, 'full') : '',
      }}
      variant="destructive"
      onConfirm={handleAction}
      loading={restoring}
    />
  )
}
