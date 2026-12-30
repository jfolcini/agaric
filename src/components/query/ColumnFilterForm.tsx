/** The filter of one column: what to ask, by the kind of its values, and the value. */

import type React from 'react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { priorityLabel } from '@/components/editor/PriorityBadge'
import { CheckRow, FilterForm } from '@/components/filters/forms/FilterForm'
import { DateWordSelect, PageRefInput } from '@/components/PageBrowser/add-filter/editors'
import { DateField } from '@/components/properties/DateField'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { useIsTouch } from '@/hooks/useIsTouch'
import { useSpacePropertyDefs } from '@/hooks/useSpacePropertyDefs'
import type { PropertyDefinition } from '@/lib/bindings'
import {
  type ColumnFilter,
  type ColumnFilterOp,
  type ColumnKind,
  columnKind,
  opsOfKind,
  pageOfValue,
  pageValue,
  valueCount,
} from '@/lib/column-filter'
import { selectOptions } from '@/lib/property-fit'
import { readNumber } from '@/lib/property-save-utils'

export const OP_LABELS: Readonly<Record<ColumnFilterOp, string>> = {
  contains: 'queryResult.filter.op.contains',
  is: 'queryResult.filter.op.is',
  starts: 'queryResult.filter.op.starts',
  eq: '=',
  ne: '≠',
  lt: '<',
  lte: '≤',
  gt: '>',
  gte: '≥',
  between: 'queryResult.filter.op.between',
  on: 'queryResult.filter.op.on',
  before: 'queryResult.filter.op.before',
  after: 'queryResult.filter.op.after',
  during: 'queryResult.filter.op.between',
  within: 'queryResult.filter.op.within',
  any: 'queryResult.filter.op.any',
  none: 'queryResult.filter.op.none',
  checked: 'queryResult.filter.op.checked',
  unchecked: 'queryResult.filter.op.unchecked',
  page: 'queryResult.filter.op.is',
  'not-page': 'queryResult.filter.op.isNot',
  set: 'queryResult.filter.op.set',
  empty: 'queryResult.filter.op.empty',
}

/** The values as they are asked for: complete, a range from its lower end; `null` while they are not. */
function complete(kind: ColumnKind, op: ColumnFilterOp, values: string[]): string[] | null {
  const count = valueCount(op)
  if (count === 'many') return values.length > 0 ? values : null
  const given = Array.from({ length: count }, (_, i) => {
    const value = values[i]?.trim() ?? ''
    return kind === 'number' ? String(readNumber(value) ?? '') : value
  })
  if (given.includes('')) return null
  if (count !== 2) return given
  const [from = '', to = ''] = given
  const reversed = op === 'between' ? Number(from) > Number(to) : from > to
  return reversed ? [to, from] : given
}

const optionsOf = (def: PropertyDefinition | undefined): string[] =>
  selectOptions(def?.options ?? '[]').map(String)

export function ColumnFilterForm({
  column,
  label,
  initial,
  onAdd,
}: {
  column: string
  label: string
  /** The filter to change; none to add one. */
  initial?: ColumnFilter
  onAdd: (filter: ColumnFilter) => void
}): React.ReactElement | null {
  const { t } = useTranslation()
  const defs = useSpacePropertyDefs()
  // Unread, a number would be asked for as text and never match.
  if (!defs) return null
  return (
    <div className="space-y-2">
      <h3 className="text-sm font-medium">{t('queryResult.filter.title', { column: label })}</h3>
      <Form column={column} def={defs.get(column)} initial={initial} onAdd={onAdd} />
    </div>
  )
}

