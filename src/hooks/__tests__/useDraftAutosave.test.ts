/**
 * Tests for useDraftAutosave hook.
 *
 * The hook is driven by a change SIGNAL (`onContentChange`, called from
 * the editor's `update` event) instead of a per-frame mirrored `liveContent`
 * prop. The block markdown is serialized ON DEMAND from a mock roving-editor
 * handle (`getMarkdown()`) at debounce-fire and flush time; emptiness for the
 * clear-detection path is read from the mock's `editor.isEmpty`.
 *
 * Validates:
 * - Serialization happens ONLY at debounce-fire time, never per signal
 * - Normal save after 2000ms debounce
 * - Debounce reset on rapid content changes
 * - discardDraft cancels pending save and calls deleteDraft
 * - Race condition fix: version counter prevents stale save after discard
 * - Cleanup flushes draft on unmount (serializing the live editor)
 * - Null blockId produces no saves
 * - Issue #715: flushDraft never fires per keystroke — only on block
 *   change / unmount-while-focused; blur (blockId → null) never flushes
 */

import { act, renderHook } from '@testing-library/react'
import type { RefObject } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { deferred } from '@/__tests__/helpers/invoke'
import type { RovingEditorHandle } from '@/editor/use-roving-editor'
import { useDraftAutosave } from '@/hooks/useDraftAutosave'
import { saveBeforeExit } from '@/lib/unanswered-writes'
import { markUnsaved, unsavedEdit } from '@/lib/unsaved-edits'

// The hook calls `commands.{saveDraft,flushDraft,deleteDraft}` from
// `@/lib/bindings` and unwraps the `Result`-shaped response with the helper
// from `@/lib/app-error`, so the mocks resolve the `{ status: 'ok', data }`
// envelope (data is `null` — these commands return `void`).
const { mockSaveDraft, mockFlushDraft, mockDeleteDraft } = vi.hoisted(() => ({
  mockSaveDraft: vi.fn(() => Promise.resolve({ status: 'ok', data: null })),
  mockFlushDraft: vi.fn(() => Promise.resolve({ status: 'ok', data: null })),
  mockDeleteDraft: vi.fn(() => Promise.resolve({ status: 'ok', data: null })),
}))

vi.mock('@/lib/bindings', () => ({
  commands: {
    saveDraft: mockSaveDraft,
    flushDraft: mockFlushDraft,
    deleteDraft: mockDeleteDraft,
  },
}))

vi.mock('@/lib/logger', () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}))

const mockedSaveDraft = mockSaveDraft
const mockedFlushDraft = mockFlushDraft
const mockedDeleteDraft = mockDeleteDraft

/**
 * A controllable roving-editor handle. `state.markdown` is what `getMarkdown()`
 * serializes to on demand (simulating the live editor); `editor.isEmpty` is
 * derived from it (mirrors the real serializer: an empty doc → '' markdown).
 * `activeBlockId` gates cross-block fires/flushes.
 */
function makeEditor(
  init: {
    activeBlockId?: string | null
    markdown?: string
    originalMarkdown?: string
    storedMarkdown?: string
  } = {},
) {
  const getSpy = vi.fn(() => state.markdown)
  const state = {
    activeBlockId: (init.activeBlockId ?? 'BLOCK_1') as string | null,
    markdown: init.markdown ?? '',
  }
  const handle = {
    get activeBlockId() {
      return state.activeBlockId
    },
    getMarkdown: getSpy,
    editor: {
      get isEmpty() {
        return state.markdown === ''
      },
    },
    mount: vi.fn(),
    unmount: vi.fn(() => null),
    originalMarkdown: init.originalMarkdown ?? '',
    storedMarkdown: init.storedMarkdown ?? init.originalMarkdown ?? '',
    splitAtCaret: vi.fn(() => null),
    setOnUpdate: vi.fn(),
    markCommitted: vi.fn(),
  } as unknown as RovingEditorHandle
  const ref: RefObject<RovingEditorHandle> = { current: handle }
  return { handle, state, ref, getSpy }
}

/** Render the hook against a mock editor ref; `blockId` is reroutable via rerender. */
function renderAutosave(
  ref: RefObject<RovingEditorHandle>,
  blockId: string | null = 'BLOCK_1',
  editInFlight: (blockId: string) => boolean = () => false,
) {
  return renderHook(
    (props: { blockId: string | null }) => useDraftAutosave(props.blockId, ref, editInFlight),
    { initialProps: { blockId } },
  )
}

/**
 * Flush pending microtasks. Effect B's unmount cleanup chains the final
 * `flushDraft` on the `saveDraft` IPC promise (gap 2 — so the flush reads the
 * just-written row, defeating the write-pool race), so the flush only fires a
 * couple of microtask turns after `unmount()`. Awaiting this lets those
 * `.then`/`.catch` continuations settle under fake timers.
 */
