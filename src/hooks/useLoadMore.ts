/** A press on *Load more*, for a list whose rows are read again as they are edited. */

import { useCallback } from 'react'

interface PagedQuery {
  hasNextPage: boolean
  isFetching: boolean
  isFetchingNextPage: boolean
  fetchNextPage: () => Promise<unknown>
  refetch: (options: { cancelRefetch: boolean }) => Promise<unknown>
}

/**
 * Reads the next page once the read under way is done: the next page's own
 * read would cancel that one, and leave the value an edit replaced on screen.
 */
export function useLoadMore(query: PagedQuery): () => void {
  const { hasNextPage, isFetching, isFetchingNextPage, fetchNextPage, refetch } = query
  return useCallback(() => {
    if (!hasNextPage || isFetchingNextPage) return
    const read = isFetching ? refetch({ cancelRefetch: false }) : Promise.resolve()
    void read.then(() => fetchNextPage())
  }, [hasNextPage, isFetching, isFetchingNextPage, fetchNextPage, refetch])
}
