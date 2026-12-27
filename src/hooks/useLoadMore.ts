/** A press on *Load more*, for a list whose rows are read again as they are edited. */

import { useCallback } from 'react'

interface Pages {
  data: { pages: unknown[] } | undefined
}

interface PagedQuery extends Pages {
  fetchNextPage: (options: {
    cancelRefetch: boolean
  }) => Promise<Pages & { hasNextPage: boolean; isFetchNextPageError: boolean }>
}

/**
 * Reads the next page without cancelling a read under way, which brings the
 * value of an edit, or another sort. The query then answers with that read and
 * no page more, so it is asked again.
 */
export function useLoadMore({ data, fetchNextPage }: PagedQuery): () => void {
  const loaded = data?.pages.length ?? 0
  return useCallback(() => {
    const loadAfter = async (held: number): Promise<void> => {
      const answer = await fetchNextPage({ cancelRefetch: false })
      const pages = answer.data?.pages.length ?? 0
      if (pages <= held && answer.hasNextPage && !answer.isFetchNextPageError) {
        await loadAfter(pages)
      }
    }
    void loadAfter(loaded)
  }, [loaded, fetchNextPage])
}
