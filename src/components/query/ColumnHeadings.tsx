/**
 * The headings of a table's columns. A press sorts, a drag moves the column to
 * where a line shows it would land, and a menu does both and hides it. The title
 * column stays first.
 *
 * With a mouse the menu opens from the arrow in the heading or a right click. A
 * touch heading has no room for a second target, so a tap opens the menu, which
 * sorts too, and a hold lifts the column.
 */

import {
  closestCenter,
  type Data,
  DndContext,
  type DragEndEvent,
  DragOverlay,
  useDraggable,
  useDroppable,
  useSensors,
} from '@dnd-kit/core'
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ChevronDown,
  EyeOff,
  Filter,
  ListPlus,
  X,
} from 'lucide-react'
import type React from 'react'
import { useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { reorderAccessibility, usePointerDragSensor } from '@/components/layout/reorder-dnd'
import { ColumnFilterForm } from '@/components/query/ColumnFilterForm'
import { MenuPopoverContent } from '@/components/ui/menu-popover-content'
import { Popover, PopoverTrigger } from '@/components/ui/popover'
import { PopoverMenuItem } from '@/components/ui/popover-menu-item'
import { Separator } from '@/components/ui/separator'
import { useIsTouch } from '@/hooks/useIsTouch'
import { stopRowKeys } from '@/hooks/useListKeyboardNavigation'
import { announce } from '@/lib/announcer'
import type { SortKey } from '@/lib/bindings'
import { stopContextMenu } from '@/lib/browser-menu'
import type { ColumnFilter } from '@/lib/column-filter'
import { pressHeading, sortDirection, sortPlace } from '@/lib/column-sort'
import { cn } from '@/lib/utils'

/** Column definition for table mode. */
export interface TableColumn {
  key: string
  label: string
  /** When set, this is a custom-property column whose cell value is read from
   * the `customProps` side map under this key (rather than off `BlockRow`). */
  propKey?: string
}

/** The property key a column stands for, as a query names it. */
export function columnKey(col: TableColumn): string {
  return col.propKey ?? col.key
}

interface HeadingProps {
  sort: readonly SortKey[]
  onSort?: ((sort: SortKey[]) => void) | undefined
  onColumns?: ((keys: string[]) => void) | undefined
  onFilter?: ((filter: ColumnFilter) => void) | undefined
  /** Whether the column's values, and so its heading, stand at the right. */
  isNumber: (col: TableColumn) => boolean
}

/** `keys` with the one at `from` put where the one at `to` stands. */
function moved(keys: readonly string[], from: number, to: number): string[] {
  const next = [...keys]
  next.splice(to, 0, ...next.splice(from, 1))
  return next
}

/** The key a heading carries through a drag, and its name in the announcements. */
interface HeadingDrag {
  columnKey: string
  title: string
  index: number
}

/**
 * Around the table whose headings move: the drag's announcements are no part of
 * a table row. Without `onColumns` nothing moves.
 */
export function ColumnDrag({
  columns,
  onColumns,
  children,
}: {
  /** The columns that move: all but the title. */
  columns: TableColumn[]
  onColumns: HeadingProps['onColumns']
  children: React.ReactElement
}): React.ReactElement {
  const { t } = useTranslation()
  const sensors = useSensors(usePointerDragSensor())
  const [dragged, setDragged] = useState<string | null>(null)
  if (!onColumns) return children
  const keys = columns.map(columnKey)
  const drop = ({ active, over }: DragEndEvent) => {
    setDragged(null)
    const from = keys.indexOf((active.data.current as HeadingDrag).columnKey)
    const to = keys.indexOf((over?.data.current as HeadingDrag | undefined)?.columnKey ?? '')
    if (from >= 0 && to >= 0 && from !== to) onColumns(moved(keys, from, to))
  }
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      // Sideways, through a table wider than its box; never the page.
      autoScroll={{ threshold: { x: 0.2, y: 0 } }}
      onDragStart={({ active }) => setDragged((active.data.current as HeadingDrag).title)}
      onDragEnd={drop}
      onDragCancel={() => setDragged(null)}
      accessibility={reorderAccessibility(
        t,
        (_id, data: Data | undefined) => String(data?.['title'] ?? ''),
        '',
      )}
    >
      {children}
      <DragOverlay dropAnimation={null}>
        {dragged !== null && (
          <span
            className="pointer-events-none rounded-md border bg-card px-3 py-1.5 text-xs font-medium whitespace-nowrap shadow-(--shadow-overlay)"
            aria-hidden="true"
          >
            {dragged}
          </span>
        )}
      </DragOverlay>
    </DndContext>
  )
}

/** The headings, the title's first, in the row of a table inside its `ColumnDrag`. */
export function ColumnHeadings({
  columns,
  ...props
}: HeadingProps & { columns: TableColumn[] }): React.ReactElement {
  const [title, ...rest] = columns
  const keys = rest.map(columnKey)
  return (
    <>
      {title && (
        <Heading
          col={title}
          {...props}
          onColumns={undefined}
          onFilter={undefined}
          keys={keys}
          index={-1}
        />
      )}
      {rest.map((col, index) => (
        <Heading key={col.key} col={col} {...props} keys={keys} index={index} />
      ))}
    </>
  )
}

