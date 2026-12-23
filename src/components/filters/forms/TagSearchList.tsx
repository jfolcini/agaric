/**
 * TagSearchList — the inline tag search every filter surface shares: a cmdk
 * input and list over the debounced `listTagsByPrefix` IPC. Callers own the
 * shell around it (a popover, a step flow) and pick which field of the row
 * they store: agenda filters take the name, `FilterPrimitive` surfaces the id.
 */

import { Check } from 'lucide-react'
import type React from 'react'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command'
import { Spinner } from '@/components/ui/spinner'
import { useDebouncedCallback } from '@/hooks/useDebouncedCallback'
import { unwrap } from '@/lib/app-error'
import { commands, type TagCacheRow } from '@/lib/bindings'
import { PAGINATION_LIMIT } from '@/lib/constants'
import { foldForSearch } from '@/lib/fold-for-search'
import { logger } from '@/lib/logger'
import { requireActiveScope } from '@/lib/space-scope'
import { cn } from '@/lib/utils'
import { useSpaceStore } from '@/stores/space'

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
  const [rows, setRows] = useState<TagCacheRow[]>([])
  const [loading, setLoading] = useState(true)
  // Two searches can resolve out of order; only the latest may write.
  const latestRequest = useRef(0)

  const search = useDebouncedCallback((prefix) => {
    const request = ++latestRequest.current
    const isLatest = () => request === latestRequest.current
    const spaceId = useSpaceStore.getState().currentSpaceId
    if (spaceId == null) {
      setRows([])
      setLoading(false)
      return
    }
    commands
      .listTagsByPrefix(prefix, PAGINATION_LIMIT, requireActiveScope(spaceId))
      .then(unwrap)
      .then((found) => {
        if (isLatest()) setRows(found)
      })
      .catch((err: unknown) => {
        logger.warn('TagSearchList', 'tag search failed', { prefix }, err)
        if (isLatest()) setRows([])
      })
      .finally(() => {
        if (isLatest()) setLoading(false)
      })
  }, 300)

  useEffect(() => {
    search.schedule(query.trim())
  }, [query, search])

  // The rows answer the last search; the typed text can already rule some out.
  const typedPrefix = foldForSearch(query.trim())
  const matching = rows.filter((tag) => foldForSearch(tag.name).startsWith(typedPrefix))

  return (
    <Command shouldFilter={false} label={t('search.searchTags')}>
      <CommandInput
        value={query}
        onValueChange={(value) => {
          setQuery(value)
          setLoading(true)
          // An answer to the older text no longer settles the list.
          latestRequest.current++
        }}
        placeholder={t('search.searchTags')}
        aria-label={t('search.searchTags')}
        // oxlint-disable-next-line jsx-a11y/no-autofocus -- the list mounts only once the user opened a tag filter, so the search box is where they are about to type
        autoFocus={autoFocus}
      />
      <CommandList aria-busy={loading}>
        {matching.length === 0 && loading && (
          <div className="p-2">
            <Spinner className="mx-auto text-muted-foreground" />
          </div>
        )}
        {matching.length === 0 && !loading && (
          <CommandEmpty>{t('search.noTagsFound')}</CommandEmpty>
        )}
        {matching.map((tag) => {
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
    </Command>
  )
}
