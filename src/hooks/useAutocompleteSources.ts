/**
 * Resolve `AutocompleteItem[]` for the caret-anchored
 * autocomplete popover.
 *
 * Composes static value lists (state / priority / due / scheduled / edited) with
 * dynamic sources (tag names via IPC, path-history MRU, property keys
 * cached for the session). The hook is the single source of truth for
 * "what should the popover show right now"; the orchestrator
 * (`SearchPanel`) only owns popover open-state and item-selection
 * wiring.
 */

import { useQuery } from '@tanstack/react-query'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { useFailedOnce } from '@/hooks/useFailedOnce'
import { useGenerationGuard } from '@/hooks/useGenerationGuard'
import { isCancellation, unwrap } from '@/lib/app-error'
import type { AutocompleteItem } from '@/lib/autocomplete-item'
import { commands } from '@/lib/bindings'
import { foldForSearch } from '@/lib/fold-for-search'
import { LAST_EDITED_BUCKETS } from '@/lib/last-edited'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { getPathHistory } from '@/lib/path-history'
import { PRIORITY_LEVELS } from '@/lib/priority-levels'
import {
  ensurePropertyKeysInvalidationListener,
  propertyKeysQueryOptions,
} from '@/lib/property-keys-cache'
import {
  ensurePropertyValuesInvalidationListener,
  PROPERTY_VALUES_EMPTY,
  propertyValuesQueryOptions,
} from '@/lib/property-values-cache'
import { queryClient } from '@/lib/query-client'
import { paginationLimit } from '@/lib/safe-limit'
import type { AutocompleteAnchor } from '@/lib/search-query/autocomplete'
import { requireActiveScope } from '@/lib/space-scope'
import { TASK_STATE_AUTOCOMPLETE_VALUES } from '@/lib/task-states'

export const STATE_VALUES = TASK_STATE_AUTOCOMPLETE_VALUES
export const DATE_BUCKET_VALUES = [
  'today',
  'yesterday',
  'overdue',
  'this-week',
  'this-month',
  'next-week',
  'older',
  'none',
] as const

/** The named windows, then one number of days to change. */
const EDITED_VALUES: readonly string[] = [...LAST_EDITED_BUCKETS.map(({ word }) => word), '7d']

const TAG_DEBOUNCE_MS = 150
const TAG_LIMIT = 20

/** Stable empty-array reference for the propKey list before it resolves. */
const EMPTY: string[] = []
/** The priority levels the filter parser accepts, plus `none` as the cycle has. */
const PRIORITY_VALUES: readonly string[] = [...PRIORITY_LEVELS, 'none']

export interface UseAutocompleteSourcesArgs {
  anchor: AutocompleteAnchor
  spaceId: string | null
}

export interface UseAutocompleteSourcesResult {
  items: AutocompleteItem[]
  loading: boolean
}

function projectStatic(values: readonly string[], query: string): AutocompleteItem[] {
  const lowered = query.toLowerCase()
  return values.filter((v) => v.toLowerCase().startsWith(lowered)).map((v) => ({ value: v }))
}

/**
 * Merge the `select` definition's options (preferred, so the canonical
 * vocabulary leads) with the live usage-ranked values, de-duplicated, then
 * prefix-filter by the typed query. Select options come first; usage-ranked
 * values follow in backend order.
 */
function mergePropValueSuggestions(
  options: string[],
  values: string[],
  query: string,
): AutocompleteItem[] {
  const merged: string[] = []
  const seen = new Set<string>()
  for (const v of [...options, ...values]) {
    if (seen.has(v)) continue
    seen.add(v)
    merged.push(v)
  }
  const lowered = query.toLowerCase()
  return merged.filter((v) => v.toLowerCase().startsWith(lowered)).map((v) => ({ value: v }))
}

