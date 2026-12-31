import { unwrap } from '@/lib/app-error'
import type { AttachmentRow, OpRef } from '@/lib/bindings'
import { commands } from '@/lib/bindings'
import { blobToBase64 } from '@/lib/file-utils'
import { useUndoStore } from '@/stores/undo'
import { allUndoHolds, holdUndo } from '@/stores/undo-holds'

/**
 * Attach `file` to a block of `pageId`, as a step of the page's undo. `placed` may show it in the
 * block's text, and then answers true: it is a step together with that edit. Its step goes in after
 * those of the `earlier` holds: a caller in a queue takes them before it queues, for a hold taken
 * later can wait for that queue.
 */
export async function attachFile(
  pageId: string | null,
  blockId: string,
  file: { filename: string; mimeType: string; blob: Blob },
  placed: (row: AttachmentRow & { op_refs: OpRef[] }) => boolean = () => false,
  earlier: readonly Promise<void>[] = allUndoHolds(),
): Promise<void> {
  const recorded = holdUndo(pageId)
  try {
    const bytes = await blobToBase64(file.blob)
    const row = unwrap(
      await commands.addAttachmentWithBytes(blockId, file.filename, file.mimeType, bytes),
    )
    if (placed(row) || pageId === null) return
    // A save sent before this, on any page, can answer after it: its step goes in first.
    await Promise.all(earlier)
    useUndoStore.getState().onNewAction(pageId, row.op_refs, undefined, { merge: false })
  } finally {
    recorded()
  }
}
