import { useCallback } from 'react'

import { flushActiveDraft } from '@/lib/active-draft-flush'
import { unwrap } from '@/lib/app-error'
import { commands } from '@/lib/bindings'
import type { UndoResult } from '@/lib/bindings'
import { takenNameReason } from '@/lib/error-display'
import type { UiCopy } from '@/lib/i18n'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { writesSettled } from '@/lib/unanswered-writes'
import { useUndoStore, withoutStep } from '@/stores/undo'

/** Calls `onChange` once, at the first change made after now: a step of undo, or one that is none. */
function atNextChange(onChange: () => void): () => void {
  const now = Date.now()
  const before = useUndoStore.getState()
  const known = new Set([...before.pages.values()].map(({ undoStack }) => undoStack[0]))
  const stop = useUndoStore.subscribe(({ pages, passedOver, viewStart }) => {
    const stepped = [...pages.values()].some(
      ({ undoStack: [top] }) => top !== undefined && top.at >= now && !known.has(top),
    )
    if (!stepped && !(passedOver && viewStart > before.viewStart)) return
    stop()
    onChange()
  })
  return stop
}

/**
 * Says what History took back, with an Undo that reverts `results`, the reversals just made: only
 * a revert takes those. It puts back the text from before, so it is gone once anything newer is
 * written. `onUndone` runs after it.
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
      let outdated = false
      const undo = async () => {
        // What is being typed or saved counts too: it is a change once the save is answered.
        await flushActiveDraft()
        await writesSettled()
        stopWatching()
        if (outdated) {
          notify.error(words.failed)
          return
        }
        try {
          await withoutStep(commands.revertOps(refs).then(unwrap))
          notify(words.undone, { duration: 1500 })
          await onUndone()
        } catch (err) {
          logger.error('HistoryView', 'undoing a revert failed', { ops: refs.length }, err)
          notify.error(takenNameReason(err) ?? words.failed)
        }
      }
      const id = notify.undo(message, () => void undo(), { kind: 'success' })
      const stopWatching = atNextChange(() => {
        outdated = true
        notify.dismiss(id)
      })
    },
    [onUndone],
  )
}