export function useAutocompleteSources(
  args: UseAutocompleteSourcesArgs,
): UseAutocompleteSourcesResult {
  const { anchor, spaceId } = args

  const active = anchor?.active ?? null
  const query = anchor?.query ?? ''

  // Tag IPC state — kept separate from synchronous projections so the
  // popover can stay open, on the previous items the typed query still
  // matches, while a new request flies.
  const [tagItems, setTagItems] = useState<AutocompleteItem[]>([])
  const [tagLoading, setTagLoading] = useState(false)

  // Property-key list comes from the shared TanStack query: space-keyed,
  // in-flight-dedup, invalidated on `block:properties-changed`. The query is
  // enabled only while the propKey anchor is active, but another consumer
  // (picker, backlink filter) may have already primed the cache, in which
  // case the popover gets results instantly. The explicit `queryClient` arg
  // keeps the hook independent of a `QueryClientProvider` ancestor.
  const { data: propKeysData } = useQuery(
    { ...propertyKeysQueryOptions(spaceId), enabled: active === 'propKey' },
    queryClient,
  )
  const propKeys = propKeysData ?? EMPTY

  // Property-VALUE suggestions for the value side of
  // `prop:key=value`. The candidate list is the union of (a) the live
  // usage-ranked `value_text` values from the backend (key- and space-scoped
  // query, invalidated on `block:properties-changed`) and (b) for a `select`-typed
  // definition, the definition's configured options. The select options
  // are *preferred*: they lead the list so the canonical vocabulary surfaces
  // first even before any block has recorded that value yet.
  const propValueKey = anchor?.active === 'propValue' ? anchor.key : null
  // The empty key (no propValue anchor) disables the query.
  const { data: propValuesData } = useQuery(
    propertyValuesQueryOptions(propValueKey ?? '', spaceId),
    queryClient,
  )
  const propValues = propValuesData ?? PROPERTY_VALUES_EMPTY
  // Select-definition options keyed by property key. Fetched once per key
  // on first propValue activation; a `null` entry records "fetched, not a
  // select / no options" so we don't refetch.
  const [selectOptions, setSelectOptions] = useState<Record<string, string[] | null>>({})
  // Mirror `selectOptions` into a ref so the lazy-fetch effect can
  // read the "already resolved for this key?" guard WITHOUT listing
  // `selectOptions` in its deps. Otherwise any key's resolution changes the
  // object identity and needlessly re-runs the effect for the active key,
  // re-firing the idempotent value-fetch each time.
  const selectOptionsRef = useRef(selectOptions)
  // Mirrored in a dependency-array-less layout effect (not during render) so the
  // ref refreshes on every commit, before paint and before any passive effect.
  useLayoutEffect(() => {
    selectOptionsRef.current = selectOptions
  })

  // Shared race-discard hook. The guard bumps on
  // every tag-anchor activation AND on every keystroke while active;
  // stale resolutions check it before writing state. Leaving the
  // `tag` anchor entirely also bumps the guard so an in-flight
  // resolution can't strand stale items for a later return-to-tag.
  const tagGen = useGenerationGuard()
  // Once-per-session failure surface.
  const surfaceFailureOnce = useFailedOnce()
  const { t } = useTranslation()
  const tagDebounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  // ── PropKey invalidation wiring ───────────────────────────────────
  // The fetch itself is driven by the `useQuery` above (enabled while the
  // propKey anchor is active); this effect only registers the event →
  // invalidate listener so a `block:properties-changed` write refreshes the
  // key list. Idempotent and process-lifetime.
  useEffect(() => {
    if (active !== 'propKey') return
    ensurePropertyKeysInvalidationListener()
  }, [active])

  // ── PropValue lazy resolve ────────────────────────────────
  // On propValue activation: (1) register the values invalidation listener
  // (the fetch is driven by the `useQuery` above), and (2) one-shot resolve
  // the key's definition so a `select` type can seed its options. Keyed on
  // `propValueKey`, so switching keys re-resolves cleanly.
  useEffect(() => {
    if (active !== 'propValue' || propValueKey == null || propValueKey === '') return
    ensurePropertyValuesInvalidationListener()
    // Resolve the definition once per key, in the space whose definitions
    // apply. `undefined` in the map means "not yet fetched"; we record
    // `string[]` for select options or `null` otherwise so the fetch never
    // repeats for the same key.
    if (spaceId != null && selectOptionsRef.current[propValueKey] === undefined) {
      let cancelled = false
      commands
        .getPropertyDef(spaceId, propValueKey)
        .then(unwrap)
        .then((def) => {
          if (cancelled) return
          let opts: string[] | null = null
          if (def?.value_type === 'select' && def.options != null) {
            try {
              const parsed: unknown = JSON.parse(def.options)
              if (Array.isArray(parsed)) {
                opts = parsed.filter((o): o is string => typeof o === 'string')
              }
            } catch {
              opts = null
            }
          }
          setSelectOptions((prev) => ({ ...prev, [propValueKey]: opts }))
        })
        .catch(() => {
          if (cancelled) return
          setSelectOptions((prev) => ({ ...prev, [propValueKey]: null }))
        })
      return () => {
        cancelled = true
      }
    }
    return undefined
  }, [active, propValueKey, spaceId])

  // ── Tag IPC (debounced, stale-while-loading) ──────────────────────
  useEffect(() => {
    if (active !== 'tag') {
      // Bump the guard so any in-flight tag promise that resolves
      // later can't strand stale items for a future return-to-tag.
      tagGen.next()
      if (tagDebounceTimerRef.current) {
        clearTimeout(tagDebounceTimerRef.current)
        tagDebounceTimerRef.current = null
      }
      // oxlint-disable-next-line react/set-state-in-effect -- clears the tag spinner when the active autocomplete kind switches away from `tag` and the debounced IPC is cancelled; see #4407
      setTagLoading(false)
      return
    }

    if (tagDebounceTimerRef.current) clearTimeout(tagDebounceTimerRef.current)
    const requestId = tagGen.next()
    setTagLoading(true)
    tagDebounceTimerRef.current = setTimeout(() => {
      tagDebounceTimerRef.current = null
      if (spaceId == null) {
        setTagItems([])
        setTagLoading(false)
        return
      }
      commands
        .listTagsByPrefix(query, paginationLimit(TAG_LIMIT), requireActiveScope(spaceId))
        .then(unwrap)
        .then((rows) => {
          if (!tagGen.isCurrent(requestId)) return
          setTagItems(rows.map((row) => ({ value: row.name })))
          setTagLoading(false)
        })
        .catch((err: unknown) => {
          if (!tagGen.isCurrent(requestId)) return
          // See CommandPalette.tsx for the cancellation rationale.
          if (isCancellation(err)) return
          logger.warn('useAutocompleteSources', 'listTagsByPrefix failed', { prefix: query }, err)
          // Once-per-session toast for real failures.
          surfaceFailureOnce('autocomplete:tags', () => notify.error(t('search.failed')))
          setTagLoading(false)
        })
    }, TAG_DEBOUNCE_MS)

    return () => {
      if (tagDebounceTimerRef.current) {
        clearTimeout(tagDebounceTimerRef.current)
        tagDebounceTimerRef.current = null
      }
    }
  }, [active, query, spaceId, tagGen, surfaceFailureOnce, t])

  if (anchor == null) {
    return { items: [], loading: false }
  }

  switch (anchor.active) {
    // Negated kinds (`notState`/`notPriority`) share the positive
    // value vocabulary; they carry a distinct anchor kind only so the
    // negation signal is preserved should negated-chip UX ever diverge.
    case 'state':
    case 'notState': {
      return { items: projectStatic(STATE_VALUES, anchor.query), loading: false }
    }
    case 'priority':
    case 'notPriority': {
      return { items: projectStatic(PRIORITY_VALUES, anchor.query), loading: false }
    }
    case 'due':
    case 'scheduled': {
      return { items: projectStatic(DATE_BUCKET_VALUES, anchor.query), loading: false }
    }
    case 'edited': {
      return { items: projectStatic(EDITED_VALUES, anchor.query), loading: false }
    }
    case 'pathInclude':
    case 'pathExclude': {
      const history = getPathHistory(spaceId)
      return { items: projectStatic(history, anchor.query), loading: false }
    }
    case 'tag': {
      const typedPrefix = foldForSearch(anchor.query)
      return {
        items: tagItems.filter((tag) => foldForSearch(tag.value).startsWith(typedPrefix)),
        loading: tagLoading,
      }
    }
    case 'propKey': {
      // `usePropertyKeysCache` returns the stable empty array until the
      // first fetch resolves; `loading: false` because the cache is
      // shared with the rest of the app and we don't own its lifecycle.
      return { items: projectStatic(propKeys, anchor.query), loading: false }
    }
    case 'propValue': {
      // Select options (preferred) merged with usage-ranked values, deduped and
      // prefix-filtered — see `mergePropValueSuggestions`.
      const opts = (propValueKey != null ? selectOptions[propValueKey] : null) ?? []
      return {
        items: mergePropValueSuggestions(opts, propValues, anchor.query),
        loading: false,
      }
    }
    default: {
      return { items: [], loading: false }
    }
  }
}
