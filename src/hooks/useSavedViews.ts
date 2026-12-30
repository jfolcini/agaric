/**
 * useSavedViews — the active space's saved views, pages carrying the synced
 * `saved_view` property (`src/lib/saved-views.ts`).
 *
 * One TanStack query per space behind both lists (the Pages view's and
 * Advanced Query's), each taking its own kind, and the save and delete both offer.
 */
import { useQuery } from '@tanstack/react-query'
import { useCallback } from 'react'
import { useTranslation } from 'react-i18next'

import { offerUndo, recordOffPage, takeBack } from '@/hooks/undo-message'
import { logger } from '@/lib/logger'
import { queryClient } from '@/lib/query-client'
import { reportIpcError } from '@/lib/report-ipc-error'
import {
  deleteSavedView,
  loadSavedViews,
  type SavedView,
  type SavedViewPayload,
  savedViewsQueryKey,
  updateSavedView,
} from '@/lib/saved-views'
import { useSpaceStore } from '@/stores/space'
import { holdUndo } from '@/stores/undo-holds'

const EMPTY: readonly SavedView[] = []

export interface UseSavedViewsReturn {
  /** The space the views belong to; `null` before a space is active. */
  spaceId: string | null
  /** Oldest first. Reference-stable while the list is unchanged. */
  views: readonly SavedView[]
}

export function useSavedViews(): UseSavedViewsReturn {
  const spaceId = useSpaceStore((s) => s.currentSpaceId)
  const { data } = useQuery(
    {
      queryKey: savedViewsQueryKey(spaceId ?? ''),
      queryFn: async () => {
        try {
          return await loadSavedViews(spaceId ?? '')
        } catch (err) {
          logger.warn('useSavedViews', 'reading the saved views failed', { spaceId }, err)
          throw err
        }
      },
      enabled: spaceId != null,
    },
    queryClient,
  )
  return { spaceId, views: data ?? EMPTY }
}

/**
 * Puts what is on screen in a view that is there. It asks nothing and what the view held is
 * nowhere else, so the toast offers it back.
 */
export function useUpdateSavedView(): (
  view: { id: string; name: string },
  payload: SavedViewPayload,
) => void {
  const { t } = useTranslation()
  return useCallback(
    ({ id, name }, payload) => {
      updateSavedView(id, payload)
        .then((refs) => {
          recordOffPage([id], refs)
          const message = t('pageBrowser.savedViews.changesSaved', { name })
          offerUndo(message, refs, () => void takeBack([id], refs), { kind: 'success' })
        })
        .catch((err: unknown) => {
          reportIpcError('useSavedViews', 'pageBrowser.savedViews.saveFailed', err, t, { id })
        })
        .finally(holdUndo(null))
    },
    [t],
  )
}

/** Moves a view to the Trash. It asks nothing, so the toast offers an Undo besides the Trash. */
export function useDeleteSavedView(): (view: { id: string; name: string }) => void {
  const { t } = useTranslation()
  return useCallback(
    ({ id, name }) => {
      deleteSavedView(id)
        .then((refs) => {
          recordOffPage([id], refs)
          const message = t('pageBrowser.savedViews.deleted', { name })
          offerUndo(message, refs, () => void takeBack([id], refs), { kind: 'success' })
        })
        .catch((err: unknown) => {
          reportIpcError('useSavedViews', 'pageBrowser.savedViews.deleteFailed', err, t, { id })
        })
        .finally(holdUndo(null))
    },
    [t],
  )
}
