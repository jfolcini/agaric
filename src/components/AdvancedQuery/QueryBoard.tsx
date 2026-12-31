/**
 * QueryBoard — an advanced query's results as a board: one column per
 * value of the group key (`boardColumns`).
 *
 * Each column runs the query's own filter AND-ed with its value through
 * `useAdvancedQuery`, so a column pages by cursor on its own, keeps the query's
 * sort, full-text term and summaries, and a value no block has is an empty
 * column rather than a missing one.
 *
 * A card is a button that opens its page, a task's checkbox, and a *Move to…*
 * button whose menu lists the other columns. Each column has one Tab stop for
 * each of these on its cursor card; the arrow keys move the cursor. A pointer can
 * also drag the card onto another column, which makes the menu's move: a long
 * press picks it up on touch, so a swipe still scrolls. The keyboard keeps the
 * menu.
 */

import {
  type Data,
  DndContext,
  type DragEndEvent,
  DragOverlay,
  type DragStartEvent,
  pointerWithin,
  useDraggable,
  useDroppable,
  useSensors,
} from '@dnd-kit/core'
import { ArrowRightLeft } from 'lucide-react'
import type React from 'react'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { AggregateSummary } from '@/components/AdvancedQuery/AggregateSummary'
import type { BoardColumn } from '@/components/AdvancedQuery/board-columns'
import { useCardFields } from '@/components/AdvancedQuery/use-card-fields'
import { EmptyState } from '@/components/common/EmptyState'
import { LoadMoreButton } from '@/components/common/LoadMoreButton'
import { PageIcon } from '@/components/common/PageIcon'
import { TaskMarkerButton } from '@/components/editor/TaskMarkerButton'
import { hasTaskMarks, TaskRowMarks, useTaskMarkNames } from '@/components/editor/TaskRowMarks'
import { reorderAccessibility, usePointerDragSensor } from '@/components/layout/reorder-dnd'
import {
  QueryResultRowContent,
  useRefTitleResolver,
} from '@/components/query/QueryResultRowContent'
import { QueryResultTarget } from '@/components/query/QueryResultTarget'
import { useRowProperties } from '@/components/query/use-row-properties'
import { LoadingSkeleton } from '@/components/rendering/LoadingSkeleton'
import { Button } from '@/components/ui/button'
import { IconButton } from '@/components/ui/icon-button'
import { MenuPopoverContent } from '@/components/ui/menu-popover-content'
import { Popover, PopoverTrigger } from '@/components/ui/popover'
import { PopoverMenuItem } from '@/components/ui/popover-menu-item'
import { ScrollArea } from '@/components/ui/scroll-area'
import { SectionHeading } from '@/components/ui/section-heading'
import { setRowTaskState, writeBlockValue } from '@/hooks/block-value-write'
import { usePressedRow } from '@/hooks/pressed-rows'
import { useAdvancedQuery } from '@/hooks/useAdvancedQuery'
import { useAutoScrollOnDrag } from '@/hooks/useAutoScrollOnDrag'
import {
  pressesFocusedControl,
  useKeepListFocus,
  useListKeyboardNavigation,
} from '@/hooks/useListKeyboardNavigation'
import type { AggregateSpec, BlockRow, FilterExpr, PropertyRow, SortKey } from '@/lib/bindings'
import { displayPageTitle } from '@/lib/date-utils'
import { resolveBlockDisplay } from '@/lib/query-result-utils'
import { cn } from '@/lib/utils'

const NO_PROPERTIES: readonly PropertyRow[] = []

/** What every column of one board shares: the query, minus the column's value. */
interface BoardQuery {
  filter: FilterExpr
  fulltext: string
  sort: SortKey[]
  aggregates: AggregateSpec[]
  /** The property keys a card shows under its text (`cardFieldKeys`). */
  fields: readonly string[]
  onNavigate?: ((pageId: string, title?: string) => void) | undefined
}

export interface QueryBoardProps extends BoardQuery {
  columns: BoardColumn[]
}

/** A column a card can move to, under the name its header shows. */
interface MoveTarget {
  column: BoardColumn
  label: string
}