function Form({
  column,
  def,
  initial,
  onAdd,
}: {
  column: string
  def: PropertyDefinition | undefined
  initial: ColumnFilter | undefined
  onAdd: (filter: ColumnFilter) => void
}): React.ReactElement {
  const { t } = useTranslation()
  const kind = columnKind(def)
  const ops = opsOfKind(kind)
  // One written before the property's type changed asks what this type cannot.
  const kept = initial && ops.includes(initial.op) ? initial : undefined
  const [op, setOp] = useState<ColumnFilterOp>(kept?.op ?? (ops[0] as ColumnFilterOp))
  const [values, setValues] = useState<string[]>(() => {
    const written = kept?.values ?? []
    // An option taken off the property since has no box to untick.
    return kind === 'options' ? written.filter((v) => optionsOf(def).includes(v)) : written
  })
  // A field to type in is what the form is opened for. By touch the keyboard would cover it.
  const typesValue = !useIsTouch() && (kind === 'text' || kind === 'number') && valueCount(op) !== 0
  const asked = complete(kind, op, values)
  return (
    <FilterForm
      canAdd={asked !== null}
      onAdd={() => asked && onAdd({ column, op, values: asked })}
      saves={initial !== undefined}
      data-testid="column-filter-form"
    >
      <Select
        value={op}
        onValueChange={(next) => {
          // A word is no day, and a day no word.
          if (next === 'within' || op === 'within') setValues([])
          setOp(next as ColumnFilterOp)
        }}
      >
        <SelectTrigger
          size="sm"
          aria-label={t('queryResult.filter.opLabel')}
          // oxlint-disable-next-line jsx-a11y/no-autofocus -- it takes the place of the menu row that had the focus
          autoFocus={!typesValue}
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {ops.map((one) => (
            <SelectItem key={one} value={one}>
              {t(OP_LABELS[one])}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Values
        kind={kind}
        op={op}
        def={def}
        values={values}
        onChange={setValues}
        // oxlint-disable-next-line jsx-a11y/no-autofocus -- a condition with nothing to choose opens on its value
        autoFocus={typesValue}
      />
    </FilterForm>
  )
}

function Values({
  kind,
  op,
  def,
  values,
  onChange,
  autoFocus,
}: {
  kind: ColumnKind
  op: ColumnFilterOp
  def: PropertyDefinition | undefined
  values: string[]
  onChange: (values: string[]) => void
  /** The first field to type in takes the focus. */
  autoFocus: boolean
}): React.ReactElement | null {
  const { t } = useTranslation()
  const count = valueCount(op)
  const [first = '', second = ''] = values
  if (count === 0) return null
  if (count === 'many') {
    return (
      <fieldset className="m-0 flex flex-col gap-1.5 border-0 p-0 coarse:gap-0">
        <legend className="sr-only">{t('queryResult.filter.value')}</legend>
        {optionsOf(def).map((option) => (
          <CheckRow
            key={option}
            label={def?.key === 'priority' ? priorityLabel(option) : option}
            checked={values.includes(option)}
            onCheckedChange={(on) =>
              onChange(on ? [...values, option] : values.filter((v) => v !== option))
            }
          />
        ))}
      </fieldset>
    )
  }
  if (kind === 'page') {
    return <PageRefInput value={pageOfValue(first)} onChange={(id) => onChange([pageValue(id)])} />
  }
  if (op === 'within') {
    return <DateWordSelect value={first} onChange={(word) => onChange([word])} />
  }
  const field = (value: string, name: string, onValue: (next: string) => void, focus = autoFocus) =>
    kind === 'date' ? (
      <DateField inSheet value={value} onPick={onValue} ariaLabel={name} />
    ) : (
      <Input
        size="sm"
        type="text"
        inputMode={kind === 'number' ? 'decimal' : undefined}
        value={value}
        onChange={(e) => onValue(e.target.value)}
        {...(count === 1 && { placeholder: name })}
        aria-label={name}
        // oxlint-disable-next-line jsx-a11y/no-autofocus -- it takes the place of the menu row that had the focus
        autoFocus={focus}
      />
    )
  if (count === 1) return field(first, t('queryResult.filter.value'), (next) => onChange([next]))
  return (
    <div className="grid grid-cols-2 gap-x-2 gap-y-1">
      {(['from', 'to'] as const).map((end) => (
        // The fields carry the same words as their names.
        <span key={end} aria-hidden="true" className="text-xs text-muted-foreground">
          {t(`queryResult.filter.${end}`)}
        </span>
      ))}
      {field(first, t('queryResult.filter.from'), (next) => onChange([next, second]))}
      {field(second, t('queryResult.filter.to'), (next) => onChange([first, next]), false)}
    </div>
  )
}
