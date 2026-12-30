/**
 * usePropertyKeysCache — React adapter over the TanStack Query-backed cache
 * in `src/lib/property-keys-cache.ts`: every property picker
 * (`PropertyKeySelect`) of a `spaceId` shares one fetch and its result.
 *
 * The hook is a thin `useQuery` binding. It passes the
 * module-level `queryClient` singleton *explicitly* as the second argument so
 * it needs no `QueryClientProvider` ancestor, and re-exports the public
 * surface (`invalidatePropertyKeysCache`, `_resetPropertyKeysCacheForTest`)
 * so existing callers keep importing from `../hooks/usePropertyKeysCache`.
 */

import { useQuery } from '@tanstack/react-query'
import { useEffect } from 'react'

import { isBeyondPlainKey } from '@/lib/inline-property-parse'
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
 */
export function usePropertyKeysCache(spaceId: string | null): string[] {
  // Wire up the event → invalidate listener. Idempotent and process-lifetime.
  useEffect(() => {
    ensurePropertyKeysInvalidationListener()
  }, [])

  const { data } = useQuery(
    {
      ...propertyKeysQueryOptions(spaceId),
      staleTime: Number.POSITIVE_INFINITY,
    },
    queryClient,
  )

  return data ?? EMPTY
}

/**
 * The keys `typed` may name besides the ones the caller lists: those the blocks
 * of `spaceId` hold, for a name beyond a to z, which is one only where the space
 * has it; none for any other.
 */
export function useNamesHeld(typed: string, spaceId: string | null): string[] {
  return usePropertyKeysCache(isBeyondPlainKey(typed) ? spaceId : null)
}
