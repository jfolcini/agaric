import type { EditorView } from '@tiptap/pm/view'
import type { TiptapEditorHTMLElement } from '@tiptap/react'

import { focusIsFree } from '@/hooks/useFocusOnClose'

/** Past this the page has no line that takes the caret, and the keys go back to the app. */
const GIVE_UP_MS = 5000

export interface TypeAhead {
  /** The page is opening: its editor gets the text as it takes the focus. */
  handOver: () => void
  /** No page opens. */
  drop: () => void
}

/** As ProseMirror types a key it hears itself, so that `- ` still starts a list. */
function typeInto(view: EditorView, text: string): void {
  for (const char of text) {
    if (char === '\n') {
      view.dom.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Enter',
          code: 'Enter',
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
      const typed = text
      drop()
      typeInto(editor.view, typed)
    })
  }
  function drop(): void {
    text = ''
    clearTimeout(giveUp)
    window.removeEventListener('keydown', onKeyDown, true)
    window.removeEventListener('input', onInput, true)
    window.removeEventListener('pointerdown', drop, true)
    window.removeEventListener('focusin', onFocusIn)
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
