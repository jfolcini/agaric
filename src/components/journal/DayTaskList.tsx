/**
 * The open tasks under a day of the Week view, and those of its *Overdue* and
 * *No date*: the row of the day's *Tasks* panel, one tab stop with arrows
 * within, and a drag source that says which of the task's dates a drop moves.
 * After them the repeating tasks to come that day.
 */

import type React from 'react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { OUTLINE_ROW_CLASS } from '@/components/agenda/outline-row'
import { ProjectedEntriesList } from '@/components/agenda/ProjectedEntries'
import { LoadMoreButton } from '@/components/common/LoadMoreButton'
import { BlockListItem } from '@/components/editor/BlockListItem'
import type { PlacedTask } from '@/hooks/task-dates'
import { useBlockNavigation } from '@/hooks/useBlockNavigation'
import { useKeyboardNavigableList } from '@/hooks/useKeyboardNavigableList'
import { pressesFocusedControl } from '@/hooks/useListKeyboardNavigation'
import { taskRowKeys } from '@/lib/agenda-projection'
import type { ActiveProjectedAgendaEntry } from '@/lib/bindings'
import type { NavigateToPageFn } from '@/lib/block-events'

/** Rows drawn at once: a space can hold hundreds of undated tasks. */
const STEP = 50

const NO_OCCURRENCES: ActiveProjectedAgendaEntry[] = []

interface DayTaskListProps {
  tasks: PlacedTask[]
  projected?: ActiveProjectedAgendaEntry[] | undefined
  /** Page names by id. */
  titles: Map<string, string>
  /** The list's accessible name. */
  label: string
  /** The day the list's heading says, whose chip its rows leave out. */
  headingDate?: string | undefined
  /** The page the heading stands for: a task of it does not repeat its name. */
  headingPageId?: string | null | undefined
  onNavigateToPage?: NavigateToPageFn | undefined
}

export function DayTaskList({
  tasks,
  projected = NO_OCCURRENCES,
  titles,
  label,
  headingDate,
  headingPageId,
  onNavigateToPage,
}: DayTaskListProps): React.ReactElement {
  const { t } = useTranslation()
  const [limit, setLimit] = useState(STEP)
  const shown = tasks.slice(0, limit)
  const { handleBlockClick, getRowHandlers } = useBlockNavigation({
    onNavigateToPage,
    pageTitles: titles,
    untitledLabel: t('block.untitled'),
  })
  const { focusedIndex, handleKeyDown, listRef } = useKeyboardNavigableList<HTMLDivElement>(
    shown.length + projected.length,
    (index) => {
      const row = shown[index]?.task ?? projected[index - shown.length]?.block
      if (row) handleBlockClick(row)
    },
    {
      homeEnd: true,
      pageUpDown: true,
      resetKey: label,
      rowKeys: taskRowKeys(
        shown.map(({ task }) => task),
        projected,
      ),
    },
  )
  return (
    // Roving tabindex: the focused row is the one tab stop, and its keys bubble up to here.
    // oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- keyboard nav container (events bubble from the roving row); not itself focusable
    <div
      ref={listRef}
      onKeyDown={(e) => {
        if (pressesFocusedControl(e.nativeEvent, listRef.current)) return
        if (handleKeyDown(e)) e.preventDefault()
      }}
    >
      {shown.length > 0 && (
        <ul aria-label={label} className="-mx-3 list-none p-0">
          {shown.map((placed, index) => {
            const { task } = placed
            return (
              <BlockListItem
                key={task.id}
                blockId={task.id}
                contentClassName="wrap-anywhere"
                content={task.content}
                emptyContentFallback={t('duePanel.emptyContent')}
                taskState={task.todo_state}
                priority={task.priority}
                dueDate={task.due_date}
                scheduledDate={task.scheduled_date}
                placed={placed}
                {...(headingDate !== undefined && { headingDate })}
                pageId={task.page_id}
                hideBreadcrumb={task.page_id === headingPageId}
                pageTitle={task.page_id ? (titles.get(task.page_id) ?? t('duePanel.untitled')) : ''}
                className={`hover:bg-muted/50 active:bg-muted/70 ${OUTLINE_ROW_CLASS}`}
                testId="day-task"
                isFocused={focusedIndex === index}
                rowIndex={index}
                {...getRowHandlers(task)}
              />
            )
          })}
        </ul>
      )}
      <ProjectedEntriesList
        compact
        entries={projected}
        pageTitles={titles}
        firstFlatIndex={shown.length}
        focusedIndex={focusedIndex}
        onNavigateToPage={onNavigateToPage}
        headingDate={projected[0]?.projected_date}
      />
      <LoadMoreButton
        hasMore={tasks.length > limit}
        loading={false}
        onLoadMore={() => setLimit((n) => n + STEP)}
      />
    </div>
  )
}
