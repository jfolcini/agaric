/** Reopening the block that was being edited when a dialog took the focus. */
import { renderHook, waitFor } from '@testing-library/react'
import type { Editor } from '@tiptap/react'
import { createElement, type ReactNode, useContext } from 'react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { makeBlock } from '@/__tests__/fixtures'
import { setActiveEditor } from '@/editor/active-editor'
import { posOfSpan } from '@/editor/click-caret'
import {
  editedSpan,
  heldBlockLetGo,
  holdCaret,
  keepHeldBlock,
  openAgain,
} from '@/editor/held-caret'
import { useRovingEditor } from '@/editor/use-roving-editor'
import { useBlockStore } from '@/stores/blocks'
import { PageBlockContext, PageBlockStoreProvider } from '@/stores/page-blocks'
import { buildBlocksById } from '@/stores/page-blocks-map'

const wrapper = ({ children }: { children: ReactNode }) =>
  // oxlint-disable-next-line react/no-children-prop -- the provider's `children` prop is required, so its type refuses the third argument
  createElement(PageBlockStoreProvider, { pageId: 'PAGE', children })

/** Block `A` of a mounted page, holding `text`, being edited with the caret at `caret`. */
async function editA(text: string, caret: number) {
  const { result } = renderHook(
    () => ({ roving: useRovingEditor(), store: useContext(PageBlockContext) }),
    { wrapper },
  )
  await waitFor(() => expect(result.current.roving.editor).not.toBeNull())
  const { roving, store } = result.current
  const editor = roving.editor as Editor
  if (store === null) throw new Error('no page store')
  const stored = (content: string | null | undefined) => {
    const blocks = content === undefined ? [] : [makeBlock({ id: 'A', content })]
    store.setState({ blocks, blocksById: buildBlocksById(blocks) })
  }
  stored(text)
  document.body.append(editor.view.dom)
  roving.mount('A', text)
  editor.commands.setTextSelection(caret)
  editor.view.focus()
  setActiveEditor(editor, roving)
  return { editor, roving, stored }
}

beforeEach(() => {
  useBlockStore.setState({ focusedBlockId: null, selectedBlockIds: [] })
})

afterEach(() => {
  setActiveEditor(null)
  document.body.innerHTML = ''
})

describe('openAgain', () => {
  it('leaves the block closed once blocks are selected', async () => {
    await editA('one', 1)
    useBlockStore.setState({ focusedBlockId: null, selectedBlockIds: ['B'] })
    expect(openAgain('A')).toBe(false)
    expect(useBlockStore.getState().selectedBlockIds).toEqual(['B'])
  })
})