async function flushMicrotasks(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('useDraftAutosave', () => {
  // The core inversion: typing (many `update` signals) must NOT
  // serialize per event; serialization happens only when the debounce fires.
  it('does NOT serialize per signal — only once when the debounce fires', () => {
    const { ref, state, getSpy } = makeEditor({ markdown: 'a' })
    const { result } = renderAutosave(ref)

    // Simulate a typing burst of many `update` signals within the debounce.
    for (const md of ['ab', 'abc', 'abcd', 'abcde']) {
      state.markdown = md
      act(() => {
        result.current.onContentChange()
      })
    }
    // No serialize and no save yet — the signal only (re)arms the timer.
    expect(getSpy).not.toHaveBeenCalled()
    expect(mockedSaveDraft).not.toHaveBeenCalled()

    // Idle pause → a SINGLE serialize + save of the final content.
    act(() => {
      vi.advanceTimersByTime(2000)
    })
    expect(getSpy).toHaveBeenCalledTimes(1)
    expect(mockedSaveDraft).toHaveBeenCalledTimes(1)
    expect(mockedSaveDraft).toHaveBeenCalledWith('BLOCK_1', 'abcde', '')
  })

  it('calls saveDraft after 2000ms debounce with correct args', () => {
    const { ref } = makeEditor({ markdown: 'hello world' })
    const { result } = renderAutosave(ref)
    act(() => {
      result.current.onContentChange()
    })

    expect(mockedSaveDraft).not.toHaveBeenCalled()

    act(() => {
      vi.advanceTimersByTime(2000)
    })

    expect(mockedSaveDraft).toHaveBeenCalledTimes(1)
    expect(mockedSaveDraft).toHaveBeenCalledWith('BLOCK_1', 'hello world', '')
  })

  it('resets debounce on rapid content changes — only last content saved', () => {
    const { ref, state } = makeEditor({ markdown: 'first' })
    const { result } = renderAutosave(ref)
    act(() => {
      result.current.onContentChange()
    })

    act(() => {
      vi.advanceTimersByTime(1000)
    })
    expect(mockedSaveDraft).not.toHaveBeenCalled()

    state.markdown = 'second'
    act(() => {
      result.current.onContentChange()
    })

    act(() => {
      vi.advanceTimersByTime(1000)
    })
    // Still shouldn't have fired — the timer was reset.
    expect(mockedSaveDraft).not.toHaveBeenCalled()

    act(() => {
      vi.advanceTimersByTime(1000)
    })
    // Now the second timer fires and serializes the FINAL content.
    expect(mockedSaveDraft).toHaveBeenCalledTimes(1)
    expect(mockedSaveDraft).toHaveBeenCalledWith('BLOCK_1', 'second', '')
  })

  it('discardDraft cancels pending save and calls deleteDraft', async () => {
    const { ref } = makeEditor({ markdown: 'some content' })
    const { result } = renderAutosave(ref)
    act(() => {
      result.current.onContentChange()
    })

    act(() => {
      result.current.discardDraft()
    })

    // Advance past debounce — saveDraft should NOT be called.
    act(() => {
      vi.advanceTimersByTime(3000)
    })
    await flushMicrotasks()

    expect(mockedSaveDraft).not.toHaveBeenCalled()
    expect(mockedDeleteDraft).toHaveBeenCalledTimes(1)
    expect(mockedDeleteDraft).toHaveBeenCalledWith('BLOCK_1')
  })

  it('version counter prevents stale save after discardDraft (race condition fix)', async () => {
    const { ref, state } = makeEditor({ markdown: 'content' })
    const { result } = renderAutosave(ref)
    act(() => {
      result.current.onContentChange()
    })

    act(() => {
      result.current.discardDraft()
    })

    act(() => {
      vi.advanceTimersByTime(2000)
    })
    await flushMicrotasks()

    expect(mockedSaveDraft).not.toHaveBeenCalled()
    expect(mockedDeleteDraft).toHaveBeenCalledTimes(1)
    expect(mockedDeleteDraft).toHaveBeenCalledWith('BLOCK_1')

    // Now a fresh edit — new timer with a new version starts.
    mockedDeleteDraft.mockClear()
    state.markdown = 'new content after discard'
    act(() => {
      result.current.onContentChange()
    })

    act(() => {
      vi.advanceTimersByTime(2000)
    })

    expect(mockedSaveDraft).toHaveBeenCalledTimes(1)
    expect(mockedSaveDraft).toHaveBeenCalledWith('BLOCK_1', 'new content after discard', '')
  })

  it('flushes draft on unmount with block ID', async () => {
    const { ref } = makeEditor({ markdown: 'content' })
    const { result, unmount } = renderAutosave(ref)
    act(() => {
      result.current.onContentChange()
    })

    unmount()
    await flushMicrotasks()

    expect(mockedFlushDraft).toHaveBeenCalledTimes(1)
    expect(mockedFlushDraft).toHaveBeenCalledWith('BLOCK_1')
  })

  it('writes and deletes no draft when blockId is null', async () => {
    const { ref } = makeEditor({ markdown: 'content' })
    const { result } = renderAutosave(ref, null)
    act(() => {
      result.current.onContentChange()
      result.current.discardDraft()
    })

    act(() => {
      vi.advanceTimersByTime(3000)
    })
    await flushMicrotasks()

    expect(mockedSaveDraft).not.toHaveBeenCalled()
    expect(mockedFlushDraft).not.toHaveBeenCalled()
    expect(mockedDeleteDraft).not.toHaveBeenCalled()
  })

  it('does not save when content is empty', () => {
    const { ref } = makeEditor({ markdown: '' })
    const { result } = renderAutosave(ref)
    act(() => {
      result.current.onContentChange()
    })

    act(() => {
      vi.advanceTimersByTime(3000)
    })

    expect(mockedSaveDraft).not.toHaveBeenCalled()
  })

  describe('a committed burst needs no draft row', () => {
    /** Type `text`, then let the content commit store `committed` before the draft timer fires. */
    function typeAndCommit(text: string, committed: string) {
      const { ref, state, handle } = makeEditor({ markdown: '' })
      const { result } = renderAutosave(ref)
      state.markdown = text
      act(() => {
        result.current.onContentChange()
      })
      ;(handle as { storedMarkdown: string }).storedMarkdown = committed
      act(() => {
        vi.advanceTimersByTime(2000)
      })
    }

    it('issues no saveDraft after a commit stored the live text', () => {
      typeAndCommit('hello', 'hello')
      expect(mockedSaveDraft).toHaveBeenCalledTimes(0)
    })

    it('still drafts a `key:: value` line the content commit leaves to blur', () => {
      typeAndCommit('status:: done', '')
      expect(mockedSaveDraft).toHaveBeenCalledTimes(1)
      expect(mockedSaveDraft).toHaveBeenCalledWith('BLOCK_1', 'status:: done', '')
    })

    it('overwrites its own row once the text is back to the committed text', () => {
      // `a` is committed; a `key:: value` line typed after it is drafted, then deleted again.
      const { ref, state } = makeEditor({ markdown: 'a\nk:: v', storedMarkdown: 'a' })
      const { result } = renderAutosave(ref)
      act(() => {
        result.current.onContentChange()
      })
      act(() => {
        vi.advanceTimersByTime(2000)
      })
      expect(mockedSaveDraft).toHaveBeenLastCalledWith('BLOCK_1', 'a\nk:: v', 'a')
      state.markdown = 'a'
      act(() => {
        result.current.onContentChange()
      })
      act(() => {
        vi.advanceTimersByTime(2000)
      })
      // Left holding the line, the row would be replayed at boot over the text the user sees.
      expect(mockedSaveDraft).toHaveBeenCalledTimes(2)
      expect(mockedSaveDraft).toHaveBeenLastCalledWith('BLOCK_1', 'a', 'a')
    })

    it('a committed edit after a discard still lets an unmount flush the tail typed after it', async () => {
      const { ref, state, handle } = makeEditor({ markdown: 'a', storedMarkdown: 'a' })
      const { result, unmount } = renderAutosave(ref)
      // The blur before the refocus discards the block's draft.
      act(() => {
        result.current.discardDraft()
      })
      state.markdown = 'ab'
      act(() => {
        result.current.onContentChange()
      })
      ;(handle as { storedMarkdown: string }).storedMarkdown = 'ab'
      act(() => {
        vi.advanceTimersByTime(2000)
      })
      expect(mockedSaveDraft).not.toHaveBeenCalled()

      state.markdown = 'abc'
      act(() => {
        result.current.onContentChange()
      })
      unmount()
      await flushMicrotasks()

      expect(mockedSaveDraft).toHaveBeenCalledWith('BLOCK_1', 'abc', 'ab')
      expect(mockedFlushDraft).toHaveBeenCalledWith('BLOCK_1')
    })
  })

  // The flush effect is keyed on `blockId` alone. Content changes
  // while the same block stays focused must never trigger a flush.
  describe('issue #715 — flush only on block change / unmount', () => {
    it('typing then idle produces exactly one trailing save and ZERO flushes', () => {
      const { ref, state } = makeEditor({ markdown: 'hello' })
      const { result } = renderAutosave(ref)

      state.markdown = 'hello'
      act(() => {
        result.current.onContentChange()
      })
      expect(mockedFlushDraft).not.toHaveBeenCalled()
      expect(mockedSaveDraft).not.toHaveBeenCalled()

      act(() => {
        vi.advanceTimersByTime(2000)
      })
      expect(mockedSaveDraft).toHaveBeenCalledTimes(1)
      expect(mockedSaveDraft).toHaveBeenCalledWith('BLOCK_1', 'hello', '')
      expect(mockedFlushDraft).not.toHaveBeenCalled()
    })

    it('pause past debounce (draft persists) then resume typing — still ZERO flushDraft', () => {
      const { ref, state } = makeEditor({ markdown: 'hello' })
      const { result } = renderAutosave(ref)
      act(() => {
        result.current.onContentChange()
      })

      // Pause >2s: debounced saveDraft persists the draft row.
      act(() => {
        vi.advanceTimersByTime(2500)
      })
      expect(mockedSaveDraft).toHaveBeenCalledTimes(1)
      expect(mockedSaveDraft).toHaveBeenCalledWith('BLOCK_1', 'hello', '')

      // Resume typing. Pre-fix, the first keystroke's cleanup flushed the
      // stale persisted draft as a real edit_block op mid-edit.
      state.markdown = 'hello w'
      act(() => {
        result.current.onContentChange()
      })
      state.markdown = 'hello wo'
      act(() => {
        result.current.onContentChange()
      })
      act(() => {
        vi.advanceTimersByTime(2000)
      })

      // The stale row is superseded by a later save — never flushed.
      expect(mockedSaveDraft).toHaveBeenCalledTimes(2)
      expect(mockedSaveDraft).toHaveBeenLastCalledWith('BLOCK_1', 'hello wo', '')
      expect(mockedFlushDraft).not.toHaveBeenCalled()
    })

    it('blockId change flushes exactly once, old block row untouched', async () => {
      const { ref, state } = makeEditor({ markdown: 'old block content' })
      const { result, rerender } = renderAutosave(ref)
      act(() => {
        result.current.onContentChange()
      })

      // Let the old block's debounced save land.
      act(() => {
        vi.advanceTimersByTime(2000)
      })
      expect(mockedSaveDraft).toHaveBeenLastCalledWith('BLOCK_1', 'old block content', '')
      mockedSaveDraft.mockClear()

      // Switch to BLOCK_2: the live editor now holds the new block's content.
      state.activeBlockId = 'BLOCK_2'
      state.markdown = 'new block content'
      rerender({ blockId: 'BLOCK_2' })
      await flushMicrotasks()

      // The OLD block's draft row must NOT be overwritten with the new text.
      expect(mockedSaveDraft).not.toHaveBeenCalledWith('BLOCK_1', 'new block content')
      // The OLD block is still flushed exactly once.
      expect(mockedFlushDraft).toHaveBeenCalledTimes(1)
      expect(mockedFlushDraft).toHaveBeenCalledWith('BLOCK_1')
    })

    it('blur then refocus SAME block (A → null → A) never flushes', async () => {
      const { ref, state } = makeEditor({ markdown: 'typed content' })
      const { result, rerender, unmount } = renderAutosave(ref)
      act(() => {
        result.current.onContentChange()
      })

      // Blur: EditableBlock passes null.
      rerender({ blockId: null })
      expect(mockedFlushDraft).not.toHaveBeenCalled()

      // Refocus same block; the null→A transition itself must not flush.
      rerender({ blockId: 'BLOCK_1' })
      state.markdown = 'typed more'
      act(() => {
        result.current.onContentChange()
      })
      expect(mockedFlushDraft).not.toHaveBeenCalled()

      // Blur again — the caller's blur handler owns the edit_block + discard,
      // so a flush here would race that delete.
      rerender({ blockId: null })
      expect(mockedFlushDraft).not.toHaveBeenCalled()

      // And unmounting after blur still must not flush.
      act(() => {
        vi.advanceTimersByTime(3000)
      })
      unmount()
      await flushMicrotasks()
      expect(mockedFlushDraft).not.toHaveBeenCalled()
    })
  })

  // Discard-on-unmount race. A synchronous `discardedRef` marker
  // suppresses the unmount flush regardless of unmount-vs-blur ordering.
  describe('issue #1065 — discard suppresses unmount flush', () => {
    it('discardDraft then unmount WITHOUT re-rendering to null does NOT flush', async () => {
      const { ref } = makeEditor({ markdown: 'stale debounced content' })
      const { result, unmount } = renderAutosave(ref)
      act(() => {
        result.current.onContentChange()
      })

      // Discard (as the blur handler does) but stay focused — no re-render to
      // null. blockIdRef still holds BLOCK_1, so the null-ref guard alone would
      // NOT prevent the flush; the discarded marker must.
      act(() => {
        result.current.discardDraft()
      })

      unmount()
      await flushMicrotasks()

      expect(mockedFlushDraft).not.toHaveBeenCalled()
      expect(mockedDeleteDraft).toHaveBeenCalledTimes(1)
      expect(mockedDeleteDraft).toHaveBeenCalledWith('BLOCK_1')
    })

    it('a real edit after a discard re-enables the unmount flush (marker cleared)', async () => {
      const { ref, state } = makeEditor({ markdown: 'content' })
      const { result, unmount } = renderAutosave(ref)
      act(() => {
        result.current.onContentChange()
      })

      act(() => {
        result.current.discardDraft()
      })

      // Real edit after the discard: a fresh save clears the marker.
      state.markdown = 'real edit after discard'
      act(() => {
        result.current.onContentChange()
      })
      act(() => {
        vi.advanceTimersByTime(2000)
      })
      expect(mockedSaveDraft).toHaveBeenCalledTimes(1)
      expect(mockedSaveDraft).toHaveBeenCalledWith('BLOCK_1', 'real edit after discard', '')

      // Now an unmount-while-focused must flush again.
      unmount()
      await flushMicrotasks()
      expect(mockedFlushDraft).toHaveBeenCalledTimes(1)
      expect(mockedFlushDraft).toHaveBeenCalledWith('BLOCK_1')
    })
  })

  // Issue #770 gap 2 — unmount-while-focused must persist the LATEST live
  // content (serialized on demand), not just the ≤2s-stale debounced row.
  describe('issue #770 gap 2 — unmount-while-focused saves latest content', () => {
    it('serializes and persists live content via saveDraft before flushing on unmount', async () => {
      // Baseline differs from the live text, so the unchanged-content skip
      // must not apply.
      const { ref, state } = makeEditor({ markdown: 'hello', originalMarkdown: 'committed' })
      const { result, unmount } = renderAutosave(ref)
      act(() => {
        result.current.onContentChange()
      })

      // Persist a debounced draft row at "hello".
      act(() => {
        vi.advanceTimersByTime(2000)
      })
      expect(mockedSaveDraft).toHaveBeenCalledTimes(1)
      expect(mockedSaveDraft).toHaveBeenLastCalledWith('BLOCK_1', 'hello', 'committed')

      // Type more WITHOUT letting the debounce fire — this <2s window was lost
      // on unmount pre-fix.
      state.markdown = 'hello world'
      act(() => {
        result.current.onContentChange()
      })

      // Unmount while focused: cleanup serializes the live editor and saves it.
      unmount()
      await flushMicrotasks()

      expect(mockedSaveDraft).toHaveBeenLastCalledWith('BLOCK_1', 'hello world', 'committed')
      expect(mockedFlushDraft).toHaveBeenCalledTimes(1)
      expect(mockedFlushDraft).toHaveBeenCalledWith('BLOCK_1')
    })

    // Content equal to the committed baseline has nothing to flush;
    // flushing would append an `edit_block` with unchanged content.
    it('unchanged content on unmount deletes the draft row instead of saving and flushing', async () => {
      const { ref, state } = makeEditor({ markdown: 'hello', originalMarkdown: 'hello' })
      const { result, unmount } = renderAutosave(ref)

      // A debounced row holding an edit the user then undid back to the baseline.
      state.markdown = 'hello typo'
      act(() => {
        result.current.onContentChange()
      })
      act(() => {
        vi.advanceTimersByTime(2000)
      })
      expect(mockedSaveDraft).toHaveBeenCalledTimes(1)
      state.markdown = 'hello'
      mockedSaveDraft.mockClear()

      unmount()
      await flushMicrotasks()

      expect(mockedSaveDraft).not.toHaveBeenCalled()
      expect(mockedFlushDraft).not.toHaveBeenCalled()
      expect(mockedDeleteDraft).toHaveBeenCalledTimes(1)
      expect(mockedDeleteDraft).toHaveBeenCalledWith('BLOCK_1')
    })

    // A block Enter split off is read as typed: its classification baseline is
    // '' but its stored text is what it was mounted with, which is what counts.
    it('a block read as typed and left untouched deletes the draft row on unmount', async () => {
      const { ref } = makeEditor({
        markdown: 'status:: done',
        originalMarkdown: '',
        storedMarkdown: 'status:: done',
      })
      const { unmount } = renderAutosave(ref)

      unmount()
      await flushMicrotasks()

      expect(mockedSaveDraft).not.toHaveBeenCalled()
      expect(mockedFlushDraft).not.toHaveBeenCalled()
      expect(mockedDeleteDraft).toHaveBeenCalledExactlyOnceWith('BLOCK_1')
    })

    // A view's unmount leave (`persistUnmount`) leaves the block first
    // and disposes of the row itself, so the row is not flushed over its save.
    it('an editor already gone from the block flushes no row on unmount', async () => {
      const { ref, state } = makeEditor({ markdown: 'hello', originalMarkdown: 'committed' })
      const { result, unmount } = renderAutosave(ref)
      act(() => {
        result.current.onContentChange()
      })
      act(() => {
        vi.advanceTimersByTime(2000)
      })
      expect(mockedSaveDraft).toHaveBeenCalledExactlyOnceWith('BLOCK_1', 'hello', 'committed')
      state.activeBlockId = null
      state.markdown = ''

      unmount()
      await flushMicrotasks()

      expect(mockedSaveDraft).toHaveBeenCalledTimes(1)
      expect(mockedFlushDraft).not.toHaveBeenCalled()
    })

    it('unmount save respects #1065 (a discarded block is not resurrected)', async () => {
      const { ref } = makeEditor({ markdown: 'stale debounced content' })
      const { result, unmount } = renderAutosave(ref)
      act(() => {
        result.current.onContentChange()
      })

      act(() => {
        result.current.discardDraft()
      })
      mockedSaveDraft.mockClear()

      unmount()
      await flushMicrotasks()

      // The discarded marker suppresses BOTH the gap-2 final save and the flush.
      expect(mockedSaveDraft).not.toHaveBeenCalled()
      expect(mockedFlushDraft).not.toHaveBeenCalled()
    })
  })

  // Issue #770 gap 3 — emptying a block's text must discard the draft row so a
  // hard kill cannot resurrect old text at boot.
  describe('issue #770 gap 3 — emptying discards the draft row', () => {
    it('clearing typed text (non-empty → empty) discards the draft', async () => {
      const { ref, state } = makeEditor({ markdown: 'hello' })
      const { result } = renderAutosave(ref)
      act(() => {
        result.current.onContentChange()
      })

      // Persist a draft row first.
      act(() => {
        vi.advanceTimersByTime(2000)
      })
      expect(mockedSaveDraft).toHaveBeenCalledTimes(1)

      // User clears the block.
      state.markdown = ''
      act(() => {
        result.current.onContentChange()
      })
      await flushMicrotasks()

      // The stale row is deleted (not left to resurrect at boot)...
      expect(mockedDeleteDraft).toHaveBeenCalledTimes(1)
      expect(mockedDeleteDraft).toHaveBeenCalledWith('BLOCK_1')

      // ...and no further save fires for the now-empty block.
      act(() => {
        vi.advanceTimersByTime(3000)
      })
      expect(mockedSaveDraft).toHaveBeenCalledTimes(1)
    })

    it('a block that merely STARTED empty does NOT discard', () => {
      const { ref } = makeEditor({ markdown: '' })
      const { result } = renderAutosave(ref)
      act(() => {
        result.current.onContentChange()
      })

      expect(mockedDeleteDraft).not.toHaveBeenCalled()
      expect(mockedSaveDraft).not.toHaveBeenCalled()
    })

    it('emptying then unmounting does NOT flush (discard marker set)', async () => {
      const { ref, state } = makeEditor({ markdown: 'hello' })
      const { result, unmount } = renderAutosave(ref)
      act(() => {
        result.current.onContentChange()
      })
      act(() => {
        vi.advanceTimersByTime(2000)
      })

      // Clear text, then unmount while focused.
      state.markdown = ''
      act(() => {
        result.current.onContentChange()
      })
      mockedSaveDraft.mockClear()
      unmount()
      await flushMicrotasks()

      // The clear marked BLOCK_1 discarded, so unmount cleanup neither saves
      // nor flushes stale content.
      expect(mockedSaveDraft).not.toHaveBeenCalled()
      expect(mockedFlushDraft).not.toHaveBeenCalled()
    })

    it('retyping after a clear re-enables saving (marker cleared on fresh save)', async () => {
      const { ref, state } = makeEditor({ markdown: 'hello' })
      const { result } = renderAutosave(ref)
      act(() => {
        result.current.onContentChange()
      })
      act(() => {
        vi.advanceTimersByTime(2000)
      })

      state.markdown = ''
      act(() => {
        result.current.onContentChange()
      }) // clear → discard + marker
      await flushMicrotasks()
      expect(mockedDeleteDraft).toHaveBeenCalledTimes(1)

      // User types again; a fresh save must go through, clearing the marker.
      state.markdown = 'new text'
      act(() => {
        result.current.onContentChange()
      })
      act(() => {
        vi.advanceTimersByTime(2000)
      })
      expect(mockedSaveDraft).toHaveBeenLastCalledWith('BLOCK_1', 'new text', '')
    })
  })

  // Findings 2/48 — blur-path save failure must NOT destroy the draft row.
  describe('findings 2/48 — deferred delete keyed on save outcome', () => {
    it('keeps the row while the edit IPC is in flight, deletes on resolve(true)', async () => {
      const { ref } = makeEditor({ markdown: 'typed paragraph' })
      const { result } = renderAutosave(ref)

      let resolveOutcome: (ok: boolean) => void = () => {}
      const outcome = new Promise<boolean>((resolve) => {
        resolveOutcome = resolve
      })

      act(() => {
        result.current.discardDraft(outcome)
      })

      // The row must survive while the edit IPC is still in flight.
      expect(mockedDeleteDraft).not.toHaveBeenCalled()

      await act(async () => {
        resolveOutcome(true)
      })
      await flushMicrotasks()

      expect(mockedDeleteDraft).toHaveBeenCalledTimes(1)
      expect(mockedDeleteDraft).toHaveBeenCalledWith('BLOCK_1')
    })

    it('keeps the row when the save resolves false, and leaves writing it to the store', async () => {
      const { ref } = makeEditor({ markdown: 'typed paragraph' })
      const { result } = renderAutosave(ref)
      mockedSaveDraft.mockClear()

      act(() => {
        result.current.discardDraft(Promise.resolve(false))
      })
      await flushMicrotasks()

      // The store's failed edit wrote the row with its base (`markUnsaved`); a
      // second write here, with none, would lose it.
      expect(mockedDeleteDraft).not.toHaveBeenCalled()
      expect(mockedSaveDraft).not.toHaveBeenCalled()
    })

    it('treats a rejected save outcome as failure (keeps the row)', async () => {
      const { ref } = makeEditor({ markdown: 'typed paragraph' })
      const { result } = renderAutosave(ref)

      act(() => {
        result.current.discardDraft(Promise.reject(new Error('escaped')))
      })
      await flushMicrotasks()

      expect(mockedDeleteDraft).not.toHaveBeenCalled()
    })

    it('does not delete when a newer debounced save has superseded the discard', async () => {
      const { ref, state } = makeEditor({ markdown: 'first text' })
      const { result } = renderAutosave(ref)

      let resolveOutcome: (ok: boolean) => void = () => {}
      const outcome = new Promise<boolean>((resolve) => {
        resolveOutcome = resolve
      })
      act(() => {
        result.current.discardDraft(outcome)
      })

      // User refocuses the same block and types; a fresh debounced save writes
      // a NEW draft row that the late deleteDraft must not destroy.
      state.markdown = 'newer text'
      act(() => {
        result.current.onContentChange()
      })
      act(() => {
        vi.advanceTimersByTime(2000)
      })
      expect(mockedSaveDraft).toHaveBeenCalledWith('BLOCK_1', 'newer text', '')

      await act(async () => {
        resolveOutcome(true)
      })
      await flushMicrotasks()

      expect(mockedDeleteDraft).not.toHaveBeenCalled()
    })

    it('discardDraft with no outcome deletes without waiting for a save', async () => {
      const { ref } = makeEditor({ markdown: 'content' })
      const { result } = renderAutosave(ref)

      act(() => {
        result.current.discardDraft()
      })
      await flushMicrotasks()

      expect(mockedDeleteDraft).toHaveBeenCalledTimes(1)
      expect(mockedDeleteDraft).toHaveBeenCalledWith('BLOCK_1')
    })
  })

  // The row of a block whose save failed is the only other copy of its text.
  describe('a block whose save failed', () => {
    /** The store's failed edit: `typed` could not replace `held`. */
    async function saveFailed(typed: string, held: string | null) {
      await markUnsaved('BLOCK_1', typed, held)
      mockedSaveDraft.mockClear()
    }

    it('keeps its row through a discard with nothing saved', async () => {
      const { ref } = makeEditor({ markdown: 'typed' })
      const { result } = renderAutosave(ref)
      await saveFailed('typed', 'held')

      act(() => {
        result.current.discardDraft()
      })
      await flushMicrotasks()

      expect(mockedDeleteDraft).not.toHaveBeenCalled()
    })

    it('drafts newer text from the text the backend holds, not the editor’s', async () => {
      const { ref, state } = makeEditor({ markdown: 'typed', storedMarkdown: 'typed' })
      const { result } = renderAutosave(ref)
      await saveFailed('typed', 'held')

      state.markdown = 'typed more'
      act(() => {
        result.current.onContentChange()
      })
      act(() => {
        vi.advanceTimersByTime(2000)
      })

      expect(mockedSaveDraft).toHaveBeenCalledWith('BLOCK_1', 'typed more', 'held')
    })

    it('is not flushed when the focus moves to another block', async () => {
      const { ref } = makeEditor({ markdown: 'typed' })
      const { rerender } = renderAutosave(ref)
      await saveFailed('typed', 'held')

      rerender({ blockId: 'BLOCK_2' })
      await flushMicrotasks()

      expect(mockedFlushDraft).not.toHaveBeenCalled()
      expect(mockedSaveDraft).not.toHaveBeenCalled()
    })

    it('takes the text typed since into its row when the block unmounts focused', async () => {
      const { ref, state } = makeEditor({ markdown: 'typed', storedMarkdown: 'typed' })
      const { unmount } = renderAutosave(ref)
      await saveFailed('typed', 'held')

      state.markdown = 'typed more'
      unmount()
      await flushMicrotasks()

      expect(mockedSaveDraft).toHaveBeenCalledWith('BLOCK_1', 'typed more', 'held')
      expect(unsavedEdit('BLOCK_1')).toMatchObject({ content: 'typed more', base: 'held' })
      expect(mockedFlushDraft).not.toHaveBeenCalled()
    })

    it('writes nothing when the block unmounts focused with nothing typed since', async () => {
      const { ref } = makeEditor({ markdown: 'typed', storedMarkdown: 'typed' })
      const { unmount } = renderAutosave(ref)
      await saveFailed('typed', 'held')

      unmount()
      await flushMicrotasks()

      expect(mockedSaveDraft).not.toHaveBeenCalled()
      expect(mockedFlushDraft).not.toHaveBeenCalled()
      expect(mockedDeleteDraft).not.toHaveBeenCalled()
    })
  })

  // The debounced row is the ONLY crash/kill safety net, but a
  // trailing debounce can be missing or ~2s stale when the OS backgrounds then
  // kills the webview. Effect C serializes the live editor on demand at that
  // moment.
  describe('finding 3 — background/close flush of live content', () => {
    afterEach(() => {
      Object.defineProperty(document, 'visibilityState', {
        value: 'visible',
        configurable: true,
      })
    })

    function setVisibility(state: 'hidden' | 'visible') {
      Object.defineProperty(document, 'visibilityState', {
        value: state,
        configurable: true,
      })
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'))
      })
    }

    it('serializes and persists latest live content when the document becomes hidden', () => {
      const { ref, state } = makeEditor({ markdown: 'hello', storedMarkdown: 'hello' })
      renderAutosave(ref)
      state.markdown = 'hello world'

      setVisibility('hidden')

      expect(mockedSaveDraft).toHaveBeenCalledTimes(1)
      expect(mockedSaveDraft).toHaveBeenCalledWith('BLOCK_1', 'hello world', 'hello')
    })

    it('persists latest live content on pagehide', () => {
      const { ref, state } = makeEditor({ markdown: 'hello' })
      renderAutosave(ref)
      state.markdown = 'hello world'

      act(() => {
        window.dispatchEvent(new Event('pagehide'))
      })

      expect(mockedSaveDraft).toHaveBeenCalledTimes(1)
      expect(mockedSaveDraft).toHaveBeenCalledWith('BLOCK_1', 'hello world', '')
    })

    // The stored text is still `a` while the commit of `a b` is unanswered:
    // replayed from `a` over the committed `a b`, `a b c` becomes `a b b c`.
    it('saves no base while an edit of the block is unanswered', async () => {
      const inFlight = new Set(['BLOCK_1'])
      const { ref, state } = makeEditor({ markdown: 'a b', storedMarkdown: 'a' })
      const { result, unmount } = renderAutosave(ref, 'BLOCK_1', (id) => inFlight.has(id))
      state.markdown = 'a b c'

      act(() => {
        result.current.onContentChange()
        vi.advanceTimersByTime(2000)
      })
      expect(mockedSaveDraft).toHaveBeenLastCalledWith('BLOCK_1', 'a b c', null)

      act(() => {
        window.dispatchEvent(new Event('pagehide'))
      })
      expect(mockedSaveDraft).toHaveBeenCalledTimes(2)
      expect(mockedSaveDraft).toHaveBeenLastCalledWith('BLOCK_1', 'a b c', null)

      unmount()
      await flushMicrotasks()
      expect(mockedSaveDraft).toHaveBeenCalledTimes(3)
      expect(mockedSaveDraft).toHaveBeenLastCalledWith('BLOCK_1', 'a b c', null)

      // Answered: the stored text is the base again.
      inFlight.clear()
      renderAutosave(ref, 'BLOCK_1', (id) => inFlight.has(id))
      act(() => {
        window.dispatchEvent(new Event('pagehide'))
      })
      expect(mockedSaveDraft).toHaveBeenCalledTimes(4)
      expect(mockedSaveDraft).toHaveBeenLastCalledWith('BLOCK_1', 'a b c', 'a')
    })

    /** Whether the app may end, once every callback that is due has run. */
    async function mayEnd(): Promise<() => Promise<boolean>> {
      let ended = false
      void saveBeforeExit().then(() => {
        ended = true
      })
      return async () => {
        await vi.advanceTimersByTimeAsync(0)
        return ended
      }
    }

    it('keeps the app until the draft of what is being typed is stored', async () => {
      const row = deferred<{ status: 'ok'; data: null }>()
      mockedSaveDraft.mockReturnValueOnce(row.promise)
      const { ref } = makeEditor({ markdown: '#tag', storedMarkdown: '' })
      renderAutosave(ref)

      const ended = await mayEnd()
      expect(await ended()).toBe(false)
      row.resolve({ status: 'ok', data: null })

      expect(await ended()).toBe(true)
    })

    // Sent after it, the draft of what was typed since could be stored first.
    it('keeps the app until the draft of an earlier pause is stored, before the last', async () => {
      const row = deferred<{ status: 'ok'; data: null }>()
      mockedSaveDraft.mockReturnValueOnce(row.promise)
      const { ref, state } = makeEditor({ markdown: '#ta', storedMarkdown: '' })
      const { result } = renderAutosave(ref)
      act(() => {
        result.current.onContentChange()
        vi.advanceTimersByTime(2000)
      })
      state.markdown = '#tag'

      const ended = await mayEnd()
      expect(await ended()).toBe(false)
      expect(mockedSaveDraft).toHaveBeenCalledOnce()
      row.resolve({ status: 'ok', data: null })

      expect(await ended()).toBe(true)
      expect(mockedSaveDraft).toHaveBeenLastCalledWith('BLOCK_1', '#tag', '')
    })

    // Left behind, the older text in it is written over the saved one at the next start.
    it('keeps the app until the draft of a block just saved is deleted', async () => {
      const saved = deferred<boolean>()
      const { ref } = makeEditor({ markdown: 'hello', storedMarkdown: 'hello' })
      const { result } = renderAutosave(ref)
      act(() => result.current.discardDraft(saved.promise))

      const ended = await mayEnd()
      expect(await ended()).toBe(false)
      saved.resolve(true)

      expect(await ended()).toBe(true)
      expect(mockedDeleteDraft).toHaveBeenCalledExactlyOnceWith('BLOCK_1')
    })

    it('does not save empty content on hidden', () => {
      const { ref } = makeEditor({ markdown: '' })
      renderAutosave(ref)

      setVisibility('hidden')

      expect(mockedSaveDraft).not.toHaveBeenCalled()
    })

    // A row for a block nobody edited is written to it at the next start, as a recovered draft.
    it('does not save a block that holds the stored text on hidden or pagehide', () => {
      const { ref } = makeEditor({ markdown: 'hello', storedMarkdown: 'hello' })
      renderAutosave(ref)

      setVisibility('hidden')
      act(() => {
        window.dispatchEvent(new Event('pagehide'))
      })

      expect(mockedSaveDraft).not.toHaveBeenCalled()
    })

    it('writes the stored text over a row that holds text since taken back', () => {
      const { ref, state } = makeEditor({ markdown: 'hello', storedMarkdown: 'hello' })
      const { result } = renderAutosave(ref)
      state.markdown = 'hello world'
      act(() => {
        result.current.onContentChange()
        vi.advanceTimersByTime(2000)
      })
      expect(mockedSaveDraft).toHaveBeenLastCalledWith('BLOCK_1', 'hello world', 'hello')
      state.markdown = 'hello'

      setVisibility('hidden')

      expect(mockedSaveDraft).toHaveBeenLastCalledWith('BLOCK_1', 'hello', 'hello')
    })

    it('does not save when no block is focused (blockId null)', () => {
      const { ref } = makeEditor({ markdown: 'stale content' })
      renderAutosave(ref, null)

      setVisibility('hidden')
      act(() => {
        window.dispatchEvent(new Event('pagehide'))
      })

      expect(mockedSaveDraft).not.toHaveBeenCalled()
    })

    it('does not save when the live editor switched to another block', () => {
      const { ref, state } = makeEditor({ markdown: 'hello world' })
      renderAutosave(ref)
      // Editor re-mounted elsewhere: the live doc no longer belongs to BLOCK_1.
      state.activeBlockId = 'OTHER'

      setVisibility('hidden')

      expect(mockedSaveDraft).not.toHaveBeenCalled()
    })
  })

  // Finding 3 (max-latency cap) — continuous typing resets the trailing
  // debounce on every keystroke; once a save has been pending longer than the
  // cap it fires immediately.
  describe('finding 3 — max-latency cap on the trailing debounce', () => {
    it('continuous typing (never pausing 2s) still persists a draft within the cap', () => {
      const { ref, state } = makeEditor({ markdown: 'c0' })
      const { result } = renderAutosave(ref)
      act(() => {
        result.current.onContentChange()
      })

      // Keystrokes every second — each one resets the 2s trailing debounce.
      for (let i = 1; i <= 4; i++) {
        act(() => {
          vi.advanceTimersByTime(1000)
        })
        state.markdown = `c${i}`
        act(() => {
          result.current.onContentChange()
        })
      }
      expect(mockedSaveDraft).not.toHaveBeenCalled()

      // The 5th keystroke lands at the 5s cap — the save fires immediately
      // instead of re-arming another 2s trailing window.
      act(() => {
        vi.advanceTimersByTime(1000)
      })
      state.markdown = 'c5'
      act(() => {
        result.current.onContentChange()
      })
      act(() => {
        vi.advanceTimersByTime(0)
      })

      expect(mockedSaveDraft).toHaveBeenCalledTimes(1)
      expect(mockedSaveDraft).toHaveBeenCalledWith('BLOCK_1', 'c5', '')
    })

    it('the cap window resets after a capped save (no immediate re-fire)', () => {
      const { ref, state } = makeEditor({ markdown: 'c0' })
      const { result } = renderAutosave(ref)
      act(() => {
        result.current.onContentChange()
      })

      for (let i = 1; i <= 5; i++) {
        act(() => {
          vi.advanceTimersByTime(1000)
        })
        state.markdown = `c${i}`
        act(() => {
          result.current.onContentChange()
        })
      }
      act(() => {
        vi.advanceTimersByTime(0)
      })
      expect(mockedSaveDraft).toHaveBeenCalledTimes(1)

      // Next keystroke starts a fresh run: an ordinary 2s trailing debounce.
      act(() => {
        vi.advanceTimersByTime(1000)
      })
      state.markdown = 'c6'
      act(() => {
        result.current.onContentChange()
      })
      act(() => {
        vi.advanceTimersByTime(1999)
      })
      expect(mockedSaveDraft).toHaveBeenCalledTimes(1)
      act(() => {
        vi.advanceTimersByTime(1)
      })
      expect(mockedSaveDraft).toHaveBeenCalledTimes(2)
      expect(mockedSaveDraft).toHaveBeenLastCalledWith('BLOCK_1', 'c6', '')
    })
  })

  // Autosave is the canonical `pool_busy` consumer.
  describe('issue #106 — pool_busy back-pressure', () => {
    it('retries saveDraft when the IPC rejects with kind="pool_busy"', async () => {
      mockedSaveDraft
        .mockRejectedValueOnce({ kind: 'pool_busy', message: 'pool exhausted' })
        .mockResolvedValueOnce({ status: 'ok', data: null })

      const { ref } = makeEditor({ markdown: 'content' })
      const { result } = renderAutosave(ref)
      act(() => {
        result.current.onContentChange()
      })

      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000)
      })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(200)
      })

      expect(mockedSaveDraft).toHaveBeenCalledTimes(2)
      expect(mockedSaveDraft).toHaveBeenNthCalledWith(1, 'BLOCK_1', 'content', '')
      expect(mockedSaveDraft).toHaveBeenNthCalledWith(2, 'BLOCK_1', 'content', '')
    })

    it('does NOT retry on kind="database" (existing log-only behaviour)', async () => {
      mockedSaveDraft.mockRejectedValue({ kind: 'database', message: 'syntax error' })

      const { ref } = makeEditor({ markdown: 'content' })
      const { result } = renderAutosave(ref)
      act(() => {
        result.current.onContentChange()
      })

      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000)
      })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(500)
      })

      expect(mockedSaveDraft).toHaveBeenCalledTimes(1)
    })
  })
})
