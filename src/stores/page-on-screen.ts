import { useNavigationStore } from '@/stores/navigation'
import { type PageEntry, selectPageStack, useTabsStore } from '@/stores/tabs'

/** The page open in the editor, if that is the view on screen. */
export function pageOnScreen(): PageEntry | undefined {
  if (useNavigationStore.getState().currentView !== 'page-editor') return undefined
  return selectPageStack(useTabsStore.getState()).at(-1)
}
