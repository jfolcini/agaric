/**
 * Copying blocks takes a moment: their text comes from the backend. A paste pressed meanwhile
 * would get what the clipboard held before, so it waits for the copy, or for the whole cut.
 */

import { lastCopied } from '@/lib/clipboard'
import { isEditableTarget } from '@/lib/keyboard-config'

let inFlight: Promise<unknown> | null = null

/** Settles once every copy and cut by a key is done; null when none is under way. */
export const copyInFlight = (): Promise<unknown> | null => inFlight

const inEditor = (el: Element): boolean => el.closest('.ProseMirror') !== null

/**
 * Hold a paste into an editor back until the copy is done, then send it on with what that copied.
 * One pressed with no field focused too: a cut of highlighted text puts the caret in a block.
 */
function holdPaste(event: ClipboardEvent): void {
  const { target } = event
  if (!(target instanceof Element) || (isEditableTarget(target) && !inEditor(target))) return
  const before = lastCopied()
  const held = {
    html: event.clipboardData?.getData('text/html') ?? '',
    text: event.clipboardData?.getData('text/plain') ?? '',
  }
  event.preventDefault()
  event.stopImmediatePropagation()
  void inFlight?.then(() => {
    const copied = lastCopied()
    const { html, text } = copied === null || copied === before ? held : copied
    const clipboardData = new DataTransfer()
    clipboardData.setData('text/plain', text)
    clipboardData.setData('text/html', html)
    // A cut can leave the caret in another block's editor, or in none; selected blocks paste by
    // `use-block-paste.ts`.
    const { activeElement } = document
    if (activeElement === null || !inEditor(activeElement)) return
    activeElement.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }),
    )
  })
}

/** `copy`, made by a key: until it is done, a paste waits. */
export function holdPastesUntil<T>(copy: Promise<T>): Promise<T> {
  const all = Promise.allSettled([inFlight, copy])
  inFlight = all
  document.addEventListener('paste', holdPaste, true)
  void all.then(() => {
    if (inFlight !== all) return
    inFlight = null
    document.removeEventListener('paste', holdPaste, true)
  })
  return copy
}
