/**
 * useDuePanelData — data fetching hook for DuePanel.
 *
 * Encapsulates the data fetches (the day's agenda rows, the open tasks,
 * projected) and their state management. Returns fetched data, loading states,
 * page titles, and a loadMore function.
 *
 * Deliberately not a `useInfiniteQuery` wrapper like the other paginated
 * panels (HistoryView / HistoryPanel / DonePanel each drive a single cursor
 * list): this hook is a multi-source coordinator.
 *  - It runs distinct fetches (the day's agenda rows, the open tasks,
 *    projected agenda), merging all of their parent-title resolutions into a
 *    single shared `pageTitles` map.
 *  - `projected` uses a module-level 30s TTL cache keyed by space+date, and
 *    the open tasks are read to the end, so neither is a cursor list.
 * Routing only the main-blocks sub-fetch through a query would fracture this
 * coordinated state into a hybrid. The hook carries its own request-id
 * stale-guard.
 */

import type { Dispatch, SetStateAction } from 'react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { useRowsInPlace } from '@/hooks/pressed-rows'
import { useBlockPropertyEvents } from '@/hooks/useBlockPropertyEvents'
import { useOpenTasks } from '@/hooks/useOpenTasks'
import { useToday } from '@/hooks/useToday'
import { unwrap } from '@/lib/app-error'
import type { ActiveProjectedAgendaEntry, BlockRow, PageResponse } from '@/lib/bindings'
import { commands } from '@/lib/bindings'
import { collectResolveIds } from '@/lib/block-refs'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { listBlocksLimit, listProjectedAgendaLimit } from '@/lib/safe-limit'
import { requireActiveScope } from '@/lib/space-scope'
import { resolveTitles } from '@/stores/resolve-titles'
import { useSpaceStore } from '@/stores/space'

// ── Module-level cache for projected agenda ──────────────────
const PROJECTED_CACHE_TTL_MS = 30_000 // 30 seconds

interface ProjectedCacheEntry {
  entries: ActiveProjectedAgendaEntry[]
  timestamp: number
}

const projectedCache = new Map<string, ProjectedCacheEntry>()
/**
 * The block-property key `projectedCache` was last checked against. At module
 * scope with the cache, so a property change made while no Due panel was
 * mounted still clears it at the next mount.
 */
let projectedCacheInvalidationKey = 0

/** @internal — exported for test isolation only. */
export function clearProjectedCache(): void {
  projectedCache.clear()
}

// ── Pure helpers ───────────────────────────────────────────

/** Drops blocks with empty or whitespace-only content. */
function nonEmpty(items: BlockRow[]): BlockRow[] {
  return items.filter((b) => b.content?.trim())
}

/**
 * The day's agenda rows: every source (due, scheduled, a date property), open
 * or without a state. DONE (`DonePanel` owns it) and CANCELLED leave in
 * SQL, not by a client-side drop after the 50-row page cap, which would strand
 * every page behind one that is all closed.
 *
 * `listBlocks` requires an active space; with none, resolve to an
 * empty page rather than throw in `requireActiveScope`.
 */
function listBlocksForAgenda(
  date: string,
  cursor: string | undefined,
  limit: number,
  spaceId: string | null,
): Promise<PageResponse<BlockRow>> {
  if (spaceId == null) {
    return Promise.resolve({
      items: [],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })
  }
  return commands
    .listBlocks(
      {
        parentId: null,
        blockType: null,
        tagId: null,
        date,
        dateRange: null,
        source: null,
        excludeTodoStates: ['DONE', 'CANCELLED'],
        cursor: cursor ?? null,
        limit: listBlocksLimit(limit),
      },
      requireActiveScope(spaceId),
    )
    .then(unwrap)
}

/**
 * Shared tail of the "fetch → filter → resolve → merge titles" effects
 * in this hook: resolves `ids` and, unless `isStale()` after the await,
 * merges the titles into the shared map.
 */
export async function resolveAndMergeTitles(
  ids: string[],
  spaceId: string | null,
  isStale: () => boolean,
  setPageTitles: Dispatch<SetStateAction<Map<string, string>>>,
): Promise<void> {
  if (ids.length === 0 || spaceId == null) return
  const titles = await resolveTitles(spaceId, ids)
  if (isStale()) return
  setPageTitles((prev) => new Map([...prev, ...titles]))
}

export interface UseDuePanelDataOptions {
  date: string
  /**
   * Page id of the journal day whose own note is rendered above this
   * panel. Agenda items that live ON that page are filtered out so a
   * todo written in today's note isn't shown twice — once in the note
   * body, once in the Agenda list (UX live-review #7). `undefined`
   * disables the exclusion (e.g. past days that auto-create no page).
   */
  excludePageId?: string | undefined
}

