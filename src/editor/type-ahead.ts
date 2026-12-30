import type { EditorView } from '@tiptap/pm/view'
import type { TiptapEditorHTMLElement } from '@tiptap/react'

import { focusIsFree } from '@/hooks/useFocusOnClose'

/** Past this the page has no line that takes the caret, and the keys go back to the app. */
const GIVE_UP_MS = 5000

export interface TypeAhead {
  /** The page is opening: its editor gets the text as it takes the focus. */
  handOver: () => void
  /** The editor has kept the focus, and what it waited for is in it: it gets the text now. */
  release: (view: EditorView) => void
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
 * Keeps what is typed from now on, for an editor that is not ready for it: of a page still being
 * made, or with a paste still to land in it. A soft
 * keyboard names no key, so what it types stays where the focus is.
 */
export function startTypeAhead(): TypeAhead {
  let text = ''
  let giveUp: ReturnType<typeof setTimeout> | undefined
  const startedIn = document.activeElement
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
    e.preventDefault()
    // Neither the app's own, nor a second one of these, which would type it again.
    e.stopImmediatePropagation()
  }
  const release = (view: EditorView): void => {
    const typed = text
    drop()
    typeInto(view, typed)
  }
  const onFocusIn = (e: FocusEvent): void => {
    const { editor } = e.target as TiptapEditorHTMLElement
    if (!editor) return
    // The block's mount puts the focus in before it is done with the document.
    queueMicrotask(() => {
      if (editor.isDestroyed || !editor.view.hasFocus()) return
      release(editor.view)
    })
  }
  function drop(): void {
    text = ''
    clearTimeout(giveUp)
    window.removeEventListener('keydown', onKeyDown, true)
    window.removeEventListener('pointerdown', drop, true)
    window.removeEventListener('focusin', onFocusIn)
  }

  window.addEventListener('keydown', onKeyDown, true)
  window.addEventListener('pointerdown', drop, true)
  return {
    handOver: () => {
      window.addEventListener('focusin', onFocusIn)
      giveUp = setTimeout(drop, GIVE_UP_MS)
    },
    release,
    drop,
  }
}
