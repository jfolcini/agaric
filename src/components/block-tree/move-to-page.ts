/**
 * *Move to page…*: move blocks, with everything under them, to the end of another
 * page of the space, and offer to open that page or take the move back.
 *
 * The move and the link it may leave behind are one undo entry of the page the
 * blocks left, never joined to the typing saved just before them. The other page
 * can be on screen too (a journal day, the side pane), so it reloads as well.
 */

import type { StoreApi } from 'zustand'

import type { PagePick } from '@/components/block-tree/MoveToPageDialog'
import { offerUndo } from '@/hooks/undo-message'
import { reloadChangedPageStores } from '@/hooks/useSyncEvents'
import { performPageUndo } from '@/hooks/useUndoShortcuts'
import { retryOnPoolBusy, unwrap, validationCode } from '@/lib/app-error'
import { commands, type OpRef } from '@/lib/bindings'
import { displayPageTitle } from '@/lib/date-utils'
import { t } from '@/lib/i18n'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { requireActiveScope } from '@/lib/space-scope'
import { computeSelectionRoots, type FlatBlock } from '@/lib/tree-utils'
import type { PageBlockState } from '@/stores/page-blocks'
import { notifyUndoNewAction } from '@/stores/page-blocks-reducers'
import { useSpaceStore } from '@/stores/space'
import { useTabsStore } from '@/stores/tabs'
import { latestUndoEntry, type UndoStackEntry } from '@/stores/undo'
import { holdUndo } from '@/stores/undo-holds'

export interface TargetPage {
  id: string
  title: string
}

export interface PageMove {
  /** The page the blocks are on. */
  pageStore: StoreApi<PageBlockState>
  /** The blocks to move, in document order, none under another. */
  ids: readonly string[]
  /** How many blocks the toast names: a folded heading counts as one. */
  count: number
  target: TargetPage
  leaveLink: boolean
}

/** Write a line linking `target` where `before` stood; the ops it took, none when it failed. */
async function leaveLinkAt(
  blocks: readonly FlatBlock[],
  before: FlatBlock,
  spaceId: string,
  target: TargetPage,
): Promise<OpRef[]> {
  const siblings = blocks.filter((b) => b.parent_id === before.parent_id)
  try {
    const link = await retryOnPoolBusy(() =>
      commands
        .createBlock(
          'content',
          `[[${target.id}]]`,
          before.parent_id,
          siblings.indexOf(before),
          requireActiveScope(spaceId),
          null,
        )
        .then(unwrap),
    )
    return link.op_refs
  } catch (err) {
    logger.error('move-to-page', 'moved, but the link was not written', { target: target.id }, err)
    notify.error(t('moveToPage.linkFailed'))
    return []
  }
}

/** Undo the move if it is still the page's latest undo entry. */
async function takeBack(pageId: string, entry: UndoStackEntry): Promise<void> {
  if (latestUndoEntry(pageId) === entry) await performPageUndo(pageId)
  else notify(t('moveToPage.undoStale'))
}

/** Move the blocks; whether they moved. Says why when they did not. */
export async function moveToPage({
  pageStore,
  ids,
  count,
  target,
  leaveLink,
}: PageMove): Promise<boolean> {
  const { blocks, blocksById, rootParentId, load } = pageStore.getState()
  const { currentSpaceId } = useSpaceStore.getState()
  const first = blocksById.get(ids[0] ?? '')
  if (first === undefined || rootParentId === null || currentSpaceId === null) return false

  let refs: OpRef[]
  const recorded = holdUndo(rootParentId)
  try {
    // A slot past the last child is the end of the page.
    const moved = await retryOnPoolBusy(() =>
      commands.moveBlocksBatch([...ids], target.id, Number.MAX_SAFE_INTEGER).then(unwrap),
    )
    const link = leaveLink ? await leaveLinkAt(blocks, first, currentSpaceId, target) : []
    refs = [...moved.op_refs, ...link]
    notifyUndoNewAction(rootParentId, refs, undefined, { merge: false })
  } catch (err) {
    logger.error('move-to-page', 'Failed to move blocks', { ids, target: target.id }, err)
    // A coded refusal says why; any other failure has only the backend's English.
    notify.error(validationCode(err) === null ? t('error.moveBlockFailed') : err)
    return false
  } finally {
    recorded()
  }
  const entry = latestUndoEntry(rootParentId)

  await load()
  reloadChangedPageStores([target.id], { reanchorUndo: false })

  const message = t('moveToPage.moved', { count, title: displayPageTitle(target.title) })
  const cancel = {
    label: t('moveToPage.openPage'),
    onClick: () => useTabsStore.getState().navigateToPage(target.id, target.title),
  }
  if (entry === undefined) notify(message, { cancel })
  else offerUndo(message, refs, () => void takeBack(rootParentId, entry), { cancel })
  return true
}

export interface PickedMove {
  pageStore: StoreApi<PageBlockState>
  /** The blocks chosen. */
  ids: readonly string[]
  /** The same, each folded heading with the siblings its fold hides, as its own move takes them. */
  carried: readonly string[]
  pick: PagePick
  leaveLink: boolean
  onCreatePage: (title: string) => Promise<string>
}

/** Move the blocks to the page picked, made first if it is a new one; whether they moved. */
export async function moveToPickedPage({
  pageStore,
  ids,
  carried,
  pick,
  leaveLink,
  onCreatePage,
}: PickedMove): Promise<boolean> {
  let target: TargetPage
  try {
    target = 'create' in pick ? { id: await onCreatePage(pick.create), title: pick.create } : pick
  } catch {
    // `onCreatePage` logged it.
    notify.error(t('error.createPageFailed'))
    return false
  }
  const { blocks } = pageStore.getState()
  return moveToPage({
    pageStore,
    ids: computeSelectionRoots(blocks, [...carried]),
    count: computeSelectionRoots(blocks, [...ids]).length,
    target,
    leaveLink,
  })
}
