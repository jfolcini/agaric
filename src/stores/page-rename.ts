/**
 * Page-rename fan-out. Besides the resolve cache, the recents MRU and
 * the tab stacks persist their own copy of a page title (shown before the
 * resolve preload lands). A rename that missed the recents copy would come
 * back: clicking the entry would re-stamp the old title onto the tab, across
 * restarts.
 * This is the one entry point; each store's action is a no-op when current.
 */

import type { TFunction } from 'i18next'

import { unwrap, validationCode } from '@/lib/app-error'
import { commands } from '@/lib/bindings'
import { editBlock } from '@/lib/edit-block'
import type { UiCopy } from '@/lib/i18n'
import { logger } from '@/lib/logger'
import { notifyPageRenamed, notifyTagRenamed } from '@/lib/name-change-bus'
import { nameKey, tagOfPageTitle, tagPageTitle } from '@/lib/name-tokens'
import { notify } from '@/lib/notify'
import { ValidationCode } from '@/lib/search-query/validation-codes'
import { requireActiveScope } from '@/lib/space-scope'
import { selectRecentPagesForSpace, useRecentPagesStore } from '@/stores/recent-pages'
import { useResolveStore } from '@/stores/resolve'
import { useTabsStore } from '@/stores/tabs'
import { useUndoStore } from '@/stores/undo'
import { holdUndo } from '@/stores/undo-holds'

/**
 * Record a page's new title in every copy (resolve cache, tab stacks and
 * labels, the active space's recents) and broadcast it to the pickers' name
 * caches, which only `@/lib/name-change-bus` reaches. Call it after the
 * backend write commits; it does no IPC.
 *
 * `spaceId` is the space the caller had before its awaits, required so a new
 * call site cannot silently emit a mislabelled event. Reading it here
 * would be a fresh read at emit time. `null` skips the bus notification but
 * still updates the three copies, none of which is space-scoped; why the skip
 * loses nothing is in "When the caller has NO active space" in
 * `src/lib/name-change-bus.ts`.
 */
export function renamePage(pageId: string, title: string, spaceId: string | null): void {
  useTabsStore.getState().renamePage(pageId, title)
  useRecentPagesStore.getState().renamePage(pageId, title)
  useResolveStore.getState().set(pageId, title, false)
  if (spaceId != null) notifyPageRenamed(pageId, title, spaceId)
}

/** A rename that went through. */
export interface RenameDone {
  blockType: string
  from: string
  to: string
  /** The space the caller had before its awaits, as for `renamePage`. */
  spaceId: string | null
  /** The undo entry the rename is in, which the others join. */
  undo?: { pageId: string; coalesceKey: string }
}

/**
 * Save `to` as the title of a page that is called `from`, for undo and every
 * copy of the title alike. The answer is for `renameNested`. Rejects with what
 * refused the write, which `notifyRenameFailure` has words for.
 */
export async function savePageTitle(
  pageId: string,
  from: string,
  to: string,
  spaceId: string | null,
): Promise<RenameDone> {
  const recorded = holdUndo(pageId)
  try {
    // Thread the rename's op ref(s) so Ctrl+Z is ref-addressed.
    const resp = unwrap(await editBlock(pageId, to, { replaceAll: true }))
    const coalesceKey = `rename:${resp.op_refs[0]?.seq}`
    useUndoStore.getState().onNewAction(pageId, resp.op_refs, coalesceKey)
    renamePage(pageId, to, spaceId)
    // A second op ref is the tag or page renamed with it.
    if (resp.op_refs.length > 1) void renameTagPagePartner(resp.block_type, from, to, spaceId)
    return { blockType: resp.block_type, from, to, spaceId, undo: { pageId, coalesceKey } }
  } finally {
    recorded()
  }
}

/**
 * The message for each refusal of a rename that is the user's to resolve: a
 * title clash, a tag name holding whitespace, a page
 * renamed across a tag's path and a tag whose page cannot follow.
 */
const RENAME_REFUSALS: Partial<Record<ValidationCode, string>> = {
  [ValidationCode.DuplicatePageTitle]: 'pageHeader.renameDuplicateTitle',
  [ValidationCode.TagNameWhitespace]: 'tags.nameHasWhitespace',
  [ValidationCode.ReservedTagPageTitle]: 'tags.pageTitleReserved',
  [ValidationCode.TagPageTitleTaken]: 'tags.pageTitleTaken',
}

