import { fireEvent } from '@testing-library/react'
import Document from '@tiptap/extension-document'
import { BulletList, ListItem } from '@tiptap/extension-list'
import Paragraph from '@tiptap/extension-paragraph'
import Text from '@tiptap/extension-text'
import { Editor } from '@tiptap/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  keepTypedDuringPaste,
  onOneLine,
  startTypeAhead,
  type TypeAhead,
  typeInto,
  typeAheadOf,
} from '@/editor/type-ahead'
import { __resetPlatformCacheForTests } from '@/lib/platform'

let field: HTMLInputElement
let editor: Editor
let typeAhead: TypeAhead

/** Presses `keys` where the focus is; answers which of them the page was left with. */
function press(...keys: string[]): string[] {
  const target = document.activeElement ?? document.body
  return keys.filter((key) => fireEvent.keyDown(target, { key }))
}

async function focusEditor(): Promise<void> {
  editor.view.focus()
  await Promise.resolve()
}

beforeEach(() => {
  field = document.createElement('input')
  const element = document.createElement('div')
  document.body.append(field, element)
  editor = new Editor({ element, extensions: [Document, Paragraph, Text, BulletList, ListItem] })
  field.focus()
  typeAhead = startTypeAhead()
})

afterEach(() => {
  typeAhead.drop()
  editor.destroy()
  document.body.replaceChildren()
  vi.useRealTimers()
})

describe('startTypeAhead', () => {
  it('gives what was typed to the editor that takes the focus, and then hears no more', async () => {
    expect(press('P', 'a', 'x', 'Backspace', 'c', 'k')).toEqual([])
    typeAhead.handOver()
    expect(press(' ')).toEqual([])
    await focusEditor()
    expect(editor.getText()).toBe('Pack ')
    expect(press('i')).toEqual(['i'])
  })

  it('types a key once when two of them listen', async () => {
    typeAhead.handOver()
    press('P')
    startTypeAhead().handOver()
    press('a')
    await focusEditor()
    expect(editor.getText()).toBe('Pa')
  })

  it('types it as keys do, so a dash and a space start a list', async () => {
    press('-', ' ', 'm')
    typeAhead.handOver()
    await focusEditor()
    expect(editor.getHTML()).toContain('<ul><li><p>m</p></li></ul>')
  })

  it('starts a new line at Enter, but not with one before any text', async () => {
    press('Enter', 'm', 'i', 'Enter', 'e')
    typeAhead.handOver()
    await focusEditor()
    expect(editor.getText({ blockSeparator: '|' })).toBe('mi|e')
  })

  /** What an on-screen keyboard does: a key without a name, and then the letters. */
  function touchType(value: string): void {
    press('Unidentified')
    fireEvent.input(field, { target: { value } })
  }

  it('gives what an on-screen keyboard typed after the name, and leaves the name', async () => {
    typeAhead.drop()
    field.value = 'Trip'
    typeAhead = startTypeAhead()
    for (const value of ['TripP', 'TripPa', 'TripPak', 'TripPa', 'TripPack']) touchType(value)
    press('Enter')
    touchType('TripPackeat')
    typeAhead.handOver()
    await focusEditor()
    expect(editor.getText({ blockSeparator: '|' })).toBe('Pack|eat')
  })

  it('takes a change of the name itself for no text of the page', async () => {
    typeAhead.drop()
    field.value = 'Trip'
    typeAhead = startTypeAhead()
    touchType('Traps')
    typeAhead.handOver()
    await focusEditor()
    expect(editor.getText()).toBe('')
  })

  it('ends when the user goes on to another field, not when the view takes the focus', async () => {
    const view = document.createElement('main')
    view.tabIndex = -1
    const other = document.createElement('input')
    document.body.append(view, other)
    typeAhead.handOver()
    view.focus()
    expect(press('P')).toEqual([])
    other.focus()
    expect(press('a')).toEqual(['a'])
    await focusEditor()
    expect(editor.getText()).toBe('')
  })

  it('leaves the keys that type nothing, and shortcuts, to the app', () => {
    expect(press('Backspace', 'Tab', 'Escape')).toEqual(['Backspace', 'Tab', 'Escape'])
    expect(fireEvent.keyDown(field, { key: 'k', ctrlKey: true })).toBe(true)
  })

  it('keeps a letter typed with AltGr, which Windows names Ctrl and Alt', async () => {
    typeAhead.handOver()
    press('5')
    fireEvent.keyDown(field, { key: '€', ctrlKey: true, altKey: true, modifierAltGraph: true })
    await focusEditor()
    expect(editor.getText()).toBe('5€')
  })

  it('hands back what no editor took, once, and goes on after a press', async () => {
    typeAhead.drop()
    const onLeft = vi.fn()
    typeAhead = startTypeAhead('', onLeft)
    typeAhead.handOver()
    press('P')
    fireEvent.pointerDown(document.body)
    press('a')
    typeAhead.drop()
    typeAhead.drop()
    expect(onLeft.mock.calls).toEqual([['Pa']])

    typeAhead = startTypeAhead('x', onLeft)
    typeAhead.handOver()
    await focusEditor()
    typeAhead.drop()
    expect(editor.getText()).toBe('x')
    expect(onLeft).toHaveBeenCalledTimes(1)
  })

  it('gives nothing to an editor that has the focus before the page opens', async () => {
    press('P')
    await focusEditor()
    expect(editor.getText()).toBe('')
  })

  it.each([
    ['no page opens', () => typeAhead.drop()],
    ['the user presses elsewhere', () => fireEvent.pointerDown(document.body)],
    ['no editor took the focus in five seconds', () => vi.advanceTimersByTime(5000)],
  ])('ends when %s', async (_when, end) => {
    vi.useFakeTimers()
    press('P')
    typeAhead.handOver()
    end()
    expect(press('a')).toEqual(['a'])
    await focusEditor()
    expect(editor.getText()).toBe('')
  })
})

