/**
 * Copying and cutting blocks: the keys, the block menu and the selection's bar
 * all come here.
 */

import type { StoreApi } from 'zustand'

import { loadCollapsedIds } from '@/components/block-tree/use-block-collapse'
import { rememberCut } from '@/editor/pasted-input'
import { flushActiveDraft } from '@/lib/active-draft-flush'
import { unwrap } from '@/lib/app-error'
import { commands } from '@/lib/bindings'
import { rememberCopy, writeCopy, writeText } from '@/lib/clipboard'
import { t } from '@/lib/i18n'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { fetchPropertyKeysOnce } from '@/lib/property-keys-cache'
import { outlineOf, withFoldedSections } from '@/lib/section-fold'
import { computeSelectionRoots } from '@/lib/tree-utils'
import type { PageBlockState } from '@/stores/page-blocks'
import { forEachPageStore } from '@/stores/page-blocks'
import { useSpaceStore } from '@/stores/space'

/** The blocks to copy of one page, each with everything under it. */
export interface PageSelection {
  state: PageBlockState
  roots: string[]
}

/** `ids`' roots in `state`'s page, a folded heading with the section its fold hides. */
export function copiedRoots(
  state: Pick<PageBlockState, 'blocks' | 'rootParentId'>,
  ids: readonly string[],
): string[] {
  return withFoldedSections(
    outlineOf(state.blocks),
    computeSelectionRoots(state.blocks, [...ids]),
    loadCollapsedIds(state.rootParentId),
  )
}

/**
 * The selection roots of `selected` in `pageStore` and in every other mounted
 * page, pages in document order. The journal week and
 * stream views mount one tree per day, and one selection can span them.
 */
export function selectionByPage(
  pageStore: StoreApi<PageBlockState>,
  selected: readonly string[],
): PageSelection[] {
  const stores = [pageStore]
  forEachPageStore((_pageId, store) => stores.push(store))
  const taken = new Set<string>()
  const pages: (PageSelection & { row: Element | undefined })[] = []
  for (const store of stores) {
    const state = store.getState()
    const owned = selected.filter((id) => state.blocksById.has(id) && !taken.has(id))
    if (owned.length === 0) continue
    for (const id of owned) taken.add(id)
    const roots = copiedRoots(state, owned)
    const row = roots
      .map((id) => document.querySelector(`[data-block-id="${id}"]`))
      .find((el) => el != null)
    pages.push({ state, roots, row })
  }
  return pages.toSorted((a, b) =>
    a.row == null || b.row == null
      ? 0
      : a.row.compareDocumentPosition(b.row) & Node.DOCUMENT_POSITION_FOLLOWING
        ? -1
        : 1,
  )
}

/**
 * Each page's `roots` and their subtrees as Document text, what is typed but
 * not saved yet included, one page after another, a blank line between them: in
 * the Document dialect lines with none between are one block. The backend
 * renders one page per call.
 */
async function documentTextOf(rootsByPage: string[][], withChildren = true): Promise<string> {
  await flushActiveDraft()
  const texts = await Promise.all(
    rootsByPage.map(async (roots) => unwrap(await commands.getBlocksSource(roots, withChildren))),
  )
  return texts.filter((page) => page !== '').join('\n')
}

/** The property names of the space shown: a copied block's `Größe:: 5` is text without them. */
const propertyNames = (): Promise<string[]> =>
  fetchPropertyKeysOnce(useSpaceStore.getState().currentSpaceId)

/**
 * Put each page's `roots`, `withChildren` with their subtrees, on the clipboard, for Agaric and
 * for other apps (`block-clipboard.ts`). Resolves their Document text; `''`,
 * with the clipboard left alone, when there was nothing to copy.
 */
export async function copyBlocks(rootsByPage: string[][], withChildren = true): Promise<string> {
  const text = await documentTextOf(rootsByPage, withChildren)
  if (text.trim() === '') return ''
  // Loaded on the first copy: it parses and writes Markdown.
  const [{ copiedForms }, names] = await Promise.all([
    import('@/editor/block-clipboard'),
    propertyNames(),
  ])
  await writeCopy(copiedForms(text, names))
  return text
}

/** Each page's `roots` and what is under them as text in one form: no formatting, or Markdown for other apps. */
export async function blocksAsText(
  rootsByPage: string[][],
  form: 'plainText' | 'markdown',
): Promise<string> {
  const text = await documentTextOf(rootsByPage)
  if (text.trim() === '') return ''
  const [{ markdownOf, plainTextOf }, names] = await Promise.all([
    import('@/editor/block-clipboard'),
    propertyNames(),
  ])
  return form === 'markdown' ? markdownOf(text, names) : plainTextOf(text, names)
}

/** Copy `blocksAsText`. Whether there was anything to copy. */
export async function copyBlocksAs(
  rootsByPage: string[][],
  form: 'plainText' | 'markdown',
): Promise<boolean> {
  const copied = await blocksAsText(rootsByPage, form)
  if (copied === '') return false
  await writeText(copied)
  // It can read as the cut before it, and a paste of it moves nothing (`copiedAgain`).
  rememberCopy({ documentText: copied, html: '', text: copied })
  return true
}

/** Copy a link to block `id`, whose text is `content`. */
export async function copyBlockLink(id: string, content: string): Promise<void> {
  const { linkForms } = await import('@/editor/block-clipboard')
  await writeCopy(linkForms(id, content))
}

/**
 * Copy `pages`' blocks, then delete them: never before the clipboard has them.
 * `beforeDelete` runs between the two, once there is something to delete.
 * Whether there was.
 */
export async function cutBlocks(
  pages: PageSelection[],
  beforeDelete: () => void,
): Promise<boolean> {
  const roots = pages.map((page) => page.roots)
  const text = await copyBlocks(roots)
  if (text === '') return false
  rememberCut(roots.flat(), text)
  beforeDelete()
  await deleteBlocks(pages)
  return true
}

/** Delete `pages`' blocks with everything under them, and tell of those that would not go. */
export async function deleteBlocks(pages: PageSelection[]): Promise<void> {
  const results = await Promise.all(pages.map((page) => page.state.removeMany(page.roots)))
  const failCount = results.reduce((n, result) => n + result.failed.length, 0)
  if (failCount > 0) {
    const totalCount = pages.reduce((n, page) => n + page.roots.length, 0)
    notify.error(t('blockTree.deleteFailedMessage', { failCount, totalCount }))
  }
}

/** Tell that a copy or a cut failed. */
export function reportCopyFailed(err: unknown): void {
  logger.warn('block-clipboard', 'copy failed', undefined, err)
  notify.error(t('palette.copyFailed'))
}
