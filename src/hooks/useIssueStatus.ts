/**
 * Issue and pull-request status for external links (Settings › Integrations).
 *
 * Only links whose host is configured in Integrations ask for a status (GitHub
 * only with a token, since its API answers no anonymous batch). Every link that
 * asks within one flush window shares one `fetchIssueStatuses` call, so a page of
 * issue links costs one IPC and the backend one GraphQL request per host. The
 * backend owns freshness and the offline fallback; the frontend only stops
 * re-asking within `ISSUE_STATUS_STALE_MS`.
 *
 * Links read the integrations list from the cache and never fetch it: it is
 * loaded once at boot (`prefetchIntegrations`) and after every change in
 * Settings (`refreshIntegrations`), so a view full of links costs no IPC while
 * nothing is configured.
 */

import { useQuery } from '@tanstack/react-query'

import { unwrap } from '@/lib/app-error'
import { commands, type Integration, type IssueStatus } from '@/lib/bindings'
import { logger } from '@/lib/logger'
import { queryClient } from '@/lib/query-client'

export const integrationsQueryKey = ['integrations'] as const
export const ISSUE_STATUS_QUERY_PREFIX = 'issue-status'

export function issueStatusQueryKey(url: string): readonly [string, string] {
  return [ISSUE_STATUS_QUERY_PREFIX, url]
}

/** The backend refreshes a status older than 30 minutes; asking it sooner reads its cache. */
export const ISSUE_STATUS_STALE_MS = 5 * 60 * 1000

/** `fetch_issue_statuses` rejects a call with more URLs than this. */
const MAX_URLS_PER_CALL = 100
const FLUSH_DELAY_MS = 30
const EMPTY: readonly Integration[] = []

// Links never fetch the list, so once the client's `gcTime` passed with no link
// shown, every later link would read it as empty until the app restarts.
queryClient.setQueryDefaults(integrationsQueryKey, { gcTime: Number.POSITIVE_INFINITY })

async function loadIntegrations(): Promise<Integration[]> {
  return unwrap(await commands.listIntegrations())
}

/** Boot-time load of the integrations list; links only read it from the cache. */
export function prefetchIntegrations(): Promise<void> {
  return queryClient.query({ queryKey: integrationsQueryKey, queryFn: loadIntegrations }).then(
    () => undefined,
    (err: unknown) => {
      logger.warn('useIssueStatus', 'listing the integrations failed', undefined, err)
    },
  )
}

/** Re-read the integrations after a change, then ask every shown link again. */
export async function refreshIntegrations(): Promise<void> {
  await queryClient.query({
    queryKey: integrationsQueryKey,
    queryFn: loadIntegrations,
    staleTime: 0,
  })
  await queryClient.invalidateQueries({ queryKey: [ISSUE_STATUS_QUERY_PREFIX] })
}

/** The integrations query for Settings, which fetches the list itself. */
export function useIntegrationsQuery() {
  return useQuery({ queryKey: integrationsQueryKey, queryFn: loadIntegrations }, queryClient)
}

/** The cached integrations list, for callers outside React (the editor). */
export function configuredIntegrations(): readonly Integration[] {
  return queryClient.getQueryData<Integration[]>(integrationsQueryKey) ?? EMPTY
}

function useConfiguredIntegrations(): readonly Integration[] {
  const { data } = useQuery(
    { queryKey: integrationsQueryKey, queryFn: loadIntegrations, enabled: false },
    queryClient,
  )
  return data ?? EMPTY
}

/** Whether `href` is on a host Integrations can ask about. */
export function issueStatusHostEnabled(
  href: string,
  integrations: readonly Integration[],
): boolean {
  let host: string
  try {
    host = new URL(href).host
  } catch {
    return false
  }
  return integrations.some((i) => i.host === host && (i.provider !== 'github' || i.has_token))
}

let pending = new Map<string, Array<(status: IssueStatus | null) => void>>()
let flushTimer: ReturnType<typeof setTimeout> | null = null

/** The status of one URL, asked together with every other URL asked in the same window. */
export function loadIssueStatus(url: string): Promise<IssueStatus | null> {
  return new Promise((resolve) => {
    const waiters = pending.get(url)
    if (waiters) waiters.push(resolve)
    else pending.set(url, [resolve])
    flushTimer ??= setTimeout(flush, FLUSH_DELAY_MS)
  })
}

/** Drop a batch a test left unflushed, so it can neither join nor stall the next test's. */
export function _resetIssueStatusBatchForTest(): void {
  if (flushTimer !== null) clearTimeout(flushTimer)
  flushTimer = null
  pending = new Map()
}

function flush(): void {
  const batch = pending
  pending = new Map()
  flushTimer = null
  const urls = [...batch.keys()]
  for (let start = 0; start < urls.length; start += MAX_URLS_PER_CALL) {
    const chunk = urls.slice(start, start + MAX_URLS_PER_CALL)
    void fetchChunk(chunk).then((byUrl) => {
      for (const url of chunk) {
        for (const resolve of batch.get(url) ?? []) resolve(byUrl.get(url) ?? null)
      }
    })
  }
}

async function fetchChunk(urls: string[]): Promise<Map<string, IssueStatus>> {
  try {
    const statuses = unwrap(await commands.fetchIssueStatuses(urls))
    return new Map(statuses.map((status) => [status.url, status]))
  } catch (err) {
    logger.warn('useIssueStatus', 'reading issue statuses failed', { count: urls.length }, err)
    return new Map()
  }
}

/** Query options for one URL's status, shared by the hook and the editor. */
export function issueStatusQueryOptions(url: string) {
  return {
    queryKey: issueStatusQueryKey(url),
    queryFn: () => loadIssueStatus(url),
    staleTime: ISSUE_STATUS_STALE_MS,
  }
}

/** The state of the issue or pull request `href` points to, or null when unknown. */
export function useIssueStatus(href: string | null): IssueStatus | null {
  const integrations = useConfiguredIntegrations()
  const enabled = href !== null && issueStatusHostEnabled(href, integrations)
  const { data } = useQuery({ ...issueStatusQueryOptions(href ?? ''), enabled }, queryClient)
  return enabled ? (data ?? null) : null
}