export interface UseDuePanelDataReturn {
  /** The day's agenda rows, every source, paginated by `loadMore`. */
  blocks: BlockRow[]
  loading: boolean
  hasMore: boolean
  pageTitles: Map<string, string>
  projectedEntries: ActiveProjectedAgendaEntry[]
  projectedLoading: boolean
  /** On today's page and later ones: every open task (TODO, DOING), dated or not. */
  openTasks: BlockRow[]
  openTasksLoading: boolean
  /** One of the reads failed, so no rows does not mean none exist. */
  readFailed: boolean
  /** The page is today's or a later one's, which list every open task under tabs. */
  fromToday: boolean
  /** Some of the day's rows are not read yet, or are being read again. */
  unread: boolean
  loadMore: () => void
}

export function useDuePanelData({
  date,
  excludePageId,
}: UseDuePanelDataOptions): UseDuePanelDataReturn {
  const { t } = useTranslation()
  const currentSpaceId = useSpaceStore((s) => s.currentSpaceId)
  const { invalidationKey } = useBlockPropertyEvents()
  const [blocks, setBlocks] = useState<BlockRow[]>([])
  const [loading, setLoading] = useState(false)
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [hasMore, setHasMore] = useState(false)
  const [pageTitles, setPageTitles] = useState<Map<string, string>>(new Map())
  // `fetchBlocks` appends to the committed list without `blocks` in its deps.
  const blocksRef = useRef<BlockRow[]>(blocks)
  useLayoutEffect(() => {
    blocksRef.current = blocks
  })
  // Request token guarding `fetchBlocks` (loadMore) against a
  // response for a date or space the panel has since left.
  const requestIdRef = useRef(0)
  const [projectedEntries, setProjectedEntries] = useState<ActiveProjectedAgendaEntry[]>([])
  const [projectedLoading, setProjectedLoading] = useState(false)
  const [readFailed, setReadFailed] = useState(false)
  /** The list `blocks` were last read for, which a new day's first render is not. */
  const [readList, setReadList] = useState<string | null>(null)

  const todayStr = useToday()
  const fromToday = date >= todayStr

  const {
    tasks: openTasks,
    titles: taskTitles,
    loading: openTasksLoading,
    failed: openTasksFailed,
  } = useOpenTasks(fromToday)

  const fetchBlocks = useCallback(
    async (cursor?: string) => {
      const myReqId = requestIdRef.current
      setLoading(true)
      try {
        const resp = await listBlocksForAgenda(date, cursor, 50, currentSpaceId)
        if (myReqId !== requestIdRef.current) return
        const items = nonEmpty(resp.items)
        const newBlocks = cursor ? [...blocksRef.current, ...items] : items
        setBlocks(newBlocks)
        setNextCursor(resp.next_cursor)
        setHasMore(resp.has_more)
        await resolveAndMergeTitles(
          collectResolveIds(items),
          currentSpaceId,
          () => myReqId !== requestIdRef.current,
          setPageTitles,
        )
      } catch (err) {
        logger.warn('useDuePanelData', 'fetchBlocks failed', { date }, err)
      } finally {
        if (myReqId === requestIdRef.current) setLoading(false)
      }
    },
    [date, currentSpaceId],
  )

  // The day and space the listed rows belong to.
  const rowsKeyRef = useRef<string | null>(null)
  useEffect(() => {
    requestIdRef.current += 1
    // oxlint-disable-next-line react/set-state-in-effect -- marks the agenda refetch in flight as date or space changes, alongside the token bump that voids stale pages; see #4407
    setLoading(true)
    setReadFailed(false)
    setNextCursor(null)
    setHasMore(false)
    // A property change reads the same day again: its rows stay until the new
    // page replaces them, or a panel listing only them would vanish meanwhile.
    const rowsKey = `${currentSpaceId}|${date}`
    if (rowsKeyRef.current !== rowsKey) {
      rowsKeyRef.current = rowsKey
      setBlocks([])
      setPageTitles(new Map())
    }

    let cancelled = false
    const doFetch = async () => {
      try {
        const resp = await listBlocksForAgenda(date, undefined, 50, currentSpaceId)
        if (cancelled) return
        const items = nonEmpty(resp.items)
        setBlocks(items)
        setNextCursor(resp.next_cursor)
        setHasMore(resp.has_more)
        await resolveAndMergeTitles(
          collectResolveIds(items),
          currentSpaceId,
          () => cancelled,
          setPageTitles,
        )
      } catch (err) {
        logger.warn('useDuePanelData', 'block fetch failed', undefined, err)
        if (!cancelled) setReadFailed(true)
      } finally {
        if (!cancelled) {
          setLoading(false)
          setReadList(rowsKey)
        }
      }
    }
    void doFetch()
    return () => {
      cancelled = true
    }
  }, [date, invalidationKey, currentSpaceId])

  // Fetch projected agenda entries with caching.
  // Cache key includes the active space so two
  // spaces don't share entries.
  useEffect(() => {
    // No active space: nothing to project, never dispatch.
    if (currentSpaceId == null) return
    let stale = false
    const cacheKey = `${currentSpaceId}|${date}`

    // Clear the projected cache only when `invalidationKey`
    // moved since the cache was last checked, not on every effect re-run: the
    // 30s TTL outlives date / space navigations and remounts, never a
    // property change.
    if (invalidationKey !== projectedCacheInvalidationKey) {
      projectedCacheInvalidationKey = invalidationKey
      projectedCache.clear()
    }

    const resolveProjectedTitles = (entries: ActiveProjectedAgendaEntry[]) => {
      const idsToResolve = collectResolveIds(entries.map((entry) => entry.block))
      return resolveAndMergeTitles(idsToResolve, currentSpaceId, () => stale, setPageTitles).catch(
        (err) => {
          // Skip side effects (logging, toast) if the effect has unmounted.
          if (stale) return
          logger.warn('useDuePanelData', 'nested agenda fetch failed', undefined, err)
          notify.error(t('duePanel.loadAgendaFailed'), { id: 'due-panel-load-failed' })
        },
      )
    }

    // Serve cached data immediately if available
    const cached = projectedCache.get(cacheKey)
    if (cached && Date.now() - cached.timestamp < PROJECTED_CACHE_TTL_MS) {
      const nonEmptyEntries = cached.entries.filter((e) => e.block.content?.trim())
      // oxlint-disable-next-line react/set-state-in-effect -- publishes a hit from the module-level 30s projected-agenda cache, an external store this render has no other access to; see #4407
      setProjectedEntries(nonEmptyEntries)
      setProjectedLoading(false)
      void resolveProjectedTitles(nonEmptyEntries)
      return () => {
        stale = true
      }
    }

    if (cached) {
      // Stale cache — evict so the map doesn't grow unbounded, then
      // show the now-stale data immediately while the refetch runs.
      projectedCache.delete(cacheKey)
      setProjectedEntries(cached.entries.filter((e) => e.block.content?.trim()))
    }

    setProjectedLoading(true)
    // `listProjectedAgenda` is cursor-paginated. The Due panel only
    // needs today's projected entries, which fit comfortably under the
    // limit, so this hook is first-page-only by design — `next_cursor`
    // and `has_more` are intentionally ignored.
    commands
      .listProjectedAgenda(
        date,
        date,
        null,
        listProjectedAgendaLimit(20),
        requireActiveScope(currentSpaceId),
      )
      .then(unwrap)
      .then((response) => {
        if (!stale) {
          const entries = response.items
          // Update cache
          projectedCache.set(cacheKey, { entries, timestamp: Date.now() })
          // Filter out empty-content projected entries
          const nonEmptyEntries = entries.filter((e) => e.block.content?.trim())
          setProjectedEntries(nonEmptyEntries)
          void resolveProjectedTitles(nonEmptyEntries)
        }
      })
      .catch((err) => {
        logger.warn('useDuePanelData', 'projected agenda fetch failed', undefined, err)
        // Skip state + toast once stale, or the toast fires after unmount —
        // same contract as the nested handler above.
        if (stale) return
        setProjectedEntries([])
        setReadFailed(true)
        notify.error(t('duePanel.loadAgendaFailed'), { id: 'due-panel-load-failed' })
      })
      .finally(() => {
        if (!stale) setProjectedLoading(false)
      })
    return () => {
      stale = true
    }
  }, [date, t, invalidationKey, currentSpaceId])

  const loadMore = useCallback(() => {
    if (nextCursor) {
      void fetchBlocks(nextCursor)
    }
  }, [nextCursor, fetchBlocks])

  const allTitles = useMemo(() => new Map([...pageTitles, ...taskTitles]), [pageTitles, taskTitles])
  const list = `${currentSpaceId}|${date}`
  const listed = useRowsInPlace(blocks, list)
  const projected = useRowsInPlace(projectedEntries, list)
  const filteredBlocks = useMemo(
    () => (excludePageId ? listed.filter((b) => b.page_id !== excludePageId) : listed),
    [listed, excludePageId],
  )
  const filteredOpenTasks = useMemo(
    () => (excludePageId ? openTasks.filter((b) => b.page_id !== excludePageId) : openTasks),
    [openTasks, excludePageId],
  )
  const filteredProjectedEntries = useMemo(
    () => (excludePageId ? projected.filter((e) => e.block.page_id !== excludePageId) : projected),
    [projected, excludePageId],
  )

  return {
    blocks: filteredBlocks,
    loading,
    hasMore,
    pageTitles: allTitles,
    projectedEntries: filteredProjectedEntries,
    projectedLoading,
    openTasks: filteredOpenTasks,
    openTasksLoading,
    readFailed: readFailed || openTasksFailed,
    fromToday,
    unread: readList !== list || projectedLoading || openTasksLoading,
    loadMore,
  }
}
