/** The caret goes to the field of a property row: one just added, or the one a panel opens for. */

import { type RefObject, useEffect, useRef } from 'react'

/**
 * Put the caret in the row's field, over what it holds. A list's items are
 * pills, each with a button that removes it: its field is the one that adds an
 * item.
 */
export function focusRow(row: HTMLElement | null): void {
  const control = [...(row?.querySelectorAll<HTMLElement>('input, button') ?? [])].find(
    (el) => el.closest('[data-slot="filter-pill"]') === null,
  )
  control?.focus()
  if (control instanceof HTMLInputElement) control.select()
}

/**
 * Focuses the row of a key, a `data-property-row` in `rowsRef`, once it is
 * there. In an effect, after the picker that added it has closed: a phone's is
 * a sheet, which holds the focus until then.
 */
export function useFocusAddedRow(rowsRef: RefObject<HTMLElement | null>): (key: string) => void {
  const added = useRef<string | null>(null)
  useEffect(() => {
    if (added.current === null) return
    const row = [
      ...(rowsRef.current?.querySelectorAll<HTMLElement>('[data-property-row]') ?? []),
    ].find((el) => el.dataset['propertyRow'] === added.current)
    if (row === undefined) return
    added.current = null
    focusRow(row)
  })
  return (key) => {
    added.current = key
  }
}
