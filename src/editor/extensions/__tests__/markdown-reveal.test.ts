/**
 * The Markdown syntax revealed around the caret, on a real TipTap
 * editor: inline marks' markers, a heading's `#` run and a link's `[` and
 * `](url)` follow the caret, deleting one unmarks its range, lowers its
 * heading or unlinks, crossing one changes only what typing carries, nothing
 * reaches the stored Markdown or the undo history, and the preference gates it
 * all.
 */

import { render, screen } from '@testing-library/react'
import { type AnyExtension, Editor, Extension } from '@tiptap/core'
import Bold from '@tiptap/extension-bold'
import Code from '@tiptap/extension-code'
import CodeBlock from '@tiptap/extension-code-block'
import Document from '@tiptap/extension-document'
import Heading from '@tiptap/extension-heading'
import Highlight from '@tiptap/extension-highlight'
import HorizontalRule from '@tiptap/extension-horizontal-rule'
import Italic from '@tiptap/extension-italic'
import Strike from '@tiptap/extension-strike'
import Text from '@tiptap/extension-text'
import { UndoRedo } from '@tiptap/extensions'
import { undoDepth } from '@tiptap/pm/history'
import { NodeSelection, Plugin, TextSelection } from '@tiptap/pm/state'
import { EditorContent } from '@tiptap/react'
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'

import { BlockLink } from '@/editor/extensions/block-link'
import { BlockRef } from '@/editor/extensions/block-ref'
import { CalloutBlockquote } from '@/editor/extensions/callout-blockquote'
import { ExternalLink } from '@/editor/extensions/external-link'
import { ListMarkerDecoration, setListMarkerMeta } from '@/editor/extensions/list-marker-decoration'
import { MarkdownReveal } from '@/editor/extensions/markdown-reveal'
import { MathBlock, MathInline } from '@/editor/extensions/math'
import { TagRef } from '@/editor/extensions/tag-ref'
import { TaskParagraph } from '@/editor/extensions/task-paragraph'
import { Underline } from '@/editor/extensions/underline'
import { parse, serialize } from '@/editor/markdown-serializer'
import { isOutsideHeadingMarker, markerBesideCaret } from '@/editor/revealed-markers'
import type { DocNode } from '@/editor/types'
import { HighlightWithShortcut } from '@/editor/use-roving-editor'
import {
  unresolvedBlockLabel,
  unresolvedBlockRefLabel,
  unresolvedTagLabel,
} from '@/lib/block-title'
import { t } from '@/lib/i18n'
import { PREFERENCES, writePreference } from '@/lib/preferences'

const editors: Array<{ editor: Editor; host: HTMLElement }> = []

beforeEach(() => {
  localStorage.clear()
})

afterEach(() => {
  for (const { editor, host } of editors.splice(0)) {
    editor.destroy()
    host.remove()
  }
  vi.useRealTimers()
})

function createEditor(source: string, more: AnyExtension[] = []): Editor {
  const host = document.createElement('div')
  document.body.append(host)
  const editor = new Editor({
    element: host,
    extensions: [
      Document,
      TaskParagraph,
      Text,
      Bold,
      Italic,
      Code,
      Strike,
      Heading,
      ExternalLink,
      UndoRedo,
      MarkdownReveal,
      ...more,
    ],
    content: parse(source) as unknown as Record<string, unknown>,
  })
  editors.push({ editor, host })
  // Nothing is drawn while the editor is unfocused.
  editor.view.focus()
  return editor
}

/** The revealed markers, in document order, as the user reads them. */
function markers(ed: Editor): string[] {
  return [...ed.view.dom.querySelectorAll('.md-reveal-marker')].map((el) => el.textContent ?? '')
}

function pressKey(ed: Editor, key: string, init: KeyboardEventInit = {}): boolean {
  const event = new KeyboardEvent('keydown', { key, ...init })
  return ed.view.someProp('handleKeyDown', (f) => f(ed.view, event)) ?? false
}

/** Type at the caret as the DOM would: the stored marks, else the position's, carry over. */
function type(ed: Editor, text: string): void {
  ed.view.dispatch(ed.state.tr.insertText(text))
}

/** Type as the keyboard does: the editor's text-input handlers first, else an insert. */
function typeKey(ed: Editor, text: string): boolean {
  const { from, to } = ed.state.selection
  const handled =
    ed.view.someProp('handleTextInput', (f) =>
      f(ed.view, from, to, text, () => ed.state.tr.insertText(text, from, to)),
    ) ?? false
  if (!handled) type(ed, text)
  return handled
}

/** Give the markers drawn at `pos` the horizontal extents `boxes`, in document order: jsdom lays nothing out. */
function layOut(ed: Editor, pos: number, boxes: Array<[number, number]>): void {
  const drawn = [...ed.view.dom.querySelectorAll('.md-reveal-marker')].filter(
    (el) => ed.view.posAtDOM(el, 0) === pos,
  )
  expect(drawn).toHaveLength(boxes.length)
  drawn.forEach((el, i) => {
    const [left, right] = boxes[i] ?? [0, 0]
    el.getBoundingClientRect = () =>
      ({
        left,
        right,
        top: 0,
        bottom: 10,
        width: right - left,
        height: 10,
        x: left,
        y: 0,
      }) as DOMRect
  })
}

/** A click at `clientX` the editor resolves to `pos`: mousedown, ProseMirror's click handlers, then the release. */
function clickAt(ed: Editor, pos: number, clientX: number, init: MouseEventInit = {}): boolean {
  const event = new MouseEvent('mousedown', { clientX, clientY: 0, bubbles: true, ...init })
  ed.view.dom.dispatchEvent(event)
  const handled = ed.view.someProp('handleClick', (f) => f(ed.view, pos, event)) ?? false
  document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
  return handled
}

function markdown(ed: Editor): string {
  return serialize(ed.getJSON() as DocNode)
}

// `plain **bold** end`: the paragraph's text starts at 1, so `bold` is 7..11.
const BOLD = 'plain **bold** end'

