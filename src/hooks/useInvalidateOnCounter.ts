/**
 * useInvalidateOnCounter — refetch a query prefix when a monotonic counter moves.
 *
 * A refresh axis — the graph-structure counter (a `[[link]]` typed, pasted or
 * synced), the block-property counter (a TODO ticked) — is not part of what a
 * panel queries, and moves while the user is doing something else. Joining the
 * query key would drop the loaded pages, the expanded groups and the header
 * count to a skeleton each time; invalidating refetches them in place.
 * The counter's first value is the mount, not a change, so the initial render
 * never invalidates.
 *
 * `quietMs` waits for the counter to stand still that long, for a query too
 * expensive to run again at every pause in the typing.
 *
 * `queryKey` is a prefix — `invalidateQueries` prefix-matches, so every variant
 * under it refetches. Memoize it at the call site: it is an effect dependency.
 *
 * It reaches only the mounted prefix: an entry the query re-keyed away from
 * stays fresh, and returning to it serves it as it was. A query that re-keys
 * while mounted carries `staleTime: 0`, so a key it returns to is read again.
 */

import { useEffect, useRef } from 'react'

import { queryClient } from '@/lib/query-client'

/**
 * Read every mounted query under `queryKey` again, all its loaded pages.
 *
 * A Load more in flight waits to land first: invalidating cancels a
 * running fetch and refetches only the pages the cache already holds, so the
 * page the user asked for would be dropped. Once it lands, the refetch covers it.
 */
export function readAgain(queryKey: readonly unknown[]): void {
  const loadingMore = queryClient
    .getQueryCache()
    .findAll({ queryKey, fetchStatus: 'fetching' })
    .filter((query) => query.state.fetchMeta?.fetchMore != null)
    .flatMap((query) => query.promise ?? [])
  void Promise.allSettled(loadingMore).then(() => queryClient.invalidateQueries({ queryKey }))
}

export function useInvalidateOnCounter(
  counter: number,
  queryKey: readonly unknown[],
  quietMs = 0,
): void {
  const seenCounterRef = useRef(counter)

  useEffect(() => {
    if (seenCounterRef.current === counter) return
    seenCounterRef.current = counter
    if (quietMs === 0) {
      readAgain(queryKey)
      return
    }
    const timer = setTimeout(() => readAgain(queryKey), quietMs)
    return () => clearTimeout(timer)
  }, [counter, queryKey, quietMs])
}
