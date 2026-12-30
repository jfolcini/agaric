/**
 * One editable cell of a query table: a button showing the value that
 * opens the Properties table's editor for the key's type. Committing
 * is one write of that block, with the board's Undo toast (`recordBlockWrite`);
 * Escape closes the editor and writes nothing. A page shows by its title. A key
 * that holds several values shows its items and opens the list editor, each
 * added or removed item one write of the whole list.
 *
 * Opening moves nothing in the table: a field lies over the cell, which keeps
 * its value underneath for its size, and an editor larger than a cell (a date,
 * with or without a time, a list) is a popover.
 */

import type React from 'react'
import { Suspense, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { EditorSlot, listDefinition } from '@/components/properties/PropertyRowEditor'
import { ListEditor } from '@/components/properties/PropertyRowEditor/ListEditor'
import { readCurrentValue } from '@/components/properties/PropertyRowEditor/shared'
import { usePropertyRowEditor } from '@/components/properties/PropertyRowEditor/usePropertyRowEditor'
import { useRefTitles } from '@/components/properties/useRefTitle'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { recordBlockWrite, writeBlockValue } from '@/hooks/block-value-write'
import {
  delegatedMiddleClickProps,
  modifiedClickProps,
  useOpenInBackgroundTab,
} from '@/hooks/useOpenInBackgroundTab'
import { usePropertySave } from '@/hooks/usePropertySave'
import { useOpenInSidePane } from '@/hooks/useSidePane'
import type { BlockRow, PropertyDefinition, PropertyRow } from '@/lib/bindings'
import { lazyPart } from '@/lib/lazy-with-preload'
import { openUrl } from '@/lib/open-url'
import { isUnfit, valueForm } from '@/lib/property-fit'
import { leaveUnsavedField } from '@/lib/unsaved-field'
import { isLinkablePropertyUrl } from '@/lib/url-validation'
import { cn } from '@/lib/utils'

// Lazy: react-day-picker loads when a date cell first opens, not with every query table.
const DateEditor = lazyPart(() =>
  import('@/components/common/DateEditor').then((m) => ({ default: m.DateEditor })),
)

/**
 * A value keeps its column wide enough for it, so a date stays on one line
 * beside a long text, up to the width at which a long value wraps instead.
 */
export const QUERY_VALUE_CLASS = 'block w-max min-w-full max-w-[300px] tabular-nums'

/** A control that takes a press anywhere in its cell (`relative` on the `td`). */
export const QUERY_CELL_PRESS_CLASS = "before:absolute before:inset-0 before:content-['']"

/**
 * An editor laid over its cell (`relative` on the `td`): the control takes the
 * cell's box and the value's place in it, and its ring stays inside, where the
 * table's scroll box cannot clip it.
 */
const IN_CELL_CLASS = cn(
  'absolute inset-0 flex items-center bg-background',
  '[&>:is(input,button)]:h-full [&>:is(input,button)]:rounded-none [&>:is(input,button)]:px-[11px]',
  '[&>:is(input,button)]:text-[length:inherit] [&>:is(input,button)]:shadow-none',
  '[&>:is(input,button)]:focus-visible:-outline-offset-3',
  '[&>button]:overflow-hidden [&>button>svg]:hidden',
  '[&>div]:px-3',
)

export interface QueryTableCellProps {
  block: BlockRow
  /** The column's header, which names the cell and its toast. */
  label: string
  /** The cell's value as the block holds it; every slot null when it holds none. */
  prop: PropertyRow
  def: PropertyDefinition | undefined
  /** The value as the table shows it; empty when the block holds none. */
  display: string
  /** Told when the cell's editor opens and when it is gone. Stable. */
  onEditing?: ((editing: boolean) => void) | undefined
}

function CellEditor({
  block,
  label,
  prop,
  def,
  listDef,
  inCell,
  isDate,
  onClose,
}: Omit<QueryTableCellProps, 'display' | 'onEditing'> & {
  /** The definition its list editor works under, or `null` for one value. */
  listDef: PropertyDefinition | null
  /** Laid over the cell, not in a popover, which closes itself. */
  inCell: boolean
  isDate: boolean
  onClose: (restoreFocus: boolean) => void
}): React.ReactElement {
  const { t } = useTranslation()
  const wrapperRef = useRef<HTMLDivElement>(null)
  /** Closed by Enter or Escape: the blur that follows writes nothing. */
  const settled = useRef(false)
  const done = t('queryResult.cell.updated', { column: label })
  const valueLabel = t('pageProperty.valueLabel', { key: label })
  const current = readCurrentValue(prop)
  const { handleSave, handleDelete } = usePropertySave({
    blockId: block.id,
    // No `setProperties`: the row is read again by the refetch a write starts.
    logTag: 'QueryTableCell',
    onWritten: (refs) => recordBlockWrite(block, refs, done),
  })

  const commit = (value: string): void => {
    if (settled.current) return
    // Going from a date to its time writes the date and leaves the popover open.
    if (inCell) onClose(true)
    if (value === current) return
    if (prop.key === 'todo_state') {
      // `set_todo_state` stamps and recurs; `set_property` is for the other keys.
      void writeBlockValue(block, value === '' ? {} : { value }, {
        done,
        failed: t('property.saveFailed'),
      })
    } else if (value === '') {
      void handleDelete(prop.key)
    } else {
      void handleSave(prop.key, value, def?.value_type ?? 'text')
    }
  }

  const bag = usePropertyRowEditor({
    blockId: block.id,
    prop,
    def,
    onSave: commit,
    onRefSaved: (refs) => recordBlockWrite(block, refs, done),
  })
  const { valueType } = bag
  const { open: pickerOpen, handleOpen: openPicker } = bag.refPicker
  const multiple = listDef !== null

  // A ref's picker loads its pages and opens; a select opens by itself; the
  // date editor places its own focus; the other controls take the focus the
  // cell's button had, a list's its add control, which follows its items'
  // remove buttons.
  useEffect(() => {
    if (multiple) {
      ;[...(wrapperRef.current?.querySelectorAll<HTMLElement>('input, button') ?? [])]
        .at(-1)
        ?.focus()
    } else if (valueType === 'ref') openPicker()
    else if (valueType !== 'select' && !isDate) {
      wrapperRef.current?.querySelector<HTMLElement>('input, button')?.focus()
    }
  }, [valueType, multiple, isDate, openPicker])

  // The picker closing, on a pick or a dismissal, closes the cell with it; a
  // list stays open for its next page.
  const pickerWasOpen = useRef(false)
  useEffect(() => {
    if (multiple) return
    if (pickerOpen) pickerWasOpen.current = true
    else if (pickerWasOpen.current) onClose(true)
  }, [multiple, pickerOpen, onClose])

  return (
    /* oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- the keys and the blur bubble up from the editor's own control; the wrapper takes no focus itself */
    <div
      ref={wrapperRef}
      className={inCell ? IN_CELL_CLASS : undefined}
      onKeyDown={(e) => {
        // Enter commits a field, by blurring it, or picks a select's option,
        // which hands the focus back to the cell's button; unprevented, the same
        // key press would then press that button and open the cell again.
        if (e.key === 'Enter' && !(e.target instanceof HTMLButtonElement)) e.preventDefault()
        if (e.key === 'Escape') e.stopPropagation()
        // Escape closes the editor; Enter in the time of a date with a time, which
        // has written it by now, closes that one. A list stays open for its next
        // item, a date for text that reads as none, and a button takes its press.
        else if (
          e.key !== 'Enter' ||
          inCell ||
          multiple ||
          isDate ||
          e.target instanceof HTMLButtonElement
        )
          return
        // From a list's page picker or options, Escape closes those alone.
        if (!inCell && !(e.target instanceof Node && e.currentTarget.contains(e.target))) return
        settled.current = true
        onClose(true)
      }}
      onBlur={(e) => {
        if (!inCell) return
        // A text field left behind closes the cell. A picker's own field lives
        // in a portal, outside this element, and leaving it is the picker's affair.
        const isInside = (node: EventTarget | null): boolean =>
          node instanceof Node && e.currentTarget.contains(node)
        if (
          e.target instanceof HTMLInputElement &&
          isInside(e.target) &&
          !isInside(e.relatedTarget)
        ) {
          onClose(e.relatedTarget === null)
        }
      }}
    >
      {listDef ? (
        <ListEditor
          blockId={block.id}
          prop={prop}
          def={listDef}
          refPicker={bag.refPicker}
          ariaLabel={valueLabel}
          onWritten={(refs) => recordBlockWrite(block, refs, done)}
        />
      ) : isDate ? (
        <DateEditor
          value={current}
          onPick={(day) => {
            commit(day)
            onClose(true)
          }}
          onClear={
            current === ''
              ? undefined
              : () => {
                  commit('')
                  onClose(true)
                }
          }
        />
      ) : (
        <EditorSlot
          bag={bag}
          prop={prop}
          onSave={commit}
          valueLabel={valueLabel}
          unfit={isUnfit(prop.key, valueForm(prop), prop.value_text, def)}
          onSelectClose={() => onClose(true)}
        />
      )}
    </div>
  )
}

/**
 * What a middle or a Ctrl/Cmd+click on the cell follows, and a Shift+click for
 * a page, as on a link: the web address or the one page it holds. A plain click edits.
 */
function useFollowClicks(address: string | null, page: { id: string; title: string } | null) {
  const openInTab = useOpenInBackgroundTab()
  const openInPane = useOpenInSidePane()
  const follow = page
    ? openInTab && (() => openInTab(page.id, page.title))
    : address === null
      ? undefined
      : () => void openUrl(address)
  const modified = modifiedClickProps(
    follow,
    page && openInPane ? () => openInPane(page.id, page.title) : undefined,
  )
  const middle = delegatedMiddleClickProps(() => follow)
  return {
    ...modified,
    ...middle,
    onMouseDown: (e: React.MouseEvent) => {
      modified.onMouseDown(e)
      middle.onMouseDown?.(e)
    },
  }
}

export function QueryTableCell(props: QueryTableCellProps): React.ReactElement {
  const { label, prop, def, onEditing } = props
  const { t } = useTranslation()
  const refItems =
    def?.value_type === 'ref'
      ? (prop.value_list ?? (prop.value_ref ? [prop.value_ref] : [])).map(String)
      : []
  const titles = useRefTitles(refItems)
  const display = refItems.length > 0 ? titles : props.display
  const shown = display || '—'
  const [open, setOpen] = useState(false)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const refocus = useRef(false)
  const listDef = listDefinition(prop, def)
  const isDate = listDef === null && def?.value_type === 'date'
  const inCell = listDef === null && !isDate && def?.value_type !== 'datetime'

  const [page] = refItems
  const followClicks = useFollowClicks(
    listDef === null && isLinkablePropertyUrl(display) ? display : null,
    listDef === null && page !== undefined ? { id: page, title: display } : null,
  )

  useEffect(() => {
    if (open || !refocus.current) return
    refocus.current = false
    buttonRef.current?.focus()
  }, [open])

  useEffect(() => {
    if (!open) return
    onEditing?.(true)
    return () => onEditing?.(false)
  }, [open, onEditing])

  const editor = (
    <CellEditor
      {...props}
      listDef={listDef}
      inCell={inCell}
      isDate={isDate}
      onClose={(restoreFocus) => {
        refocus.current = restoreFocus
        setOpen(false)
      }}
    />
  )
  if (open && inCell) {
    return (
      <>
        <span aria-hidden="true" className={cn('invisible', QUERY_VALUE_CLASS)}>
          {shown}
        </span>
        {editor}
      </>
    )
  }
  const button = (
    <button
      ref={buttonRef}
      type="button"
      className={cn(
        'rounded-sm text-left text-muted-foreground focus-ring-visible',
        QUERY_CELL_PRESS_CLASS,
        QUERY_VALUE_CLASS,
      )}
      aria-label={
        display === ''
          ? t('queryResult.cell.set', { column: label })
          : t('queryResult.cell.edit', { column: label, value: display })
      }
      onClick={() => setOpen(true)}
      {...followClicks}
    >
      {shown}
    </button>
  )
  if (inCell) return button
  return (
    <Popover open={open} onOpenChange={setOpen} sheetTitle={label}>
      <PopoverTrigger asChild>{button}</PopoverTrigger>
      {/* Outside the content so the popover's shell and the editor appear together. */}
      <Suspense fallback={null}>
        <PopoverContent
          align="start"
          className={isDate ? 'w-auto' : undefined}
          aria-label={label}
          onPointerDownOutside={leaveUnsavedField}
        >
          {editor}
        </PopoverContent>
      </Suspense>
    </Popover>
  )
}