interface OneHeadingProps extends HeadingProps {
  col: TableColumn
  /** The keys of the columns after the title, in order. */
  keys: string[]
  /** Which of them this is. */
  index: number
}

function Heading(props: OneHeadingProps): React.ReactElement {
  const { t } = useTranslation()
  const { col, sort, onSort, onColumns, onFilter, isNumber, index } = props
  const isTouch = useIsTouch()
  const [menuOpen, setMenuOpen] = useState(false)
  const [filtering, setFiltering] = useState(false)
  // It opens on its rows. Not reset as it closes: it can be asked again before it has.
  const setMenu = (open: boolean) => {
    if (open) setFiltering(false)
    setMenuOpen(open)
  }
  const id = useId()
  const cell = useRef<HTMLTableCellElement>(null)
  const data = { columnKey: columnKey(col), title: col.label, index }
  const {
    setNodeRef: setDragRef,
    listeners,
    isDragging,
  } = useDraggable({ id, data, disabled: !onColumns })
  const {
    setNodeRef: setDropRef,
    isOver,
    active,
  } = useDroppable({ id, data, disabled: !onColumns })
  const from = (active?.data.current as HeadingDrag | undefined)?.index ?? index
  const place = sortPlace(sort, col.key)
  const desc = sort[place]?.desc === true
  // Which one orders first shows only when there are several.
  const nth = place >= 0 && sort.length > 1 ? place + 1 : null
  const Arrow = desc ? ArrowDown : ArrowUp
  const name = (
    <>
      {col.label}
      {place >= 0 && <Arrow className="size-2.5 shrink-0" aria-hidden="true" />}
      {nth !== null && <span className="tabular-nums">{nth}</span>}
    </>
  )
  const hasMenu = onSort !== undefined || onColumns !== undefined || onFilter !== undefined
  const headingClass =
    'touch-target flex w-full items-center gap-1 px-3 py-1.5 text-left select-none group-data-end/heading:justify-end hover:bg-muted/40 transition-colors focus-ring-visible focus-visible:-outline-offset-3'
  const press = (add: boolean) => onSort?.(pressHeading(sort, col.key, add))
  const menu = (
    <HeadingMenu
      {...props}
      neighbour={() =>
        cell.current?.previousElementSibling?.querySelector('button') ??
        cell.current?.nextElementSibling?.querySelector('button') ??
        null
      }
      filtering={filtering}
      onFiltering={() => setFiltering(true)}
      close={() => setMenu(false)}
    />
  )
  return (
    <th
      ref={(el) => {
        cell.current = el
        setDragRef(el)
        setDropRef(el)
      }}
      className={cn(
        'group/heading text-left font-medium text-muted-foreground data-end:text-right',
        index < 0 ? 'table-title-column' : 'relative',
        isDragging && 'opacity-50',
      )}
      data-end={isNumber(col) || undefined}
      aria-sort={onSort && (place < 0 ? 'none' : desc ? 'descending' : 'ascending')}
      {...listeners}
      // A table can sit in a note's block, whose own hold and swipe start here too.
      onTouchStart={(e) => {
        // The dimmed area behind the menu's sheet is no part of the heading, though React bubbles it here.
        if (e.currentTarget.contains(e.target as Node)) listeners?.['onTouchStart']?.(e)
        if (hasMenu) e.stopPropagation()
      }}
      onContextMenu={(e) => {
        if (!hasMenu) return
        stopContextMenu(e)
        // From the menu itself, which React bubbles here.
        if (!e.currentTarget.contains(e.target as Node)) return
        e.preventDefault()
        // On touch it is the hold that lifts the column.
        if (!isTouch) setMenu(true)
      }}
    >
      {isOver && from !== index && (
        <span
          aria-hidden="true"
          data-testid="column-drop-line"
          className={cn(
            'absolute inset-y-0 z-10 w-0.5 bg-ring forced-colors:bg-[Highlight]',
            from < index ? '-end-px' : '-start-px',
          )}
        />
      )}
      {!hasMenu ? (
        <span className="block px-3 py-1.5">{name}</span>
      ) : isTouch ? (
        <Popover open={menuOpen} onOpenChange={setMenu} sheetTitle={col.label}>
          <PopoverTrigger asChild>
            <button type="button" className={headingClass}>
              {name}
            </button>
          </PopoverTrigger>
          {menu}
        </Popover>
      ) : (
        // The arrow of a heading at the right stands before its name, which keeps to the numbers.
        <div className="flex items-center group-data-end/heading:flex-row-reverse">
          {onSort ? (
            <button
              type="button"
              className={headingClass}
              aria-label={
                nth === null
                  ? t('queryResult.sortBy', { column: col.label })
                  : t('queryResult.sortByNth', {
                      column: col.label,
                      place: nth,
                      total: sort.length,
                    })
              }
              onClick={(e) => press(e.shiftKey)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault()
                  press(e.shiftKey)
                }
              }}
            >
              {name}
            </button>
          ) : (
            <span className="flex-1 px-3 py-1.5">{name}</span>
          )}
          <Popover open={menuOpen} onOpenChange={setMenu}>
            <PopoverTrigger asChild>
              <button
                type="button"
                className="me-1 rounded-sm p-0.5 opacity-0 transition-opacity group-data-end/heading:ms-1 group-data-end/heading:me-0 hover:bg-muted focus-ring-visible focus-visible:opacity-100 group-hover/heading:opacity-100 data-[state=open]:opacity-100"
                aria-label={t('queryResult.heading.menu', { column: col.label })}
              >
                <ChevronDown className="size-3" aria-hidden="true" />
              </button>
            </PopoverTrigger>
            {menu}
          </Popover>
        </div>
      )}
    </th>
  )
}

