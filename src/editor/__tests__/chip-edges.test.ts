/** The ends of each chip's text, which an Android keyboard reads as part of the line. */

import { renderHook, waitFor } from '@testing-library/react'
import type { Editor } from '@tiptap/core'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { useRovingEditor } from '@/editor/use-roving-editor'

const ID = '01ARZ3NDEKTSV4RRFFQ69G5FAV'
const ANDROID = 'Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 Chrome/133 Mobile Safari/537.36'
const NO_BREAK_SPACE = '\u00A0'

let editor: Editor | null = null

afterEach(() => {
  editor?.destroy()
  vi.restoreAllMocks()
})

async function textOfChip(markdown: string, active: boolean): Promise<string> {
  const hook = renderHook(() =>
    useRovingEditor({
      resolveBlockTitle: () => 'Shown',
      resolveBlockStatus: () => (active ? 'active' : 'deleted'),
      resolveTagName: () => 'Shown',
    }),
  )
  await waitFor(() => expect(hook.result.current.editor).not.toBeNull())
  editor = hook.result.current.editor as Editor
  hook.result.current.mount('01BLOCK0000000000000000001', `go ${markdown} on`)
  const dom = editor.view.dom.querySelector('p > *')
  if (dom === null) throw new Error(`nothing drawn for ${markdown}`)
  return dom.textContent
}

describe.each([
  ['a page link', `[[${ID}]]`, true],
  ['a link to a page that is gone', `[[${ID}]]`, false],
  ['a tag', `#[${ID}]`, true],
  ['a block reference', `((${ID}))`, true],
  ['a footnote', '[^1]', true],
])('%s', (_, markdown, active) => {
  it('is a word of its own to an Android keyboard', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(ANDROID)
    const text = await textOfChip(markdown, active)
    expect([text.at(0), text.at(-1)]).toEqual([NO_BREAK_SPACE, NO_BREAK_SPACE])
  })

  it('has nothing beside its text elsewhere', async () => {
    expect(await textOfChip(markdown, active)).not.toContain(NO_BREAK_SPACE)
  })
})
