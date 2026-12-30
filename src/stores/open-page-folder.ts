/** A folder of a page's path: the page with that title, or Pages at the folder. */

import type { PageHeading } from '@/lib/bindings'
import { logger } from '@/lib/logger'
import { pageIndexQuery } from '@/lib/page-index'
import { descendantGlob } from '@/lib/page-tree'
import { queryClient } from '@/lib/query-client'
import { useNavigationStore } from '@/stores/navigation'
import { usePageBrowserFiltersStore } from '@/stores/pageBrowserFilters'
import { useSpaceStore } from '@/stores/space'
import { useTabsStore } from '@/stores/tabs'

/** The page whose title is `path`, where there is one. */
export async function pageAtPath(path: string): Promise<PageHeading | undefined> {
  const { currentSpaceId } = useSpaceStore.getState()
  if (currentSpaceId == null) return undefined
  try {
    const pages = await queryClient.query(pageIndexQuery(currentSpaceId))
    return pages.find((p) => p.content === path)
  } catch (err) {
    logger.warn('open-page-folder', 'page list unread', { path }, err)
    return undefined
  }
}

/** Open the page at `path`, by `open`, or Pages at the folder, until Pages is left, when no page is there. */
export async function openPageFolder(
  path: string,
  open: (pageId: string, title: string) => void = useTabsStore.getState().navigateToPage,
): Promise<void> {
  const { currentSpaceId } = useSpaceStore.getState()
  if (currentSpaceId == null) return
  const page = await pageAtPath(path)
  if (page) {
    open(page.id, path)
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
