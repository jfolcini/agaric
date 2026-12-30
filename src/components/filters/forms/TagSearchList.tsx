/**
 * TagSearchList — the inline tag search every filter surface shares: a cmdk
 * input and list over the space's tags, which it reads once and searches
 * itself, as the `#` picker does. Callers own the shell around it (a popover, a
 * step flow) and pick which field of the row they store: agenda filters take
 * the name, `FilterPrimitive` surfaces the id. Where a tag is put on something
 * (`canCreate`), a last row makes the one typed.
 */

import { Check, Plus } from 'lucide-react'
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
import { searchTags, useSpaceTags } from '@/hooks/useSpaceTags'
import { unwrap } from '@/lib/app-error'
import { commands, type TagCacheRow } from '@/lib/bindings'
import { PAGINATION_LIMIT } from '@/lib/constants'
import { logger } from '@/lib/logger'
import { notifyTagAdded } from '@/lib/name-change-bus'
import { dashedTagName, nameKey } from '@/lib/name-tokens'
import { notify } from '@/lib/notify'
import { requireActiveScope } from '@/lib/space-scope'
import { useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'

export function TagSearchList({
  onSelect,
  isSelected,
  canCreate = false,
  autoFocus = true,
}: {
  onSelect: (tag: TagCacheRow) => void
  isSelected?: (tag: TagCacheRow) => boolean
  /** Offers to make a tag of a name none has, and selects it. */
  canCreate?: boolean
  /** Off where the list is one field of a form that has the focus elsewhere. */
  autoFocus?: boolean
}): React.ReactElement {
  const { t } = useTranslation()
  const [typed, setTyped] = useState('')
  // `#` is how a tag is written, never part of its name.
  const query = typed.trim().replace(/^#/, '')
  const [creating, setCreating] = useState(false)
  const spaceId = useSpaceStore((s) => s.currentSpaceId)
  const { tags, loading, error } = useSpaceTags(spaceId)
  const matching = searchTags(tags, query)
  const newName = dashedTagName(query)
  const known = (name: string) => tags.some((tag) => nameKey(tag.name) === nameKey(name))
  const offersCreate =
    canCreate && newName !== '' && !loading && error === null && !known(query) && !known(newName)

  const create = async () => {
    if (creating || spaceId === null) return
    setCreating(true)
    try {
      const scope = requireActiveScope(spaceId)
      const made = unwrap(await commands.createBlock('tag', newName, null, null, scope, null))
      const tag: TagCacheRow = {
        tag_id: made.id,
        name: newName,
        usage_count: 0,
        updated_at: new Date().toISOString(),
      }
      useResolveStore.getState().set(tag.tag_id, tag.name, false)
      notifyTagAdded(tag.tag_id, tag.name, spaceId)
      onSelect(tag)
    } catch (err) {
      logger.error('TagSearchList', 'creating a tag failed', { name: newName }, err)
      notify.error(t('tags.createFailed'))
    }
    setCreating(false)
  }

  return (
    <Command shouldFilter={false} label={t('search.searchTags')}>
      <CommandInput
        value={typed}
        onValueChange={setTyped}
        placeholder={t('search.searchTags')}
        // oxlint-disable-next-line jsx-a11y/no-autofocus -- the list mounts only once the user opened a tag filter, so the search box is where they are about to type
        autoFocus={autoFocus}
      />
      <CommandList aria-busy={loading}>
        {loading && (
          <div className="p-2">
            <Spinner className="mx-auto text-muted-foreground" />
          </div>
        )}
        {!loading && <CommandEmpty>{t('search.noTagsFound')}</CommandEmpty>}
        {matching.slice(0, PAGINATION_LIMIT).map((tag) => {
          const selected = isSelected?.(tag)
          return (
            <CommandItem
              key={tag.tag_id}
              value={tag.tag_id}
              aria-checked={selected}
              onSelect={() => onSelect(tag)}
            >
              <span className="truncate">{tag.name}</span>
              {selected && <Check aria-hidden="true" className="ml-auto h-4 w-4 shrink-0" />}
            </CommandItem>
          )
        })}
        {offersCreate && (
          <CommandItem value="create" disabled={creating} onSelect={() => void create()}>
            <Plus aria-hidden="true" />
            <span className="truncate">{t('pageHeader.createTag', { name: newName })}</span>
          </CommandItem>
        )}
      </CommandList>
      {matching.length > PAGINATION_LIMIT && (
        <output className="border-t px-3 py-2 text-xs text-muted-foreground">
          {t('search.moreTags')}
        </output>
      )}
    </Command>
  )
}
