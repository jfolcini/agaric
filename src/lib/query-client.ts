/**
 * query-client — the single, module-level TanStack Query client for the
 * read-only query surface.
 *
 * ## Why a module-level singleton (not just a provider)
 *
 * Agaric is local-first: reads are sub-millisecond IPC calls, there is no
 * server to poll, and invalidation is *event-driven* off the materializer's
 * `block:properties-changed` dispatcher rather than time-based staleness. A
 * single client shared process-wide matches the module-level `Map` caches it
 * replaces (`property-keys-cache` / `property-values-cache`), and lets the two
 * worlds that consume those caches — React hooks AND plain-TS callers
 * (`searchPropertyKeys` in `slash-commands.ts`) — share one cache and one
 * in-flight fetch per key.
 *
 * The migrated hooks pass this client *explicitly* as the second argument to
 * `useQuery` / `useInfiniteQuery`. That keeps them independent of a
 * `QueryClientProvider` ancestor, so the large bare-`render()` component-test
 * suite needs no provider-wrapper churn (a component that reaches
 * `useAutocompleteSources` / `useQueryExecution` resolves its client from this
 * singleton, not from React context). The provider is still mounted once at the
 * app root (`main.tsx`) — the idiomatic wiring the pilot issue calls for, and
 * the client any future context-based consumer or React Query Devtools would
 * pick up.
 *
 * ## Guardrail (load-bearing)
 *
 * READ PATH ONLY. This client caches read-only, derived/aggregate/search
 * views. It must NEVER be layered over the op_log → materializer → Loro write
 * path surfaced through the Zustand stores — that would create two competing
 * caches that can drift and duplicate the materializer's invalidation job.
 */

import { QueryCache, QueryClient } from '@tanstack/react-query'

import { isCancellation } from '@/lib/app-error'
import { logger } from '@/lib/logger'

export const queryClient = new QueryClient({
  queryCache: new QueryCache({
    // Every read that throws is logged here, so its `queryFn` logs nothing; one that answers a
    // fallback instead logs its own. The message names the query: the logger limits how often
    // one message is written.
    onError: (err, { queryKey }) => {
      if (isCancellation(err)) return
      logger.warn('queryClient', `reading ${String(queryKey[0])} failed`, { queryKey }, err)
    },
  }),
  defaultOptions: {
    queries: {
      // Reads are sub-ms and the source of truth invalidates via
      // `block:properties-changed` events, not the clock. Favour cache hits +
      // explicit event invalidation over time-based refetch.
      staleTime: Number.POSITIVE_INFINITY,
      // Keys carry typed text (queries, searches, filter sets), so an entry
      // nothing observes must go. The two property caches keep theirs for the
      // session (`setQueryDefaults` in each module).
      gcTime: 5 * 60 * 1000,
      // There is no server: nothing to refetch on focus/reconnect, and no
      // network to wait for. `always`, not the default `online`: WebKitGTK
      // fires `offline` from the OS network monitor, and an `online` query
      // parks there, neither loading nor failed, so its view reads as empty.
      networkMode: 'always',
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
      // The hand-rolled caches surfaced IPC failures immediately (error → []
      // fallback for autocomplete; error string for query execution) without
      // retrying. Keep that behaviour so failure modes stay comparable.
      retry: false,
    },
  },
})
