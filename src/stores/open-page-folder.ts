/**
 * Open a folder of a page's path: the page with that title, or Pages at the
 * folder, until Pages is left, when no page has it.
 */

import type { PageHeading } from '@/lib/bindings'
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
  let page: PageHeading | undefined
  try {
    const pages = await queryClient.query(pageIndexQuery(currentSpaceId))
    page = pages.find((p) => p.content === path)
  } catch (err) {
    logger.warn('openPageFolder', 'page list unread, showing the folder', { path }, err)
  }
  if (page) {
    useTabsStore.getState().navigateToPage(page.id, path)
    return
  }
  const { showFolder, leaveFolder } = usePageBrowserFiltersStore.getState()
  showFolder(currentSpaceId, descendantGlob(path))
  const { setPendingPageBrowserFilter, setView } = useNavigationStore.getState()
  // The search text of the last visit would narrow the folder too.
  setPendingPageBrowserFilter('')
  setView('pages')
  const stop = useNavigationStore.subscribe(({ currentView }) => {
    if (currentView === 'pages') return
    stop()
    leaveFolder()
  })
}
