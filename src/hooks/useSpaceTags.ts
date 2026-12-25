import { useQuery } from '@tanstack/react-query'
import { matchSorter, rankings } from 'match-sorter'

import { unwrap } from '@/lib/app-error'
import { commands, type TagCacheRow } from '@/lib/bindings'
import { foldForSearch } from '@/lib/fold-for-search'
import { logger } from '@/lib/logger'
import { queryClient } from '@/lib/query-client'
import { requireActiveScope } from '@/lib/space-scope'

/** Every read of a space's tags starts with this. */
export const SPACE_TAGS_KEY = ['tagSearch'] as const

const NO_TAGS: TagCacheRow[] = []

/** Every tag of the space, read again each time `enabled` turns on or a reader mounts. */
export function useSpaceTags(
  spaceId: string | null,
  enabled = true,
): { tags: TagCacheRow[]; loading: boolean; error: Error | null } {
  const { data, isLoading, error } = useQuery(
    {
      queryKey: [...SPACE_TAGS_KEY, spaceId],
      staleTime: 0,
      enabled: enabled && spaceId !== null,
      queryFn: async (): Promise<TagCacheRow[]> => {
        try {
          return unwrap(await commands.listAllTagsInSpace(requireActiveScope(spaceId ?? '')))
        } catch (err) {
          logger.warn('useSpaceTags', 'reading the tags failed', { spaceId }, err)
          throw err
        }
      },
    },
    queryClient,
  )
  return { tags: data ?? NO_TAGS, loading: isLoading, error }
}

/** The tags whose name holds `typed`, those it starts first. */
export function searchTags(tags: TagCacheRow[], typed: string): TagCacheRow[] {
  return matchSorter(tags, foldForSearch(typed.trim()), {
    keys: [(tag) => foldForSearch(tag.name)],
    threshold: rankings.CONTAINS,
  })
}
