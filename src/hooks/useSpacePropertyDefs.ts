/**
 * useSpacePropertyDefs — the active space's property definitions by key, the
 * built-ins' included, read once per space and shared by every mark on
 * a value that doesn't fit its key. Read again on `invalidatePropertyCaches()`,
 * which the change feed calls after a definition write, as every out-of-band
 * write does. Unread, or failed to read, it answers
 * `undefined`, and no value is marked.
 */

import { queryOptions, skipToken, useQuery } from '@tanstack/react-query'

import type { PropertyDefinition } from '@/lib/bindings'
import { foldPropertyKey } from '@/lib/inline-property-parse'
import { logger } from '@/lib/logger'
import { propertyDefsQueryKey } from '@/lib/property-caches'
import { NO_CHOICES, type PropertyChoices, selectOptions } from '@/lib/property-fit'
import { listAllPropertyDefs } from '@/lib/property-save-utils'
import { queryClient } from '@/lib/query-client'
import { useSpaceStore } from '@/stores/space'

async function loadDefs(spaceId: string): Promise<PropertyDefinition[]> {
  try {
    return await listAllPropertyDefs(spaceId)
  } catch (err) {
    logger.warn('useSpacePropertyDefs', 'failed to load property definitions', { spaceId }, err)
    throw err
  }
}

function byKey(defs: PropertyDefinition[]): ReadonlyMap<string, PropertyDefinition> {
  return new Map(defs.map((def) => [def.key, def]))
}

function defsQuery(spaceId: string | null) {
  return queryOptions({
    queryKey: propertyDefsQueryKey(spaceId),
    queryFn: spaceId === null ? skipToken : () => loadDefs(spaceId),
  })
}

/** The active space's definitions as a list. `enabled: false` defers the read. */
export function useSpacePropertyDefList(enabled = true) {
  const spaceId = useSpaceStore((s) => s.currentSpaceId)
  return useQuery({ ...defsQuery(spaceId), enabled }, queryClient)
}

export function useSpacePropertyDefs(): ReadonlyMap<string, PropertyDefinition> | undefined {
  const spaceId = useSpaceStore((s) => s.currentSpaceId)
  const { data } = useQuery({ ...defsQuery(spaceId), select: byKey }, queryClient)
  return data
}

/**
 * The values `key` is chosen from in `spaceId`, for an editor extension, which
 * has no hooks and no time to wait: none until the definitions this call loads
 * are there.
 */
export function propertyChoices(key: string, spaceId: string | null): PropertyChoices {
  if (spaceId === null) return NO_CHOICES
  const { queryKey } = defsQuery(spaceId)
  // `loadDefs` has logged a failure.
  void queryClient.query({ queryKey, queryFn: () => loadDefs(spaceId) }).catch(() => undefined)
  const folded = foldPropertyKey(key)
  const def = queryClient
    .getQueryData<PropertyDefinition[]>(queryKey)
    ?.find((known) => foldPropertyKey(known.key) === folded)
  if (def?.value_type !== 'select' || !def.options) return NO_CHOICES
  return { values: selectOptions(def.options).map(String), multiple: def.multiple === true }
}
