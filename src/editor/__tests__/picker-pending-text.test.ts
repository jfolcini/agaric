/**
 * What a typed `[[Name]]`, `#[[tag]]` or `((text))` is while its lookup runs:
 * the text as typed, so whatever saves the block then saves it.
 */

import { act, renderHook, waitFor } from '@testing-library/react'
import type { Editor } from '@tiptap/core'
import type { PluginKey } from '@tiptap/pm/state'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { hashTagPickerPluginKey } from '@/editor/extensions/at-tag-picker'
import { blockLinkPickerPluginKey } from '@/editor/extensions/block-link-picker'
import { blockRefPickerPluginKey } from '@/editor/extensions/block-ref-picker'
import { type as typeText } from '@/editor/page-mode/__tests__/page-mode-fixtures'
import type { PickerItem } from '@/editor/SuggestionList'
import { useRovingEditor } from '@/editor/use-roving-editor'

const ID = '01HZZZZZZZZZZZZZZZZZZZZZZZ'

/** Every lookup waits here until the test answers it. */
let lookups: ((items: PickerItem[]) => void)[]
const lookup = () => new Promise<PickerItem[]>((resolve) => lookups.push(resolve))
const create = vi.fn(async (_name: string) => ID)

beforeEach(() => {
  lookups = []
  create.mockClear()
})

let hook: ReturnType<typeof renderEditor> | undefined
const renderEditor = () =>
  renderHook(() =>
    useRovingEditor({
      searchPages: lookup,
      searchTags: lookup,
      searchBlockRefs: lookup,
      onCreatePage: create,
      onCreateTag: create,
    }),
  )

afterEach(() => {
  hook?.result.current.editor?.destroy()
  hook?.unmount()
  hook = undefined
})

/** The roving editor on a block holding `text`, the caret at its end. */
async function on(text: string) {
  const rendered = renderEditor()
  hook = rendered
  await waitFor(() => expect(rendered.result.current.editor).not.toBeNull())
  act(() => rendered.result.current.mount('block', text, { cursorPlacement: 'end' }))
  return {
    handle: rendered.result.current,
    editor: rendered.result.current.editor as Editor,
  }
}

const settle = (answer: () => void) =>
  act(async () => {
    answer()
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
const answerLookups = (items: PickerItem[]) =>
  settle(() => {
    for (const resolve of lookups) resolve(items)
  })

const isOpen = (editor: Editor, key: PluginKey) =>
  (key.getState(editor.state) as { active: boolean }).active

/** What is typed, the text it is saved as, and the token it becomes. */
const TYPED: [string, string, string, PluginKey][] = [
  ['[[Name]]', '\\[\\[Name\\]\\]', `[[${ID}]]`, blockLinkPickerPluginKey],
  ['#[[Name]]', '\\#\\[\\[Name\\]\\]', `#[${ID}]`, hashTagPickerPluginKey],
  ['((Name))', '((Name))', `((${ID}))`, blockRefPickerPluginKey],
]

describe.each(TYPED)('%s typed and not yet looked up', (typed, text, token, picker) => {
  it('is saved as typed when the block is left', async () => {
    const { handle, editor } = await on('see ')
    act(() => typeText(editor, typed))

    let left: string | null = null
    act(() => {
      left = handle.unmount()
    })
    expect(left).toBe(`see ${text}`)

    // The answer comes with another block in the editor, which it leaves alone.
    act(() => handle.mount('other', 'a longer text of another block'))
    await answerLookups([{ id: ID, label: 'Name' }])
    expect(handle.getMarkdown()).toBe('a longer text of another block')
  })

  it('goes to its half when the block is split', async () => {
    const { handle, editor } = await on('see ')
    act(() => typeText(editor, typed))

    expect(handle.splitAtCaret()).toMatchObject({ before: `see ${text}`, after: '' })
  })

  it('becomes its token where it was, the caret after what was typed since', async () => {
    const { handle, editor } = await on('see ')
    act(() => typeText(editor, typed))
    expect(isOpen(editor, picker)).toBe(false)
    act(() => typeText(editor, ' and'))
    await answerLookups([{ id: ID, label: 'Name' }])
    act(() => typeText(editor, '!'))

    expect(handle.getMarkdown()).toBe(`see ${token} and!`)
  })

  it('leaves the picker of a trigger typed right after it to open', async () => {
    const { editor } = await on('see ')
    act(() => typeText(editor, typed))
    const [next, key] =
      picker === blockRefPickerPluginKey
        ? ['[[', blockLinkPickerPluginKey]
        : ['((', blockRefPickerPluginKey]
    act(() => typeText(editor, next))
    expect(isOpen(editor, key)).toBe(true)
  })

  it('stays as edited when it was changed before the answer', async () => {
    const { handle, editor } = await on('see ')
    act(() => typeText(editor, typed))
    act(() => {
      editor.commands.deleteRange({ from: 8, to: 9 })
    })
    const edited = handle.getMarkdown()
    await answerLookups([{ id: ID, label: 'Name' }])
    expect(handle.getMarkdown()).toBe(edited)
    expect(create).not.toHaveBeenCalled()
  })
})
