/**
 * useDuePanelData — data fetching hook for DuePanel.
 *
 * Encapsulates the data fetches (the day's agenda rows, the open tasks,
 * projected) and their state management. Returns fetched data, loading states,
 * page titles, and a loadMore function.
 *
 * The projected entries have a module-level 30s TTL cache keyed by space+date,
 * which a change to a task or a text clears.
 */

import { useInfiniteQuery } from '@tanstack/react-query'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { useRowsInPlace } from '@/hooks/pressed-rows'
import { useBlockPropertyEvents } from '@/hooks/useBlockPropertyEvents'
import { useGraphStructureEvents } from '@/hooks/useGraphStructureEvents'
import { useInvalidateOnCounter } from '@/hooks/useInvalidateOnCounter'
import { useInvalidateOnGraphStructure } from '@/hooks/useInvalidateOnGraphStructure'
import { useLoadMore } from '@/hooks/useLoadMore'
import { useOpenTasks } from '@/hooks/useOpenTasks'
import { useToday } from '@/hooks/useToday'
import { unwrap } from '@/lib/app-error'
import type { ActiveProjectedAgendaEntry, BlockRow, PageResponse } from '@/lib/bindings'
import { commands } from '@/lib/bindings'
import { collectResolveIds } from '@/lib/block-refs'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { queryClient } from '@/lib/query-client'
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
 * The count of changes `projectedCache` was last checked against. At module
 * scope with the cache, so a change made while no Due panel was mounted still
 * clears it at the next mount.
 */
let projectedCacheChanges = 0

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

type DayPage = PageResponse<BlockRow> & { titles: Map<string, string> }

/** A page of the day's rows with the titles they name: none when those cannot be read. */
async function readDayPage(
  date: string,
  cursor: string | undefined,
  spaceId: string | null,
): Promise<DayPage> {
  const page = await listBlocksForAgenda(date, cursor, 50, spaceId)
  const items = nonEmpty(page.items)
  let titles = new Map<string, string>()
  try {
    titles = await readTitles(items, spaceId)
  } catch (err) {
    logger.warn('useDuePanelData', 'block title fetch failed', { date }, err)
  }
  return { ...page, items, titles }
}

async function readTitles(rows: BlockRow[], spaceId: string | null): Promise<Map<string, string>> {
  const ids = collectResolveIds(rows)
  return ids.length === 0 || spaceId == null ? new Map() : resolveTitles(spaceId, ids)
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
  /** Some of the day's rows are not read yet. */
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
  const { structureKey } = useGraphStructureEvents()
  const [projectedEntries, setProjectedEntries] = useState<ActiveProjectedAgendaEntry[]>([])
  const [projectedTitles, setProjectedTitles] = useState<Map<string, string>>(new Map())
  const [projectedLoading, setProjectedLoading] = useState(false)
  const [projectedFailed, setProjectedFailed] = useState(false)

  const todayStr = useToday()
  const fromToday = date >= todayStr

  const {
    tasks: openTasks,
    titles: taskTitles,
    loading: openTasksLoading,
    failed: openTasksFailed,
  } = useOpenTasks(fromToday)

  const queryKey = useMemo(() => ['dueAgenda', currentSpaceId, date], [currentSpaceId, date])
  useInvalidateOnCounter(invalidationKey, queryKey)
  useInvalidateOnGraphStructure(queryKey)
  const {
    data,
    isPending,
    isError,
    isFetchNextPageError,
    hasNextPage,
    fetchNextPage,
    isFetchingNextPage,
  } = useInfiniteQuery(
    {
      queryKey,
      queryFn: ({ pageParam }) => readDayPage(date, pageParam, currentSpaceId),
      initialPageParam: undefined as string | undefined,
      getNextPageParam: (last) => (last.has_more ? (last.next_cursor ?? undefined) : undefined),
      // A day it returns to is read before any of it shows.
      gcTime: 0,
    },
    queryClient,
  )
  const blocks = useMemo(() => data?.pages.flatMap((page) => page.items) ?? [], [data])
  const loadMore = useLoadMore({ data, fetchNextPage }, queryKey)

  // Fetch projected agenda entries with caching.
  // Cache key includes the active space so two
  // spaces don't share entries.
  const changes = invalidationKey + structureKey
  /** The day and space the entries on screen were read for. */
  const projectedFor = useRef<string | null>(null)
  useEffect(() => {
    // No active space: nothing to project, never dispatch.
    if (currentSpaceId == null) return
    let stale = false
    const cacheKey = `${currentSpaceId}|${date}`

    // Clear the projected cache only when something changed since it was last
    // checked, not on every effect re-run: the 30s TTL outlives date / space
    // navigations and remounts, never a change.
    if (changes !== projectedCacheChanges) {
      projectedCacheChanges = changes
      projectedCache.clear()
    }

    const resolveProjectedTitles = async (entries: ActiveProjectedAgendaEntry[]) => {
      try {
        const titles = await readTitles(
          entries.map((entry) => entry.block),
          currentSpaceId,
        )
        if (!stale) setProjectedTitles(titles)
      } catch (err) {
        // Skip side effects (logging, toast) if the effect has unmounted.
        if (stale) return
        logger.warn('useDuePanelData', 'nested agenda fetch failed', undefined, err)
        notify.error(t('duePanel.loadAgendaFailed'), { id: 'due-panel-load-failed' })
      }
    }

    // Serve cached data immediately if available
    const cached = projectedCache.get(cacheKey)
    if (cached && Date.now() - cached.timestamp < PROJECTED_CACHE_TTL_MS) {
      const nonEmptyEntries = cached.entries.filter((e) => e.block.content?.trim())
      // oxlint-disable-next-line react/set-state-in-effect -- publishes a hit from the module-level 30s projected-agenda cache, an external store this render has no other access to; see #4407
      setProjectedEntries(nonEmptyEntries)
      setProjectedLoading(false)
      setProjectedFailed(false)
      projectedFor.current = cacheKey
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

    // The same day read again keeps its rows, and is not loading.
    if (projectedFor.current !== cacheKey) setProjectedLoading(true)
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
          setProjectedFailed(false)
          void resolveProjectedTitles(nonEmptyEntries)
        }
      })
      .catch((err) => {
        logger.warn('useDuePanelData', 'projected agenda fetch failed', undefined, err)
        // Skip state + toast once stale, or the toast fires after unmount —
        // same contract as the nested handler above.
        if (stale) return
        setProjectedEntries([])
        setProjectedFailed(true)
        notify.error(t('duePanel.loadAgendaFailed'), { id: 'due-panel-load-failed' })
      })
      .finally(() => {
        if (stale) return
        projectedFor.current = cacheKey
        setProjectedLoading(false)
      })
    return () => {
      stale = true
    }
  }, [date, t, changes, currentSpaceId])

  const allTitles = useMemo(
    () =>
      new Map([
        ...(data?.pages.flatMap((page) => [...page.titles]) ?? []),
        ...projectedTitles,
        ...taskTitles,
      ]),
    [data, projectedTitles, taskTitles],
  )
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
    loading: isPending || isFetchingNextPage,
    hasMore: hasNextPage,
    pageTitles: allTitles,
    projectedEntries: filteredProjectedEntries,
    projectedLoading,
    openTasks: filteredOpenTasks,
    openTasksLoading,
    readFailed: (isError && !isFetchNextPageError) || projectedFailed || openTasksFailed,
    fromToday,
    unread: isPending || projectedLoading || openTasksLoading,
    loadMore,
  }
}
