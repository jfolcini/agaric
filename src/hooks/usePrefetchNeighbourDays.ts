import { addDays } from 'date-fns'
import { useEffect } from 'react'

import { type DayEntry, formatDate } from '@/lib/date-utils'
import { PAGE_PREFETCH_DWELL_MS, prefetchPageSubtree } from '@/lib/prefetch-page-subtree'
import { getPageStore, isFirstLoad } from '@/stores/page-blocks'
import { useSpaceStore } from '@/stores/space'

/**
 * Reads the notes of the days before and after `day`, those `pageMap` has, so that a step
 * to one shows them at once. Not before the notes of `day` itself are in.
 */
export function usePrefetchNeighbourDays(
  day: Pick<DayEntry, 'dateStr' | 'pageId'> | null,
  pageMap: ReadonlyMap<string, string> | null,
): void {
  const spaceId = useSpaceStore((s) => s.currentSpaceId)
  const { dateStr, pageId } = day ?? { dateStr: null, pageId: null }
  useEffect(() => {
    if (dateStr === null || pageMap === null || spaceId === null) return
    const date = new Date(`${dateStr}T00:00`)
    const read = () => {
      for (const step of [-1, 1]) {
        const neighbour = pageMap.get(formatDate(addDays(date, step)))
        if (neighbour) prefetchPageSubtree(spaceId, neighbour)
      }
    }
    let stopWaiting: (() => void) | undefined
    // A day passed on the way to another reads nothing.
    const timer = setTimeout(() => {
      const store = pageId ? getPageStore(pageId) : undefined
      if (!store || !isFirstLoad(store.getState())) return read()
      stopWaiting = store.subscribe((state) => {
        if (isFirstLoad(state)) return
        stopWaiting?.()
        read()
      })
    }, PAGE_PREFETCH_DWELL_MS)
    return () => {
      clearTimeout(timer)
      stopWaiting?.()
    }
  }, [dateStr, pageId, pageMap, spaceId])
}
