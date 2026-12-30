/**
 * HistoryRevertDialog — confirmation dialog wrapping the batch
 * `revertOps` IPC. Owns the in-flight `reverting` state plus the
 * toast surface for the call. The parent supplies the
 * already-sorted (newest-first) `selectedEntries` and an `onSuccess`
 * callback that performs the post-revert reload.
 *
 * Extracted from `HistoryView`.
 */

import type React from 'react'
import { useCallback, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ConfirmDialog } from '@/components/dialogs/ConfirmDialog'
import { useReversalMessage } from '@/hooks/useReversalMessage'
import { unwrap } from '@/lib/app-error'
import { commands } from '@/lib/bindings'
import type { HistoryEntry } from '@/lib/bindings'
import { takenNameReason } from '@/lib/error-display'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { reportIpcError } from '@/lib/report-ipc-error'
import { withoutStep } from '@/stores/undo'

export interface HistoryRevertDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Selected entries, sorted newest-first. */
  selectedEntries: HistoryEntry[]
  /** Called after the IPC resolves successfully. Parent reloads the list. */
  onSuccess: () => void | Promise<void>
}

export function HistoryRevertDialog({
  open,
  onOpenChange,
  selectedEntries,
  onSuccess,
}: HistoryRevertDialogProps): React.ReactElement {
  const { t } = useTranslation()
  const [reverting, setReverting] = useState(false)
  const count = selectedEntries.length
  const say = useReversalMessage(onSuccess)

  const handleAction = useCallback(async () => {
    if (count === 0) return
    setReverting(true)
    try {
      const ops = selectedEntries.map((e) => ({ device_id: e.device_id, seq: e.seq }))
      const results = await withoutStep(commands.revertOps(ops).then(unwrap))
      say(t('history.revertSuccess', { count: ops.length }), results, {
        undone: t('undo.undoneMessage'),
        failed: t('undo.undoFailedMessage'),
      })
      await onSuccess()
    } catch (err) {
      const takenName = takenNameReason(err)
      if (takenName === null) {
        reportIpcError('HistoryView', 'history.revertFailed', err, t, { selectedCount: count })
      } else {
        logger.warn('HistoryView', 'revert refused: a name is taken', { selectedCount: count }, err)
        notify.error(takenName)
      }
    }
    setReverting(false)
    onOpenChange(false)
  }, [count, selectedEntries, onSuccess, onOpenChange, say, t])

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      titleKey="history.revertTitle"
      descriptionKey="history.revertDescription"
      confirmKey="history.revertButton"
      values={{ count }}
      onConfirm={handleAction}
      loading={reverting}
    />
  )
}
