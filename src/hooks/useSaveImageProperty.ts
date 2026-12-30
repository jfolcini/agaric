import { useCallback } from 'react'

import { useBatchPropertyRows } from '@/hooks/useBatchPropertyRows'
import { unwrap } from '@/lib/app-error'
import { commands } from '@/lib/bindings'
import { usePageBlockStoreOptional } from '@/stores/page-blocks'
import { useUndoStore } from '@/stores/undo'
import { holdUndo } from '@/stores/undo-holds'

type ImagePropertyKey = 'image_width' | 'image_alignment' | 'image_caption'

/**
 * Saves the width, alignment or caption of a picture on `blockId`, shown before it is saved; `null`
 * takes it off. Rejects when the backend refuses.
 */
export function useSaveImageProperty(
  blockId: string,
): (key: ImagePropertyKey, value: string | null) => Promise<void> {
  const pageId = usePageBlockStoreOptional((s) => s.rootParentId)
  // The batch these properties came from reads them again once one is written: page
  // mode hears of the write no other way.
  const batchProperties = useBatchPropertyRows()
  return useCallback(
    async (key, value) => {
      const recorded = holdUndo(pageId)
      try {
        const { op_refs } =
          value === null
            ? unwrap(await commands.deleteProperty(blockId, key))
            : unwrap(
                await commands.setProperty(blockId, key, {
                  value_text: value,
                  value_num: null,
                  value_date: null,
                  value_ref: null,
                  value_bool: null,
                }),
              )
        if (pageId)
          useUndoStore.getState().onNewAction(pageId, op_refs, undefined, { merge: false })
        batchProperties?.invalidate(blockId)
      } finally {
        recorded()
      }
    },
    [pageId, batchProperties, blockId],
  )
}
