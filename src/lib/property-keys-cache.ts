/**
 * property-keys-cache — TanStack Query-backed cache for
 * `commands.listPropertyKeys(scope)` results: the keys the live blocks of one
 * space hold, keyed on that `spaceId`. No active space means no keys and no IPC.
 *
 * #2596 (pilot proof-point 1): the hand-rolled module-level cache
 * (Map / in-flight dedup / subscriber set / epoch race-guard) that used to
 * live in `create-property-change-cache.ts` is gone — TanStack Query's
 * module-level `queryClient` singleton now provides cache-hit reuse and
 * in-flight de-duplication for free. This module keeps the historical
 * public export names so every consumer (slash menu, picker, backlink
 * filter builder, the React hook) shares one query per `spaceId` and one
 * event-driven invalidation path.
 *
 * Invalidation follows the existing `block:properties-changed` convention
 * emitted by the materializer, fanned out through the single module-level
 * dispatcher (`property-change-dispatch.ts`). The key cache uses the
 * skip-when-no-new-key strategy (#2507) per space: a space's cached value is
 * its DISTINCT-key list, so a write only changes it when it introduces a key
 * that list lacks — otherwise that space's refetch is skipped.
 */

import { queryOptions, skipToken } from '@tanstack/react-query'

import { unwrap } from '@/lib/app-error'
import { commands } from '@/lib/bindings'
import { EVENT_PROPERTY_CHANGED } from '@/lib/block-event-names'
import { INTERNAL_PROPERTY_KEYS } from '@/lib/block-utils'
import { logger } from '@/lib/logger'
import {
  _resetPropertyChangeDispatchForTest,
  ensurePropertyChangeDispatch,
  registerPropertyChangeTarget,
} from '@/lib/property-change-dispatch'
import { queryClient } from '@/lib/query-client'
import { requireActiveScope } from '@/lib/space-scope'

export { EVENT_PROPERTY_CHANGED }

/** Query-key root shared by every space-scoped property-keys entry. */
const PROPERTY_KEYS_QUERY_ROOT = 'propKeys' as const

// One entry per space. The slash menu reads it through `query`, which
// leaves no observer to hold it, so it is kept for the session instead of
// refetched once the client's `gcTime` passes.
queryClient.setQueryDefaults([PROPERTY_KEYS_QUERY_ROOT], { gcTime: Number.POSITIVE_INFINITY })

/** Build the TanStack query key for the keys of `spaceId`. */
export function propertyKeysQueryKey(
  spaceId: string | null,
): readonly [typeof PROPERTY_KEYS_QUERY_ROOT, string | null] {
  return [PROPERTY_KEYS_QUERY_ROOT, spaceId]
}

/**
 * Backing `queryFn`. Drops the app's own bookkeeping keys, which no picker
 * offers. Swallows IPC errors to an empty array (matching the
 * old cache, which cached `[]` on failure) so pickers/popovers still render
 * rather than hanging in a loading state forever. The error is logged once
 * per fetch.
 */
async function propertyKeysQueryFn(spaceId: string): Promise<string[]> {
  try {
    return unwrap(await commands.listPropertyKeys(requireActiveScope(spaceId))).filter(
      (key) => !INTERNAL_PROPERTY_KEYS.has(key),
    )
  } catch (e) {
    logger.warn('property-keys-cache', 'failed to load property data', { spaceId }, e)
    return []
  }
}

/** The query for the keys of `spaceId`, disabled while no space is active. */
export function propertyKeysQueryOptions(spaceId: string | null) {
  return queryOptions({
    queryKey: propertyKeysQueryKey(spaceId),
    queryFn: spaceId === null ? skipToken : () => propertyKeysQueryFn(spaceId),
  })
}

/**
 * Trigger (or join) a single in-flight `commands.listPropertyKeys(scope)` fetch
 * for `spaceId`. Returns a promise that resolves to the cached array. A cache
 * hit resolves synchronously with the cached value; a second concurrent
 * call before the first resolves shares the same in-flight promise, so two
 * callers fire ONE IPC. After resolution the entry is cached until
 * `invalidatePropertyKeysCache()` (manually or via the materializer event)
 * marks it stale. No active space resolves to `[]` without an IPC.
 */
export function fetchPropertyKeysOnce(spaceId: string | null): Promise<string[]> {
  if (spaceId === null) return Promise.resolve([])
  // `query` (not `ensureQueryData`): both give cache-hit reuse and
  // in-flight de-duplication, but `query` gates on `isStaleByTime`, which
  // returns true for an invalidated query — so an event-driven
  // `invalidateQueries` is honoured by the very next plain-TS fetch (a refetch),
  // matching the old cache's invalidate→refetch contract. `ensureQueryData`
  // would return the stale cached array instead.
  return queryClient.query({
    queryKey: propertyKeysQueryKey(spaceId),
    queryFn: () => propertyKeysQueryFn(spaceId),
  })
}

/**
 * Drop every cached space's entry (marks them stale so the next consumer
 * refetches). Exposed for the Tauri listener and for test setup.
 */
export function invalidatePropertyKeysCache(): void {
  void queryClient.invalidateQueries({ queryKey: [PROPERTY_KEYS_QUERY_ROOT] })
}

let targetRegistered = false
let unregisterTarget: (() => void) | null = null

/**
 * Lazily register the materializer-event fan-out target. Process-lifetime —
 * once registered it stays for the rest of the session. The registered
 * callback implements the skip-when-no-new-key strategy (#2507) per space: it
 * invalidates each cached space whose key list lacks a `changed_keys` entry
 * (every space when the payload is missing). The event names no space, so a
 * key new to one space cannot hide behind another space that already has it.
 */
export function ensurePropertyKeysInvalidationListener(): void {
  if (!targetRegistered) {
    targetRegistered = true
    unregisterTarget = registerPropertyChangeTarget((payload) => {
      if (!payload) {
        void queryClient.invalidateQueries({ queryKey: [PROPERTY_KEYS_QUERY_ROOT] })
        return
      }
      for (const [queryKey, keys] of queryClient.getQueriesData<string[]>({
        queryKey: [PROPERTY_KEYS_QUERY_ROOT],
      })) {
        if (keys && payload.changed_keys.every((key) => keys.includes(key))) continue
        void queryClient.invalidateQueries({ queryKey, exact: true })
      }
    })
  }
  ensurePropertyChangeDispatch((err) => {
    logger.warn(
      'property-keys-cache',
      'failed to register property-change listener',
      undefined,
      err,
    )
  })
}

/**
 * Convenience helper for non-React callers (the slash-command picker):
 * ensures the invalidation listener is registered, joins/starts a single
 * in-flight fetch, and returns the cached array. Equivalent to a one-shot
 * version of the React hook.
 */
export function getPropertyKeys(spaceId: string | null): Promise<string[]> {
  ensurePropertyKeysInvalidationListener()
  return fetchPropertyKeysOnce(spaceId)
}

/**
 * Test-only reset. Removes every cached entry, unregisters the dispatch
 * target, resets the registered-once flag, and resets the shared dispatcher
 * so each test starts from a clean slate. Imported directly by tests; not
 * part of the public surface.
 */
export function _resetPropertyKeysCacheForTest(): void {
  queryClient.removeQueries({ queryKey: [PROPERTY_KEYS_QUERY_ROOT] })
  if (unregisterTarget) {
    unregisterTarget()
    unregisterTarget = null
  }
  targetRegistered = false
  _resetPropertyChangeDispatchForTest()
}