describe('typeAheadOf', () => {
  it('keeps what is typed while a line is added for that line, and stops when none is', async () => {
    typeAhead.drop()
    const adding = typeAheadOf(async () => true)
    press('P')
    expect(await adding).toBe(true)
    press('a')
    await focusEditor()
    expect(editor.getText()).toBe('Pa')

    field.focus()
    expect(await typeAheadOf(async () => false)).toBe(false)
    expect(press('x')).toEqual(['x'])
  })

  it('keeps it through the second press of a double click, which adds nothing', async () => {
    typeAhead.drop()
    void typeAheadOf(async () => true)
    fireEvent.pointerDown(document.body)
    await typeAheadOf(async () => false)
    press('P', 'a')
    await focusEditor()
    expect(editor.getText()).toBe('Pa')
  })
})

describe('keepTypedDuringPaste', () => {
  let kept: () => string
  beforeEach(() => {
    typeAhead.drop()
    editor.commands.setContent('<p>line</p>')
    editor.commands.focus('end', { scrollIntoView: false })
    editor.view.focus()
    kept = keepTypedDuringPaste(editor.view)
  })
  afterEach(() => void kept())

  it('keeps letters, Enter and Backspace, and lets go of the keys with what it kept', () => {
    expect(press('Shift', 'A', 'b', 'Backspace', 'Enter', 'Home', 'ArrowLeft', 'c')).toEqual([
      'Shift',
    ])
    fireEvent.keyDown(editor.view.dom, { key: 'Enter', shiftKey: true })
    expect(editor.getText()).toBe('line')
    expect(kept()).toBe('A\nc\v')
    expect(press('d')).toEqual(['d'])
  })

  it.each([
    ['an arrow to another line', () => press('ArrowDown')],
    ['Escape', () => press('Escape')],
    ['a press', () => [fireEvent.pointerDown(editor.view.dom)]],
    ['the focus going', () => [field.focus()]],
  ])('%s ends it, and what was typed waits for the paste', (_, act) => {
    press('a', 'b')
    act()
    editor.view.focus()
    expect(press('c')).toEqual(['c'])
    expect(editor.getText()).toBe('line')
    expect(kept()).toBe('ab')
  })

  it.each([
    ['an undo', { key: 'z', ctrlKey: true }],
    ['an accent', { key: 'Dead' }],
    ['a composed letter', { key: 'a', isComposing: true }],
  ])('%s puts what was typed where it was typed first', (_, init) => {
    press('a', 'b')
    expect(fireEvent.keyDown(editor.view.dom, init)).toBe(true)
    expect(editor.getText()).toBe('lineab')
    expect(press('c')).toEqual(['c'])
    expect(kept()).toBe('')
  })

  it('is one line where no Enter is heard', () => {
    expect(onOneLine('\na\n\vb\n')).toBe(' a b')
  })

  it('leaves the keys of a field alone', () => {
    fireEvent.keyDown(field, { key: 'a' })
    expect(kept()).toBe('')
  })
})

