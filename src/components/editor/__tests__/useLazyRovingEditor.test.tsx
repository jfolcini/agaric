/**
 * Behavioural tests for the lazy roving-editor facade.
 *
 * Verifies the read-only → editable swap is seamless and loses no pipeline
 * state: the facade is a stub (editor null) until the runtime loads, `mount()`
 * buffers + triggers the load, and once the live editor arrives the hook adopts
 * it — replaying the buffered mount and transferring the buffered `onUpdate`
 * callback — so every RovingEditorHandle invariant is preserved across the swap.
 */

import { act, fireEvent, render, waitFor } from '@testing-library/react'
import { Editor } from '@tiptap/core'
import Document from '@tiptap/extension-document'
import Paragraph from '@tiptap/extension-paragraph'
import Text from '@tiptap/extension-text'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'

import type { EditorSurfaceProps } from '@/components/editor/editor-surface-context'
import { useLazyRovingEditor } from '@/components/editor/useLazyRovingEditor'
import type { RovingEditorHandle } from '@/editor/use-roving-editor'
import { useBlockStore } from '@/stores/blocks'

// The lazy editor-runtime chunk is mocked: its host captures the `onReady`
// callback so the test can hand over a "live" editor on demand, exactly as the
// real host does once useRovingEditor has constructed the Editor.
let capturedOnReady: ((h: RovingEditorHandle, s: (p: EditorSurfaceProps) => null) => void) | null =
  null
vi.mock('@/components/editor/RovingEditorHost', () => ({
  RovingEditorHost: ({
    onReady,
  }: {
    onReady: (h: RovingEditorHandle, s: (p: EditorSurfaceProps) => null) => void
  }) => {
    capturedOnReady = onReady
    return null
  },
}))

const MockSurface = (_props: EditorSurfaceProps): null => null

function makeLiveHandle(overrides: Partial<RovingEditorHandle> = {}): RovingEditorHandle {
  return {
    editor: {} as RovingEditorHandle['editor'], // non-null → "live"
    mount: vi.fn(),
    updateListMarker: vi.fn(),
    unmount: vi.fn(() => null),
    activeBlockId: null,
    getMarkdown: vi.fn(() => null),
    splitAtCaret: vi.fn(() => null),
    originalMarkdown: '',
    setOnUpdate: vi.fn(),
    markCommitted: vi.fn(),
    storedMarkdown: '',
    readAsTyped: vi.fn(),
    mountCount: 0,
    ...overrides,
  }
}

let latest: ReturnType<typeof useLazyRovingEditor> | null = null
function Harness(): ReactNode {
  const result = useLazyRovingEditor({} as never)
  // oxlint-disable-next-line react/globals -- test harness: publishes the hook's render result to an outer variable so assertions outside the React tree can read it; not production render logic
  latest = result
  return result.editorHost
}

beforeEach(() => {
  capturedOnReady = null
  latest = null
})
afterEach(() => {
  vi.useRealTimers()
})

