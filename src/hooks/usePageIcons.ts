/**
 * usePageIcons — the active space's page icons (`src/lib/page-icons.ts`).
 *
 * Every icon on screen reads one TanStack query per space and selects its own page from it, so
 * setting one re-renders that page's icons alone. A write shows at once and then reaches the
 * backend; a failed one toasts, with the backend's reason when it refused, and re-reads what the backend holds.
 */

import { QueryObserver, queryOptions, useQuery } from '@tanstack/react-query'

import { t } from '@/lib/i18n'
import { logger } from '@/lib/logger'
import { loadPageIcons, pageIconsQueryKey, writePageIcon } from '@/lib/page-icons'
import { queryClient } from '@/lib/query-client'
import { reportIpcErrorWithReason } from '@/lib/report-ipc-error'
import { useSpaceStore } from '@/stores/space'
import { useUndoStore } from '@/stores/undo'
import { holdUndo } from '@/stores/undo-holds'

function pageIconsOptions(spaceId: string | null) {
  return queryOptions({
    queryKey: pageIconsQueryKey(spaceId ?? ''),
    queryFn: async () => {
      try {
        return await loadPageIcons(spaceId ?? '')
      } catch (err) {
        logger.warn('usePageIcons', 'reading the page icons failed', { spaceId }, err)
        throw err
      }
    },
    enabled: spaceId != null,
  })
}

const pageIconOptions = (spaceId: string | null, pageId: string) => ({
  ...pageIconsOptions(spaceId),
  select: (icons: ReadonlyMap<string, string>) => icons.get(pageId),
})

/** The icon of every page of the active space that has one: re-renders on each change. */
export function usePageIcons(): ReadonlyMap<string, string> | undefined {
  const spaceId = useSpaceStore((s) => s.currentSpaceId)
  return useQuery(pageIconsOptions(spaceId), queryClient).data
}

/** The page's icon, `undefined` for a page without one or of another space. */
export function usePageIcon(pageId: string): string | undefined {
  const spaceId = useSpaceStore((s) => s.currentSpaceId)
  return useQuery(pageIconOptions(spaceId, pageId), queryClient).data
}

/** Tell `onIcon` the page's icon now and whenever it changes, outside React; returns the stop. */
export function watchPageIcon(
  pageId: string,
  onIcon: (icon: string | undefined) => void,
): () => void {
  const { currentSpaceId } = useSpaceStore.getState()
  const observer = new QueryObserver(queryClient, pageIconOptions(currentSpaceId, pageId))
  onIcon(observer.getCurrentResult().data)
  return observer.subscribe(({ data }) => onIcon(data))
}

/** Give a page of the active space `icon`, or remove its icon with `null`. */
export async function setPageIcon(pageId: string, icon: string | null): Promise<void> {
  const recorded = holdUndo(pageId)
  const queryKey = pageIconsQueryKey(useSpaceStore.getState().currentSpaceId ?? '')
  queryClient.setQueryData<ReadonlyMap<string, string>>(queryKey, (held) => {
    const icons = new Map(held)
    if (icon === null) icons.delete(pageId)
    else icons.set(pageId, icon)
    return icons
  })
  try {
    const refs = await writePageIcon(pageId, icon)
    useUndoStore.getState().onNewAction(pageId, refs, undefined, { merge: false })
  } catch (err) {
    reportIpcErrorWithReason('usePageIcons', 'pageHeader.iconFailed', err, t, { pageId })
  } finally {
    recorded()
  }
  // Also after a write that went through: a read that began before it has put back the old icon.
  await queryClient.invalidateQueries({ queryKey })
}
