/**
 * TagSearchList — the inline tag search every filter surface shares: a cmdk
 * input and list over the space's tags, which it reads once and searches
 * itself, as the `#` picker does. Callers own the shell around it (a popover, a
 * step flow) and pick which field of the row they store: agenda filters take
 * the name, `FilterPrimitive` surfaces the id.
 */

import { useQuery } from '@tanstack/react-query'
import { Check } from 'lucide-react'
import { matchSorter, rankings } from 'match-sorter'
import type React from 'react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command'
import { Spinner } from '@/components/ui/spinner'
import { unwrap } from '@/lib/app-error'
import { commands, type TagCacheRow } from '@/lib/bindings'
import { PAGINATION_LIMIT } from '@/lib/constants'
import { foldForSearch } from '@/lib/fold-for-search'
import { logger } from '@/lib/logger'
import { queryClient } from '@/lib/query-client'
import { requireActiveScope } from '@/lib/space-scope'
import { cn } from '@/lib/utils'
import { useSpaceStore } from '@/stores/space'

/** The tags of the active space; an open reads them again. */
function useSpaceTags(): { tags: TagCacheRow[]; loading: boolean } {
  const spaceId = useSpaceStore((s) => s.currentSpaceId)
  const { data = [], isLoading } = useQuery(
    {
      queryKey: ['tagSearch', spaceId],
      staleTime: 0,
      enabled: spaceId !== null,
      queryFn: async (): Promise<TagCacheRow[]> => {
        try {
          return unwrap(await commands.listAllTagsInSpace(requireActiveScope(spaceId ?? '')))
        } catch (err) {
          logger.warn('TagSearchList', 'reading the tags failed', { spaceId }, err)
          throw err
        }
      },
    },
    queryClient,
  )
  return { tags: data, loading: isLoading }
}

/** The tags whose name holds `typed`, those it starts first. */
function searchTags(tags: TagCacheRow[], typed: string): TagCacheRow[] {
  return matchSorter(tags, foldForSearch(typed.trim()), {
    keys: [(tag) => foldForSearch(tag.name)],
    threshold: rankings.CONTAINS,
  })
}

export function TagSearchList({
  onSelect,
  isSelected,
  autoFocus = true,
}: {
  onSelect: (tag: TagCacheRow) => void
  isSelected?: (tag: TagCacheRow) => boolean
  /** Off where the list is one field of a form that has the focus elsewhere. */
  autoFocus?: boolean
}): React.ReactElement {
  const { t } = useTranslation()
  const [query, setQuery] = useState('')
  const { tags, loading } = useSpaceTags()
  const matching = searchTags(tags, query)

  return (
    <Command shouldFilter={false} label={t('search.searchTags')}>
      <CommandInput
        value={query}
        onValueChange={setQuery}
        placeholder={t('search.searchTags')}
        aria-label={t('search.searchTags')}
        // oxlint-disable-next-line jsx-a11y/no-autofocus -- the list mounts only once the user opened a tag filter, so the search box is where they are about to type
        autoFocus={autoFocus}
      />
      <CommandList aria-busy={loading}>
        {loading && (
          <div className="p-2">
            <Spinner className="mx-auto text-muted-foreground" />
          </div>
        )}
        {matching.length === 0 && !loading && (
          <CommandEmpty>{t('search.noTagsFound')}</CommandEmpty>
        )}
        {matching.slice(0, PAGINATION_LIMIT).map((tag) => {
          const selected = isSelected?.(tag) ?? false
          return (
            <CommandItem
              key={tag.tag_id}
              value={tag.tag_id}
              aria-checked={isSelected ? selected : undefined}
              onSelect={() => onSelect(tag)}
            >
              <span className="truncate">{tag.name}</span>
              <Check
                aria-hidden="true"
                className={cn('ml-auto h-4 w-4 shrink-0', !selected && 'invisible')}
              />
            </CommandItem>
          )
        })}
      </CommandList>
      {matching.length > PAGINATION_LIMIT && (
        <output className="border-t px-3 py-2 text-xs text-muted-foreground">
          {t('search.moreTags')}
        </output>
      )}
    </Command>
  )
}
