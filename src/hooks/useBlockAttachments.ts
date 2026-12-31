import { useCallback, useEffect, useState } from 'react'

import { useBatchAttachments, useBatchAttachmentsLoading } from '@/hooks/useBatchAttachments'
import { unwrap } from '@/lib/app-error'
import { dropAttachmentObjectUrls } from '@/lib/attachment-object-urls'
import type { AttachmentRow } from '@/lib/bindings'
import { commands } from '@/lib/bindings'
import { i18n } from '@/lib/i18n'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { usePageBlockStoreApi } from '@/stores/page-blocks'
import { useUndoStore } from '@/stores/undo'
import { holdUndo, undoHolds } from '@/stores/undo-holds'

export interface UseBlockAttachmentsReturn {
  attachments: AttachmentRow[]
  loading: boolean
  handleDeleteAttachment: (attachmentId: string) => Promise<void>
  handleRenameAttachment: (attachmentId: string, newFilename: string) => Promise<void>
}

export function useBlockAttachments(blockId: string | null): UseBlockAttachmentsReturn {
  const pageStore = usePageBlockStoreApi()
  const [attachments, setAttachments] = useState<AttachmentRow[]>([])
  const [loading, setLoading] = useState(false)
  // Every AttachmentList sits under a batch provider (BlockTree mounts one,
  // page mode's `PageBlockMetadata` answers the context from its own read):
  // it is the page-level source of truth and already issues one batched IPC
  // for every block on the page. Mutations below invalidate it so the
  // static views stay consistent with this list's local state. A revert from
  // the History view bypasses those handlers; the provider subscribes to the
  // cross-tree invalidation bus itself.
  const batchProvider = useBatchAttachments()
  const batchLoading = useBatchAttachmentsLoading()
  const batchRows = batchProvider?.get(blockId ?? '')

  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- mirrors the batch provider's rows for `blockId`, clearing the previous block's rows before the replacement lands; see #4407
    setAttachments(blockId ? (batchRows ?? []) : [])
    setLoading(blockId != null && batchLoading)
  }, [blockId, batchLoading, batchRows])

  const handleDeleteAttachment = useCallback(
    async (attachmentId: string) => {
      if (!blockId) return
      const { rootParentId } = pageStore.getState()
      const earlier = Promise.all(undoHolds(rootParentId))
      const recorded = holdUndo(rootParentId)
      try {
        const refs = unwrap(await commands.deleteAttachment(attachmentId))
        // An inline `attachment:<id>` image mounted later must find the file gone.
        dropAttachmentObjectUrls(attachmentId)
        const deleted = attachments.find((a) => a.id === attachmentId)
        setAttachments((prev) => prev.filter((a) => a.id !== attachmentId))
        // Invalidate the page-level batch cache.
        batchProvider?.invalidate(blockId)
        // The id always comes from this same list; the fallback only satisfies
        // `find`'s possibly-undefined type.
        notify.success(i18n.t('attachments.deleted', { name: deleted?.filename ?? attachmentId }))
        // A save sent before this can answer after it: its step goes in first, under this one.
        await earlier
        if (rootParentId) {
          useUndoStore.getState().onNewAction(rootParentId, refs, undefined, { merge: false })
        }
      } catch (err) {
        logger.error(
          'useBlockAttachments',
          'Failed to delete attachment',
          { blockId, attachmentId },
          err,
        )
        notify.error(i18n.t('attachments.deleteFailed'))
      } finally {
        recorded()
      }
    },
    [blockId, pageStore, batchProvider, attachments],
  )

  const handleRenameAttachment = useCallback(
    async (attachmentId: string, newFilename: string) => {
      if (!blockId) return
      const { rootParentId } = pageStore.getState()
      const earlier = Promise.all(undoHolds(rootParentId))
      const recorded = holdUndo(rootParentId)
      try {
        const refs = unwrap(await commands.renameAttachment(attachmentId, newFilename))
        setAttachments((prev) =>
          prev.map((a) => (a.id === attachmentId ? { ...a, filename: newFilename } : a)),
        )
        // Invalidate the page-level batch cache.
        batchProvider?.invalidate(blockId)
        // A save sent before this can answer after it: its step goes in first, under this one.
        await earlier
        if (rootParentId) {
          useUndoStore.getState().onNewAction(rootParentId, refs, undefined, { merge: false })
        }
      } catch (err) {
        logger.error(
          'useBlockAttachments',
          'Failed to rename attachment',
          { blockId, attachmentId },
          err,
        )
        notify.error(i18n.t('attachments.renameFailed'))
      } finally {
        recorded()
      }
    },
    [blockId, pageStore, batchProvider],
  )

  return {
    attachments,
    loading,
    handleDeleteAttachment,
    handleRenameAttachment,
  }
}
