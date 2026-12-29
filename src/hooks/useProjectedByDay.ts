/**
 * useProjectedByDay — the coming occurrences of the open tasks that repeat, on
 * the days a week or a month shows: `list_projected_agenda` over those days
 * from today on, read to the end.
 */

import { useQuery } from '@tanstack/react-query'
import { useEffect, useMemo } from 'react'

import { projectedByDay } from '@/components/agenda/task-buckets'
import { useBlockPropertyEvents } from '@/hooks/useBlockPropertyEvents'
import { useInvalidateOnCounter } from '@/hooks/useInvalidateOnCounter'
import { useToday } from '@/hooks/useToday'
import { unwrap } from '@/lib/app-error'
import { commands } from '@/lib/bindings'
import type { ActiveProjectedAgendaEntry, BlockRow, PageResponse } from '@/lib/bindings'
import { t } from '@/lib/i18n'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { queryClient } from '@/lib/query-client'
import { listProjectedAgendaLimit } from '@/lib/safe-limit'
import { requireActiveScope } from '@/lib/space-scope'
import { useSpaceStore } from '@/stores/space'

async function listProjected(
  spaceId: string,
  start: string,
  end: string,
): Promise<ActiveProjectedAgendaEntry[]> {
  const entries: ActiveProjectedAgendaEntry[] = []
  let cursor: string | null = null
  do {
    const page: PageResponse<ActiveProjectedAgendaEntry> = unwrap(
      await commands.listProjectedAgenda(
        start,
        end,
        cursor,
        listProjectedAgendaLimit(500),
        requireActiveScope(spaceId),
      ),
    )
    entries.push(...page.items)
    cursor = page.next_cursor
  } while (cursor != null)
  return entries
}

/** `days` ISO and in order; `openTasks` every open task, none while they are not wanted. */
export function useProjectedByDay(
  days: string[],
  openTasks: BlockRow[],
): Map<string, ActiveProjectedAgendaEntry[]> {
  const spaceId = useSpaceStore((s) => s.currentSpaceId)
  const today = useToday()
  const { invalidationKey } = useBlockPropertyEvents()
  const first = days[0] ?? today
  // An occurrence gone by is one the task missed, not one it will have.
  const start = first < today ? today : first
  const end = days.at(-1) ?? ''
  const queryKey = useMemo(() => ['projectedByDay', spaceId, start, end], [spaceId, start, end])
  useInvalidateOnCounter(invalidationKey, queryKey)

  const { data, error } = useQuery(
    {
      queryKey,
      queryFn: () => (spaceId == null ? [] : listProjected(spaceId, start, end)),
      enabled: spaceId != null && openTasks.length > 0 && start <= end,
      // Re-keys while mounted: a key it returns to is read again (`useInvalidateOnCounter`).
      staleTime: 0,
    },
    queryClient,
  )

  useEffect(() => {
    if (error === null) return
    logger.warn('useProjectedByDay', 'projected agenda fetch failed', undefined, error)
    // The id of `useOpenTasks`: one message when both fail.
    notify.error(t('duePanel.loadAgendaFailed'), { id: 'due-panel-load-failed' })
  }, [error])

  return useMemo(() => projectedByDay(data ?? [], openTasks), [data, openTasks])
}
