/**
 * PropertyForm — a property, a comparison, and a value of the property's own
 * type: a number box, a date field, the page picker, its choices, or a text box.
 */

import type { TFunction } from 'i18next'
import type React from 'react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { priorityLabel } from '@/components/editor/PriorityBadge'
import { type FilterChoice, FilterForm } from '@/components/filters/forms/FilterForm'
import { PropertyKeySelect } from '@/components/filters/forms/PropertyKeySelect'
import { PageRefInput } from '@/components/PageBrowser/add-filter/editors'
import {
  ALL_PROPERTY_OPS,
  type PropertyOpKind,
  propertyOpsForValueType,
  propertyValueKindForType,
  type PropertyValueKind,
  type ValueBearingOpKind,
  VALUE_BEARING_OPS,
} from '@/components/PageBrowser/add-filter/vocab'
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
import type { PropertyDefinition, PropertyPredicate, PropertyValue } from '@/lib/bindings'
import { selectOptions } from '@/lib/property-fit'

/** What the form can say: every predicate but a range, which is typed. */
export type FormPredicate = Exclude<PropertyPredicate, { type: 'Between' }>

/** The predicate the fields say, or `null` while they are not complete. */
function buildPredicate(
  op: PropertyOpKind,
  kind: PropertyValueKind,
  text: string,
): FormPredicate | null {
  if (!VALUE_BEARING_OPS.has(op)) return { type: op as 'Exists' | 'NotExists' }
  if (text === '') return null
  const value: PropertyValue =
    kind === 'Num' ? { type: kind, value: Number(text) } : { type: kind, value: text }
  return { type: op as ValueBearingOpKind, value }
}

/** A filter's value in the field of its property's type; a property with choices, or a yes or no, lists them. */
export function PropertyValueField({
  def,
  picks = true,
  value,
  onChange,
  id,
}: {
  def: PropertyDefinition | undefined
  /** Whether the comparison takes a whole value, which can be picked, and not a part of one. */
  picks?: boolean
  value: string
  onChange: (value: string) => void
  id?: string
}): React.ReactElement {
  const { t } = useTranslation()
  const name = t('pageBrowser.filter.propertyValuePlaceholder')
  const kind = propertyValueKindForType(def?.value_type)
  const choices = picks && def ? valueChoices(def, value, t) : []
  if (kind === 'Ref') return <PageRefInput value={value} onChange={onChange} />
  if (kind === 'Date') return <DateField inSheet value={value} onPick={onChange} ariaLabel={name} />
  if (choices.length > 0) {
    return (
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger id={id} size="sm" aria-label={name}>
          <SelectValue placeholder={name} />
        </SelectTrigger>
        <SelectContent>
          {choices.map((choice) => (
            <SelectItem key={choice.value} value={choice.value}>
              {choice.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    )
  }
  return (
    <Input
      id={id}
      size="sm"
      type={kind === 'Num' ? 'number' : 'text'}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={name}
      aria-label={name}
    />
  )
}

/** What a value can be, `value` too when it is no longer one of them; none for a type with no fixed choices. */
function valueChoices(def: PropertyDefinition, value: string, t: TFunction): FilterChoice[] {
  if (def.value_type === 'boolean') {
    return [
      { value: 'true', label: t('property.booleanTrue') },
      { value: 'false', label: t('property.booleanFalse') },
    ]
  }
  if (def.value_type !== 'select') return []
  const options = selectOptions(def.options ?? '[]').map(String)
  return [...new Set(value === '' ? options : [...options, value])].map((option) => ({
    value: option,
    label: def.key === 'priority' ? priorityLabel(option) : option,
  }))
}

const anyOp = (): boolean => true

export function PropertyForm({
  offersOp = anyOp,
  initial,
  onAdd,
}: {
  /** Leaves out the comparisons the surface cannot make. */
  offersOp?: (op: PropertyOpKind, kind: PropertyValueKind) => boolean
  initial?: { key: string; predicate: FormPredicate } | undefined
  onAdd: (key: string, predicate: FormPredicate) => void
}): React.ReactElement {
  const { t } = useTranslation()
  const defs = useSpacePropertyDefs()
  const [key, setKey] = useState(initial?.key ?? '')
  const [pickedOp, setPickedOp] = useState<PropertyOpKind>(initial?.predicate.type ?? 'Eq')
  const [typed, setTyped] = useState<{ text: string; kind: PropertyValueKind }>(() =>
    initial && 'value' in initial.predicate
      ? { text: String(initial.predicate.value.value), kind: initial.predicate.value.type }
      : { text: '', kind: 'Text' },
  )

  // The type decides the comparisons and the field. A value of another type
  // compares a column this one leaves NULL, and never matches.
  const valueType = defs?.get(key)?.value_type
  const kind = propertyValueKindForType(valueType)
  const offered = propertyOpsForValueType(valueType)
  const ops = ALL_PROPERTY_OPS.filter(
    (op) =>
      (offered.includes(op) && offersOp(op.value, kind)) ||
      // One written as text can ask what is not offered, as a yes/no for its value.
      (initial?.key === key && initial.predicate.type === op.value),
  )
  // Derived, not reset in an effect: what was picked for one property is never
  // applied to another that does not have it.
  const op = ops.some((o) => o.value === pickedOp) ? pickedOp : (ops[0]?.value ?? 'Exists')
  const text = typed.kind === kind ? typed.text : ''
  const setText = (next: string): void => setTyped({ text: next, kind })
  // Spaces around a value that was written in quotes are part of it.
  const written =
    initial && 'value' in initial.predicate ? String(initial.predicate.value.value) : ''
  const value = text === written ? text : text.trim()
  const predicate = key === '' ? null : buildPredicate(op, kind, value)

  return (
    <FilterForm
      canAdd={predicate !== null}
      onAdd={() => predicate && onAdd(key, predicate)}
      saves={initial !== undefined}
      data-testid="property-filter-form"
    >
      <PropertyKeySelect
        value={key}
        onChange={setKey}
        aria-label={t('pageBrowser.filter.propertyKeyPlaceholder')}
      />
      <Select value={op} onValueChange={(next) => setPickedOp(next as PropertyOpKind)}>
        <SelectTrigger size="sm" aria-label={t('pageBrowser.filter.propertyOpLabel')}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {ops.map((o) => (
            <SelectItem key={o.value} value={o.value}>
              {t(o.labelKey)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {VALUE_BEARING_OPS.has(op) && (
        <PropertyValueField
          def={defs?.get(key)}
          picks={op === 'Eq' || op === 'Ne'}
          value={text}
          onChange={setText}
        />
      )}
    </FilterForm>
  )
}
