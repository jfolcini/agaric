/** Resolves the `[[Title]]`s a search query names to page ids. */

import { useQuery } from '@tanstack/react-query'
import { useEffect } from 'react'

import { unwrap } from '@/lib/app-error'
import { commands } from '@/lib/bindings'
import { logger } from '@/lib/logger'
import { subscribeToNameChanges } from '@/lib/name-change-bus'
import { queryClient } from '@/lib/query-client'
import type { PageIds } from '@/lib/search-query/compile-filter'
import { requireActiveScope } from '@/lib/space-scope'

const NONE: PageIds = new Map()

/**
 * The page id of each title in `titles` that one of the space's pages has.
 * `pending` holds the search, which would flash rows of the wrong filter; a
 * failed lookup leaves the titles unknown, so their filters match nothing.
 */
export function usePageRefs(
  titles: readonly string[],
  spaceId: string | null,
): { pages: PageIds; pending: boolean } {
  const enabled = titles.length > 0 && spaceId !== null
  const { data, isPending } = useQuery(
    {
      queryKey: ['searchPageRefs', spaceId, titles],
      enabled,
      staleTime: 0,
      retry: false,
      queryFn: async (): Promise<PageIds> => {
        const scope = requireActiveScope(spaceId ?? '')
        const found = await Promise.all(
          titles.map(
            async (title) => unwrap(await commands.resolvePageTitle(title, scope)).page_id,
          ),
        ).catch((err: unknown) => {
          logger.warn('SearchPanel', 'page resolution failed', { spaceId }, err)
          throw err
        })
        return new Map(titles.flatMap((title, i) => (found[i] ? [[title, found[i]]] : [])))
      },
    },
    queryClient,
  )

  // A page created or renamed since can hold the title.
  useEffect(
    () =>
      subscribeToNameChanges(() => {
        void queryClient.invalidateQueries({ queryKey: ['searchPageRefs'] })
      }),
    [],
  )

  return { pages: data ?? NONE, pending: enabled && isPending }
}
