/**
 * The idle commit names the text the editor started from, so the
 * backend can keep a peer's edit the editor never showed. After a commit the
 * baseline is the text sent, and the next commit starts from that.
 */

import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { deferred } from '@/__tests__/helpers/invoke'
import type { RovingEditorHandle } from '@/editor/use-roving-editor'
import {
  CONTENT_COMMIT_DEBOUNCE_MS,
  useDebouncedContentCommit,
} from '@/hooks/useDebouncedContentCommit'

type Props = Parameters<typeof useDebouncedContentCommit>[0]

function makeHandle(stored: string, markdown: string) {
  const state = { stored, markdown, mountCount: 1 }
  const handle = {
    activeBlockId: 'B1',
    getMarkdown: () => state.markdown,
    get originalMarkdown() {
      return state.stored
    },
    get storedMarkdown() {
      return state.stored
    },
    get mountCount() {
      return state.mountCount
    },
    markCommitted: (md: string) => {
      state.stored = md
    },
  } as unknown as RovingEditorHandle
  return { handle, state }
}

describe('useDebouncedContentCommit base text (#6533)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  /** The hook on `handle`'s editor; the function returned makes it commit. */
  function renderCommit(handle: RovingEditorHandle, edit: Props['edit']) {
    const { result } = renderHook(() =>
      useDebouncedContentCommit({
        isFocused: true,
        blockId: 'B1',
        rovingEditorRef: { current: handle },
        edit,
        whenEditsSettle: async () => undefined,
      }),
    )
    return async () => {
      act(() => result.current.schedule())
      await act(async () => {
        await vi.advanceTimersByTimeAsync(CONTENT_COMMIT_DEBOUNCE_MS)
      })
    }
  }

  it('sends the stored text as the base, then the text it committed', async () => {
    const { handle, state } = makeHandle('stored', 'stored one')
    const edit = vi.fn<Props['edit']>().mockResolvedValue(true)
    const commit = renderCommit(handle, edit)

    await commit()
    state.markdown = 'stored one two'
    await commit()

    expect(edit.mock.calls).toEqual([
      ['B1', 'stored one', { baseText: 'stored' }],
      ['B1', 'stored one two', { baseText: 'stored one' }],
    ])
  })

  it('leaves the baseline of text a command put in the editor before the commit answered', async () => {
    const { handle, state } = makeHandle('stored', 'stored one')
    const answer = deferred<boolean>()
    const commit = renderCommit(
      handle,
      vi.fn<Props['edit']>(() => answer.promise),
    )
    await commit()

    state.stored = '# stored one'
    state.markdown = '# stored one'
    state.mountCount += 1
    await act(async () => answer.resolve(true))

    expect(handle.storedMarkdown).toBe('# stored one')
  })

  it('follows a commit answered after another save of the same typing moved the baseline', async () => {
    const { handle, state } = makeHandle('', 'ab')
    const answer = deferred<boolean>()
    const commit = renderCommit(
      handle,
      vi.fn<Props['edit']>(() => answer.promise),
    )
    state.markdown = 'abc'
    await commit()

    handle.markCommitted('ab')
    await act(async () => answer.resolve(true))

    expect(handle.storedMarkdown).toBe('abc')
  })

  it('ends on the later of two commits sent before the first answered', async () => {
    const { handle, state } = makeHandle('stored', 'stored one')
    const first = deferred<boolean>()
    const second = deferred<boolean>()
    const commit = renderCommit(
      handle,
      vi.fn<Props['edit']>().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise),
    )
    await commit()
    state.markdown = 'stored one two'
    await commit()

    await act(async () => first.resolve(true))
    expect(handle.storedMarkdown).toBe('stored one')
    await act(async () => second.resolve(true))
    expect(handle.storedMarkdown).toBe('stored one two')
  })
})
