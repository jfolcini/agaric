import type { Editor } from '@tiptap/core'
import type { Transaction } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'
import type { TiptapEditorHTMLElement } from '@tiptap/react'

import { restartKeyboard } from '@/editor/restart-keyboard'
import { focusIsFree } from '@/hooks/useFocusOnClose'
import { isAndroid } from '@/lib/platform'

/** Past this the page has no line that takes the caret, and the keys go back to the app. */
const GIVE_UP_MS = 5000

export interface TypeAhead {
  /** The page is opening: its editor gets the text as it takes the focus. */
  handOver: () => void
  /** It still keeps what is typed. */
  listens: () => boolean
  /** What it keeps so far. */
  typed: () => string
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
 * Keeps what is typed from now on, after `typed`, for the editor of a page that is still being made.
 * An on-screen keyboard, which goes away with the field it types in, names no key: its letters are
 * read off the end of that field. `onLeft` gets the text that no editor took, and with it a press
 * does not end this: it may be on the line that is coming.
 */
export function startTypeAhead(typed = '', onLeft?: (text: string) => void): TypeAhead {
  let text = typed
  let listening = true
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
    // Windows names AltGr, which types `@` and `€`, as Ctrl and Alt.
    const chord = e.metaKey || ((e.ctrlKey || e.altKey) && !e.getModifierState('AltGraph'))
    if (e.isComposing || chord) return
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
      typeInto(editor.view, end())
    })
  }
  function drop(): string {
    const left = end()
    if (left) onLeft?.(left)
    return left
  }
  function end(): string {
    const kept = text
    text = ''
    listening = false
    clearTimeout(giveUp)
    window.removeEventListener('keydown', onKeyDown, true)
    window.removeEventListener('input', onInput, true)
    window.removeEventListener('pointerdown', drop, true)
    window.removeEventListener('focusin', onFocusIn)
    return kept
  }

  window.addEventListener('keydown', onKeyDown, true)
  window.addEventListener('input', onInput, true)
  if (!onLeft) window.addEventListener('pointerdown', drop, true)
  return {
    listens: () => listening,
    typed: () => text,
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

/** `text` as one line, for where no editor hears its Enter. */
export function onOneLine(text: string): string {
  return text.replace(/[\n\v]+$/, '').replace(/[\n\v]+/g, ' ')
}

/** A Delete in what `keepTypedDuringPaste` kept. */
export const DELETE = '\x7F'

/** The text of `line` but for its chips', which are drawn later than it is. */
function typedText(line: Node): string {
  const walker = document.createTreeWalker(
    line,
    NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
    (node) =>
      (node as Element).getAttribute?.('contenteditable') === 'false'
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_ACCEPT,
  )
  let text = ''
  while (walker.nextNode()) text += walker.currentNode.nodeValue ?? ''
  return text
}

/** The parts of a view that ProseMirror has no types for. */
interface ViewInside {
  domObserver: { stop: () => void; start: () => void }
  docView: { markDirty: (from: number, to: number) => void }
}

/**
 * A tap under way as the paste landed has the keyboard send its word again, which was `taken` from
 * it by then and typed: the word goes over that.
 */
function typeOverWordSentAgain(taken: string): void {
  const onBeforeInput = ({ inputType, data, target }: InputEvent): void => {
    // A new word starts with one letter.
    if (inputType !== 'insertCompositionText' || !data || data.length < 2) return
    // A word the keyboard goes on with is selected, and goes over itself.
    if (!getSelection()?.isCollapsed) return
    const { editor } = target as Partial<TiptapEditorHTMLElement>
    if (!editor || !data.startsWith(taken)) return
    const { from } = editor.state.selection
    const start = from - taken.length
    if (editor.state.doc.textBetween(start, from) === taken)
      editor.commands.setTextSelection({ from: start, to: from })
  }
  window.addEventListener('beforeinput', onBeforeInput, { capture: true, once: true })
}

/**
 * Lets Android's on-screen keyboard type on in the line of `view` without the editor knowing. It
 * names no key and cannot be refused a word it composes, and it misses taps whenever its word is
 * taken off the page. `take` gives what it typed since, read off the line, and puts that back.
 */
function typeUnheard(view: EditorView): { take: () => string; end: () => void } {
  const inside = view as unknown as ViewInside
  const { editor } = view.dom as unknown as { editor: Editor }
  const events = ['compositionstart', 'compositionupdate', 'compositionend', 'beforeinput', 'input']
  let typed = ''
  let before = ''
  /** Where the caret is in `before`. */
  let caret = 0
  /** The word being composed, and that word once it was taken. */
  let word = ''
  let taken = ''
  const line = (): { from: number; to: number; dom: Node } => {
    const { $from } = view.state.selection
    if ($from.depth === 0) return { from: 0, to: view.state.doc.content.size, dom: view.dom }
    return { from: $from.before(), to: $from.after(), dom: view.nodeDOM($from.before()) as Node }
  }
  const look = (): void => {
    const { $from } = view.state.selection
    before = typedText(line().dom)
    caret = view.state.doc.textBetween($from.start(), $from.pos).length
  }
  const read = (): void => {
    const { from, to, dom } = line()
    const now = typedText(dom)
    if (now === before) return
    let start = 0
    while (start < caret && now[start] === before[start]) start += 1
    let tail = 0
    while (tail < before.length - start && now.at(-1 - tail) === before.at(-1 - tail)) tail += 1
    typed += now.slice(start, now.length - tail)
    taken = word
    inside.docView.markDirty(from, to)
    view.updateState(view.state)
    restartKeyboard(view)
    look()
  }
  const unheard = (e: Event): void => {
    // Lines are another paste.
    const isPaste = e.type === 'beforeinput' && /[\r\n]/.test((e as InputEvent).data ?? '')
    if (e.target !== view.dom || isPaste) return
    e.stopImmediatePropagation()
    // Each time, as a focus starts it again.
    inside.domObserver.stop()
    const { type, inputType, data } = e as InputEvent
    if (type !== 'beforeinput') return
    if (inputType === 'insertCompositionText' && data) {
      // A new word starts with one letter: a tap under way as the word was taken sends it all again.
      if (data.length > 1 && data.startsWith(taken) && typed.endsWith(taken))
        typed = typed.slice(0, typed.length - taken.length)
      word = data
      taken = ''
    } else if (inputType === 'insertParagraph' || inputType === 'insertLineBreak') {
      read()
      typed += inputType === 'insertParagraph' ? '\n' : '\v'
      e.preventDefault()
    } else if (typedText(line().dom) === before) {
      // No word is in the line, and a letter that can be refused is better kept off it.
      if (inputType === 'insertText' && data) typed += data
      else if (inputType === 'deleteContentBackward') typed = typed.slice(0, -1)
      else return
      e.preventDefault()
    }
  }
  /** Whether the line is written again for it. */
  const isChange = (tr: Transaction): boolean => tr.docChanged || tr.selectionSet
  const beforeChange = ({ transaction }: { transaction: Transaction }): void => {
    if (isChange(transaction)) read()
  }
  const afterChange = ({ transaction }: { transaction: Transaction }): void => {
    if (isChange(transaction)) look()
  }
  for (const type of events) window.addEventListener(type, unheard, true)
  editor.on('beforeTransaction', beforeChange)
  editor.on('transaction', afterChange)
  look()
  return {
    take: () => {
      read()
      const all = typed
      typed = ''
      return all
    },
    end: () => {
      for (const type of events) window.removeEventListener(type, unheard, true)
      editor.off('beforeTransaction', beforeChange)
      editor.off('transaction', afterChange)
      if (!view.isDestroyed) inside.domObserver.start()
      if (taken) typeOverWordSentAgain(taken)
    },
  }
}

/**
 * Keeps what is typed in `view` until the paste just made there has landed, as only then it can go
 * at the end of that. A key that leaves the text, a press and the focus going end the keeping. A
 * chord, such as an undo, and a letter being composed act on the text, so what was kept is typed
 * where the caret is first. The function returned ends the keeping too, with what was kept.
 * Android's on-screen keyboard types on in the line (`typeUnheard`), which the paste replaces.
 * With `deletes` a Delete pressed before anything was typed is kept too, and one after is not made.
 */
export function keepTypedDuringPaste(view: EditorView, { deletes = false } = {}): () => string {
  let text = ''
  let unheard = isAndroid() ? typeUnheard(view) : null
  const takeUnheard = (): void => {
    if (unheard && !view.isDestroyed) text += unheard.take()
  }
  const stop = (): void => {
    takeUnheard()
    unheard?.end()
    unheard = null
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
    const isUnnamed = e.isComposing || /^(Dead|Process|Unidentified)$/.test(e.key)
    if (isUnnamed && !chord && unheard) return
    if (chord || isUnnamed) {
      typeInto(view, end())
      return
    }
    takeUnheard()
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
