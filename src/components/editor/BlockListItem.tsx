/**
 * BlockListItem — the one task row: a block as a row of a list
 * (DuePanel and its Overdue / Scheduled earlier / Upcoming sections,
 * DonePanel, AgendaResults).
 *
 * A clickable `<li>`, read in one order everywhere:
 *   [checkbox] → [title] → [metadata chips] → [source page]
 * On one line, or on two (`two-line`, `index.css`): the title keeps the
 * checkbox's line and the chips and source wrap under it.
 *
 * The leading control and the chips are rendered from typed primitive props
 * (`taskState`, `priority`, `dueDate`, `scheduledDate`, `dependencyBlockId`)
 * so that `React.memo` shallow-compare can hit across
 * parent re-renders.
 */

import { parseISO } from 'date-fns'
import { CalendarDays, CalendarX, Signal, SquareX } from 'lucide-react'
import { Slot } from 'radix-ui'
import type React from 'react'
import { memo, Suspense, useCallback, useId, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { openLinkTarget } from '@/components/block-tree/use-block-navigate-to-link'
import { DependencyIndicator } from '@/components/common/DependencyIndicator'
import { NewTabTarget, type TargetMenuItem } from '@/components/common/NewTabTarget'
import { PageIcon } from '@/components/common/PageIcon'
import { getPriorityLabel } from '@/components/editor/block-context-menu/hints'
import { TaskMarkerButton } from '@/components/editor/TaskMarkerButton'
import { TaskRowMarks } from '@/components/editor/TaskRowMarks'
import { PageLink } from '@/components/pages/PageLink'
import { renderRichContent } from '@/components/RichContentRenderer'
import { isRowClick, listRowVariants } from '@/components/ui/list-item'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { TruncatedText } from '@/components/ui/truncated-text'
import {
  type RowTask,
  setRowTaskDates,
  setRowTaskPriority,
  setRowTaskState,
} from '@/hooks/block-value-write'
import { usePressedRow } from '@/hooks/pressed-rows'
import {
  clearsDates,
  movedFields,
  type PlacedTask,
  RESCHEDULE_FIELDS,
  type RescheduleField,
  type TaskDates,
} from '@/hooks/task-dates'
import { useRovingRowFocus } from '@/hooks/useListKeyboardNavigation'
import {
  delegatedLinkClickProps,
  type LinkClickProps,
  modifiedClickProps,
  useOpenInBackgroundTab,
  useOpenLinkInNewTab,
} from '@/hooks/useOpenInBackgroundTab'
import { useTaskDragSource } from '@/hooks/useRescheduleDragSource'
import { useRichContentCallbacks, useTagClickHandler } from '@/hooks/useRichContentCallbacks'
import { useOpenInSidePane } from '@/hooks/useSidePane'
import { useToday } from '@/hooks/useToday'
import { shownText } from '@/hooks/useUndoShortcuts'
import type { NavigateToPageFn } from '@/lib/block-events'
import { DATE_ICONS } from '@/lib/date-icons'
import { dayFromToday, displayPageTitle, formatShortDay, nextWeekDay } from '@/lib/date-utils'
import { matchesShortcutBinding } from '@/lib/keyboard-config'
import { lazyPart } from '@/lib/lazy-with-preload'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { getPageDisplayName } from '@/lib/page-display'
import { nextPriority } from '@/lib/priority-levels'
import { isClosedTaskState } from '@/lib/task-states'
import { cn } from '@/lib/utils'
import { useResolveStore } from '@/stores/resolve'
import { useTabsStore } from '@/stores/tabs'

// Lazy: react-day-picker loads when a row's date first opens, not with every
// agenda/due-panel row.
const DateEditor = lazyPart(() =>
  import('@/components/common/DateEditor').then((m) => ({ default: m.DateEditor })),
)

/** Opens the links in a row's text as those in a page's: the page, or the block it names on its page. */
function useRowLinks(): { openLink: (linkId: string) => void; linkProps: Partial<LinkClickProps> } {
  const { t } = useTranslation()
  const navigateToPage = useTabsStore((s) => s.navigateToPage)
  const open = useCallback(
    async (linkId: string, openPage: NavigateToPageFn): Promise<void> => {
      try {
        await openLinkTarget(linkId, openPage, t)
      } catch (err) {
        logger.warn('BlockListItem', 'opening a link failed', { linkId }, err)
        notify.error(t('blockTree.linkTargetNotFound'))
      }
    },
    [t],
  )
  const openLink = useCallback(
    (linkId: string) =>
      void open(linkId, (pageId, title = '', blockId) => navigateToPage(pageId, title, blockId)),
    [open, navigateToPage],
  )
  const openInNewTab = useOpenLinkInNewTab(open)
  const linkProps = useMemo(
    () => (openInNewTab ? delegatedLinkClickProps(openInNewTab) : {}),
    [openInNewTab],
  )
  return { openLink, linkProps }
}

/** The row's leading control: a task's checkbox, which writes its state from here. */
function RowCheckbox({ task, textId }: { task: RowTask | null; textId: string }) {
  if (!task?.todo_state) return null
  return (
    <TaskMarkerButton
      blockId={task.id}
      textId={textId}
      todoState={task.todo_state}
      onSetTodo={(_id, state) => setRowTaskState(task, state)}
    />
  )
}

/** The date editor on the date `onReschedule` replaces: the due date before the scheduled one. */
export function RescheduleEditor({
  date,
  onReschedule,
}: {
  date: string | null | undefined
  onReschedule: (date: string | null) => void
}): React.ReactElement {
  return (
    <DateEditor
      value={date ?? null}
      onPick={onReschedule}
      onClear={date ? () => onReschedule(null) : undefined}
    />
  )
}

/**
 * On two lines the title keeps the first, after the task checkbox, and the
 * chips and source wrap under it: on one line a 360 px phone squeezed the title
 * to a few characters a line. The checkbox hangs in the row's padding (a
 * negative margin as wide as its 1.125em box, its p-0.5 and the row's gap-2),
 * so the title and the chips under it share one left edge beside it.
 */
const CHECKBOX_HANG_CLASS =
  'two-line:pl-[calc(0.75rem+1.875rem)] two-line:[&>.task-marker]:-ml-[1.875rem] two-line:[&>.task-marker]:self-start'

// ── BlockListItem ──────────────────────────────────────────────────────

export interface BlockListItemProps {
  /** Block content text — truncated via CSS line-clamp. */
  content: string | null
  /** Max characters before truncation. Default 120. */
  contentMaxLength?: number
  /** Fallback text when content is null/empty. Defaults to the localized "(empty)" string. */
  emptyContentFallback?: string
  // ── Typed metadata primitives (perf-review Tier 1.4 metadata half) ──

  /**
   * The block's task state, drawn as the block's own checkbox, which sets it
   * on the block `dueDateBlockId ?? blockId` names; omit, or pass
   * `null` for a block that is not a task, to draw none.
   */
  taskState?: string | null
  /** Priority string ('1' / '2' / '3' / custom). Omit / null / empty to skip. */
  priority?: string | null
  /** Due date chip — ISO YYYY-MM-DD. Omit / null / empty to skip. */
  dueDate?: string | null
  /** Scheduled date chip — ISO YYYY-MM-DD. Omit / null / empty to skip. */
  scheduledDate?: string | null
  /**
   * Block ID for the checkbox, the priority badge, the inline date editors, the
   * menu's changes and an open undated task's calendar button. Separate from the outer `blockId` prop so callers can
   * render them without opting into dragging and the calendar button a
   * dated row gets on touch (e.g. `AgendaResults`).
   */
  dueDateBlockId?: string | null
  /** Callback fired after the row writes a date. */
  onDateChanged?: () => void
  /**
   * The day the row's heading names: a chip for it is not drawn, and the
   * calendar button stands in for it.
   */
  headingDate?: string
  /**
   * The task and the dates that put the row where it is: a drag, where a day
   * takes it (`useRescheduleDragSource`), or the row's calendar moves these.
   */
  placed?: PlacedTask | undefined
  /** When set, mounts a `DependencyIndicator` for this block id. */
  dependencyBlockId?: string

  /** The block's page, for the breadcrumb and the checkbox's undo. No breadcrumb when nullish. */
  pageId?: string | null
  /** The list's heading already says the page. */
  hideBreadcrumb?: boolean
  /** Page title shown in breadcrumb. */
  pageTitle?: string
  /** Click handler for the list item. */
  onClick?: () => void
  /** Keyboard handler for the list item. */
  onKeyDown?: (e: React.KeyboardEvent) => void
  /** Additional CSS classes appended to the `<li>`. */
  className?: string
  /** Additional CSS classes for the content `<span>`. */
  contentClassName?: string
  /** Additional CSS classes for the breadcrumb `<span>`. */
  breadcrumbClassName?: string
  /** data-testid for the `<li>`. */
  testId?: string
  /** Block ID — when provided, the row has a calendar button on touch. */
  blockId?: string
  /** Whether this item is focused via keyboard navigation. */
  isFocused?: boolean
  /** Its place in that navigation, which a key on one of its controls moves on from. */
  rowIndex?: number
  /**
   * Optional inline `style` —
   * `@tanstack/react-virtual` consumers (AgendaResults, HistoryListView,
   * DonePanel, DuePanel) need to apply `position: absolute` +
   * `transform: translateY(...)` directly on the row's `<li>` so each
   * virtual row keeps a single listitem-roled element (wrapping
   * `BlockListItem` in another `<li>` would emit invalid nested-`<li>`
   * HTML; wrapping in a `<div>` would lose the listitem role queried by
   * tests via `getAllByRole('listitem')`).
   */
  style?: React.CSSProperties
  /** Optional `ref` forwarded to the `<li>` so the virtualizer can call `measureElement`. */
  liRef?: (node: HTMLLIElement | null) => void
  /** Forwarded `data-index` so the virtualizer can identify the row when measuring. */
  dataIndex?: number
}

/**
 * What a row's calendar opens on and moves: the dates that put the row where it
 * is, else those its heading says, which have no chip, else the block's own
 * choice of one (`fields` undefined). `calendarOnly`: the row shows that date
 * nowhere else, or is an open task that has none.
 */
function calendarOf(
  taskState: string | null | undefined,
  dates: Record<RescheduleField, string | null | undefined>,
  headingDate: string | undefined,
  placed: PlacedTask | undefined,
): {
  calendarDate: string | null | undefined
  fields?: readonly RescheduleField[]
  calendarOnly: boolean
} {
  const fields = placed?.fields.length
    ? placed.fields
    : RESCHEDULE_FIELDS.filter((field) => headingDate && dates[field] === headingDate)
  const [first] = fields
  const calendarDate = first ? dates[first] : dates.due_date || dates.scheduled_date
  return {
    calendarDate,
    ...(first && { fields }),
    calendarOnly: calendarDate
      ? calendarDate === headingDate
      : !!taskState && !isClosedTaskState(taskState),
  }
}

/** The menu of a row that opens its page, and on a task's row what the row can change. */
export function RowMenu({
  pageId,
  pageTitle,
  blockId,
  task,
  priority,
  movesDue,
  moveTo,
  clearDates,
  onPickDate,
  more,
  children,
}: {
  pageId: string
  pageTitle: string
  /** The row's block, which a tab opened from the row lands on. */
  blockId?: string | undefined
  task: RowTask | null
  priority: string | null | undefined
  /** The days below move the due date, not the scheduled one alone. */
  movesDue: boolean
  moveTo: (date: string) => Promise<void>
  /** Takes every date away; none on a task without one. */
  clearDates: (() => Promise<void>) | undefined
  onPickDate: () => void
  /** What the list the row is in offers for it, after what a task's row has. */
  more?: readonly TargetMenuItem[] | undefined
  children: React.ReactElement
}): React.ReactElement {
  const { t } = useTranslation()
  // A list can stay on screen past midnight.
  const day = useToday()
  const today = parseISO(day)
  const DateIcon = movesDue ? DATE_ICONS.due : DATE_ICONS.scheduled
  const dayItem = (label: string, date: string): TargetMenuItem => ({
    icon: <DateIcon />,
    label,
    note: formatShortDay(date),
    onSelect: () => void moveTo(date),
  })
  const items: TargetMenuItem[] = task
    ? [
        dayItem(movesDue ? t('taskRow.menuDueToday') : t('dateChip.today'), day),
        dayItem(t('dateChip.tomorrow'), dayFromToday(1, today)),
        dayItem(t('dateChip.nextWeek'), nextWeekDay(today)),
        { icon: <CalendarDays />, label: t('taskRow.menuPickDate'), onSelect: onPickDate },
        ...(clearDates
          ? [{ icon: <CalendarX />, label: t('agenda.noDate'), onSelect: () => void clearDates() }]
          : []),
        {
          icon: <Signal />,
          label: getPriorityLabel(priority, t),
          onSelect: () => void setRowTaskPriority(task, nextPriority(priority ?? null)),
        },
        ...(priority && nextPriority(priority) !== null
          ? [
              {
                icon: <Signal />,
                label: t('blockContext.noPriority'),
                onSelect: () => void setRowTaskPriority(task, null),
              },
            ]
          : []),
      ]
    : []
  if (task?.todo_state && !isClosedTaskState(task.todo_state)) {
    items.push({
      icon: <SquareX />,
      label: t('taskRow.menuCancel'),
      onSelect: () => void setRowTaskState(task, 'CANCELLED'),
    })
  }
  return (
    <NewTabTarget
      pageId={pageId}
      title={pageTitle}
      blockId={blockId}
      items={more ? [...items, ...more] : items}
      menuSubject={task ? shownText(task.content ?? '') : pageTitle}
    >
      {children}
    </NewTabTarget>
  )
}

/** `Ctrl+click` on the row opens its page in a background tab, on its block, and `Shift+click` in the side pane. */
function useOpensAside(
  pageId: string | null | undefined,
  title: string,
  blockId: string | undefined,
): ReturnType<typeof modifiedClickProps> {
  const inTab = useOpenInBackgroundTab()
  const inPane = useOpenInSidePane()
  return modifiedClickProps(
    inTab && (() => pageId && inTab(pageId, title, blockId)),
    inPane && (() => pageId && inPane(pageId, title)),
  )
}

function BlockListItemInner({
  content,
  contentMaxLength: _contentMaxLength = 120,
  emptyContentFallback,
  taskState: listedState,
  priority: listedPriority,
  dueDate,
  scheduledDate,
  dueDateBlockId,
  onDateChanged,
  headingDate,
  placed,
  dependencyBlockId,
  pageId,
  pageTitle = '',
  hideBreadcrumb,
  onClick,
  onKeyDown,
  className,
  contentClassName,
  breadcrumbClassName,
  testId,
  blockId,
  isFocused,
  rowIndex,
  style,
  liRef,
  dataIndex,
}: BlockListItemProps): React.ReactElement {
  const { t } = useTranslation()
  const { resolveBlockTitle, resolveBlockStatus, resolveTagName, resolveTagStatus } =
    useRichContentCallbacks()
  const onTagClick = useTagClickHandler()
  const { openLink, linkProps } = useRowLinks()
  const [popoverOpen, setPopoverOpen] = useState(false)
  /** The calendar's close leaves the focus on the row: its button may be gone. */
  const focusRowOnClose = useRef(false)

  // The resolve callbacks are stable identities (`useCallback` with empty
  // deps inside `useRichContentCallbacks`) backed by a mutable cache ref,
  // so the memo would never recompute on cache repopulation by itself.
  // Subscribe to `version` (bumped by preload / set / clearAllForSpace)
  // and include it in the deps so links re-resolve once the space-switch
  // preload lands — otherwise we render the `[[ULID]]` fallback
  // indefinitely after a switch. The callbacks themselves are listed
  // explicitly (rather than oxlint-disabled) so a future regression that
  // makes them non-stable surfaces as a memo recompute instead of stale
  // rendered output.
  const resolveVersion = useResolveStore((s) => s.version)
  const richContent = useMemo(
    () =>
      content
        ? renderRichContent(content, {
            interactive: true,
            onTagClick,
            onNavigate: openLink,
            resolveBlockTitle,
            resolveBlockStatus,
            resolveTagName,
            resolveTagStatus,
          })
        : null,
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- resolveVersion is intentionally load-bearing — the callbacks read a mutable cache via refs that oxlint cannot see through, so the version is the only trigger for re-resolution when the resolve store updates.
    [
      content,
      onTagClick,
      openLink,
      resolveBlockTitle,
      resolveBlockStatus,
      resolveTagName,
      resolveTagStatus,
      resolveVersion,
    ],
  )

  const rowBlockId = dueDateBlockId ?? blockId
  const opensAside = useOpensAside(pageId, pageTitle, rowBlockId)
  const pressed = usePressedRow(rowBlockId)
  const { todo_state: taskState, priority } = {
    todo_state: listedState,
    priority: listedPriority,
    ...pressed,
  }
  const task = useMemo<RowTask | null>(
    () =>
      rowBlockId
        ? { id: rowBlockId, page_id: pageId ?? null, content, todo_state: taskState ?? null }
        : null,
    [rowBlockId, pageId, content, taskState],
  )
  const dates = { due_date: dueDate, scheduled_date: scheduledDate }
  const { calendarDate, fields, calendarOnly } = calendarOf(taskState, dates, headingDate, placed)

  const writeDates = async (written: TaskDates): Promise<void> => {
    if (task && (await setRowTaskDates(task, written))) onDateChanged?.()
  }
  const moveTo = (date: string | null): Promise<void> =>
    writeDates(Object.fromEntries(movedFields(dates, fields).map((field) => [field, date])))

  const reschedule = (date: string | null): void => {
    focusRowOnClose.current = true
    setPopoverOpen(false)
    void moveTo(date)
  }

  // Roving tabindex. When a consumer drives keyboard navigation it
  // passes `isFocused`: the focused row is the single tab stop (`0`) and the
  // rest rove out of the Tab order (`-1`), so the list has exactly one tab
  // stop instead of one per row. Consumers WITHOUT a roving model omit
  // `isFocused` entirely — for those, absent
  // `isFocused` keeps every row tab-reachable (`0`) so keyboard users aren't
  // stranded. Only an explicit `isFocused === false` removes a row from the
  // Tab order.
  const rovingTabIndex = isFocused === false ? -1 : 0
  const rowRef = useRovingRowFocus<HTMLLIElement>(isFocused)
  const { setNodeRef, pickUp, isLifted } = useTaskDragSource(placed)
  const setRowRef = useCallback(
    (node: HTMLLIElement | null) => {
      rowRef.current = node
      setNodeRef(node)
      liRef?.(node)
    },
    [rowRef, setNodeRef, liRef],
  )

  const textId = useId()

  const row = (
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- this li is the focusable, keyboard-navigable list row itself (roving tabindex + Enter/Space activation via onKeyDown); the activation handlers belong on the row, and it can't become a <button> because it is a list item that contains nested interactive controls (date chip, reschedule button)
    <li
      ref={setRowRef}
      style={style}
      data-index={dataIndex}
      className={cn(
        listRowVariants({
          // On two lines there is less padding around them: the row stays
          // near one touch target tall. On one, all stand beside the title's first line.
          className:
            'gap-2 cursor-pointer items-start coarse:py-3 two-line:items-center two-line:flex-wrap two-line:gap-y-1 two-line:py-1.5',
        }),
        taskState && CHECKBOX_HANG_CLASS,
        isLifted && 'opacity-50',
        isFocused && 'list-cursor',
        className,
      )}
      data-testid={testId}
      data-block-list-item
      data-row-index={rowIndex}
      id={testId || blockId ? `block-item-${blockId}` : undefined}
      tabIndex={rovingTabIndex}
      onClick={(e) => {
        if (isRowClick(e)) onClick?.()
      }}
      onKeyDown={onKeyDown}
      // Before the row's own controls, whose Enter is theirs; a link's opens the link.
      onKeyDownCapture={(e) => {
        const target = e.target as Element
        if (!task?.todo_state || !e.currentTarget.contains(target)) return
        if (target.closest('[role="link"]')) return
        if (!matchesShortcutBinding(e, 'cycleTaskState')) return
        e.preventDefault()
        e.stopPropagation()
        void setRowTaskState(task, 'next')
      }}
      {...pickUp}
    >
      <RowCheckbox task={task} textId={textId} />

      {/* Block content — full content by default; callers opt into line-clamp
          via contentClassName="line-clamp-2" when a truncated preview is needed
          (e.g. SearchPanel). Agenda shows full content. */}
      <span
        id={textId}
        className={cn(
          'tag-chip-row text-block-sm min-w-0 wrap-anywhere two-line:basis-full bidi-plaintext',
          // With nothing under the title, the button over the row's corner is beside its last line.
          'not-coarse:in-data-week-columns:has-[+.reschedule-btn:last-child]:pr-6',
          isClosedTaskState(taskState) && 'line-through text-muted-foreground',
          contentClassName,
        )}
        {...linkProps}
      >
        {richContent ?? emptyContentFallback ?? t('common.empty')}
      </span>

      <TaskRowMarks
        task={task}
        taskState={taskState}
        priority={priority}
        dueDate={dueDate === headingDate ? null : dueDate}
        scheduledDate={scheduledDate === headingDate ? null : scheduledDate}
        onDateChanged={onDateChanged}
      />
      {dependencyBlockId && <DependencyIndicator blockId={dependencyBlockId} />}

      {/* Reschedule button: on touch for every row that drags with a mouse; on a
          task with a date no chip shows, or none, for a mouse and the Agenda too.
          Before the page name, so a hidden one leaves the names aligned. */}
      {task && (blockId || calendarOnly || popoverOpen) && (
        <Popover
          open={popoverOpen}
          onOpenChange={setPopoverOpen}
          sheetTitle={t('block.reschedule')}
        >
          <PopoverTrigger asChild>
            <button
              type="button"
              // Its 44 px target is the invisible hit area: as a 44 px box it
              // made every row two targets tall.
              className={cn(
                'reschedule-btn inline-flex shrink-0 items-center justify-center rounded-md p-0.5 coarse:order-last two-line:ml-auto text-muted-foreground hover:text-foreground hover:bg-accent touch-hit-area two-line:touch-hit-below focus-ring-visible',
                calendarOnly
                  ? // A week's column is too narrow for it beside a page's name: it lies over the
                    // row's corner, not on an empty line of its own.
                    'hover-reveal aria-expanded:opacity-100 not-coarse:in-data-week-columns:absolute not-coarse:in-data-week-columns:right-3 not-coarse:in-data-week-columns:bottom-1.5 not-coarse:in-data-week-columns:bg-background'
                  : // Shown while the row's menu has it open, to hang the calendar on.
                    'not-coarse:hidden not-coarse:aria-expanded:inline-flex',
              )}
              aria-label={t('block.reschedule')}
              // The row opens its block on Enter or Space; every other key is the list's from here too.
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') e.stopPropagation()
              }}
              data-testid="reschedule-btn"
            >
              <CalendarDays className="h-4 w-4" />
            </button>
          </PopoverTrigger>
          {/* Outside the content so the popover shell and the editor appear together. */}
          <Suspense fallback={null}>
            <PopoverContent
              align="end"
              className="w-auto"
              aria-label={t('block.reschedule')}
              onClick={(e) => e.stopPropagation()}
              onKeyDown={(e) => e.stopPropagation()}
              onCloseAutoFocus={(e) => {
                if (!focusRowOnClose.current) return
                focusRowOnClose.current = false
                e.preventDefault()
                rowRef.current?.focus()
              }}
            >
              <RescheduleEditor date={calendarDate} onReschedule={reschedule} />
            </PopoverContent>
          </Suspense>
        </Popover>
      )}

      {/* Source page breadcrumb */}
      {pageId && !hideBreadcrumb && (
        <span
          className={cn(
            // On two lines it takes what the chips leave of their line, and
            // shortens before it wraps onto a line of its own. The padding,
            // taken back by the margin, holds the link's focus ring (a 2 px
            // gap and 3 px of outline), which `truncate` would clip.
            // Its line is as tall as the title's, which it stands beside on one line.
            'text-xs text-muted-foreground leading-[calc(var(--agaric-font-size,1rem)*0.875*var(--text-sm--line-height))] two-line:leading-4 truncate max-w-[40%] -m-[5px] p-[5px] sm:ml-auto sm:shrink-0 two-line:-ml-[5px] two-line:shrink two-line:max-w-none two-line:min-w-16 two-line:flex-1 two-line:basis-0',
            breadcrumbClassName,
          )}
        >
          <PageLink pageId={pageId} title={pageTitle}>
            <PageIcon pageId={pageId} className="me-1 align-[-1px]" />
            <TruncatedText text={displayPageTitle(pageTitle)}>
              {displayPageTitle(getPageDisplayName(pageTitle, 'leaf').label)}
            </TruncatedText>
          </PageLink>
        </span>
      )}
    </li>
  )
  return pageId && onClick ? (
    <RowMenu
      pageId={pageId}
      pageTitle={pageTitle}
      blockId={rowBlockId}
      task={task}
      priority={priority}
      clearDates={clearsDates(dates, writeDates)}
      movesDue={movedFields(dates, fields).includes('due_date')}
      moveTo={moveTo}
      onPickDate={() => {
        focusRowOnClose.current = true
        setPopoverOpen(true)
      }}
    >
      <Slot.Root {...opensAside}>{row}</Slot.Root>
    </RowMenu>
  ) : (
    row
  )
}

export const BlockListItem = memo(BlockListItemInner)
BlockListItem.displayName = 'BlockListItem'