describe('holdCaret', () => {
  it('holds nothing when no block is being edited', async () => {
    expect(holdCaret()).toBeNull()

    const { editor, roving } = await editA('one two', 5)
    setActiveEditor(editor)
    expect(holdCaret()).toBeNull()

    setActiveEditor(editor, roving)
    editor.view.dom.blur()
    expect(holdCaret()).toBeNull()

    editor.view.focus()
    roving.unmount()
    expect(holdCaret()).toBeNull()
  })

  it('reopens the block it left, with its selection', async () => {
    const { editor, roving } = await editA('one two', 5)
    editor.commands.setTextSelection({ from: 5, to: 8 })
    const reopen = holdCaret()
    roving.unmount()

    expect(reopen?.()).toBe(editor)
    expect(roving.activeBlockId).toBe('A')
    expect(useBlockStore.getState().focusedBlockId).toBe('A')
    expect(roving.getMarkdown()).toBe('one two')
    expect(editor.state.selection).toMatchObject({ from: 5, to: 8 })
  })

  it.each([
    ['written to it', '', '{{query tag:x}}', false],
    ['changed in it', '{{query tag:x}}', '{{query tag:y}}', false],
    ['it already held', '{{query tag:x}}', '{{query tag:x}}', true],
    ['taken out of it', '{{query tag:x}}', '', true],
  ])('with a query %s, opens it again: %#', async (_name, text, after, opens) => {
    const { roving, stored } = await editA(text, 1)
    const reopen = holdCaret()
    roving.unmount()
    stored(after)

    expect(reopen?.() != null).toBe(opens)
    expect(roving.activeBlockId).toBe(opens ? 'A' : null)
  })

  it('reopens a block whose save moved a space out of its bold', async () => {
    const { editor, roving, stored } = await editA('one', 4)
    editor.chain().setTextSelection(4).toggleBold().insertContent(' two ').run()
    expect(editor.getHTML()).toContain('two </strong>')
    const saved = roving.getMarkdown() ?? ''
    const reopen = holdCaret()
    roving.unmount()
    stored(saved)

    expect(reopen?.()).toBe(editor)
    expect(editor.state.doc.textContent).toBe('one two ')
    expect(editor.state.selection).toMatchObject({ from: 9, to: 9 })
  })

  it.each([
    ['before what changed', 'one two', { from: 3, to: 4 }, 'one 2', { from: 3, to: 4 }],
    ['right before it', 'one two', { from: 5, to: 5 }, 'one 2', { from: 5, to: 5 }],
    ['behind a marker taken out', '[ ] one two', { from: 8, to: 9 }, 'one two', { from: 4, to: 5 }],
    ['right behind it', '[ ] one', { from: 5, to: 5 }, 'one', { from: 1, to: 1 }],
    ['behind a word put in', 'one two', { from: 7, to: 7 }, 'one or two', { from: 10, to: 10 }],
    ['in what went', 'one\nkey:: value', { from: 8, to: 8 }, 'one', { from: 4, to: 4 }],
    [
      'in what went, by its last letter',
      'one\nkey:: e',
      { from: 11, to: 11 },
      'one',
      { from: 4, to: 4 },
    ],
    ['half in what went', 'one two', { from: 2, to: 6 }, 'one', { from: 4, to: 4 }],
    ['half in what went, at its start', '[ ] one', { from: 2, to: 7 }, 'one', { from: 4, to: 4 }],
    [
      'in a second paragraph that went',
      'one\n\ntwo',
      { from: 7, to: 7 },
      'one',
      { from: 4, to: 4 },
    ],
    ['in a block made a heading', 'one two', { from: 5, to: 5 }, '# one two', { from: 5, to: 5 }],
    [
      'in a task whose marker went',
      '- [ ] one two',
      { from: 5, to: 8 },
      'one two',
      { from: 5, to: 8 },
    ],
    [
      'in other text of the same length',
      'one two',
      { from: 3, to: 3 },
      'any six',
      { from: 8, to: 8 },
    ],
    [
      'in the same text in two blocks',
      'onetwo',
      { from: 6, to: 6 },
      'one\n\ntwo',
      { from: 8, to: 8 },
    ],
  ])('puts a selection %s', async (_where, held, selection, now, expected) => {
    const { editor, roving, stored } = await editA(held, 1)
    editor.commands.setTextSelection(selection)
    expect(editor.state.selection).toMatchObject(selection)
    const reopen = holdCaret()
    roving.unmount()
    stored(now)

    expect(reopen?.()).toBe(editor)
    expect(roving.getMarkdown()).toBe(now)
    expect(editor.state.selection).toMatchObject(expected)
  })

  it('reopens a blank block, whose text may be stored as null', async () => {
    const { editor, roving, stored } = await editA('', 1)
    const reopen = holdCaret()
    roving.unmount()
    stored(null)

    expect(reopen?.()).toBe(editor)
    expect(roving.activeBlockId).toBe('A')
    expect(roving.getMarkdown()).toBe('')
  })

  it('opens nothing when the block was deleted meanwhile', async () => {
    const { roving, stored } = await editA('one two', 5)
    const reopen = holdCaret()
    roving.unmount()
    stored(undefined)

    expect(reopen?.()).toBeNull()
    expect(roving.activeBlockId).toBeNull()
    expect(useBlockStore.getState().focusedBlockId).toBeNull()
  })

  it('opens nothing over blocks selected since', async () => {
    const { roving } = await editA('one two', 5)
    const reopen = holdCaret()
    roving.unmount()
    useBlockStore.setState({ selectedBlockIds: ['A'] })

    expect(reopen?.()).toBeNull()
    expect(useBlockStore.getState().selectedBlockIds).toEqual(['A'])
  })

  it('does nothing while the editor is on a block, or once it is gone', async () => {
    const { editor, roving } = await editA('one two', 5)
    const reopen = holdCaret()
    expect(reopen?.()).toBeNull()

    roving.unmount()
    editor.destroy()
    expect(reopen?.()).toBeNull()
  })
})

describe('heldBlockLetGo', () => {
  it('waits for every hold on the block, one made meanwhile too', async () => {
    await heldBlockLetGo('A')
    const first = keepHeldBlock('A')
    let letGo = false
    const waiting = heldBlockLetGo('A').then(() => {
      letGo = true
    })
    const nested = keepHeldBlock('A')
    first()
    await heldBlockLetGo('B')
    await new Promise((resolve) => setTimeout(resolve))
    expect(letGo).toBe(false)

    nested()
    await waiting
    expect(letGo).toBe(true)
  })
})

describe('editedSpan', () => {
  it.each([
    { where: 'the start', text: 'one two', at: 1 },
    { where: 'a word', text: 'one two', at: 5 },
    { where: 'the end', text: 'one two', at: 8 },
    { where: 'the end of bold', text: 'one **two** three', at: 8 },
    { where: 'a second paragraph', text: 'one\n\ntwo', at: 6 },
  ])('is the block and its caret at $where, as the editor opens on it again', async (c) => {
    const { editor } = await editA(c.text, c.at)
    const edited = editedSpan()
    expect(edited?.blockId).toBe('A')
    expect(edited && posOfSpan(editor.state.doc, edited.span)).toEqual({ from: c.at, to: c.at })
  })

  it('is none without a block being edited', () => {
    expect(editedSpan()).toBeNull()
  })
})
