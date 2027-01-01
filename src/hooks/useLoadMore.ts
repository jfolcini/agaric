/** A press on *Load more*, for a list whose rows are read again as they are edited. */

import { hashKey } from '@tanstack/react-query'
import { useCallback, useLayoutEffect, useRef } from 'react'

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
 * no page more, so it is asked again, unless the list by then asks another
 * question than the one it was pressed for.
 */
export function useLoadMore(
  { data, fetchNextPage }: PagedQuery,
  queryKey: readonly unknown[],
): () => void {
  const loaded = data?.pages.length ?? 0
  const question = hashKey(queryKey)
  const questionRef = useRef(question)
  useLayoutEffect(() => {
    questionRef.current = question
  }, [question])
  return useCallback(() => {
    const loadAfter = async (held: number): Promise<void> => {
      const answer = await fetchNextPage({ cancelRefetch: false })
      if (questionRef.current !== question) return
      const pages = answer.data?.pages.length ?? 0
      if (pages <= held && answer.hasNextPage && !answer.isFetchNextPageError) {
        await loadAfter(pages)
      }
    }
    void loadAfter(loaded)
  }, [loaded, fetchNextPage, question])
}
