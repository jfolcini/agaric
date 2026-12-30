import type { EditorView } from '@tiptap/pm/view'
import type { TiptapEditorHTMLElement } from '@tiptap/react'

import { focusIsFree } from '@/hooks/useFocusOnClose'

/** Past this the page has no line that takes the caret, and the keys go back to the app. */
const GIVE_UP_MS = 5000

export interface TypeAhead {
  /** The page is opening: its editor gets the text as it takes the focus. */
  handOver: () => void
  /** The paste is in: `view` gets the text at its caret. */
  giveTo: (view: EditorView) => void
  /** No page opens, or the paste is over. */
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
 * Keeps what is typed from now on, for the editor of a page that is still being made, or for the place
 * where a paste ends that has yet to land. An on-screen keyboard names no key: its letters are read
 * off the end of the field it types in, which goes away, and stay in an editor.
 */
export function startTypeAhead({ pasting = false } = {}): TypeAhead {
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
    // A paste is the user's own text already: an Enter goes after it, and a Backspace must not
    // reach the block it is on its way to.
    const some = pasting || text !== ''
    if (e.key.length === 1) text += e.key
    else if (e.key === 'Enter' && some) text += '\n'
    else if (e.key === 'Backspace' && some) text = text.slice(0, -1)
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
      giveTo(editor.view)
    })
  }
  function giveTo(view: EditorView): void {
    const typed = text
    drop()
    typeInto(view, typed)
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
    giveTo,
    drop,
  }
}
