/**
 * PageModeEditor and text a save could not write, over the mock backend: the
 * text is kept in a draft from the failed save to the one that lands, whichever
 * way the page is left, and the toast tells what is true and copies the text.
 */

import { invoke } from '@tauri-apps/api/core'
import { act, waitFor } from '@testing-library/react'
import type { Editor } from '@tiptap/core'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { answerInvokeFromMock, refuseInvoke } from '@/__tests__/helpers/invoke'
import { EnteringIntersectionObserver } from '@/__tests__/helpers/viewport-observer-mocks'
import { markdownOf, posIn, press } from '@/editor/page-mode/__tests__/page-mode-fixtures'
import {
  editorIn,
  renderPageMode,
  SCOPE,
  seedPage,
} from '@/editor/page-mode/__tests__/page-node-view-fixtures'
import type { BlockRow, Draft } from '@/lib/bindings'
import { writeText } from '@/lib/clipboard'
import { t } from '@/lib/i18n'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { dropDraft, markUnsaved, unsavedEdit } from '@/lib/unsaved-edits'
import { useBlockStore } from '@/stores/blocks'
import { useNavigationStore } from '@/stores/navigation'
import { useSpaceStore } from '@/stores/space'
import { useUndoStore } from '@/stores/undo'

vi.mock('@/lib/clipboard', () => ({ writeText: vi.fn(() => Promise.resolve()) }))

const mockedInvoke = vi.mocked(invoke)

/** The backend, refusing every `refused` command, as a failing disk does. */
let heal = (): void => {}
function backend(...refused: string[]): void {
  heal()
  heal = refuseInvoke(mockedInvoke, refused)
}