/** What a dragged card carries to its drop; `title` also names it in the announcements. */
interface CardDrag {
  block: BlockRow
  from: BoardColumn
  title: string
  face: CardFaceProps
}

/** What a card says. */
interface CardFaceProps {
  block: BlockRow
  title: string
  displayMarkdown: string | null
  pageTitle: string | null
  /** Its fields, each as `Name: value`. */
  fields: readonly string[]
}

/** A card's words and marks, on the board and under the pointer that carries it. */
function CardFace({
  block,
  title,
  displayMarkdown,
  pageTitle,
  fields,
  textId,
}: CardFaceProps & { textId?: string }): React.ReactElement {
  return (
    <>
      <span id={textId} className="line-clamp-3 font-note wrap-anywhere">
        <PageIcon pageId={block.id} className="me-1 align-[-1px]" />
        {displayMarkdown !== null ? <QueryResultRowContent content={displayMarkdown} /> : title}
      </span>
      {(pageTitle || fields.length > 0 || hasTaskMarks(block)) && (
        <span className="flex max-w-full flex-wrap items-center gap-1.5">
          {/* Pictures: the card is one button. */}
          <TaskRowMarks
            task={null}
            taskState={block.todo_state}
            priority={block.priority}
            dueDate={block.due_date}
            scheduledDate={block.scheduled_date}
          />
          {fields.map((field) => (
            <span key={field} className="min-w-0 truncate text-xs text-muted-foreground">
              {field}
            </span>
          ))}
          {pageTitle && (
            <span className="min-w-0 truncate text-xs text-muted-foreground">
              <PageIcon pageId={block.page_id ?? ''} className="me-1 align-[-1px]" />
              {pageTitle}
            </span>
          )}
        </span>
      )}
    </>
  )
}

function MoveCardMenu({
  targets,
  tabIndex,
  onMove,
}: {
  targets: MoveTarget[]
  tabIndex: number
  onMove: (target: MoveTarget) => void
}): React.ReactElement {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const label = t('advancedQuery.board.moveTo')
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <IconButton
          variant="ghost"
          size="icon-sm"
          className="m-1 shrink-0"
          tooltip={label}
          ariaLabel={label}
          tabIndex={tabIndex}
        >
          <ArrowRightLeft aria-hidden="true" />
        </IconButton>
      </PopoverTrigger>
      <MenuPopoverContent align="end" className="w-48" aria-label={label}>
        <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
          {targets.map((target) => (
            <li key={target.column.id}>
              <PopoverMenuItem
                onClick={() => {
                  setOpen(false)
                  onMove(target)
                }}
              >
                {target.label}
              </PopoverMenuItem>
            </li>
          ))}
        </ul>
      </MenuPopoverContent>
    </Popover>
  )
}

