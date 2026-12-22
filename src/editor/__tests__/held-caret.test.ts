/** Reopening the block that was being edited when a dialog took the focus. */
import { renderHook, waitFor } from '@testing-library/react'
import type { Editor } from '@tiptap/react'
import { createElement, type ReactNode, useContext } from 'react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { makeBlock } from '@/__tests__/fixtures'
import { setActiveEditor } from '@/editor/active-editor'
import { holdCaret } from '@/editor/held-caret'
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
  useBlockStore.setState({ focusedBlockId: null })
})

afterEach(() => {
  setActiveEditor(null)
  document.body.innerHTML = ''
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

  it('leaves the block alone when it became a heading of the same text', async () => {
    const { roving, stored } = await editA('one two', 5)
    const reopen = holdCaret()
    roving.unmount()
    stored('# one two')

    expect(reopen?.()).toBeNull()
  })

  it('reopens a blank block, whose text may be stored as null', async () => {
    const { editor, roving, stored } = await editA('', 1)
    const reopen = holdCaret()
    roving.unmount()
    stored(null)

    expect(reopen?.()).toBe(editor)
    expect(roving.activeBlockId).toBe('A')
  })

  it.each([
    ['its text changed', 'one two three'],
    ['it was deleted', undefined],
  ])('leaves the block alone when %s meanwhile', async (_why, content) => {
    const { roving, stored } = await editA('one two', 5)
    const reopen = holdCaret()
    roving.unmount()
    stored(content)

    expect(reopen?.()).toBeNull()
    expect(roving.activeBlockId).toBeNull()
    expect(useBlockStore.getState().focusedBlockId).toBeNull()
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
