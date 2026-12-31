/** The saved views of Advanced Query whose name holds the typed text, under a heading of their own. */

import { ListFilter } from 'lucide-react'
import type React from 'react'
import { useTranslation } from 'react-i18next'

import { openSavedQuery } from '@/components/AdvancedQuery/open-saved-query'
import { CommandGroup, CommandItem } from '@/components/ui/command'
import { useSavedViews } from '@/hooks/useSavedViews'
import { matchesSearchFolded } from '@/lib/fold-for-search'
import { keepCaret } from '@/stores/close-palette'
import { useNavigationStore } from '@/stores/navigation'
import { LEGACY_SPACE_KEY, useSpaceStore } from '@/stores/space'

const MAX_VIEWS = 5

interface MatchingView {
  id: string
  name: string
  spec: unknown
}

export function useMatchingViews(typed: string): MatchingView[] {
  const { views } = useSavedViews()
  if (typed === '') return []
  return views
    .flatMap(({ id, name, payload }) =>
      payload.kind === 'query' && matchesSearchFolded(name, typed)
        ? [{ id, name, spec: payload.spec }]
        : [],
    )
    .slice(0, MAX_VIEWS)
}

export function MatchingViews({
  views,
  onClose,
}: {
  views: readonly MatchingView[]
  onClose: () => void
}): React.ReactElement | null {
  const { t } = useTranslation()
  if (views.length === 0) return null
  const open = (view: MatchingView): void => {
    const spaceKey = useSpaceStore.getState().currentSpaceId ?? LEGACY_SPACE_KEY
    keepCaret()
    onClose()
    if (openSavedQuery(spaceKey, view, t)) useNavigationStore.getState().setView('query')
  }
  return (
    <CommandGroup heading={t('pageBrowser.savedViews.trigger')} data-testid="palette-saved-views">
      {views.map((view) => (
        <CommandItem
          key={view.id}
          value={`view:${view.id}`}
          onSelect={() => open(view)}
          className="gap-2"
        >
          <ListFilter className="size-4 text-muted-foreground" aria-hidden="true" />
          <span className="truncate">{view.name}</span>
        </CommandItem>
      ))}
    </CommandGroup>
  )
}
