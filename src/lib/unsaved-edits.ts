/**
 * Blocks whose text could not be saved, for the session.
 *
 * A failed save keeps the text the person typed on screen, and this module
 * holds it with the text the backend held before it (`base`), which the next
 * save replays the change from. Each entry owns a `block_drafts` row with the
 * same two texts, so start-up recovery writes the text if the app closes
 * first. The row lives from the failed save to the save that lands: every
 * other delete of a block's draft goes through {@link dropDraft}, which leaves
 * it.
 *
 * Module state, not a page store's: the entry outlives the page the block was
 * typed on, so the page shows the text again when it is reopened.
 */

import { useSyncExternalStore } from 'react'

import { retryOnPoolBusy, unwrap } from '@/lib/app-error'
import { commands } from '@/lib/bindings'
import { writeText } from '@/lib/clipboard'
import { t } from '@/lib/i18n'
import { logger } from '@/lib/logger'
import { trackWrite } from '@/lib/unanswered-writes'

export interface UnsavedEdit {
  /** The text typed, which the block shows. */
  content: string
  /**
   * The text the backend held when the save that failed was sent, which the
   * next save and the draft replay the change from; `null` when that is not
   * known (another save of the block was on its way), and the text is then
   * written as it is.
   */
  base: string | null
  /** The text the block showed before the first save that failed, when a store's edit failed. */
  shownBefore?: string | null | undefined
}

const unsaved = new Map<string, UnsavedEdit>()
const listeners = new Set<() => void>()

/**
 * The draft writes and deletes made here, one at a time: a delete sent before
 * a failed save's write must not land after it.
 */
let draftQueue: Promise<unknown> = Promise.resolve()

function queued<T>(step: () => Promise<T>): Promise<T> {
  const done = trackWrite(draftQueue.then(step))
  draftQueue = done.catch(() => undefined)
  return done
}

function changed(): void {
  for (const listener of listeners) listener()
}

export function unsavedEdit(blockId: string): UnsavedEdit | undefined {
  return unsaved.get(blockId)
}

/** Every block that holds unsaved text. */
export function unsavedBlockIds(): string[] {
  return [...unsaved.keys()]
}

/**
 * Keep `content` as the unsaved text of `blockId` and write its draft row.
 * `base` is the one the failed save sent; `shownBefore` is kept from the first
 * failure. Resolves whether the draft was written.
 */
export function markUnsaved(
  blockId: string,
  content: string,
  base: string | null,
  shownBefore?: string | null,
): Promise<boolean> {
  const first = unsaved.get(blockId)
  unsaved.set(blockId, { content, base, shownBefore: first ? first.shownBefore : shownBefore })
  changed()
  return queued(() =>
    retryOnPoolBusy(() => commands.saveDraft(blockId, content, base).then(unwrap)),
  ).then(
    () => true,
    (err: unknown) => {
      logger.warn('unsaved-edits', 'no draft for text that could not be saved', { blockId }, err)
      return false
    },
  )
}

/** The text of `blockId` reached the backend: forget it and delete its draft row. */
export function markSaved(blockId: string): void {
  if (!unsaved.delete(blockId)) return
  changed()
  void dropDraft(blockId)
}

/**
 * Delete the draft row of `blockId`, unless the block holds unsaved text, whose
 * only other copy that row is: it is then written from that text again, as the
 * autosave may have put typing since undone in it. Decided when the delete's
 * turn comes, so a save that fails meanwhile keeps the row it then writes.
 */
export function dropDraft(blockId: string): Promise<void> {
  return queued(async () => {
    const kept = unsaved.get(blockId)
    await retryOnPoolBusy(() =>
      (kept
        ? commands.saveDraft(blockId, kept.content, kept.base)
        : commands.deleteDraft(blockId)
      ).then(unwrap),
    )
  }).catch((err: unknown) => {
    logger.warn('unsaved-edits', 'discarding a draft failed', { blockId }, err)
  })
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Whether `blockId` holds text that could not be saved. */
export function useIsUnsaved(blockId: string): boolean {
  return useSyncExternalStore(subscribe, () => unsaved.has(blockId))
}

/** A toast action that copies `text`, for a toast telling of text that could not be saved. */
export function copyMyTextAction(text: string): { label: string; onClick: () => void } {
  return {
    label: t('error.copyMyText'),
    onClick: () => {
      writeText(text).catch((err: unknown) => {
        logger.warn('unsaved-edits', 'copying the unsaved text failed', undefined, err)
      })
    },
  }
}

export function _resetUnsavedEditsForTest(): void {
  unsaved.clear()
  draftQueue = Promise.resolve()
}
