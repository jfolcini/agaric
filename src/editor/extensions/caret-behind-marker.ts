/**
 * Keeps an Android keyboard open while the caret is right behind text that takes no typing: a chip's
 * (#8315), or what is drawn beside the line's own, as a heading's `# ` or a bullet (#8332, #8345).
 *
 * After a deletion, after a word the keyboard composed, and with Enter in an empty line, Chromium
 * puts the caret back by counting the characters before it, those included, and lands in them. So it
 * closes the keyboard, before the page hears of it. It counts once the event has been heard, so
 * characters of no width, put at the line's start there, take the caret instead.
 */

import { Extension, isAndroid } from '@tiptap/core'
import { Plugin } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'

/** ProseMirror's own, untyped. */
type Observed = EditorView & { domObserver: { flush: () => void; stop: () => void } }

/** Has ProseMirror read the page now. Its own `selectionchange` can come after `compositionend`. */
const readPage = (view: EditorView): void => (view as Observed).domObserver.flush()

/** Puts the padding in, and gives what takes it out. */
function padLine(view: EditorView): (() => void) | undefined {
  // What ProseMirror has yet to read it would read later, with the caret in the padding.
  readPage(view)
  const { empty, $from } = view.state.selection
  if (!empty || !view.hasFocus()) return
  // In text of the line's own there is no node before the caret.
  const { node, offset } = view.domAtPos($from.pos, -1)
  if (!node.childNodes[offset - 1]) return
  const line = view.domAtPos($from.start()).node as HTMLElement
  // More than Chromium can count: each part of an equation can add a line break at either end.
  const characters = line.textContent.length + 2 * line.querySelectorAll('*').length
  const padding = document.createTextNode('\u200B'.repeat(characters))
  const range = document.createRange()
  range.setStart(line, 0)
  range.setEnd(node, offset)
  const before = range.toString().length
  // It would read the padding as typed.
  ;(view as Observed).domObserver.stop()
  line.prepend(padding)
  // Chromium has lost the caret at times, and then puts none back. As far into the line as it was,
  // since Chromium counts from there where the keyboard's next letter or Backspace goes.
  getSelection()?.collapse(padding, before)
  return () => {
    padding.remove()
    // Puts the page's caret where the editor has it, and watches the page again.
    if (!view.isDestroyed && view.hasFocus()) view.focus()
  }
}

/** What can come before the timeout. Its handlers ask the page where the caret is. */
const NEXT_INPUT = ['keydown', 'beforeinput', 'compositionstart', 'compositionend']

function createCaretBehindMarkerPlugin(): Plugin {
  let clear: (() => void) | undefined
  let timeout: ReturnType<typeof setTimeout>
  const unpad = (): void => {
    clearTimeout(timeout)
    clear?.()
    clear = undefined
  }
  const pad = (view: EditorView): void => {
    unpad()
    clear = padLine(view)
    timeout = setTimeout(unpad)
  }
  return new Plugin({
    view() {
      // From the start, so before `keepTypedDuringPaste`, which reads the line.
      for (const type of NEXT_INPUT) window.addEventListener(type, unpad, true)
      return {
        destroy() {
          unpad()
          for (const type of NEXT_INPUT) window.removeEventListener(type, unpad, true)
        },
      }
    },
    props: {
      handleDOMEvents: {
        input(view, { inputType }) {
          if (inputType === 'deleteContentBackward') pad(view)
        },
        compositionend: pad,
        keydown(view, { key }) {
          // Of the on-screen keyboard's keys, Enter in an empty line loses the caret.
          const isEmptyLine = view.state.selection.$from.parent.content.size === 0
          // What is typed while a paste is under way is in the page alone.
          const isInText = getSelection()?.focusNode?.nodeType === Node.TEXT_NODE
          if (key === 'Unidentified' && isEmptyLine && !isInText && !view.composing) pad(view)
        },
        // What moves the caret. The keyboard lets go of its word then, and Chromium of the caret.
        keyup(view, { key }) {
          if (/^(Arrow|Home|End|Page)/.test(key)) readPage(view)
        },
        click: readPage,
      },
    },
  })
}

export const CaretBehindMarker = Extension.create({
  name: 'caretBehindMarker',
  // After TipTap's own `input` handler, by which ProseMirror reads the deletion.
  priority: 1,
  addProseMirrorPlugins: () => (isAndroid() ? [createCaretBehindMarkerPlugin()] : []),
})
