/** TextForm — a filter that is one piece of text. */

import type React from 'react'
import { useState } from 'react'

import { FilterForm } from '@/components/filters/forms/FilterForm'
import { Input } from '@/components/ui/input'

export function TextForm({
  label,
  placeholder,
  onAdd,
}: {
  label: string
  placeholder: string
  onAdd: (text: string) => void
}): React.ReactElement {
  const [text, setText] = useState('')
  const trimmed = text.trim()
  return (
    <FilterForm canAdd={trimmed !== ''} onAdd={() => onAdd(trimmed)}>
      <Input
        size="sm"
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder={placeholder}
        aria-label={label}
        // oxlint-disable-next-line jsx-a11y/no-autofocus -- the form opens on a press, and this field is what it asks for
        autoFocus
      />
    </FilterForm>
  )
}
