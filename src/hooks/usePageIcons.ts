/**
 * usePageIcons — the active space's page icons (`src/lib/page-icons.ts`).
 *
 * Every icon on screen reads one TanStack query per space and selects its own page from it, so
 * setting one re-renders that page's icons alone. A write shows at once and then reaches the
 * backend; a failed one toasts, with the backend's reason when it refused, and re-reads what the backend holds.
 */

import { useQuery } from '@tanstack/react-query'

import { t } from '@/lib/i18n'
import { logger } from '@/lib/logger'
import { loadPageIcons, pageIconsQueryKey, writePageIcon } from '@/lib/page-icons'
import { queryClient } from '@/lib/query-client'
import { reportIpcErrorWithReason } from '@/lib/report-ipc-error'
import { useSpaceStore } from '@/stores/space'
import { useUndoStore } from '@/stores/undo'

/** The page's icon, `undefined` for a page without one or of another space. */
export function usePageIcon(pageId: string): string | undefined {
  const spaceId = useSpaceStore((s) => s.currentSpaceId)
  return useQuery(
    {
      queryKey: pageIconsQueryKey(spaceId ?? ''),
      queryFn: async () => {
        try {
          return await loadPageIcons(spaceId ?? '')
        } catch (err) {
          logger.warn('usePageIcons', 'reading the page icons failed', { spaceId }, err)
          throw err
        }
      },
      select: (icons) => icons.get(pageId),
      enabled: spaceId != null,
    },
    queryClient,
  ).data
}

/** Give a page of the active space `icon`, or remove its icon with `null`. */
export async function setPageIcon(pageId: string, icon: string | null): Promise<void> {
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
  }
  // Also after a write that went through: a read that began before it has put back the old icon.
  await queryClient.invalidateQueries({ queryKey })
}
