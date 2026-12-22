import { useEffect, useState } from 'react'

import { useBlockPropertyEvents } from '@/hooks/useBlockPropertyEvents'
import { unwrap } from '@/lib/app-error'
import type { BlockRow, PageResponse } from '@/lib/bindings'
import { commands } from '@/lib/bindings'
import { collectResolveIds } from '@/lib/block-refs'
import { logger } from '@/lib/logger'
import { paginationLimit } from '@/lib/safe-limit'
import { requireActiveScope } from '@/lib/space-scope'
import { resolveTitles } from '@/stores/resolve-titles'
import { useSpaceStore } from '@/stores/space'

const OPEN_TASK_STATES = ['TODO', 'DOING']

/** Every open task in the space, read page by page to the end. */
async function listOpenTasks(spaceId: string, isStale: () => boolean): Promise<BlockRow[]> {
  const scope = requireActiveScope(spaceId)
  const items: BlockRow[] = []
  let cursor: string | null = null
  do {
    const resp: PageResponse<BlockRow> = unwrap(
      await commands.queryByProperty(
        {
          key: 'todo_state',
          valueText: null,
          valueDate: null,
          operator: null,
          cursor,
          limit: paginationLimit(200),
          excludeParentId: null,
          contentNonEmpty: true,
          blockType: null,
          valueTextIn: OPEN_TASK_STATES,
          valueDateRange: null,
          excludeTodoStates: null,
        },
        scope,
      ),
    )
    if (isStale()) return items
    items.push(...resp.items)
    cursor = resp.next_cursor
  } while (cursor != null)
  return items
}

interface OpenTasks {
  tasks: BlockRow[]
  /** The names of the tasks' pages and of what their text links to, by id. */
  titles: Map<string, string>
}

const NO_TASKS: OpenTasks = { tasks: [], titles: new Map() }

/**
 * Every open task (TODO, DOING) of the active space, dated or not, read again
 * when a property changes. Empty while `enabled` is false.
 */
export function useOpenTasks(
  enabled: boolean,
): OpenTasks & { loading: boolean; /** No tasks does not mean none exist. */ failed: boolean } {
  const spaceId = useSpaceStore((s) => s.currentSpaceId)
  const { invalidationKey } = useBlockPropertyEvents()
  const [read, setRead] = useState<(OpenTasks & { spaceId: string }) | null>(null)
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    if (!enabled || spaceId == null) return
    let stale = false
    // oxlint-disable-next-line react/set-state-in-effect -- marks the read this effect starts as in flight; see #4407
    setLoading(true)
    setFailed(false)
    listOpenTasks(spaceId, () => stale)
      .then(async (tasks) => {
        const titles = await resolveTitles(spaceId, collectResolveIds(tasks))
        if (!stale) setRead({ spaceId, tasks, titles })
      })
      .catch((err: unknown) => {
        logger.warn('useOpenTasks', 'open tasks fetch failed', undefined, err)
        if (stale) return
        setRead(null)
        setFailed(true)
      })
      .finally(() => {
        if (!stale) setLoading(false)
      })
    return () => {
      stale = true
    }
  }, [enabled, spaceId, invalidationKey])

  // Another space's tasks are not this one's while its own are read.
  const current = enabled && read?.spaceId === spaceId ? read : NO_TASKS
  return {
    tasks: current.tasks,
    titles: current.titles,
    loading: enabled && loading,
    failed: enabled && failed,
  }
}
