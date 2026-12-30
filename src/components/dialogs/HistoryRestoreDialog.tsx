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
import type { HistoryEntry, OpRef } from '@/lib/bindings'
import { takenNameReason } from '@/lib/error-display'
import { formatTimestamp } from '@/lib/format'
import { ALL_PAGES_HISTORY_ID } from '@/lib/history-utils'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { reportIpcError } from '@/lib/report-ipc-error'
import { withoutStep } from '@/stores/undo'

export interface HistoryRestoreDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** The page to restore, or every page of every space (the default). */
  page?: { id: string; title: string } | null | undefined
  /** The entry the user clicked "Restore to here" on. */
  restoreTarget: HistoryEntry | null
  /** Called after the restore, or its Undo, went in. Parent reloads the list. */
  onSuccess: () => void | Promise<void>
}

export function HistoryRestoreDialog({
  open,
  onOpenChange,
  page,
  restoreTarget,
  onSuccess,
}: HistoryRestoreDialogProps): React.ReactElement {
  const { t } = useTranslation()
  const [restoring, setRestoring] = useState(false)
  const pageId = page?.id ?? ALL_PAGES_HISTORY_ID

  /** Revert the restore's own ops, `refs`: they are reversals, which only a revert takes. */
  const undoRestore = useCallback(
    async (refs: OpRef[]) => {
      try {
        await withoutStep(commands.revertOps(refs).then(unwrap))
        notify(t('history.restoreUndone'), { duration: 1500 })
        await onSuccess()
      } catch (err) {
        logger.error('HistoryView', 'undoing a restore failed', { ops: refs.length }, err)
        notify.error(takenNameReason(err) ?? t('history.restoreUndoFailed'))
      }
    },
    [onSuccess, t],
  )

  const handleAction = useCallback(async () => {
    if (!restoreTarget) return
    setRestoring(true)
    try {
      const result = await withoutStep(
        commands.restorePageToOp(pageId, restoreTarget.device_id, restoreTarget.seq).then(unwrap),
      )
      const message = t('history.restoreSuccess', { count: result.ops_reverted })
      const refs = result.results.map((undone) => undone.new_op_ref)
      if (refs.length === 0) notify.success(message)
      else notify.undo(message, () => void undoRestore(refs), { kind: 'success' })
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
  }, [pageId, restoreTarget, onSuccess, onOpenChange, undoRestore, t])

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      titleKey="history.restoreToTitle"
      descriptionKey={page ? 'history.restorePageToDescription' : 'history.restoreAllToDescription'}
      confirmKey="history.restoreButton"
      values={{
        timestamp: restoreTarget ? formatTimestamp(restoreTarget.created_at, 'full') : '',
        page: page?.title ?? '',
      }}
      onConfirm={handleAction}
      loading={restoring}
    />
  )
}
