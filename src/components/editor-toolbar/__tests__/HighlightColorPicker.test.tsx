/**
 * The highlight colour swatches, on the roving editor's real schema:
 * a press colours the selection, and the block saves Obsidian's form.
 */

import { act, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Editor, type JSONContent } from '@tiptap/core'
import Document from '@tiptap/extension-document'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { HighlightColorPicker } from '@/components/editor-toolbar/HighlightColorPicker'
import { parse, serialize } from '@/editor/markdown-serializer'
import type { DocNode } from '@/editor/types'
import { contentExtensions } from '@/editor/use-roving-editor'
import { t } from '@/lib/i18n'

let editor: Editor | undefined

afterEach(() => {
  editor?.destroy()
  editor = undefined
})

function editorWith(content: string): Editor {
  const groups = contentExtensions({
    resolveTagName: () => 'work',
    resolveBlockTitle: () => 'Docs',
    resolveBlockStatus: () => 'active',
    resolveTagStatus: () => 'active',
    onNavigate: () => {},
    onTagClick: () => {},
    searchTags: () => [],
    onCreateTag: (name) => Promise.resolve(name),
    searchPages: () => [],
    onCreatePage: (label) => Promise.resolve(label),
    searchBlockRefs: () => [],
    listInputRules: true,
  })
  editor = new Editor({
    element: document.createElement('div'),
    extensions: [Document, ...Object.values(groups).flat()],
    content: parse(content) as unknown as JSONContent,
  })
  return editor
}

const saved = (e: Editor) => serialize(e.getJSON() as DocNode)

/** Select the characters `[from, to)` of the first paragraph's text. */
function select(e: Editor, from: number, to: number) {
  act(() => {
    e.commands.setTextSelection({ from: from + 1, to: to + 1 })
  })
}

describe('HighlightColorPicker', () => {
  it('colours the selection, and the block saves the colour’s emoji', async () => {
    const user = userEvent.setup()
    const e = editorWith('a claim here')
    select(e, 2, 7)
    render(<HighlightColorPicker editor={e} />)

    await user.click(screen.getByRole('radio', { name: 'Red highlight' }))
    expect(saved(e)).toBe('a ==🔴claim== here')

    await user.click(screen.getByRole('radio', { name: 'Green highlight' }))
    expect(saved(e)).toBe('a ==🟢claim== here')
  })

  it.each([
    ['colours the word', 'a claim here', 'a ==🔴claim== here'],
    ['recolours the whole highlight', '==🟢a claim== here', '==🔴a claim== here'],
  ])('with only the caret in a word, %s and leaves the caret', async (_, content, expected) => {
    const e = editorWith(content)
    select(e, 4, 4)
    render(<HighlightColorPicker editor={e} />)

    await userEvent.setup().click(screen.getByRole('radio', { name: 'Red highlight' }))
    expect(saved(e)).toBe(expected)
    expect(e.state.selection.toJSON()).toEqual({ type: 'text', anchor: 5, head: 5 })
  })

  it('turns a coloured highlight back to the default one', async () => {
    const user = userEvent.setup()
    const e = editorWith('==🔵note==')
    select(e, 0, 4)
    render(<HighlightColorPicker editor={e} />)

    await user.click(screen.getByRole('radio', { name: 'Default highlight' }))
    expect(saved(e)).toBe('==note==')
  })

  it('marks the selection’s colour as picked', () => {
    const e = editorWith('==🟣idea==')
    select(e, 1, 3)
    render(<HighlightColorPicker editor={e} />)

    expect(screen.getByRole('radio', { name: 'Purple highlight' })).toBeChecked()
    expect(screen.getByRole('radio', { name: 'Red highlight' })).not.toBeChecked()
  })

  it('makes a selection over two colours one, whichever is pressed', async () => {
    const e = editorWith('==🔴one====🟢two==')
    select(e, 0, 6)
    render(<HighlightColorPicker editor={e} />)
    expect(screen.queryByRole('radio', { checked: true })).toBeNull()

    await userEvent.setup().click(screen.getByRole('radio', { name: 'Red highlight' }))
    expect(saved(e)).toBe('==🔴onetwo==')
  })

  it('tells its popover about a press on the picked swatch too', async () => {
    const e = editorWith('==🔴one==')
    select(e, 0, 3)
    const onPick = vi.fn()
    render(<HighlightColorPicker editor={e} onPick={onPick} />)

    await userEvent.setup().click(screen.getByRole('radio', { name: 'Red highlight' }))
    expect(saved(e)).toBe('==🔴one==')
    expect(onPick).toHaveBeenCalledTimes(1)
  })

  it('takes a press without taking the focus from the editor', () => {
    const e = editorWith('text')
    render(<HighlightColorPicker editor={e} />)

    // `fireEvent` answers false once a handler has prevented the default.
    expect(fireEvent.pointerDown(screen.getByRole('radio', { name: 'Red highlight' }))).toBe(false)
  })

  it('is axe-clean', async () => {
    const e = editorWith('text')
    const { container } = render(<HighlightColorPicker editor={e} />)
    expect(await axe(container)).toHaveNoViolations()
  })

  it('marks the default, which looks like yellow, with a dot until it is the one picked', () => {
    const e = editorWith('a ==claim== here')
    render(<HighlightColorPicker editor={e} />)
    const dots = () =>
      screen.getAllByRole('radio').filter((swatch) => swatch.querySelector('span > span') !== null)
    const theDefault = screen.getByRole('radio', { name: t('toolbar.highlightDefault') })
    expect(dots()).toEqual([theDefault])
    select(e, 2, 7)
    expect(theDefault).toBeChecked()
    expect(dots()).toEqual([])
  })
})