/** One card: it opens its page, has a task's checkbox and the move menu, and is the drag's handle. */
function BoardCard({
  block: result,
  column,
  title,
  displayMarkdown,
  pageTitle,
  pageTitles,
  fieldKeys,
  properties,
  tabIndex,
  targets,
  onNavigate,
  onMove,
}: {
  block: BlockRow
  column: BoardColumn
  title: string
  displayMarkdown: string | null
  pageTitle: string | null
  pageTitles: Map<string, string>
  fieldKeys: readonly string[]
  /** The block's properties, for `fieldKeys`. */
  properties: readonly PropertyRow[]
  tabIndex: number
  targets: MoveTarget[]
  onNavigate: BoardQuery['onNavigate']
  onMove: (target: MoveTarget) => void
}): React.ReactElement {
  const block = { ...result, ...usePressedRow(result.id) }
  const textId = useId()
  const markNames = useTaskMarkNames()
  const fields = useCardFields(fieldKeys, properties)
  const face = { block, title, displayMarkdown, pageTitle, fields }
  const drag: CardDrag = { block, from: column, title, face }
  // dnd-kit's `attributes` are left off: they describe a keyboard pick-up this
  // board does not offer and would take over the roving tab index.
  const { setNodeRef, listeners, isDragging } = useDraggable({
    // A refetch can briefly show a moved card in both columns.
    id: `${column.id} ${block.id}`,
    data: drag,
  })
  return (
    <li
      ref={setNodeRef}
      className={cn('flex items-start rounded-lg border bg-card', isDragging && 'opacity-50')}
    >
      {block.todo_state && (
        <div className="mt-3 ml-2.5 flex h-5 items-center text-sm">
          <TaskMarkerButton
            blockId={block.id}
            textId={textId}
            todoState={block.todo_state}
            tabIndex={tabIndex}
            onSetTodo={(_, state) => setRowTaskState(block, state)}
          />
        </div>
      )}
      <QueryResultTarget block={block} pageTitle={pageTitles.get(block.page_id ?? '') ?? title}>
        <button
          type="button"
          className={cn(
            'flex min-w-0 flex-1 cursor-pointer flex-col gap-y-1 rounded-lg p-3 text-left text-sm transition-colors hover:bg-muted/40 focus-ring-visible coarse:[-webkit-touch-callout:none]',
            block.todo_state && 'pl-1.5',
          )}
          data-testid="query-board-card"
          data-board-card
          data-block-id={block.id}
          tabIndex={tabIndex}
          // The name carries what the card shows: the state, the text, the marks, the fields, the page.
          aria-label={[block.todo_state, title, ...markNames(block), ...fields, pageTitle]
            .filter(Boolean)
            .join(' ')}
          onClick={() => {
            if (block.page_id) onNavigate?.(block.page_id, pageTitles.get(block.page_id))
          }}
          {...listeners}
        >
          <CardFace {...face} textId={textId} />
        </button>
      </QueryResultTarget>
      <MoveCardMenu targets={targets} tabIndex={tabIndex} onMove={onMove} />
    </li>
  )
}

function QueryBoardCards({
  column,
  label,
  results,
  updatedAt,
  fields,
  pageTitles,
  targets,
  onNavigate,
  onMove,
}: {
  column: BoardColumn
  label: string
  results: BlockRow[]
  /** When `results` were last read. */
  updatedAt: number
  fields: readonly string[]
  pageTitles: Map<string, string>
  targets: MoveTarget[]
  onNavigate: BoardQuery['onNavigate']
  onMove: (block: BlockRow, target: MoveTarget) => void
}): React.ReactElement {
  const resolveRefTitle = useRefTitleResolver()
  const { propertyRows } = useRowProperties(results, fields.length > 0, updatedAt)
  const listRef = useRef<HTMLUListElement>(null)
  const { focusedIndex, handleKeyDown } = useListKeyboardNavigation({
    itemCount: results.length,
    // One list per column: a refetch after a move clamps the cursor, not resets it.
    resetKey: label,
    rowKeys: results.map((block) => block.id),
    homeEnd: true,
    pageUpDown: true,
  })

  // Focus follows the cursor while it is in the list, so the next Tab leaves
  // from the cursor card.
  useEffect(() => {
    const list = listRef.current
    const active = document.activeElement
    const cursor = list?.querySelectorAll<HTMLElement>('[data-board-card]')[focusedIndex]
    // Rows above it that left move the cursor's place too, not the focus in its row.
    if (list?.contains(active) && active?.closest('li') !== cursor?.closest('li')) cursor?.focus()
  }, [focusedIndex])

  return (
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- the keys bubble up from the cards' own buttons; the list takes no focus itself
    <ul
      ref={listRef}
      className="m-0 flex list-none flex-col gap-2 p-0"
      aria-label={label}
      onKeyDown={(e) => {
        // Enter and Space press the focused button; a key in the open menu is the menu's.
        if (pressesFocusedControl(e.nativeEvent, listRef.current)) return
        if (handleKeyDown(e)) e.preventDefault()
      }}
    >
      {results.map((block, index) => {
        const {
          title,
          displayMarkdown,
          pageTitle: storedPageTitle,
        } = resolveBlockDisplay(block, pageTitles, undefined, resolveRefTitle)
        const pageTitle = block.parent_id && storedPageTitle && displayPageTitle(storedPageTitle)
        return (
          <BoardCard
            key={block.id}
            block={block}
            column={column}
            title={title}
            displayMarkdown={displayMarkdown}
            pageTitle={pageTitle || null}
            pageTitles={pageTitles}
            fieldKeys={fields}
            properties={propertyRows[block.id] ?? NO_PROPERTIES}
            tabIndex={index === focusedIndex ? 0 : -1}
            targets={targets}
            onNavigate={onNavigate}
            onMove={(target) => onMove(block, target)}
          />
        )
      })}
    </ul>
  )
}

