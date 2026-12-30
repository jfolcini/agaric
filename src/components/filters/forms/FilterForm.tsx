/**
 * The parts the forms of *Add filter* are made of: a form with its *Add*
 * button, a list to pick one value from, and a list to tick several in.
 */

import type React from 'react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { PopoverMenuItem } from '@/components/ui/popover-menu-item'

/** A filter's fields and *Add*, or *Save* for one there is already, which Enter in a field presses too, once it is on. */
export function FilterForm({
  canAdd,
  onAdd,
  saves = false,
  children,
  'data-testid': testId,
}: {
  canAdd: boolean
  onAdd: () => void
  saves?: boolean
  children: React.ReactNode
  'data-testid'?: string | undefined
}): React.ReactElement {
  const { t } = useTranslation()
  return (
    <form
      className="flex flex-col gap-2"
      data-testid={testId}
      onSubmit={(e) => {
        e.preventDefault()
        onAdd()
      }}
    >
      {children}
      <Button type="submit" size="sm" className="self-end" disabled={!canAdd}>
        {t(saves ? 'action.save' : 'filters.add')}
      </Button>
    </form>
  )
}

export interface FilterChoice {
  value: string
  label: string
}

/** One of a few values, added when its row is pressed. */
export function ChoiceRows({
  choices,
  onPick,
}: {
  choices: readonly FilterChoice[]
  onPick: (value: string) => void
}): React.ReactElement {
  return (
    <div className="-mx-2">
      {choices.map(({ value, label }) => (
        <PopoverMenuItem key={value} onClick={() => onPick(value)}>
          {label}
        </PopoverMenuItem>
      ))}
    </div>
  )
}

/** A checkbox and its text, on one row. */
export function CheckRow({
  label,
  checked,
  onCheckedChange,
}: {
  label: string
  checked: boolean
  onCheckedChange: (checked: boolean) => void
}): React.ReactElement {
  return (
    <label className="flex items-center gap-2 text-sm">
      <Checkbox
        checked={checked}
        onCheckedChange={(next) => onCheckedChange(next === true)}
        aria-label={label}
      />
      {label}
    </label>
  )
}

/** Several of a few values; with `excludeLabel`, a row that turns them round. */
export function ValuesForm({
  legend,
  choices,
  excludeLabel,
  initial,
  onAdd,
}: {
  legend: string
  choices: readonly FilterChoice[]
  excludeLabel?: string
  initial?: { values: string[]; exclude: boolean } | undefined
  onAdd: (values: string[], exclude: boolean) => void
}): React.ReactElement {
  const [values, setValues] = useState(initial?.values ?? [])
  const [exclude, setExclude] = useState(initial?.exclude ?? false)
  return (
    <FilterForm
      canAdd={values.length > 0}
      onAdd={() => onAdd(values, exclude)}
      saves={initial !== undefined}
    >
      <fieldset className="m-0 flex flex-col gap-1.5 border-0 p-0 coarse:gap-0">
        <legend className="sr-only">{legend}</legend>
        {choices.map(({ value, label }) => (
          <CheckRow
            key={value}
            label={label}
            checked={values.includes(value)}
            onCheckedChange={(on) =>
              setValues((prev) => (on ? [...prev, value] : prev.filter((v) => v !== value)))
            }
          />
        ))}
      </fieldset>
      {excludeLabel !== undefined && (
        <div className="border-t pt-2">
          <CheckRow label={excludeLabel} checked={exclude} onCheckedChange={setExclude} />
        </div>
      )}
    </FilterForm>
  )
}
