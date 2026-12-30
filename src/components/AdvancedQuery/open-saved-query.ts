import type { TFunction } from 'i18next'

import { notify } from '@/lib/notify'
import { parseQuerySpec, useAdvancedQueryStore } from '@/stores/advancedQuery'

export function notifyUnreadable(err: unknown, t: TFunction): void {
  notify.error(err instanceof Error ? err : t('advancedQuery.savedViews.loadError'))
}

/** Load a saved view into Advanced Query's builder. Whether it could be read; if not, a toast says so. */
export function openSavedQuery(
  spaceKey: string,
  view: { id: string; spec: unknown },
  t: TFunction,
): boolean {
  try {
    const { loadView, setLoadedView } = useAdvancedQueryStore.getState()
    // The results show the loaded query; a toast would cover them.
    loadView(spaceKey, parseQuerySpec(view.spec))
    setLoadedView(spaceKey, view.id)
    return true
  } catch (err) {
    notifyUnreadable(err, t)
    return false
  }
}