describe('MarkdownReveal with the preference on', () => {
  beforeEach(() => {
    writePreference(PREFERENCES.revealMarkdownSyntax, true)
  })

  it('shows the bold markers while the caret is in the bold text and hides them once it leaves', () => {
    const ed = createEditor(BOLD)
    ed.commands.setTextSelection(9)
    expect(markers(ed)).toEqual(['**', '**'])
    expect(ed.view.dom.textContent).toBe('plain **bold** end')

    ed.commands.setTextSelection(14)
    expect(markers(ed)).toEqual([])
    expect(ed.view.dom.textContent).toBe('plain bold end')
  })

  it('shows the markers when the caret touches either edge of the bold text', () => {
    const ed = createEditor(BOLD)
    ed.commands.setTextSelection(7)
    expect(markers(ed)).toEqual(['**', '**'])
    ed.commands.setTextSelection(11)
    expect(markers(ed)).toEqual(['**', '**'])
  })

  it('Delete before the closing marker unbolds the whole range, and undo brings it back', () => {
    const ed = createEditor(BOLD)
    ed.commands.setTextSelection(11)

    expect(pressKey(ed, 'Delete')).toBe(true)
    expect(markdown(ed)).toBe('plain bold end')
    expect(markers(ed)).toEqual([])

    ed.commands.undo()
    expect(markdown(ed)).toBe(BOLD)
  })

  it('Delete before the opening marker unbolds a run that spans differently formatted text', () => {
    const ed = createEditor('plain **a *b* c** end')
    ed.commands.setTextSelection(7)
    expect(pressKey(ed, 'Delete')).toBe(true)
    expect(markdown(ed)).toBe('plain a *b* c end')
  })

  it('leaves Delete over a selection to the editor, even from a marked run', () => {
    const ed = createEditor(BOLD)
    // `plain **bold[** e]nd`: the selection starts at the bold end, and a range draws no marker.
    ed.commands.setTextSelection({ from: 11, to: 13 })
    expect(markers(ed)).toEqual([])
    pressKey(ed, 'Delete')
    expect(markdown(ed)).toBe('plain **bold**nd')
  })

  it('draws the opening marker past a caret at the bold start, where typing is plain', () => {
    const ed = createEditor(BOLD)
    ed.commands.setTextSelection(7)
    expect(pressKey(ed, 'Backspace')).toBe(false)
    expect(pressKey(ed, 'Delete')).toBe(true)
    expect(markdown(ed)).toBe('plain bold end')
  })

  it('draws the closing marker before the caret once typing there stops being bold', () => {
    const ed = createEditor(BOLD)
    ed.commands.setTextSelection(11)
    expect(pressKey(ed, 'Backspace')).toBe(false)
    // Ctrl+B at the bold end: what is typed next is plain, so the caret is outside.
    ed.commands.toggleBold()
    expect(pressKey(ed, 'Backspace')).toBe(true)
    expect(markdown(ed)).toBe('plain bold end')
  })

  it('Backspace after the opening marker at the block start unbolds the range', () => {
    const ed = createEditor('**bold** rest')
    ed.commands.setTextSelection(1)
    expect(ed.view.dom.textContent).toBe('**bold** rest')
    expect(pressKey(ed, 'Backspace')).toBe(true)
    expect(markdown(ed)).toBe('bold rest')
  })

  it('a deleteContentBackward input after a marker unbolds the range and cancels the input', () => {
    const ed = createEditor(BOLD)
    ed.commands.setTextSelection(11)
    ed.commands.toggleBold()
    const input = new InputEvent('beforeinput', {
      inputType: 'deleteContentBackward',
      cancelable: true,
    })
    ed.view.dom.dispatchEvent(input)
    expect(input.defaultPrevented).toBe(true)
    expect(markdown(ed)).toBe('plain bold end')
  })

  it('a deleteContentBackward input with no marker before the caret is left to the editor', () => {
    const ed = createEditor(BOLD)
    ed.commands.setTextSelection(10)
    const input = new InputEvent('beforeinput', {
      inputType: 'deleteContentBackward',
      cancelable: true,
    })
    ed.view.dom.dispatchEvent(input)
    expect(input.defaultPrevented).toBe(false)
    expect(markdown(ed)).toBe(BOLD)
    // The editor's own handling of the input still runs: Android Backspace depends on it.
    expect(
      ed.view.someProp('handleDOMEvents', (handlers) => handlers.beforeinput?.(ed.view, input)),
    ).toBeFalsy()
  })

  it('a deleteContentForward input before a marker unbolds the range and cancels the input', () => {
    const ed = createEditor(BOLD)
    // `plain **bold|** end`: the closing marker is after the caret.
    ed.commands.setTextSelection(11)
    const input = new InputEvent('beforeinput', {
      inputType: 'deleteContentForward',
      cancelable: true,
    })
    ed.view.dom.dispatchEvent(input)
    expect(input.defaultPrevented).toBe(true)
    expect(markdown(ed)).toBe('plain bold end')
  })

  it('ArrowRight at the bold end steps past the closing marker, so typing there is plain', () => {
    const ed = createEditor(BOLD)
    ed.commands.setTextSelection(11)
    expect(pressKey(ed, 'ArrowRight')).toBe(true)
    expect(ed.state.selection.from).toBe(11)
    expect(ed.view.dom.textContent).toBe('plain **bold** end')
    type(ed, 'X')
    expect(markdown(ed)).toBe('plain **bold**X end')
  })

  it('ArrowLeft past a closing marker steps back inside the bold', () => {
    const ed = createEditor(BOLD)
    ed.commands.setTextSelection(11)
    pressKey(ed, 'ArrowRight')
    expect(pressKey(ed, 'ArrowLeft')).toBe(true)
    type(ed, 'X')
    expect(markdown(ed)).toBe('plain **boldX** end')
  })

  it('ArrowRight at the bold start steps inside the opening marker', () => {
    const ed = createEditor(BOLD)
    ed.commands.setTextSelection(7)
    expect(pressKey(ed, 'ArrowRight')).toBe(true)
    type(ed, 'X')
    expect(markdown(ed)).toBe('plain **Xbold** end')
  })

  it('ArrowLeft onto the bold end from outside lands past the closing marker', () => {
    const ed = createEditor(BOLD)
    // `plain **bold** |end`
    ed.commands.setTextSelection(12)
    expect(pressKey(ed, 'ArrowLeft')).toBe(true)
    expect(ed.state.selection.from).toBe(11)
    type(ed, 'X')
    expect(markdown(ed)).toBe('plain **bold**X end')
  })

  it('ArrowLeft onto the bold start from inside lands inside the opening marker', () => {
    const ed = createEditor(BOLD)
    // `plain **b|old**`
    ed.commands.setTextSelection(8)
    expect(pressKey(ed, 'ArrowLeft')).toBe(true)
    expect(ed.state.selection.from).toBe(7)
    type(ed, 'X')
    expect(markdown(ed)).toBe('plain **Xbold** end')
  })

  it('leaves an arrow with no marker on its side to the editor', () => {
    const ed = createEditor(BOLD)
    ed.commands.setTextSelection(9)
    expect(pressKey(ed, 'ArrowLeft')).toBe(false)
    expect(pressKey(ed, 'ArrowRight')).toBe(false)
    ed.commands.setTextSelection(3)
    expect(pressKey(ed, 'ArrowLeft')).toBe(false)
  })

  it('crosses nested markers one at a time, innermost first', () => {
    const ed = createEditor('***both*** after')
    // `both` is 1..5; the caret at its end types bold italic.
    ed.commands.setTextSelection(5)
    pressKey(ed, 'ArrowRight')
    type(ed, 'X')
    expect(markdown(ed)).toBe('***both*X** after')
    ed.commands.undo()
    ed.commands.setTextSelection(5)
    pressKey(ed, 'ArrowRight')
    pressKey(ed, 'ArrowRight')
    type(ed, 'Y')
    expect(markdown(ed)).toBe('***both***Y after')
  })

  it('lets the arrow move on when the mark cannot be typed there', () => {
    const ed = createEditor('a **b**')
    // Code excludes bold: with code stored at the bold start, crossing into the bold cannot add it.
    ed.commands.setTextSelection(3)
    ed.commands.toggleCode()
    expect(pressKey(ed, 'ArrowRight')).toBe(false)
  })

  it('End on the last line lands past every closing marker at its end, where typing leaves the formatting', () => {
    const ed = createEditor('first ***both***')
    // happy-dom lays nothing out: the caret is on the textblock's last line.
    ed.view.endOfTextblock = () => true
    ed.commands.setTextSelection(3)
    expect(pressKey(ed, 'End')).toBe(true)
    expect(ed.state.selection.from).toBe(11)
    typeKey(ed, 'x')
    expect(markdown(ed)).toBe('first ***both***x')

    const link = createEditor('see [label](https://e.com)')
    link.view.endOfTextblock = () => true
    link.commands.setTextSelection(6)
    expect(pressKey(link, 'End')).toBe(true)
    typeKey(link, 'x')
    expect(markdown(link)).toBe('see [label](https://e.com)x')
  })

  it('leaves End to the browser where no run ends the line, or off its last line', () => {
    const ed = createEditor('**bold** end')
    ed.view.endOfTextblock = () => true
    ed.commands.setTextSelection(3)
    expect(pressKey(ed, 'End')).toBe(false)
    const wrapped = createEditor('first **bold**')
    wrapped.view.endOfTextblock = () => false
    wrapped.commands.setTextSelection(3)
    expect(pressKey(wrapped, 'End')).toBe(false)
  })

  it('draws nothing while focus is outside the editor, and the caret’s markers once it is back', () => {
    const ed = createEditor(BOLD)
    ed.commands.setTextSelection(9)
    expect(markers(ed)).toEqual(['**', '**'])
    const outside = document.createElement('button')
    document.body.append(outside)
    outside.focus()
    expect(markers(ed)).toEqual([])
    ed.view.focus()
    expect(markers(ed)).toEqual(['**', '**'])
    outside.remove()
  })

  // Every editor on the page hears focus move: one it does not concern gets no transaction.
  it('dispatches nothing as focus moves between controls outside the editor', () => {
    const ed = createEditor(BOLD)
    ed.commands.setTextSelection(9)
    const first = document.createElement('button')
    const second = document.createElement('button')
    document.body.append(first, second)
    first.focus()
    expect(markers(ed)).toEqual([])
    const state = ed.state
    second.focus()
    expect(ed.state).toBe(state)
    first.remove()
    second.remove()
  })

  it('keeps the markers while focus is in an overlay of the editor, and drops them once it leaves for nowhere', async () => {
    const ed = createEditor(BOLD)
    ed.commands.setTextSelection(9)
    const overlay = document.createElement('div')
    overlay.setAttribute('data-editor-portal', '')
    const url = document.createElement('input')
    overlay.append(url)
    document.body.append(overlay)
    url.focus()
    expect(markers(ed)).toEqual(['**', '**'])
    url.blur()
    await Promise.resolve()
    expect(markers(ed)).toEqual([])
    overlay.remove()
  })

  // Removing a focused node view's DOM (an image's resize handle) fires focusout inside
  // ProseMirror's own view update, where a dispatch corrupts the view tree.
  it('draws after focus leaves for nowhere, never inside the focusout itself', async () => {
    const ed = createEditor(BOLD)
    ed.commands.setTextSelection(9)
    const dispatch = vi.spyOn(ed.view, 'dispatch')
    ed.view.dom.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: null }))
    expect(dispatch).not.toHaveBeenCalled()
    await Promise.resolve()
    expect(dispatch).toHaveBeenCalledTimes(1)
    expect(markers(ed)).toEqual([])
  })

  it('draws nothing new while the mouse button is down, and the caret’s markers once it is released', () => {
    vi.useFakeTimers()
    const ed = createEditor(BOLD)
    ed.view.posAtCoords = () => null
    ed.commands.setTextSelection(14)
    ed.view.dom.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }))
    // The press puts the caret in the bold: nothing is drawn under the pointer.
    ed.commands.setTextSelection(9)
    expect(markers(ed)).toEqual([])
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    vi.runAllTimers()
    expect(markers(ed)).toEqual(['**', '**'])
  })

  it('draws no markers for the range a drag selects, during the press or after it (#7040)', () => {
    vi.useFakeTimers()
    const ed = createEditor(BOLD)
    ed.view.posAtCoords = () => null
    ed.commands.setTextSelection(2)
    ed.view.dom.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }))
    // A drag from `p|lain` into the bold.
    ed.commands.setTextSelection({ from: 2, to: 9 })
    expect(markers(ed)).toEqual([])
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    vi.runAllTimers()
    expect(markers(ed)).toEqual([])
  })

  // Every editor on the page hears a release anywhere: one not pressed on gets no transaction.
  it('dispatches nothing for a release whose press was not on the editor', () => {
    vi.useFakeTimers()
    const ed = createEditor(BOLD)
    ed.commands.setTextSelection(9)
    expect(markers(ed)).toEqual(['**', '**'])
    const state = ed.state
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    vi.runAllTimers()
    expect(ed.state).toBe(state)
  })

  it('a press whose release never comes ends when focus leaves for another window', () => {
    const ed = createEditor(BOLD)
    ed.view.posAtCoords = () => null
    ed.view.dom.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }))
    ed.view.dom.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: null }))
    ed.view.dom.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    ed.commands.setTextSelection(9)
    expect(markers(ed)).toEqual(['**', '**'])
  })

  // A native drag of the selected text, and a context menu on macOS' Ctrl+click, send no mouseup.
  it.each(['dragstart', 'contextmenu'])(
    'a %s ends the press whose mouseup does not come, and the selection’s markers are drawn',
    (eventType) => {
      vi.useFakeTimers()
      const ed = createEditor(BOLD)
      ed.view.posAtCoords = () => null
      ed.view.dom.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }))
      ed.commands.setTextSelection(9)
      expect(markers(ed)).toEqual([])
      ed.view.dom.dispatchEvent(new Event(eventType, { bubbles: true }))
      vi.runAllTimers()
      expect(markers(ed)).toEqual(['**', '**'])
    },
  )

  it('takes its document listeners off with the editor', () => {
    const eventTypes = ['focusin', 'focusout', 'mouseup', 'dragstart', 'contextmenu']
    const added = vi.spyOn(document, 'addEventListener')
    const removed = vi.spyOn(document, 'removeEventListener')
    const ed = createEditor(BOLD)
    const ours = added.mock.calls.filter(([name]) => eventTypes.includes(name))
    expect(ours.map(([name]) => name).toSorted()).toEqual(eventTypes.toSorted())
    ed.destroy()
    for (const [name, listener] of ours) expect(removed).toHaveBeenCalledWith(name, listener)
    added.mockRestore()
    removed.mockRestore()
  })

  it('crossing a marker adds no undo step', () => {
    const ed = createEditor(BOLD)
    type(ed, 'x')
    const depth = undoDepth(ed.state)
    ed.commands.setTextSelection(11)
    pressKey(ed, 'ArrowRight')
    pressKey(ed, 'ArrowLeft')
    expect(undoDepth(ed.state)).toBe(depth)
  })

  it('reveals both marks of bold inside italic', () => {
    const ed = createEditor('*a **b** c*')
    // `a b c` is 1..6; the caret after `b`.
    ed.commands.setTextSelection(4)
    expect(ed.view.dom.textContent).toBe('*a **b** c*')
  })

  it('orders markers sharing a position as the serializer writes them', () => {
    // Opens outermost first, closes innermost first.
    const longer = createEditor('~~**one** two~~')
    longer.commands.setTextSelection(2)
    expect(longer.view.dom.textContent).toBe('~~**one** two~~')
    longer.destroy()
    const nested = createEditor('***both***')
    nested.commands.setTextSelection(3)
    expect(markers(nested)).toEqual(['**', '*', '*', '**'])
    // A close before the open beside it.
    const adjacent = createEditor('**a**~~b~~')
    adjacent.commands.setTextSelection(2)
    expect(adjacent.view.dom.textContent).toBe('**a**~~b~~')
  })

  it('never puts a marker into the document or the stored Markdown', () => {
    const source = 'a **bold** _it_ `code` ~~gone~~ z'
    const ed = createEditor(source)
    const before = markdown(ed)
    // A caret in each mark in turn reveals its markers.
    const revealed: string[] = []
    for (const word of ['bold', 'it', 'code', 'gone']) {
      ed.commands.setTextSelection(ed.state.doc.textContent.indexOf(word) + 2)
      revealed.push(...markers(ed))
      expect(markdown(ed)).toBe(before)
      expect(ed.state.doc.textContent).toBe('a bold it code gone z')
    }
    expect(revealed).toEqual(['**', '**', '*', '*', '`', '`', '~~', '~~'])
  })

  it('draws the markers from the first state, before any edit', () => {
    // The initial caret is at the block start, inside the opening marker.
    const ed = createEditor('**bold** rest')
    expect(markers(ed)).toEqual(['**', '**'])
  })

  it('keeps the drawn markers when the caret moves inside the same run', () => {
    const ed = createEditor(BOLD)
    ed.commands.setTextSelection(8)
    const before = [...ed.view.dom.querySelectorAll('.md-reveal-marker')]
    ed.commands.setTextSelection(9)
    const after = [...ed.view.dom.querySelectorAll('.md-reveal-marker')]
    expect(after).toHaveLength(2)
    expect(after[0]).toBe(before[0])
    expect(after[1]).toBe(before[1])
  })

  it('hides each marker from screen readers and in-page find', () => {
    const ed = createEditor(BOLD)
    ed.commands.setTextSelection(9)
    const drawn = [...ed.view.dom.querySelectorAll('[data-testid="md-reveal-marker"]')]
    expect(drawn).toHaveLength(2)
    for (const marker of drawn) {
      expect(marker.getAttribute('aria-hidden')).toBe('true')
      expect(marker.hasAttribute('data-find-skip')).toBe(true)
    }
  })

  it('leaves modified keys and other keys to the editor, even beside a marker', () => {
    const ed = createEditor(BOLD)
    // `plain **bold|** end`: the closing marker is after the caret.
    ed.commands.setTextSelection(11)
    for (const modifier of ['shiftKey', 'ctrlKey', 'metaKey', 'altKey'] as const) {
      expect(pressKey(ed, 'ArrowRight', { [modifier]: true })).toBe(false)
      expect(pressKey(ed, 'Delete', { [modifier]: true })).toBe(false)
    }
    expect(pressKey(ed, 'x')).toBe(false)
    expect(markdown(ed)).toBe(BOLD)
  })

  it('Delete and Backspace act on the nearest of two markers at the caret', () => {
    const ed = createEditor('***both*** after')
    // `***both|***`: both closing markers after the caret, italic's nearest.
    ed.commands.setTextSelection(5)
    expect(pressKey(ed, 'Delete')).toBe(true)
    expect(markdown(ed)).toBe('**both** after')
    ed.commands.undo()
    ed.commands.setTextSelection(5)
    // `***both***|`: both before the caret, bold's nearest.
    pressKey(ed, 'ArrowRight')
    pressKey(ed, 'ArrowRight')
    expect(pressKey(ed, 'Backspace')).toBe(true)
    expect(markdown(ed)).toBe('*both* after')
  })

  it('Delete and Backspace act on the nearest of two opening markers at the caret', () => {
    // `a |**~~x~~**`: both opening markers after the caret, bold's nearest.
    const outside = createEditor('a **~~x~~**')
    outside.commands.setTextSelection(3)
    expect(pressKey(outside, 'Delete')).toBe(true)
    expect(markdown(outside)).toBe('a ~~x~~')
    // `**~~|x~~** after`: both before the caret at the block start, strike's nearest.
    const inside = createEditor('**~~x~~** after')
    inside.commands.setTextSelection(1)
    expect(pressKey(inside, 'Backspace')).toBe(true)
    expect(markdown(inside)).toBe('**x** after')
  })

  it('places only the markers at the caret by its stored marks', () => {
    const ed = createEditor('**~~both~~** after')
    ed.commands.setTextSelection(3)
    // Typing at the caret leaves the bold; the run's own end still closes strike first.
    ed.commands.toggleBold()
    expect(ed.view.dom.textContent).toBe('**~~both~~** after')
  })

  it('reveals a highlight’s == around the caret, and typing at its end stays in it until the arrow crosses it', () => {
    const ed = createEditor('==hi== z', [Highlight])
    ed.commands.setTextSelection(2)
    expect(markers(ed)).toEqual(['==', '=='])
    // `==hi|==`: inside the highlight's end.
    ed.commands.setTextSelection(3)
    typeKey(ed, 'a')
    expect(markdown(ed)).toBe('==hia== z')
    expect(pressKey(ed, 'ArrowRight')).toBe(true)
    typeKey(ed, 'b')
    expect(markdown(ed)).toBe('==hia==b z')
  })

  it('reveals a coloured highlight’s emoji with its opening == (#6759)', () => {
    const ed = createEditor('==🔴hi== z', [HighlightWithShortcut])
    ed.commands.setTextSelection(2)
    expect(markers(ed)).toEqual(['==🔴', '=='])
    expect(markdown(ed)).toBe('==🔴hi== z')
  })

  it('Backspace after a highlight’s opening == takes the highlight off its whole range, and undo brings it back', () => {
    const ed = createEditor('==hi== z', [Highlight])
    ed.commands.setTextSelection(1)
    expect(markers(ed)).toEqual(['==', '=='])
    expect(pressKey(ed, 'Backspace')).toBe(true)
    expect(markdown(ed)).toBe('hi z')
    ed.commands.undo()
    expect(markdown(ed)).toBe('==hi== z')
  })

  // `<u>` is HTML the serializer writes for want of a Markdown underline, not syntax to show.
  it('reveals no underline, and an arrow onto its edge is left to the editor', () => {
    const ed = createEditor('<u>hi</u> z', [Underline])
    ed.commands.setTextSelection(2)
    expect(markers(ed)).toEqual([])
    // `<u>hi</u> |z`: onto the underline's end.
    ed.commands.setTextSelection(4)
    expect(pressKey(ed, 'ArrowLeft')).toBe(false)
  })

  it('draws a marker at the edge of underlined text inside the underline, outside the bold', () => {
    const ed = createEditor('<u>**hi**</u> z', [Underline])
    ed.commands.setTextSelection(2)
    const marker = ed.view.dom.querySelector('.md-reveal-marker')
    expect(marker?.parentElement?.tagName).toBe('U')
    expect(marker?.closest('strong')).toBeNull()
  })

  it('keeps the markers in place while an IME composes, and redraws them once it ends', () => {
    vi.useFakeTimers()
    const ed = createEditor(BOLD)
    ed.commands.setTextSelection(9)
    expect(markers(ed)).toEqual(['**', '**'])
    ed.view.dom.dispatchEvent(new Event('compositionstart', { bubbles: true }))
    expect(ed.view.composing).toBe(true)
    // The caret leaves the bold run while the composition is open.
    ed.commands.setTextSelection(14)
    expect(markers(ed)).toEqual(['**', '**'])
    ed.view.dom.dispatchEvent(new Event('compositionend', { bubbles: true }))
    vi.runAllTimers()
    expect(markers(ed)).toEqual([])
  })

  it('does not redraw into a composition that starts right after one ends', () => {
    vi.useFakeTimers()
    const ed = createEditor(BOLD)
    // `plain **bold**| end`: past the closing marker, so typing carries stored marks.
    ed.commands.setTextSelection(11)
    pressKey(ed, 'ArrowRight')
    ed.view.dom.dispatchEvent(new Event('compositionstart', { bubbles: true }))
    ed.view.dom.dispatchEvent(new Event('compositionend', { bubbles: true }))
    ed.view.dom.dispatchEvent(new Event('compositionstart', { bubbles: true }))
    vi.runAllTimers()
    expect(ed.view.composing).toBe(true)
  })

  it('draws no marker from the next transaction on once the preference is turned off', () => {
    const ed = createEditor(BOLD)
    ed.commands.setTextSelection(9)
    expect(markers(ed)).toEqual(['**', '**'])
    writePreference(PREFERENCES.revealMarkdownSyntax, false)
    ed.commands.setTextSelection(10)
    expect(markers(ed)).toEqual([])
  })

  it('End asks whether the caret is on the last line, not whether it is at the text’s end', () => {
    const ed = createEditor('first **bold**')
    ed.view.endOfTextblock = (dir) => dir === 'down'
    ed.commands.setTextSelection(3)
    expect(pressKey(ed, 'End')).toBe(true)
    expect(ed.state.selection.from).toBe(11)
  })

  it('leaves Home and typing to the editor on a last line that ends in bold', () => {
    const ed = createEditor('first **bold**')
    ed.view.endOfTextblock = () => true
    ed.commands.setTextSelection(9)
    expect(pressKey(ed, 'Home')).toBe(false)
    expect(pressKey(ed, 'x')).toBe(false)
    expect(ed.state.selection.from).toBe(9)
  })

  it('an arrow leaves the block for the next one only where the view puts the caret at that edge', () => {
    // `first` 1..6; the next paragraph's text starts at 8, its `bold` 8..12.
    const ed = createEditor('first\n\n**bold** end')
    // A wrapped line: the caret is not at its edge, and the editor moves it along the line.
    ed.view.endOfTextblock = () => false
    ed.commands.setTextSelection(6)
    expect(pressKey(ed, 'ArrowRight')).toBe(false)
    expect(ed.state.selection.from).toBe(6)
    ed.view.endOfTextblock = (dir) => dir === 'right'
    expect(pressKey(ed, 'ArrowRight')).toBe(true)
    expect(ed.state.selection.from).toBe(8)
    typeKey(ed, 'x')
    expect(markdown(ed)).toBe('first\n\nx**bold** end')
  })

  it('a press of another mouse button holds nothing: the markers follow the caret', () => {
    const ed = createEditor(BOLD)
    ed.view.posAtCoords = () => null
    ed.commands.setTextSelection(2)
    ed.view.dom.dispatchEvent(new MouseEvent('mousedown', { button: 2, bubbles: true }))
    ed.commands.setTextSelection(9)
    expect(markers(ed)).toEqual(['**', '**'])
  })

  it('a right click at a marker puts the caret on its side, as a left click does', () => {
    const ed = createEditor(BOLD)
    ed.commands.setTextSelection(9)
    ed.view.posAtCoords = ({ left }) => ({ pos: Math.round(left), inside: 0 })
    layOut(ed, 11, [[10.5, 11.5]])
    const init = { button: 2, clientX: 11.2, clientY: 0, bubbles: true }
    ed.view.dom.dispatchEvent(new MouseEvent('mousedown', init))
    ed.view.dom.dispatchEvent(new MouseEvent('mouseup', init))
    type(ed, 'x')
    expect(markdown(ed)).toBe('plain **bold**x end')
  })

  it('a press off the text beside drawn markers is left to the editor', () => {
    const ed = createEditor(BOLD)
    ed.commands.setTextSelection(9)
    ed.view.posAtCoords = () => null
    expect(clickAt(ed, 9, 1)).toBe(false)
    expect(ed.state.selection.from).toBe(9)
  })

  it('a click at a marker’s centre counts the marker before the caret', () => {
    const ed = createEditor(BOLD)
    ed.commands.setTextSelection(9)
    ed.view.posAtCoords = ({ left }) => ({ pos: Math.round(left), inside: 0 })
    layOut(ed, 11, [[10.5, 11.5]])
    expect(clickAt(ed, 11, 11)).toBe(true)
    type(ed, 'x')
    expect(markdown(ed)).toBe('plain **bold**x end')
  })

  // ProseMirror ends a composition when a state with stored marks arrives, which breaks it on Android.
  it('draws nothing into an open composition when a press ends past a marker', () => {
    vi.useFakeTimers()
    const ed = createEditor(BOLD)
    ed.view.posAtCoords = () => null
    // `plain **bold**| end`: past the closing marker, so typing carries stored marks.
    ed.commands.setTextSelection(11)
    pressKey(ed, 'ArrowRight')
    ed.view.dom.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }))
    ed.view.dom.dispatchEvent(new Event('compositionstart', { bubbles: true }))
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    vi.runAllTimers()
    expect(ed.view.composing).toBe(true)
  })

  it('a press on an editor before its first edit draws nothing until the press ends', () => {
    vi.useFakeTimers()
    const host = document.createElement('div')
    document.body.append(host)
    const ed = new Editor({
      element: host,
      extensions: [Document, TaskParagraph, Text, Bold, MarkdownReveal],
      content: parse(BOLD) as unknown as Record<string, unknown>,
    })
    editors.push({ editor: ed, host })
    ed.view.posAtCoords = () => null
    ed.view.dom.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }))
    ed.commands.setTextSelection(9)
    ed.view.focus()
    expect(markers(ed)).toEqual([])
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    vi.runAllTimers()
    expect(markers(ed)).toEqual(['**', '**'])
  })
})

