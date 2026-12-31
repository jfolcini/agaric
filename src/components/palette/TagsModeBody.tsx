/**
 * Tags-mode body (`#` prefix → block_type=tag search).
 */

import { Hash } from 'lucide-react'
import type React from 'react'
import { useEffect, useMemo, useState } from 'react'
import type { useTranslation } from 'react-i18next'

import { PALETTE_DEBOUNCE_MS, TAGS_QUERY_LIMIT } from '@/components/palette/constants'
import { CommandEmpty, CommandGroup, CommandItem } from '@/components/ui/command'
import { useDebouncedCallback } from '@/hooks/useDebouncedCallback'
import { useFailedOnce } from '@/hooks/useFailedOnce'
import { useGenerationGuard } from '@/hooks/useGenerationGuard'
import { isCancellation } from '@/lib/app-error'
import type { SearchBlockRow, TagCacheRow } from '@/lib/bindings'
import { matchesSearchFolded } from '@/lib/fold-for-search'
import { searchBlocks } from '@/lib/ipc-helpers'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { INTERACTIONS, traceInteraction } from '@/lib/observability'
import { searchBlocksLimit } from '@/lib/safe-limit'
import { quoteValueIfNeeded } from '@/lib/search-query/serialize'
import { useSpaceStore } from '@/stores/space'
import { useCommandPaletteStore } from '@/stores/useCommandPaletteStore'

/** A tag; choosing it lists what has the tag in the search view. */
export function TagRow({
  id,
  name,
  onEscalate,
  t,
}: {
  id: string
  name: string
  onEscalate: (q: string) => void
  t: ReturnType<typeof useTranslation>['t']
}): React.ReactElement {
  return (
    <CommandItem
      value={`tag:${id}`}
      onSelect={() => onEscalate(`tag:#${quoteValueIfNeeded(name)}`)}
      data-testid={`palette-tag-${id}`}
      className="gap-2"
    >
      <Hash className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
      <span className="truncate">{name.length > 0 ? name : t('palette.tagsUnnamed')}</span>
    </CommandItem>
  )
}

/**
 * Tags-mode body — debounced `searchBlocks({ blockTypeFilter: 'tag' })`
 * with on-select escalation to the search view seeded by
 * `tag:#<name>` (inline filter syntax). The escalation keeps
 * the palette out of the navigation business and reuses the existing
 * find-in-files surface for tag filtering.
 */
export function TagsModeBody({
  allTags,
  onEscalate,
  onAnswer,
  t,
}: {
  /** The space's tags; the most used of them are listed until something is typed. */
  allTags: readonly TagCacheRow[]
  onEscalate: (q: string) => void
  /** Told the text its rows are for, with each answer, and `null` as they leave. */
  onAnswer: (query: string | null) => void
  t: ReturnType<typeof useTranslation>['t']
}): React.ReactElement {
  const currentSpaceId = useSpaceStore((s) => s.currentSpaceId)
  const spaceIsReady = useSpaceStore((s) => s.isReady)
  const query = useCommandPaletteStore((s) => s.query)
  const filter = query.trim()

  const [answer, setAnswer] = useState<{ query: string; rows: SearchBlockRow[] }>({
    query: '',
    rows: [],
  })
  const [loading, setLoading] = useState(false)
  const [debouncedQuery, setDebouncedQuery] = useState('')
  // Shared race-discard hook.
  const tagsGen = useGenerationGuard()
  // Once-per-session failure surface.
  const surfaceTagsFailureOnce = useFailedOnce()
  const debounced = useDebouncedCallback((value: string) => {
    setDebouncedQuery(value)
  }, PALETTE_DEBOUNCE_MS)

  useEffect(() => {
    debounced.cancel()
    debounced.schedule(filter)
  }, [filter, debounced])

  useEffect(() => {
    if (!spaceIsReady) return
    const gen = tagsGen.next()
    if (debouncedQuery === '') {
      // oxlint-disable-next-line react/set-state-in-effect -- the end of an answer, as below: the rows of the cleared text would stand in for those of the next one; see #4407
      setAnswer({ query: '', rows: [] })
      onAnswer('')
      return
    }
    const nothing = { query: debouncedQuery, rows: [] }
    // `spaceIsReady` can be true with no space, and `searchBlocks` rejects that scope.
    if (currentSpaceId == null) {
      setAnswer(nothing)
      onAnswer(debouncedQuery)
      setLoading(false)
      return
    }
    setLoading(true)
    // Trace the palette tag-lookup interaction. The invoke is
    // dispatched synchronously inside the callback so the backend command span
    // parents under it; no attributes (the query text is never traced).
    traceInteraction(INTERACTIONS.PALETTE_QUERY, () =>
      searchBlocks({
        query: debouncedQuery,
        blockTypeFilter: 'tag',
        limit: searchBlocksLimit(TAGS_QUERY_LIMIT),
        spaceId: currentSpaceId,
      }),
    )
      .then((resp) => {
        if (!tagsGen.isCurrent(gen)) return
        setAnswer({ query: debouncedQuery, rows: resp.items })
        onAnswer(debouncedQuery)
        setLoading(false)
      })
      .catch((err) => {
        if (!tagsGen.isCurrent(gen)) return
        // See sibling catch site rationale.
        if (isCancellation(err)) return
        logger.warn('CommandPalette', 'tags search failed', { query: debouncedQuery }, err)
        // Once-per-session toast for real failures.
        surfaceTagsFailureOnce('palette:tags', () => notify.error(t('search.failed')))
        setAnswer(nothing)
        onAnswer(debouncedQuery)
        setLoading(false)
      })
  }, [debouncedQuery, currentSpaceId, spaceIsReady, tagsGen, surfaceTagsFailureOnce, onAnswer, t])

  useEffect(() => () => onAnswer(null), [onAnswer])

  const mostUsed = useMemo(
    () =>
      allTags
        .toSorted((a, b) => b.usage_count - a.usage_count || a.name.localeCompare(b.name))
        .slice(0, TAGS_QUERY_LIMIT)
        .map((tag) => ({ id: tag.tag_id, content: tag.name })),
    [allTags],
  )
  const answered = answer.query === filter
  // Until the typed text is answered, the older rows it is in stay up.
  const found = answered
    ? answer.rows
    : (answer.query === '' ? mostUsed : answer.rows).filter((tag) =>
        matchesSearchFolded(tag.content ?? '', filter),
      )
  // The tag of the very name comes first, also before the answer and where it ranks lower.
  const named = allTags.find((tag) => tag.name.toLowerCase() === filter.toLowerCase())
  const namedFirst = named
    ? [{ id: named.tag_id, content: named.name }, ...found.filter((tag) => tag.id !== named.tag_id)]
    : found
  const tags = filter === '' ? mostUsed : namedFirst

  if ((filter === '' || (answered && !loading)) && tags.length === 0) {
    return (
      <CommandEmpty data-testid="palette-tags-empty">
        {filter.length === 0 ? t('palette.tagsWelcomeEmpty') : t('palette.tagsNoResults')}
      </CommandEmpty>
    )
  }

  return (
    <CommandGroup heading={t('palette.tagsTitle')} data-testid="palette-tags-group">
      {tags.map((tag) => (
        <TagRow key={tag.id} id={tag.id} name={tag.content ?? ''} onEscalate={onEscalate} t={t} />
      ))}
    </CommandGroup>
  )
}
