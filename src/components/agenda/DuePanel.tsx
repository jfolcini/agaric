/**
 * DuePanel -- the journal day's open tasks.
 *
 * On today's page and later ones the tasks sit under tabs All · Overdue ·
 * Today · This week · Later · No date (`task-buckets.ts`), each with its count;
 * a coming day's own tab is named after it ("Tomorrow"). All shows every tab's
 * rows under its name.
 * A past day lists the open tasks under that day. Each list runs by date then
 * priority, flat or (the Group choice) under one heading per page, and every
 * row keeps its due or scheduled chip and its page. Uses cursor-based pagination for the day's own
 * rows with a `t('duePanel.loadMore')` button.
 */

import { endOfWeek } from 'date-fns'
import { ChevronDown } from 'lucide-react'
import type React from 'react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ChoiceList } from '@/components/agenda/AgendaSortGroupControls'
import { ColumnScrollArea } from '@/components/agenda/ColumnScrollArea'
import { DropDayBoxes } from '@/components/agenda/DropDayBoxes'
import { MoveToToday } from '@/components/agenda/MoveToToday'
import { COLUMN_FILL_CLASS, OUTLINE_ROW_CLASS } from '@/components/agenda/outline-row'
import { PanelUnread } from '@/components/agenda/PanelUnread'
import { ProjectedEntriesSection } from '@/components/agenda/ProjectedEntries'
import {
  bucketTasks,
  byDateThenPriority,
  groupByPage,
  listsOn,
  placedInPanel,
  taskDate,
  TASK_BUCKETS,
  type TaskBucket,
} from '@/components/agenda/task-buckets'
import { CollapsiblePanelHeader } from '@/components/common/CollapsiblePanelHeader'
import { EmptyState } from '@/components/common/EmptyState'
import { LoadMoreButton } from '@/components/common/LoadMoreButton'
import { PageIcon } from '@/components/common/PageIcon'
import { BlockListItem } from '@/components/editor/BlockListItem'
import { Button } from '@/components/ui/button'
import { MenuPopoverContent } from '@/components/ui/menu-popover-content'
import { Popover, PopoverTrigger } from '@/components/ui/popover'
import { SCROLL_ONLY_WHEN_WIDER, ScrollArea } from '@/components/ui/scroll-area'
import { SectionCount } from '@/components/ui/section-count'
import { SectionGroupHeader } from '@/components/ui/section-group-header'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useBlockNavigation } from '@/hooks/useBlockNavigation'
import { DROP_DAY_CLASS, NO_DATE } from '@/hooks/useDropDay'
import { useDuePanelData } from '@/hooks/useDuePanelData'
import { useKeyboardNavigableList } from '@/hooks/useKeyboardNavigableList'
import { pressesFocusedControl } from '@/hooks/useListKeyboardNavigation'
import { useListScroller } from '@/hooks/useListScroller'
import { usePhoneLayout } from '@/hooks/usePhoneLayout'
import { useToday } from '@/hooks/useToday'
import { useVirtualizedGroupedRows } from '@/hooks/useVirtualizedGroupedRows'
import { useWeekStart } from '@/hooks/useWeekStart'
import { isUnderItsDay, taskRowKeys } from '@/lib/agenda-projection'
import type { BlockRow } from '@/lib/bindings'
import type { NavigateToPageFn } from '@/lib/block-events'
import { formatDate, formatNearDay } from '@/lib/date-utils'
import { useLocalStoragePreference } from '@/lib/local-storage-preference'
import { cn } from '@/lib/utils'

export interface DuePanelProps {
  date: string // YYYY-MM-DD
  onNavigateToPage?: NavigateToPageFn | undefined
  /**
   * Journal day's own page id. Agenda items that live on that page are
   * excluded so a todo written in today's note isn't shown twice — once
   * in the note body, once in the Agenda list (UX live-review #7).
   */
  excludePageId?: string | undefined
  /** Called when the day's tasks are all read. Stable. */
  onRead?: ((read: true) => void) | undefined
}

type Tab = 'all' | TaskBucket

