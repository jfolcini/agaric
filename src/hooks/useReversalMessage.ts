import { useCallback } from 'react'

import { unwrap } from '@/lib/app-error'
import { commands } from '@/lib/bindings'
import type { UndoResult } from '@/lib/bindings'
import { takenNameReason } from '@/lib/error-display'
import type { UiCopy } from '@/lib/i18n'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { withoutStep } from '@/stores/undo'

/**
 * Says what History took back, with an Undo that reverts `results`, the reversals just made: only
 * a revert takes those. `onUndone` runs after it.
 */
export function useReversalMessage(
  onUndone: () => void | Promise<void>,
): (message: UiCopy, results: UndoResult[], words: { undone: UiCopy; failed: UiCopy }) => void {
  return useCallback(
    (message, results, words) => {
      const refs = results.map((undone) => undone.new_op_ref)
      if (refs.length === 0) {
        notify.success(message)
        return
      }
      const undo = async () => {
        try {
          await withoutStep(commands.revertOps(refs).then(unwrap))
          notify(words.undone, { duration: 1500 })
          await onUndone()
        } catch (err) {
          logger.error('HistoryView', 'undoing a revert failed', { ops: refs.length }, err)
          notify.error(takenNameReason(err) ?? words.failed)
        }
      }
      notify.undo(message, () => void undo(), { kind: 'success' })
    },
    [onUndone],
  )
}
