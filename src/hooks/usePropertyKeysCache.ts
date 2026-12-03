/**
 * usePropertyKeysCache — React adapter over the TanStack Query-backed cache
 * in `src/lib/property-keys-cache.ts`.
 *
 * Three components consume the property-key list to populate filter
 * pickers (`PropertyValuePicker`, `BacklinkFilterBuilder` inside
 * `LinkedReferences` / `UnlinkedReferences`). Each used to fire its own
 * `useEffect([])` IPC on mount; the shared query collapses every consumer of
 * the same `spaceId` to a single in-flight fetch and shares the cached result
 * across mounts.
 *
 * #2596 (pilot): the hook is now a thin `useQuery` binding. It passes the
 * module-level `queryClient` singleton *explicitly* as the second argument so
 * it needs no `QueryClientProvider` ancestor, and re-exports the public
 * surface (`invalidatePropertyKeysCache`, `_resetPropertyKeysCacheForTest`)
 * so existing callers keep importing from `../hooks/usePropertyKeysCache`.
 */

import { useQuery } from '@tanstack/react-query'
import { useEffect } from 'react'

import {
  ensurePropertyKeysInvalidationListener,
  propertyKeysQueryOptions,
} from '@/lib/property-keys-cache'
import { queryClient } from '@/lib/query-client'

// Re-exports keep the historical import path working for tests and
// any caller that already imports `invalidatePropertyKeysCache` /
// `_resetPropertyKeysCacheForTest` from this file.
export {
  _resetPropertyKeysCacheForTest,
  invalidatePropertyKeysCache,
} from '@/lib/property-keys-cache'

/** Stable empty-array reference returned before the first fetch resolves, so
 *  consumers relying on referential stability across renders don't thrash. */
const EMPTY: string[] = []

/**
 * Returns the cached list of property keys for the given space,
 * starting an IPC fetch on first use per `spaceId`. Subsequent mounts
 * with the same `spaceId` reuse the cached array; different
 * `spaceId`s fetch independently. Returns the stable empty array
 * before the first fetch resolves, and while no space is active.
 *
 * `enabled: false` defers the fetch (a consumer whose keys are only needed once
 * the user interacts); keys already cached are still returned.
 */
export function usePropertyKeysCache(spaceId: string | null, enabled = true): string[] {
  // Wire up the event → invalidate listener. Idempotent and process-lifetime.
  useEffect(() => {
    ensurePropertyKeysInvalidationListener()
  }, [])

  const { data } = useQuery(
    {
      ...propertyKeysQueryOptions(spaceId),
      staleTime: Number.POSITIVE_INFINITY,
      enabled,
    },
    queryClient,
  )

  return data ?? EMPTY
}
