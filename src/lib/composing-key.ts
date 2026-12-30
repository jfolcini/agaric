import type { KeyboardEvent } from 'react'

/** Whether a key belongs to the input method, as the Enter that confirms a word in Japanese does. */
export function isComposingKey(e: KeyboardEvent): boolean {
  // oxlint-disable-next-line typescript/no-deprecated -- WebKit fires compositionend before the confirming Enter, whose keydown is marked only by keyCode 229
  return e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229
}