describe('MarkdownReveal with the preference off', () => {
  beforeEach(() => {
    writePreference(PREFERENCES.revealMarkdownSyntax, false)
  })

  it('draws no marker and leaves Delete and the arrows to the editor', () => {
    const ed = createEditor(BOLD)
    ed.commands.setTextSelection(11)
    expect(markers(ed)).toEqual([])
    expect(pressKey(ed, 'Delete')).toBe(false)
    expect(pressKey(ed, 'ArrowRight')).toBe(false)
    ed.commands.setTextSelection(12)
    expect(pressKey(ed, 'ArrowLeft')).toBe(false)
    expect(markdown(ed)).toBe(BOLD)
  })

  it('draws no # run and leaves Backspace, the arrows and # at a heading start to the editor', () => {
    const ed = createEditor('## Title')
    ed.commands.setTextSelection(1)
    expect(markers(ed)).toEqual([])
    expect(pressKey(ed, 'Backspace')).toBe(false)
    expect(pressKey(ed, 'Delete')).toBe(false)
    expect(pressKey(ed, 'ArrowLeft')).toBe(false)
    expect(typeKey(ed, '#')).toBe(false)
  })

  it('draws no link syntax and leaves the arrows at a link’s end to the editor', () => {
    const ed = createEditor('see [label](https://a.io) end')
    ed.commands.setTextSelection(10)
    expect(markers(ed)).toEqual([])
    expect(pressKey(ed, 'ArrowRight')).toBe(false)
    expect(pressKey(ed, 'Delete')).toBe(false)
  })

  it('leaves End to the browser at the end of a line ending in bold', () => {
    const ed = createEditor('first **bold**')
    ed.view.endOfTextblock = () => true
    ed.commands.setTextSelection(9)
    expect(pressKey(ed, 'End')).toBe(false)
  })
})

// `## Title`: the heading's text starts at 1, so `Title` is 1..6.
const HEADING = '## Title'

