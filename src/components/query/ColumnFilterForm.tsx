/** The filter of one column: what to ask, by the kind of its values, and the value. */

import type React from 'react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { priorityLabel } from '@/components/editor/PriorityBadge'
import { CheckRow, FilterForm } from '@/components/filters/forms/FilterForm'
import { PageRefInput } from '@/components/PageBrowser/add-filter/editors'
import { DateField } from '@/components/properties/DateField'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { useSpacePropertyDefs } from '@/hooks/useSpacePropertyDefs'
import type { PropertyDefinition } from '@/lib/bindings'
import {
  type ColumnFilter,
  type ColumnFilterOp,
  type ColumnKind,
  columnKind,
  DATE_WORDS,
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

/** `this-week` is `…date.thisWeek`: an i18n key has no hyphen. */
export const dateWordLabel = (word: string): string =>
  `queryResult.filter.date.${word.replace(/-./g, (hyphen) => hyphen.charAt(1).toUpperCase())}`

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

export function ColumnFilterForm({
  column,
  label,
  onAdd,
}: {
  column: string
  label: string
  onAdd: (filter: ColumnFilter) => void
}): React.ReactElement | null {
  const { t } = useTranslation()
  const defs = useSpacePropertyDefs()
  // Unread, a number would be asked for as text and never match.
  if (!defs) return null
  return (
    <div className="space-y-2">
      <h3 className="text-sm font-medium">{t('queryResult.filter.title', { column: label })}</h3>
      <Form column={column} def={defs.get(column)} onAdd={onAdd} />
    </div>
  )
}

function Form({
  column,
  def,
  onAdd,
}: {
  column: string
  def: PropertyDefinition | undefined
  onAdd: (filter: ColumnFilter) => void
}): React.ReactElement {
  const { t } = useTranslation()
  const kind = columnKind(def)
  const ops = opsOfKind(kind)
  const [op, setOp] = useState<ColumnFilterOp>(ops[0] as ColumnFilterOp)
  const [values, setValues] = useState<string[]>([])
  const asked = complete(kind, op, values)
  return (
    <FilterForm
      canAdd={asked !== null}
      onAdd={() => asked && onAdd({ column, op, values: asked })}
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
          autoFocus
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
      <Values kind={kind} op={op} def={def} values={values} onChange={setValues} />
    </FilterForm>
  )
}

function Values({
  kind,
  op,
  def,
  values,
  onChange,
}: {
  kind: ColumnKind
  op: ColumnFilterOp
  def: PropertyDefinition | undefined
  values: string[]
  onChange: (values: string[]) => void
}): React.ReactElement | null {
  const { t } = useTranslation()
  const count = valueCount(op)
  const [first = '', second = ''] = values
  if (count === 0) return null
  if (count === 'many') {
    const options = selectOptions(def?.options ?? '[]').map(String)
    return (
      <fieldset className="m-0 flex flex-col gap-1.5 border-0 p-0 coarse:gap-0">
        <legend className="sr-only">{t('queryResult.filter.value')}</legend>
        {options.map((option) => (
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
    return (
      <Select value={first} onValueChange={(word) => onChange([word])}>
        <SelectTrigger size="sm" aria-label={t('queryResult.filter.value')}>
          <SelectValue placeholder={t('queryResult.filter.value')} />
        </SelectTrigger>
        <SelectContent>
          {DATE_WORDS.map((word) => (
            <SelectItem key={word} value={word}>
              {t(dateWordLabel(word))}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    )
  }
  const field = (value: string, name: string, onValue: (next: string) => void) =>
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
      {field(second, t('queryResult.filter.to'), (next) => onChange([first, next]))}
    </div>
  )
}
