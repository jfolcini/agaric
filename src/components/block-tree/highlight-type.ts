/** Typing over text highlighted over blocks, which are not editable (`highlight-copy.ts`). */

import { getCurrentShortcuts, matchesShortcutBinding } from '@/lib/keyboard-config'
import { isMac } from '@/lib/platform'

/** Whether a chord with macOS's Option, which types a character of its own, is one of the app's. */
const isShortcut = (e: KeyboardEvent): boolean =>
  !isMac() || getCurrentShortcuts().some(({ id }) => matchesShortcutBinding(e, id))

/** Whether an input method has the key. In WebKit it can carry the letter it types. */
const isComposed = (e: KeyboardEvent): boolean =>
  // oxlint-disable-next-line typescript/no-deprecated -- WebKit's first key of a word comes before `isComposing` and is marked only by keyCode 229
  e.isComposing || e.keyCode === 229

/** The character `e` types, null for a shortcut or a key that types none. */
export function typedBy(e: KeyboardEvent): string | null {
  if (e.key.length !== 1 || isComposed(e)) return null
  if (e.getModifierState('AltGraph')) return e.key
  return e.ctrlKey || e.metaKey || (e.altKey && isShortcut(e)) ? null : e.key
}

/** Keys an input method takes, or that come before the one that types. */
const MAY_COMPOSE = /^(Shift|Control|Alt|AltGraph|Meta|CapsLock|Dead|Process|Unidentified)$/

/**
 * Let an input method write over the highlight. It works only in editable text, so what holds the
 * highlight is made that, until any other key, a press, or a copy or paste. The word is composed
 * in a box where the highlight begins, never in the blocks, and goes to `typed`. The function
 * returned ends it.
 */
export function composeOverHighlight(typed: (text: string) => void): () => void {
  const selection = getSelection() as Selection
  const range = selection.getRangeAt(0)
  const common = range.commonAncestorContainer
  const host = (common instanceof HTMLElement ? common : common.parentElement) as HTMLElement
  const { anchorNode, anchorOffset, focusNode, focusOffset } = selection
  const highlight = (): void => {
    if (anchorNode?.isConnected && focusNode?.isConnected)
      selection.setBaseAndExtent(anchorNode, anchorOffset, focusNode, focusOffset)
  }
  let box: HTMLElement | null = null
  let ending: ReturnType<typeof setTimeout> | undefined

  const onStart = (): void => {
    clearTimeout(ending)
    if (box !== null) return
    const { left, top } = range.getClientRects()[0] ?? range.getBoundingClientRect()
    box = document.createElement('span')
    // It has a size: Chrome puts the caret of an empty one in the text before it.
    box.className =
      'fixed z-50 min-h-lh min-w-px rounded-sm bg-popover text-popover-foreground shadow-sm'
    box.style.left = `${left}px`
    box.style.top = `${top}px`
    host.append(box)
    selection.collapse(box, 0)
  }
  // Korean ends a syllable and starts the next with one key, so the word waits for that.
  const onEnd = (e?: CompositionEvent): void => {
    clearTimeout(ending)
    if (box === null) {
      stop(!e?.data)
      if (e?.data) typed(e.data)
      return
    }
    ending = setTimeout(() => {
      const word = box?.textContent?.replaceAll('\u00A0', ' ') ?? ''
      if (word !== '') {
        stop()
        typed(word)
        return
      }
      box?.remove()
      box = null
      highlight()
    })
  }
  // The blocks are React's: nothing else is written in them. An emoji panel sends no key.
  const onBeforeInput = (e: InputEvent): void => {
    if (box !== null) return
    // WebKitGTK shows nothing of a word until it is whole, then deletes the highlight with no
    // `compositionstart`. Nothing stops that but text it may not edit; the word comes at the end.
    if (!e.cancelable) {
      host.contentEditable = 'false'
      return
    }
    e.preventDefault()
    if (e.inputType !== 'insertText' || !e.data) return
    stop()
    typed(e.data)
  }
  const onKeyDown = (e: KeyboardEvent): void => {
    if (box === null && !isComposed(e) && !MAY_COMPOSE.test(e.key)) stop()
  }
  // A word being composed is kept, as the browser keeps one in a text that is left.
  const onLeave = (): void => (box === null ? stop() : onEnd())
  const ends = ['pointerdown', 'copy', 'cut', 'paste'] as const
  // Without `blurs` the editor takes the focus from it: in WebKitGTK a blur between the two loses the
  // syllable a Korean key has started. No spec shows that, as it takes a real input method.
  const stop = (blurs = true): void => {
    clearTimeout(ending)
    host.removeEventListener('compositionstart', onStart)
    host.removeEventListener('compositionend', onEnd)
    host.removeEventListener('beforeinput', onBeforeInput)
    window.removeEventListener('keydown', onKeyDown, true)
    for (const type of ends) window.removeEventListener(type, onLeave, true)
    if (!host.hasAttribute('contenteditable')) return
    for (const name of ['contenteditable', 'inputmode', 'spellcheck']) host.removeAttribute(name)
    host.style.outline = ''
    box?.remove()
    if (blurs) host.blur()
    highlight()
  }

  host.contentEditable = 'true'
  // No on-screen keyboard comes up for a highlight.
  host.inputMode = 'none'
  host.spellcheck = false
  host.style.outline = 'none'
  host.focus({ preventScroll: true })
  highlight()
  host.addEventListener('compositionstart', onStart)
  host.addEventListener('compositionend', onEnd)
  host.addEventListener('beforeinput', onBeforeInput)
  window.addEventListener('keydown', onKeyDown, true)
  for (const type of ends) window.addEventListener(type, onLeave, true)
  return () => stop()
}