describe('MarkdownReveal for headings', () => {
  beforeEach(() => {
    writePreference(PREFERENCES.revealMarkdownSyntax, true)
  })

  it('shows each level’s # run at the start of the line while the caret is in the heading', () => {
    for (let level = 1; level <= 6; level++) {
      const ed = createEditor(`${'#'.repeat(level)} Title`)
      ed.commands.setTextSelection(4)
      expect(markers(ed)).toEqual([`${'#'.repeat(level)} `])
      expect(ed.view.dom.textContent).toBe(`${'#'.repeat(level)} Title`)
    }
  })

  it('hides the # run once the caret leaves the heading', () => {
    // `Title` is 1..6, then the paragraph `body` from 8.
    const ed = createEditor(`${HEADING}\n\nbody`)
    ed.commands.setTextSelection(3)
    expect(markers(ed)).toEqual(['## '])
    ed.commands.setTextSelection(9)
    expect(markers(ed)).toEqual([])
  })

  it('reveals the # run of the caret’s heading, and none for a selection across headings (#7040)', () => {
    const ed = createEditor(`${HEADING}\n\n# Mid\n\n### End`)
    ed.commands.setTextSelection({ from: 3, to: ed.state.doc.content.size - 1 })
    expect(markers(ed)).toEqual([])
    ed.commands.setTextSelection(ed.state.doc.content.size - 1)
    expect(markers(ed)).toEqual(['### '])
  })

  it('Backspace after the # run lowers the heading one level, in one undo step', () => {
    const ed = createEditor(HEADING)
    type(ed, '')
    ed.commands.setTextSelection(1)
    const depth = undoDepth(ed.state)
    expect(pressKey(ed, 'Backspace')).toBe(true)
    expect(markdown(ed)).toBe('# Title')
    expect(markers(ed)).toEqual(['# '])
    expect(undoDepth(ed.state)).toBe(depth + 1)
    ed.commands.undo()
    expect(markdown(ed)).toBe(HEADING)
  })

  it('lowering a heading from right of its # run keeps the caret there, where # is text', () => {
    const ed = createEditor('### Title')
    ed.commands.setTextSelection(1)
    pressKey(ed, 'Backspace')
    expect(markerBesideCaret(ed.state, 'before')?.kind).toBe('heading')
    expect(typeKey(ed, '#')).toBe(false)
    expect(ed.state.doc.textContent).toBe('#Title')
  })

  it('Backspace after the # run of a level-1 heading makes it a paragraph', () => {
    const ed = createEditor('# Title')
    ed.commands.setTextSelection(1)
    expect(pressKey(ed, 'Backspace')).toBe(true)
    expect(markdown(ed)).toBe('Title')
    expect(ed.state.doc.firstChild?.type.name).toBe('paragraph')
    expect(markers(ed)).toEqual([])
  })

  it('a deleteContentBackward input after the # run lowers the heading and cancels the input', () => {
    const ed = createEditor(HEADING)
    ed.commands.setTextSelection(1)
    const input = new InputEvent('beforeinput', {
      inputType: 'deleteContentBackward',
      cancelable: true,
    })
    ed.view.dom.dispatchEvent(input)
    expect(input.defaultPrevented).toBe(true)
    expect(markdown(ed)).toBe('# Title')
  })

  it('leaves Backspace inside the heading text to the editor', () => {
    const ed = createEditor(HEADING)
    ed.commands.setTextSelection(3)
    expect(pressKey(ed, 'Backspace')).toBe(false)
    expect(markdown(ed)).toBe(HEADING)
  })

  it('ArrowLeft at the heading start puts the caret left of the # run, where # raises the level', () => {
    const ed = createEditor(HEADING)
    ed.commands.setTextSelection(1)
    expect(pressKey(ed, 'ArrowLeft')).toBe(true)
    expect(ed.state.selection.from).toBe(1)
    expect(markerBesideCaret(ed.state, 'after')?.kind).toBe('heading')
    expect(markerBesideCaret(ed.state, 'before')).toBeNull()

    expect(typeKey(ed, '#')).toBe(true)
    expect(markdown(ed)).toBe('### Title')
    // Still left of the run: a second `#` raises it again.
    typeKey(ed, '#')
    expect(markdown(ed)).toBe('#### Title')
    expect(ed.view.dom.textContent).toBe('#### Title')
  })

  it('raises a heading in one undo step', () => {
    const ed = createEditor(HEADING)
    type(ed, '')
    ed.commands.setTextSelection(1)
    pressKey(ed, 'ArrowLeft')
    const depth = undoDepth(ed.state)
    typeKey(ed, '#')
    expect(markdown(ed)).toBe('### Title')
    expect(undoDepth(ed.state)).toBe(depth + 1)
    ed.commands.undo()
    expect(markdown(ed)).toBe(HEADING)
  })

  it('a level change right after typing at the text start is an undo step of its own', () => {
    const ed = createEditor(HEADING)
    ed.commands.setTextSelection(1)
    type(ed, 'x')
    const depth = undoDepth(ed.state)
    ed.commands.setTextSelection(1)
    pressKey(ed, 'ArrowLeft')
    pressKey(ed, 'Delete')
    expect(markdown(ed)).toBe('# xTitle')
    expect(undoDepth(ed.state)).toBe(depth + 1)
    ed.commands.undo()
    expect(markdown(ed)).toBe('## xTitle')
  })

  it('an edit right after a level change is an undo step of its own', () => {
    const ed = createEditor(HEADING)
    ed.commands.setTextSelection(1)
    pressKey(ed, 'ArrowLeft')
    typeKey(ed, '#')
    typeKey(ed, 'x')
    expect(markdown(ed)).toBe('### xTitle')
    ed.commands.undo()
    expect(markdown(ed)).toBe('### Title')
  })

  it('undo puts the caret back left of the # run, where it was', () => {
    const ed = createEditor(HEADING)
    ed.commands.setTextSelection(1)
    pressKey(ed, 'ArrowLeft')
    typeKey(ed, '#')
    ed.commands.undo()
    expect(markdown(ed)).toBe(HEADING)
    expect(markerBesideCaret(ed.state, 'after')?.kind).toBe('heading')
    pressKey(ed, 'Delete')
    expect(markdown(ed)).toBe('# Title')
  })

  it('keeps the caret left of the # run through edits before it, and drops it where no heading starts', () => {
    // `body` is 1..5, the heading's text starts at 7.
    const ed = createEditor(`body\n\n${HEADING}`)
    ed.commands.setTextSelection(7)
    pressKey(ed, 'ArrowLeft')
    const bookmark = ed.state.selection.getBookmark()
    const insert = ed.state.tr.insertText('xx', 1)
    ed.view.dispatch(insert)
    const mapped = bookmark.map(insert.mapping)
    const outside = mapped.resolve(ed.state.doc)
    expect(isOutsideHeadingMarker(outside)).toBe(true)
    expect(outside.from).toBe(9)
    // Text typed at the heading start leaves the bookmark inside the text.
    const typed = ed.state.tr.insertText('y', 9)
    ed.view.dispatch(typed)
    const inside = mapped.map(typed.mapping).resolve(ed.state.doc)
    expect(isOutsideHeadingMarker(inside)).toBe(false)
    ed.view.dispatch(ed.state.tr.setNodeMarkup(8, ed.schema.nodes['paragraph']))
    const plain = mapped.resolve(ed.state.doc)
    expect(isOutsideHeadingMarker(plain)).toBe(false)
    expect(plain.from).toBe(9)
  })

  it('# left of a level-6 heading’s run changes nothing and types nothing', () => {
    const ed = createEditor('###### Title')
    ed.commands.setTextSelection(1)
    pressKey(ed, 'ArrowLeft')
    expect(typeKey(ed, '#')).toBe(true)
    expect(markdown(ed)).toBe('###### Title')
  })

  it('# typed right of the # run is text, as without the reveal', () => {
    const ed = createEditor(HEADING)
    ed.commands.setTextSelection(1)
    expect(typeKey(ed, '#')).toBe(false)
    expect(ed.state.doc.textContent).toBe('#Title')
  })

  it('Delete left of the # run lowers the level and keeps the caret there', () => {
    const ed = createEditor('### Title')
    ed.commands.setTextSelection(1)
    pressKey(ed, 'ArrowLeft')
    expect(pressKey(ed, 'Delete')).toBe(true)
    expect(markdown(ed)).toBe('## Title')
    expect(markerBesideCaret(ed.state, 'after')?.kind).toBe('heading')
    pressKey(ed, 'Delete')
    pressKey(ed, 'Delete')
    expect(markdown(ed)).toBe('Title')
    expect(markers(ed)).toEqual([])
    // A paragraph has no # run to be left of.
    expect(isOutsideHeadingMarker(ed.state.selection)).toBe(false)
  })

  it('ArrowRight left of the # run steps back to the text start', () => {
    const ed = createEditor(HEADING)
    ed.commands.setTextSelection(1)
    pressKey(ed, 'ArrowLeft')
    expect(pressKey(ed, 'ArrowRight')).toBe(true)
    expect(markerBesideCaret(ed.state, 'before')?.kind).toBe('heading')
    expect(typeKey(ed, '#')).toBe(false)
    expect(ed.state.doc.textContent).toBe('#Title')
  })

  it('other text typed left of the # run goes to the start of the heading text', () => {
    const ed = createEditor(HEADING)
    ed.commands.setTextSelection(1)
    pressKey(ed, 'ArrowLeft')
    expect(typeKey(ed, 'X')).toBe(false)
    expect(markdown(ed)).toBe('## XTitle')
    expect(markerBesideCaret(ed.state, 'after')).toBeNull()
  })

  it('crossing the # run adds no undo step', () => {
    const ed = createEditor(HEADING)
    type(ed, 'x')
    const depth = undoDepth(ed.state)
    ed.commands.setTextSelection(1)
    pressKey(ed, 'ArrowLeft')
    pressKey(ed, 'ArrowRight')
    expect(undoDepth(ed.state)).toBe(depth)
  })

  it('steps through the # run and the markers of bold at the heading start one at a time', () => {
    const ed = createEditor('## **bold** x')
    // The block start types bold: the caret is inside both.
    ed.commands.setTextSelection(1)
    expect(ed.view.dom.textContent).toBe('## **bold** x')
    expect(markers(ed)).toEqual(['## ', '**', '**'])
    expect(ed.view.dom.querySelector('.md-reveal-marker')?.closest('strong')).toBeNull()
    pressKey(ed, 'ArrowLeft')
    expect(markerBesideCaret(ed.state, 'before')?.kind).toBe('heading')
    pressKey(ed, 'ArrowLeft')
    expect(markerBesideCaret(ed.state, 'after')?.kind).toBe('heading')
    typeKey(ed, '#')
    expect(markdown(ed)).toBe('### **bold** x')
    // Left of everything, other text is plain at the start of the heading.
    pressKey(ed, 'ArrowRight')
    type(ed, 'X')
    expect(markdown(ed)).toBe('### X**bold** x')
  })

  it('lowering a heading keeps the caret outside the bold it was outside of', () => {
    const ed = createEditor('## **bold** x')
    ed.commands.setTextSelection(1)
    pressKey(ed, 'ArrowLeft')
    pressKey(ed, 'Backspace')
    expect(markdown(ed)).toBe('# **bold** x')
    type(ed, 'X')
    expect(markdown(ed)).toBe('# X**bold** x')
  })

  it('Backspace in an empty heading lowers it, then leaves an empty paragraph', () => {
    const ed = createEditor('## ')
    ed.commands.setTextSelection(1)
    expect(ed.view.dom.textContent).toBe('## ')
    pressKey(ed, 'Backspace')
    expect(ed.state.doc.firstChild?.attrs['level']).toBe(1)
    pressKey(ed, 'Backspace')
    expect(ed.state.doc.firstChild?.type.name).toBe('paragraph')
    expect(pressKey(ed, 'Backspace')).toBe(false)
  })

  it('hides the # run from screen readers and in-page find', () => {
    const ed = createEditor(HEADING)
    ed.commands.setTextSelection(3)
    const marker = ed.view.dom.querySelector('[data-testid="md-reveal-marker"]')
    expect(marker?.getAttribute('aria-hidden')).toBe('true')
    expect(marker?.hasAttribute('data-find-skip')).toBe(true)
    expect(marker?.closest('h2')).not.toBeNull()
  })

  it('never puts the # run into the document or the stored Markdown', () => {
    const ed = createEditor(HEADING)
    ed.commands.setTextSelection(3)
    expect(markers(ed)).toEqual(['## '])
    expect(ed.state.doc.textContent).toBe('Title')
    expect(markdown(ed)).toBe(HEADING)
  })

  it('a click left of the # run puts the caret there, and right of it at the text start', () => {
    const ed = createEditor('## **bold** x')
    ed.commands.setTextSelection(3)
    // jsdom lays nothing out: every marker's box is at x 0, and the click lands at the heading start.
    ed.view.posAtCoords = () => ({ pos: 1, inside: -1 })
    clickAt(ed, 1, -1)
    expect(markerBesideCaret(ed.state, 'after')?.kind).toBe('heading')
    typeKey(ed, '#')
    expect(markdown(ed)).toBe('### **bold** x')

    ed.commands.setTextSelection(3)
    clickAt(ed, 1, 1)
    expect(markerBesideCaret(ed.state, 'before')?.text).toBe('**')
  })

  it('a click where no marker is drawn is left to the editor', () => {
    const ed = createEditor(BOLD)
    ed.commands.setTextSelection(9)
    ed.view.posAtCoords = () => ({ pos: 9, inside: -1 })
    expect(clickAt(ed, 9, 1)).toBe(false)
  })

  it('a click at markers a composition froze is left to the editor', () => {
    const ed = createEditor(BOLD)
    ed.commands.setTextSelection(14)
    ed.view.dom.dispatchEvent(new Event('compositionstart', { bubbles: true }))
    // The state now reveals the bold's markers; the frozen view draws none.
    ed.commands.setTextSelection(9)
    expect(markers(ed)).toEqual([])
    ed.view.posAtCoords = () => ({ pos: 11, inside: -1 })
    expect(clickAt(ed, 11, 1)).toBe(false)
  })

  it('a click between the # run and an opening bold marker puts the caret between them', () => {
    const ed = createEditor('## **bold** x')
    ed.commands.setTextSelection(3)
    ed.view.posAtCoords = () => ({ pos: 1, inside: -1 })
    // Drawn `## ` over 0..20 and `**` over 20..30: a click at 22 is right of the run, left of the `**`.
    layOut(ed, 1, [
      [0, 20],
      [20, 30],
    ])
    expect(clickAt(ed, 1, 22)).toBe(true)
    type(ed, 'X')
    expect(markdown(ed)).toBe('## X**bold** x')
  })

  it('a click between two closing markers puts the caret between them, in the order drawn', () => {
    const ed = createEditor('***both*** x')
    ed.commands.setTextSelection(3)
    ed.view.posAtCoords = () => ({ pos: 5, inside: -1 })
    // Drawn `*` over 0..10 and `**` over 10..30: a click at 15 is past italic's close, before bold's.
    layOut(ed, 5, [
      [0, 10],
      [10, 30],
    ])
    expect(clickAt(ed, 5, 15)).toBe(true)
    type(ed, 'X')
    expect(markdown(ed)).toBe('***both*X** x')
  })

  it('a click between two opening markers puts the caret between them, in the order drawn', () => {
    const ed = createEditor('***both*** x')
    ed.commands.setTextSelection(3)
    ed.view.posAtCoords = () => ({ pos: 1, inside: -1 })
    // Drawn `**` over 0..20 and `*` over 20..30: a click at 22 is past bold's open, before italic's.
    layOut(ed, 1, [
      [0, 20],
      [20, 30],
    ])
    expect(clickAt(ed, 1, 22)).toBe(true)
    type(ed, 'X')
    expect(markdown(ed)).toBe('**X*both*** x')
  })

  it('a click at a closing bold marker in a heading leaves the # run where it is', () => {
    // `## **a** x`: `a` is 1..2, so its markers sit at 1 and 2 and the `#` run at 1.
    const ed = createEditor('## **a** x')
    ed.commands.setTextSelection(2)
    ed.view.posAtCoords = () => ({ pos: 2, inside: -1 })
    layOut(ed, 2, [[0, 10]])
    expect(clickAt(ed, 2, 20)).toBe(true)
    expect(isOutsideHeadingMarker(ed.state.selection)).toBe(false)
    expect(markerBesideCaret(ed.state, 'before')?.text).toBe('**')
    expect(markerBesideCaret(ed.state, 'after')).toBeNull()
  })

  it('a Ctrl+Click at a marker is left to the link it may open', () => {
    const ed = createEditor('see [label](https://a.io) end')
    ed.commands.setTextSelection(7)
    ed.view.posAtCoords = () => ({ pos: 10, inside: -1 })
    expect(clickAt(ed, 10, 1, { ctrlKey: true })).toBe(false)
    expect(clickAt(ed, 10, 1)).toBe(true)
  })

  it('keeps the # run in place while an IME composes, and redraws once it ends', () => {
    vi.useFakeTimers()
    const ed = createEditor(`${HEADING}\n\nbody`)
    ed.commands.setTextSelection(3)
    ed.view.dom.dispatchEvent(new Event('compositionstart', { bubbles: true }))
    expect(ed.view.composing).toBe(true)
    // The caret leaves the heading while the composition is open.
    ed.commands.setTextSelection(9)
    expect(markers(ed)).toEqual(['## '])
    ed.view.dom.dispatchEvent(new Event('compositionend', { bubbles: true }))
    vi.runAllTimers()
    expect(markers(ed)).toEqual([])
  })
})

