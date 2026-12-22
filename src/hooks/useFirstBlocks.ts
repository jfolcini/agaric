import { useEffect, useState } from 'react'

import { useBlockPropertyEvents } from '@/hooks/useBlockPropertyEvents'
import { useGraphStructureEvents } from '@/hooks/useGraphStructureEvents'
import { unwrap } from '@/lib/app-error'
import type { BlockRow } from '@/lib/bindings'
import { commands } from '@/lib/bindings'
import { extractUlidRefs } from '@/lib/block-refs'
import { logger } from '@/lib/logger'
import { resolveTitles } from '@/stores/resolve-titles'
import { useSpaceStore } from '@/stores/space'

/**
 * The first block of each of `pageIds`, by page id; a page without blocks has
 * none. It answers once the resolve store has the names of what their text
 * links to, or a raw id would show. No pages, no read.
 */
export function useFirstBlocks(pageIds: string[]): Record<string, BlockRow | undefined> {
  const spaceId = useSpaceStore((s) => s.currentSpaceId)
  const { structureKey } = useGraphStructureEvents()
  const { invalidationKey } = useBlockPropertyEvents()
  const [firstBlocks, setFirstBlocks] = useState<Record<string, BlockRow | undefined>>({})
  // The list is rebuilt on renders that change no page in it.
  const pageIdsKey = pageIds.join(',')

  useEffect(() => {
    if (spaceId == null || pageIdsKey === '') return
    let stale = false
    commands
      .firstChildForBlocks(pageIdsKey.split(','))
      .then(unwrap)
      .then(async (rows) => {
        const refs = Object.values(rows).flatMap((row) => extractUlidRefs(row.content ?? ''))
        await resolveTitles(spaceId, refs)
        if (!stale) setFirstBlocks(rows)
      })
      .catch((err: unknown) => {
        logger.warn('useFirstBlocks', 'first blocks fetch failed', undefined, err)
      })
    return () => {
      stale = true
    }
  }, [spaceId, pageIdsKey, structureKey, invalidationKey])

  return firstBlocks
}
