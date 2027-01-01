/** What was finished on a day, folded, under the open ones in its column in the week. */

import { keepPreviousData, useQuery } from '@tanstack/react-query'
import type React from 'react'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { CollapsiblePanelHeader } from '@/components/common/CollapsiblePanelHeader'
import { DayTaskList } from '@/components/journal/DayTaskList'
import { SectionCount } from '@/components/ui/section-count'
import { useRowsInPlace } from '@/hooks/pressed-rows'
import { useBlockPropertyEvents } from '@/hooks/useBlockPropertyEvents'
import { useInvalidateOnCounter } from '@/hooks/useInvalidateOnCounter'
import { useInvalidateOnGraphStructure } from '@/hooks/useInvalidateOnGraphStructure'
import { RescheduleDragSourceContext } from '@/hooks/useRescheduleDragSource'
import { unwrap } from '@/lib/app-error'
import { type BlockRow, commands } from '@/lib/bindings'
import type { NavigateToPageFn } from '@/lib/block-events'
import { PAGINATION_LIMIT } from '@/lib/constants'
import { queryClient } from '@/lib/query-client'
import { resolveTitles } from '@/stores/resolve-titles'
import { useSpaceStore } from '@/stores/space'

async function readDone(
  spaceId: string,
  date: string,
): Promise<{ done: BlockRow[]; titles: Map<string, string> }> {
  const done: BlockRow[] = []
  let cursor: string | null = null
  do {
    const page: { items: BlockRow[]; next_cursor: string | null } = unwrap(
      await commands.queryByProperty(
        {
          key: 'completed_at',
          valueText: null,
          valueDate: date,
          operator: null,
          cursor,
          limit: PAGINATION_LIMIT,
          excludeParentId: null,
          contentNonEmpty: true,
          blockType: null,
          valueTextIn: null,
          valueDateRange: null,
          excludeTodoStates: null,
        },
        { kind: 'active', space_id: spaceId },
      ),
    )
    done.push(...page.items)
    cursor = page.next_cursor
  } while (cursor !== null)
  const titles = await resolveTitles(
    spaceId,
    done.flatMap((task) => task.page_id ?? []),
  )
  return { done, titles }
}

export function DayDone({
  dateStr,
  pageId,
  onNavigateToPage,
}: {
  dateStr: string
  /** The day's own page, which its tasks do not name. */
  pageId: string | null
  onNavigateToPage?: NavigateToPageFn | undefined
}): React.ReactElement | null {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const spaceId = useSpaceStore((s) => s.currentSpaceId)
  const { invalidationKey } = useBlockPropertyEvents()
  const queryKey = useMemo(() => ['dayDone', spaceId, dateStr], [spaceId, dateStr])
  useInvalidateOnCounter(invalidationKey, queryKey)
  useInvalidateOnGraphStructure(queryKey)
  const { data } = useQuery(
    {
      queryKey,
      queryFn: () => readDone(spaceId ?? '', dateStr),
      enabled: spaceId !== null,
      refetchOnMount: 'always',
      // Re-keys while mounted: a day it returns to is read again.
      staleTime: 0,
      placeholderData: keepPreviousData,
    },
    queryClient,
  )
  const shown = useRowsInPlace(data, `${spaceId}|${dateStr}`)
  if (!shown || shown.done.length === 0) return null
  const heading = t('donePanel.title')
  return (
    <section aria-label={heading}>
      <CollapsiblePanelHeader
        isCollapsed={!open}
        onToggle={() => setOpen((prev) => !prev)}
        className="-mx-1 w-auto gap-1 px-1 py-1 text-xs font-normal"
      >
        <SectionCount label={heading} count={shown.done.length} />
      </CollapsiblePanelHeader>
      {open && (
        // A finished task stands under the day it was finished on, whatever its dates.
        <RescheduleDragSourceContext.Provider value={false}>
          <DayTaskList
            tasks={shown.done.map((task) => ({ task, fields: [] }))}
            titles={shown.titles}
            label={heading}
            headingPageId={pageId}
            onNavigateToPage={onNavigateToPage}
          />
        </RescheduleDragSourceContext.Provider>
      )}
    </section>
  )
}