// `see [label](https://a.io) end`: `label` is 5..10, ` end` 10..14.
const LINK = 'see [label](https://a.io) end'

describe('MarkdownReveal for external links', () => {
  beforeEach(() => {
    writePreference(PREFERENCES.revealMarkdownSyntax, true)
  })

  it('shows [ and ](url) around the label while the caret is in it', () => {
    const ed = createEditor(LINK)
    ed.commands.setTextSelection(7)
    expect(markers(ed)).toEqual(['[', '](https://a.io)'])
    expect(ed.view.dom.textContent).toBe(LINK)
    ed.commands.setTextSelection(12)
    expect(markers(ed)).toEqual([])
  })

  it('reveals nothing around a bare URL, which the serializer writes as it is', () => {
    const ed = createEditor('go https://a.io now')
    ed.commands.setTextSelection(8)
    expect(ed.state.doc.nodeAt(7)?.marks.map((m) => m.type.name)).toEqual(['link'])
    expect(markers(ed)).toEqual([])
    expect(pressKey(ed, 'Backspace')).toBe(false)
  })

  it('reveals a link whose text is its URL when the text carries emphasis', () => {
    const ed = createEditor('go [**https://a.io**](https://a.io)')
    ed.commands.setTextSelection(8)
    expect(markers(ed)).toEqual(['[', '**', '**', '](https://a.io)'])
  })

  it('reveals a link whose text is its URL when the URL is not one the parser autolinks', () => {
    const ed = createEditor('go [a.io](a.io)')
    ed.commands.setTextSelection(5)
    expect(markers(ed)).toEqual(['[', '](a.io)'])
  })

  it('Delete before [ unlinks the label, in one undo step', () => {
    const ed = createEditor(LINK)
    type(ed, '')
    // `see |[label`: typing at the label start does not link, so the caret is outside.
    ed.commands.setTextSelection(5)
    const depth = undoDepth(ed.state)
    expect(pressKey(ed, 'Delete')).toBe(true)
    expect(markdown(ed)).toBe('see label end')
    expect(undoDepth(ed.state)).toBe(depth + 1)
    ed.commands.undo()
    expect(markdown(ed)).toBe(LINK)
  })

  it('Backspace after [ unlinks the label', () => {
    const ed = createEditor(LINK)
    ed.commands.setTextSelection(5)
    expect(pressKey(ed, 'ArrowRight')).toBe(true)
    expect(pressKey(ed, 'Backspace')).toBe(true)
    expect(markdown(ed)).toBe('see label end')
  })

  it('Delete before ](url) unlinks the label', () => {
    const ed = createEditor(LINK)
    ed.commands.setTextSelection(10)
    expect(pressKey(ed, 'Delete')).toBe(true)
    expect(markdown(ed)).toBe('see label end')
  })

  it('Backspace after ](url) unlinks the label', () => {
    const ed = createEditor(LINK)
    // `see [label](url) |end`, then ArrowLeft onto the link's end from outside it.
    ed.commands.setTextSelection(11)
    expect(pressKey(ed, 'ArrowLeft')).toBe(true)
    expect(ed.state.selection.from).toBe(10)
    expect(pressKey(ed, 'Backspace')).toBe(true)
    expect(markdown(ed)).toBe('see label end')
  })

  it('unlinks every character of a label that changes formatting inside', () => {
    const ed = createEditor('see [a **b** c](https://a.io) end')
    ed.commands.setTextSelection(5)
    pressKey(ed, 'Delete')
    expect(markdown(ed)).toBe('see a **b** c end')
  })

  it('draws the link’s own brackets outside the link and the bold markers inside it', () => {
    const ed = createEditor('see [**b**](https://a.io) end')
    ed.commands.setTextSelection(6)
    expect(markers(ed)).toEqual(['[', '**', '**', '](https://a.io)'])
    const drawn = [...ed.view.dom.querySelectorAll('.md-reveal-marker')]
    expect(drawn.map((el) => el.closest('a') !== null)).toEqual([false, true, true, false])
  })

  it('crosses the closing bold marker, then ](url), one at a time', () => {
    const ed = createEditor('see [**b**](https://a.io) end')
    // `see [**b|**](url)`: inside both.
    ed.commands.setTextSelection(6)
    expect(pressKey(ed, 'ArrowRight')).toBe(true)
    expect(markerBesideCaret(ed.state, 'after')?.text).toBe('](https://a.io)')
    expect(pressKey(ed, 'ArrowRight')).toBe(true)
    expect(markerBesideCaret(ed.state, 'before')?.text).toBe('](https://a.io)')
    expect(ed.state.selection.from).toBe(6)
    type(ed, 'X')
    expect(markdown(ed)).toBe('see [**b**](https://a.io)X end')
  })

  it('ArrowRight at the end of the label steps past ](url), so typing there is not linked', () => {
    const ed = createEditor(LINK)
    ed.commands.setTextSelection(10)
    expect(pressKey(ed, 'ArrowRight')).toBe(true)
    expect(ed.state.selection.from).toBe(10)
    expect(ed.view.dom.textContent).toBe(LINK)
    type(ed, 'X')
    expect(markdown(ed)).toBe('see [label](https://a.io)X end')
  })

  it('ArrowRight at the end of a label that ends the block steps past ](url), typing no space', () => {
    // The link's own ArrowRight would leave it there by typing a space (TipTap's `exitable`).
    const ed = createEditor('see [label](https://a.io)')
    ed.commands.setTextSelection(10)
    expect(pressKey(ed, 'ArrowRight')).toBe(true)
    expect(markdown(ed)).toBe('see [label](https://a.io)')
    type(ed, 'X')
    expect(markdown(ed)).toBe('see [label](https://a.io)X')
  })

  it('ArrowLeft past ](url) steps back inside the link', () => {
    const ed = createEditor(LINK)
    ed.commands.setTextSelection(11)
    pressKey(ed, 'ArrowLeft')
    expect(pressKey(ed, 'ArrowLeft')).toBe(true)
    expect(ed.state.selection.from).toBe(10)
    type(ed, 'X')
    expect(markdown(ed)).toBe('see [labelX](https://a.io) end')
  })

  it('past ](url), typing keeps the emphasis that runs on beyond the link', () => {
    // `a` is bold and linked, ` b` bold: the bold runs on past the link's end at 2.
    const ed = createEditor('**[a](https://a.io) b**')
    ed.commands.setTextSelection(2)
    expect(pressKey(ed, 'ArrowRight')).toBe(true)
    type(ed, 'X')
    expect(ed.state.doc.nodeAt(2)?.text).toBe('X b')
    expect(ed.state.doc.nodeAt(2)?.marks.map((m) => m.type.name)).toEqual(['bold'])
  })

  it('keeps the link markers in place while an IME composes in the text', () => {
    vi.useFakeTimers()
    const ed = createEditor(LINK)
    ed.commands.setTextSelection(7)
    ed.view.dom.dispatchEvent(new Event('compositionstart', { bubbles: true }))
    ed.commands.setTextSelection(12)
    expect(markers(ed)).toEqual(['[', '](https://a.io)'])
    ed.view.dom.dispatchEvent(new Event('compositionend', { bubbles: true }))
    vi.runAllTimers()
    expect(markers(ed)).toEqual([])
  })

  it('shows a heading’s # run and its link’s syntax together', () => {
    const ed = createEditor('## see [x](https://a.io)')
    ed.commands.setTextSelection(6)
    expect(markers(ed)).toEqual(['## ', '[', '](https://a.io)'])
  })
})

