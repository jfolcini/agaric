import { unwrap } from '@/lib/app-error'
import type { AttachmentRow } from '@/lib/bindings'
import { commands } from '@/lib/bindings'
import { blobToBase64 } from '@/lib/file-utils'
import { useUndoStore } from '@/stores/undo'
import { holdUndo } from '@/stores/undo-holds'

/** Attach `file` to a block of `pageId`, as a step of the page's undo. */
export async function attachFile(
  pageId: string | null,
  blockId: string,
  file: { filename: string; mimeType: string; blob: Blob },
): Promise<AttachmentRow> {
  const recorded = holdUndo(pageId)
  try {
    const bytes = await blobToBase64(file.blob)
    const row = unwrap(
      await commands.addAttachmentWithBytes(blockId, file.filename, file.mimeType, bytes),
    )
    // The command answers no op ref: the page's newest op is taken back, as for a deleted file.
    if (pageId !== null) useUndoStore.getState().onNewAction(pageId)
    return row
  } finally {
    recorded()
  }
}
