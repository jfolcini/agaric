import { useEffect, useState } from 'react'

import { useRowsInPlace } from '@/hooks/pressed-rows'
import { useBlockPropertyEvents } from '@/hooks/useBlockPropertyEvents'
import { useGraphStructureEvents } from '@/hooks/useGraphStructureEvents'
import { unwrap } from '@/lib/app-error'
import type { BlockRow, PageResponse } from '@/lib/bindings'
import { commands } from '@/lib/bindings'
import { collectResolveIds } from '@/lib/block-refs'
import { t } from '@/lib/i18n'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { paginationLimit } from '@/lib/safe-limit'
import { requireActiveScope } from '@/lib/space-scope'
import { loadTemplatePageIds } from '@/lib/template-utils'
import { resolveTitles } from '@/stores/resolve-titles'
import { useSpaceStore } from '@/stores/space'

const OPEN_TASK_STATES = ['TODO', 'DOING']

/**
 * Every open task in the space, read page by page to the end, less those of
 * template pages, which the agenda leaves out too.
 */
async function listOpenTasks(spaceId: string, isStale: () => boolean): Promise<BlockRow[]> {
  const scope = requireActiveScope(spaceId)
  const templatePageIds = loadTemplatePageIds(spaceId)
  const items: BlockRow[] = []
  let templates: Set<string>
  let cursor: string | null = null
  do {
    let resp: PageResponse<BlockRow>
    ;[templates, resp] = await Promise.all([
      templatePageIds,
      commands
        .queryByProperty(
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
        )
        .then(unwrap),
    ])
    if (isStale()) return items
    items.push(...resp.items)
    cursor = resp.next_cursor
  } while (cursor != null)
  return items.filter((task) => !templates.has(task.page_id ?? ''))
}

interface OpenTasks {
  tasks: BlockRow[]
  /** The names of the tasks' pages and of what their text links to, by id. */
  titles: Map<string, string>
}

const NO_TASKS: OpenTasks = { tasks: [], titles: new Map() }

/**
 * Every open task (TODO, DOING) of the active space, dated or not, read again
 * when a property or a text changes. Empty while `enabled` is false.
 */
export function useOpenTasks(
  enabled: boolean,
): OpenTasks & { loading: boolean; /** No tasks does not mean none exist. */ failed: boolean } {
  const spaceId = useSpaceStore((s) => s.currentSpaceId)
  const { invalidationKey } = useBlockPropertyEvents()
  const { structureKey } = useGraphStructureEvents()
  const [read, setRead] = useState<(OpenTasks & { spaceId: string }) | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    if (!enabled || spaceId == null) return
    let stale = false
    listOpenTasks(spaceId, () => stale)
      .then(async (tasks) => {
        const titles = await resolveTitles(spaceId, collectResolveIds(tasks))
        if (stale) return
        setRead({ spaceId, tasks, titles })
        setFailed(false)
      })
      .catch((err: unknown) => {
        logger.warn('useOpenTasks', 'open tasks fetch failed', undefined, err)
        if (stale) return
        setRead(null)
        setFailed(true)
        // The id of the day panel's own reads: one message when all of them fail.
        notify.error(t('duePanel.loadAgendaFailed'), { id: 'due-panel-load-failed' })
      })
    return () => {
      stale = true
    }
  }, [enabled, spaceId, invalidationKey, structureKey])

  // Another space's tasks are not this one's while its own are read.
  const current = enabled && read?.spaceId === spaceId ? read : undefined
  const { tasks, titles } =
    useRowsInPlace<OpenTasks | undefined>(current, `${spaceId}|${enabled}`) ?? NO_TASKS
  return {
    tasks,
    titles,
    // Only the first read: a later one shows the last answer until its own is in.
    loading: enabled && spaceId != null && current === undefined && !failed,
    failed: enabled && failed,
  }
}
