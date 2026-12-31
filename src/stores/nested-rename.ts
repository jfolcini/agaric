/** The pages under a renamed page, and the tags under a renamed tag, follow if the user says so. */

import { unwrap, validationCode } from '@/lib/app-error'
import { commands, type OpRef, type SpaceScope } from '@/lib/bindings'
import { t, type UiCopy } from '@/lib/i18n'
import { logger } from '@/lib/logger'
import { notifyTagRenamed } from '@/lib/name-change-bus'
import { tagOfPageTitle } from '@/lib/name-tokens'
import {
  askNestedRename,
  type NestedRename,
  type NestedRenamePlan,
  planNestedRenames,
} from '@/lib/nested-rename'
import { notify } from '@/lib/notify'
import { reportIpcErrorWithReason } from '@/lib/report-ipc-error'
import { ValidationCode } from '@/lib/search-query/validation-codes'
import { requireActiveScope } from '@/lib/space-scope'
import { type RenameDone, renamePage, renameTagPagePartner } from '@/stores/page-rename'
import { useUndoStore } from '@/stores/undo'
import { holdUndo } from '@/stores/undo-holds'

type Kind = 'pages' | 'tags'

async function planFor(
  kind: Kind,
  from: string,
  to: string,
  scope: SpaceScope,
  folder = false,
): Promise<NestedRenamePlan> {
  if (kind === 'tags') {
    const tags = unwrap(await commands.listAllTagsInSpace(scope))
    const names = tags.map((tag) => ({ id: tag.tag_id, name: tag.name }))
    return planNestedRenames(kind, names, from, to)
  }
  const pages = unwrap(await commands.listAllPagesInSpace(scope, null))
  // A tag's page is renamed with its tag, never by its own title out of `Tag/`.
  const names = pages
    .map((page) => ({ id: page.id, name: page.content ?? '' }))
    .filter(({ name }) => tagOfPageTitle(name) === null)
  return planNestedRenames(kind, names, from, to, folder)
}

/** Write the new names, and tell what shows the old ones: which were written, and in which ops. */
async function writeNames(
  { renames }: NestedRenamePlan,
  from: string,
  to: string,
  spaceId: string | null,
): Promise<{ written: NestedRename[]; left: number; opRefs: OpRef[] }> {
  // The backend checks each title in turn, so one that moves onto another's old title goes second.
  const inOrder = renames.toSorted((a, b) =>
    to.length > from.length ? b.from.length - a.from.length : a.from.length - b.from.length,
  )
  const { skipped, op_refs } = unwrap(
    await commands.editBlocksBatch(
      inOrder.map((rename) => ({ blockId: rename.id, expected: rename.from, toText: rename.to })),
    ),
  )
  const written = renames.filter(({ id }) => !skipped.includes(id))
  for (const rename of written) renamePage(rename.id, rename.to, spaceId)
  return { written, left: renames.length - written.length, opRefs: op_refs }
}

/** What is said after a rename of `count` names, with `left` that something else changed first. */
export function renamedMessage(kind: Kind, count: number, left: number): UiCopy {
  const done = t(`nestedRename.${kind}Done`, { count })
  return left === 0 ? done : t('nestedRename.doneWithout', { done, left })
}

async function write(
  kind: Kind,
  plan: NestedRenamePlan,
  { from, to, spaceId, undo }: RenameDone,
): Promise<void> {
  const recorded = holdUndo(undo?.pageId ?? null)
  try {
    const { written, left, opRefs } = await writeNames(plan, from, to, spaceId)
    if (undo) useUndoStore.getState().onNewAction(undo.pageId, opRefs, undo.coalesceKey)
    for (const rename of written) {
      if (kind === 'tags' && spaceId !== null) {
        notifyTagRenamed(rename.id, rename.to, spaceId)
        void renameTagPagePartner('tag', rename.from, rename.to, spaceId)
      }
    }
    notify.success(renamedMessage(kind, written.length + 1, left))
  } catch (err) {
    const code = validationCode(err)
    if (code === ValidationCode.DuplicatePageTitle || code === ValidationCode.TagPageTitleTaken) {
      logger.warn('nestedRename', 'A name under the renamed one is taken', { from, to }, err)
      notify.error(t(`nestedRename.${kind}Taken`))
    } else {
      reportIpcErrorWithReason('nestedRename', `nestedRename.${kind}Failed`, err, t, { from, to })
    }
  } finally {
    recorded()
  }
}

/**
 * Rename a folder, the start of its pages' titles, and the page that has just the folder's title:
 * bookmarked or not loaded, it stands elsewhere in the list. With one of the new titles `taken`
 * nothing is written. Rejects when the write fails.
 */
export async function renameFolder(
  from: string,
  to: string,
  spaceId: string,
): Promise<{ ids: string[]; left: number; opRefs: OpRef[]; taken: boolean }> {
  const recorded = holdUndo(null)
  try {
    const plan = await planFor('pages', from, to, requireActiveScope(spaceId), true)
    if (plan.taken.length > 0) return { ids: [], left: 0, opRefs: [], taken: true }
    if (plan.renames.length === 0) return { ids: [], left: 0, opRefs: [], taken: false }
    const { written, left, opRefs } = await writeNames(plan, from, to, spaceId)
    return { ids: written.map(({ id }) => id), left, opRefs, taken: false }
  } finally {
    recorded()
  }
}

/**
 * After a rename: when other names stand under the old one, ask whether they
 * follow, and rename them. Never rejects: the rename itself went through.
 */
export async function renameNested(done: RenameDone): Promise<void> {
  const { blockType, spaceId } = done
  if (spaceId === null) return
  const isPage = blockType !== 'tag'
  // A tag's page is renamed with its tag, so what stands under it are tags.
  const from = isPage ? tagOfPageTitle(done.from) : done.from
  const to = isPage ? tagOfPageTitle(done.to) : done.to
  const kind = from !== null && to !== null ? 'tags' : 'pages'
  const names = from !== null && to !== null ? { ...done, from, to } : done
  try {
    const plan = await planFor(kind, names.from, names.to, requireActiveScope(spaceId))
    if (plan.renames.length === 0) {
      if (plan.taken.length > 0) notify.info(t(`nestedRename.${kind}Taken`))
      else if (plan.spaced.length > 0) notify.info(t('nestedRename.tagsSpaced'))
      return
    }
    if (await askNestedRename(kind, plan)) await write(kind, plan, names)
  } catch (err) {
    logger.warn('nestedRename', 'Failed to list the names under a renamed one', { ...names }, err)
  }
}
