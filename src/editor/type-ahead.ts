import type { EditorView } from '@tiptap/pm/view'
import type { TiptapEditorHTMLElement } from '@tiptap/react'

import { focusIsFree } from '@/hooks/useFocusOnClose'

/** Past this the page has no line that takes the caret, and the keys go back to the app. */
const GIVE_UP_MS = 5000

export interface TypeAhead {
  /** The page is opening: its editor gets the text as it takes the focus. */
  handOver: () => void
  /** No page opens, or its editor gets the text otherwise: what was typed. */
  drop: () => string
}

/** As ProseMirror types a key it hears itself, so that `- ` still starts a list. `\v` is Shift+Enter. */
export function typeInto(view: EditorView, text: string): void {
  for (const char of text) {
    if (char === '\n' || char === '\v') {
      view.dom.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Enter',
          code: 'Enter',
          shiftKey: char === '\v',
          bubbles: true,
          cancelable: true,
        }),
      )
      continue
    }
    const typed = () => view.state.tr.insertText(char).scrollIntoView()
    const { from, to } = view.state.selection
    if (!view.someProp('handleTextInput', (f) => f(view, from, to, char, typed))) {
      view.dispatch(typed())
    }
  }
}

/**
 * Keeps what is typed from now on, for the editor of a page that is still being made. An on-screen
 * keyboard, which goes away with the field it types in, names no key: its letters are read off the
 * end of that field.
 */
export function startTypeAhead(): TypeAhead {
  let text = ''
  let giveUp: ReturnType<typeof setTimeout> | undefined
  const startedIn = document.activeElement
  const inField = (): string => (startedIn instanceof HTMLInputElement ? startedIn.value : '')
  /** The text, and what the field held, as of the last key that was named. */
  let named = { text, field: inField() }
  // The view itself, which takes the focus as it opens, is no tab stop.
  const focusWentOn = (): boolean => {
    const active = document.activeElement as HTMLElement
    return active !== startedIn && !focusIsFree() && active.tabIndex >= 0
  }

  const onKeyDown = (e: KeyboardEvent): void => {
    if (focusWentOn()) {
      drop()
      return
    }
    if (e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return
    if (e.key.length === 1) text += e.key
    else if (e.key === 'Enter' && text !== '') text += '\n'
    else if (e.key === 'Backspace' && text !== '') text = text.slice(0, -1)
    else return
    named = { text, field: inField() }
    e.preventDefault()
    // Neither the app's own, nor a second one of these, which would type it again.
    e.stopImmediatePropagation()
  }
  const onInput = (e: Event): void => {
    if (e.target === startedIn && inField().startsWith(named.field))
      text = named.text + inField().slice(named.field.length)
  }
  const onFocusIn = (e: FocusEvent): void => {
    const { editor } = e.target as TiptapEditorHTMLElement
    if (!editor) return
    // The block's mount puts the focus in before it is done with the document.
    queueMicrotask(() => {
      if (editor.isDestroyed || !editor.view.hasFocus()) return
      typeInto(editor.view, drop())
    })
  }
  function drop(): string {
    const typed = text
    text = ''
    clearTimeout(giveUp)
    window.removeEventListener('keydown', onKeyDown, true)
    window.removeEventListener('input', onInput, true)
    window.removeEventListener('pointerdown', drop, true)
    window.removeEventListener('focusin', onFocusIn)
    return typed
  }

  window.addEventListener('keydown', onKeyDown, true)
  window.addEventListener('input', onInput, true)
  window.addEventListener('pointerdown', drop, true)
  return {
    handOver: () => {
      window.addEventListener('focusin', onFocusIn)
      giveUp = setTimeout(drop, GIVE_UP_MS)
    },
    drop,
  }
}

/** `text` as one line, for where no editor hears its Enter. */
export function onOneLine(text: string): string {
  return text.replace(/[\n\v]+$/, '').replace(/[\n\v]+/g, ' ')
}

/** A Delete in what `keepTypedDuringPaste` kept. */
export const DELETE = '\x7F'

/**
 * Keeps what is typed in `view` until the paste just made there has landed, as only then it can go
 * at the end of that. A key that leaves the text, a press and the focus going end the keeping. A
 * chord, such as an undo, and a letter being composed act on the text, so what was kept is typed
 * where the caret is first. The function returned ends the keeping too, with what was kept.
 * With `deletes` a Delete pressed before anything was typed is kept too, and one after is not made.
 */
export function keepTypedDuringPaste(view: EditorView, { deletes = false } = {}): () => string {
  let text = ''
  const stop = (): void => {
    window.removeEventListener('keydown', onKeyDown, true)
    window.removeEventListener('pointerdown', stop, true)
    window.removeEventListener('blur', onBlur, true)
  }
  const end = (): string => {
    stop()
    const typed = text
    text = ''
    return typed
  }
  const onKeyDown = (e: KeyboardEvent): void => {
    if (
      !view.dom.contains(e.target as Node) ||
      /^(Shift|Control|Alt|AltGraph|Meta|CapsLock)$/.test(e.key)
    )
      return
    const chord = (e.ctrlKey || e.metaKey || e.altKey) && !e.getModifierState('AltGraph')
    if (chord || e.isComposing || /^(Dead|Process|Unidentified)$/.test(e.key)) {
      typeInto(view, end())
      return
    }
    if (e.key.length === 1) text += e.key
    else if (e.key === 'Enter') text += e.shiftKey ? '\v' : '\n'
    else if (e.key === 'Backspace') text = text.slice(0, -1)
    else if (deletes && e.key === 'Delete') text += /^\x7F*$/.test(text) ? DELETE : ''
    else if (!/^(ArrowLeft|ArrowRight|Home|End)$/.test(e.key)) {
      stop()
      return
    }
    e.preventDefault()
    e.stopImmediatePropagation()
  }
  const onBlur = (e: FocusEvent): void => {
    if (e.target === view.dom) stop()
  }
  window.addEventListener('keydown', onKeyDown, true)
  window.addEventListener('pointerdown', stop, true)
  window.addEventListener('blur', onBlur, true)
  return end
}
