/**
 * usePageBrowserAutoLoad — infinite-scroll auto-load triggers for the
 * Pages view's virtualized list.
 *
 * Two complementary triggers fire `loadMore()` as the user nears the end
 * of the list:
 *
 *  - Index-based: the last *visible* virtual item is within ~5 rows of
 *    the end, or there are no rows to show. Works in flat view.
 *  - Pixel-based: the viewport's bottom edge is within
 *    `INFINITE_SCROLL_BOTTOM_THRESHOLD_PX` of the scroll container's full
 *    height. Complements the index trigger for tree view, where one
 *    expanded `tree-page` row can wrap hundreds of descendant nodes so
 *    `lastVisibleIndex` stays pinned at a low index.
 *
 * Both triggers short-circuit on `!hasMore || loading` so concurrent
 * firings collapse to one `loadMore()` call, and on `isError`, so a page that
 * fails is not asked for again until the user retries. The `<LoadMoreButton>` stays
 * rendered as the a11y / no-JS / reduced-motion fallback.
 */

import { type RefObject, useEffect, useEffectEvent } from 'react'

/// Bottom-of-list proximity in CSS pixels at which the auto-load
/// pixel-trigger fires. Picked to give ~5-7 rows of headroom at the
/// 44px page row so the next page lands before the user hits the
/// LoadMoreButton fallback.
const INFINITE_SCROLL_BOTTOM_THRESHOLD_PX = 300

interface UsePageBrowserAutoLoadParams {
  listRef: RefObject<HTMLDivElement | null>
  hasMore: boolean
  isError: boolean
  loading: boolean
  loadMore: () => void
  /** Index of the last virtual item currently rendered, or `undefined`. */
  lastVisibleIndex: number | undefined
  virtualItemCount: number
}

export function usePageBrowserAutoLoad({
  listRef,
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

  // Pixel-based bottom-proximity trigger — fires when the viewport's
  // bottom edge is within `INFINITE_SCROLL_BOTTOM_THRESHOLD_PX` of
  // the scroll container's full height. Complements the index-based
  // trigger above for tree view (one expanded tree-page row may
  // exceed the viewport vertically; the index-based check never
  // advances past that row even as the user scrolls inside it).
  // The listener attaches once per mount (`listRef` is stable) and reads the
  // latest props through the effect event.
  const onScroll = useEffectEvent((el: HTMLDivElement) => {
    if (!hasMore || loading || isError) return
    const remaining = el.scrollHeight - (el.scrollTop + el.clientHeight)
    if (remaining <= INFINITE_SCROLL_BOTTOM_THRESHOLD_PX) {
      loadMore()
    }
  })
  useEffect(() => {
    const el = listRef.current
    if (el == null) return
    const handleScroll = () => onScroll(el)
    el.addEventListener('scroll', handleScroll, { passive: true })
    return () => el.removeEventListener('scroll', handleScroll)
  }, [listRef])
}
