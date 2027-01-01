/**
 * A picture taken out of a block's text takes its file along, once the block is left: the backend
 * deletes it unless something still shows it (`delete_removed_pictures_inner`). Not sooner, as the
 * editor's own undo puts the picture back in the text without asking for the file.
 */

import type { StoreApi } from 'zustand'

import { parse } from '@/editor/markdown-serializer'
import { unwrap } from '@/lib/app-error'
import { recordAttachmentInvalidation } from '@/lib/attachment-invalidation'
import { attachmentRef, inlineImageIds } from '@/lib/attachment-ref'
import type { OpRef } from '@/lib/bindings'
import { commands } from '@/lib/bindings'
import { lastCopied } from '@/lib/clipboard'
import { logger } from '@/lib/logger'
import type { FlatBlock } from '@/lib/tree-utils'
import { forEachPageStore } from '@/stores/page-blocks'
import type { PageBlockState } from '@/stores/page-blocks-types'
import { useUndoStore } from '@/stores/undo'
import { holdUndo } from '@/stores/undo-holds'

/** By block being edited: the pictures its text has held since. */
const heldPictures = new Map<string, Set<string>>()

function forPageOf(
  blockId: string,
  fn: (pageId: string, store: StoreApi<PageBlockState>) => void,
): void {
  forEachPageStore((pageId, store) => {
    if (store.getState().blocksById.has(blockId)) fn(pageId, store)
  })
}

/** The block goes into its editor with `pictures` in its text. */
export function picturesEntered(blockId: string, pictures: readonly string[]): void {
  heldPictures.set(blockId, new Set(pictures))
}

/** A picture was attached and put in the block's text: one undo takes back both. */
export function pictureInserted(blockId: string, picture: { id: string; op_refs: OpRef[] }): void {
  heldPictures.get(blockId)?.add(picture.id)
  forPageOf(blockId, (pageId) => {
    useUndoStore.getState().onNewAction(pageId, picture.op_refs, `edit:${blockId}`)
  })
}

/**
 * The block leaves its editor, which shows the pictures `shown`, and its text is about to be saved,
 * maybe into another block. An undo pressed from now on waits, so that it takes back the text and
 * the file together.
 */
export function picturesLeft(blockId: string, shown: readonly string[]): void {
  const held = [...(heldPictures.get(blockId) ?? [])].filter((id) => !shown.includes(id))
  heldPictures.delete(blockId)
  if (held.length === 0) return
  forPageOf(blockId, (pageId, store) => {
    const recorded = holdUndo(pageId)
    void (async () => {
      // The caller starts the save once `unmount()` has returned.
      await Promise.resolve()
      await store.getState().whenEditsSettle(blockId)
      const text = store.getState().blocksById.get(blockId)?.content ?? ''
      await deleteRemovedPictures(
        pageId,
        blockId,
        held.filter((id) => !text.includes(attachmentRef(id))),
      )
    })().finally(recorded)
  })
}

/**
 * The page was saved whole, as *Edit as Markdown* does: delete the pictures its blocks' text had
 * in `before` and shows no more in `after`. A block that went takes its own along.
 */
export async function deletePicturesEditedOut(
  pageId: string,
  before: readonly FlatBlock[],
  after: PageBlockState['blocksById'],
): Promise<void> {
  for (const { id, content } of before) {
    const now = after.get(id)?.content
    if (content == null || now == null || now === content) continue
    // One the text still shows stays (`delete_removed_pictures`).
    await deleteRemovedPictures(pageId, id, inlineImageIds(parse(content)))
  }
}

/** Delete those of `removed`, once in the block's text, that nothing shows, in its undo step. */
export async function deleteRemovedPictures(
  pageId: string,
  blockId: string,
  removed: readonly string[],
): Promise<void> {
  if (removed.length === 0) return
  // A picture cut out of the text is about to be pasted elsewhere.
  const copied = lastCopied()?.documentText ?? ''
  const gone = removed.filter((id) => !copied.includes(attachmentRef(id)))
  if (gone.length === 0) return
  try {
    const { op_refs } = unwrap(await commands.deleteRemovedPictures(blockId, gone))
    if (op_refs.length === 0) return
    useUndoStore.getState().onNewAction(pageId, op_refs, `edit:${blockId}`)
    recordAttachmentInvalidation()
  } catch (err) {
    // The picture shows below the text, where its file can be deleted by hand.
    logger.warn('removed-pictures', 'Failed to delete a removed picture', { blockId }, err)
  }
}
