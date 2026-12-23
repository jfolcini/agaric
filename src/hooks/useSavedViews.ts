/**
 * useSavedViews — the active space's saved views, pages carrying the synced
 * `saved_view` property (`src/lib/saved-views.ts`).
 *
 * One TanStack query per space behind both lists (the Pages view's and
 * Advanced Query's), each taking its own kind, and the delete both offer.
 */
import { useQuery } from '@tanstack/react-query'
import { useCallback } from 'react'
import { useTranslation } from 'react-i18next'

import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { queryClient } from '@/lib/query-client'
import { reportIpcError } from '@/lib/report-ipc-error'
import {
  deleteSavedView,
  loadSavedViews,
  restoreSavedView,
  type SavedView,
  savedViewsQueryKey,
} from '@/lib/saved-views'
import { useSpaceStore } from '@/stores/space'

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

/** Moves a view to the Trash. It asks nothing, so the toast offers an Undo besides the Trash. */
export function useDeleteSavedView(): (view: { id: string; name: string }) => void {
  const { t } = useTranslation()
  return useCallback(
    ({ id, name }) => {
      const undo = (deletedAt: number): void => {
        restoreSavedView(id, deletedAt)
          .then(() => notify.success(t('pageBrowser.savedViews.restored', { name })))
          .catch((err: unknown) => {
            reportIpcError('useSavedViews', 'pageBrowser.savedViews.restoreFailed', err, t, { id })
          })
      }
      deleteSavedView(id)
        .then((deletedAt) => {
          notify.success(t('pageBrowser.savedViews.deleted', { name }), {
            action: { label: t('action.undo'), onClick: () => undo(deletedAt) },
          })
        })
        .catch((err: unknown) => {
          reportIpcError('useSavedViews', 'pageBrowser.savedViews.deleteFailed', err, t, { id })
        })
    },
    [t],
  )
}
