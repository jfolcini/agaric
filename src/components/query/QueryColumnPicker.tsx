/**
 * QueryColumnPicker — chooses and orders the columns of a results table. Whoever
 * shows the table keeps the choice: a query block in its text, a saved view in
 * its payload, a tag in `tag_table`. Until the user picks, the table derives its
 * columns from the rows.
 */

import { ArrowDown, ArrowUp, Columns3 } from 'lucide-react'
import type React from 'react'
import { useRef } from 'react'
import { useTranslation } from 'react-i18next'

import { columnKey, type TableColumn } from '@/components/query/ColumnHeadings'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { IconButton } from '@/components/ui/icon-button'
import { MenuPopoverContent } from '@/components/ui/menu-popover-content'
import { Popover, PopoverTrigger } from '@/components/ui/popover'
import { cn } from '@/lib/utils'

/** The row up to its arrows ticks its column. */
const NAME_CLASS = 'flex min-w-0 flex-1 items-center gap-1 py-0.5 text-sm'

export interface QueryColumnPickerProps {
  /** The columns shown after Content, in order. */
  columns: TableColumn[]
  /** Every column the user can show: the shown ones and the ones the rows carry. */
  pickable: TableColumn[]
  /** Whether the user chose the columns, rather than the table deriving them. */
  named: boolean
  /** The row that goes back to the table's own columns. */
  automaticLabel?: string
  /** The new ordered property keys, or `null` to derive the columns again. */
  onChange: (keys: string[] | null) => void
}

/** `keys` with `key` after the nearest of them that `order` has before it; last, if `order` lacks it. */
function putBack(keys: readonly string[], key: string, order: readonly string[]): string[] {
  if (!order.includes(key)) return [...keys, key]
  const before = new Set(order.slice(0, order.indexOf(key)))
  return keys.toSpliced(keys.findLastIndex((k) => before.has(k)) + 1, 0, key)
}

export function QueryColumnPicker({
  columns,
  pickable,
  named,
  automaticLabel,
  onChange,
}: QueryColumnPickerProps): React.ReactElement {
  const { t } = useTranslation()
  const shown = columns.map(columnKey)
  const hidden = pickable.filter((col) => !shown.includes(columnKey(col)))
  // The columns in order with the ones hidden here among them, so that one shown again follows the one it did.
  const order = useRef<string[]>([])
  const hide = (key: string) => {
    const gone = order.current.filter((k) => !shown.includes(k))
    order.current = gone.reduce((keys, k) => putBack(keys, k, order.current), shown)
    onChange(shown.filter((k) => k !== key))
  }
  const move = (index: number, by: -1 | 1) => {
    const next = [...shown]
    const [key] = next.splice(index, 1)
    next.splice(index + by, 0, key as string)
    onChange(next)
  }
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className="shrink-0 px-1.5"
          aria-label={t('queryResult.columns.trigger')}
          onClick={(e) => e.stopPropagation()}
        >
          <Columns3 />
        </Button>
      </PopoverTrigger>
      <MenuPopoverContent align="end" aria-label={t('queryResult.columns.trigger')}>
        <ul className="space-y-0.5">
          {columns.map((col, index) => (
            <li key={col.key} className="flex items-center gap-1 px-2">
              <label className={NAME_CLASS}>
                <Checkbox
                  checked
                  aria-label={col.label}
                  onCheckedChange={() => hide(columnKey(col))}
                />
                <span className="truncate">{col.label}</span>
              </label>
              <IconButton
                variant="ghost"
                size="icon-xs"
                tooltip={t('queryResult.columns.moveUp', { column: col.label })}
                ariaLabel={t('queryResult.columns.moveUp', { column: col.label })}
                disabled={index === 0}
                onClick={() => move(index, -1)}
              >
                <ArrowUp />
              </IconButton>
              <IconButton
                variant="ghost"
                size="icon-xs"
                tooltip={t('queryResult.columns.moveDown', { column: col.label })}
                ariaLabel={t('queryResult.columns.moveDown', { column: col.label })}
                disabled={index === columns.length - 1}
                onClick={() => move(index, 1)}
              >
                <ArrowDown />
              </IconButton>
            </li>
          ))}
          {hidden.map((col) => (
            <li key={col.key} className="flex items-center gap-1 px-2">
              <label className={cn(NAME_CLASS, 'text-muted-foreground')}>
                <Checkbox
                  checked={false}
                  aria-label={col.label}
                  onCheckedChange={() => onChange(putBack(shown, columnKey(col), order.current))}
                />
                <span className="truncate">{col.label}</span>
              </label>
            </li>
          ))}
        </ul>
        {named && (
          <Button
            variant="ghost"
            size="sm"
            className="mt-1 w-full justify-start"
            onClick={() => onChange(null)}
          >
            {automaticLabel ?? t('queryResult.columns.automatic')}
          </Button>
        )}
      </MenuPopoverContent>
    </Popover>
  )
}
