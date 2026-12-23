/**
 * usePageBrowserAutoLoad — loads the next page of the Pages view's
 * virtualized list by itself: when the last row drawn is within ~5 rows of
 * the end, or there are no rows to show.
 *
 * It never fires while a page is loading or there is none left, nor on
 * `isError`, so a page that fails is not asked for again until the user
 * retries. The `<LoadMoreButton>` stays rendered as the a11y / no-JS /
 * reduced-motion fallback.
 */

import { useEffect } from 'react'

interface UsePageBrowserAutoLoadParams {
  hasMore: boolean
  isError: boolean
  loading: boolean
  loadMore: () => void
  /** Index of the last virtual item currently rendered, or `undefined`. */
  lastVisibleIndex: number | undefined
  virtualItemCount: number
}

export function usePageBrowserAutoLoad({
  hasMore,
  isError,
  loading,
  loadMore,
  lastVisibleIndex,
  virtualItemCount,
}: UsePageBrowserAutoLoadParams): void {
  useEffect(() => {
    if (!hasMore || loading || isError) return
    // No rows at all: the name filter matches none of the loaded pages yet.
    const nearEnd = lastVisibleIndex != null && lastVisibleIndex >= virtualItemCount - 5
    if (virtualItemCount === 0 || nearEnd) loadMore()
  }, [lastVisibleIndex, hasMore, isError, loading, loadMore, virtualItemCount])
}
