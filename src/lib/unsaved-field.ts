/**
 * Escape in a field with an unsaved change puts the stored value back, and only
 * the next one closes the sheet or dialog around it. Radix hears Escape at the
 * document before the field does, so the surface only stays open
 * (`keepOpenForUnsavedField`), and the field it finds marked takes the key.
 */

import type { KeyboardEvent } from 'react'

import { isComposingKey } from '@/lib/composing-key'

/** What a field that saves on leaving takes: Enter leaves it, Escape drops the change. */
export function unsavedField(unsaved: boolean, revert: () => void) {
  return {
    'data-unsaved': unsaved || undefined,
    onKeyDown: (e: KeyboardEvent<HTMLInputElement>): void => {
      if (isComposingKey(e)) return
      if (e.key === 'Enter') e.currentTarget.blur()
      if (e.key === 'Escape' && unsaved) revert()
    },
  } as const
}

/**
 * Leaves such a field ahead of what takes it out of the page, a press outside
 * its popover or Android's Back: React hears no blur from an element that is gone.
 */
export function leaveUnsavedField(): void {
  const field = document.activeElement
  if (field instanceof HTMLElement && field.hasAttribute('data-unsaved')) field.blur()
}

/** The `onEscapeKeyDown` of a sheet or dialog that holds such fields. */
export function keepOpenForUnsavedField(event: Event): void {
  if (document.activeElement?.hasAttribute('data-unsaved')) event.preventDefault()
}