describe('MarkdownReveal beside a list marker', () => {
  beforeEach(() => {
    writePreference(PREFERENCES.revealMarkdownSyntax, true)
  })

  /** Every revealed marker drawn, in document order, as the user reads them after the list marker. */
  function followsListMarker(ed: Editor): boolean[] {
    const listMarker = ed.view.dom.querySelector('.list-marker')
    if (!listMarker) throw new Error('no list marker is drawn')
    return [...ed.view.dom.querySelectorAll('.md-reveal-marker')].map(
      (el) => (listMarker.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
    )
  }

  it('draws the syntax revealed at a block’s start after its list marker, whichever side of the caret', () => {
    for (const [source, caret, drawn] of [
      ['**bold** rest', 3, 2],
      ['[label](https://a.io) rest', 3, 2],
    ] as const) {
      const ed = createEditor(source, [ListMarkerDecoration])
      ed.view.dispatch(setListMarkerMeta(ed.state.tr, { style: 'ordered', ordinal: 1 }))
      ed.commands.setTextSelection(caret)
      expect(followsListMarker(ed)).toEqual(Array(drawn).fill(true))
    }
    // Left of the `[`, the bracket is drawn past the caret: still after the list marker.
    const link = createEditor('[label](https://a.io) rest', [ListMarkerDecoration])
    link.view.dispatch(setListMarkerMeta(link.state.tr, { style: 'ordered', ordinal: 1 }))
    link.commands.setTextSelection(2)
    pressKey(link, 'ArrowLeft')
    expect(followsListMarker(link)).toEqual([true, true])
  })
})

describe('MarkdownReveal beside page, tag and block-ref chips (#5974)', () => {
  beforeEach(() => {
    writePreference(PREFERENCES.revealMarkdownSyntax, true)
  })

  const TAG = '01ARZ3NDEKTSV4RRFFQ69G5FAV'
  const PAGE = '01ARZ3NDEKTSV4RRFFQ69G5FAW'
  const SOURCE = `a #[${TAG}] [[${PAGE}]] ((${PAGE})) b`

  function chipEditor(source = SOURCE): Editor {
    // `a ` 1..3, the tag chip 3..4, ` ` 4..5, the page chip 5..6, ` ` 6..7, the block ref 7..8, ` b` 8..10.
    const ed = createEditor(source, [
      TagRef.configure({ resolveName: () => 'work' }),
      BlockLink.configure({ resolveTitle: () => 'Plan' }),
      BlockRef.configure({ resolveContent: () => 'A block' }),
    ])
    return ed
  }

  /** The editor's text as the user reads it, the chip syntax drawn included. */
  const shown = (ed: Editor): string => ed.view.dom.textContent ?? ''

  it('parses the layout the positions below assume', () => {
    const ed = chipEditor()
    expect(ed.state.doc.nodeAt(3)?.type.name).toBe('tag_ref')
    expect(ed.state.doc.nodeAt(5)?.type.name).toBe('block_link')
    expect(ed.state.doc.nodeAt(7)?.type.name).toBe('block_ref')
  })

  it.each([
    [1, 'a work Plan A block b'],
    [2, 'a work Plan A block b'],
    // Beside a chip, both of its sides are drawn, whichever side the caret is on.
    [3, 'a #work Plan A block b'],
    [4, 'a #work Plan A block b'],
    [5, 'a work [[Plan]] A block b'],
    [6, 'a work [[Plan]] A block b'],
    [7, 'a work Plan ((A block)) b'],
    [8, 'a work Plan ((A block)) b'],
    [9, 'a work Plan A block b'],
  ])('a caret at %i shows %j', (pos, expected) => {
    const ed = chipEditor()
    ed.commands.setTextSelection(pos)
    expect(shown(ed)).toBe(expected)
  })

  it('shows the syntax of a selected chip, and only the `#` of a tag', () => {
    const ed = chipEditor()
    ed.commands.setNodeSelection(3)
    expect(shown(ed)).toBe('a #work Plan A block b')
    ed.commands.setNodeSelection(5)
    expect(shown(ed)).toBe('a work [[Plan]] A block b')
    ed.commands.setNodeSelection(7)
    expect(shown(ed)).toBe('a work Plan ((A block)) b')
  })

  it('draws no syntax around a broken chip, whose label already is in it', async () => {
    const broken = () => 'deleted' as const
    const ed = createEditor(`${SOURCE} [[${PAGE}|Plan]]`, [
      TagRef.configure({ resolveName: unresolvedTagLabel, resolveStatus: broken }),
      BlockLink.configure({ resolveTitle: unresolvedBlockLabel, resolveStatus: broken }),
      BlockRef.configure({ resolveContent: unresolvedBlockRefLabel, resolveStatus: broken }),
    ])
    // A broken page link is React (`BrokenBlockLink`), which `EditorContent`
    // hosts; its name ends in the visually hidden state.
    render(createElement(EditorContent, { editor: ed }))
    const state = ` ${t('editor.brokenLinkState')}`
    await screen.findByRole('button', { name: `Plan${state}` })
    // Mounting moved the editor's DOM, and its focus with it.
    ed.view.focus()
    const plain = `a #01ARZ3ND... [[01ARZ3ND...]]${state} (( 01ARZ3ND... )) (deleted) b Plan${state}`
    for (const chip of [3, 5, 7]) {
      ed.commands.setNodeSelection(chip)
      expect(shown(ed)).toBe(plain)
    }
    // A label stands in for the unresolved title, so its syntax is drawn.
    ed.commands.setNodeSelection(11)
    expect(shown(ed)).toBe(`${plain.slice(0, -`Plan${state}`.length)}[[Plan${state}]]`)
  })

  it('draws the syntax around a chip whose target is not resolved yet', () => {
    // A just-created page: its title lands later, with no transaction to redraw.
    const ed = createEditor(`[[${PAGE}]]`, [
      BlockLink.configure({ resolveTitle: unresolvedBlockLabel, resolveStatus: () => 'active' }),
    ])
    ed.commands.setNodeSelection(1)
    expect(shown(ed)).toBe('[[[[01ARZ3ND...]]]]')
  })

  it('shows the syntax of both chips a caret sits between', () => {
    const ed = chipEditor(`#[${TAG}][[${PAGE}]]`)
    ed.commands.setTextSelection(2)
    expect(shown(ed)).toBe('#work[[Plan]]')
    ed.commands.setTextSelection(1)
    expect(shown(ed)).toBe('#workPlan')
  })

  it('draws nothing with the setting off, away from a chip, or for a range', () => {
    const ed = chipEditor()
    ed.commands.setTextSelection({ from: 3, to: 9 })
    expect(shown(ed)).toBe('a work Plan A block b')
    ed.commands.setNodeSelection(5)
    expect(shown(ed)).toBe('a work [[Plan]] A block b')
    writePreference(PREFERENCES.revealMarkdownSyntax, false)
    ed.view.dispatch(ed.state.tr)
    expect(shown(ed)).toBe('a work Plan A block b')
  })

  it('draws it aria-hidden, out of find and out of the document', () => {
    const ed = chipEditor()
    ed.commands.setNodeSelection(5)
    const drawn = [...ed.view.dom.querySelectorAll('.md-reveal-chip-marker')]
    expect(drawn.map((el) => el.textContent)).toEqual(['[[', ']]'])
    expect(drawn.map((el) => el.getAttribute('aria-hidden'))).toEqual(['true', 'true'])
    expect(drawn.map((el) => el.hasAttribute('data-find-skip'))).toEqual([true, true])
    expect(markdown(ed)).toBe(SOURCE)
    expect(markers(ed)).toEqual([])
  })

  it('leaves the arrows, Backspace and Delete at a chip as they are with the setting off', () => {
    const outcome = (on: boolean, pos: number, key: string) => {
      writePreference(PREFERENCES.revealMarkdownSyntax, on)
      const ed = chipEditor()
      ed.commands.setTextSelection(pos)
      const handled = pressKey(ed, key)
      const { from, to } = ed.state.selection
      return { handled, from, to, md: markdown(ed) }
    }
    for (const pos of [3, 4, 5, 6, 7, 8]) {
      for (const key of ['ArrowLeft', 'ArrowRight', 'Backspace', 'Delete']) {
        expect(outcome(true, pos, key)).toEqual(outcome(false, pos, key))
      }
    }
    // Backspace right of the page chip takes the chip whole.
    expect(outcome(true, 6, 'Backspace').md).toBe(`a #[${TAG}]  ((${PAGE})) b`)
  })

  it('does not change the document, the selection or the history when the syntax is drawn', () => {
    const ed = chipEditor()
    const doc = ed.state.doc
    ed.commands.setTextSelection(6)
    expect(ed.state.selection.from).toBe(6)
    expect(ed.state.selection.empty).toBe(true)
    expect(ed.state.doc.eq(doc)).toBe(true)
    expect(undoDepth(ed.state)).toBe(0)
  })

  it('draws a chip’s syntax after the closing delimiter of the bold it follows', () => {
    const ed = createEditor(`**b**[[${PAGE}]]`, [
      BlockLink.configure({ resolveTitle: () => 'Plan' }),
    ])
    ed.commands.setTextSelection(2)
    expect(shown(ed)).toBe('**b**[[Plan]]')
  })

  it('draws a chip’s closing syntax before the opening delimiter of the bold it precedes', () => {
    const ed = createEditor(`[[${PAGE}]]**b**`, [
      BlockLink.configure({ resolveTitle: () => 'Plan' }),
    ])
    ed.commands.setTextSelection(2)
    expect(shown(ed)).toBe('[[Plan]]**b**')
  })

  it('reads each chip’s status by its own id', () => {
    const OTHER = '01ARZ3NDEKTSV4RRFFQ69G5FAX'
    // Both read `#01ARZ3ND...`: the first is broken, the second not resolved yet.
    const ed = createEditor(`#[${TAG}] #[${OTHER}]`, [
      TagRef.configure({
        resolveName: unresolvedTagLabel,
        resolveStatus: (id) => (id === TAG ? 'deleted' : 'active'),
      }),
    ])
    ed.commands.setNodeSelection(1)
    expect(shown(ed)).toBe('#01ARZ3ND... #01ARZ3ND...')
    ed.commands.setNodeSelection(3)
    expect(shown(ed)).toBe('#01ARZ3ND... ##01ARZ3ND...')
  })

  it('keeps a chip’s drawn syntax as the caret moves to the chip’s other side', () => {
    const ed = chipEditor()
    ed.commands.setTextSelection(5)
    const before = [...ed.view.dom.querySelectorAll('.md-reveal-chip-marker')]
    ed.commands.setTextSelection(6)
    const after = [...ed.view.dom.querySelectorAll('.md-reveal-chip-marker')]
    expect(after.map((el) => el.textContent)).toEqual(['[[', ']]'])
    expect(after[0]).toBe(before[0])
    expect(after[1]).toBe(before[1])
  })
})

describe('MarkdownReveal for quotes, callouts, code blocks and math (#5691)', () => {
  beforeEach(() => {
    writePreference(PREFERENCES.revealMarkdownSyntax, true)
  })

  // The math node views render React and KaTeX, which the syntax drawn around them never touches.
  const constructs: AnyExtension[] = [
    CalloutBlockquote,
    CodeBlock,
    MathInline.extend({ addNodeView: () => null }),
    MathBlock.extend({ addNodeView: () => null }),
  ]

  const QUOTES = 'before\n\n> [!NOTE] first\n>\n> second\n\n> > deep\n\n> # Title\n\nafter'
  const CODE = '```ts\nlet a = 1\n```\n\nafter'

  /** The construct syntax drawn, in document order, as the user reads it: widgets, and a block's opening line. */
  function syntax(ed: Editor): string[] {
    return [
      ...ed.view.dom.querySelectorAll('.md-reveal-syntax-marker, .md-reveal-block-syntax'),
    ].flatMap((el) =>
      el.classList.contains('md-reveal-block-syntax')
        ? [el.getAttribute('data-reveal-open') ?? '']
        : [el.textContent ?? ''],
    )
  }

  /** The DOM caret is in `el`. */
  function caretIn(el: Element | null): boolean {
    const anchor = document.getSelection()?.anchorNode
    return !!el && !!anchor && el.contains(anchor)
  }

  /** The drawn syntax that reads `text`. */
  function drawn(ed: Editor, text: string): Element {
    const el = [...ed.view.dom.querySelectorAll('.md-reveal-syntax-marker')].find(
      (e) => e.textContent === text,
    )
    if (!el) throw new Error(`no ${text} is drawn`)
    return el
  }

  /** The document position of the first character of `text`. */
  function at(ed: Editor, text: string): number {
    let found = -1
    ed.state.doc.descendants((node, pos) => {
      if (found >= 0 || !node.isText) return found < 0
      const offset = node.text?.indexOf(text) ?? -1
      if (offset >= 0) found = pos + offset
      return false
    })
    if (found < 0) throw new Error(`no ${text} in the document`)
    return found
  }

  /** The DOM's caret is past `el`: typing goes where the caret is drawn, right of the syntax. */
  function caretFollows(el: Element): boolean {
    const selection = document.getSelection()
    const parent = el.parentNode
    if (!selection?.anchorNode || !parent) throw new Error('no DOM caret')
    const caret = document.createRange()
    caret.setStart(selection.anchorNode, selection.anchorOffset)
    // The point right after `el` is before the caret (-1) or is the caret (0).
    return caret.comparePoint(parent, [...parent.childNodes].indexOf(el as ChildNode) + 1) <= 0
  }

  it('shows the `>` run of the line the caret is on, a callout’s type on its first line, and hides it once the caret leaves', () => {
    const ed = createEditor(QUOTES, constructs)
    const stored = markdown(ed)
    for (const [text, expected] of [
      ['before', []],
      ['first', ['> [!NOTE] ']],
      ['second', ['> ']],
      ['deep', ['> > ']],
      ['after', []],
    ] as const) {
      ed.commands.setTextSelection(at(ed, text) + 1)
      expect(syntax(ed), text).toEqual(expected)
    }
    expect(markdown(ed)).toBe(stored)
    expect(undoDepth(ed.state)).toBe(0)
  })

  it('shows a folded callout’s fold marker after its type (#6033)', () => {
    const ed = createEditor('> [!faq]- Why?\n>\n> Because.', constructs)
    const stored = markdown(ed)
    ed.commands.setTextSelection(at(ed, 'Why?') + 1)
    expect(syntax(ed)).toEqual(['> [!FAQ]- '])
    expect(markdown(ed)).toBe(stored)
  })

  it('shows the syntax of the caret’s line, and none for a range across lines (#7040)', () => {
    const ed = createEditor(`${QUOTES}\n\n${CODE}`, constructs)
    ed.commands.setTextSelection({ from: at(ed, 'first') + 1, to: at(ed, 'deep') + 1 })
    expect(syntax(ed)).toEqual([])
    ed.commands.setTextSelection({ from: at(ed, 'Title') + 1, to: at(ed, 'a = 1') })
    expect(syntax(ed)).toEqual([])
    ed.commands.setTextSelection(at(ed, 'deep') + 1)
    expect(syntax(ed)).toEqual(['> > '])
    ed.commands.setTextSelection(at(ed, 'a = 1'))
    expect(syntax(ed)).toEqual(['```ts'])
  })

  it('draws a quote’s `>` run before the # run of the heading inside it', () => {
    const ed = createEditor(QUOTES, constructs)
    ed.commands.setTextSelection(at(ed, 'Title') + 1)
    const heading = ed.view.dom.querySelector('h1')
    expect(heading?.textContent).toBe('> # Title')
  })

  it('keeps the caret where it was, right of the `>` run, as the run comes and goes', () => {
    const ed = createEditor(QUOTES, constructs)
    const start = at(ed, 'second')
    ed.commands.setTextSelection(start)
    expect(ed.state.selection.from).toBe(start)
    expect(caretFollows(drawn(ed, '> '))).toBe(true)

    const outside = document.createElement('button')
    document.body.append(outside)
    outside.focus()
    expect(syntax(ed)).toEqual([])
    ed.view.focus()
    expect(syntax(ed)).toEqual(['> '])
    expect(ed.state.selection.from).toBe(start)
    expect(caretFollows(drawn(ed, '> '))).toBe(true)
    outside.remove()

    type(ed, 'X')
    expect(markdown(ed)).toContain('> Xsecond')
    expect(markdown(ed)).not.toContain('> > Xsecond')
  })

  it('shows a code block’s opening fence while the caret is in it, as no text in the editor, and hides it once it leaves', () => {
    const ed = createEditor(CODE, constructs)
    const stored = markdown(ed)
    ed.commands.setTextSelection(at(ed, 'a = 1'))
    expect(syntax(ed)).toEqual(['```ts'])
    // The `<pre>` draws it as generated content (editor.css): a text node there is
    // the editor's text to a browser, which reads it back and can put the caret in it.
    expect(ed.view.dom.textContent).toBe('let a = 1after')
    const pre = ed.view.dom.querySelector('pre')
    expect(pre?.getAttribute('data-reveal-open')).toBe('```ts')
    ed.commands.setTextSelection(at(ed, 'after') + 1)
    expect(syntax(ed)).toEqual([])
    expect(markdown(ed)).toBe(stored)
  })

  it('draws the fence the code block is stored with, longer than a run of backticks in it', () => {
    const ed = createEditor('````\na ``` b\n````', constructs)
    ed.commands.setTextSelection(2)
    expect(syntax(ed)).toEqual(['````'])
  })

  it('draws tildes for an info string holding a backtick, as the block is stored (#6277 C3)', () => {
    const ed = createEditor('~~~a`b\nx\n~~~', constructs)
    ed.commands.setTextSelection(2)
    expect(syntax(ed)).toEqual(['~~~a`b'])
  })

  it('draws a space before an info string that starts with a tilde, as the block is stored', () => {
    const ed = createEditor('~~~ ~`b\nx\n~~~', constructs)
    ed.commands.setTextSelection(2)
    expect(syntax(ed)).toEqual(['~~~ ~`b'])
  })

  it('keeps the caret in the code, at its start and at its end, and typing there is code', () => {
    const ed = createEditor(CODE, constructs)
    const start = at(ed, 'let')
    ed.commands.setTextSelection(start)
    expect(ed.state.selection.from).toBe(start)
    expect(caretIn(ed.view.dom.querySelector('pre'))).toBe(true)
    type(ed, 'X')

    const end = at(ed, '1') + 1
    ed.commands.setTextSelection(end)
    expect(caretIn(ed.view.dom.querySelector('pre'))).toBe(true)
    type(ed, 'Y')
    expect(markdown(ed)).toContain('```ts\nXlet a = 1Y\n```')
  })

  it('shows `$` around inline math beside the caret, and `$$` around selected display math', () => {
    const ed = createEditor('a $x^2$ b\n\n$$\ny\n$$\n\nafter', constructs)
    const stored = markdown(ed)
    // `a |$x^2$ b`, then `a $x^2$| b`.
    expect(ed.state.doc.nodeAt(3)?.type.name).toBe('math_inline')
    ed.commands.setTextSelection(3)
    expect(syntax(ed)).toEqual(['$', '$'])
    ed.commands.setTextSelection(4)
    expect(syntax(ed)).toEqual(['$', '$'])
    ed.commands.setTextSelection(2)
    expect(syntax(ed)).toEqual([])

    const display = ed.state.doc.child(1)
    expect(display.type.name).toBe('math_block')
    const pos = ed.state.doc.child(0).nodeSize
    ed.view.dispatch(ed.state.tr.setSelection(NodeSelection.create(ed.state.doc, pos)))
    expect(syntax(ed)).toEqual(['$$'])
    expect(ed.state.selection.from).toBe(pos)
    ed.commands.setTextSelection(at(ed, 'after'))
    expect(syntax(ed)).toEqual([])
    expect(markdown(ed)).toBe(stored)
    expect(undoDepth(ed.state)).toBe(0)
  })

  it('draws a quote’s syntax aria-hidden and out of in-page find', () => {
    const ed = createEditor(QUOTES, constructs)
    ed.commands.setTextSelection(at(ed, 'second') + 1)
    const run = drawn(ed, '> ')
    expect(run.getAttribute('aria-hidden')).toBe('true')
    expect(run.hasAttribute('data-find-skip')).toBe(true)
  })

  it('keeps the syntax in place while an IME composes, and redraws it once it ends', () => {
    vi.useFakeTimers()
    const ed = createEditor(QUOTES, constructs)
    ed.commands.setTextSelection(at(ed, 'second') + 1)
    expect(syntax(ed)).toEqual(['> '])
    ed.view.dom.dispatchEvent(new Event('compositionstart', { bubbles: true }))
    ed.commands.setTextSelection(at(ed, 'after') + 1)
    expect(syntax(ed)).toEqual(['> '])
    ed.view.dom.dispatchEvent(new Event('compositionend', { bubbles: true }))
    vi.runAllTimers()
    expect(syntax(ed)).toEqual([])
  })

  it('draws a callout’s type left to right whatever the block’s direction, and a mark’s marker in it', () => {
    const ed = createEditor(`${QUOTES}\n\n**bold**`, constructs)
    ed.commands.setTextSelection(at(ed, 'first') + 1)
    expect(drawn(ed, '> [!NOTE] ').getAttribute('dir')).toBe('ltr')
    ed.commands.setTextSelection(at(ed, 'bold') + 1)
    expect(ed.view.dom.querySelector('.md-reveal-marker')?.hasAttribute('dir')).toBe(false)
  })

  it('keeps the drawn `>` run as the caret moves along its line', () => {
    const ed = createEditor(QUOTES, constructs)
    ed.commands.setTextSelection(at(ed, 'second') + 1)
    const before = drawn(ed, '> ')
    ed.commands.setTextSelection(at(ed, 'second') + 2)
    expect(drawn(ed, '> ')).toBe(before)
  })

  it('draws none with the preference off', () => {
    writePreference(PREFERENCES.revealMarkdownSyntax, false)
    const ed = createEditor(`${QUOTES}\n\n${CODE}`, constructs)
    ed.commands.setTextSelection(at(ed, 'first') + 1)
    expect(syntax(ed)).toEqual([])
    ed.commands.setTextSelection(at(ed, 'let'))
    expect(syntax(ed)).toEqual([])
  })
})

/** Every paragraph runs right to left, as `dir="auto"` resolves Hebrew text; the editor's root stays left to right. */
const RightToLeftParagraphs = Extension.create({
  name: 'rightToLeftParagraphs',
  addGlobalAttributes: () => [
    {
      types: ['paragraph'],
      attributes: { rtl: { default: true, renderHTML: () => ({ style: 'direction: rtl' }) } },
    },
  ],
})

describe('MarkdownReveal in right-to-left text under a left-to-right root, as in page mode (#7040)', () => {
  const TAG = '01ARZ3NDEKTSV4RRFFQ69G5FAV'

  function rtlEditor(source: string): Editor {
    const ed = createEditor(source, [
      RightToLeftParagraphs,
      TagRef.configure({ resolveName: () => 'work' }),
    ])
    // happy-dom lays nothing out: no arrow here is at its line's edge.
    ed.view.endOfTextblock = () => false
    return ed
  }

  // The chip 1..2, `אב` 2..4, the chip 4..5.
  const CHIPS = `#[${TAG}]אב#[${TAG}]`

  it('steps over a chip one place through the text: ArrowRight back, ArrowLeft on', () => {
    writePreference(PREFERENCES.revealMarkdownSyntax, false)
    const ed = rtlEditor(CHIPS)
    ed.commands.setTextSelection(2)
    expect(pressKey(ed, 'ArrowRight')).toBe(true)
    expect(ed.state.selection.from).toBe(1)
    ed.commands.setTextSelection(4)
    expect(pressKey(ed, 'ArrowLeft')).toBe(true)
    expect(ed.state.selection.from).toBe(5)
  })

  it('leaves an arrow through plain text, over a range, or under a right-to-left root to the editor', () => {
    writePreference(PREFERENCES.revealMarkdownSyntax, false)
    const ed = rtlEditor(CHIPS)
    ed.commands.setTextSelection(3)
    expect(pressKey(ed, 'ArrowLeft')).toBe(false)
    expect(pressKey(ed, 'ArrowRight')).toBe(false)
    ed.commands.setTextSelection({ from: 2, to: 3 })
    expect(pressKey(ed, 'ArrowRight')).toBe(false)
    // ProseMirror reads the root's direction, which now is the text's: it steps the right way.
    ed.view.dom.style.direction = 'rtl'
    ed.commands.setTextSelection(2)
    expect(pressKey(ed, 'ArrowRight')).toBe(false)
    expect(ed.state.selection.from).toBe(2)
  })

  it('steps past a marker drawn at the caret by one whole character, an emoji with its skin tone', () => {
    writePreference(PREFERENCES.revealMarkdownSyntax, true)
    // `**א**👍🏽ב`: `א` 1..2, the emoji 2..6, `ב` 6..7. Over the closing marker, then on.
    const on = rtlEditor('**א**👍🏽ב')
    on.commands.setTextSelection(2)
    expect(pressKey(on, 'ArrowLeft')).toBe(true)
    expect(on.state.selection.from).toBe(2)
    expect(pressKey(on, 'ArrowLeft')).toBe(true)
    expect(on.state.selection.from).toBe(6)
    // `אב👍🏽**ג**`: the emoji 3..7, `ג` 7..8. Left of the opening marker, back over the emoji.
    const back = rtlEditor('אב👍🏽**ג**')
    back.commands.setTextSelection(7)
    expect(pressKey(back, 'ArrowRight')).toBe(true)
    expect(back.state.selection.from).toBe(3)
  })

  it('stays at the block’s edge past a marker drawn there, where no character is left to step over', () => {
    writePreference(PREFERENCES.revealMarkdownSyntax, true)
    // `אב **גד**`: the bold 4..6 ends the block.
    const end = rtlEditor('אב **גד**')
    end.commands.setTextSelection(6)
    expect(pressKey(end, 'ArrowLeft')).toBe(true)
    expect(pressKey(end, 'ArrowLeft')).toBe(false)
    expect(end.state.selection.from).toBe(6)
    // `**גד** אב`: the bold 1..3 starts it.
    const start = rtlEditor('**גד** אב')
    start.commands.setTextSelection(1)
    expect(pressKey(start, 'ArrowRight')).toBe(true)
    expect(pressKey(start, 'ArrowRight')).toBe(false)
    expect(start.state.selection.from).toBe(1)
  })

  it.each([
    [5.8, 'אב **גד**x ה'],
    [6, 'אב **גד**x ה'],
    [6.2, 'אב **גדx** ה'],
  ])(
    'a click at x %d, left of a marker’s centre, on it or right of it, types %j',
    (clientX, typed) => {
      writePreference(PREFERENCES.revealMarkdownSyntax, true)
      // `אב **גד** ה`: the bold 4..6, its closing marker drawn over 5.5..6.5, left of the bold.
      const ed = rtlEditor('אב **גד** ה')
      ed.commands.setTextSelection(5)
      ed.view.posAtCoords = ({ left }) => ({ pos: Math.round(left), inside: 0 })
      layOut(ed, 6, [[5.5, 6.5]])
      expect(clickAt(ed, 6, clientX)).toBe(true)
      type(ed, 'x')
      expect(markdown(ed)).toBe(typed)
    },
  )

  it('the same click left of a marker’s centre counts it after the caret in left-to-right text', () => {
    writePreference(PREFERENCES.revealMarkdownSyntax, true)
    const eds = [rtlEditor('אב **גד** ה'), createEditor('ab **cd** e')]
    for (const ed of eds) {
      // Nothing is drawn while the editor is unfocused.
      ed.view.focus()
      ed.commands.setTextSelection(5)
      ed.view.posAtCoords = ({ left }) => ({ pos: Math.round(left), inside: 0 })
      layOut(ed, 6, [[5.5, 6.5]])
      expect(clickAt(ed, 6, 5.8)).toBe(true)
      type(ed, 'x')
    }
    expect(eds.map(markdown)).toEqual(['אב **גד**x ה', 'ab **cdx** e'])
  })
})

describe('MarkdownReveal and a double click (#6694)', () => {
  beforeEach(() => {
    writePreference(PREFERENCES.revealMarkdownSyntax, true)
    vi.useFakeTimers()
    // A browser queues `selectionchange`; happy-dom fires it at once, inside the press.
    window.addEventListener('selectionchange', hold, { capture: true })
  })

  afterEach(() => window.removeEventListener('selectionchange', hold, { capture: true }))

  const hold = (event: Event): void => event.stopImmediatePropagation()

  /** Lay the text out on one line, position `i` at x `i`: happy-dom lays nothing out. */
  function layOutLine(ed: Editor): void {
    ed.view.posAtCoords = ({ left }) => ({ pos: Math.round(left), inside: 0 })
    ed.view.coordsAtPos = (pos) => ({ left: pos, right: pos, top: 0, bottom: 10 })
  }

  /** A press at `clientX`, the `detail`th of a run of clicks; true when the editor takes it from the browser. */
  function press(ed: Editor, clientX: number, detail: number): boolean {
    const init = { button: 0, detail, clientX, clientY: 0, bubbles: true, cancelable: true }
    const event = new MouseEvent('mousedown', init)
    ed.view.dom.dispatchEvent(event)
    return event.defaultPrevented
  }

  /** The press's release, and the markers drawn after it. */
  function release(): void {
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    vi.runAllTimers()
  }

  /** A new run of clicks at `clientX`: the first puts the caret at `caret`, as the editor does, then the second press. */
  function doubleClick(ed: Editor, clientX: number, caret: number): boolean {
    vi.advanceTimersByTime(1000)
    press(ed, clientX, 1)
    ed.commands.setTextSelection(caret)
    release()
    return press(ed, clientX, 2)
  }

  const range = (ed: Editor): [number, number] => [ed.state.selection.from, ed.state.selection.to]

  it('selects the word the first click was on, once the markers that click drew moved it', () => {
    // `a *it* **bold** z`: `it` 3..5, `bold` 6..10.
    const ed = createEditor('a *it* **bold** z')
    layOutLine(ed)
    ed.commands.setTextSelection(4)
    expect(markers(ed)).toEqual(['*', '*'])
    // At `b`'s left edge, into the bold: the italic's markers give way to the bold's.
    expect(doubleClick(ed, 6, 6)).toBe(true)
    expect(range(ed)).toEqual([6, 10])
  })

  it('counts a chip as one character of the text it finds the word in', () => {
    const TAG = '01ARZ3NDEKTSV4RRFFQ69G5FAV'
    // `a `, the tag chip 3..4, ` word` with `word` 5..9.
    const ed = createEditor(`a #[${TAG}] word`, [TagRef.configure({ resolveName: () => 'work' })])
    layOutLine(ed)
    // Beside the chip, its `#` is drawn; the first click on `o` takes it away.
    ed.commands.setTextSelection(3)
    expect(doubleClick(ed, 6, 6)).toBe(true)
    expect(range(ed)).toEqual([5, 9])
  })

  it('holds the word and leaves the caret to the browser where the first click drew nothing new, and the triple click selects the line', () => {
    const ed = createEditor(BOLD)
    layOutLine(ed)
    ed.commands.setTextSelection(9)
    const { node, offset } = ed.view.domAtPos(9)
    expect(doubleClick(ed, 9, 9)).toBe(false)
    expect(range(ed)).toEqual([7, 11])
    expect(getSelection()).toMatchObject({
      isCollapsed: true,
      anchorNode: node,
      anchorOffset: offset,
    })
    release()
    expect(press(ed, 9, 3)).toBe(true)
    expect(range(ed)).toEqual([1, 15])
  })

  it.each([
    ['on a space', 6.6],
    ['past the line’s end', 15.4],
    ['before the line’s start', 0.6],
  ])(
    'selects nothing for a first click %s, and the triple click still selects the line',
    (_, x) => {
      const ed = createEditor(BOLD)
      layOutLine(ed)
      // From plain text into the bold, which draws its markers.
      ed.commands.setTextSelection(2)
      expect(doubleClick(ed, x, 9)).toBe(false)
      expect(range(ed)).toEqual([9, 9])
      release()
      expect(press(ed, x, 3)).toBe(true)
      expect(range(ed)).toEqual([1, 15])
    },
  )

  it.each([
    ['on the word', 9],
    ['on a marker drawn before the line’s first letter', 0.6],
  ])(
    'selects the line, and it alone, for a third press %s after a second it took itself',
    (_, x) => {
      const ed = createEditor(`${BOLD}\n\nnext`)
      layOutLine(ed)
      ed.commands.setTextSelection(2)
      expect(doubleClick(ed, 9, 9)).toBe(true)
      release()
      expect(press(ed, x, 3)).toBe(true)
      expect(range(ed)).toEqual([1, 15])
    },
  )

  it('leaves a third press on no line to the browser: on a divider, or where the editor finds no place', () => {
    const ed = createEditor('---\n\nnext', [HorizontalRule])
    layOutLine(ed)
    ed.commands.setTextSelection(3)
    expect(doubleClick(ed, 0, 3)).toBe(false)
    release()
    press(ed, 0, 3)
    // ProseMirror's own: the divider.
    expect(ed.state.selection).toBeInstanceOf(NodeSelection)
    ed.view.posAtCoords = () => null
    press(ed, 3, 3)
    expect(range(ed)).toEqual([0, 1])
  })

  it('keeps the word the browser selects when the editor writes its selection before reading it', () => {
    const ed = createEditor(BOLD)
    layOutLine(ed)
    ed.commands.setTextSelection(3)
    ed.view.dom.blur()
    vi.runAllTimers()
    ed.view.focus()
    press(ed, 3, 2)
    // The browser selects the word, then ProseMirror's timer from the focus runs.
    const { node } = ed.view.domAtPos(3)
    getSelection()?.setBaseAndExtent(node, 0, node, 5)
    vi.advanceTimersByTime(20)
    expect(getSelection()?.toString()).toBe('plain')
  })

  it('takes a double click above the line’s letters from the browser, which would select another word', () => {
    const ed = createEditor(BOLD)
    layOutLine(ed)
    ed.commands.setTextSelection(9)
    const rects = vi.spyOn(Range.prototype, 'getClientRects')
    onTestFinished(() => rects.mockRestore())
    rects.mockReturnValue([new DOMRect(0, 10, 50, 10)] as unknown as DOMRectList)
    expect(doubleClick(ed, 9, 9)).toBe(true)
    expect(range(ed)).toEqual([7, 11])
  })

  it('takes a press in the padding left of the text for one on the line’s first word', () => {
    const ed = createEditor(BOLD)
    layOutLine(ed)
    // The browser answers the block there, not a place in its text.
    ed.view.posAtCoords = ({ left }) => ({ pos: left < 1 ? 0 : Math.round(left), inside: -1 })
    expect(press(ed, -6, 2)).toBe(false)
    expect(range(ed)).toEqual([1, 6])
    release()

    // The first click there draws the bold's markers.
    ed.commands.setTextSelection(2)
    expect(doubleClick(ed, -6, 9)).toBe(true)
    expect(range(ed)).toEqual([1, 6])
  })

  it('selects the word the caret is on where the first press was not on this document’s text', () => {
    // The first press was on the block's static render, which the editor then replaced.
    const ed = createEditor(BOLD)
    layOutLine(ed)
    expect(press(ed, 3, 2)).toBe(false)
    expect(range(ed)).toEqual([1, 6])
    release()

    // A first click off the text, then into the bold.
    vi.advanceTimersByTime(1000)
    ed.view.posAtCoords = () => null
    press(ed, 8, 1)
    ed.commands.setTextSelection(9)
    release()
    layOutLine(ed)
    expect(press(ed, 3, 2)).toBe(true)
    expect(range(ed)).toEqual([7, 11])
    release()

    ed.commands.setTextSelection(2)
    vi.advanceTimersByTime(1000)
    press(ed, 8, 1)
    // The roving editor takes another block's document, with the caret in its bold.
    ed.commands.setContent(parse('other **words** here') as unknown as Record<string, unknown>)
    ed.commands.setTextSelection(10)
    release()
    expect(press(ed, 3, 2)).toBe(true)
    expect(range(ed)).toEqual([7, 12])
    release()

    // The first press was on the right half of the word's last letter.
    ed.commands.setTextSelection(12)
    ed.view.posAtCoords = () => null
    press(ed, 3, 1)
    release()
    layOutLine(ed)
    expect(press(ed, 3, 2)).toBe(true)
    expect(range(ed)).toEqual([7, 12])
  })
})

describe('with an Android keyboard (#8322)', () => {
  beforeEach(() => {
    writePreference(PREFERENCES.revealMarkdownSyntax, true)
    const spy = vi
      .spyOn(navigator, 'userAgent', 'get')
      .mockReturnValue('Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 Chrome/133 Mobile')
    onTestFinished(() => spy.mockRestore())
  })

  const drawn = (ed: Editor) =>
    [...ed.view.dom.querySelectorAll('[data-testid^="md-reveal"]')].map(
      (el) => el.getAttribute('data-drawn-text') ?? `text ${el.textContent}`,
    )

  it.each([
    ['bold', 'go **on**', ['text **', '**']],
    ['italic', 'go *on*', ['text *', '*']],
    ['code', 'go `on`', ['text `', '`']],
    ['strikethrough', 'go ~~on~~', ['text ~~', '~~']],
    ['a highlight', 'go ==on==', ['text ==', '==']],
    ['a link', 'go [on](https://example.com)', ['text [', '](https://example.com)']],
    ['two marks', 'go ***on***', ['text **', 'text *', '*', '**']],
  ])(
    'draws the end of %s without text, so the word before it is what is read',
    (_, line, signs) => {
      const ed = createEditor(line, [Highlight])
      ed.commands.setTextSelection(6)

      expect(drawn(ed)).toEqual(signs)
      expect(ed.view.dom.textContent).toMatch(/on$/)
      // Beside an element with no content Chromium loses the word being composed.
      expect(ed.view.dom.querySelector('[data-drawn-text]')?.innerHTML).toBe('<!---->')
    },
  )

  it.each([
    ['a heading', '## go on', 1, ['text ## ']],
    ['a quote', '> go on', 2, ['text > ']],
    ['bold', '**go** on', 1, ['text **', '**']],
  ])(
    'has text before the caret to send a Backspace for at the start of %s',
    (_, line, at, signs) => {
      const ed = createEditor(line, [CalloutBlockquote])
      ed.commands.setTextSelection(at)
      expect(drawn(ed)).toEqual(signs)
    },
  )

  /** What the keyboard makes of the line when it writes the word before the caret a letter shorter. */
  const shorten = (ed: Editor, letter: number) => {
    const { from } = ed.state.selection
    ed.view.dispatch(ed.state.tr.delete(from - letter, from).setMeta('composition', 1))
  }

  it.each([
    ['go **on** now', 'go on now', 1],
    ['go **o🥰** now', 'go o🥰 now', 2],
  ])('its Backspace on the word it took up behind %s deletes the marker', (line, plain, letter) => {
    const ed = createEditor(line)
    const caret = 5 + letter
    ed.view.dispatch(
      ed.state.tr.setSelection(TextSelection.create(ed.state.doc, caret)).setStoredMarks([]),
    )
    shorten(ed, letter)

    expect(markdown(ed)).toBe(plain)
    expect(ed.state.selection.toJSON()).toEqual({ type: 'text', anchor: caret, head: caret })
    ed.commands.undo()
    expect(markdown(ed)).toBe(line)
  })

  it.each([
    ['**form**', '**from**'],
    ['***form***', '***from***'],
    ['[form](https://example.com)', '[from](https://example.com)'],
  ])('a suggestion it puts in for the word behind %s keeps the formatting', (line, corrected) => {
    const ed = createEditor(line)
    ed.view.dispatch(
      ed.state.tr.setSelection(TextSelection.create(ed.state.doc, 5)).setStoredMarks([]),
    )
    // As ProseMirror reads it: the letters that differ, with the marks typing there carries.
    ed.view.dispatch(ed.state.tr.replaceWith(2, 4, ed.schema.text('ro')).setMeta('composition', 1))
    expect(markdown(ed)).toBe(corrected)

    ed.view.dispatch(ed.state.tr.insertText('!'))
    expect(markdown(ed)).toBe(`${corrected}!`)
  })

  it('a suggestion it puts in with a space keeps the space plain', () => {
    const ed = createEditor('**form**')
    ed.view.dispatch(
      ed.state.tr.setSelection(TextSelection.create(ed.state.doc, 5)).setStoredMarks([]),
    )
    const suggestion = ed.schema.text('rom ')
    ed.view.dispatch(ed.state.tr.replaceWith(2, 5, suggestion).setMeta('composition', 1))
    expect(ed.getHTML()).toBe('<p><strong>from</strong> </p>')
  })

  it.each([
    ['with a letter more', 'go **on**s', 6, 6, 's'],
    ['without a letter in it', 'go **n**', 4, 5, ''],
  ])('the word it took up, written %s, keeps what was formatted', (_, line, from, to, text) => {
    const ed = createEditor('go **on**')
    ed.view.dispatch(
      ed.state.tr.setSelection(TextSelection.create(ed.state.doc, 6)).setStoredMarks([]),
    )
    const tr = ed.state.tr.setMeta('composition', 1)
    ed.view.dispatch(text ? tr.insert(from, ed.schema.text(text)) : tr.delete(from, to))
    expect(markdown(ed)).toBe(line)
  })

  it('the word it took up, written as it was, changes nothing', () => {
    const ed = createEditor('go **on**')
    ed.view.dispatch(
      ed.state.tr.setSelection(TextSelection.create(ed.state.doc, 6)).setStoredMarks([]),
    )
    const same = ed.state.doc.slice(4, 6)
    ed.view.dispatch(ed.state.tr.replace(4, 6, same).setMeta('composition', 1))
    expect(markdown(ed)).toBe('go **on**')
  })

  it('a suggestion keeps the formatting when another extension answers the same change', () => {
    const Answers = Extension.create({
      name: 'answers',
      priority: 1002,
      addProseMirrorPlugins: () => [
        new Plugin({
          appendTransaction: (trs, _old, state) =>
            trs.some((tr) => tr.docChanged) ? state.tr.setMeta('answered', true) : null,
        }),
      ],
    })
    const ed = createEditor('**form**', [Answers])
    ed.view.dispatch(
      ed.state.tr.setSelection(TextSelection.create(ed.state.doc, 5)).setStoredMarks([]),
    )
    ed.view.dispatch(ed.state.tr.replaceWith(2, 4, ed.schema.text('ro')).setMeta('composition', 1))
    expect(markdown(ed)).toBe('**from**')
  })

  it('its Backspace inside the bold deletes the letter', () => {
    const ed = createEditor('go **on** now')
    ed.commands.setTextSelection(6)
    shorten(ed, 1)
    expect(markdown(ed)).toBe('go **o** now')
  })

  /** An editor after the keyboard's Backspace behind `**on**` took the marker, before the caret is put back. */
  const afterBackspace = () => {
    const ed = createEditor('go **on** now')
    ed.view.dispatch(
      ed.state.tr.setSelection(TextSelection.create(ed.state.doc, 6)).setStoredMarks([]),
    )
    const backspace = { inputType: 'deleteContentBackward', bubbles: true, cancelable: true }
    ed.view.dom.dispatchEvent(new InputEvent('beforeinput', backspace))
    expect(markdown(ed)).toBe('go on now')
    return ed
  }
  const nextTask = () => new Promise((resolve) => setTimeout(resolve))

  it('keeps the caret where the marker was when Chromium counts a letter as deleted', async () => {
    const ed = afterBackspace()
    ed.commands.setTextSelection(5)
    await nextTask()

    expect(markdown(ed)).toBe('go on now')
    expect(ed.state.selection.from).toBe(6)
  })

  it('puts the page’s caret back where the editor has not read it move', async () => {
    const ed = afterBackspace()
    const unread = (event: Event) => event.stopImmediatePropagation()
    window.addEventListener('selectionchange', unread, { capture: true })
    onTestFinished(() => window.removeEventListener('selectionchange', unread, { capture: true }))
    const moved = ed.view.domAtPos(5)
    document.getSelection()?.collapse(moved.node, moved.offset)
    expect(ed.state.selection.from).toBe(6)
    await nextTask()

    const { anchorNode, anchorOffset } = document.getSelection() as globalThis.Selection
    expect(ed.view.posAtDOM(anchorNode as Node, anchorOffset)).toBe(6)
  })

  it('changes nothing where the caret is still there', async () => {
    const ed = afterBackspace()
    const before = ed.state
    await nextTask()
    expect(ed.state).toBe(before)
  })

  it('leaves the caret to what is typed right after the Backspace', async () => {
    const ed = afterBackspace()
    type(ed, 'ly')
    await nextTask()

    expect(markdown(ed)).toBe('go only now')
    expect(ed.state.selection.from).toBe(8)
  })

  it('leaves an editor closed right after the Backspace alone', async () => {
    const ed = afterBackspace()
    const failed = vi.fn()
    const view = ed.view
    const focus = vi.spyOn(view, 'focus').mockImplementation(failed)
    ed.destroy()
    await nextTask()

    expect(failed).not.toHaveBeenCalled()
    focus.mockRestore()
  })
})