/** The rows of a heading's menu, the sort, a filter, then the column's place, or the form of the filter. */
function HeadingMenu({
  col,
  keys,
  index,
  sort,
  onSort,
  onColumns,
  onFilter,
  neighbour,
  filtering,
  onFiltering,
  close,
}: OneHeadingProps & {
  /** The control of the heading before this one, or else of the one after it. */
  neighbour: () => HTMLElement | null
  /** The form of the filter stands in place of the rows. */
  filtering: boolean
  onFiltering: () => void
  close: () => void
}): React.ReactElement {
  const { t } = useTranslation()
  const place = sortPlace(sort, col.key)
  // A hidden column takes its heading along, so the focus goes to the one beside it.
  const focusNext = useRef<HTMLElement | null>(null)
  const sortBy = (next: SortKey[]) => {
    onSort?.(next)
    close()
  }
  const move = (to: number) => {
    onColumns?.(moved(keys, index, to))
    announce(
      t('queryResult.heading.moved', { column: col.label, place: to + 1, total: keys.length }),
    )
    close()
  }
  const rows = (
    <>
      {onSort && (
        <>
          {[false, true].map((desc) => (
            <PopoverMenuItem
              key={String(desc)}
              checked={place >= 0 && (sort[place]?.desc === true) === desc}
              onClick={() => sortBy(sortDirection(sort, col.key, desc))}
            >
              {desc ? <ArrowDown aria-hidden="true" /> : <ArrowUp aria-hidden="true" />}
              {t(desc ? 'queryResult.heading.sortDescending' : 'queryResult.heading.sortAscending')}
            </PopoverMenuItem>
          ))}
          {place < 0 && sort.length > 0 && (
            <PopoverMenuItem onClick={() => sortBy(pressHeading(sort, col.key, true))}>
              <ListPlus aria-hidden="true" />
              {t('queryResult.heading.sortAlso')}
            </PopoverMenuItem>
          )}
          {place >= 0 && (
            <PopoverMenuItem onClick={() => sortBy(sort.filter((_, i) => i !== place))}>
              <X aria-hidden="true" />
              {t('queryResult.heading.sortRemove')}
            </PopoverMenuItem>
          )}
        </>
      )}
      {onFilter && (
        <PopoverMenuItem onClick={onFiltering}>
          <Filter aria-hidden="true" />
          {t('queryResult.heading.filter')}
        </PopoverMenuItem>
      )}
      {(onSort || onFilter) && onColumns && <Separator className="my-1" />}
      {onColumns && (
        <>
          <PopoverMenuItem disabled={index === 0} onClick={() => move(index - 1)}>
            <ArrowLeft aria-hidden="true" />
            {t('queryResult.heading.moveLeft')}
          </PopoverMenuItem>
          <PopoverMenuItem disabled={index === keys.length - 1} onClick={() => move(index + 1)}>
            <ArrowRight aria-hidden="true" />
            {t('queryResult.heading.moveRight')}
          </PopoverMenuItem>
          <PopoverMenuItem
            onClick={() => {
              focusNext.current = neighbour()
              onColumns(keys.toSpliced(index, 1))
              close()
            }}
          >
            <EyeOff aria-hidden="true" />
            {t('queryResult.heading.hide')}
          </PopoverMenuItem>
        </>
      )}
    </>
  )
  return (
    <MenuPopoverContent
      align="start"
      className={cn(filtering && 'w-72 p-3')}
      aria-label={t('queryResult.heading.menu', { column: col.label })}
      // The keys and presses of a menu are not the note's it stands in.
      onKeyDown={stopRowKeys}
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      onTouchStart={(e) => e.stopPropagation()}
      onCloseAutoFocus={(e) => {
        if (!focusNext.current) return
        e.preventDefault()
        focusNext.current.focus()
        focusNext.current = null
      }}
    >
      {filtering && onFilter ? (
        <ColumnFilterForm
          column={columnKey(col)}
          label={col.label}
          onAdd={(filter) => {
            onFilter(filter)
            close()
          }}
        />
      ) : (
        rows
      )}
    </MenuPopoverContent>
  )
}
