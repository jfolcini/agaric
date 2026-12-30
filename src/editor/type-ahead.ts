import type { EditorView } from '@tiptap/pm/view'
import type { TiptapEditorHTMLElement } from '@tiptap/react'

import { focusIsFree } from '@/hooks/useFocusOnClose'

/** Past this the page has no line that takes the caret, and the keys go back to the app. */
const GIVE_UP_MS = 5000

export interface TypeAhead {
  /** The page is opening: its editor gets the text as it takes the focus. */
  handOver: () => void
  /** It still keeps what is typed. */
  listens: () => boolean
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
 * Keeps what is typed from now on, after `typed`, for the editor of a page that is still being made.
 * A soft keyboard names no key, so what it types stays where the focus is. `onLeft` gets the text that
 * no editor took, and with it a press does not end this: it may be on the line that is coming.
 */
export function startTypeAhead(typed = '', onLeft?: (text: string) => void): TypeAhead {
  let text = typed
  let listening = true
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
    // Windows names AltGr, which types `@` and `€`, as Ctrl and Alt.
    const chord = e.metaKey || ((e.ctrlKey || e.altKey) && !e.getModifierState('AltGraph'))
    if (e.isComposing || chord) return
    if (e.key.length === 1) text += e.key
    else if (e.key === 'Enter' && text !== '') text += '\n'
    else if (e.key === 'Backspace' && text !== '') text = text.slice(0, -1)
    else return
    e.preventDefault()
    // Neither the app's own, nor a second one of these, which would type it again.
    e.stopImmediatePropagation()
  }
  const onFocusIn = (e: FocusEvent): void => {
    const { editor } = e.target as TiptapEditorHTMLElement
    if (!editor) return
    // The block's mount puts the focus in before it is done with the document.
    queueMicrotask(() => {
      if (editor.isDestroyed || !editor.view.hasFocus()) return
      const all = text
      end()
      typeInto(editor.view, all)
    })
  }
  function drop(): void {
    const left = text
    end()
    if (left) onLeft?.(left)
  }
  function end(): void {
    text = ''
    listening = false
    clearTimeout(giveUp)
    window.removeEventListener('keydown', onKeyDown, true)
    window.removeEventListener('pointerdown', drop, true)
    window.removeEventListener('focusin', onFocusIn)
  }

  window.addEventListener('keydown', onKeyDown, true)
  if (!onLeft) window.addEventListener('pointerdown', drop, true)
  return {
    listens: () => listening,
    handOver: () => {
      window.addEventListener('focusin', onFocusIn)
      giveUp = setTimeout(drop, GIVE_UP_MS)
    },
    drop,
  }
}

/**
 * For a press that adds a line: what is typed before the line has the caret goes into it. A second
 * press, as in a double click, adds none and leaves the first one's typing alone.
 */
export async function typeAheadOf(add: () => Promise<boolean>): Promise<boolean> {
  const typeAhead = startTypeAhead('', () => {})
  typeAhead.handOver()
  const added = await add()
  if (!added) typeAhead.drop()
  return added
}
