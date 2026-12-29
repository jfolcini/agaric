import { useCallback } from 'react'

import { useBatchPropertyRows } from '@/hooks/useBatchPropertyRows'
import type { OpRef } from '@/lib/bindings'
import { usePageBlockStoreOptional } from '@/stores/page-blocks'
import { useUndoStore } from '@/stores/undo'

/** What follows a write of the width, alignment or caption of a picture on `blockId`. */
export function useRecordImageProperty(blockId: string): (written: { op_refs: OpRef[] }) => void {
  const pageId = usePageBlockStoreOptional((s) => s.rootParentId)
  // The batch these properties came from reads them again once one is written: page
  // mode hears of the write no other way.
  const batchProperties = useBatchPropertyRows()
  return useCallback(
    ({ op_refs }) => {
      if (pageId) useUndoStore.getState().onNewAction(pageId, op_refs, undefined, { merge: false })
      batchProperties?.invalidate(blockId)
    },
    [pageId, batchProperties, blockId],
  )
}
