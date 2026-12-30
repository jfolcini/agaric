/**
 * Tests for useEditorBlur hook.
 *
 * Validates:
 *  - Happy path: blur when focus moves outside portals triggers edit
 *  - Portal guard: blur when relatedTarget is inside a portal does NOT trigger edit
 *  - Portal guard: blur when a visible portal is in the DOM does NOT trigger edit
 *  - Split: blur with multi-paragraph content triggers splitBlock
 *  - Stale: blur after editor moved to a different block is ignored
 *  - No active block: blur with no active block is ignored
 *  - New-block early persist: saves typed content for empty originalMarkdown
 *  - discardDraft is called after successful unmount with changes
 *  - internal portals (inside editor wrapper) do not prevent save
 */

import { act, render, renderHook } from '@testing-library/react'
import { createElement, useLayoutEffect, useState } from 'react'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { EDITOR_PORTAL_SELECTOR } from '@/editor/editor-portal'
import type { RovingEditorHandle } from '@/editor/use-roving-editor'
import { useDraftAutosave } from '@/hooks/useDraftAutosave'
import { useEditorBlur } from '@/hooks/useEditorBlur'
import { registerActiveDraftFlush } from '@/lib/active-draft-flush'
import { useBlockStore } from '@/stores/blocks'

// Only used by the findings-2/48 integration tests (real useDraftAutosave
// composed with useEditorBlur) and the inline-property tests (the
// commit flow's getPropertyDef/setProperty IPCs); the plain useEditorBlur
// unit tests never reach IPC.
// The integration tests drive the real `useDraftAutosave`, which now calls
// `commands.{saveDraft,flushDraft,deleteDraft}` from `@/lib/bindings`, and the
// #2675 tests drive the real `commitInlineProperties`, which now calls
// `commands.{getPropertyDef,listPropertyDefs,setProperty}` — each unwraps the
// `Result` envelope.
// `saveDraft`/`deleteDraft`/`getPropertyDef` and `setProperty`
// retired their hand-written wrappers, so only `commands.*` is mocked — assert
// on the bare `mockSaveDraft`/`mockDeleteDraft`/`mockGetPropertyDef`/
// `mockSetProperty` spies.
// All spies resolve the `{ status: 'ok', data }` shape.
const {
  mockSaveDraft,
  mockFlushDraft,
  mockDeleteDraft,
  mockGetPropertyDef,
  mockListPropertyDefs,
  mockSetProperty,
  mockSetTodoState,
} = vi.hoisted(() => ({
  mockSaveDraft: vi.fn(() => Promise.resolve({ status: 'ok', data: null })),
  mockFlushDraft: vi.fn(() => Promise.resolve({ status: 'ok', data: null })),
  mockDeleteDraft: vi.fn(() => Promise.resolve({ status: 'ok', data: null })),
  mockGetPropertyDef: vi.fn(() => Promise.resolve({ status: 'ok', data: null })),
  // A key with no definition of its own is folded against them all.
  mockListPropertyDefs: vi.fn(() =>
    Promise.resolve({
      status: 'ok',
      data: { items: [], next_cursor: null, has_more: false, total_count: null },
    }),
  ),
  mockSetProperty: vi.fn(() => Promise.resolve({ status: 'ok', data: { op_refs: [] } })),
  // The checkbox-fold-on-blur tests drive the real `commitCheckboxState`,
  // which calls `commands.setTodoState`.
  mockSetTodoState: vi.fn(() => Promise.resolve({ status: 'ok', data: { todo_state: 'TODO' } })),
}))

vi.mock('@/lib/bindings', async () => {
  const actual = await vi.importActual<typeof import('@/lib/bindings')>('@/lib/bindings')
  return {
    ...actual,
    commands: {
      ...actual.commands,
      saveDraft: mockSaveDraft,
      flushDraft: mockFlushDraft,
      deleteDraft: mockDeleteDraft,
      getPropertyDef: mockGetPropertyDef,
      listPropertyDefs: mockListPropertyDefs,
      setProperty: mockSetProperty,
      setTodoState: mockSetTodoState,
      getBatchProperties: () => Promise.resolve({ status: 'ok', data: {} }),
    },
  }
})

/**
 * Historical overlay class/attribute selectors. Before `data-editor-portal` these were
 * the literal contents of the now-retired `EDITOR_PORTAL_SELECTORS` array
 * in the hook itself. Today the hook checks `[data-editor-portal]` only;
 * this list survives in the test as documentation that every known portal
 * surface still triggers the guard when its element ALSO carries the
 * `data-editor-portal` attribute (which the production components do).
 */
const LEGACY_PORTAL_PATTERNS = [
  '.suggestion-popup',
  '.suggestion-list',
  '.formatting-toolbar',
  '[data-editor-portal]',
  '.rdp',
  '.date-picker-popup',
  '.property-key-editor',
  '.block-context-menu',
] as const

// Mock shouldSplitOnBlur from content-delta (the hot render-path
// modules import it from here now, not from use-roving-editor). Preserve the
// module's other real exports (computeContentDelta / ContentDelta) so only the
// split decision is controlled.
const mockShouldSplitOnBlur = vi.fn((md: string) => md.includes('\n'))
vi.mock('@/editor/content-delta', async (importActual) => ({
  ...(await importActual<typeof import('@/editor/content-delta')>()),
  shouldSplitOnBlur: (...args: unknown[]) => mockShouldSplitOnBlur(...(args as [string])),
}))

/** Create a minimal mock roving editor handle for the hook. */
function makeRovingEditor(
  overrides: Partial<{
    activeBlockId: string | null
    originalMarkdown: string
    storedMarkdown: string
    getMarkdown: () => string | null
    unmount: () => string | null
    editor: RovingEditorHandle['editor']
    markCommitted: (markdown: string) => void
    readAsTyped: (untyped: string) => void
  }> = {},
) {
  return {
    activeBlockId: overrides.activeBlockId ?? null,
    originalMarkdown: overrides.originalMarkdown ?? 'existing content',
    storedMarkdown: overrides.storedMarkdown ?? overrides.originalMarkdown ?? 'existing content',
    getMarkdown: overrides.getMarkdown ?? vi.fn<() => string | null>(() => null),
    unmount: overrides.unmount ?? vi.fn<() => string | null>(() => null),
    editor: overrides.editor ?? null,
    mountCount: 0,
    markCommitted: overrides.markCommitted ?? vi.fn<(markdown: string) => void>(),
    readAsTyped: overrides.readAsTyped ?? vi.fn<(untyped: string) => void>(),
  }
}

/** Create a minimal React.FocusEvent-like object for the hook's handleBlur. */
function makeFocusEvent(
  relatedTarget: HTMLElement | null = null,
  // A React handler always has its element; this one stands in for the editor wrapper.
  currentTarget: HTMLElement = document.createElement('section'),
) {
  return { relatedTarget, currentTarget } as unknown as React.FocusEvent
}

