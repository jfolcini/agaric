/** FilterValueSelect — one value of a filter's fixed set, in Search's forms. */

import type React from 'react'

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'

export interface FilterValueOption {
  /** The emitted value (e.g. `TODO`, `1`, `none`). */
  value: string
  /** The visible row label. Defaults to `value` when omitted. */
  label?: React.ReactNode
}

export interface FilterValueSelectProps {
  options: readonly FilterValueOption[]
  value: string
  onValueChange: (value: string) => void
  /** Accessible label for the trigger. */
  ariaLabel: string
}

export function FilterValueSelect({
  options,
  value,
  onValueChange,
  ariaLabel,
}: FilterValueSelectProps): React.ReactElement {
  return (
    <Select value={value} onValueChange={onValueChange}>
      <SelectTrigger size="sm" aria-label={ariaLabel}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map((opt) => (
          <SelectItem key={opt.value} value={opt.value}>
            {opt.label ?? opt.value}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
