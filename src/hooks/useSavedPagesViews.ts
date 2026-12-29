/**
 * useSavedPagesViews — the active space's Pages-view saved views (#2003
 * piece 1), view pages that sync, and the one the live
 * `{ sort, filters }` tuple matches.
 */
import { useCallback, useMemo } from 'react'

import { useSavedViews } from '@/hooks/useSavedViews'
import {
  findMatchingSavedPagesView,
  type PagesViewTuple,
  type SavedPagesView,
} from '@/lib/saved-pages-views'
import { saveView } from '@/lib/saved-views'
import { useUndoStore } from '@/stores/undo'

export interface UseSavedPagesViewsReturn {
  /** Oldest first. Reference-stable while the list is unchanged. */
  views: SavedPagesView[]
  /**
   * The saved view (if any) whose captured tuple structurally matches
   * `currentTuple`, or `null` when the current sort/filters combo
   * doesn't match any saved view. `null` when `currentTuple` was omitted.
   */
  activeView: SavedPagesView | null
  /** Save `tuple` as a view named `name`; resolves `false` when the space already holds the name. */
  saveView: (name: string, tuple: PagesViewTuple) => Promise<boolean>
}

export function useSavedPagesViews(currentTuple?: PagesViewTuple): UseSavedPagesViewsReturn {
  const { spaceId, views: all } = useSavedViews()
  const views = useMemo(
    () =>
      all.flatMap(({ id, name, payload }) =>
        payload.kind === 'pages'
          ? [{ id, name, sort: payload.sort, filters: payload.filters }]
          : [],
      ),
    [all],
  )

  const activeView = currentTuple ? findMatchingSavedPagesView(views, currentTuple) : null

  const save = useCallback(
    async (name: string, tuple: PagesViewTuple) => {
      if (spaceId == null) return false
      const saved = await saveView(spaceId, name, {
        kind: 'pages',
        sort: tuple.sort,
        filters: tuple.filters,
      })
      if (saved === null) return false
      // Its making answers no ops to undo: Ctrl+Z must not take what was done before it instead.
      useUndoStore.getState().passOver()
      return true
    },
    [spaceId],
  )

  return {
    views,
    activeView,
    saveView: save,
  }
}
