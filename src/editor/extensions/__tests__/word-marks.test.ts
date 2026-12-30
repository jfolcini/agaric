import { Editor } from '@tiptap/core'
import Document from '@tiptap/extension-document'
import { afterEach, describe, expect, it } from 'vitest'

import { serialize } from '@/editor/markdown-serializer'
import type { DocNode } from '@/editor/types'
import { type ContentExtensionOptions, contentExtensions } from '@/editor/use-roving-editor'

let ed: Editor

afterEach(() => ed.destroy())

const markdown = () => serialize(ed.getJSON() as DocNode)

function at(html: string, from: number, to = from) {
  const { text, blocks, inline } = contentExtensions({} as ContentExtensionOptions)
  ed = new Editor({ extensions: [Document, ...text, ...blocks, ...inline], content: html })
  ed.commands.setTextSelection({ from, to })
}

function press(key: string) {
  const event = new KeyboardEvent('keydown', { key, ctrlKey: true, cancelable: true })
  ed.view.someProp('handleKeyDown', (f) => f(ed.view, event))
}

describe('a mark with the caret in a word', () => {
  it.each([
    ['inside', '<p>buy milk now</p>', 7, 'buy **milk** now'],
    ['in one that is bold', '<p>buy <b>milk</b> now</p>', 7, 'buy milk now'],
    ['in one that is bold in part', '<p>buy mi<b>lk</b> now</p>', 6, 'buy **milk** now'],
    ['in one of two bold ones', '<p><b>buy milk</b> now</p>', 7, '**buy** milk now'],
    ['in an accented one', '<p>le café noir</p>', 6, 'le **café** noir'],
  ])('formats it: %s', (_, html, caret, expected) => {
    at(html, caret)
    const before = markdown()
    press('b')
    expect(markdown()).toBe(expected)
    expect(ed.state.selection.empty).toBe(true)
    expect(ed.state.selection.from).toBe(caret)
    ed.commands.undo()
    expect(markdown()).toBe(before)
  })

  it.each([
    ['before it', '<p>buy milk now</p>', 5],
    ['after it', '<p>buy milk now</p>', 9],
    ['in an empty line', '<p></p>', 1],
    ['between two spaces', '<p>a  b</p>', 3],
  ])('is on for what is typed next: %s', (_, html, caret) => {
    at(html, caret)
    const before = markdown()
    press('b')
    expect(markdown()).toBe(before)
    ed.commands.insertContent('x')
    expect(markdown()).toContain('**x**')
  })

  it('changes nothing where only the question is asked', () => {
    at('<p>buy milk now</p>', 7)
    expect(ed.can().toggleBold()).toBe(true)
    expect(ed.state.selection.from).toBe(7)
    expect(markdown()).toBe('buy milk now')
  })
})

describe('Ctrl+\\', () => {
  it('takes the formatting off the selection, but a link keeps its address', () => {
    at('<p><b>one <i>two</i></b> <u>three</u> <a href="https://x.y"><s>four</s></a></p>', 5, 20)
    press('\\')
    expect(markdown()).toBe('**one** two three [four](https://x.y)')
    ed.commands.undo()
    expect(markdown()).toBe('**one *two*** <u>three</u> [~~four~~](https://x.y)')
  })

  it('takes it off the word at the caret, and off what is typed next', () => {
    at('<p><b>buy milk</b></p>', 7)
    press('\\')
    expect(markdown()).toBe('**buy** milk')
    ed.destroy()
    at('<p></p>', 1)
    press('b')
    press('\\')
    ed.commands.insertContent('x')
    expect(markdown()).toBe('x')
  })
})
