/**
 * The keys of a selected equation: Enter and F2 open its LaTeX field, as a press on it does,
 * and a letter typed over it does nothing, where it used to replace the equation.
 */

import { Editor, type JSONContent } from '@tiptap/core'
import Document from '@tiptap/extension-document'
import Paragraph from '@tiptap/extension-paragraph'
import Text from '@tiptap/extension-text'
import type { Node as PMNode } from '@tiptap/pm/model'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { MathBlock, MathInline, MathKeys } from '@/editor/extensions/math'
import { enterOpensMath, selectedMath, writtenMath } from '@/editor/selected-math'

const opened = vi.fn()

/** The node view's rendered button, without React and KaTeX. */
const view = () => () => {
  const dom = document.createElement('span')
  const button = document.createElement('button')
  button.dataset['mathOpen'] = ''
  button.addEventListener('click', opened)
  dom.append(button)
  return { dom }
}

let editor: Editor | undefined

afterEach(() => {
  editor?.destroy()
  editor = undefined
  opened.mockClear()
})

const INLINE = {
  type: 'paragraph',
  content: [
    { type: 'text', text: 'ab' },
    { type: 'math_inline', attrs: { latex: 'x^2' } },
  ],
}
const BLOCK = { type: 'math_block', attrs: { latex: 'y' } }

function setup(...content: JSONContent[]): Editor {
  editor = new Editor({
    element: document.createElement('div'),
    extensions: [
      Document,
      Paragraph,
      Text,
      MathInline.extend({ addNodeView: view }),
      MathBlock.extend({ addNodeView: view }),
      MathKeys,
    ],
    content: { type: 'doc', content },
  })
  return editor
}

function press(ed: Editor, key: string, init: KeyboardEventInit = {}): boolean {
  const event = new KeyboardEvent('keydown', { key, ...init })
  return ed.view.someProp('handleKeyDown', (f) => f(ed.view, event)) ?? false
}

const typed = (ed: Editor, text: string): boolean => {
  const { from, to } = ed.state.selection
  return (
    ed.view.someProp('handleTextInput', (f) => f(ed.view, from, to, text, () => ed.state.tr)) ??
    false
  )
}

describe('a selected equation', () => {
  it.each([
    ['in the text', [INLINE], 3],
    ['of its own', [BLOCK], 0],
  ])('%s opens on Enter and on F2, and takes no letter', (_, content, pos) => {
    const ed = setup(...content)
    ed.commands.setNodeSelection(pos)
    expect(selectedMath(ed.state)).toBe(ed.state.doc.nodeAt(pos))

    expect(press(ed, 'Enter')).toBe(true)
    expect(opened).toHaveBeenCalledTimes(1)
    expect(press(ed, 'F2')).toBe(true)
    expect(opened).toHaveBeenCalledTimes(2)

    expect(typed(ed, 'q')).toBe(true)
  })

  it('leaves Ctrl+Enter, and any other key, to the rest', () => {
    const ed = setup(BLOCK)
    ed.commands.setNodeSelection(0)
    expect(press(ed, 'Enter', { ctrlKey: true })).toBe(false)
    expect(press(ed, 'Enter', { metaKey: true })).toBe(false)
    expect(press(ed, 'Enter', { altKey: true })).toBe(false)
    expect(press(ed, 'ArrowLeft')).toBe(false)
    expect(opened).not.toHaveBeenCalled()
  })

  it('just written leaves block mode’s Enter to the next block, until the selection leaves it', () => {
    const ed = setup(BLOCK, { type: 'paragraph' })
    ed.commands.setNodeSelection(0)
    writtenMath.add(ed.state.doc.child(0))
    expect(enterOpensMath(ed.state)).toBe(false)
    // An edit elsewhere leaves it selected, and just written.
    ed.view.dispatch(ed.state.tr.insertText('x', 2))
    expect(enterOpensMath(ed.state)).toBe(false)

    ed.commands.setTextSelection(2)
    ed.commands.setNodeSelection(0)
    expect(enterOpensMath(ed.state)).toBe(true)
  })

  it('of its own just written leaves a plain Enter to page mode, and every other key as it was', () => {
    const ed = setup(BLOCK)
    ed.commands.setNodeSelection(0)
    writtenMath.add(ed.state.doc.child(0))
    expect(press(ed, 'Enter', { shiftKey: true })).toBe(true)
    expect(press(ed, 'F2')).toBe(true)
    expect(opened).toHaveBeenCalledTimes(2)

    press(ed, 'Enter')
    expect(opened).toHaveBeenCalledTimes(2)
  })

  it('in the text just written still opens on Enter, which would split the block over it', () => {
    const ed = setup(INLINE)
    ed.commands.setNodeSelection(3)
    writtenMath.add(ed.state.doc.nodeAt(3) as PMNode)
    expect(press(ed, 'Enter')).toBe(true)
    expect(opened).toHaveBeenCalledTimes(1)
  })

  it('is one only as a node: a caret beside it types, and Enter is the editor’s', () => {
    const ed = setup(INLINE)
    ed.commands.setTextSelection(3)
    expect(selectedMath(ed.state)).toBeNull()
    expect(typed(ed, 'q')).toBe(false)
    press(ed, 'Enter')
    expect(opened).not.toHaveBeenCalled()

    ed.commands.setNodeSelection(0)
    expect('node' in ed.state.selection).toBe(true)
    expect(selectedMath(ed.state)).toBeNull()
  })
})
