/**
 * Open a folder of a page's path: the page with that title, or Pages at the
 * folder when no page has it.
 */

import { logger } from '@/lib/logger'
import { pageIndexQuery } from '@/lib/page-index'
import { descendantGlob } from '@/lib/page-tree'
import { queryClient } from '@/lib/query-client'
import { useNavigationStore } from '@/stores/navigation'
import { usePageBrowserFiltersStore } from '@/stores/pageBrowserFilters'
import { useSpaceStore } from '@/stores/space'
import { useTabsStore } from '@/stores/tabs'

export async function openPageFolder(path: string): Promise<void> {
  const { currentSpaceId } = useSpaceStore.getState()
  if (currentSpaceId == null) return
  try {
    const pages = await queryClient.query(pageIndexQuery(currentSpaceId))
    const page = pages.find((p) => p.content === path)
    if (page) {
      useTabsStore.getState().navigateToPage(page.id, path)
      return
    }
  } catch (err) {
    logger.warn('openPageFolder', 'page list unread, showing the folder', { path }, err)
  }
  usePageBrowserFiltersStore.getState().showFolder(currentSpaceId, descendantGlob(path))
  const { setPendingPageBrowserFilter, setView } = useNavigationStore.getState()
  // The search text of the last visit would narrow the folder too.
  setPendingPageBrowserFilter('')
  setView('pages')
}
