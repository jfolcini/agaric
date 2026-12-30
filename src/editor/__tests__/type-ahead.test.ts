import { fireEvent } from '@testing-library/react'
import Document from '@tiptap/extension-document'
import { BulletList, ListItem } from '@tiptap/extension-list'
import Paragraph from '@tiptap/extension-paragraph'
import Text from '@tiptap/extension-text'
import { Editor } from '@tiptap/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { startTypeAhead, type TypeAhead, typeAheadOf } from '@/editor/type-ahead'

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
