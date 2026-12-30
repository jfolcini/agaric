/** What the headings of a table filter by, as chips above it: each can be changed and removed. */

import type { TFunction } from 'i18next'
import type React from 'react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { priorityLabel } from '@/components/editor/PriorityBadge'
import { ColumnFilterForm, OP_LABELS } from '@/components/query/ColumnFilterForm'
import { namedColumn } from '@/components/query/use-query-table-columns'
import { FilterPill } from '@/components/ui/filter-pill'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import {
  changeColumnFilter,
  type ColumnFilter,
  dateWordLabel,
  filterWord,
  namesPage,
  pageOfValue,
} from '@/lib/column-filter'
import { displayPageTitle, formatCompactDate } from '@/lib/date-utils'
import { isIsoDate } from '@/lib/search-query/is-iso-date'
import { cn } from '@/lib/utils'
import { useResolveStore } from '@/stores/resolve'

function valuesText({ column, op, values }: ColumnFilter, t: TFunction): string {
  if (op === 'within') return values.map((word) => t(dateWordLabel(word))).join()
  const shown = values.map((value) =>
    column === 'priority'
      ? priorityLabel(value)
      : (op === 'on' || op === 'before' || op === 'after' || op === 'during') && isIsoDate(value)
        ? formatCompactDate(value)
        : value,
  )
  if (op === 'between' || op === 'during') {
    return t('queryResult.filter.range', { from: shown[0], to: shown[1] })
  }
  return shown.join(', ')
}

/** A filter in words, as its chip says it: `Rating ≥ 4`. */
export function columnFilterText(
  filter: ColumnFilter,
  t: TFunction,
  resolveTitle: (id: string) => string,
): string {
  const value = namesPage(filter)
    ? displayPageTitle(resolveTitle(pageOfValue(filter.values[0] ?? '')))
    : valuesText(filter, t)
  return [namedColumn(filter.column, t).label, t(OP_LABELS[filter.op]), value]
    .filter((part) => part !== '')
    .join(' ')
}

/** A press opens the form that made it, filled in. */
function Chip({
  filter,
  autoFocus,
  onChange,
  onRemove,
}: {
  filter: ColumnFilter
  /** It has just been changed, which made it another chip. */
  autoFocus: boolean
  onChange: (filter: ColumnFilter) => void
  onRemove: () => void
}): React.ReactElement {
  const { t } = useTranslation()
  const summary = useResolveStore((s) => columnFilterText(filter, t, s.resolveTitle))
  const [open, setOpen] = useState(false)
  return (
    <Popover open={open} onOpenChange={setOpen} sheetTitle={summary}>
      <PopoverTrigger asChild>
        <FilterPill
          label={summary}
          onRemove={onRemove}
          // oxlint-disable-next-line jsx-a11y/no-autofocus -- it takes the place of the chip whose form had the focus
          autoFocus={autoFocus}
          removeAriaLabel={t('filter.remove', { summary })}
          groupAriaLabel={t('filter.group', { summary })}
          // The table's first heading, for the row of chips may go with the last of them.
          onFocusLost={(pill) => {
            const table = pill.closest('[data-filtered-table]')
            // With no row matched there is no heading either: the query's own header.
            const next =
              table?.querySelector<HTMLElement>('th button') ??
              table?.parentElement?.querySelector<HTMLElement>('button')
            next?.focus()
          }}
        />
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-72 p-3"
        aria-label={summary}
        // The keys and presses of the form are not the note's it stands in.
        onKeyDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
        onPointerDown={(e) => e.stopPropagation()}
        onTouchStart={(e) => e.stopPropagation()}
      >
        <ColumnFilterForm
          column={filter.column}
          label={namedColumn(filter.column, t).label}
          initial={filter}
          onAdd={(next) => {
            setOpen(false)
            onChange(next)
          }}
        />
      </PopoverContent>
    </Popover>
  )
}

/** The chips of `filters`, inside the `data-filtered-table` element that holds their table. */
export function ColumnFilterChips({
  filters,
  onChange,
  className,
}: {
  filters: readonly ColumnFilter[]
  onChange: (filters: ColumnFilter[]) => void
  className?: string
}): React.ReactElement | null {
  const { t } = useTranslation()
  const [changed, setChanged] = useState<string | null>(null)
  if (filters.length === 0) return null
  return (
    <fieldset
      aria-label={t('queryResult.filter.applied')}
      className={cn('m-0 flex min-w-0 flex-wrap items-center gap-1.5 border-0 p-0', className)}
    >
      {filters.map((filter, index) => (
        <Chip
          key={filterWord([filter])}
          filter={filter}
          // oxlint-disable-next-line jsx-a11y/no-autofocus -- the changed filter is a new chip in the place of the one that had the focus
          autoFocus={filterWord([filter]) === changed}
          onChange={(next) => {
            setChanged(filterWord([next]))
            onChange(changeColumnFilter(filters, index, next))
          }}
          onRemove={() => onChange(filters.filter((_, i) => i !== index))}
        />
      ))}
    </fieldset>
  )
}