/** Why the backend refused the name that `savePageTitle` rejected for, or `null` for a failure. */
export function renameRefusal(err: unknown, t: TFunction): UiCopy | null {
  const code = validationCode(err)
  return code ? t(RENAME_REFUSALS[code] ?? 'pageHeader.renameFailed') : null
}

/**
 * Say why `savePageTitle` rejected with `err`: a refusal, or a failure that is not
 * the user's to fix, which offers *Retry*.
 */
export function notifyRenameFailure(err: unknown, t: TFunction, retry: () => void): void {
  const refusal = renameRefusal(err, t)
  if (refusal === null) notify.retry(t('pageHeader.renameFailed'), retry)
  else notify.error(refusal)
}

/**
 * A tag and its page `Tag/<tag>` are renamed together, so after a
 * rename that moved both (its `edit_block` answered two op refs) the other
 * one's copies follow: a renamed tag's page, found by its new title, or a
 * renamed page's tag, found by either name, as the tag list may not have
 * caught up with the rename yet. Never rejects: the rename went through.
 */
export async function renameTagPagePartner(
  blockType: string,
  from: string,
  to: string,
  spaceId: string | null,
): Promise<void> {
  if (spaceId == null) return
  try {
    const scope = requireActiveScope(spaceId)
    if (blockType === 'tag') {
      const page = unwrap(await commands.resolvePageTitle(tagPageTitle(to), scope))
      if (page.page_id !== null) renamePage(page.page_id, page.title, spaceId)
      return
    }
    const was = tagOfPageTitle(from)
    const name = tagOfPageTitle(to)
    if (was === null || name === null) return
    const keys = new Set([nameKey(was), nameKey(name)])
    const tags = unwrap(await commands.listAllTagsInSpace(scope))
    const tag = tags.find((row) => keys.has(nameKey(row.name)))
    if (tag === undefined) return
    renamePage(tag.tag_id, name, spaceId)
    notifyTagRenamed(tag.tag_id, name, spaceId)
  } catch (err) {
    logger.warn('pageRename', 'Failed to carry a rename to its tag or page', { from, to }, err)
  }
}

/** Read the current names of the pages and tags among `ids` into every copy. Never rejects. */
export async function refreshTitles(ids: string[], spaceId: string | null): Promise<void> {
  if (spaceId == null) return
  try {
    const blocks = unwrap(await commands.batchResolve(ids, requireActiveScope(spaceId)))
    for (const { id, title, block_type, deleted } of blocks) {
      if (block_type !== 'content' && !deleted && title) renamePage(id, title, spaceId)
    }
  } catch (err) {
    logger.warn('pageRename', 'Failed to read titles again', { ids }, err)
  }
}

/**
 * Carry out-of-band renames into the title copies the active space's tabs and
 * recents persist, which only local renames reach otherwise. Reads the
 * resolve cache a preload just refreshed; `targeted` null means it rescanned
 * all. Also runs after each space switch's preload, for renames that landed
 * while another space was active.
 */
export function retitleHeldPages(
  targeted: ReadonlySet<string> | null,
  spaceId: string | null,
): void {
  const { tabs, closedTabs } = useTabsStore.getState()
  const held = [
    ...tabs.flatMap((tab) => tab.pageStack),
    ...closedTabs.flatMap(({ tab }) => tab.pageStack),
    ...selectRecentPagesForSpace(useRecentPagesStore.getState(), spaceId),
  ]
  const resolve = useResolveStore.getState()
  const freshTitles = new Map<string, string>()
  for (const { pageId, title } of held) {
    if (targeted && !targeted.has(pageId)) continue
    // `renamePage` re-seeds the entry as not deleted: leave a trashed page alone.
    if (!resolve.isResolved(pageId) || resolve.resolveStatus(pageId) === 'deleted') continue
    const fresh = resolve.resolveTitle(pageId)
    if (fresh !== title) freshTitles.set(pageId, fresh)
  }
  for (const [pageId, title] of freshTitles) renamePage(pageId, title, spaceId)
}
