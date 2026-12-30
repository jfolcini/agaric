/**
 * useStarredPages — the active space's bookmarks, the synced `bookmark` page
 * property (`src/lib/starred-pages.ts`).
 *
 * "Starred" is the identifier only; every surface that renders this calls it
 * a bookmark.
 *
 * Every mounted instance reads one TanStack query per space, so the page
 * header, the Pages browser, the command palette and the sidebar stay in step
 * without a store. A write updates that query at once and then reaches the
 * backend; a failed write toasts once and re-reads what the backend holds. A change that
 * arrives some other way (sync, MCP, import, undo, a restore from the trash)
 * is re-read through `invalidateNameCaches`, which `invalidateDerivedCaches`
 * and the change feed's `names` domain call.
 */
import { useQuery } from '@tanstack/react-query'
import { useCallback, useMemo } from 'react'

import { offerUndo, takeBack } from '@/hooks/undo-message'
import type { OpRef } from '@/lib/bindings'
import { t } from '@/lib/i18n'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { queryClient } from '@/lib/query-client'
import {
  type Bookmark,
  type BookmarkPlan,
  bookmarksQueryKey,
  loadBookmarks,
  planAdd,
  planMove,
  planRemove,
  writeBookmarks,
} from '@/lib/starred-pages'
import { useSpaceStore } from '@/stores/space'
import { useUndoStore } from '@/stores/undo'
import { holdUndo } from '@/stores/undo-holds'

export interface UseStarredPagesReturn {
  /**
   * The bookmarked page ids, iterating in sidebar order. Reference-stable
   * while the list is unchanged.
   */
  starredIds: ReadonlySet<string>
  /** Whether the active space's list has been read; until then `starredIds` is empty. */
  loaded: boolean
  /** Convenience predicate. Stable when `starredIds` is. */
  isStarred: (pageId: string) => boolean
  /** Bookmark the page after the last one, or remove its bookmark. */
  toggle: (pageId: string) => void
  /** Remove the page's bookmark, and offer to put it back in its place. */
  remove: (pageId: string) => void
  /** Bookmark (in the order given) or unbookmark every page of `ids`, one write per page. */
  setMany: (ids: string[], starred: boolean) => void
  /** Move a bookmark to `overId`'s place in the sidebar order (a sortable drop). */
  move: (pageId: string, overId: string) => void
}

const EMPTY: readonly Bookmark[] = []

/**
 * Show the planned list now, then write it, and call `written` with the ops once it is. Planned from the cached list at
 * call time rather than the rendered one, so two calls before a re-render
 * both count.
 */
function applyPlan(
  spaceId: string | null,
  plan: (current: readonly Bookmark[]) => BookmarkPlan | null,
  written?: (refs: OpRef[]) => void,
): void {
  if (spaceId == null) return
  const key = bookmarksQueryKey(spaceId)
  const planned = plan(queryClient.getQueryData<Bookmark[]>(key) ?? EMPTY)
  if (planned === null) return
  queryClient.setQueryData(key, planned.next)
  const [holder = null] = [...planned.writes.map(({ id }) => id), ...planned.removals]
  const recorded = holdUndo(holder)
  writeBookmarks(planned)
    .then((refs) => {
      if (holder === null) return
      const { onNewAction } = useUndoStore.getState()
      onNewAction(holder, refs, undefined, { merge: false, offPage: true })
      written?.(refs)
    })
    .catch((err: unknown) => {
      logger.warn('useStarredPages', 'writing a bookmark failed', { spaceId }, err)
      // `writeBookmarks` rejects once per call, so a batch shows one toast.
      notify.error(t('bookmarks.writeFailed'))
    })
    .finally(() => {
      recorded()
      // A names event read before the write committed has put back the old
      // list, and the write's own event (`properties`) re-reads nothing here.
      void queryClient.invalidateQueries({ queryKey: key })
    })
}

/** Bookmark a page of the active space, or remove its bookmark, from outside React. */
export function setPageBookmarked(pageId: string, starred: boolean): void {
  applyPlan(useSpaceStore.getState().currentSpaceId, (current) =>
    starred ? planAdd(current, [pageId]) : planRemove(current, [pageId]),
  )
}

export function useStarredPages(): UseStarredPagesReturn {
  const spaceId = useSpaceStore((s) => s.currentSpaceId)
  const { data, isSuccess } = useQuery(
    {
      queryKey: bookmarksQueryKey(spaceId ?? ''),
      queryFn: async () => {
        try {
          return await loadBookmarks(spaceId ?? '')
        } catch (err) {
          logger.warn('useStarredPages', 'reading the bookmarks failed', { spaceId }, err)
          throw err
        }
      },
      enabled: spaceId != null,
    },
    queryClient,
  )
  const list = data ?? EMPTY

  const starredIds = useMemo<ReadonlySet<string>>(() => new Set(list.map((b) => b.id)), [list])

  const isStarred = useCallback((pageId: string) => starredIds.has(pageId), [starredIds])

  const apply = useCallback(
    (plan: (current: readonly Bookmark[]) => BookmarkPlan | null) => applyPlan(spaceId, plan),
    [spaceId],
  )

  const toggle = useCallback(
    (pageId: string) => {
      apply((current) =>
        current.some((b) => b.id === pageId)
          ? planRemove(current, [pageId])
          : planAdd(current, [pageId]),
      )
    },
    [apply],
  )

  const remove = useCallback(
    (pageId: string) =>
      applyPlan(
        spaceId,
        (current) => planRemove(current, [pageId]),
        (refs) => offerUndo(t('bookmarks.removed'), refs, () => void takeBack([pageId], refs)),
      ),
    [spaceId],
  )

  const setMany = useCallback(
    (ids: string[], starred: boolean) => {
      apply((current) => (starred ? planAdd(current, ids) : planRemove(current, ids)))
    },
    [apply],
  )

  const move = useCallback(
    (pageId: string, overId: string) => {
      apply((current) => planMove(current, pageId, overId))
    },
    [apply],
  )

  return { starredIds, loaded: isSuccess, isStarred, toggle, remove, setMany, move }
}