describe('keepTypedDuringPaste with Android’s on-screen keyboard', () => {
  let kept: () => string
  beforeEach(() => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Linux; Android 16')
    __resetPlatformCacheForTests()
    typeAhead.drop()
    editor.commands.setContent('<p>line</p>')
    editor.commands.focus('end', { scrollIntoView: false })
    editor.view.focus()
    kept = keepTypedDuringPaste(editor.view)
  })
  afterEach(() => {
    kept()
    vi.restoreAllMocks()
    __resetPlatformCacheForTests()
  })

  /** The keyboard sends `data`, and the web view writes the line as `text`, the caret at its end. */
  async function type(text: string, data: string): Promise<void> {
    const { dom } = editor.view
    const init = { data, bubbles: true }
    press('Unidentified')
    if (data) dom.dispatchEvent(new CompositionEvent('compositionstart', init))
    dom.dispatchEvent(
      new InputEvent('beforeinput', { ...init, inputType: 'insertCompositionText' }),
    )
    const line = document.createTreeWalker(dom, NodeFilter.SHOW_TEXT).nextNode() as Text
    line.data = text
    getSelection()?.collapse(line, text.length)
    dom.dispatchEvent(new InputEvent('input', init))
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
  const send = (to: HTMLElement, inputType: string, data: string | null = null) =>
    to.dispatchEvent(
      new InputEvent('beforeinput', { inputType, data, bubbles: true, cancelable: true }),
    )
  const shown = () => [editor.view.dom.textContent, editor.getText()]

  it('leaves the word in the line, unread, until it is wanted', async () => {
    await type('lineo', 'o')
    await type('lineok', 'ok')
    expect(shown()).toEqual(['lineok', 'line'])
    expect(kept()).toBe('ok')
    expect(shown()).toEqual(['line', 'line'])
    expect(editor.view.dom.getAttribute('inputmode')).toBe('text')
    await type('line!', '!')
    expect(shown()).toEqual(['line!', 'line!'])
    expect(editor.view.dom.getAttribute('inputmode')).toBe('text')
  })

  it('leaves the word in the line for an update that changes nothing in it', async () => {
    await type('lineok', 'ok')
    editor.view.dispatch(editor.state.tr)
    expect(shown()).toEqual(['lineok', 'line'])
    await type('lineoka', 'oka')
    expect(kept()).toBe('oka')
  })

  it('keeps a word once that a tap under way sends again', async () => {
    await type('lineok', 'ok')
    editor.commands.setContent('<p>pasted</p>')
    await type('pastedoka', 'oka')
    expect(kept()).toBe('oka')
  })

  it('keeps a word twice that is typed twice', async () => {
    await type('lineok', 'ok')
    editor.commands.setContent('<p>pasted</p>')
    await type('pastedo', 'o')
    await type('pastedok', 'ok')
    editor.commands.setContent('<p>pasted</p>')
    await type('pastedah', 'ah')
    expect(kept()).toBe('okokah')
  })

  it('keeps a letter twice that is typed twice, and a word behind one that is finished', async () => {
    await type('lineo', 'o')
    editor.commands.setContent('<p>pasted</p>')
    await type('pastedo', 'o')
    editor.commands.setContent('<p>pasted</p>')
    send(editor.view.dom, 'insertText', ' ')
    await type('pastedoh', 'oh')
    expect(kept()).toBe('oo oh')
  })

  const over = () => {
    const { from, to } = editor.state.selection
    return editor.state.doc.textBetween(from, to)
  }

  it('has a word sent again after the paste landed go over what was kept of it', async () => {
    await type('lineok', 'ok')
    typeInto(editor.view, kept())
    send(editor.view.dom, 'insertCompositionText', 'oka')
    expect(over()).toBe('ok')
  })

  it.each([
    ['a new word', 'ok', ['o', 'ok']],
    ['another word', 'ok', ['at']],
    ['the same letter', 'o', ['o']],
  ])('has %s go behind what was kept', async (_what, word, then) => {
    await type(`line${word}`, word)
    typeInto(editor.view, kept())
    for (const data of then) send(editor.view.dom, 'insertCompositionText', data)
    expect(over()).toBe('')
  })

  it('has a pasted text that starts like what was kept go behind it', async () => {
    await type('lineok', 'ok')
    typeInto(editor.view, kept())
    send(editor.view.dom, 'insertText', 'oka')
    expect(over()).toBe('')
  })

  it('leaves a word alone that the keyboard has selected to type on in it', async () => {
    await type('linet', 't')
    typeInto(editor.view, kept())
    editor.commands.setContent('<p>test</p>')
    editor.commands.setTextSelection(5)
    // As on a phone: the word is selected in the page, and the editor has the caret behind it.
    vi.spyOn(window, 'getSelection').mockReturnValue({ isCollapsed: false } as Selection)
    send(editor.view.dom, 'insertCompositionText', 'tests')
    expect(over()).toBe('')
  })

  it('has a word sent again go in where the caret has left what was kept of it', async () => {
    await type('lineok', 'ok')
    typeInto(editor.view, `${kept()} `)
    send(editor.view.dom, 'insertCompositionText', 'oka')
    expect(over()).toBe('')
  })

  it('keeps letters that come one by one off the line, with Backspace', () => {
    for (const letter of ['a', 'b', 'c'])
      expect(send(editor.view.dom, 'insertText', letter)).toBe(false)
    expect(send(editor.view.dom, 'deleteContentBackward')).toBe(false)
    expect(shown()).toEqual(['line', 'line'])
    expect(kept()).toBe('ab')
  })

  it('lets a letter and Backspace go behind the word that is in the line', async () => {
    await type('lineok', 'ok')
    expect(send(editor.view.dom, 'insertText', ' ')).toBe(true)
    expect(send(editor.view.dom, 'deleteContentBackward')).toBe(true)
    expect(kept()).toBe('ok')
  })

  it('keeps an Enter that has no name, behind the word that is in the line', async () => {
    expect(send(editor.view.dom, 'insertLineBreak')).toBe(false)
    await type('lineok', 'ok')
    expect(send(editor.view.dom, 'insertParagraph')).toBe(false)
    await type('linemm', 'mm')
    expect(kept()).toBe('\vok\nmm')
    expect(shown()).toEqual(['line', 'line'])
  })

  it('reads a word inside a line that starts as the text behind it does', async () => {
    editor.commands.setContent('<p>an and</p>')
    editor.commands.setTextSelection(4)
    await type('an atand', 'at')
    expect(kept()).toBe('at')
  })

  it('takes one letter for the Backspace that empties the word', async () => {
    send(editor.view.dom, 'insertText', 'a')
    await type('lineo', 'o')
    expect(send(editor.view.dom, 'deleteContentBackward')).toBe(true)
    const line = editor.view.dom.querySelector('p')?.firstChild as Text
    line.data = 'line'
    const init = { inputType: 'deleteContentBackward', bubbles: true }
    editor.view.dom.dispatchEvent(new InputEvent('input', init))
    expect(kept()).toBe('a')
  })

  it('takes the word before the caret goes to another line', async () => {
    editor.commands.setContent('<p>line</p><p>two</p>')
    editor.commands.setTextSelection(5)
    await type('lineok', 'ok')
    editor.commands.setTextSelection(10)
    expect(shown()).toEqual(['linetwo', 'line\n\ntwo'])
    expect(kept()).toBe('ok')
  })

  it('keeps on where the page then has no line for the caret', () => {
    press('a')
    editor.commands.selectAll()
    press('b')
    expect(kept()).toBe('ab')
  })

  it('has what was typed once the page is closed', () => {
    press('a')
    editor.destroy()
    const listen = vi.spyOn(document, 'addEventListener')
    expect(kept()).toBe('a')
    expect(listen).not.toHaveBeenCalled()
  })

  it('keeps the word in front of a key that has a name, and across a change of the page', async () => {
    await type('lineok', 'ok')
    press('Enter')
    await type('linea', 'a')
    editor.commands.setContent('<p>pasted</p>')
    expect(shown()).toEqual(['pasted', 'pasted'])
    await type('pastedb', 'b')
    expect(kept()).toBe('ok\nab')
    expect(shown()).toEqual(['pasted', 'pasted'])
  })

  it('leaves a field’s letters, and lines from the keyboard’s clipboard to be pasted', () => {
    const heard = vi.fn()
    for (const el of [field, editor.view.dom]) el.addEventListener('beforeinput', heard)
    send(editor.view.dom, 'insertText', 'a')
    expect(heard).not.toHaveBeenCalled()
    send(field, 'insertText', 'a')
    send(editor.view.dom, 'insertText', 'a\nb')
    expect(heard).toHaveBeenCalledTimes(2)
  })
})