function QueryBoardColumn({
  column,
  label,
  targets,
  onMove,
  filter,
  fulltext,
  sort,
  aggregates,
  fields,
  onNavigate,
}: BoardQuery & {
  column: BoardColumn
  label: string
  targets: MoveTarget[]
  onMove: (block: BlockRow, target: MoveTarget) => void
}): React.ReactElement | null {
  const { t } = useTranslation()
  const { setNodeRef, node, isOver, active } = useDroppable({
    id: column.id,
    // A value outside the options is not one a card can be given.
    disabled: column.kind === 'other',
    data: { title: label },
  })
  useKeepListFocus(node)
  const dragFrom = (active?.data.current as CardDrag | undefined)?.from
  const isDropTarget = isOver && dragFrom !== undefined && dragFrom.id !== column.id
  const filterExpr = useMemo<FilterExpr>(
    () => ({ type: 'And', children: [filter, column.filter] }),
    [filter, column.filter],
  )
  const {
    results,
    aggregates: aggregateResults,
    loading,
    error,
    hasMore,
    loadingMore,
    totalCount,
    pageTitles,
    resultsUpdatedAt,
    handleLoadMore,
    fetchResults,
  } = useAdvancedQuery({ filters: [], filterExpr, fulltext, sort, aggregates })

  const isEmpty = results.length === 0

  // Values outside the options are the exception; no column for none of them.
  if (column.kind === 'other' && isEmpty && !error) return null

  return (
    <section
      ref={setNodeRef}
      className={cn(
        'flex w-72 max-w-[85vw] shrink-0 flex-col gap-2 rounded-lg bg-muted/50 p-2 focus-ring-visible dark:bg-muted/25',
        // Inset: the scroller cuts off what stands out at the top.
        isDropTarget && 'bg-ring/5 ring-2 ring-ring ring-inset dark:bg-ring/5',
      )}
      aria-label={label}
      data-testid="query-board-column"
      data-column-id={column.id}
      // Takes the focus when the card that held it moves out of a column.
      tabIndex={-1}
    >
      <header className="flex flex-wrap items-center gap-2 px-1">
        <SectionHeading level={3} size="sub" count={totalCount ?? undefined}>
          {label}
        </SectionHeading>
        {aggregateResults != null && aggregateResults.length > 0 && (
          <AggregateSummary
            results={aggregateResults}
            specs={aggregates}
            counted
            label={t('advancedQuery.aggregate.summaryLabel')}
          />
        )}
      </header>

      {loading && isEmpty && (
        <LoadingSkeleton count={3} height="h-11" ariaLabel={t('advancedQuery.searching')} />
      )}

      {!loading && error && (
        <div className="flex flex-col items-start gap-2 px-1 text-xs text-destructive" role="alert">
          <span>{error}</span>
          <Button variant="outline" size="sm" onClick={fetchResults}>
            {t('action.retry')}
          </Button>
        </div>
      )}

      {!loading && !error && isEmpty && (
        // The message names the column: each EmptyState is a labelled region, and
        // several empty columns would otherwise share one name.
        <EmptyState
          message={t('advancedQuery.board.emptyColumn', { column: label })}
          compact
          headingLevel="p"
        />
      )}

      {!error && !isEmpty && (
        <ScrollArea
          // The cards take the column's width: Radix lays its content out as a table, as wide as its longest line.
          viewportClassName="[&>div]:!block"
          className={cn('max-h-[70vh]', loading && 'pointer-events-none opacity-60')}
          aria-busy={loading}
        >
          <QueryBoardCards
            column={column}
            label={label}
            results={results}
            updatedAt={resultsUpdatedAt}
            fields={fields}
            pageTitles={pageTitles}
            targets={targets}
            onNavigate={onNavigate}
            onMove={onMove}
          />
          <LoadMoreButton
            hasMore={hasMore}
            loading={loadingMore}
            onLoadMore={handleLoadMore}
            className="mt-2"
            loadedCount={results.length}
            totalCount={totalCount ?? undefined}
          />
        </ScrollArea>
      )}
    </section>
  )
}