const BUCKET_LABEL_KEYS: Record<Exclude<Tab, 'today'>, string> = {
  all: 'duePanel.tabAll',
  overdue: 'duePanel.tabOverdue',
  thisWeek: 'duePanel.tabThisWeek',
  later: 'duePanel.tabLater',
  noDate: 'duePanel.tabNoDate',
}

type PanelGroupBy = 'none' | 'page'

const GROUP_LABEL_KEYS: Record<PanelGroupBy, string> = {
  none: 'agenda.groupNone',
  page: 'agenda.groupPage',
}
const GROUP_CHOICES = [
  { value: 'none', labelKey: GROUP_LABEL_KEYS.none },
  { value: 'page', labelKey: GROUP_LABEL_KEYS.page },
] as const

// Per device, like the Agenda's grouping (`useAgendaPreferences`).
const GROUP_BY_OPTIONS = {
  parse: (raw: string): PanelGroupBy => {
    if (raw === 'none' || raw === 'page') return raw
    throw new Error('invalid groupBy')
  },
  serialize: (value: PanelGroupBy): string => value,
  source: 'DuePanel',
}

/** A run of rows under one heading: a tab's name on All, or a page's (Group: Page). */
type PanelGroup =
  /** The day's projected occurrences, a block of their own: `rows` are the tasks alone. */
  | { kind: 'projected'; key: 'projected'; nested: boolean; rows: [] }
  | { kind: 'bucket'; key: string; bucket: TaskBucket; rows: BlockRow[] }
  | { kind: 'page'; key: string; pageId: string | null; nested: boolean; rows: BlockRow[] }