beforeEach(async () => {
  vi.clearAllMocks()
  vi.stubGlobal('IntersectionObserver', EnteringIntersectionObserver)
  await answerInvokeFromMock(mockedInvoke)
  heal = (): void => {}
  useSpaceStore.setState({ currentSpaceId: SCOPE.space_id })
  useUndoStore.setState({ pages: new Map() })
  useNavigationStore.setState({ selectedBlockId: null })
  useBlockStore.setState({ focusedBlockId: null })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

function typeAt(editor: Editor, index: number, offset: number, text: string): void {
  act(() => {
    editor
      .chain()
      .setTextSelection(posIn(editor, index, offset))
      .insertContent(text)
      .run()
  })
}

function docTexts(editor: Editor): string[] {
  const out: string[] = []
  editor.state.doc.forEach((node) => out.push(markdownOf(node)))
  return out
}

function backendText(id: string): string | null {
  return (dispatch('get_block', { blockId: id }) as BlockRow).content
}

/** The draft rows, as start-up recovery lists them, after the writes and deletes already sent. */
async function drafts(): Promise<Array<Pick<Draft, 'block_id' | 'content' | 'base_text'>>> {
  await dropDraft('NO_SUCH_BLOCK')
  const rows = (await dispatch('list_drafts', {})) as Draft[]
  return rows.map(({ block_id, content, base_text }) => ({ block_id, content, base_text }))
}

/** The last error toast: its message, and what its Copy my text copies. */
async function told(): Promise<{ message: unknown; copied: string | undefined }> {
  await waitFor(() => expect(toast.error).toHaveBeenCalled())
  const [message, options] = vi.mocked(toast.error).mock.lastCall ?? []
  const action = options?.action as { label: string; onClick: () => void } | undefined
  expect(action?.label).toBe(t('error.copyMyText'))
  vi.mocked(writeText).mockClear()
  action?.onClick()
  return { message, copied: vi.mocked(writeText).mock.lastCall?.[0] }
}

describe('PageModeEditor: text a save could not write', () => {
  it('has no a11y violations on a page holding text that could not be saved', async () => {
    const { pageId } = seedPage(['first'])
    const { container, handle } = renderPageMode(pageId)
    const editor = await editorIn(container)
    backend('edit_block')
    typeAt(editor, 0, 5, ' typed')
    await act(async () => {
      await handle.current?.flush()
    })

    expect(await axe(container)).toHaveNoViolations()
  })

  it('is in a draft, from the text the backend holds, until the save that lands', async () => {
    const { pageId, ids } = seedPage(['first', 'second'])
    const [first = ''] = ids
    const { container, handle } = renderPageMode(pageId)
    const editor = await editorIn(container)
    backend('edit_block')

    typeAt(editor, 0, 5, ' typed')
    await act(async () => {
      await handle.current?.flush()
    })

    expect(await drafts()).toEqual([
      { block_id: first, content: 'first typed', base_text: 'first' },
    ])
    expect(await told()).toEqual({ message: t('pageMode.saveFailed'), copied: 'first typed' })

    backend()
    await act(async () => {
      await handle.current?.flush()
    })

    expect(backendText(first)).toBe('first typed')
    expect(await drafts()).toEqual([])
    expect(unsavedEdit(first)).toBeUndefined()
  })

  it('leaves no draft once the person took the text back', async () => {
    const { pageId, ids } = seedPage(['first', 'second'])
    const [first = ''] = ids
    const { container, handle } = renderPageMode(pageId)
    const editor = await editorIn(container)
    backend('edit_block')
    typeAt(editor, 0, 5, ' typed')
    await act(async () => {
      await handle.current?.flush()
    })
    expect(unsavedEdit(first)).toBeDefined()

    act(() => {
      editor.commands.deleteRange({ from: posIn(editor, 0, 5), to: posIn(editor, 0, 11) })
    })
    await act(async () => {
      await handle.current?.flush()
    })

    expect(unsavedEdit(first)).toBeUndefined()
    expect(await drafts()).toEqual([])
    expect(backendText(first)).toBe('first')
  })

  it('stays unsaved when block mode’s save of it failed, though this page saves', async () => {
    const { pageId, ids } = seedPage(['first', 'second'])
    const [first = ''] = ids
    const { container, handle, store } = renderPageMode(pageId)
    const editor = await editorIn(container)
    backend('edit_block')
    await act(async () => {
      await store.getState().edit(first, 'first typed', { baseText: 'first' })
    })
    backend()

    typeAt(editor, 1, 6, ' more')
    await act(async () => {
      await handle.current?.flush()
    })

    expect(backendText(ids[1] ?? '')).toBe('second more')
    expect(unsavedEdit(first)).toMatchObject({ content: 'first typed' })
    expect(await drafts()).toEqual([
      { block_id: first, content: 'first typed', base_text: 'first' },
    ])
  })

  it('stays unsaved when block mode’s save of it failed after this page had saved it', async () => {
    const { pageId, ids } = seedPage(['first', 'second'])
    const [first = '', second = ''] = ids
    const { container, handle, store } = renderPageMode(pageId)
    const editor = await editorIn(container)
    backend('edit_block')
    typeAt(editor, 0, 5, ' typed')
    await act(async () => {
      await handle.current?.flush()
    })
    // The first block's text lands; the save still ends in an error, at the second block's delete.
    backend('delete_block', 'delete_blocks_by_ids')
    act(() => {
      const from = editor.state.doc.child(0).nodeSize
      editor.commands.deleteRange({ from, to: from + editor.state.doc.child(1).nodeSize })
    })
    await act(async () => {
      await handle.current?.flush()
    })
    expect(backendText(first)).toBe('first typed')
    expect(backendText(second)).toBe('second')
    backend('edit_block')
    await act(async () => {
      await store.getState().edit(first, 'first typed again', { baseText: 'first typed' })
    })

    backend()
    await act(async () => {
      await handle.current?.flush()
    })

    expect(unsavedEdit(first)).toMatchObject({ content: 'first typed again' })
  })

  it('stays unsaved when block mode’s save of it failed after the person took this page’s text back', async () => {
    const { pageId, ids } = seedPage(['first', 'second'])
    const [first = ''] = ids
    const { container, handle, store } = renderPageMode(pageId)
    const editor = await editorIn(container)
    backend('edit_block')
    typeAt(editor, 0, 5, ' typed')
    await act(async () => {
      await handle.current?.flush()
    })
    act(() => {
      editor.commands.deleteRange({ from: posIn(editor, 0, 5), to: posIn(editor, 0, 11) })
    })
    await act(async () => {
      await handle.current?.flush()
    })
    expect(unsavedEdit(first)).toBeUndefined()
    await act(async () => {
      await store.getState().edit(first, 'first again', { baseText: 'first' })
    })

    backend()
    typeAt(editor, 1, 6, ' more')
    await act(async () => {
      await handle.current?.flush()
    })

    expect(unsavedEdit(first)).toMatchObject({ content: 'first again' })
  })

  it('stays unsaved on another page when this page saves', async () => {
    const { ids: elsewhere } = seedPage(['elsewhere'], 'Another page')
    const [other = ''] = elsewhere
    await markUnsaved(other, 'elsewhere typed', 'elsewhere')
    const { pageId } = seedPage(['first'])
    const { container, handle } = renderPageMode(pageId)
    const editor = await editorIn(container)

    typeAt(editor, 0, 5, ' typed')
    await act(async () => {
      await handle.current?.flush()
    })

    expect(unsavedEdit(other)).toMatchObject({ content: 'elsewhere typed' })
  })

  it('is in a draft when the page is left while the save still fails, and on the page when it is opened again', async () => {
    const { pageId, ids } = seedPage(['first'])
    const [first = ''] = ids
    const { container, unmount } = renderPageMode(pageId)
    const editor = await editorIn(container)
    backend('edit_block')

    typeAt(editor, 0, 5, ' typed')
    unmount()

    expect(await told()).toEqual({ message: t('pageMode.saveFailed'), copied: 'first typed' })
    expect(await drafts()).toEqual([
      { block_id: first, content: 'first typed', base_text: 'first' },
    ])

    backend()
    const again = renderPageMode(pageId)
    const reopened = await editorIn(again.container)
    expect(docTexts(reopened)).toEqual(['first typed'])
    // The text is the store's, not the backend's: the first save writes it.
    await act(async () => {
      await again.handle.current?.flush()
    })

    expect(backendText(first)).toBe('first typed')
    expect(await drafts()).toEqual([])
  })

  it('writes with its first save the text block mode could not', async () => {
    const { pageId, ids } = seedPage(['first'])
    const [first = ''] = ids
    await markUnsaved(first, 'first typed', 'first')
    const { container, handle } = renderPageMode(pageId)
    const editor = await editorIn(container)
    expect(docTexts(editor)).toEqual(['first typed'])

    let saved: boolean | undefined
    await act(async () => {
      saved = await handle.current?.flush()
    })

    expect(saved).toBe(true)
    expect(backendText(first)).toBe('first typed')
    expect(unsavedEdit(first)).toBeUndefined()
    expect(await drafts()).toEqual([])
  })

  it('says no copy is kept when the page is left with a new block the backend refused', async () => {
    const { pageId } = seedPage(['first'])
    const { container, unmount } = renderPageMode(pageId)
    const editor = await editorIn(container)
    backend('create_block', 'create_blocks_batch')

    act(() => {
      editor.commands.setTextSelection(posIn(editor, 0, 5))
    })
    press(editor, 'Enter')
    typeAt(editor, 1, 0, 'new line')
    unmount()

    expect(await told()).toEqual({
      message: t('pageMode.saveFailedCopyNow'),
      copied: 'new line',
    })
  })

  it('tells of a new block the backend refused as kept, while the page stays open', async () => {
    const { pageId } = seedPage(['first'])
    const { container, handle } = renderPageMode(pageId)
    const editor = await editorIn(container)
    backend('create_block', 'create_blocks_batch')

    act(() => {
      editor.commands.setTextSelection(posIn(editor, 0, 5))
    })
    press(editor, 'Enter')
    typeAt(editor, 1, 0, 'new line')
    await act(async () => {
      await handle.current?.flush()
    })

    expect(await told()).toEqual({ message: t('pageMode.saveFailed'), copied: 'new line' })
  })

  it('says no copy is kept when the page is left with one text drafted and one not, and copies both', async () => {
    const { pageId } = seedPage(['first'])
    const { container, unmount } = renderPageMode(pageId)
    const editor = await editorIn(container)
    backend('edit_block', 'create_block', 'create_blocks_batch')

    typeAt(editor, 0, 5, ' typed')
    act(() => {
      editor.commands.setTextSelection(posIn(editor, 0, 11))
    })
    press(editor, 'Enter')
    typeAt(editor, 1, 0, 'new line')
    unmount()

    expect(await told()).toEqual({
      message: t('pageMode.saveFailedCopyNow'),
      copied: 'new line\n\nfirst typed',
    })
  })

  it('copies only the text not saved, not a block that changed without its text', async () => {
    const { pageId } = seedPage(['first', 'second'])
    const { container, handle } = renderPageMode(pageId)
    const editor = await editorIn(container)
    backend('edit_block')

    typeAt(editor, 0, 5, ' typed')
    act(() => {
      editor.commands.setTextSelection(posIn(editor, 1, 0))
    })
    press(editor, 'Tab')
    press(editor, 'Tab', { shiftKey: true })
    await act(async () => {
      await handle.current?.flush()
    })

    expect(await told()).toEqual({ message: t('pageMode.saveFailed'), copied: 'first typed' })
  })

  it('offers no copy when what could not be saved is not text', async () => {
    const { pageId } = seedPage(['first', 'second'])
    const { container, handle } = renderPageMode(pageId)
    const editor = await editorIn(container)
    backend('move_block')

    act(() => {
      editor.commands.setTextSelection(posIn(editor, 1, 0))
    })
    press(editor, 'Tab')
    await act(async () => {
      await handle.current?.flush()
    })

    await waitFor(() => expect(toast.error).toHaveBeenCalled())
    const [message, options] = vi.mocked(toast.error).mock.lastCall ?? []
    expect(message).toBe(t('pageMode.saveFailed'))
    expect(options?.action).toBeUndefined()
  })

  it('tells of the text as kept once a later failed save could write its draft', async () => {
    const { pageId, ids } = seedPage(['first'])
    const [first = ''] = ids
    const { container, handle, unmount } = renderPageMode(pageId)
    const editor = await editorIn(container)
    backend('edit_block', 'save_draft')
    typeAt(editor, 0, 5, ' typed')
    await act(async () => {
      await handle.current?.flush()
    })

    backend('edit_block')
    unmount()

    expect(await told()).toEqual({ message: t('pageMode.saveFailed'), copied: 'first typed' })
    expect(await drafts()).toEqual([
      { block_id: first, content: 'first typed', base_text: 'first' },
    ])
  })

  it('says no copy is kept when the page is left and the draft could not be written either', async () => {
    const { pageId } = seedPage(['first'])
    const { container, unmount } = renderPageMode(pageId)
    const editor = await editorIn(container)
    backend('edit_block', 'save_draft')

    typeAt(editor, 0, 5, ' typed')
    unmount()

    expect(await told()).toEqual({
      message: t('pageMode.saveFailedCopyNow'),
      copied: 'first typed',
    })
  })

  it('keeps the draft once it was written, when a later save fails with the draft refused', async () => {
    const { pageId, ids } = seedPage(['first'])
    const [first = ''] = ids
    const { container, handle, unmount } = renderPageMode(pageId)
    const editor = await editorIn(container)
    backend('edit_block')
    typeAt(editor, 0, 5, ' typed')
    await act(async () => {
      await handle.current?.flush()
    })

    backend('edit_block', 'save_draft')
    typeAt(editor, 0, 11, ' more')
    unmount()

    // The newest text has no draft: the one before it does, and the toast offers the newest.
    expect(await told()).toEqual({
      message: t('pageMode.saveFailedCopyNow'),
      copied: 'first typed more',
    })
    expect(await drafts()).toEqual([
      { block_id: first, content: 'first typed', base_text: 'first' },
    ])
  })
})
