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
import { parse } from '@/editor/markdown-serializer'
import type { BlockLevelNode } from '@/editor/types'
import { offerUndo } from '@/hooks/undo-message'
import { reloadChangedPageStores } from '@/hooks/useSyncEvents'
import { performPageUndo } from '@/hooks/useUndoShortcuts'
import { retryOnPoolBusy, unwrap, validationCode } from '@/lib/app-error'
import { commands, type OpRef } from '@/lib/bindings'
import { blockFirstLineOr } from '@/lib/block-title'
import { stripBlockMarker } from '@/lib/block-type-convert'
import { displayPageTitle } from '@/lib/date-utils'
import { editBlock } from '@/lib/edit-block'
import { t, type UiCopy } from '@/lib/i18n'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { requireActiveScope } from '@/lib/space-scope'
import { computeSelectionRoots, type FlatBlock } from '@/lib/tree-utils'
import type { PageBlockState } from '@/stores/page-blocks'
import { notifyUndoNewAction } from '@/stores/page-blocks-reducers'
import { shownTitle } from '@/stores/resolve'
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
async function undoMove(pageId: string, entry: UndoStackEntry): Promise<void> {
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
  const message = t('moveToPage.moved', { count, title: displayPageTitle(target.title) })
  await showMoved(message, rootParentId, load, refs, target)
  return true
}

/** Show both pages as the move left them, and offer to open `target` or take the move back. */
async function showMoved(
  message: UiCopy,
  pageId: string,
  load: () => Promise<void>,
  refs: OpRef[],
  target: TargetPage,
): Promise<void> {
  const entry = latestUndoEntry(pageId)
  await load()
  reloadChangedPageStores([target.id], { reanchorUndo: false })
  const cancel = {
    label: t('moveToPage.openPage'),
    onClick: () => useTabsStore.getState().navigateToPage(target.id, target.title),
  }
  if (entry === undefined) notify(message, { cancel })
  else offerUndo(message, refs, () => void undoMove(pageId, entry), { cancel })
}

/**
 * *Turn into › Page*: a page titled by the block's first line takes the blocks under it, and the
 * block links to it in that line's place. What a title cannot hold (a link, a picture, bold)
 * stays in the line itself, which opens the page. One undo entry, which leaves the page empty.
 */
export async function turnIntoPage(
  pageStore: StoreApi<PageBlockState>,
  blockId: string,
  onCreatePage: (title: string) => Promise<string>,
  /** What a folded heading hides beside it goes to the page too. */
  folded: readonly string[],
): Promise<void> {
  const { blocks, blocksById, rootParentId, load } = pageStore.getState()
  const { currentSpaceId } = useSpaceStore.getState()
  const content = blocksById.get(blockId)?.content ?? ''
  if (rootParentId === null || currentSpaceId === null) return
  const [line] = content.split('\n', 1) as [string]
  const text = stripBlockMarker(line)
  const title = shownTitle(blockFirstLineOr(text)).trim()
  if (!canBeTitle(content, text)) {
    notify.error(t('turnIntoPage.noTitle'))
    return
  }

  // As the writes answer, so what landed before one failed can be undone.
  const refs: OpRef[] = []
  let target: TargetPage
  const recorded = holdUndo(rootParentId)
  try {
    target = { id: await onCreatePage(title), title }
    if (target.id === rootParentId) {
      notify.error(t('turnIntoPage.isThisPage', { title: displayPageTitle(title) }))
      return
    }
    if (title !== text.trim()) {
      const scope = requireActiveScope(currentSpaceId)
      const kept = await retryOnPoolBusy(() =>
        commands.createBlock('content', text, target.id, null, scope, null).then(unwrap),
      )
      refs.push(...kept.op_refs)
    }
    const inside = blocks.filter((b) => b.parent_id === blockId).map((b) => b.id)
    const under = computeSelectionRoots(blocks, [...inside, ...folded])
    if (under.length > 0) {
      const moved = await retryOnPoolBusy(() =>
        commands.moveBlocksBatch(under, target.id, Number.MAX_SAFE_INTEGER).then(unwrap),
      )
      refs.push(...moved.op_refs)
    }
    const marker = line.slice(0, line.length - text.length)
    const linked = `${marker}[[${target.id}]]${content.slice(line.length)}`
    const edited = await retryOnPoolBusy(() =>
      editBlock(blockId, linked, { base: content }).then(unwrap),
    )
    refs.push(...edited.op_refs)
  } catch (err) {
    logger.error('move-to-page', 'Failed to turn a block into a page', { blockId }, err)
    notify.error(validationCode(err) === null ? t('slash.turnIntoFailed') : err)
    await load()
    return
  } finally {
    if (refs.length > 0) notifyUndoNewAction(rootParentId, refs, undefined, { merge: false })
    recorded()
  }
  const message = t('turnIntoPage.done', { title: displayPageTitle(title) })
  await showMoved(message, rootParentId, load, refs, target)
}

/** What stands for another page, block or tag: a line of only these is no title of its own. */
const REFERENCES = /\[\[[^\]]*\]\]|\(\([^)]*\)\)|#\[[^\]]*\]/g

/**
 * Whether `content` opens with words, not a table, a rule, a code block, an equation, a query or a
 * picture. `text` is its first line without the marker.
 */
function canBeTitle(content: string, text: string): boolean {
  // An empty text is a paragraph too.
  const [first] = parse(content).content as [BlockLevelNode]
  return (
    !['table', 'horizontalRule', 'codeBlock'].includes(first.type) &&
    !/^(?:\{\{|!\[|\$\$(?:.*\$\$)?$)/.test(text) &&
    text.replace(REFERENCES, '').trim() !== ''
  )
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