describe('useLazyRovingEditor (#2939)', () => {
  it('starts as a read-only stub: editor null, no surface published', () => {
    render(<Harness />)
    expect(latest?.rovingEditor.editor).toBeNull()
    expect(latest?.editorSurface).toBeNull()
  })

  it('mount() buffers the request, triggers the load, then adopts the live editor', async () => {
    render(<Harness />)

    // Focus a block before the runtime is ready → buffered on the stub.
    act(() => {
      latest?.rovingEditor.mount('BLK_1', 'hello world')
    })
    // Stub reflects the pending block so focus bookkeeping stays consistent.
    expect(latest?.rovingEditor.editor).toBeNull()
    expect(latest?.rovingEditor.activeBlockId).toBe('BLK_1')
    expect(latest?.rovingEditor.originalMarkdown).toBe('hello world')

    // The lazy host mounts and hands us its onReady.
    await waitFor(() => expect(capturedOnReady).not.toBeNull())

    const live = makeLiveHandle()
    act(() => {
      capturedOnReady?.(live, MockSurface)
    })

    // Adopted: facade is now the live handle, surface is published…
    expect(latest?.rovingEditor).toBe(live)
    expect(latest?.editorSurface).toBe(MockSurface)
    // …and the buffered mount was replayed onto the live editor (no lost focus).
    expect(live.mount).toHaveBeenCalledWith('BLK_1', 'hello world', undefined)
  })

  it.each([
    ['a field', '<input>', 'input'],
    ['an open menu', '<div role="dialog"><button>Row</button></div>', 'button'],
  ])('ends the edit instead when the user has gone to %s', async (_, html, target) => {
    const elsewhere = document.createElement('div')
    elsewhere.innerHTML = html
    document.body.append(elsewhere)
    onTestFinished(() => elsewhere.remove())
    render(<Harness />)
    act(() => {
      useBlockStore.getState().setFocused('BLK_1')
      latest?.rovingEditor.mount('BLK_1', 'x')
    })
    await waitFor(() => expect(capturedOnReady).not.toBeNull())

    elsewhere.querySelector<HTMLElement>(target)?.focus()
    const live = makeLiveHandle()
    act(() => {
      capturedOnReady?.(live, MockSurface)
    })
    expect(live.mount).not.toHaveBeenCalled()
    expect(useBlockStore.getState().focusedBlockId).toBeNull()
  })

  it.each([
    ['asked for it', '<input>', 'before'],
    [
      'is in the emoji picker, which writes into it',
      '<div role="dialog" data-editor-portal><input></div>',
      'after',
    ],
  ])('mounts when the field with the focus %s', async (_, html, focused) => {
    const overlay = document.createElement('div')
    overlay.innerHTML = html
    document.body.append(overlay)
    onTestFinished(() => overlay.remove())
    const field = overlay.querySelector('input')
    if (focused === 'before') field?.focus()
    render(<Harness />)
    act(() => {
      latest?.rovingEditor.mount('BLK_1', 'x')
    })
    await waitFor(() => expect(capturedOnReady).not.toBeNull())
    if (focused === 'after') field?.focus()
    const live = makeLiveHandle()
    act(() => {
      capturedOnReady?.(live, MockSurface)
    })
    expect(live.mount).toHaveBeenCalledTimes(1)
  })

  describe('what is typed before the editor is there', () => {
    /** A live editor whose mount takes the caret, as the roving one's does. */
    function liveEditor() {
      const element = document.createElement('div')
      document.body.append(element)
      const editor = new Editor({ element, extensions: [Document, Paragraph, Text] })
      onTestFinished(() => {
        editor.destroy()
        element.remove()
      })
      const mount = vi.fn(() => editor.view.focus())
      return { editor, live: makeLiveHandle({ editor, mount }) }
    }
    const type = (text: string): void => {
      for (const key of text) fireEvent.keyDown(document.body, { key })
    }
    async function openBlock(blockId = 'BLK_1') {
      const view = render(<Harness />)
      act(() => latest?.rovingEditor.mount(blockId, ''))
      await waitFor(() => expect(capturedOnReady).not.toBeNull())
      return view
    }
    const load = (live: RovingEditorHandle) => act(async () => capturedOnReady?.(live, MockSurface))

    it('goes into the block, also past a press on it', async () => {
      await openBlock()
      type('mi')
      fireEvent.pointerDown(document.body)
      act(() => latest?.rovingEditor.mount('BLK_1', ''))
      type('lk')
      const { editor, live } = liveEditor()
      await load(live)
      expect(editor.getText()).toBe('milk')
    })

    it('is not for another block', async () => {
      await openBlock()
      type('mi')
      act(() => latest?.rovingEditor.mount('BLK_2', ''))
      type('eggs')
      const { editor, live } = liveEditor()
      await load(live)
      expect(editor.getText()).toBe('eggs')
    })

    it('goes to the field it is typed in, where one has the focus', async () => {
      const field = document.createElement('input')
      document.body.append(field)
      onTestFinished(() => field.remove())
      field.focus()
      await openBlock()
      expect(fireEvent.keyDown(field, { key: 'm' })).toBe(true)
    })

    it.each<[string, (view: { unmount: () => void }) => void]>([
      ['the block is left', () => latest?.rovingEditor.unmount()],
      ['the page is left', ({ unmount }) => unmount()],
    ])('is kept no more once %s', async (_, leave) => {
      const view = await openBlock()
      expect(fireEvent.keyDown(document.body, { key: 'm' })).toBe(false)
      act(() => leave(view))
      expect(fireEvent.keyDown(document.body, { key: 'm' })).toBe(true)
    })
  })

  it('transfers a pre-load onUpdate callback to the live editor on adopt', async () => {
    render(<Harness />)
    const cb = vi.fn()
    act(() => {
      latest?.rovingEditor.mount('BLK_1', 'x')
      latest?.rovingEditor.setOnUpdate(cb) // registered against the stub
    })
    await waitFor(() => expect(capturedOnReady).not.toBeNull())

    const live = makeLiveHandle()
    act(() => {
      capturedOnReady?.(live, MockSurface)
    })
    // The buffered callback is handed to the real editor so autosave/commit
    // keep firing after the swap.
    expect(live.setOnUpdate).toHaveBeenCalledWith(cb)
  })

  // A consumer's ref still holds the stub for the rest of the adopting commit:
  // an Outgoing links row focusing its block then mounted onto the stub, and the
  // block showed an empty, unfocused editor on the real backend.
  it('hands a call on the stub to the live editor once it is adopted', async () => {
    render(<Harness />)
    const stub = latest?.rovingEditor as RovingEditorHandle
    act(() => {
      stub.mount('BLK_1', 'x')
    })
    await waitFor(() => expect(capturedOnReady).not.toBeNull())
    const live = makeLiveHandle({
      activeBlockId: 'BLK_LIVE',
      storedMarkdown: 'stored',
      mountCount: 2,
    })
    const cb = vi.fn()
    // In the adopting act, before the render that swaps the facade.
    act(() => {
      capturedOnReady?.(live, MockSurface)
      stub.mount('BLK_2', 'later')
      stub.setOnUpdate(cb)
      stub.markCommitted('committed')
    })

    expect(live.mount).toHaveBeenLastCalledWith('BLK_2', 'later', undefined)
    expect(live.setOnUpdate).toHaveBeenLastCalledWith(cb)
    expect(live.markCommitted).toHaveBeenCalledWith('committed')
    expect(stub.editor).toBe(live.editor)
    expect(stub.activeBlockId).toBe('BLK_LIVE')
    expect(stub.storedMarkdown).toBe('stored')
    expect(stub.mountCount).toBe(2)
  })

  it('loads the editor for what waits for it, and lets it go with the tree', async () => {
    // A busy browser: only what waits loads it.
    vi.stubGlobal('requestIdleCallback', () => 0)
    onTestFinished(() => void vi.unstubAllGlobals())
    const { unmount } = render(<Harness />)
    const settled = vi.fn()
    void latest?.editorLoaded().then(settled)
    await waitFor(() => expect(capturedOnReady).not.toBeNull())
    expect(settled).not.toHaveBeenCalled()
    act(() => capturedOnReady?.(makeLiveHandle(), MockSurface))
    await waitFor(() => expect(settled).toHaveBeenCalledTimes(1))
    await latest?.editorLoaded()
    unmount()

    const gone = render(<Harness />)
    void latest?.editorLoaded().then(settled)
    gone.unmount()
    await waitFor(() => expect(settled).toHaveBeenCalledTimes(2))
  })

  it('ignores an onReady whose editor is not yet live (waits for a real editor)', async () => {
    render(<Harness />)
    act(() => {
      latest?.rovingEditor.mount('BLK_1', 'x')
    })
    await waitFor(() => expect(capturedOnReady).not.toBeNull())

    // Host publishes a handle whose editor is still null (first render).
    const notLive = makeLiveHandle({ editor: null })
    act(() => {
      capturedOnReady?.(notLive, MockSurface)
    })
    // Facade stays the stub; the buffered mount is NOT replayed onto a dead editor.
    expect(latest?.rovingEditor).not.toBe(notLive)
    expect(latest?.rovingEditor.editor).toBeNull()
    expect(notLive.mount).not.toHaveBeenCalled()
  })

  it('prefetches + constructs the editor on idle even without an interaction', async () => {
    vi.useFakeTimers()
    render(<Harness />)
    // scheduleIdle falls back to setTimeout(0) under jsdom. Assert a timer was
    // actually ARMED before running it — this is what distinguishes a real
    // deferral from a `scheduleIdle` that invokes its callback inline (which
    // would leave the editor host mounted, and this whole test green, with no
    // timer ever scheduled). Without this line the mutant that deletes the
    // deferral survives: `capturedOnReady` becomes non-null either way.
    //
    // That reasoning holds only while `scheduleIdle` takes its `setTimeout`
    // fallback. Pin the precondition, so a DOM-env bump that adds
    // `requestIdleCallback` names itself rather than surfacing as a bogus
    // "deferral was inlined" failure.
    expect(typeof requestIdleCallback).toBe('undefined')
    expect(vi.getTimerCount()).toBeGreaterThan(0)
    act(() => {
      vi.runOnlyPendingTimers()
    })
    // The lazy host is now in the tree; flush the dynamic import microtask.
    // Explicit 8000ms for parity with `asyncUtilTimeout` (`src/test-setup.ts`);
    // `vi.waitFor` does not read that setting and would otherwise wait 1000ms
    // for a dynamic import under CI contention.
    await vi.waitFor(() => expect(capturedOnReady).not.toBeNull(), { timeout: 8000 })
  })
})
