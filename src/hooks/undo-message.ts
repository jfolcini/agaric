/**
 * Messages that offer *Undo* for a change in the op log. Such a message goes as soon as its
 * change is undone another way (Ctrl+Z, the page menu), so it never offers what is done.
 */

import { invalidateDerivedCaches } from '@/hooks/derived-caches'
import { reloadChangedPageStores } from '@/hooks/useSyncEvents'
import { performPageUndo } from '@/hooks/useUndoShortcuts'
import { unwrap } from '@/lib/app-error'
import { commands, type OpRef } from '@/lib/bindings'
import { takenNameReason } from '@/lib/error-display'
import { t } from '@/lib/i18n'
import { logger } from '@/lib/logger'
import { notify, type UndoMessageOptions } from '@/lib/notify'
import { formatPropertyName } from '@/lib/property-utils'
import { useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'
import { isUndone, latestUndoEntry, useUndoStore } from '@/stores/undo'
import { holdUndoWhile } from '@/stores/undo-holds'

/**
 * Put `refs`, written from outside `pageIds`, on the undo stack of each as one step of their
 * own, and re-read the ones shown, unless they are `deleted`: one still on screen for a moment
 * would say it is in the trash, over the delete's own message.
 */
export function recordOffPage(
  pageIds: readonly string[],
  refs: OpRef[],
  { deleted = false }: { deleted?: boolean } = {},
): void {
  const [pageId, ...others] = pageIds
  if (pageId === undefined || refs.length === 0) return
  const { onNewAction } = useUndoStore.getState()
  // Joined is how a step gets on more than one page; alone it stays apart from what came before.
  const merge = others.length > 0
  void holdUndoWhile(
    pageId,
    () => {
      onNewAction(pageId, refs, undefined, { merge, offPage: true })
      return Promise.resolve()
    },
    others,
  )
  if (deleted) invalidateDerivedCaches()
  else reloadChangedPageStores([...pageIds], { reanchorUndo: false })
}

/** Say `message` with an *Undo* that runs `onUndo`, until `refs`, the ops it takes back, are undone. */
export function offerUndo(
  message: string,
  refs: readonly OpRef[],
  onUndo: () => void,
  opts?: UndoMessageOptions,
): void {
  const stopWatching = useUndoStore.subscribe(() => {
    if (!isUndone(refs)) return
    stopWatching()
    notify.dismiss(id)
  })
  const id = notify.undo(message, onUndo, {
    onAutoClose: stopWatching,
    onDismiss: stopWatching,
    ...opts,
  })
}

/**
 * Say that the property `key` of `blockId` is gone, by `refs`, a step of `pageId`'s undo; *Undo*
 * takes it back and then calls `onUndone`, unless the block was given a new value meanwhile.
 */
export function offerPropertyBack(
  pageId: string,
  blockId: string,
  key: string,
  refs: readonly OpRef[],
  onUndone?: () => void,
): void {
  offerUndo(
    t('property.deleted', { name: formatPropertyName(key, t) }),
    refs,
    () =>
      void isHeld(blockId, key).then((held) => {
        if (held) notify(t('undo.stale'))
        else void takeBack([pageId], refs).then(onUndone)
      }),
  )
}

/** Columns of the block, which `get_properties` does not list. */
const COLUMN_KEYS = ['todo_state', 'priority', 'due_date', 'scheduled_date'] as const

async function isHeld(blockId: string, key: string): Promise<boolean> {
  const column = COLUMN_KEYS.find((name) => name === key)
  try {
    if (column) return unwrap(await commands.getBlock(blockId))[column] !== null
    return unwrap(await commands.getProperties(blockId)).some((p) => p.key === key)
  } catch (err) {
    logger.warn('undo-message', 'reading a property before its undo failed', { blockId, key }, err)
    return false
  }
}

/** Whether the page's newest step is `refs` and nothing else. */
function isNewestStep(pageId: string, refs: readonly OpRef[]): boolean {
  const held = latestUndoEntry(pageId)?.refs
  return (
    held?.length === refs.length &&
    held.every((ref, i) => ref.device_id === refs[i]?.device_id && ref.seq === refs[i]?.seq)
  )
}

/**
 * Take back a write, `refs`, on `pageIds`: as a page undo while it is the newest step there, so
 * *Redo* is offered, and else those ops alone. Whether they are undone; says so either way.
 */
export async function takeBack(
  pageIds: readonly string[],
  refs: readonly OpRef[],
): Promise<boolean> {
  const [pageId] = pageIds
  if (pageId !== undefined && pageIds.every((id) => isNewestStep(id, refs))) {
    return performPageUndo(pageId)
  }
  let undone = true
  try {
    await useUndoStore.getState().undoRefs(refs)
    notify(t('undo.undoneMessage'), { duration: 1500 })
  } catch (err) {
    undone = false
    logger.warn('undo-message', 'undoing a write failed', { pageIds, ops: refs.length }, err)
    notify.error(takenNameReason(err) ?? t('undo.undoFailedMessage'))
  }
  // Failed too: a part of it can be undone.
  if (pageIds.length > 0) reloadChangedPageStores([...pageIds], { reanchorUndo: false })
  void useResolveStore.getState().refreshDeleted(useSpaceStore.getState().currentSpaceId)
  return undone
}
