import { useQuery } from '@tanstack/react-query'

import { TRASH_COUNT_QUERY_ROOT } from '@/hooks/derived-caches'
import { unwrap } from '@/lib/app-error'
import { commands } from '@/lib/bindings'
import { queryClient } from '@/lib/query-client'
import { requireActiveScope } from '@/lib/space-scope'
import { useSpaceStore } from '@/stores/space'

/**
 * The number of trashed items in the active space, 0 with none active (#2248).
 * Recounted when a change drops the `structure` domain's caches: a delete,
 * restore or purge, wherever it happens.
 */
export function useTrashCount(): number {
  const currentSpaceId = useSpaceStore((s) => s.currentSpaceId)
  const { data } = useQuery(
    {
      queryKey: [TRASH_COUNT_QUERY_ROOT, currentSpaceId],
      // Non-null whenever `enabled` is true.
      queryFn: () => commands.countTrash(requireActiveScope(currentSpaceId as string)).then(unwrap),
      enabled: currentSpaceId !== null,
    },
    queryClient,
  )
  return data ?? 0
}
