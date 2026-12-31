let pressed = false
let afterPress = false

/**
 * Whether no key that brings out the focus ring came between the last pointer press and the key
 * being handled. A chord brings none out.
 */
export const isFirstKeyAfterPress = (): boolean => afterPress

/**
 * Writes `<html data-pointer>` while the last input was a pointer press, and
 * removes it on the next key press, so CSS can ring a script-focused element
 * only when the keyboard moved it there (the block-select cursor's ring,
 * `SortableBlock`). `:focus-visible` cannot: Chromium does not count a Ctrl
 * chord as keyboard use, so Ctrl+Arrow after a click would move an unringed
 * cursor. A bare modifier press does not count: Ctrl+Click presses Ctrl first.
 * Call once, before the first render.
 */
export function syncPointerAttribute(): void {
  const root = document.documentElement
  document.addEventListener(
    'pointerdown',
    () => {
      pressed = true
      root.setAttribute('data-pointer', '')
    },
    true,
  )
  document.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Control' || e.key === 'Shift' || e.key === 'Alt' || e.key === 'Meta') return
      afterPress = pressed
      if (!e.ctrlKey && !e.altKey && !e.metaKey) pressed = false
      root.removeAttribute('data-pointer')
    },
    true,
  )
}