export function QueryBoard({ columns, ...query }: QueryBoardProps): React.ReactElement {
  const { t } = useTranslation()
  const boardRef = useRef<HTMLDivElement>(null)
  const viewportRef = useRef<HTMLDivElement>(null)
  const mainRef = useRef<HTMLElement | null>(null)
  const [dragged, setDragged] = useState<CardDrag | null>(null)
  const sensors = useSensors(usePointerDragSensor())
  useEffect(() => {
    mainRef.current = document.getElementById('main-content')
  }, [])
  useAutoScrollOnDrag(viewportRef, dragged !== null, 'x')
  useAutoScrollOnDrag(mainRef, dragged !== null)
  const labelled = columns.map((column): MoveTarget => ({
    column,
    label:
      column.kind === 'value'
        ? (column.value ?? '')
        : t(column.kind === 'none' ? 'advancedQuery.board.noValue' : 'advancedQuery.board.other'),
  }))
  // A value outside the options is not one a card can be given.
  const targets = labelled.filter((target) => target.column.kind !== 'other')

  // A card that moves takes its buttons away under the focus.
  const focusColumn = (id: string, options?: FocusOptions) =>
    boardRef.current
      ?.querySelector<HTMLElement>(`[data-column-id="${CSS.escape(id)}"]`)
      ?.focus(options)

  // The menu's pick and a drop both end here.
  const move = (from: BoardColumn, block: BlockRow, target: MoveTarget, focus?: FocusOptions) => {
    // The column it left takes the focus, or the one it went to when the last
    // card out of "Other values" removes that column.
    focusColumn(from.kind === 'other' ? target.column.id : from.id, focus)
    void writeBlockValue(block, target.column, {
      done: t('advancedQuery.board.moved', { column: target.label }),
      failed: t('advancedQuery.board.moveFailed'),
    })
  }

  const handleDragEnd = ({ active, over }: DragEndEvent) => {
    setDragged(null)
    const card = active.data.current as CardDrag | undefined
    const target = targets.find((candidate) => candidate.column.id === over?.id)
    if (card === undefined || target === undefined || target.column.id === card.from.id) return
    // The card is under the pointer: the board stays there.
    move(card.from, card.block, target, { preventScroll: true })
  }

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={pointerWithin}
      // dnd-kit's edge scrolling pairs the drop target's scroll ancestors with
      // rects measured for the card's, and the card has one more, its column:
      // the board scrolled under a finger mid-board. Edge scrolling is ours, as
      // in the block tree.
      autoScroll={false}
      onDragStart={({ active }: DragStartEvent) =>
        setDragged((active.data.current as CardDrag | undefined) ?? null)
      }
      onDragEnd={handleDragEnd}
      onDragCancel={() => setDragged(null)}
      accessibility={reorderAccessibility(
        t,
        (_id, data: Data | undefined) => String(data?.['title'] ?? ''),
        t('advancedQuery.board.dragInstructions'),
      )}
    >
      <ScrollArea orientation="horizontal" data-testid="query-board" viewportRef={viewportRef}>
        <div ref={boardRef} className="flex min-h-[50vh] items-stretch gap-3 pb-3 select-none">
          {labelled.map(({ column, label }) => (
            <QueryBoardColumn
              key={column.id}
              column={column}
              label={label}
              targets={targets.filter((target) => target.column !== column)}
              onMove={(block, target) => move(column, block, target)}
              {...query}
            />
          ))}
        </div>
      </ScrollArea>
      {/* No drop animation: the card lands in another column once the columns
          re-read, so settling back onto its old place would show the wrong
          thing, and there is no motion left for reduced motion to stop. */}
      <DragOverlay dropAnimation={null}>
        {dragged && (
          <div
            className="pointer-events-none flex w-68 max-w-[80vw] flex-col gap-y-1 rounded-lg border bg-card p-3 text-sm shadow-(--shadow-overlay)"
            data-testid="query-board-drag-overlay"
            aria-hidden="true"
          >
            <CardFace {...dragged.face} />
          </div>
        )}
      </DragOverlay>
    </DndContext>
  )
}
