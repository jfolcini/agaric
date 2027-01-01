import type { EditorView } from '@tiptap/pm/view'

/** Chromium restarts a keyboard whose field changes its `inputmode`; none is a text keyboard too. */
export function restartKeyboard({ dom }: EditorView): void {
  if (dom.getAttribute('inputmode') === 'text') dom.removeAttribute('inputmode')
  else dom.setAttribute('inputmode', 'text')
  // Chromium sends none, and ProseMirror would hold the next word for the same composition.
  dom.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
}