export function DuePanel({
  date,
  onNavigateToPage,
  excludePageId,
  onRead,
}: DuePanelProps): React.ReactElement | null {
  // The React Compiler caches `virtualizer.getVirtualItems()` on the
  // virtualizer's stable identity, so the rows never followed a scroll.
  'use no memo'
  const { t } = useTranslation()
  const phoneLayout = usePhoneLayout()
  const [collapsed, setCollapsed] = useState(false)
  const [tab, setTab] = useState<Tab>('all')
  const [groupOpen, setGroupOpen] = useState(false)
  const [groupBy, setGroupBy] = useLocalStoragePreference<PanelGroupBy>(
    'agaric:duePanel:groupBy',
    'none',
    GROUP_BY_OPTIONS,
  )
  const { weekStartsOn } = useWeekStart()
  const todayStr = useToday()

  const {
    blocks,
    loading,
    hasMore,
    pageTitles,
    projectedEntries,
    projectedLoading,
    openTasks,
    openTasksLoading,
    readFailed,
    fromToday,
    unread,
    loadMore,
  } = useDuePanelData({ date, excludePageId })
  useEffect(() => {
    if (!unread) onRead?.(true)
  }, [unread, onRead])

  const toggleCollapsed = useCallback(() => {
    setCollapsed((prev) => !prev)
  }, [])

  const { handleBlockClick, getRowHandlers } = useBlockNavigation({
    onNavigateToPage,
    pageTitles,
    untitledLabel: t('block.untitled'),
  })

  const dates = useMemo(() => {
    if (!fromToday) return null
    const weekEnd = formatDate(endOfWeek(new Date(`${date}T00:00:00`), { weekStartsOn }))
    return { day: date, today: todayStr, weekEnd }
  }, [fromToday, date, todayStr, weekStartsOn])
  const buckets = useMemo(
    () => dates && bucketTasks(blocks, openTasks, dates, pageTitles),
    [dates, blocks, openTasks, pageTitles],
  )
  const days = useMemo(() => ({ today: todayStr, titles: pageTitles }), [todayStr, pageTitles])
  const placed = useMemo(
    () =>
      new Map(
        [...blocks, ...openTasks].map((row) => [row.id, placedInPanel(row, date, dates, days)]),
      ),
    [blocks, openTasks, date, dates, days],
  )

  const dayRows = useMemo(
    () =>
      blocks
        .filter((row) => listsOn(row, date, days))
        .toSorted(byDateThenPriority((row) => taskDate(row) ?? date)),
    [blocks, date, days],
  )

  // A projected occurrence of one of the day's own rows is that row. An open task
  // dated another day is not: its next occurrence still lists on this day.
  const uniqueProjected = useMemo(() => {
    const listed = new Set(dayRows.map((b) => b.id))
    return projectedEntries.filter((e) => !listed.has(e.block.id) && isUnderItsDay(e))
  }, [dayRows, projectedEntries])

  /** The rows under *Today*, whose heading or tab says their date. */
  const underToday = useMemo(
    () => new Set(date === todayStr ? buckets?.today.map((row) => row.id) : []),
    [buckets, date, todayStr],
  )

  // The day's own rows and its projected occurrences list under the day's tab.
  const showsToday = buckets === null || tab === 'all' || tab === 'today'
  const listedProjected = useMemo(
    () => (showsToday ? uniqueProjected : []),
    [showsToday, uniqueProjected],
  )

  /** The visible list's sections, in order: one per non-empty bucket on All. */
  const sections = useMemo((): { bucket: TaskBucket | null; rows: BlockRow[] }[] => {
    if (buckets === null) return [{ bucket: null, rows: dayRows }]
    if (tab !== 'all') return [{ bucket: null, rows: buckets[tab] }]
    return TASK_BUCKETS.filter(
      (b) => buckets[b].length > 0 || (b === 'today' && listedProjected.length > 0),
    ).map((b) => ({ bucket: b, rows: buckets[b] }))
  }, [buckets, dayRows, tab, listedProjected])

  // The headed runs the virtualizer windows as rows, a page's under its tab's
  // name; `null` when the one list has no heading (one tab, or a past day).
  const groups = useMemo((): PanelGroup[] | null => {
    if (groupBy === 'none' && sections.every((s) => s.bucket === null)) return null
    return sections.flatMap(({ bucket, rows }): PanelGroup[] => {
      const heading = (headed: BlockRow[]): PanelGroup[] =>
        bucket === null ? [] : [{ kind: 'bucket', key: bucket, bucket, rows: headed }]
      // With the day they fall on, before the tasks of other days.
      const projected: PanelGroup[] =
        listedProjected.length > 0 && (bucket === null || bucket === 'today')
          ? [{ kind: 'projected', key: 'projected', nested: bucket !== null, rows: [] }]
          : []
      if (groupBy === 'none') return [...heading(rows), ...projected]
      return [
        ...heading([]),
        ...groupByPage(rows).map((g): PanelGroup => ({
          kind: 'page',
          key: `${bucket ?? ''}:${g.pageId ?? ''}`,
          pageId: g.pageId,
          nested: bucket !== null,
          rows: g.rows,
        })),
        ...projected,
      ]
    })
  }, [sections, groupBy, listedProjected])
  const ungroupedRows = groups === null ? sections[0]?.rows : undefined

  // In the order the rows are drawn, so the keyboard cursor and Enter name the same row.
  const [tasksBefore, tasksAfter] = useMemo((): [BlockRow[], BlockRow[]] => {
    if (groups === null) return [ungroupedRows ?? [], []]
    const at = groups.findIndex((g) => g.kind === 'projected')
    const rowsOf = (part: PanelGroup[]): BlockRow[] => part.flatMap((g) => g.rows)
    return at === -1
      ? [rowsOf(groups), []]
      : [rowsOf(groups.slice(0, at)), rowsOf(groups.slice(at))]
  }, [groups, ungroupedRows])
  const flatItems = useMemo(
    () => [...tasksBefore, ...listedProjected.map((e) => e.block), ...tasksAfter],
    [tasksBefore, listedProjected, tasksAfter],
  )

  const {
    focusedIndex,
    handleKeyDown: navHandleKeyDown,
    listRef,
  } = useKeyboardNavigableList<HTMLDivElement>(
    flatItems.length,
    (idx) => {
      const block = flatItems[idx]
      if (block) handleBlockClick(block)
    },
    {
      homeEnd: true,
      pageUpDown: true,
      resetKey: `${tab}|${date}`,
      rowKeys: [...taskRowKeys(tasksBefore, listedProjected), ...taskRowKeys(tasksAfter, [])],
    },
  )

  // Hundreds of open tasks are common, so only the rows in view mount; the
  // projected ones are few and mount together.
  const { setListEl, scroller, scrollMargin } = useListScroller()
  const { virtualRows, virtualizer } = useVirtualizedGroupedRows({
    groups,
    ungroupedItems: ungroupedRows,
    getGroupKey: (g) => g.key,
    getGroupItems: (g) => g.rows,
    rowsInHeader: (g) => (g.kind === 'projected' ? listedProjected.length : 0),
    headerHeight: 32,
    itemHeight: 44,
    focusedIndex,
    listRef,
    scroller,
    scrollMargin,
  })

  const anyLoading = loading || projectedLoading || openTasksLoading
  // Nothing until there is a row: a panel shown while the reads are in flight
  // only to vanish when they come back empty blinks under the page.
  const rowCount =
    buckets === null
      ? dayRows.length
      : TASK_BUCKETS.reduce((sum, bucket) => sum + buckets[bucket].length, 0)
  if (rowCount + uniqueProjected.length === 0) {
    return anyLoading || readFailed ? <PanelUnread /> : null
  }

  /** The day a tab stands for, where a task can be dropped; `null` for a tab that is no one day. */
  const tabDay = (value: Tab): string | null =>
    value === 'today' ? date : value === 'noDate' ? NO_DATE : null
  const listDay = buckets && tabDay(tab)

  /** A tab's name, its heading's too: the shown day's own is named after that day. */
  const tabLabel = (value: Tab): string =>
    value === 'today' ? formatNearDay(date, todayStr) : t(BUCKET_LABEL_KEYS[value])

  // The day's projected occurrences count under its own tab, and so under All.
  const tabCount = (value: Tab): number => {
    if (buckets === null) return 0
    const counted: readonly TaskBucket[] = value === 'all' ? TASK_BUCKETS : [value]
    const projected = value === 'all' || value === 'today' ? uniqueProjected.length : 0
    return counted.reduce((sum, b) => sum + buckets[b].length, projected)
  }

  const renderRow = (
    block: BlockRow,
    index: number,
    inPageGroup: boolean,
    virtual: { key: React.Key; index: number; style: React.CSSProperties },
  ) => {
    const rowHandlers = getRowHandlers(block)
    const headingDate = underToday.has(block.id) ? todayStr : undefined
    // Under its page's heading a row does not name the page again, nor does a page itself.
    const hidesPage = inPageGroup || block.block_type === 'page'
    // Its second line would hold only the calendar button, so that joins the title.
    const oneLine =
      hidesPage &&
      !block.priority &&
      [block.due_date, block.scheduled_date].every((day) => !day || day === headingDate)
    return (
      <BlockListItem
        key={virtual.key}
        liRef={virtualizer.measureElement}
        dataIndex={virtual.index}
        style={virtual.style}
        blockId={block.id}
        placed={placed.get(block.id)}
        content={block.content}
        contentMaxLength={120}
        emptyContentFallback={t('duePanel.emptyContent')}
        taskState={block.todo_state}
        priority={block.priority}
        dueDate={block.due_date}
        scheduledDate={block.scheduled_date}
        {...(headingDate !== undefined && { headingDate })}
        pageId={block.page_id}
        pageTitle={block.page_id ? (pageTitles.get(block.page_id) ?? t('duePanel.untitled')) : ''}
        className={cn(
          'due-panel-item',
          OUTLINE_ROW_CLASS,
          oneLine && 'two-line:flex-nowrap two-line:[&>.task-marker]:self-auto',
        )}
        contentClassName="due-panel-item-text"
        breadcrumbClassName="due-panel-breadcrumb tasks-beside:text-end"
        hideBreadcrumb={hidesPage}
        testId="due-panel-item"
        onClick={rowHandlers.onClick}
        onKeyDown={rowHandlers.onKeyDown}
        isFocused={focusedIndex === index}
        rowIndex={index}
      />
    )
  }

  const pageHeading = (pageId: string | null): React.ReactNode => (
    <>
      <PageIcon pageId={pageId ?? ''} className="me-1 align-[-1px]" />
      {pageId ? (pageTitles.get(pageId) ?? t('duePanel.untitled')) : t('duePanel.untitled')}
    </>
  )

  const projectedSection = (nested: boolean): React.ReactElement => (
    <ProjectedEntriesSection
      entries={listedProjected}
      pageTitles={pageTitles}
      firstFlatIndex={tasksBefore.length}
      focusedIndex={focusedIndex}
      onNavigateToPage={onNavigateToPage}
      headingDate={date === todayStr ? todayStr : undefined}
      nested={nested}
    />
  )

  const list = (
    // Roving tabindex: the focused row is the one tab stop, so the
    // container carries no `tabIndex`; keydown bubbles up from the row.
    // oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- keyboard nav container (events bubble from the roving row); not itself focusable
    <div
      className={cn(
        'due-panel-content mt-1 space-y-2 rounded-lg',
        COLUMN_FILL_CLASS,
        DROP_DAY_CLASS,
      )}
      {...(listDay !== null && { 'data-drop-date': listDay })}
      ref={listRef}
      onKeyDown={(e) => {
        if (pressesFocusedControl(e.nativeEvent, listRef.current)) return
        if (navHandleKeyDown(e)) e.preventDefault()
      }}
    >
      {flatItems.length === 0 && !anyLoading && (
        <EmptyState compact message={t('duePanel.emptyTab')} />
      )}
      {virtualRows.length > 0 && (
        <ColumnScrollArea
          // The padding keeps the last row's chips their whole hit area, which
          // reaches below the row: the viewport clips there.
          viewportClassName="due-panel-scroll pb-2"
        >
          <ul
            ref={setListEl}
            className="due-panel-blocks relative m-0 list-none p-0"
            style={{ height: `${virtualizer.getTotalSize()}px` }}
          >
            {groups && (
              <DropDayBoxes
                rows={virtualRows}
                measurements={virtualizer.measurementsCache}
                dayOf={(group) => (group.kind === 'bucket' ? tabDay(group.bucket) : undefined)}
                offset={scrollMargin}
              />
            )}
            {virtualizer.getVirtualItems().map((virtualRow) => {
              const row = virtualRows[virtualRow.index]
              if (!row) return null
              // Placed by `top`, not a transform: a transformed row is a stacking
              // context, and the row after it would cover the hit area a
              // chip on this row's last line reaches below it with.
              const style: React.CSSProperties = {
                position: 'absolute',
                top: virtualRow.start - scrollMargin,
                left: 0,
                width: '100%',
              }
              if (row.kind === 'item') {
                return renderRow(row.item, row.flatItemIndex, groupBy === 'page', {
                  key: virtualRow.key,
                  index: virtualRow.index,
                  style,
                })
              }
              const group = row.group
              if (group.kind === 'projected') {
                return (
                  <li
                    key={virtualRow.key}
                    data-index={virtualRow.index}
                    ref={virtualizer.measureElement}
                    // The other rows' and headings' own.
                    className="px-3"
                    style={style}
                  >
                    {projectedSection(group.nested)}
                  </li>
                )
              }
              return (
                <li
                  key={virtualRow.key}
                  data-index={virtualRow.index}
                  ref={virtualizer.measureElement}
                  style={style}
                  {...(group.kind === 'page' && { 'data-testid': 'due-panel-page-group' })}
                >
                  {group.kind === 'bucket' ? (
                    <SectionGroupHeader
                      asChild
                      {...(group.bucket === 'overdue' && {
                        className: 'text-alert-error-foreground',
                        action: <MoveToToday tasks={buckets?.overdue ?? []} />,
                      })}
                    >
                      <h2>{tabLabel(group.bucket)}</h2>
                    </SectionGroupHeader>
                  ) : (
                    <SectionGroupHeader
                      asChild
                      // Under its tab's heading a page's starts where its tasks' text does.
                      className={cn(group.nested && 'pl-[calc(0.75rem+var(--block-task-shift))]')}
                    >
                      {group.nested ? (
                        <h3>{pageHeading(group.pageId)}</h3>
                      ) : (
                        <h2>{pageHeading(group.pageId)}</h2>
                      )}
                    </SectionGroupHeader>
                  )}
                </li>
              )
            })}
          </ul>
        </ColumnScrollArea>
      )}
      {groups === null && projectedSection(false)}
      <LoadMoreButton
        hasMore={hasMore && showsToday}
        loading={loading}
        onLoadMore={loadMore}
        className="due-panel-load-more"
        label={t('duePanel.loadMore')}
        ariaLabel={t('duePanel.loadMoreLabel')}
        ariaLoadingLabel={t('duePanel.loadingMore')}
      />
    </div>
  )

  return (
    <section
      className={cn('due-panel', COLUMN_FILL_CLASS)}
      aria-label={t('duePanel.duePanelLabel')}
      data-testid="due-panel"
    >
      <div className="flex items-center gap-2">
        <CollapsiblePanelHeader
          isCollapsed={collapsed}
          onToggle={toggleCollapsed}
          className="due-panel-header flex-1"
          testId="due-panel-header"
        >
          {t('duePanel.heading')}
        </CollapsiblePanelHeader>
        {!collapsed && (
          <Popover open={groupOpen} onOpenChange={setGroupOpen} sheetTitle={t('agenda.groupBy')}>
            <PopoverTrigger asChild>
              <Button
                variant="outline"
                size="xs"
                className="shrink-0"
                data-testid="due-panel-group"
              >
                {t('duePanel.groupButton', { choice: t(GROUP_LABEL_KEYS[groupBy]) })}
                <ChevronDown aria-hidden="true" />
              </Button>
            </PopoverTrigger>
            <MenuPopoverContent align="end" className="w-40" aria-label={t('agenda.groupBy')}>
              <ChoiceList
                label={t('agenda.groupBy')}
                labelHidden={phoneLayout}
                value={groupBy}
                options={GROUP_CHOICES}
                onChange={(value) => {
                  setGroupBy(value)
                  setGroupOpen(false)
                }}
              />
            </MenuPopoverContent>
          </Popover>
        )}
      </div>

      {!collapsed &&
        (buckets === null ? (
          list
        ) : (
          <Tabs
            value={tab}
            onValueChange={(value) => setTab(value as Tab)}
            className={COLUMN_FILL_CLASS}
          >
            {/* Six tabs do not fit a phone's width: the row scrolls sideways. Beside the
                notes they stand in two rows of three. */}
            {/* `px-3 pt-2` in the hung viewport: a tab's focus and drop rings, clear of the clip. */}
            <ScrollArea
              orientation="horizontal"
              className="-mx-3 -mt-2 shrink-0"
              viewportClassName="px-3 pt-2 pb-1"
              viewportProps={SCROLL_ONLY_WHEN_WIDER}
            >
              <TabsList
                className="w-max min-w-full tasks-beside:grid tasks-beside:grid-cols-[repeat(3,auto)] tasks-beside:auto-rows-[2.125rem] tasks-beside:coarse:auto-rows-(--touch-target) tasks-beside:gap-x-3 tasks-beside:gap-y-0"
                aria-label={t('duePanel.tabsLabel')}
              >
                {(['all', ...TASK_BUCKETS] as const).map((value) => (
                  <TabsTrigger
                    key={value}
                    value={value}
                    // A day held over a tab shows its drop box alone: the layer is wider than it.
                    className={cn(
                      'px-0 tasks-beside:justify-self-start data-drop-over:before:hidden',
                      DROP_DAY_CLASS,
                    )}
                    data-testid={`due-panel-tab-${value}`}
                    data-drop-date={tabDay(value) ?? undefined}
                  >
                    <SectionCount label={tabLabel(value)} count={tabCount(value)} />
                  </TabsTrigger>
                ))}
              </TabsList>
            </ScrollArea>
            {/* Hung like the rows, so its focus ring goes round their tint. */}
            <TabsContent value={tab} className={cn('-mx-3 px-3', COLUMN_FILL_CLASS)}>
              {list}
            </TabsContent>
          </Tabs>
        ))}
    </section>
  )
}
