import { keepPreviousData, useQuery } from '@tanstack/react-query'

import { useBlockPropertyEvents } from '@/hooks/useBlockPropertyEvents'
import { useGraphStructureEvents } from '@/hooks/useGraphStructureEvents'
import { logger } from '@/lib/logger'
import { queryClient } from '@/lib/query-client'
import { blankPages } from '@/stores/blank-pages'
import { useSpaceStore } from '@/stores/space'

const NONE: ReadonlySet<string> = new Set()

/** Those of `pageIds` that nothing is written on; none until that is known. */
export function useBlankPages(pageIds: string[]): ReadonlySet<string> {
  const spaceId = useSpaceStore((s) => s.currentSpaceId)
  const { structureKey } = useGraphStructureEvents()
  const { invalidationKey } = useBlockPropertyEvents()
  const { data } = useQuery(
    {
      queryKey: ['blankPages', spaceId, pageIds, structureKey, invalidationKey],
      queryFn: () =>
        blankPages(spaceId ?? '', pageIds).catch((err: unknown) => {
          logger.warn('useBlankPages', 'blank pages could not be read', undefined, err)
          throw err
        }),
      enabled: spaceId !== null && pageIds.length > 0,
      refetchOnMount: 'always',
      placeholderData: keepPreviousData,
    },
    queryClient,
  )
  return data ?? NONE
}