describe('useEditorBlur', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockShouldSplitOnBlur.mockImplementation((md: string) => md.includes('\n'))
  })

  afterEach(() => {
    vi.restoreAllMocks()
    // Clean up any portal elements left in the DOM
    for (const el of document.querySelectorAll(EDITOR_PORTAL_SELECTOR)) {
      el.remove()
    }
    for (const sel of LEGACY_PORTAL_PATTERNS) {
      for (const el of document.querySelectorAll(sel)) {
        el.remove()
      }
    }
    // Clean up wrapper elements
    for (const el of document.querySelectorAll('[data-testid="editor-wrapper"]')) {
      el.remove()
    }
  })

  // -- EDITOR_PORTAL_SELECTOR constant --------------------

  describe('EDITOR_PORTAL_SELECTOR', () => {
    it('is exported as the single canonical attribute selector', () => {
      expect(EDITOR_PORTAL_SELECTOR).toBe('[data-editor-portal]')
    })
  })

  // -- Happy path: blur triggers edit -------------------------------------

  describe('happy path', () => {
    it('unmounts and saves when content changed', () => {
      const mockUnmount = vi.fn<() => string | null>(() => 'updated text')
      const mockEdit = vi.fn()
      const mockSetFocused = vi.fn()
      const mockDiscardDraft = vi.fn()

      const roving = makeRovingEditor({
        activeBlockId: 'B1',
        unmount: mockUnmount,
      })

      const { result } = renderHook(() =>
        useEditorBlur({
          rovingEditor: roving,
          blockId: 'B1',
          edit: mockEdit,
          splitBlock: vi.fn(),
          setFocused: mockSetFocused,
          discardDraft: mockDiscardDraft,
        }),
      )

      act(() => {
        result.current.handleBlur(makeFocusEvent())
      })

      expect(mockUnmount).toHaveBeenCalledOnce()
      expect(mockEdit).toHaveBeenCalledWith('B1', 'updated text', { baseText: 'existing content' })
      expect(mockDiscardDraft).toHaveBeenCalledOnce()
      expect(mockSetFocused).toHaveBeenCalledWith(null)
    })

    it('does not save when content is unchanged (unmount returns null)', () => {
      const mockUnmount = vi.fn<() => string | null>(() => null)
      const mockEdit = vi.fn()
      const mockSetFocused = vi.fn()
      const mockDiscardDraft = vi.fn()

      const roving = makeRovingEditor({
        activeBlockId: 'B1',
        unmount: mockUnmount,
      })

      const { result } = renderHook(() =>
        useEditorBlur({
          rovingEditor: roving,
          blockId: 'B1',
          edit: mockEdit,
          splitBlock: vi.fn(),
          setFocused: mockSetFocused,
          discardDraft: mockDiscardDraft,
        }),
      )

      act(() => {
        result.current.handleBlur(makeFocusEvent())
      })

      expect(mockUnmount).toHaveBeenCalledOnce()
      expect(mockEdit).not.toHaveBeenCalled()
      expect(mockDiscardDraft).toHaveBeenCalledOnce()
      expect(mockSetFocused).toHaveBeenCalledWith(null)
    })
  })

  describe('the window losing the focus', () => {
    /** Blur `roving`'s block B1 as another window takes the focus. */
    function leaveWindow(roving: ReturnType<typeof makeRovingEditor>) {
      vi.spyOn(document, 'hasFocus').mockReturnValue(false)
      const edit = vi.fn(() => Promise.resolve(true))
      const flush = vi.fn(() => Promise.resolve())
      const setFocused = vi.fn()
      const unregister = registerActiveDraftFlush('B1', flush)
      const { result } = renderHook(() =>
        useEditorBlur({
          rovingEditor: roving,
          blockId: 'B1',
          edit,
          splitBlock: vi.fn(),
          setFocused,
          discardDraft: vi.fn(),
        }),
      )
      act(() => {
        result.current.handleBlur(makeFocusEvent())
      })
      unregister()
      return { edit, flush, setFocused }
    }

    it('saves the text and keeps the block edited', () => {
      const roving = makeRovingEditor({ activeBlockId: 'B1' })
      const { flush, setFocused } = leaveWindow(roving)
      expect(flush).toHaveBeenCalledOnce()
      expect(roving.unmount).not.toHaveBeenCalled()
      expect(setFocused).not.toHaveBeenCalled()
    })

    it('saves a new block once', () => {
      const roving = makeRovingEditor({
        activeBlockId: 'B1',
        originalMarkdown: '',
        getMarkdown: () => 'typed',
      })
      const { edit, flush } = leaveWindow(roving)
      expect(edit).toHaveBeenCalledExactlyOnceWith('B1', 'typed', { baseText: '' })
      expect(flush).not.toHaveBeenCalled()
      expect(roving.unmount).not.toHaveBeenCalled()
    })
  })

  // -- Portal guard -------------------------------------------------------

  describe('portal guard', () => {
    it('does not unmount when relatedTarget is inside a portal selector', () => {
      const mockUnmount = vi.fn<() => string | null>(() => 'changed')
      const mockEdit = vi.fn()

      const roving = makeRovingEditor({
        activeBlockId: 'B1',
        unmount: mockUnmount,
      })

      const { result } = renderHook(() =>
        useEditorBlur({
          rovingEditor: roving,
          blockId: 'B1',
          edit: mockEdit,
          splitBlock: vi.fn(),
          setFocused: vi.fn(),
          discardDraft: vi.fn(),
        }),
      )

      // Simulate relatedTarget being inside a suggestion popup
      const popup = document.createElement('div')
      popup.classList.add('suggestion-popup')
      popup.setAttribute('data-editor-portal', '')
      const btn = document.createElement('button')
      popup.append(btn)
      document.body.append(popup)

      act(() => {
        result.current.handleBlur(makeFocusEvent(btn))
      })

      expect(mockUnmount).not.toHaveBeenCalled()
      expect(mockEdit).not.toHaveBeenCalled()
    })

    it('does not unmount when a visible portal element is in the DOM outside the wrapper', () => {
      const mockUnmount = vi.fn<() => string | null>(() => 'changed')
      const mockEdit = vi.fn()

      const roving = makeRovingEditor({
        activeBlockId: 'B1',
        unmount: mockUnmount,
      })

      const { result } = renderHook(() =>
        useEditorBlur({
          rovingEditor: roving,
          blockId: 'B1',
          edit: mockEdit,
          splitBlock: vi.fn(),
          setFocused: vi.fn(),
          discardDraft: vi.fn(),
        }),
      )

      // Create wrapper element (simulates the editor <section>)
      const wrapper = document.createElement('div')
      wrapper.setAttribute('data-testid', 'editor-wrapper')
      document.body.append(wrapper)

      // Simulate a visible Radix popover in the DOM OUTSIDE the wrapper
      const portal = document.createElement('div')
      portal.setAttribute('data-editor-portal', '')
      ;(portal as unknown as { checkVisibility: () => boolean }).checkVisibility = () => true
      document.body.append(portal)

      act(() => {
        result.current.handleBlur(makeFocusEvent(null, wrapper))
      })

      expect(mockUnmount).not.toHaveBeenCalled()
      expect(mockEdit).not.toHaveBeenCalled()
    })

    it('unmounts when portal elements exist but are hidden', () => {
      const mockUnmount = vi.fn<() => string | null>(() => 'changed')
      const mockEdit = vi.fn()

      const roving = makeRovingEditor({
        activeBlockId: 'B1',
        unmount: mockUnmount,
      })

      const { result } = renderHook(() =>
        useEditorBlur({
          rovingEditor: roving,
          blockId: 'B1',
          edit: mockEdit,
          splitBlock: vi.fn(),
          setFocused: vi.fn(),
          discardDraft: vi.fn(),
        }),
      )

      // Create wrapper element
      const wrapper = document.createElement('div')
      wrapper.setAttribute('data-testid', 'editor-wrapper')
      document.body.append(wrapper)

      // Simulate a hidden Radix popover in the DOM
      const portal = document.createElement('div')
      portal.setAttribute('data-editor-portal', '')
      ;(portal as unknown as { checkVisibility: () => boolean }).checkVisibility = () => false
      document.body.append(portal)

      act(() => {
        result.current.handleBlur(makeFocusEvent(null, wrapper))
      })

      expect(mockUnmount).toHaveBeenCalledOnce()
      expect(mockEdit).toHaveBeenCalledWith('B1', 'changed', { baseText: 'existing content' })
    })
  })

  // -- Focus moving within the editor wrapper -----------------------------

  describe('focus moving within the editor wrapper', () => {
    function setup() {
      const unmount = vi.fn<() => string | null>(() => 'changed')
      const edit = vi.fn()
      const { result } = renderHook(() =>
        useEditorBlur({
          rovingEditor: makeRovingEditor({ activeBlockId: 'B1', unmount }),
          blockId: 'B1',
          edit,
          splitBlock: vi.fn(),
          setFocused: vi.fn(),
          discardDraft: vi.fn(),
        }),
      )
      const wrapper = document.createElement('section')
      const contentEditable = document.createElement('div')
      wrapper.append(contentEditable)
      return { handleBlur: result.current.handleBlur, unmount, edit, wrapper, contentEditable }
    }

    it('keeps the editor when focus moves from a control in it back to the text', () => {
      const { handleBlur, unmount, edit, wrapper, contentEditable } = setup()

      act(() => {
        handleBlur(makeFocusEvent(contentEditable, wrapper))
      })

      expect(unmount).not.toHaveBeenCalled()
      expect(edit).not.toHaveBeenCalled()
    })

    it('unmounts and saves when focus moves out of the wrapper', () => {
      const { handleBlur, unmount, edit, wrapper } = setup()

      act(() => {
        handleBlur(makeFocusEvent(document.createElement('button'), wrapper))
      })

      expect(unmount).toHaveBeenCalledOnce()
      expect(edit).toHaveBeenCalledWith('B1', 'changed', { baseText: 'existing content' })
    })
  })

  // -- Split --------------------------------------------------------------

  describe('split', () => {
    it('calls splitBlock when content has multiple paragraphs', () => {
      const multiParagraph = 'paragraph one\n\nparagraph two'
      mockShouldSplitOnBlur.mockReturnValue(true)

      const mockUnmount = vi.fn(() => multiParagraph)
      const mockEdit = vi.fn()
      const mockSplitBlock = vi.fn()

      const roving = makeRovingEditor({
        activeBlockId: 'B1',
        unmount: mockUnmount,
      })

      const { result } = renderHook(() =>
        useEditorBlur({
          rovingEditor: roving,
          blockId: 'B1',
          edit: mockEdit,
          splitBlock: mockSplitBlock,
          setFocused: vi.fn(),
          discardDraft: vi.fn(),
        }),
      )

      act(() => {
        result.current.handleBlur(makeFocusEvent())
      })

      // The mount-time baseline is read BEFORE unmount() resets it.
      expect(mockShouldSplitOnBlur).toHaveBeenCalledWith(multiParagraph, 'existing content')
      expect(mockSplitBlock).toHaveBeenCalledWith('B1', multiParagraph, {
        baseText: 'existing content',
      })
      expect(mockEdit).not.toHaveBeenCalled()
    })

    it('calls edit (not split) for a code block with internal newlines', () => {
      const codeBlock = '```js\nconst a = 1\nconst b = 2\n```'
      mockShouldSplitOnBlur.mockReturnValue(false)

      const mockUnmount = vi.fn(() => codeBlock)
      const mockEdit = vi.fn()
      const mockSplitBlock = vi.fn()

      const roving = makeRovingEditor({
        activeBlockId: 'B1',
        unmount: mockUnmount,
      })

      const { result } = renderHook(() =>
        useEditorBlur({
          rovingEditor: roving,
          blockId: 'B1',
          edit: mockEdit,
          splitBlock: mockSplitBlock,
          setFocused: vi.fn(),
          discardDraft: vi.fn(),
        }),
      )

      act(() => {
        result.current.handleBlur(makeFocusEvent())
      })

      expect(mockShouldSplitOnBlur).toHaveBeenCalledWith(codeBlock, 'existing content')
      expect(mockEdit).toHaveBeenCalledWith('B1', codeBlock, { baseText: 'existing content' })
      expect(mockSplitBlock).not.toHaveBeenCalled()
    })
  })

  // -- Stale blur ---------------------------------------------------------

  describe('stale blur', () => {
    it('ignores blur when editor has moved to a different block', () => {
      const mockUnmount = vi.fn<() => string | null>(() => 'changed')
      const mockEdit = vi.fn()
      const mockSetFocused = vi.fn()

      const roving = makeRovingEditor({
        activeBlockId: 'OTHER_BLOCK',
        unmount: mockUnmount,
      })

      const { result } = renderHook(() =>
        useEditorBlur({
          rovingEditor: roving,
          blockId: 'B1',
          edit: mockEdit,
          splitBlock: vi.fn(),
          setFocused: mockSetFocused,
          discardDraft: vi.fn(),
        }),
      )

      act(() => {
        result.current.handleBlur(makeFocusEvent())
      })

      expect(mockUnmount).not.toHaveBeenCalled()
      expect(mockEdit).not.toHaveBeenCalled()
      expect(mockSetFocused).not.toHaveBeenCalled()
    })

    it('ignores blur when no active block', () => {
      const mockUnmount = vi.fn()
      const mockEdit = vi.fn()
      const mockSetFocused = vi.fn()

      const roving = makeRovingEditor({
        activeBlockId: null,
        unmount: mockUnmount,
      })

      const { result } = renderHook(() =>
        useEditorBlur({
          rovingEditor: roving,
          blockId: 'B1',
          edit: mockEdit,
          splitBlock: vi.fn(),
          setFocused: mockSetFocused,
          discardDraft: vi.fn(),
        }),
      )

      act(() => {
        result.current.handleBlur(makeFocusEvent())
      })

      expect(mockUnmount).not.toHaveBeenCalled()
      expect(mockEdit).not.toHaveBeenCalled()
      expect(mockSetFocused).not.toHaveBeenCalled()
    })
  })

  // -- New block early persist --------------------------------------------

  describe('new block early persist', () => {
    it('saves new block content before portal check', () => {
      const mockGetMarkdown = vi.fn(() => 'typed text')
      const mockUnmount = vi.fn<() => string | null>(() => null)
      const mockEdit = vi.fn()

      const roving = makeRovingEditor({
        activeBlockId: 'B1',
        unmount: mockUnmount,
        getMarkdown: mockGetMarkdown,
        originalMarkdown: '',
      })

      // Create wrapper element
      const wrapper = document.createElement('div')
      wrapper.setAttribute('data-testid', 'editor-wrapper')
      document.body.append(wrapper)

      // Add a visible popup OUTSIDE the wrapper to trigger portal guard
      const popup = document.createElement('div')
      popup.classList.add('suggestion-popup')
      popup.setAttribute('data-editor-portal', '')
      ;(popup as unknown as { checkVisibility: () => boolean }).checkVisibility = () => true
      document.body.append(popup)

      const { result } = renderHook(() =>
        useEditorBlur({
          rovingEditor: roving,
          blockId: 'B1',
          edit: mockEdit,
          splitBlock: vi.fn(),
          setFocused: vi.fn(),
          discardDraft: vi.fn(),
        }),
      )

      act(() => {
        result.current.handleBlur(makeFocusEvent(null, wrapper))
      })

      // Early persist should have fired
      expect(mockGetMarkdown).toHaveBeenCalled()
      expect(mockEdit).toHaveBeenCalledWith('B1', 'typed text', { baseText: '' })
      // But editor stays mounted because portal is visible
      expect(mockUnmount).not.toHaveBeenCalled()
    })

    it('skips early-persist when content needs splitting', () => {
      const multiParagraph = 'line one\n\nline two'
      mockShouldSplitOnBlur.mockReturnValue(true)

      const mockGetMarkdown = vi.fn(() => multiParagraph)
      const mockUnmount = vi.fn<() => string | null>(() => multiParagraph)
      const mockEdit = vi.fn()
      const mockSplitBlock = vi.fn()

      const roving = makeRovingEditor({
        activeBlockId: 'B1',
        unmount: mockUnmount,
        getMarkdown: mockGetMarkdown,
        originalMarkdown: '',
      })

      const { result } = renderHook(() =>
        useEditorBlur({
          rovingEditor: roving,
          blockId: 'B1',
          edit: mockEdit,
          splitBlock: mockSplitBlock,
          setFocused: vi.fn(),
          discardDraft: vi.fn(),
        }),
      )

      act(() => {
        result.current.handleBlur(makeFocusEvent())
      })

      // Step 3 should NOT have called edit() because content needs splitting
      // Step 5 should handle it via splitBlock instead
      expect(mockSplitBlock).toHaveBeenCalledWith('B1', multiParagraph, { baseText: '' })
      expect(mockEdit).not.toHaveBeenCalled()
    })

    // Fresh-block plain-blur double-persist regression.
    //
    // A block created empty (`originalMarkdown === ''`) where the user types
    // single-paragraph text and then blurs the ORDINARY way (no portal in the
    // DOM) used to be persisted TWICE: Step 3 early-persists, then Step 5's
    // unmount — which still computes its delta against '' because the roving
    // editor's originalMarkdown is not advanced — returns the identical content
    // and Step 5 ran edit() a second time. Two identical edit ops + two undo
    // nudges (one Ctrl+Z no longer fully reverts). The fix skips the duplicate
    // edit() when unmount returns exactly what Step 3 already persisted.
    it('emits EXACTLY ONE edit op (no double persist) on type-then-plain-blur of a fresh block', () => {
      const typed = 'typed text'
      const mockGetMarkdown = vi.fn(() => typed)
      // Unmount still reports the content as "changed" because the roving
      // editor's originalMarkdown was '' at mount and is not advanced by the
      // early persist — this is exactly the condition that caused the dup.
      const mockUnmount = vi.fn<() => string | null>(() => typed)
      const mockEdit = vi.fn()
      const mockSplitBlock = vi.fn()
      const mockDiscardDraft = vi.fn()
      const mockSetFocused = vi.fn()

      const roving = makeRovingEditor({
        activeBlockId: 'B1',
        unmount: mockUnmount,
        getMarkdown: mockGetMarkdown,
        originalMarkdown: '',
      })

      const { result } = renderHook(() =>
        useEditorBlur({
          rovingEditor: roving,
          blockId: 'B1',
          edit: mockEdit,
          splitBlock: mockSplitBlock,
          setFocused: mockSetFocused,
          discardDraft: mockDiscardDraft,
        }),
      )

      // Plain blur: no portal in the DOM, no relatedTarget.
      act(() => {
        result.current.handleBlur(makeFocusEvent())
      })

      // EXACTLY ONE edit op (the Step 3 early-persist) — Step 5 must NOT
      // re-edit the identical content. `edit()` is what fires the undo nudge
      // in the store, so one edit() == one undo nudge.
      expect(mockEdit).toHaveBeenCalledTimes(1)
      expect(mockEdit).toHaveBeenCalledWith('B1', typed, { baseText: '' })
      expect(mockSplitBlock).not.toHaveBeenCalled()
      // The editor is still torn down (state cleanup), the draft discarded and
      // focus cleared — only the duplicate edit() is skipped.
      expect(mockUnmount).toHaveBeenCalledOnce()
      expect(mockDiscardDraft).toHaveBeenCalledOnce()
      expect(mockSetFocused).toHaveBeenCalledWith(null)
    })

    it('still re-edits when blur content DIFFERS from the early-persisted text', () => {
      // Defensive: if the content changed between the Step 3 read and the
      // Step 5 unmount (e.g. a trailing edit), Step 5 must still persist the
      // newer content — the skip only applies to byte-identical re-persist.
      const mockGetMarkdown = vi.fn(() => 'first')
      const mockUnmount = vi.fn<() => string | null>(() => 'first then more')
      const mockEdit = vi.fn()

      const roving = makeRovingEditor({
        activeBlockId: 'B1',
        unmount: mockUnmount,
        getMarkdown: mockGetMarkdown,
        originalMarkdown: '',
      })

      const { result } = renderHook(() =>
        useEditorBlur({
          rovingEditor: roving,
          blockId: 'B1',
          edit: mockEdit,
          splitBlock: vi.fn(),
          setFocused: vi.fn(),
          discardDraft: vi.fn(),
        }),
      )

      act(() => {
        result.current.handleBlur(makeFocusEvent())
      })

      expect(mockEdit).toHaveBeenCalledTimes(2)
      expect(mockEdit).toHaveBeenNthCalledWith(1, 'B1', 'first', { baseText: '' })
      expect(mockEdit).toHaveBeenNthCalledWith(2, 'B1', 'first then more', { baseText: '' })
    })

    it('does not early-save when block had existing content', () => {
      const mockGetMarkdown = vi.fn(() => 'updated')
      const mockEdit = vi.fn()

      const roving = makeRovingEditor({
        activeBlockId: 'B1',
        getMarkdown: mockGetMarkdown,
        originalMarkdown: 'original',
      })

      // Create wrapper element
      const wrapper = document.createElement('div')
      wrapper.setAttribute('data-testid', 'editor-wrapper')
      document.body.append(wrapper)

      // Add a visible popup OUTSIDE the wrapper to trigger portal guard
      const popup = document.createElement('div')
      popup.classList.add('suggestion-popup')
      popup.setAttribute('data-editor-portal', '')
      ;(popup as unknown as { checkVisibility: () => boolean }).checkVisibility = () => true
      document.body.append(popup)

      const { result } = renderHook(() =>
        useEditorBlur({
          rovingEditor: roving,
          blockId: 'B1',
          edit: mockEdit,
          splitBlock: vi.fn(),
          setFocused: vi.fn(),
          discardDraft: vi.fn(),
        }),
      )

      act(() => {
        result.current.handleBlur(makeFocusEvent(null, wrapper))
      })

      // originalMarkdown is not empty, so early-save guard should NOT fire
      expect(mockGetMarkdown).not.toHaveBeenCalled()
      expect(mockEdit).not.toHaveBeenCalled()
    })

    describe('repeated blurs into a picker', () => {
      /** A new block whose editor holds `doc`, blurred with a picker open. */
      function blurIntoPicker(edit: (id: string, content: string) => Promise<boolean>) {
        const editor = { state: { doc: {} } }
        // The baselines move as the roving editor's do.
        const roving = makeRovingEditor({
          activeBlockId: 'B1',
          getMarkdown: () => 'typed text',
          originalMarkdown: '',
          editor: editor as unknown as RovingEditorHandle['editor'],
          markCommitted: (markdown) => {
            roving.originalMarkdown = markdown
            roving.storedMarkdown = markdown
          },
          readAsTyped: (untyped) => {
            roving.originalMarkdown = untyped
          },
        })
        const popup = document.createElement('div')
        popup.setAttribute('data-editor-portal', '')
        ;(popup as unknown as { checkVisibility: () => boolean }).checkVisibility = () => true
        document.body.append(popup)
        const { result } = renderHook(() =>
          useEditorBlur({
            rovingEditor: roving,
            blockId: 'B1',
            edit,
            splitBlock: vi.fn(),
            setFocused: vi.fn(),
            discardDraft: vi.fn(),
          }),
        )
        const blur = () =>
          act(() => {
            result.current.handleBlur(makeFocusEvent())
          })
        return { editor, roving, popup, blur }
      }

      // A commit sent later from the old baseline is replayed on the text this
      // write stored, and the backend keeps both: the text twice.
      it('moves the stored baseline to the text written once the write landed, still read as typed', async () => {
        const { roving, blur } = blurIntoPicker(() => Promise.resolve(true))

        blur()
        expect(roving.storedMarkdown).toBe('')
        await act(async () => {})

        expect(roving.storedMarkdown).toBe('typed text')
        expect(roving.originalMarkdown).toBe('')
      })

      it('leaves the baseline when the write failed', async () => {
        const { roving, blur } = blurIntoPicker(() => Promise.resolve(false))

        blur()
        await act(async () => {})

        expect(roving.storedMarkdown).toBe('')
      })

      it('follows an idle save sent before it and answered meanwhile', async () => {
        const { roving, blur } = blurIntoPicker(() => Promise.resolve(true))

        blur()
        roving.markCommitted('typed')
        await act(async () => {})

        expect(roving.storedMarkdown).toBe('typed text')
        expect(roving.originalMarkdown).toBe('')
      })

      it('leaves the baseline of text a command mounted meanwhile', async () => {
        const { roving, blur } = blurIntoPicker(() => Promise.resolve(true))

        blur()
        roving.markCommitted('# typed text')
        roving.mountCount += 1
        await act(async () => {})

        expect(roving.storedMarkdown).toBe('# typed text')
        expect(roving.originalMarkdown).toBe('# typed text')
      })

      it('leaves the baseline of another block the editor moved to meanwhile', async () => {
        const { roving, blur } = blurIntoPicker(() => Promise.resolve(true))

        blur()
        roving.activeBlockId = 'B2'
        await act(async () => {})

        expect(roving.storedMarkdown).toBe('')
      })

      it('does not write the same document again when the block is then left for good', async () => {
        const edit = vi.fn(() => Promise.resolve(true))
        const { roving, popup, blur } = blurIntoPicker(edit)
        roving.unmount = () => 'typed text'

        blur()
        await act(async () => {})
        popup.remove()
        blur()

        expect(edit).toHaveBeenCalledExactlyOnceWith('B1', 'typed text', { baseText: '' })
      })

      it('writes an unchanged document once', async () => {
        const edit = vi.fn(() => Promise.resolve(true))
        const { blur } = blurIntoPicker(edit)

        blur()
        await act(async () => {})
        blur()

        expect(edit).toHaveBeenCalledExactlyOnceWith('B1', 'typed text', { baseText: '' })
      })

      it('writes again once the document changed', () => {
        const edit = vi.fn(() => Promise.resolve(true))
        const { editor, blur } = blurIntoPicker(edit)

        blur()
        editor.state.doc = {}
        blur()

        expect(edit).toHaveBeenCalledTimes(2)
      })

      it('writes again after the first write failed', async () => {
        const edit = vi.fn(() => Promise.resolve(false))
        const { blur } = blurIntoPicker(edit)

        blur()
        await act(async () => {})
        blur()

        expect(edit).toHaveBeenCalledTimes(2)
      })
    })
  })

  // -- discardDraft -------------------------------------------------------

  describe('discardDraft', () => {
    it('calls discardDraft after unmount with changes', () => {
      const mockUnmount = vi.fn(() => 'changed text')
      const mockDiscardDraft = vi.fn()

      const roving = makeRovingEditor({
        activeBlockId: 'B1',
        unmount: mockUnmount,
      })

      const { result } = renderHook(() =>
        useEditorBlur({
          rovingEditor: roving,
          blockId: 'B1',
          edit: vi.fn(),
          splitBlock: vi.fn(),
          setFocused: vi.fn(),
          discardDraft: mockDiscardDraft,
        }),
      )

      act(() => {
        result.current.handleBlur(makeFocusEvent())
      })

      expect(mockDiscardDraft).toHaveBeenCalledOnce()
    })

    it('calls discardDraft even when content is unchanged (clears stale drafts)', () => {
      const mockUnmount = vi.fn<() => string | null>(() => null)
      const mockDiscardDraft = vi.fn()

      const roving = makeRovingEditor({
        activeBlockId: 'B1',
        unmount: mockUnmount,
      })

      const { result } = renderHook(() =>
        useEditorBlur({
          rovingEditor: roving,
          blockId: 'B1',
          edit: vi.fn(),
          splitBlock: vi.fn(),
          setFocused: vi.fn(),
          discardDraft: mockDiscardDraft,
        }),
      )

      act(() => {
        result.current.handleBlur(makeFocusEvent())
      })

      expect(mockDiscardDraft).toHaveBeenCalledOnce()
    })
  })

  // -- Call ordering ------------------------------------------------------

  describe('call ordering', () => {
    it('calls edit before setFocused(null) so store is updated before unmount', () => {
      const callOrder: string[] = []
      const mockEdit = vi.fn(() => {
        callOrder.push('edit')
      })
      const mockSetFocused = vi.fn(() => callOrder.push('setFocused'))
      const mockUnmount = vi.fn<() => string | null>(() => 'updated text')

      const roving = makeRovingEditor({
        activeBlockId: 'B1',
        unmount: mockUnmount,
      })

      const { result } = renderHook(() =>
        useEditorBlur({
          rovingEditor: roving,
          blockId: 'B1',
          edit: mockEdit,
          splitBlock: vi.fn(),
          setFocused: mockSetFocused,
          discardDraft: vi.fn(),
        }),
      )

      act(() => {
        result.current.handleBlur(makeFocusEvent())
      })

      expect(callOrder).toEqual(['edit', 'setFocused'])
    })

    it('calls splitBlock before setFocused(null) when content has newlines', () => {
      const callOrder: string[] = []
      const mockSplitBlock = vi.fn(() => {
        callOrder.push('splitBlock')
      })
      const mockSetFocused = vi.fn(() => callOrder.push('setFocused'))
      const mockUnmount = vi.fn(() => 'line1\nline2')

      const roving = makeRovingEditor({
        activeBlockId: 'B1',
        unmount: mockUnmount,
      })

      const { result } = renderHook(() =>
        useEditorBlur({
          rovingEditor: roving,
          blockId: 'B1',
          edit: vi.fn(),
          splitBlock: mockSplitBlock,
          setFocused: mockSetFocused,
          discardDraft: vi.fn(),
        }),
      )

      act(() => {
        result.current.handleBlur(makeFocusEvent())
      })

      expect(callOrder).toEqual(['splitBlock', 'setFocused'])
    })
  })

  // -- #4004: `invokeSync: flushSync` is pinned, not incidental ------------

  describe('#4004 — the blur flush is synchronous (flushSync is load-bearing)', () => {
    /**
     * `useEditorBlur` is the ONLY one of the three unmount-flush call sites
     * that passes `invokeSync: flushSync` to `runUnmountFlush` (#3278 made the
     * shared default a plain `(fn) => fn()`). That argument is the whole
     * reason the blur path is safe: `handleBlur` runs inside a synchronous DOM
     * blur event, and by the time it returns the browser has already moved
     * focus and React is about to swap the editor row for a `StaticBlock`. A
     * store update that is still QUEUED at that moment is applied against the
     * post-blur tree — the stale-content bug.
     *
     * The pre-existing `call ordering` tests above assert `edit` runs before
     * `setFocused`, which is true with or without `flushSync` — the calls are
     * sequential statements either way. They therefore cannot tell a pinned
     * invariant from a passing coincidence: dropping `invokeSync: flushSync`
     * left the whole file green.
     *
     * What DOES discriminate is React's commit timing, and it can be observed
     * without mocking `react-dom` at all. `discardDraft` is called
     * synchronously by `handleBlur` immediately after `runUnmountFlush`
     * returns, i.e. still inside the blur turn. If `edit` performs a React
     * state update, then:
     *
     *   - with `flushSync`, the update is COMMITTED before `runUnmountFlush`
     *     returns, so the DOM already shows the saved content at that point;
     *   - without it, React batches the update and flushes only after the
     *     handler (here: at the end of `act`), so the DOM still shows the
     *     pre-blur content.
     *
     * Reading the DOM from inside `discardDraft` is therefore a direct
     * falsification of the flush's synchrony. Verified RED against the current
     * code with `invokeSync: flushSync` removed from `useEditorBlur`.
     */
    const PROBE = '[data-testid="committed-content"]'

    /** Text currently committed to the DOM by the harness component. */
    function committedText(): string {
      return document.querySelector(PROBE)?.textContent ?? '<unmounted>'
    }

    /**
     * Renders a component that owns the "store" as React state and wires it to
     * `useEditorBlur`, capturing what the DOM showed at the moment
     * `discardDraft` ran (mid-blur, after the flush).
     */
    function renderBlurHarness(opts: { unmounted: string; branch: 'edit' | 'split' }) {
      const seenMidBlur: string[] = []
      const handle: { blur: ((e: React.FocusEvent) => void) | null } = { blur: null }

      function Harness() {
        const [committed, setCommitted] = useState('<pre-blur>')
        const store = (_blockId: string, content: string) => {
          setCommitted(content)
        }
        const { handleBlur } = useEditorBlur({
          rovingEditor: makeRovingEditor({
            activeBlockId: 'B1',
            unmount: () => opts.unmounted,
          }),
          blockId: 'B1',
          edit: opts.branch === 'edit' ? store : vi.fn(),
          splitBlock: opts.branch === 'split' ? store : vi.fn(),
          setFocused: vi.fn(),
          discardDraft: () => {
            seenMidBlur.push(committedText())
          },
        })
        handle.blur = handleBlur
        return createElement('div', { 'data-testid': 'committed-content' }, committed)
      }

      render(createElement(Harness))
      return { seenMidBlur, handle }
    }

    it('commits the plain-edit store update to the DOM BEFORE handleBlur returns', () => {
      const { seenMidBlur, handle } = renderBlurHarness({
        unmounted: 'saved on blur',
        branch: 'edit',
      })

      // Sanity: the harness starts from the pre-blur text, so a stale read
      // below is distinguishable from "never rendered".
      expect(committedText()).toBe('<pre-blur>')

      act(() => {
        handle.blur?.(makeFocusEvent())
      })

      // The assertion: mid-blur — after `runUnmountFlush`, before `handleBlur`
      // returned — React had ALREADY committed the edit. Without
      // `invokeSync: flushSync` this reads '<pre-blur>'.
      expect(seenMidBlur).toEqual(['saved on blur'])
      expect(committedText()).toBe('saved on blur')
    })

    it('saves without a warning from React when a dialog takes the focus as it is drawn', () => {
      const consoleError = vi.spyOn(console, 'error').mockReturnValue()
      const { handle } = renderBlurHarness({ unmounted: 'saved on blur', branch: 'edit' })
      function Dialog() {
        useLayoutEffect(() => {
          const relatedTarget = document.querySelector('[role="dialog"]') as HTMLElement
          handle.blur?.(makeFocusEvent(relatedTarget))
        }, [])
        return createElement('div', { role: 'dialog' })
      }
      render(createElement(Dialog))
      expect(committedText()).toBe('saved on blur')
      expect(consoleError).not.toHaveBeenCalled()
      consoleError.mockRestore()
    })

    it('commits the split store update to the DOM BEFORE handleBlur returns', () => {
      // Same falsification for the OTHER branch `invokeSync` wraps. The async
      // checkbox/property branches are deliberately not flushSync-wrapped, so
      // they have no equivalent guarantee to pin.
      const { seenMidBlur, handle } = renderBlurHarness({
        unmounted: 'line1\nline2',
        branch: 'split',
      })

      // Same pre-condition as the edit branch, and for the same reason: it is
      // what makes a stale mid-blur read distinguishable from "the harness
      // never rendered the split content at all".
      expect(committedText()).toBe('<pre-blur>')

      act(() => {
        handle.blur?.(makeFocusEvent())
      })

      expect(seenMidBlur).toEqual(['line1\nline2'])
      expect(committedText()).toBe('line1\nline2')
    })
  })

  // -- Step 4b portal scan walk (parameterized over every legacy pattern) -

  describe('Step 4b portal-scan walk over LEGACY_PORTAL_PATTERNS', () => {
    /**
     * Helper that builds an overlay element carrying its historical class /
     * attribute marker (e.g. `.suggestion-popup`) AND the canonical
     * `data-editor-portal` attribute that the current hook checks.
     * The dual marking matches what production overlay components do today.
     */
    function buildPortalElement(selector: string): HTMLElement {
      const portal = document.createElement('div')
      if (selector.startsWith('.')) {
        portal.classList.add(selector.slice(1))
      } else if (selector.startsWith('[') && selector.endsWith(']')) {
        const inner = selector.slice(1, -1)
        const [attr, value] = inner.split('=')
        portal.setAttribute(attr ?? 'data-x', value ?? '')
      } else {
        throw new Error(`unsupported selector shape in test: ${selector}`)
      }
      // Production overlays all carry data-editor-portal; the hook now
      // checks ONLY this attribute, so each historical pattern test case
      // must also set it.
      portal.setAttribute('data-editor-portal', '')
      return portal
    }

    it.each(LEGACY_PORTAL_PATTERNS)(
      'Step 4a: relatedTarget inside `%s` keeps editor mounted',
      (selector) => {
        const mockUnmount = vi.fn<() => string | null>(() => 'changed')
        const mockEdit = vi.fn()

        const roving = makeRovingEditor({
          activeBlockId: 'B1',
          unmount: mockUnmount,
        })

        const { result } = renderHook(() =>
          useEditorBlur({
            rovingEditor: roving,
            blockId: 'B1',
            edit: mockEdit,
            splitBlock: vi.fn(),
            setFocused: vi.fn(),
            discardDraft: vi.fn(),
          }),
        )

        const portal = buildPortalElement(selector)
        const inner = document.createElement('button')
        portal.append(inner)
        document.body.append(portal)

        act(() => {
          result.current.handleBlur(makeFocusEvent(inner))
        })

        expect(mockUnmount).not.toHaveBeenCalled()
        expect(mockEdit).not.toHaveBeenCalled()
      },
    )

    it.each(LEGACY_PORTAL_PATTERNS)(
      'Step 4b: visible `%s` outside the wrapper keeps editor mounted',
      (selector) => {
        const mockUnmount = vi.fn<() => string | null>(() => 'changed')
        const mockEdit = vi.fn()

        const roving = makeRovingEditor({
          activeBlockId: 'B1',
          unmount: mockUnmount,
        })

        const { result } = renderHook(() =>
          useEditorBlur({
            rovingEditor: roving,
            blockId: 'B1',
            edit: mockEdit,
            splitBlock: vi.fn(),
            setFocused: vi.fn(),
            discardDraft: vi.fn(),
          }),
        )

        const wrapper = document.createElement('section')
        wrapper.setAttribute('data-testid', 'editor-wrapper')
        document.body.append(wrapper)

        const portal = buildPortalElement(selector)
        ;(portal as unknown as { checkVisibility: () => boolean }).checkVisibility = () => true
        document.body.append(portal)

        act(() => {
          result.current.handleBlur(makeFocusEvent(null, wrapper))
        })

        expect(mockUnmount).not.toHaveBeenCalled()
        expect(mockEdit).not.toHaveBeenCalled()
      },
    )

    it('falls back to offsetParent when checkVisibility is not available', () => {
      const mockUnmount = vi.fn<() => string | null>(() => 'changed')
      const mockEdit = vi.fn()

      const roving = makeRovingEditor({
        activeBlockId: 'B1',
        unmount: mockUnmount,
      })

      const { result } = renderHook(() =>
        useEditorBlur({
          rovingEditor: roving,
          blockId: 'B1',
          edit: mockEdit,
          splitBlock: vi.fn(),
          setFocused: vi.fn(),
          discardDraft: vi.fn(),
        }),
      )

      const wrapper = document.createElement('section')
      wrapper.setAttribute('data-testid', 'editor-wrapper')
      document.body.append(wrapper)

      // No checkVisibility on the portal — the scan must fall back to
      // offsetParent. We stub a non-null offsetParent to simulate a visible
      // popup in older browsers / non-spec'd environments.
      const portal = document.createElement('div')
      portal.setAttribute('data-editor-portal', '')
      Object.defineProperty(portal, 'offsetParent', {
        configurable: true,
        get: () => document.body,
      })
      document.body.append(portal)

      act(() => {
        result.current.handleBlur(makeFocusEvent(null, wrapper))
      })

      expect(mockUnmount).not.toHaveBeenCalled()
      expect(mockEdit).not.toHaveBeenCalled()
    })

    it('treats checkVisibility=false (offsetParent=null fallback) as not blocking save', () => {
      const mockUnmount = vi.fn<() => string | null>(() => 'changed')
      const mockEdit = vi.fn()

      const roving = makeRovingEditor({
        activeBlockId: 'B1',
        unmount: mockUnmount,
      })

      const { result } = renderHook(() =>
        useEditorBlur({
          rovingEditor: roving,
          blockId: 'B1',
          edit: mockEdit,
          splitBlock: vi.fn(),
          setFocused: vi.fn(),
          discardDraft: vi.fn(),
        }),
      )

      const wrapper = document.createElement('section')
      wrapper.setAttribute('data-testid', 'editor-wrapper')
      document.body.append(wrapper)

      // Portal element exists but is hidden — neither path should treat it
      // as visible, so the editor proceeds to save.
      const portal = document.createElement('div')
      portal.setAttribute('data-editor-portal', '')
      ;(portal as unknown as { checkVisibility: () => boolean }).checkVisibility = () => false
      Object.defineProperty(portal, 'offsetParent', {
        configurable: true,
        get: () => null,
      })
      document.body.append(portal)

      act(() => {
        result.current.handleBlur(makeFocusEvent(null, wrapper))
      })

      expect(mockUnmount).toHaveBeenCalledOnce()
      expect(mockEdit).toHaveBeenCalledWith('B1', 'changed', { baseText: 'existing content' })
    })

    it('skips portals nested inside the wrapper even when visible', () => {
      const mockUnmount = vi.fn<() => string | null>(() => 'changed')
      const mockEdit = vi.fn()

      const roving = makeRovingEditor({
        activeBlockId: 'B1',
        unmount: mockUnmount,
      })

      const { result } = renderHook(() =>
        useEditorBlur({
          rovingEditor: roving,
          blockId: 'B1',
          edit: mockEdit,
          splitBlock: vi.fn(),
          setFocused: vi.fn(),
          discardDraft: vi.fn(),
        }),
      )

      const wrapper = document.createElement('section')
      wrapper.setAttribute('data-testid', 'editor-wrapper')
      document.body.append(wrapper)

      // Place a portal-ish element INSIDE the wrapper. Even though the
      // selector matches and it is visible, Step 4b skips elements
      // contained by the wrapper (e.currentTarget).
      const portal = document.createElement('div')
      portal.classList.add('formatting-toolbar')
      portal.setAttribute('data-editor-portal', '')
      ;(portal as unknown as { checkVisibility: () => boolean }).checkVisibility = () => true
      wrapper.append(portal)

      act(() => {
        result.current.handleBlur(makeFocusEvent(null, wrapper))
      })

      expect(mockUnmount).toHaveBeenCalledOnce()
      expect(mockEdit).toHaveBeenCalledWith('B1', 'changed', { baseText: 'existing content' })
    })

    it('Step 4a takes precedence over Step 4b when relatedTarget matches', () => {
      // If both signals fire, the hook bails on Step 4a and never reaches
      // Step 4b's DOM scan. We assert the early bail by leaving Step 4b's
      // condition unsatisfiable and confirming no save happens.
      const mockUnmount = vi.fn<() => string | null>(() => 'changed')
      const mockEdit = vi.fn()

      const roving = makeRovingEditor({
        activeBlockId: 'B1',
        unmount: mockUnmount,
      })

      const { result } = renderHook(() =>
        useEditorBlur({
          rovingEditor: roving,
          blockId: 'B1',
          edit: mockEdit,
          splitBlock: vi.fn(),
          setFocused: vi.fn(),
          discardDraft: vi.fn(),
        }),
      )

      const wrapper = document.createElement('section')
      wrapper.setAttribute('data-testid', 'editor-wrapper')
      document.body.append(wrapper)

      const popup = document.createElement('div')
      popup.classList.add('block-context-menu')
      popup.setAttribute('data-editor-portal', '')
      const inner = document.createElement('button')
      popup.append(inner)
      document.body.append(popup)

      act(() => {
        result.current.handleBlur(makeFocusEvent(inner, wrapper))
      })

      expect(mockUnmount).not.toHaveBeenCalled()
      expect(mockEdit).not.toHaveBeenCalled()
    })
  })

  // -- internal vs external portals ---------------------------------

  describe('internal vs external portals', () => {
    it('visible portal INSIDE editor wrapper does not prevent save', () => {
      const mockUnmount = vi.fn<() => string | null>(() => 'saved content')
      const mockEdit = vi.fn()
      const mockDiscardDraft = vi.fn()
      const mockSetFocused = vi.fn()

      const roving = makeRovingEditor({
        activeBlockId: 'B1',
        unmount: mockUnmount,
      })

      const { result } = renderHook(() =>
        useEditorBlur({
          rovingEditor: roving,
          blockId: 'B1',
          edit: mockEdit,
          splitBlock: vi.fn(),
          setFocused: mockSetFocused,
          discardDraft: mockDiscardDraft,
        }),
      )

      // Create wrapper (simulates the editor <section>)
      const wrapper = document.createElement('section')
      wrapper.setAttribute('data-testid', 'editor-wrapper')
      document.body.append(wrapper)

      // Place a visible formatting toolbar INSIDE the wrapper
      const toolbar = document.createElement('div')
      toolbar.classList.add('formatting-toolbar')
      toolbar.setAttribute('data-editor-portal', '')
      ;(toolbar as unknown as { checkVisibility: () => boolean }).checkVisibility = () => true
      wrapper.append(toolbar)

      act(() => {
        result.current.handleBlur(makeFocusEvent(null, wrapper))
      })

      // Internal portal should be ignored -- blur proceeds to save
      expect(mockUnmount).toHaveBeenCalledOnce()
      expect(mockEdit).toHaveBeenCalledWith('B1', 'saved content', { baseText: 'existing content' })
      expect(mockDiscardDraft).toHaveBeenCalledOnce()
      expect(mockSetFocused).toHaveBeenCalledWith(null)
    })

    it('visible portal OUTSIDE editor wrapper prevents save', () => {
      const mockUnmount = vi.fn<() => string | null>(() => 'changed')
      const mockEdit = vi.fn()

      const roving = makeRovingEditor({
        activeBlockId: 'B1',
        unmount: mockUnmount,
      })

      const { result } = renderHook(() =>
        useEditorBlur({
          rovingEditor: roving,
          blockId: 'B1',
          edit: mockEdit,
          splitBlock: vi.fn(),
          setFocused: vi.fn(),
          discardDraft: vi.fn(),
        }),
      )

      // Create wrapper (simulates the editor <section>)
      const wrapper = document.createElement('section')
      wrapper.setAttribute('data-testid', 'editor-wrapper')
      document.body.append(wrapper)

      // Place a visible date picker OUTSIDE the wrapper (in document.body)
      const picker = document.createElement('div')
      picker.classList.add('date-picker-popup')
      picker.setAttribute('data-editor-portal', '')
      ;(picker as unknown as { checkVisibility: () => boolean }).checkVisibility = () => true
      document.body.append(picker)

      act(() => {
        result.current.handleBlur(makeFocusEvent(null, wrapper))
      })

      // External portal is visible -- blur should bail (no save)
      expect(mockUnmount).not.toHaveBeenCalled()
      expect(mockEdit).not.toHaveBeenCalled()
    })

    it('clicking outside with only internal portal visible triggers save', () => {
      const mockUnmount = vi.fn<() => string | null>(() => 'edited text')
      const mockEdit = vi.fn()
      const mockDiscardDraft = vi.fn()
      const mockSetFocused = vi.fn()

      const roving = makeRovingEditor({
        activeBlockId: 'B1',
        unmount: mockUnmount,
      })

      const { result } = renderHook(() =>
        useEditorBlur({
          rovingEditor: roving,
          blockId: 'B1',
          edit: mockEdit,
          splitBlock: vi.fn(),
          setFocused: mockSetFocused,
          discardDraft: mockDiscardDraft,
        }),
      )

      // Create wrapper (simulates the editor <section>)
      const wrapper = document.createElement('section')
      wrapper.setAttribute('data-testid', 'editor-wrapper')
      document.body.append(wrapper)

      // Formatting toolbar is visible INSIDE the wrapper (the blur-holding case)
      const toolbar = document.createElement('div')
      toolbar.classList.add('formatting-toolbar')
      toolbar.setAttribute('data-editor-portal', '')
      ;(toolbar as unknown as { checkVisibility: () => boolean }).checkVisibility = () => true
      wrapper.append(toolbar)

      // relatedTarget is an external element (e.g. sidebar button)
      const sidebar = document.createElement('button')
      sidebar.textContent = 'Sidebar'
      document.body.append(sidebar)

      act(() => {
        result.current.handleBlur(makeFocusEvent(sidebar, wrapper))
      })

      // Internal toolbar should NOT prevent save
      expect(mockUnmount).toHaveBeenCalledOnce()
      expect(mockEdit).toHaveBeenCalledWith('B1', 'edited text', { baseText: 'existing content' })
      expect(mockDiscardDraft).toHaveBeenCalledOnce()
      expect(mockSetFocused).toHaveBeenCalledWith(null)

      sidebar.remove()
    })
  })

  // -- Findings 2/48: failed blur save must not destroy the draft row ------

  describe('findings 2/48 — save outcome gates the draft discard', () => {
    const flushMicrotasks = async () => {
      await act(async () => {
        await Promise.resolve()
        await Promise.resolve()
        await Promise.resolve()
      })
    }

    it('forwards the edit outcome to discardDraft', () => {
      const editOutcome = Promise.resolve(false)
      const mockEdit = vi.fn(() => editOutcome)
      const mockDiscardDraft = vi.fn()

      const roving = makeRovingEditor({
        activeBlockId: 'B1',
        unmount: vi.fn<() => string | null>(() => 'updated text'),
      })

      const { result } = renderHook(() =>
        useEditorBlur({
          rovingEditor: roving,
          blockId: 'B1',
          edit: mockEdit,
          splitBlock: vi.fn(),
          setFocused: vi.fn(),
          discardDraft: mockDiscardDraft,
        }),
      )

      act(() => {
        result.current.handleBlur(makeFocusEvent())
      })

      expect(mockDiscardDraft).toHaveBeenCalledWith(editOutcome)
    })

    it('forwards the Step 3 early-persist outcome on the #1062 skip path', () => {
      const editOutcome = Promise.resolve(false)
      const mockEdit = vi.fn(() => editOutcome)
      const mockDiscardDraft = vi.fn()

      // Fresh block: Step 3 early-persists, Step 5's unmount returns the
      // identical content so the duplicate edit() is skipped — the discard
      // must still be gated on the ONE edit that actually ran.
      const roving = makeRovingEditor({
        activeBlockId: 'B1',
        originalMarkdown: '',
        getMarkdown: vi.fn(() => 'typed text'),
        unmount: vi.fn<() => string | null>(() => 'typed text'),
      })

      const { result } = renderHook(() =>
        useEditorBlur({
          rovingEditor: roving,
          blockId: 'B1',
          edit: mockEdit,
          splitBlock: vi.fn(),
          setFocused: vi.fn(),
          discardDraft: mockDiscardDraft,
        }),
      )

      act(() => {
        result.current.handleBlur(makeFocusEvent())
      })

      expect(mockEdit).toHaveBeenCalledTimes(1)
      expect(mockDiscardDraft).toHaveBeenCalledWith(editOutcome)
    })

    it('forwards the splitBlock outcome on the split path', () => {
      mockShouldSplitOnBlur.mockReturnValue(true)
      // splitBlock resolves a boolean like edit(): false when
      // any of the split's writes failed, so the draft discard can gate on it.
      const splitOutcome = Promise.resolve(false)
      const mockSplitBlock = vi.fn(() => splitOutcome)
      const mockDiscardDraft = vi.fn()

      const roving = makeRovingEditor({
        activeBlockId: 'B1',
        unmount: vi.fn<() => string | null>(() => 'line1\nline2'),
      })

      const { result } = renderHook(() =>
        useEditorBlur({
          rovingEditor: roving,
          blockId: 'B1',
          edit: vi.fn(),
          splitBlock: mockSplitBlock,
          setFocused: vi.fn(),
          discardDraft: mockDiscardDraft,
        }),
      )

      act(() => {
        result.current.handleBlur(makeFocusEvent())
      })

      expect(mockDiscardDraft).toHaveBeenCalledWith(splitOutcome)
    })

    it('passes no outcome when content is unchanged (stale-draft cleanup stays eager)', () => {
      const mockDiscardDraft = vi.fn()

      const roving = makeRovingEditor({
        activeBlockId: 'B1',
        unmount: vi.fn<() => string | null>(() => null),
      })

      const { result } = renderHook(() =>
        useEditorBlur({
          rovingEditor: roving,
          blockId: 'B1',
          edit: vi.fn(),
          splitBlock: vi.fn(),
          setFocused: vi.fn(),
          discardDraft: mockDiscardDraft,
        }),
      )

      act(() => {
        result.current.handleBlur(makeFocusEvent())
      })

      expect(mockDiscardDraft).toHaveBeenCalledWith(undefined)
    })

    /**
     * End-to-end regression for the content-loss window: real
     * `useDraftAutosave` composed with `useEditorBlur`, edit IPC failing
     * (resolves false — the store contract; it never rejects). Pre-fix the
     * blur discarded the draft row while the edit was in flight, so the
     * failed save left the typed paragraph recoverable NOWHERE.
     */
    it('edit resolving false keeps the draft row (integration)', async () => {
      const mockEdit = vi.fn(() => Promise.resolve(false))

      const roving = makeRovingEditor({
        activeBlockId: 'B1',
        unmount: vi.fn<() => string | null>(() => 'typed paragraph'),
      })

      const { result } = renderHook(() => {
        const { discardDraft } = useDraftAutosave(
          'B1',
          { current: roving } as unknown as Parameters<typeof useDraftAutosave>[1],
          () => false,
        )
        return useEditorBlur({
          rovingEditor: roving,
          blockId: 'B1',
          edit: mockEdit,
          splitBlock: vi.fn(),
          setFocused: vi.fn(),
          discardDraft,
        })
      })

      act(() => {
        result.current.handleBlur(makeFocusEvent())
      })
      await flushMicrotasks()

      // The draft row — the boot-time flush_all_drafts recovery net — must
      // survive the failed save. The store's `edit` writes it with the text
      // that failed (`page-blocks.unsaved-edit.test.ts`); this one is a stub.
      expect(mockDeleteDraft).not.toHaveBeenCalled()
    })

    it('edit resolving true deletes the draft row (integration)', async () => {
      const mockEdit = vi.fn(() => Promise.resolve(true))

      const roving = makeRovingEditor({
        activeBlockId: 'B1',
        unmount: vi.fn<() => string | null>(() => 'typed paragraph'),
      })

      const { result } = renderHook(() => {
        const { discardDraft } = useDraftAutosave(
          'B1',
          { current: roving } as unknown as Parameters<typeof useDraftAutosave>[1],
          () => false,
        )
        return useEditorBlur({
          rovingEditor: roving,
          blockId: 'B1',
          edit: mockEdit,
          splitBlock: vi.fn(),
          setFocused: vi.fn(),
          discardDraft,
        })
      })

      act(() => {
        result.current.handleBlur(makeFocusEvent())
      })
      await flushMicrotasks()

      expect(mockDeleteDraft).toHaveBeenCalledTimes(1)
      expect(mockDeleteDraft).toHaveBeenCalledWith('B1')
    })
  })

  // -- #2675: inline `key:: value` property commit on the blur path ---------

  describe('#2675 — inline property lines commit through the blur path', () => {
    const flushMicrotasks = async () => {
      await act(async () => {
        await Promise.resolve()
        await Promise.resolve()
        await Promise.resolve()
      })
    }

    beforeEach(() => {
      // Re-arm the IPC mocks after the file-level clearAllMocks (which only
      // clears call records) so each test starts from the success defaults.
      mockGetPropertyDef.mockResolvedValue({ status: 'ok', data: null } as never)
      mockSetProperty.mockResolvedValue({
        status: 'ok',
        data: { op_refs: [] },
      } as never)
    })

    it('commits the property via setProperty and edits with the line STRIPPED', async () => {
      const mockEdit = vi.fn(() => Promise.resolve(true))
      const mockDiscardDraft = vi.fn()

      const roving = makeRovingEditor({
        activeBlockId: 'B1',
        unmount: vi.fn<() => string | null>(() => 'context:: home'),
      })

      const { result } = renderHook(() =>
        useEditorBlur({
          rovingEditor: roving,
          blockId: 'B1',
          edit: mockEdit,
          splitBlock: vi.fn(),
          setFocused: vi.fn(),
          discardDraft: mockDiscardDraft,
        }),
      )

      act(() => {
        result.current.handleBlur(makeFocusEvent())
      })
      await flushMicrotasks()

      // The typed value reached the typed property API (text def → value_text).
      // `commands.setProperty` is positional `(blockId, key, values)` and
      // requires every value field explicitly, so the unused ones are `null`.
      expect(mockSetProperty).toHaveBeenCalledExactlyOnceWith('B1', 'context', {
        value_text: 'home',
        value_num: null,
        value_date: null,
        value_ref: null,
        value_bool: null,
      })
      // The committed content has the succeeded property line stripped.
      expect(mockEdit).toHaveBeenCalledExactlyOnceWith('B1', '', { baseText: 'existing content' })
      // The discard is gated on the WHOLE commit flow's outcome (a promise).
      expect(mockDiscardDraft).toHaveBeenCalledTimes(1)
      const [outcome] = mockDiscardDraft.mock.calls[0] as [Promise<boolean> | undefined]
      await expect(outcome).resolves.toBe(true)
    })

    // A block Enter split off is read as typed: it classifies against '' but
    // already holds its text, so the early persist for new blocks must not
    // re-save that text before the property commit.
    it('commits a block read as typed without re-saving its unchanged text first', async () => {
      const mockEdit = vi.fn(() => Promise.resolve(true))
      const roving = makeRovingEditor({
        activeBlockId: 'B1',
        originalMarkdown: '',
        storedMarkdown: 'context:: home',
        getMarkdown: vi.fn<() => string | null>(() => 'context:: home'),
        unmount: vi.fn<() => string | null>(() => 'context:: home'),
      })

      const { result } = renderHook(() =>
        useEditorBlur({
          rovingEditor: roving,
          blockId: 'B1',
          edit: mockEdit,
          splitBlock: vi.fn(),
          setFocused: vi.fn(),
          discardDraft: vi.fn(),
        }),
      )

      act(() => {
        result.current.handleBlur(makeFocusEvent())
      })
      await flushMicrotasks()

      expect(mockSetProperty).toHaveBeenCalledTimes(1)
      expect(mockEdit).toHaveBeenCalledExactlyOnceWith('B1', '', { baseText: 'context:: home' })
    })

    it('on a REJECTED property write keeps the line literal (no strip, nothing lost)', async () => {
      mockSetProperty.mockRejectedValue(new Error('Validation'))
      const mockEdit = vi.fn(() => Promise.resolve(true))
      const mockDiscardDraft = vi.fn()

      const roving = makeRovingEditor({
        activeBlockId: 'B1',
        unmount: vi.fn<() => string | null>(() => 'context:: home'),
      })

      const { result } = renderHook(() =>
        useEditorBlur({
          rovingEditor: roving,
          blockId: 'B1',
          edit: mockEdit,
          splitBlock: vi.fn(),
          setFocused: vi.fn(),
          discardDraft: mockDiscardDraft,
        }),
      )

      act(() => {
        result.current.handleBlur(makeFocusEvent())
      })
      await flushMicrotasks()

      // Data-loss invariant: a failed write writes its line back over the
      // text written on the leave.
      expect(mockEdit.mock.calls).toEqual([
        ['B1', '', { baseText: 'existing content' }],
        ['B1', 'context:: home', { baseText: '' }],
      ])
      expect(vi.mocked(toast.error)).toHaveBeenCalledExactlyOnceWith('Kept as text: context:: home')
      // The commit flow still resolves true — the literal text IS durable.
      const [outcome] = mockDiscardDraft.mock.calls[0] as [Promise<boolean> | undefined, unknown]
      await expect(outcome).resolves.toBe(true)
    })

    it('resolves false (draft row survives) when the final content edit fails', async () => {
      const mockEdit = vi.fn(() => Promise.resolve(false))
      const mockDiscardDraft = vi.fn()

      const roving = makeRovingEditor({
        activeBlockId: 'B1',
        unmount: vi.fn<() => string | null>(() => 'context:: home'),
      })

      const { result } = renderHook(() =>
        useEditorBlur({
          rovingEditor: roving,
          blockId: 'B1',
          edit: mockEdit,
          splitBlock: vi.fn(),
          setFocused: vi.fn(),
          discardDraft: mockDiscardDraft,
        }),
      )

      act(() => {
        result.current.handleBlur(makeFocusEvent())
      })
      await flushMicrotasks()

      // The property write succeeded, but the content edit failed — the
      // outcome must resolve false so discardDraft KEEPS the draft row (the
      // last surviving copy of the typed text).
      const [outcome] = mockDiscardDraft.mock.calls[0] as [Promise<boolean> | undefined]
      await expect(outcome).resolves.toBe(false)
    })
  })

  // -- #3278: a leading checkbox marker folds into todo_state on blur -----
  //
  // Before the unmount/blur-flush consolidation, ONLY `useBlockFlush`
  // (imperative flush — Enter, DnD, keyboard boundary nav) folded a leading
  // GFM task marker (`- [ ] `) into `todo_state`. `useEditorBlur` Step 5 saved
  // the marker verbatim instead: the SAME pasted-task-marker content could
  // become a TODO via Enter and a literal `- [ ] …` string via a mouse-click
  // blur. These tests pin that DOM blur now folds the marker exactly like the
  // imperative flush does (`runUnmountFlush`, shared with `persistUnmount`).

  describe('#3278 — checkbox marker folds through the blur path', () => {
    const flushMicrotasks = async () => {
      await act(async () => {
        await Promise.resolve()
        await Promise.resolve()
        await Promise.resolve()
      })
    }

    /** Minimal StoreApi-shaped fake — only `getState`/`setState` are used by
     *  `commitCheckboxState`'s optimistic `todo_state` write. */
    function makePageStore(blocks: Array<{ id: string; todo_state: string | null }>) {
      let state = { blocks }
      return {
        getState: () => state,
        setState: (updater: (s: typeof state) => Partial<typeof state>) => {
          state = { ...state, ...updater(state) }
        },
      } as unknown as Parameters<typeof useEditorBlur>[0]['pageStore']
    }

    beforeEach(() => {
      mockSetTodoState.mockResolvedValue({ status: 'ok', data: { todo_state: 'TODO' } })
    })

    it('SUCCESS: strips the marker, sets todo_state, and gates the draft discard on it', async () => {
      const mockEdit = vi.fn(() => Promise.resolve(true))
      const mockDiscardDraft = vi.fn()
      const pageStore = makePageStore([{ id: 'B1', todo_state: null }])

      const roving = makeRovingEditor({
        activeBlockId: 'B1',
        unmount: vi.fn<() => string | null>(() => '- [ ] task'),
      })

      const { result } = renderHook(() =>
        useEditorBlur({
          rovingEditor: roving,
          blockId: 'B1',
          edit: mockEdit,
          splitBlock: vi.fn(),
          setFocused: vi.fn(),
          discardDraft: mockDiscardDraft,
          pageStore,
        }),
      )

      act(() => {
        result.current.handleBlur(makeFocusEvent())
      })
      await flushMicrotasks()

      expect(mockSetTodoState).toHaveBeenCalledExactlyOnceWith('B1', 'TODO', false)
      // The marker is stripped: edit() persists the cleaned content, NOT the
      // raw `- [ ] task` string a plain (unfolded) blur would have saved.
      expect(mockEdit).toHaveBeenCalledExactlyOnceWith('B1', 'task', {
        baseText: 'existing content',
      })
      expect(pageStore?.getState().blocks[0]?.todo_state).toBe('TODO')
      // The draft discard is gated on the checkbox commit's own outcome —
      // not skipped just because this branch didn't exist before #3278.
      expect(mockDiscardDraft).toHaveBeenCalledTimes(1)
      const [outcome] = mockDiscardDraft.mock.calls[0] as [Promise<boolean> | undefined]
      await expect(outcome).resolves.toBe(true)
    })

    it('FAILURE: keeps the marker literal and writes no optimistic todo_state', async () => {
      mockSetTodoState.mockRejectedValueOnce(new Error('IPC down'))
      const mockEdit = vi.fn(() => Promise.resolve(true))
      const mockDiscardDraft = vi.fn()
      const pageStore = makePageStore([{ id: 'B1', todo_state: null }])

      const roving = makeRovingEditor({
        activeBlockId: 'B1',
        unmount: vi.fn<() => string | null>(() => '- [ ] task'),
      })

      const { result } = renderHook(() =>
        useEditorBlur({
          rovingEditor: roving,
          blockId: 'B1',
          edit: mockEdit,
          splitBlock: vi.fn(),
          setFocused: vi.fn(),
          discardDraft: mockDiscardDraft,
          pageStore,
        }),
      )

      act(() => {
        result.current.handleBlur(makeFocusEvent())
      })
      await flushMicrotasks()

      expect(vi.mocked(toast.error)).toHaveBeenCalledWith('Failed to set task state')
      // The marker survives: the raw content is written back over the text
      // written on the leave, so the box stays re-parseable.
      expect(mockEdit.mock.calls).toEqual([
        ['B1', 'task', { baseText: 'existing content' }],
        ['B1', '- [ ] task', { baseText: 'task' }],
      ])
      expect(pageStore?.getState().blocks[0]?.todo_state).toBeNull()
    })
  })

  // -- #5807: a mouse press holds the swap until it ends -----------------------

  describe('a mouse press holds the editor-to-static swap until it ends', () => {
    const TYPED_DOC = {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'typed text' }] }],
    }

    function press(type: string, init: PointerEventInit = {}): void {
      document.body.dispatchEvent(
        new PointerEvent(type, { bubbles: true, button: 0, pointerType: 'mouse', ...init }),
      )
    }

    function setup() {
      const unmount = vi.fn<() => string | null>(() => null)
      const markCommitted = vi.fn<(markdown: string) => void>()
      const roving = makeRovingEditor({
        activeBlockId: 'B1',
        unmount,
        markCommitted,
        editor: { getJSON: () => TYPED_DOC } as unknown as RovingEditorHandle['editor'],
      })
      const edit = vi.fn(() => Promise.resolve(true))
      const setFocused = vi.fn()
      const discardDraft = vi.fn()
      const hook = renderHook(() =>
        useEditorBlur({
          rovingEditor: roving,
          blockId: 'B1',
          edit,
          splitBlock: vi.fn(),
          setFocused,
          discardDraft,
        }),
      )
      const blur = () => act(() => hook.result.current.handleBlur(makeFocusEvent()))
      return { roving, unmount, markCommitted, edit, setFocused, discardDraft, hook, blur }
    }

    beforeEach(() => {
      vi.useFakeTimers()
      useBlockStore.setState({ focusedBlockId: 'B1' })
    })

    afterEach(() => {
      press('pointerup')
      act(() => {
        vi.runAllTimers()
      })
      vi.useRealTimers()
      useBlockStore.setState({ focusedBlockId: null })
    })

    it('saves on the blur and swaps only in the task after the release', () => {
      const { unmount, markCommitted, edit, setFocused, discardDraft, blur } = setup()

      press('pointerdown')
      blur()

      expect(edit).toHaveBeenCalledExactlyOnceWith('B1', 'typed text', {
        baseText: 'existing content',
      })
      expect(markCommitted).toHaveBeenCalledExactlyOnceWith('typed text')
      expect(discardDraft).toHaveBeenCalledOnce()
      expect(unmount).not.toHaveBeenCalled()
      expect(setFocused).not.toHaveBeenCalled()

      // The release's click runs in this same task, against the unswapped layout.
      press('pointerup')
      expect(unmount).not.toHaveBeenCalled()
      expect(setFocused).not.toHaveBeenCalled()

      act(() => {
        vi.runAllTimers()
      })
      expect(unmount).toHaveBeenCalledOnce()
      expect(setFocused).toHaveBeenCalledExactlyOnceWith(null)
      expect(edit).toHaveBeenCalledOnce()
    })

    it('saves nothing when the doc is unchanged, and still swaps after the release', () => {
      const { roving, markCommitted, edit, setFocused, blur } = setup()
      roving.originalMarkdown = 'typed text'
      roving.storedMarkdown = 'typed text'

      press('pointerdown')
      blur()
      expect(edit).not.toHaveBeenCalled()
      expect(markCommitted).not.toHaveBeenCalled()

      press('pointerup')
      act(() => {
        vi.runAllTimers()
      })
      expect(setFocused).toHaveBeenCalledExactlyOnceWith(null)
    })

    // A block read as typed (`readAsTyped`, the line an Enter split off)
    // classifies against a placeholder: a doc equal to it still differs from
    // the stored text, and `unmount()` saves it.
    it('saves a block read as typed whose doc equals its placeholder', () => {
      const { roving, markCommitted, edit, blur } = setup()
      roving.originalMarkdown = 'typed text'
      roving.storedMarkdown = 'status:: done'

      press('pointerdown')
      blur()

      expect(edit).toHaveBeenCalledExactlyOnceWith('B1', 'typed text', {
        baseText: 'status:: done',
      })
      expect(markCommitted).toHaveBeenCalledExactlyOnceWith('typed text')
    })

    // Untouched, it equals its stored text: only the compare against the
    // placeholder reports it, so its task marker or property line is committed.
    it('saves an untouched block read as typed', () => {
      const { roving, markCommitted, edit, blur } = setup()
      roving.originalMarkdown = '.'
      roving.storedMarkdown = 'typed text'

      press('pointerdown')
      blur()

      expect(edit).toHaveBeenCalledExactlyOnceWith('B1', 'typed text', { baseText: 'typed text' })
      expect(markCommitted).toHaveBeenCalledExactlyOnceWith('typed text')
    })

    it('stops watching the focus once the hold ends', () => {
      const subscribe = useBlockStore.subscribe
      const watcherCalls = vi.fn()
      const spy = vi.spyOn(useBlockStore, 'subscribe').mockImplementation((listener) =>
        subscribe((state, prev) => {
          watcherCalls()
          listener(state, prev)
        }),
      )
      const { blur } = setup()
      press('pointerdown')
      blur()
      press('pointerup')
      act(() => {
        vi.runAllTimers()
      })
      watcherCalls.mockClear()

      useBlockStore.setState({ focusedBlockId: 'B2' })

      expect(watcherCalls).not.toHaveBeenCalled()
      spy.mockRestore()
    })

    it.each(['pointercancel', 'dragstart', 'contextmenu'])(
      'a press that ends in %s releases the swap',
      (type) => {
        const { unmount, setFocused, blur } = setup()
        press('pointerdown')
        blur()

        document.body.dispatchEvent(new Event(type, { bubbles: true }))
        act(() => {
          vi.runAllTimers()
        })

        expect(unmount).toHaveBeenCalledOnce()
        expect(setFocused).toHaveBeenCalledExactlyOnceWith(null)
      },
    )

    it('the window losing focus mid-press releases the swap', () => {
      const { unmount, setFocused, blur } = setup()
      press('pointerdown')
      blur()

      window.dispatchEvent(new FocusEvent('blur'))
      act(() => {
        vi.runAllTimers()
      })

      expect(unmount).toHaveBeenCalledOnce()
      expect(setFocused).toHaveBeenCalledExactlyOnceWith(null)
    })

    it.each([
      ['a touch press', { pointerType: 'touch' }],
      ['a secondary-button press', { button: 2 }],
    ])('%s swaps on the blur', (_label, init) => {
      const { unmount, setFocused, blur } = setup()
      press('pointerdown', init)
      blur()

      expect(unmount).toHaveBeenCalledOnce()
      expect(setFocused).toHaveBeenCalledExactlyOnceWith(null)
    })

    it('a blur after the press ended (a key) swaps on the blur', () => {
      const { unmount, setFocused, blur } = setup()
      press('pointerdown')
      press('pointerup')
      blur()

      expect(unmount).toHaveBeenCalledOnce()
      expect(setFocused).toHaveBeenCalledExactlyOnceWith(null)
    })

    it('leaves focus alone when the click moved the editor to another block', () => {
      const { roving, unmount, setFocused, blur } = setup()
      press('pointerdown')
      blur()

      roving.activeBlockId = 'B2'
      useBlockStore.setState({ focusedBlockId: 'B2' })
      press('pointerup')
      act(() => {
        vi.runAllTimers()
      })

      expect(unmount).not.toHaveBeenCalled()
      expect(setFocused).not.toHaveBeenCalled()
    })

    it('unmounts its editor but keeps the new focus when the click focused another block first', () => {
      const { unmount, setFocused, blur } = setup()
      press('pointerdown')
      blur()

      useBlockStore.setState({ focusedBlockId: 'B2' })
      press('pointerup')
      act(() => {
        vi.runAllTimers()
      })

      expect(unmount).toHaveBeenCalledOnce()
      expect(setFocused).not.toHaveBeenCalled()
    })

    // A handle drag flushes the editor and clears focus; Escape gives the focus
    // back, and the block mounts a new editor.
    it('leaves the block alone when focus left it and came back during the press', () => {
      const { roving, unmount, setFocused, blur } = setup()
      press('pointerdown')
      blur()

      roving.activeBlockId = null
      useBlockStore.setState({ focusedBlockId: null })
      roving.activeBlockId = 'B1'
      useBlockStore.setState({ focusedBlockId: 'B1' })
      press('pointerup')
      act(() => {
        vi.runAllTimers()
      })

      expect(unmount).not.toHaveBeenCalled()
      expect(setFocused).not.toHaveBeenCalled()
    })

    it('swaps when the block unmounts mid-press, and not again on the release', () => {
      const { unmount, setFocused, hook, blur } = setup()
      press('pointerdown')
      blur()

      hook.unmount()
      expect(unmount).toHaveBeenCalledOnce()
      expect(setFocused).toHaveBeenCalledExactlyOnceWith(null)

      press('pointerup')
      act(() => {
        vi.runAllTimers()
      })
      expect(unmount).toHaveBeenCalledOnce()
      expect(setFocused).toHaveBeenCalledOnce()
    })
  })
})
