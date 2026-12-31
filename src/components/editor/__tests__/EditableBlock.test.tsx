/**
 * Tests for EditableBlock component.
 *
 * Validates:
 *  - Renders StaticBlock when not focused (isFocused=false)
 *  - Renders EditorContent when focused (isFocused=true)
 *  - handleFocus mounts the roving editor with correct blockId/content
 *  - handleFocus unmounts previous block before mounting new one
 *  - handleBlur unmounts and saves changed content via edit()
 *  - handleBlur calls splitBlock when content contains newlines
 *  - handleBlur does not save when content is unchanged (unmount returns null)
 *  - a11y compliance for both states
 */

import { render as rtlRender, act, fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { Editor } from '@tiptap/react'
import {
  type DragEventHandler,
  type MouseEventHandler,
  type ReactElement,
  type ReactNode,
  StrictMode,
  useLayoutEffect,
  useRef,
} from 'react'
import { afterEach, beforeEach, describe, expect, it, vi, onTestFinished } from 'vitest'
import { axe } from 'vitest-axe'

import { EditableBlock, processFileAttachments } from '@/components/editor/EditableBlock'
import {
  EditorSurfaceContext,
  type EditorSurfaceProps,
} from '@/components/editor/editor-surface-context'
import { setActiveEditor } from '@/editor/active-editor'
import { EDITOR_PORTAL_SELECTOR } from '@/editor/editor-portal'
import { registerActiveDraftFlush } from '@/lib/active-draft-flush'
import { logger } from '@/lib/logger'
import { PAGE_DRAG_TYPE } from '@/lib/page-drag'
import { useUndoStore } from '@/stores/undo'

// ── Mocks ────────────────────────────────────────────────────────────────

// Mock shouldSplitOnBlur from content-delta (moved out of
// use-roving-editor so the render path is TipTap-free) — controls split
// detection. `useEditorBlur` also imports it from here, so this single mock
// covers both consumers.
const mockShouldSplitOnBlur = vi.fn((md: string) => md.includes('\n'))
vi.mock('@/editor/content-delta', () => ({
  shouldSplitOnBlur: (...args: unknown[]) => mockShouldSplitOnBlur(...(args as [string])),
}))

// EditableBlock renders its editing UI (EditorContent + toolbars)
// through the EditorSurface published on `EditorSurfaceContext` by the lazily
// loaded editor runtime. Stub that surface here (TipTap doesn't render in jsdom)
// and inject it via a `render` wrapper below, so focused blocks show the editor
// UI exactly as before. `editor != null` mirrors the real EditorContent's null
// guard (EditableBlock only mounts the surface once a live editor exists).
function MockEditorSurface({ editor, blockId }: EditorSurfaceProps): ReactElement {
  return (
    <>
      <div data-testid="formatting-toolbar" data-block-id={blockId} />
      {editor != null ? <div data-testid="editor-content">TipTap Editor</div> : <></>}
    </>
  )
}

// Shadow RTL's `render` so every EditableBlock render (and `rerender`) is wrapped
// in the surface provider — otherwise a focused block would fall back to the
// read-only StaticBlock (context value null = "editor runtime not loaded"). Using
// the `wrapper` option (not manual JSX) keeps the provider across `rerender`.
function SurfaceWrapper({ children }: { children: ReactNode }): ReactElement {
  return (
    <EditorSurfaceContext.Provider value={MockEditorSurface}>
      {children}
    </EditorSurfaceContext.Provider>
  )
}
function render(ui: ReactElement, options?: Parameters<typeof rtlRender>[1]) {
  return rtlRender(ui, { wrapper: SurfaceWrapper, ...options })
}

// Mock SelectionBubbleMenu — tested separately in SelectionBubbleMenu.test.tsx
vi.mock('@/components/editor-toolbar/SelectionBubbleMenu', () => ({
  SelectionBubbleMenu: ({ blockId }: { blockId?: string }) => (
    <div data-testid="selection-bubble-menu" data-block-id={blockId} />
  ),
}))

// Mock LinkPreviewTooltip — tested separately in LinkPreviewTooltip.test.tsx
vi.mock('@/components/LinkPreviewTooltip', () => ({
  LinkPreviewTooltip: () => <div data-testid="link-preview-tooltip-mock" />,
}))

// Mock StaticBlock to keep tests focused on EditableBlock logic
vi.mock('@/components/editor/StaticBlock', () => ({
  StaticBlock: ({
    blockId,
    content,
    onFocus,
    onMouseDown,
    onDragOver,
    onDrop,
  }: {
    blockId: string
    content: string
    onFocus: (id: string) => void
    onMouseDown?: MouseEventHandler<HTMLDivElement>
    onDragOver?: DragEventHandler<HTMLDivElement>
    onDrop?: DragEventHandler<HTMLDivElement>
  }) => (
    // oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- mirrors StaticBlock's passive container
    <div
      data-testid={`static-root-${blockId}`}
      onMouseDown={onMouseDown}
      onDragOver={onDragOver}
      onDrop={onDrop}
    >
      <button
        type="button"
        data-testid={`static-block-${blockId}`}
        onClick={() => onFocus(blockId)}
      >
        {content}
      </button>
      <span data-testid={`static-text-${blockId}`} />
    </div>
  ),
}))

// Mock Tauri draft functions. EditableBlock's programmatic-unmount path
// (`saveDraft`/`deleteDraft`) and its child `useDraftAutosave` both call
// `commands.*` from `@/lib/bindings` directly (the hand-written wrappers were
// retired) and unwrap the `Result` envelope — so the same spies back
// the `commands.*` mock below and resolve the `{ status: 'ok', data }` shape.
const mockSaveDraft = vi.fn().mockResolvedValue({ status: 'ok', data: null })
const mockDeleteDraft = vi.fn().mockResolvedValue({ status: 'ok', data: null })
const mockFlushDraft = vi.fn().mockResolvedValue({ status: 'ok', data: null })
// PersistUnmount's checkbox branch calls `commands.setTodoState`.
const mockSetTodoState = vi.fn().mockResolvedValue({ status: 'ok', data: { todo_state: 'TODO' } })
const mockAddAttachmentWithBytes = vi.fn().mockResolvedValue({
  status: 'ok',
  data: {
    id: 'ATT_1',
    block_id: 'BLK_1',
    filename: 'test.png',
    mime_type: 'image/png',
    size_bytes: 7,
    fs_path: 'attachments/ATT_1',
    created_at: '2024-01-01T00:00:00Z',
  },
})

vi.mock('@/lib/bindings', async () => {
  const actual = await vi.importActual<typeof import('@/lib/bindings')>('@/lib/bindings')
  return {
    ...actual,
    commands: {
      ...actual.commands,
      saveDraft: (...args: unknown[]) => mockSaveDraft(...args),
      deleteDraft: (...args: unknown[]) => mockDeleteDraft(...args),
      flushDraft: (...args: unknown[]) => mockFlushDraft(...args),
      setTodoState: (...args: unknown[]) => mockSetTodoState(...args),
      getBatchProperties: () => Promise.resolve({ status: 'ok', data: {} }),
      addAttachmentWithBytes: (...args: unknown[]) => mockAddAttachmentWithBytes(...args),
    },
  }
})

// Mock block store — capture calls to setFocused (focus stays on global store)
const mockToastSuccess = vi.fn()
const mockToastError = vi.fn()
vi.mock('sonner', () => ({
  toast: {
    success: (...args: unknown[]) => mockToastSuccess(...args),
    error: (...args: unknown[]) => mockToastError(...args),
  },
}))

const mockEdit = vi.fn()
const mockSplitBlock = vi.fn()
const mockSetFocused = vi.fn()
const _mockBlockStore = {
  setFocused: mockSetFocused,
  focusedBlockId: null as string | null,
}
vi.mock('@/stores/blocks', () => ({
  useBlockStore: Object.assign(
    (selector?: (s: typeof _mockBlockStore) => unknown) =>
      selector ? selector(_mockBlockStore) : _mockBlockStore,
    { getState: () => _mockBlockStore },
  ),
}))

// Mock per-page block store — capture calls to edit, splitBlock
const mockEditInFlight = vi.fn((_blockId: string) => false)
const _mockPageStore = {
  edit: mockEdit,
  splitBlock: mockSplitBlock,
  editInFlight: mockEditInFlight,
  whenEditsSettle: async () => {},
  rootParentId: 'PAGE_1',
  blocks: [] as Array<{ id: string; priority?: string | null; todo_state?: string | null }>,
  // G — `EditableBlock`'s priority selector reads from `blocksById`.
  // Provide an empty Map so `selector(s).priority` is `undefined`, matching
  // the original `blocks.find(...)` behavior on an empty array.
  blocksById: new Map<
    string,
    { id: string; priority?: string | null; todo_state?: string | null }
  >(),
}
// `persistUnmount`'s checkbox branch writes the optimistic
// `todo_state` via `pageStore.setState((s) => ({ blocks: ... }))`, mirroring
// the real store's shallow-merge `setState` (page-blocks.ts's "G" escape
// hatch for external callers).
function applyMockPageStoreUpdate(
  updater: (s: typeof _mockPageStore) => Partial<typeof _mockPageStore>,
): void {
  Object.assign(_mockPageStore, updater(_mockPageStore))
}
vi.mock('@/stores/page-blocks', () => ({
  usePageBlockStore: (selector?: (s: typeof _mockPageStore) => unknown) =>
    selector ? selector(_mockPageStore) : _mockPageStore,
  usePageBlockStoreApi: () => ({
    getState: () => _mockPageStore,
    setState: applyMockPageStoreUpdate,
  }),
  forEachPageStore: () => undefined,
  trackPageFlush: vi.fn(),
}))

// ── Helpers ──────────────────────────────────────────────────────────────

/** Create a minimal mock roving editor handle. */
function makeRovingEditor(
  overrides: Partial<{
    editor: unknown
    activeBlockId: string | null
    mount: ReturnType<typeof vi.fn>
    unmount: ReturnType<typeof vi.fn>
    getMarkdown: ReturnType<typeof vi.fn>
    originalMarkdown: string
    storedMarkdown: string
    setOnUpdate: ReturnType<typeof vi.fn>
    markCommitted: ReturnType<typeof vi.fn>
  }> = {},
) {
  return {
    // A non-empty editor by default (`isEmpty: false`) so a fired update
    // signal arms the draft debounce; tests that exercise emptiness override it.
    editor:
      'editor' in overrides ? overrides.editor : { fake: true, isEmpty: false, state: { doc: {} } },
    mount: overrides.mount ?? vi.fn(),
    updateListMarker: vi.fn(),
    unmount: overrides.unmount ?? vi.fn(() => null),
    activeBlockId: overrides.activeBlockId ?? null,
    getMarkdown: overrides.getMarkdown ?? vi.fn(() => null),
    originalMarkdown: overrides.originalMarkdown ?? 'existing content',
    storedMarkdown: overrides.storedMarkdown ?? overrides.originalMarkdown ?? 'existing content',
    setOnUpdate: overrides.setOnUpdate ?? vi.fn(),
    markCommitted: overrides.markCommitted ?? vi.fn(),
    readAsTyped: vi.fn(),
  }
}

/**
 * The focused block's editor wrapper `<section>`, looked up by the stable
 * `data-testid="block-editor"` (EditableBlock.tsx). Replaces the brittle
 * `container.querySelector('.block-editor')` / `'#editor-B1'` lookups:
 * a CSS-class/ID rename used to make those return `null`, silently skipping the
 * blur/focus/drag simulation rather than failing. `getByTestId` throws a
 * descriptive error when the wrapper is absent, so the simulation can never be
 * silently no-op'd.
 */
function getBlockEditorWrapper(): HTMLElement {
  return screen.getByTestId('block-editor')
}

/** On a phone `mount()` focuses the editor at once, and the surface takes it out as it unmounts. */
function FocusedSurface() {
  const ref = useRef<HTMLInputElement>(null)
  useLayoutEffect(() => {
    const el = ref.current
    el?.focus()
    return () => el?.blur()
  }, [])
  return <input ref={ref} aria-label="editor" />
}

describe('EditableBlock', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    // Reset shouldSplitOnBlur to default behavior (split on newlines)
    mockShouldSplitOnBlur.mockImplementation((md: string) => md.includes('\n'))
    // jsdom does not implement scrollIntoView — stub it globally
    if (!HTMLElement.prototype.scrollIntoView) {
      HTMLElement.prototype.scrollIntoView = vi.fn()
    }
  })

  // ── Conditional rendering ────────────────────────────────────────────

  describe('rendering', () => {
    it('renders StaticBlock when isFocused is false', () => {
      render(
        <EditableBlock
          blockId="B1"
          content="Hello"
          isFocused={false}
          rovingEditor={makeRovingEditor() as never}
        />,
      )

      expect(screen.getByTestId('static-block-B1')).toBeInTheDocument()
      expect(screen.queryByTestId('editor-content')).not.toBeInTheDocument()
    })

    it('renders EditorContent when isFocused is true', () => {
      render(
        <EditableBlock
          blockId="B1"
          content="Hello"
          isFocused
          rovingEditor={makeRovingEditor() as never}
        />,
      )

      expect(screen.getByTestId('editor-content')).toBeInTheDocument()
      expect(screen.queryByTestId('static-block-B1')).not.toBeInTheDocument()
    })

    it('renders nothing for editor when rovingEditor.editor is null', () => {
      render(
        <EditableBlock
          blockId="B1"
          content="Hello"
          isFocused
          rovingEditor={makeRovingEditor({ editor: null }) as never}
        />,
      )

      // EditorContent receives null → renders nothing
      expect(screen.queryByTestId('editor-content')).not.toBeInTheDocument()
    })

    it('applies data-block-id attribute on the editor wrapper', () => {
      const { container } = render(
        <EditableBlock
          blockId="B1"
          content="Hello"
          isFocused
          rovingEditor={makeRovingEditor() as never}
        />,
      )

      const wrapper = container.querySelector('[data-block-id="B1"]')
      expect(wrapper).not.toBeNull()
      expect(wrapper?.classList.contains('block-editor')).toBe(true)
    })
  })

  // ── Focus (click → mount) ────────────────────────────────────────────

  describe('handleFocus', () => {
    it('mounts roving editor on the clicked block with its content', async () => {
      const mockMount = vi.fn()
      const roving = makeRovingEditor({ mount: mockMount })

      render(
        <EditableBlock
          blockId="B1"
          content="Hello world"
          isFocused={false}
          rovingEditor={roving as never}
        />,
      )

      // Click the StaticBlock to focus
      await userEvent.click(screen.getByTestId('static-block-B1'))

      expect(mockSetFocused).toHaveBeenCalledWith('B1')
      expect(mockMount).toHaveBeenCalledWith('B1', 'Hello world')
    })

    it('unmounts previous block before mounting the new one', async () => {
      const mockMount = vi.fn()
      const mockUnmount = vi.fn(() => 'changed text')
      const roving = makeRovingEditor({
        mount: mockMount,
        unmount: mockUnmount,
        activeBlockId: 'PREV_BLOCK',
      })

      render(
        <EditableBlock
          blockId="B2"
          content="New block"
          isFocused={false}
          rovingEditor={roving as never}
        />,
      )

      await userEvent.click(screen.getByTestId('static-block-B2'))

      // Should unmount previous first, then mount new
      expect(mockUnmount).toHaveBeenCalledOnce()
      expect(mockEdit).toHaveBeenCalledWith('PREV_BLOCK', 'changed text', {
        baseText: 'existing content',
      })
      expect(mockSetFocused).toHaveBeenCalledWith('B2')
      expect(mockMount).toHaveBeenCalledWith('B2', 'New block')
    })

    it('calls splitBlock for previous block when unmount returns content with newlines', async () => {
      const mockMount = vi.fn()
      const mockUnmount = vi.fn(() => 'line1\nline2')
      const roving = makeRovingEditor({
        mount: mockMount,
        unmount: mockUnmount,
        activeBlockId: 'PREV_BLOCK',
      })

      render(
        <EditableBlock
          blockId="B2"
          content="New"
          isFocused={false}
          rovingEditor={roving as never}
        />,
      )

      await userEvent.click(screen.getByTestId('static-block-B2'))

      expect(mockSplitBlock).toHaveBeenCalledWith('PREV_BLOCK', 'line1\nline2', {
        baseText: 'existing content',
      })
      expect(mockEdit).not.toHaveBeenCalled()
    })

    it('a press on its text keeps the editor on another block focused until the click', () => {
      const roving = makeRovingEditor({ activeBlockId: 'PREV_BLOCK' })
      render(
        <EditableBlock
          blockId="B2"
          content="New"
          isFocused={false}
          rovingEditor={roving as never}
        />,
      )

      expect(fireEvent.mouseDown(screen.getByTestId('static-text-B2'))).toBe(false)
    })

    it('a press leaves focus alone when no other block holds the editor', () => {
      const roving = makeRovingEditor({ activeBlockId: null })
      render(
        <EditableBlock
          blockId="B2"
          content="New"
          isFocused={false}
          rovingEditor={roving as never}
        />,
      )

      expect(fireEvent.mouseDown(screen.getByTestId('static-text-B2'))).toBe(true)
    })

    // The journal week view: another day's tree holds the focused editor.
    it.each([
      [true, 'B9', true],
      [false, 'B9', false],
      // WebKitGTK: an editor removed while focused never hears that it lost the focus.
      [true, null, false],
    ])(
      'a press keeps another tree’s editor only while it has focus and edits a block (%s, %s)',
      (isFocused, focusedBlockId, kept) => {
        _mockBlockStore.focusedBlockId = focusedBlockId
        setActiveEditor({ isFocused, isDestroyed: false } as Editor)
        const roving = makeRovingEditor({ activeBlockId: null })
        render(
          <EditableBlock
            blockId="B2"
            content="New"
            isFocused={false}
            rovingEditor={roving as never}
          />,
        )

        const notPrevented = fireEvent.mouseDown(screen.getByTestId('static-text-B2'))
        setActiveEditor(null)
        _mockBlockStore.focusedBlockId = null
        expect(notPrevented).toBe(!kept)
      },
    )

    it.each([true, false])(
      'a click blurs another tree’s editor before it mounts here, while it has focus (focused: %s)',
      async (isFocused) => {
        const blur = vi.fn()
        setActiveEditor({ isFocused, isDestroyed: false, view: { dom: { blur } } } as never)
        const mount = vi.fn()
        const roving = makeRovingEditor({ activeBlockId: null, mount })
        render(
          <EditableBlock
            blockId="B2"
            content="New"
            isFocused={false}
            rovingEditor={roving as never}
          />,
        )

        await userEvent.click(screen.getByTestId('static-block-B2'))
        setActiveEditor(null)

        expect(mount).toHaveBeenCalledTimes(1)
        expect(blur).toHaveBeenCalledTimes(isFocused ? 1 : 0)
        // Its blur saves the other block before this one takes the focus.
        const order = [...blur.mock.invocationCallOrder, ...mount.mock.invocationCallOrder]
        expect(order).toEqual(order.toSorted((a, b) => a - b))
      },
    )

    it('a press on a control inside the block still moves focus to it', () => {
      const roving = makeRovingEditor({ activeBlockId: 'PREV_BLOCK' })
      render(
        <EditableBlock
          blockId="B2"
          content="New"
          isFocused={false}
          rovingEditor={roving as never}
        />,
      )

      expect(fireEvent.mouseDown(screen.getByTestId('static-block-B2'))).toBe(true)
    })

    it('does not unmount when there is no previous active block', async () => {
      const mockMount = vi.fn()
      const mockUnmount = vi.fn()
      const roving = makeRovingEditor({
        mount: mockMount,
        unmount: mockUnmount,
        activeBlockId: null,
      })

      render(
        <EditableBlock
          blockId="B1"
          content="Hello"
          isFocused={false}
          rovingEditor={roving as never}
        />,
      )

      await userEvent.click(screen.getByTestId('static-block-B1'))

      expect(mockUnmount).not.toHaveBeenCalled()
      expect(mockMount).toHaveBeenCalledWith('B1', 'Hello')
    })

    it('does not unmount when clicking the same block that is already active', async () => {
      const mockMount = vi.fn()
      const mockUnmount = vi.fn()
      const roving = makeRovingEditor({
        mount: mockMount,
        unmount: mockUnmount,
        activeBlockId: 'B1',
      })

      render(
        <EditableBlock
          blockId="B1"
          content="Hello"
          isFocused={false}
          rovingEditor={roving as never}
        />,
      )

      await userEvent.click(screen.getByTestId('static-block-B1'))

      // Should not unmount from itself — only mount
      expect(mockUnmount).not.toHaveBeenCalled()
      expect(mockMount).toHaveBeenCalledWith('B1', 'Hello')
    })
  })

  // ── Blur (unmount → save) ────────────────────────────────────────────

  describe('handleBlur', () => {
    it('unmounts and saves when content changed', () => {
      const mockUnmount = vi.fn(() => 'updated text')
      const roving = makeRovingEditor({
        unmount: mockUnmount,
        activeBlockId: 'B1',
      })

      render(
        <EditableBlock
          blockId="B1"
          content="original text"
          isFocused
          rovingEditor={roving as never}
        />,
      )

      // Simulate blur on the editor wrapper via React event system
      const wrapper = getBlockEditorWrapper()
      fireEvent.blur(wrapper as Element)

      expect(mockUnmount).toHaveBeenCalledOnce()
      expect(mockEdit).toHaveBeenCalledWith('B1', 'updated text', { baseText: 'existing content' })
      expect(mockSetFocused).toHaveBeenCalledWith(null)
    })

    it('calls splitBlock when unmounted content contains newlines', () => {
      const mockUnmount = vi.fn(() => 'line1\nline2\nline3')
      const roving = makeRovingEditor({
        unmount: mockUnmount,
        activeBlockId: 'B1',
      })

      render(
        <EditableBlock blockId="B1" content="original" isFocused rovingEditor={roving as never} />,
      )

      const wrapper = getBlockEditorWrapper()
      fireEvent.blur(wrapper as Element)

      expect(mockSplitBlock).toHaveBeenCalledWith('B1', 'line1\nline2\nline3', {
        baseText: 'existing content',
      })
      expect(mockEdit).not.toHaveBeenCalled()
    })

    it('does not save when content is unchanged (unmount returns null)', () => {
      const mockUnmount = vi.fn(() => null)
      const roving = makeRovingEditor({
        unmount: mockUnmount,
        activeBlockId: 'B1',
      })

      render(
        <EditableBlock blockId="B1" content="same text" isFocused rovingEditor={roving as never} />,
      )

      const wrapper = getBlockEditorWrapper()
      fireEvent.blur(wrapper as Element)

      expect(mockUnmount).toHaveBeenCalledOnce()
      expect(mockEdit).not.toHaveBeenCalled()
      expect(mockSplitBlock).not.toHaveBeenCalled()
      expect(mockSetFocused).toHaveBeenCalledWith(null)
    })

    it('does not unmount when there is no active block', () => {
      const mockUnmount = vi.fn()
      const roving = makeRovingEditor({
        unmount: mockUnmount,
        activeBlockId: null,
      })

      render(<EditableBlock blockId="B1" content="text" isFocused rovingEditor={roving as never} />)

      const wrapper = getBlockEditorWrapper()
      fireEvent.blur(wrapper as Element)

      expect(mockUnmount).not.toHaveBeenCalled()
      expect(mockEdit).not.toHaveBeenCalled()
      expect(mockSetFocused).not.toHaveBeenCalled()
    })

    it('does not split a code block with internal newlines', () => {
      // A fenced code block has newlines but is a single top-level node —
      // shouldSplitOnBlur returns false, so edit() should be called, not splitBlock().
      const codeBlock = '```js\nconst a = 1\nconst b = 2\n```'
      mockShouldSplitOnBlur.mockReturnValue(false)

      const mockUnmount = vi.fn(() => codeBlock)
      const roving = makeRovingEditor({
        unmount: mockUnmount,
        activeBlockId: 'B1',
      })

      render(
        <EditableBlock blockId="B1" content="original" isFocused rovingEditor={roving as never} />,
      )

      const wrapper = getBlockEditorWrapper()
      fireEvent.blur(wrapper as Element)

      expect(mockShouldSplitOnBlur).toHaveBeenCalledWith(codeBlock, 'existing content')
      expect(mockEdit).toHaveBeenCalledWith('B1', codeBlock, { baseText: 'existing content' })
      expect(mockSplitBlock).not.toHaveBeenCalled()
    })

    it('splits multi-paragraph content on blur', () => {
      // Two paragraphs separated by a blank line — shouldSplitOnBlur returns true.
      const multiParagraph = 'paragraph one\n\nparagraph two'
      mockShouldSplitOnBlur.mockReturnValue(true)

      const mockUnmount = vi.fn(() => multiParagraph)
      const roving = makeRovingEditor({
        unmount: mockUnmount,
        activeBlockId: 'B1',
      })

      render(
        <EditableBlock blockId="B1" content="original" isFocused rovingEditor={roving as never} />,
      )

      const wrapper = getBlockEditorWrapper()
      fireEvent.blur(wrapper as Element)

      // The mount-time baseline is read BEFORE unmount() resets it.
      expect(mockShouldSplitOnBlur).toHaveBeenCalledWith(multiParagraph, 'existing content')
      expect(mockSplitBlock).toHaveBeenCalledWith('B1', multiParagraph, {
        baseText: 'existing content',
      })
      expect(mockEdit).not.toHaveBeenCalled()
    })

    it('keeps the block in edit mode through the unmount StrictMode checks with', () => {
      const roving = makeRovingEditor({ activeBlockId: 'B1' })
      rtlRender(
        <StrictMode>
          <EditorSurfaceContext.Provider value={FocusedSurface}>
            <EditableBlock blockId="B1" content="text" isFocused rovingEditor={roving as never} />
          </EditorSurfaceContext.Provider>
        </StrictMode>,
      )

      expect(mockSetFocused).not.toHaveBeenCalled()
      fireEvent.blur(screen.getByRole('textbox', { name: 'editor' }))
      expect(mockSetFocused).toHaveBeenCalledExactlyOnceWith(null)
    })
  })

  // ── Accessibility ────────────────────────────────────────────────────

  describe('a11y', () => {
    it('passes axe audit when unfocused (StaticBlock)', async () => {
      const { container } = render(
        <EditableBlock
          blockId="B1"
          content="Hello"
          isFocused={false}
          rovingEditor={makeRovingEditor() as never}
        />,
      )
      expect(await axe(container)).toHaveNoViolations()
    })

    it('passes axe audit when focused (EditorContent)', async () => {
      const { container } = render(
        <EditableBlock
          blockId="B1"
          content="Hello"
          isFocused
          rovingEditor={makeRovingEditor() as never}
        />,
      )
      expect(await axe(container)).toHaveNoViolations()
    })
  })

  // ── Blur guard for popovers ───────────────────────────────────────

  describe('blur guard', () => {
    it('does not unmount when a visible Radix popover is open in the DOM', () => {
      const mockUnmount = vi.fn(() => 'changed')
      const roving = makeRovingEditor({ activeBlockId: 'B1', unmount: mockUnmount })

      render(
        <EditableBlock blockId="B1" content="Hello" isFocused rovingEditor={roving as never} />,
      )

      // Simulate a Radix popover being open AND visible in the DOM
      const portal = document.createElement('div')
      portal.setAttribute('data-editor-portal', '')
      ;(portal as unknown as { checkVisibility: () => boolean }).checkVisibility = () => true
      document.body.append(portal)

      const editorWrapper = getBlockEditorWrapper()
      fireEvent.blur(editorWrapper, { relatedTarget: null })

      expect(mockUnmount).not.toHaveBeenCalled()

      document.body.removeChild(portal)
    })

    it('unmounts and saves when portal elements exist in DOM but are hidden', () => {
      const mockUnmount = vi.fn(() => 'changed')
      const roving = makeRovingEditor({ activeBlockId: 'B1', unmount: mockUnmount })

      render(
        <EditableBlock blockId="B1" content="Hello" isFocused rovingEditor={roving as never} />,
      )

      // Simulate a Radix popover that is in the DOM but hidden
      const portal = document.createElement('div')
      portal.setAttribute('data-editor-portal', '')
      ;(portal as unknown as { checkVisibility: () => boolean }).checkVisibility = () => false
      document.body.append(portal)

      const editorWrapper = getBlockEditorWrapper()
      fireEvent.blur(editorWrapper, { relatedTarget: null })

      // Should unmount because the portal is not visible
      expect(mockUnmount).toHaveBeenCalledOnce()
      expect(mockEdit).toHaveBeenCalledWith('B1', 'changed', { baseText: 'existing content' })
      expect(mockSetFocused).toHaveBeenCalledWith(null)

      document.body.removeChild(portal)
    })

    it('unmounts and saves when the only visible overlay is the view formatting toolbar', () => {
      const mockUnmount = vi.fn(() => 'changed')
      const roving = makeRovingEditor({ activeBlockId: 'B1', unmount: mockUnmount })

      render(
        <EditableBlock blockId="B1" content="Hello" isFocused rovingEditor={roving as never} />,
      )

      // The view's bar shows outside the block for as long as it is edited.
      const slot = document.createElement('div')
      slot.setAttribute('data-view-toolbar', '')
      const bar = document.createElement('div')
      bar.setAttribute('data-editor-portal', '')
      ;(bar as unknown as { checkVisibility: () => boolean }).checkVisibility = () => true
      slot.append(bar)
      document.body.append(slot)

      fireEvent.blur(getBlockEditorWrapper(), { relatedTarget: null })

      expect(mockUnmount).toHaveBeenCalledOnce()
      expect(mockEdit).toHaveBeenCalledWith('B1', 'changed', { baseText: 'existing content' })
      expect(mockSetFocused).toHaveBeenCalledWith(null)

      document.body.removeChild(slot)
    })

    it('does not unmount when relatedTarget is inside a Radix popover', () => {
      const mockUnmount = vi.fn(() => 'changed')
      const roving = makeRovingEditor({ activeBlockId: 'B1', unmount: mockUnmount })

      render(
        <EditableBlock blockId="B1" content="Hello" isFocused rovingEditor={roving as never} />,
      )

      // Simulate relatedTarget being inside a Radix popover
      const portal = document.createElement('div')
      portal.setAttribute('data-editor-portal', '')
      const input = document.createElement('input')
      portal.append(input)
      document.body.append(portal)

      const editorWrapper = getBlockEditorWrapper()
      fireEvent.blur(editorWrapper, { relatedTarget: input })

      expect(mockUnmount).not.toHaveBeenCalled()

      document.body.removeChild(portal)
    })
  })

  // ── #40: scrollIntoView on editor focus ──────────────────────────────

  describe('scrollIntoView on focus', () => {
    it('calls scrollIntoView with block: nearest when focused', async () => {
      const scrollIntoViewMock = vi.fn()

      render(
        <EditableBlock
          blockId="B1"
          content="Hello"
          isFocused
          rovingEditor={makeRovingEditor() as never}
        />,
      )

      const wrapper = getBlockEditorWrapper()
      wrapper.scrollIntoView = scrollIntoViewMock

      // The useEffect with requestAnimationFrame fires after render.
      // Flush the rAF callback.
      await vi.waitFor(() => {
        expect(scrollIntoViewMock).toHaveBeenCalledWith({ block: 'nearest' })
      })
    })

    it('does not call scrollIntoView when not focused', () => {
      // Mock scrollIntoView on HTMLElement prototype for unfocused case
      const scrollIntoViewMock = vi
        .spyOn(HTMLElement.prototype, 'scrollIntoView')
        .mockImplementation(() => {})

      render(
        <EditableBlock
          blockId="B1"
          content="Hello"
          isFocused={false}
          rovingEditor={makeRovingEditor() as never}
        />,
      )

      // StaticBlock renders instead — no section wrapper, no scrollIntoView
      expect(scrollIntoViewMock).not.toHaveBeenCalled()

      scrollIntoViewMock.mockRestore()
    })
  })

  // ── #46: editor wrapper id and toolbar blockId ───────────────────────

  describe('aria-controls linking', () => {
    it('applies id="editor-{blockId}" on the editor wrapper section', () => {
      render(
        <EditableBlock
          blockId="B1"
          content="Hello"
          isFocused
          rovingEditor={makeRovingEditor() as never}
        />,
      )

      // Look the wrapper up by its stable test id, then assert the id attribute
      // (the aria-controls target) and that it is a <section>.
      const wrapper = getBlockEditorWrapper()
      expect(wrapper).toHaveAttribute('id', 'editor-B1')
      expect(wrapper.tagName).toBe('SECTION')
    })

    it('passes blockId to FormattingToolbar', () => {
      render(
        <EditableBlock
          blockId="B1"
          content="Hello"
          isFocused
          rovingEditor={makeRovingEditor() as never}
        />,
      )

      const toolbar = screen.getByTestId('formatting-toolbar')
      expect(toolbar).toHaveAttribute('data-block-id', 'B1')
    })
  })

  // ── EDITOR_PORTAL_SELECTOR constant ─────────────────

  describe('EDITOR_PORTAL_SELECTOR', () => {
    it('is exported as the single canonical attribute selector', () => {
      expect(EDITOR_PORTAL_SELECTOR).toBe('[data-editor-portal]')
    })

    it('handleBlur does not unmount when relatedTarget is inside a suggestion popup', () => {
      const mockUnmount = vi.fn(() => 'changed')
      const roving = makeRovingEditor({ activeBlockId: 'B1', unmount: mockUnmount })

      render(
        <EditableBlock blockId="B1" content="Hello" isFocused rovingEditor={roving as never} />,
      )

      // Simulate relatedTarget being inside a suggestion popup
      const popup = document.createElement('div')
      popup.classList.add('suggestion-popup')
      popup.setAttribute('data-editor-portal', '')
      const btn = document.createElement('button')
      popup.append(btn)
      document.body.append(popup)

      const editorWrapper = getBlockEditorWrapper()
      fireEvent.blur(editorWrapper, { relatedTarget: btn })

      expect(mockUnmount).not.toHaveBeenCalled()

      document.body.removeChild(popup)
    })
  })

  // ── Auto-mount flushes previous editor ──────────────────────

  describe('auto-mount flush', () => {
    it('unmounts and saves previous block on external focus change', () => {
      const mockMount = vi.fn()
      const mockUnmount = vi.fn(() => 'unsaved changes')
      const roving = makeRovingEditor({
        mount: mockMount,
        unmount: mockUnmount,
        activeBlockId: 'OLD_BLOCK',
      })

      // Start unfocused, then re-render with isFocused=true
      const { rerender } = render(
        <EditableBlock
          blockId="B1"
          content="New block"
          isFocused={false}
          rovingEditor={roving as never}
        />,
      )

      rerender(
        <EditableBlock blockId="B1" content="New block" isFocused rovingEditor={roving as never} />,
      )

      // Auto-mount effect should unmount old block and save changes
      expect(mockUnmount).toHaveBeenCalledOnce()
      expect(mockEdit).toHaveBeenCalledWith('OLD_BLOCK', 'unsaved changes', {
        baseText: 'existing content',
      })
      expect(mockMount).toHaveBeenCalledWith('B1', 'New block')
    })

    // #770 gap 1 — a programmatic focus move (auto-mount path) does NOT go
    // through useEditorBlur's discardDraft(), so the previous block's
    // debounced `block_drafts` row would survive to the next boot and be
    // replayed by flush_all_drafts as an edit_block op (possibly clobbering
    // newer content). persistUnmount must delete the previous block's draft
    // row so nothing is flushable at boot.
    it('deletes the previous block draft row on a programmatic focus move (gap 1)', async () => {
      const mockMount = vi.fn()
      const mockUnmount = vi.fn(() => 'unsaved changes')
      const roving = makeRovingEditor({
        mount: mockMount,
        unmount: mockUnmount,
        activeBlockId: 'OLD_BLOCK',
      })

      const { rerender } = render(
        <EditableBlock blockId="B1" content="x" isFocused={false} rovingEditor={roving as never} />,
      )
      rerender(<EditableBlock blockId="B1" content="x" isFocused rovingEditor={roving as never} />)

      expect(mockEdit).toHaveBeenCalledWith('OLD_BLOCK', 'unsaved changes', {
        baseText: 'existing content',
      })
      // The orphan draft row for the block we moved AWAY from is dropped
      // only AFTER the appended edit op commits (deferred behind the outcome
      // promise), not concurrently with the in-flight IPC.
      await act(async () => {
        await Promise.resolve()
      })
      expect(mockDeleteDraft).toHaveBeenCalledWith('OLD_BLOCK')
    })

    // Gap 1 corner: even when the previous content is unchanged (unmount
    // returns null) a >2 s pause may have persisted a draft row, so the
    // delete must still fire.
    it('deletes the previous block draft row even when content is unchanged (gap 1)', async () => {
      const mockMount = vi.fn()
      const mockUnmount = vi.fn(() => null)
      const roving = makeRovingEditor({
        mount: mockMount,
        unmount: mockUnmount,
        activeBlockId: 'OLD_BLOCK',
      })

      const { rerender } = render(
        <EditableBlock blockId="B1" content="" isFocused={false} rovingEditor={roving as never} />,
      )
      rerender(<EditableBlock blockId="B1" content="" isFocused rovingEditor={roving as never} />)

      expect(mockEdit).not.toHaveBeenCalled()
      await waitFor(() => {
        expect(mockDeleteDraft).toHaveBeenCalledWith('OLD_BLOCK')
      })
    })

    // The programmatic-handoff path must gate the previous block's
    // draft delete on the appended edit op committing, exactly like the blur
    // path (useEditorBlur Step 5 → discardDraftFor). When the edit IPC fails
    // and the store rolls back, KEEP the row — it is the last surviving copy
    // of the typed text for boot-time flush_all_drafts recovery. Pre-fix the
    // delete fired unconditionally, destroying both copies on a failed save.
    it('KEEPS the previous block draft row when the handoff edit RESOLVES false (gap 1, #2409)', async () => {
      mockEdit.mockResolvedValueOnce(false)
      const mockMount = vi.fn()
      const mockUnmount = vi.fn(() => 'unsaved changes')
      const roving = makeRovingEditor({
        mount: mockMount,
        unmount: mockUnmount,
        activeBlockId: 'OLD_BLOCK',
      })

      const { rerender } = render(
        <EditableBlock blockId="B1" content="x" isFocused={false} rovingEditor={roving as never} />,
      )
      rerender(<EditableBlock blockId="B1" content="x" isFocused rovingEditor={roving as never} />)

      expect(mockEdit).toHaveBeenCalledWith('OLD_BLOCK', 'unsaved changes', {
        baseText: 'existing content',
      })
      await act(async () => {
        await Promise.resolve()
      })
      // Failed save → the draft row survives (do NOT delete).
      expect(mockDeleteDraft).not.toHaveBeenCalled()
    })

    it('deletes the previous block draft row when the handoff edit RESOLVES non-false (gap 1, #2409)', async () => {
      mockEdit.mockResolvedValueOnce(true)
      const mockMount = vi.fn()
      const mockUnmount = vi.fn(() => 'unsaved changes')
      const roving = makeRovingEditor({
        mount: mockMount,
        unmount: mockUnmount,
        activeBlockId: 'OLD_BLOCK',
      })

      const { rerender } = render(
        <EditableBlock blockId="B1" content="x" isFocused={false} rovingEditor={roving as never} />,
      )
      rerender(<EditableBlock blockId="B1" content="x" isFocused rovingEditor={roving as never} />)

      expect(mockEdit).toHaveBeenCalledWith('OLD_BLOCK', 'unsaved changes', {
        baseText: 'existing content',
      })
      await act(async () => {
        await Promise.resolve()
      })
      // Successful save → the stale row is safe to drop.
      expect(mockDeleteDraft).toHaveBeenCalledWith('OLD_BLOCK')
    })

    // The split branch of the handoff path is gated the same way: a
    // failed split-on-blur (splitBlock resolves false) keeps the row holding
    // the only copy of the unsplit markdown.
    it('KEEPS the previous block draft row when the handoff splitBlock RESOLVES false (gap 1, #2409)', async () => {
      mockSplitBlock.mockResolvedValueOnce(false)
      const mockMount = vi.fn()
      const mockUnmount = vi.fn(() => 'line1\nline2')
      const roving = makeRovingEditor({
        mount: mockMount,
        unmount: mockUnmount,
        activeBlockId: 'OLD_BLOCK',
      })

      const { rerender } = render(
        <EditableBlock blockId="B1" content="" isFocused={false} rovingEditor={roving as never} />,
      )
      rerender(<EditableBlock blockId="B1" content="" isFocused rovingEditor={roving as never} />)

      expect(mockSplitBlock).toHaveBeenCalledWith('OLD_BLOCK', 'line1\nline2', {
        baseText: 'existing content',
      })
      await act(async () => {
        await Promise.resolve()
      })
      expect(mockDeleteDraft).not.toHaveBeenCalled()
    })

    it('calls splitBlock when previous block content has newlines', () => {
      const mockMount = vi.fn()
      const mockUnmount = vi.fn(() => 'line1\nline2')
      const roving = makeRovingEditor({
        mount: mockMount,
        unmount: mockUnmount,
        activeBlockId: 'OLD_BLOCK',
      })

      const { rerender } = render(
        <EditableBlock blockId="B1" content="" isFocused={false} rovingEditor={roving as never} />,
      )

      rerender(<EditableBlock blockId="B1" content="" isFocused rovingEditor={roving as never} />)

      expect(mockSplitBlock).toHaveBeenCalledWith('OLD_BLOCK', 'line1\nline2', {
        baseText: 'existing content',
      })
      expect(mockEdit).not.toHaveBeenCalled()
    })

    it('does not unmount when no previous active block', () => {
      const mockMount = vi.fn()
      const mockUnmount = vi.fn()
      const roving = makeRovingEditor({
        mount: mockMount,
        unmount: mockUnmount,
        activeBlockId: null,
      })

      const { rerender } = render(
        <EditableBlock
          blockId="B1"
          content="text"
          isFocused={false}
          rovingEditor={roving as never}
        />,
      )

      rerender(
        <EditableBlock blockId="B1" content="text" isFocused rovingEditor={roving as never} />,
      )

      expect(mockUnmount).not.toHaveBeenCalled()
      expect(mockMount).toHaveBeenCalledWith('B1', 'text')
    })

    it('does not unmount when previous content is unchanged (unmount returns null)', () => {
      const mockMount = vi.fn()
      const mockUnmount = vi.fn(() => null)
      const roving = makeRovingEditor({
        mount: mockMount,
        unmount: mockUnmount,
        activeBlockId: 'OLD_BLOCK',
      })

      const { rerender } = render(
        <EditableBlock blockId="B1" content="" isFocused={false} rovingEditor={roving as never} />,
      )

      rerender(<EditableBlock blockId="B1" content="" isFocused rovingEditor={roving as never} />)

      expect(mockUnmount).toHaveBeenCalledOnce()
      expect(mockEdit).not.toHaveBeenCalled()
      expect(mockSplitBlock).not.toHaveBeenCalled()
      expect(mockMount).toHaveBeenCalledWith('B1', '')
    })

    it('auto-mount uses shouldSplitOnBlur, not naive newline check', () => {
      // A code block has internal newlines but shouldSplitOnBlur returns false —
      // the auto-mount persist should call edit(), not splitBlock().
      const codeBlock = '```\nline1\nline2\n```'
      mockShouldSplitOnBlur.mockReturnValue(false)

      const mockMount = vi.fn()
      const mockUnmount = vi.fn(() => codeBlock)
      const roving = makeRovingEditor({
        mount: mockMount,
        unmount: mockUnmount,
        activeBlockId: 'OLD_BLOCK',
      })

      const { rerender } = render(
        <EditableBlock blockId="B1" content="" isFocused={false} rovingEditor={roving as never} />,
      )

      rerender(<EditableBlock blockId="B1" content="" isFocused rovingEditor={roving as never} />)

      expect(mockShouldSplitOnBlur).toHaveBeenCalledWith(codeBlock, 'existing content')
      expect(mockEdit).toHaveBeenCalledWith('OLD_BLOCK', codeBlock, {
        baseText: 'existing content',
      })
      expect(mockSplitBlock).not.toHaveBeenCalled()
    })
  })

  // ── #3278: checkbox marker folds through the programmatic-unmount path ──
  //
  // Before the unmount/blur-flush consolidation, ONLY `useBlockFlush`
  // (imperative flush) folded a leading GFM task marker into `todo_state`.
  // `persistUnmount` (this auto-mount / handleFocus path) saved the marker
  // verbatim instead. These tests pin that a programmatic focus move now
  // folds the marker exactly like the imperative flush does (`runUnmountFlush`,
  // shared with `useBlockFlush` / `useEditorBlur`).

  describe('#3278 — checkbox marker folds on the programmatic-unmount path', () => {
    beforeEach(() => {
      mockSetTodoState.mockResolvedValue({ status: 'ok', data: { todo_state: 'TODO' } })
      _mockPageStore.blocks = [{ id: 'OLD_BLOCK', todo_state: null }]
    })

    it('SUCCESS: strips the marker and sets todo_state via the auto-mount handoff', async () => {
      const mockMount = vi.fn()
      const mockUnmount = vi.fn(() => '- [ ] task')
      const roving = makeRovingEditor({
        mount: mockMount,
        unmount: mockUnmount,
        activeBlockId: 'OLD_BLOCK',
      })

      const { rerender } = render(
        <EditableBlock blockId="B1" content="" isFocused={false} rovingEditor={roving as never} />,
      )
      rerender(<EditableBlock blockId="B1" content="" isFocused rovingEditor={roving as never} />)

      await act(async () => {
        await Promise.resolve()
        await Promise.resolve()
        await Promise.resolve()
      })

      expect(mockSetTodoState).toHaveBeenCalledExactlyOnceWith('OLD_BLOCK', 'TODO', false)
      // The marker is stripped: edit() persists the cleaned content, NOT the
      // raw `- [ ] task` string an unfolded handoff would have saved.
      expect(mockEdit).toHaveBeenCalledWith('OLD_BLOCK', 'task', { baseText: 'existing content' })
      expect(_mockPageStore.blocks[0]?.todo_state).toBe('TODO')
      expect(mockMount).toHaveBeenCalledWith('B1', '')
    })

    it('FAILURE: keeps the marker literal and writes no optimistic todo_state', async () => {
      mockSetTodoState.mockRejectedValueOnce(new Error('IPC down'))
      const mockMount = vi.fn()
      const mockUnmount = vi.fn(() => '- [ ] task')
      const roving = makeRovingEditor({
        mount: mockMount,
        unmount: mockUnmount,
        activeBlockId: 'OLD_BLOCK',
      })

      const { rerender } = render(
        <EditableBlock blockId="B1" content="" isFocused={false} rovingEditor={roving as never} />,
      )
      rerender(<EditableBlock blockId="B1" content="" isFocused rovingEditor={roving as never} />)

      await act(async () => {
        await Promise.resolve()
        await Promise.resolve()
        await Promise.resolve()
      })

      expect(mockToastError).toHaveBeenCalledWith('Failed to set task state')
      expect(mockEdit).toHaveBeenCalledWith('OLD_BLOCK', '- [ ] task', { baseText: 'task' })
      expect(_mockPageStore.blocks[0]?.todo_state).toBeNull()
    })
  })

  // ── #581: Save content on blur for newly created blocks ───────────

  describe('new block blur save', () => {
    it('saves new block content on blur even when visible popup is in DOM', () => {
      const mockGetMarkdown = vi.fn(() => 'typed text')
      const mockUnmount = vi.fn(() => null)
      const roving = makeRovingEditor({
        activeBlockId: 'B1',
        unmount: mockUnmount,
        getMarkdown: mockGetMarkdown,
        originalMarkdown: '',
      })

      render(<EditableBlock blockId="B1" content="" isFocused rovingEditor={roving as never} />)

      // Simulate a visible suggestion popup being open in the DOM
      const popup = document.createElement('div')
      popup.classList.add('suggestion-popup')
      popup.setAttribute('data-editor-portal', '')
      ;(popup as unknown as { checkVisibility: () => boolean }).checkVisibility = () => true
      document.body.append(popup)

      const editorWrapper = getBlockEditorWrapper()
      fireEvent.blur(editorWrapper, { relatedTarget: null })

      // Content should be saved even though popup causes early return
      expect(mockGetMarkdown).toHaveBeenCalled()
      expect(mockEdit).toHaveBeenCalledWith('B1', 'typed text', { baseText: '' })
      // Editor stays mounted (popup guard still triggers early return)
      expect(mockUnmount).not.toHaveBeenCalled()

      document.body.removeChild(popup)
    })

    it('does not double-save when blur handler runs normally for new blocks', () => {
      const mockGetMarkdown = vi.fn(() => 'typed text')
      const mockUnmount = vi.fn(() => 'typed text')
      const roving = makeRovingEditor({
        activeBlockId: 'B1',
        unmount: mockUnmount,
        getMarkdown: mockGetMarkdown,
        originalMarkdown: '',
      })

      render(<EditableBlock blockId="B1" content="" isFocused rovingEditor={roving as never} />)

      // No popup in DOM — blur runs fully (early save + unmount save)
      const editorWrapper = getBlockEditorWrapper()
      fireEvent.blur(editorWrapper, { relatedTarget: null })

      // Early save fires once (from the new-block guard)
      // Then unmount fires and saves again — both calls go to edit()
      expect(mockEdit).toHaveBeenCalledWith('B1', 'typed text', { baseText: '' })
      expect(mockUnmount).toHaveBeenCalledOnce()
      expect(mockSetFocused).toHaveBeenCalledWith(null)
    })

    it('does not early-save when block had existing content', () => {
      const mockGetMarkdown = vi.fn(() => 'updated')
      const mockUnmount = vi.fn(() => 'updated')
      const roving = makeRovingEditor({
        activeBlockId: 'B1',
        unmount: mockUnmount,
        getMarkdown: mockGetMarkdown,
        originalMarkdown: 'original',
      })

      render(
        <EditableBlock blockId="B1" content="original" isFocused rovingEditor={roving as never} />,
      )

      // Visible popup in the DOM — should early return WITHOUT saving
      const popup = document.createElement('div')
      popup.classList.add('suggestion-popup')
      popup.setAttribute('data-editor-portal', '')
      ;(popup as unknown as { checkVisibility: () => boolean }).checkVisibility = () => true
      document.body.append(popup)

      const editorWrapper = getBlockEditorWrapper()
      fireEvent.blur(editorWrapper, { relatedTarget: null })

      // originalMarkdown is not empty, so the early-save guard should NOT fire
      expect(mockGetMarkdown).not.toHaveBeenCalled()
      expect(mockEdit).not.toHaveBeenCalled()
      expect(mockUnmount).not.toHaveBeenCalled()

      document.body.removeChild(popup)
    })

    it('does not early-save when getMarkdown returns empty string', () => {
      const mockGetMarkdown = vi.fn(() => '')
      const mockUnmount = vi.fn(() => null)
      const roving = makeRovingEditor({
        activeBlockId: 'B1',
        unmount: mockUnmount,
        getMarkdown: mockGetMarkdown,
        originalMarkdown: '',
      })

      render(<EditableBlock blockId="B1" content="" isFocused rovingEditor={roving as never} />)

      // Visible popup in DOM — triggers early return
      const popup = document.createElement('div')
      popup.classList.add('suggestion-popup')
      popup.setAttribute('data-editor-portal', '')
      ;(popup as unknown as { checkVisibility: () => boolean }).checkVisibility = () => true
      document.body.append(popup)

      const editorWrapper = getBlockEditorWrapper()
      fireEvent.blur(editorWrapper, { relatedTarget: null })

      // getMarkdown returned empty string — nothing to save
      expect(mockGetMarkdown).toHaveBeenCalled()
      expect(mockEdit).not.toHaveBeenCalled()

      document.body.removeChild(popup)
    })
  })

  // ── flushSync ensures store renders before unmount ─────

  describe('flushSync on blur', () => {
    it('calls edit() before setFocused(null) on blur so StaticBlock sees updated content', () => {
      const callOrder: string[] = []
      mockEdit.mockImplementation(() => {
        callOrder.push('edit')
      })
      mockSetFocused.mockImplementation(() => {
        callOrder.push('setFocused')
      })

      const mockUnmount = vi.fn(() => 'updated text')
      const roving = makeRovingEditor({
        unmount: mockUnmount,
        activeBlockId: 'B1',
      })

      render(
        <EditableBlock
          blockId="B1"
          content="original text"
          isFocused
          rovingEditor={roving as never}
        />,
      )

      const wrapper = getBlockEditorWrapper()
      fireEvent.blur(wrapper as Element)

      expect(mockEdit).toHaveBeenCalledWith('B1', 'updated text', { baseText: 'existing content' })
      expect(mockSetFocused).toHaveBeenCalledWith(null)
      // edit must be called before setFocused so the store is updated
      // before React transitions to the StaticBlock
      expect(callOrder).toEqual(['edit', 'setFocused'])
    })

    it('calls splitBlock() before setFocused(null) when content has newlines', () => {
      const callOrder: string[] = []
      mockSplitBlock.mockImplementation(() => {
        callOrder.push('splitBlock')
      })
      mockSetFocused.mockImplementation(() => {
        callOrder.push('setFocused')
      })

      const mockUnmount = vi.fn(() => 'line1\nline2')
      const roving = makeRovingEditor({
        unmount: mockUnmount,
        activeBlockId: 'B1',
      })

      render(
        <EditableBlock blockId="B1" content="original" isFocused rovingEditor={roving as never} />,
      )

      const wrapper = getBlockEditorWrapper()
      fireEvent.blur(wrapper as Element)

      expect(mockSplitBlock).toHaveBeenCalledWith('B1', 'line1\nline2', {
        baseText: 'existing content',
      })
      expect(mockSetFocused).toHaveBeenCalledWith(null)
      expect(callOrder).toEqual(['splitBlock', 'setFocused'])
    })

    it('content is preserved after blur (not stale/empty)', () => {
      // Simulate: block has content, user arrows away, blur fires.
      // After blur, edit() must have been called so the store has the latest text.
      const mockUnmount = vi.fn(() => 'ArrowRight content')
      const roving = makeRovingEditor({
        unmount: mockUnmount,
        activeBlockId: 'B1',
      })

      render(
        <EditableBlock
          blockId="B1"
          content="ArrowRight content"
          isFocused
          rovingEditor={roving as never}
        />,
      )

      const wrapper = getBlockEditorWrapper()
      fireEvent.blur(wrapper as Element)

      // The store update must happen (not be skipped or deferred)
      expect(mockEdit).toHaveBeenCalledWith('B1', 'ArrowRight content', {
        baseText: 'existing content',
      })
      expect(mockSetFocused).toHaveBeenCalledWith(null)
    })
  })

  // ── Error paths ──────────────────────────────────────────────────────

  describe('error paths', () => {
    /**
     * Store methods (edit, splitBlock) are called fire-and-forget in the
     * component. In production the store catches internally, but if a
     * rejected promise escapes, the blur / focus sequence must still
     * complete. We suppress unhandled rejections in these tests so they
     * don't pollute the test runner output.
     */
    let rejectHandler: ((e: PromiseRejectionEvent) => void) | null = null

    afterEach(() => {
      if (rejectHandler) {
        window.removeEventListener('unhandledrejection', rejectHandler)
        rejectHandler = null
      }
    })

    function suppressUnhandledRejections() {
      rejectHandler = (e: PromiseRejectionEvent) => e.preventDefault()
      window.addEventListener('unhandledrejection', rejectHandler)
    }

    // ── Store method rejections ──────────────────────────────────────

    it('continues blur sequence when edit() rejects but KEEPS the draft (failed save must not lose both copies)', async () => {
      suppressUnhandledRejections()
      mockEdit.mockRejectedValueOnce(new Error('backend error'))

      const mockUnmount = vi.fn(() => 'updated text')
      const roving = makeRovingEditor({
        unmount: mockUnmount,
        activeBlockId: 'B1',
      })

      render(
        <EditableBlock
          blockId="B1"
          content="original text"
          isFocused
          rovingEditor={roving as never}
        />,
      )

      const wrapper = getBlockEditorWrapper()
      fireEvent.blur(wrapper as Element)

      // edit was called (and will reject), and blur still completes...
      expect(mockEdit).toHaveBeenCalledWith('B1', 'updated text', { baseText: 'existing content' })
      expect(mockSetFocused).toHaveBeenCalledWith(null)
      // ...but the crash-recovery draft is only discarded AFTER a
      // successful save — a failed save keeps it so the typed text
      // survives (the pre-fix behavior deleted it concurrently, losing
      // both copies).
      await act(async () => {
        await Promise.resolve()
      })
      expect(mockDeleteDraft).not.toHaveBeenCalled()
    })

    it('keeps the draft when splitBlock RESOLVES false (failed split-on-blur, #2451 review)', async () => {
      // The real store contract: splitBlock resolves false when any of the
      // split's writes failed — it never rejects. Pre-fix it resolved void,
      // which slipped past discardDraft's `ok === false` gate and deleted
      // the draft row holding the only surviving copy of the unsplit text.
      mockSplitBlock.mockResolvedValueOnce(false)

      const mockUnmount = vi.fn(() => 'line1\nline2')
      const roving = makeRovingEditor({
        unmount: mockUnmount,
        activeBlockId: 'B1',
      })

      render(
        <EditableBlock blockId="B1" content="original" isFocused rovingEditor={roving as never} />,
      )

      const wrapper = getBlockEditorWrapper()
      fireEvent.blur(wrapper as Element)

      expect(mockSplitBlock).toHaveBeenCalledWith('B1', 'line1\nline2', {
        baseText: 'existing content',
      })
      expect(mockSetFocused).toHaveBeenCalledWith(null)
      await act(async () => {
        await Promise.resolve()
      })
      expect(mockDeleteDraft).not.toHaveBeenCalled()
    })

    it('continues blur sequence when splitBlock() rejects but KEEPS the draft', async () => {
      suppressUnhandledRejections()
      mockSplitBlock.mockRejectedValueOnce(new Error('split failed'))

      const mockUnmount = vi.fn(() => 'line1\nline2')
      const roving = makeRovingEditor({
        unmount: mockUnmount,
        activeBlockId: 'B1',
      })

      render(
        <EditableBlock blockId="B1" content="original" isFocused rovingEditor={roving as never} />,
      )

      const wrapper = getBlockEditorWrapper()
      fireEvent.blur(wrapper as Element)

      expect(mockSplitBlock).toHaveBeenCalledWith('B1', 'line1\nline2', {
        baseText: 'existing content',
      })
      expect(mockSetFocused).toHaveBeenCalledWith(null)
      await act(async () => {
        await Promise.resolve()
      })
      expect(mockDeleteDraft).not.toHaveBeenCalled()
    })

    it('continues focus transition when edit() rejects for previous block', async () => {
      suppressUnhandledRejections()
      mockEdit.mockRejectedValueOnce(new Error('save failed'))

      const mockMount = vi.fn()
      const mockUnmount = vi.fn(() => 'unsaved changes')
      const roving = makeRovingEditor({
        mount: mockMount,
        unmount: mockUnmount,
        activeBlockId: 'PREV_BLOCK',
      })

      render(
        <EditableBlock
          blockId="B2"
          content="New block"
          isFocused={false}
          rovingEditor={roving as never}
        />,
      )

      await userEvent.click(screen.getByTestId('static-block-B2'))

      // edit was called for previous block (and rejects)
      expect(mockEdit).toHaveBeenCalledWith('PREV_BLOCK', 'unsaved changes', {
        baseText: 'existing content',
      })
      // Focus transition still completes
      expect(mockSetFocused).toHaveBeenCalledWith('B2')
      expect(mockMount).toHaveBeenCalledWith('B2', 'New block')
    })

    it('continues auto-mount when splitBlock() rejects for previous block', () => {
      suppressUnhandledRejections()
      mockSplitBlock.mockRejectedValueOnce(new Error('split failed'))

      const mockMount = vi.fn()
      const mockUnmount = vi.fn(() => 'line1\nline2')
      const roving = makeRovingEditor({
        mount: mockMount,
        unmount: mockUnmount,
        activeBlockId: 'OLD_BLOCK',
      })

      const { rerender } = render(
        <EditableBlock blockId="B1" content="" isFocused={false} rovingEditor={roving as never} />,
      )

      rerender(<EditableBlock blockId="B1" content="" isFocused rovingEditor={roving as never} />)

      // splitBlock was called for old block (and rejects)
      expect(mockSplitBlock).toHaveBeenCalledWith('OLD_BLOCK', 'line1\nline2', {
        baseText: 'existing content',
      })
      // Auto-mount still completes
      expect(mockMount).toHaveBeenCalledWith('B1', '')
    })

    // ── Draft operation rejections (caught by useDraftAutosave .catch) ─

    it('handles saveDraft rejection gracefully during editing', async () => {
      vi.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
      })
      mockSaveDraft.mockRejectedValueOnce(new Error('IPC failure'))

      let onUpdate: (() => void) | null = null
      const roving = makeRovingEditor({
        activeBlockId: 'B1',
        // The draft is serialized on demand at fire time via getMarkdown.
        getMarkdown: vi.fn(() => 'typed content'),
        setOnUpdate: vi.fn((cb: (() => void) | null) => {
          onUpdate = cb
        }),
      })

      render(
        <EditableBlock blockId="B1" content="original" isFocused rovingEditor={roving as never} />,
      )

      // Fire an update SIGNAL so the draft debounce arms.
      await act(async () => {
        onUpdate?.()
      })

      // Advance past the 2s debounce — saveDraft fires and rejects
      await act(async () => {
        vi.advanceTimersByTime(2000)
      })

      // saveDraft was called — rejection caught by hook's .catch()
      expect(mockSaveDraft).toHaveBeenCalledWith('B1', 'typed content', 'existing content')

      vi.useRealTimers()
    })

    it('handles deleteDraft rejection gracefully on blur', async () => {
      mockDeleteDraft.mockRejectedValueOnce(new Error('IPC failure'))

      const mockUnmount = vi.fn(() => 'updated text')
      const roving = makeRovingEditor({
        unmount: mockUnmount,
        activeBlockId: 'B1',
      })

      render(
        <EditableBlock blockId="B1" content="original" isFocused rovingEditor={roving as never} />,
      )

      const wrapper = getBlockEditorWrapper()
      fireEvent.blur(wrapper as Element)

      // deleteDraft was called via discardDraft() — rejection caught by `dropDraft`
      await waitFor(() => {
        expect(mockDeleteDraft).toHaveBeenCalledWith('B1')
      })
      expect(mockSetFocused).toHaveBeenCalledWith(null)
    })

    it('handles flushDraft rejection gracefully on unmount', async () => {
      vi.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
      })
      mockFlushDraft.mockRejectedValueOnce(new Error('IPC failure'))

      let onUpdate: (() => void) | null = null
      const roving = makeRovingEditor({
        activeBlockId: 'B1',
        // Unmount cleanup serializes the live editor on demand.
        getMarkdown: vi.fn(() => 'unsaved'),
        setOnUpdate: vi.fn((cb: (() => void) | null) => {
          onUpdate = cb
        }),
      })

      const { unmount } = render(
        <EditableBlock blockId="B1" content="original" isFocused rovingEditor={roving as never} />,
      )

      // Fire an update SIGNAL so the draft debounce arms.
      await act(async () => {
        onUpdate?.()
      })

      // Unmount triggers cleanup — flushDraft fires and rejects.
      // The final flush is chained on the gap-2 saveDraft promise, so
      // it lands a couple of microtask turns after unmount.
      unmount()
      await act(async () => {
        await Promise.resolve()
        await Promise.resolve()
        await Promise.resolve()
      })

      expect(mockFlushDraft).toHaveBeenCalledWith('B1')

      vi.useRealTimers()
    })
  })

  // ── Draft autosave integration ──────────────────────────────

  describe('draft autosave', () => {
    beforeEach(() => {
      vi.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
      })
    })

    afterEach(() => {
      vi.useRealTimers()
    })

    it('calls saveDraft after 2s of editing', async () => {
      // Capture the update SIGNAL (no markdown arg); the draft is
      // serialized on demand from getMarkdown when the debounce fires.
      let onUpdate: (() => void) | null = null
      const roving = makeRovingEditor({
        activeBlockId: 'B1',
        getMarkdown: vi.fn(() => 'typed content'),
        setOnUpdate: vi.fn((cb: (() => void) | null) => {
          onUpdate = cb
        }),
      })

      render(
        <EditableBlock blockId="B1" content="original" isFocused rovingEditor={roving as never} />,
      )

      // Simulate a TipTap update firing.
      await act(async () => {
        onUpdate?.()
      })

      // Now advance 2s for the debounce in useDraftAutosave to fire
      await act(async () => {
        vi.advanceTimersByTime(2000)
      })

      // saveDraft should have been called with the edited content
      expect(mockSaveDraft).toHaveBeenCalledWith('B1', 'typed content', 'existing content')
    })

    it('saves the draft with no base while the page store has an edit of the block unanswered', async () => {
      let onUpdate: (() => void) | null = null
      const roving = makeRovingEditor({
        activeBlockId: 'B1',
        getMarkdown: vi.fn(() => 'typed content'),
        setOnUpdate: vi.fn((cb: (() => void) | null) => {
          onUpdate = cb
        }),
      })
      mockEditInFlight.mockImplementationOnce((id) => id === 'B1')
      render(
        <EditableBlock blockId="B1" content="original" isFocused rovingEditor={roving as never} />,
      )

      await act(async () => {
        onUpdate?.()
      })
      await act(async () => {
        vi.advanceTimersByTime(2000)
      })

      expect(mockSaveDraft).toHaveBeenCalledWith('B1', 'typed content', null)
    })

    it('calls deleteDraft on blur after successful save', async () => {
      const mockUnmount = vi.fn(() => 'updated text')
      const mockGetMarkdown = vi.fn(() => 'updated text')
      const roving = makeRovingEditor({
        unmount: mockUnmount,
        activeBlockId: 'B1',
        getMarkdown: mockGetMarkdown,
      })

      render(
        <EditableBlock
          blockId="B1"
          content="original text"
          isFocused
          rovingEditor={roving as never}
        />,
      )

      const wrapper = getBlockEditorWrapper()
      fireEvent.blur(wrapper as Element)

      // discardDraft calls deleteDraft internally, at its turn in the draft queue
      await act(async () => {
        await Promise.resolve()
      })
      expect(mockDeleteDraft).toHaveBeenCalledWith('B1')
    })

    it('flushes draft on unmount without blur', async () => {
      let onUpdate: (() => void) | null = null
      const roving = makeRovingEditor({
        activeBlockId: 'B1',
        getMarkdown: vi.fn(() => 'unsaved content'),
        setOnUpdate: vi.fn((cb: (() => void) | null) => {
          onUpdate = cb
        }),
      })

      const { unmount } = render(
        <EditableBlock blockId="B1" content="original" isFocused rovingEditor={roving as never} />,
      )

      // Fire an update SIGNAL so the draft debounce arms.
      await act(async () => {
        onUpdate?.()
      })

      // Unmount without blur — useDraftAutosave cleanup calls flushDraft.
      // The final flush is chained on the gap-2 saveDraft promise, so
      // it lands a couple of microtask turns after unmount.
      unmount()
      await act(async () => {
        await Promise.resolve()
        await Promise.resolve()
        await Promise.resolve()
      })

      expect(mockFlushDraft).toHaveBeenCalledWith('B1')
    })

    // ── #1015 (C1): focus-transition race must NOT disable autosave ────
    //
    // On a block→block focus switch React runs the markdown-change
    // subscription effect BEFORE the auto-mount effect, so at registration
    // time `rovingEditor.activeBlockId` still points at the OLD block. The
    // old guard (`activeBlockId !== blockId` early-return) therefore skipped
    // registration on the newly-focused block, silently disabling its draft
    // autosave. We model that exact moment by rendering a focused block whose
    // `activeBlockId` reports the previous block.
    it('registers the update callback even when activeBlockId still points at the old block (#1015)', async () => {
      let onUpdate: (() => void) | null = null
      const mockSetOnUpdate = vi.fn((cb: (() => void) | null) => {
        if (cb) onUpdate = cb
      })
      const roving = makeRovingEditor({
        // The destination block is focused, but the roving editor has not yet
        // re-mounted — activeBlockId is still the previously-focused block.
        activeBlockId: 'OLD_BLOCK',
        getMarkdown: vi.fn(() => 'typed on new block'),
        setOnUpdate: mockSetOnUpdate,
      })

      render(
        <EditableBlock
          blockId="NEW_BLOCK"
          content="original"
          isFocused
          rovingEditor={roving as never}
        />,
      )

      // Regression: with the old early-return guard this was never called.
      expect(mockSetOnUpdate).toHaveBeenCalled()
      expect(onUpdate).toBeTypeOf('function')

      // Once the editor actually mounts on the new block, edits autosave.
      roving.activeBlockId = 'NEW_BLOCK'
      await act(async () => {
        onUpdate?.()
      })
      await act(async () => {
        vi.advanceTimersByTime(2000)
      })
      expect(mockSaveDraft).toHaveBeenCalledWith(
        'NEW_BLOCK',
        'typed on new block',
        'existing content',
      )
    })

    // The identity check now lives inside the callback: an update signal that
    // arrives while activeBlockId still reports a different block must be
    // ignored, so it can't arm this block's autosave for another block's edits.
    it('ignores update signals while activeBlockId does not match the block (#1015)', async () => {
      let onUpdate: (() => void) | null = null
      const roving = makeRovingEditor({
        activeBlockId: 'OLD_BLOCK',
        getMarkdown: vi.fn(() => 'stale fire'),
        setOnUpdate: vi.fn((cb: (() => void) | null) => {
          if (cb) onUpdate = cb
        }),
      })

      render(
        <EditableBlock
          blockId="NEW_BLOCK"
          content="original"
          isFocused
          rovingEditor={roving as never}
        />,
      )

      // Signal fires before the mount swaps activeBlockId → must be dropped.
      await act(async () => {
        onUpdate?.()
      })
      await act(async () => {
        vi.advanceTimersByTime(2000)
      })
      expect(mockSaveDraft).not.toHaveBeenCalled()
    })
  })

  // ── #1489 / #2938: long single-line URL must not loop inside dispatch ────
  //
  // In a real browser, doing ANY React state write SYNCHRONOUSLY from the
  // editor's `update` event (emitted inside `EditorView.dispatch`) re-renders
  // the editor subtree within the same dispatch flush; that re-render writes
  // back into the contenteditable, which ProseMirror's DOMObserver re-reads as
  // a change and re-dispatches → "Maximum update depth exceeded". A long
  // single-line URL is the reliable trigger. #2938 removes the culprit entirely:
  // the update signal no longer serializes and no longer writes React state — it
  // ONLY (re)arms debounce timers via refs. jsdom has no DOMObserver, so this
  // test asserts the structural guarantee: N synchronous fires perform NO
  // serialize and NO per-fire save; the trailing debounce serializes the latest
  // value exactly once.
  describe('long-URL update loop (#1489 / #2938)', () => {
    it('the update signal never serializes or writes state per fire — no dispatch re-render loop', async () => {
      vi.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
      })
      try {
        let latest = ''
        // getMarkdown is the serialize proxy: if the signal path serialized per
        // keystroke, this would be called during the burst.
        const getMarkdown = vi.fn(() => latest)
        let onUpdate: (() => void) | null = null
        const roving = makeRovingEditor({
          activeBlockId: 'B1',
          getMarkdown,
          setOnUpdate: vi.fn((cb: (() => void) | null) => {
            onUpdate = cb
          }),
        })

        render(
          <EditableBlock
            blockId="B1"
            content="original"
            isFocused
            rovingEditor={roving as never}
          />,
        )

        // Simulate the runaway burst a long URL produces: many synchronous
        // `update` fires. PRE-FIX each call synchronously serialized + committed
        // React state inside dispatch (the DOMObserver loop). POST-#2938 each
        // fire only re-arms a timer: NO serialize, NO React commit.
        await act(async () => {
          for (let i = 0; i < 50; i++) {
            latest = `https://example.com/${'a'.repeat(i)}`
            onUpdate?.()
          }
        })

        // The hot path serialized nothing and saved nothing — the signal only
        // (re)armed the debounce.
        expect(getMarkdown).not.toHaveBeenCalled()
        expect(mockSaveDraft).not.toHaveBeenCalled()

        // The trailing debounce fires ONCE and serializes the latest value once.
        await act(async () => {
          vi.advanceTimersByTime(2000)
        })
        expect(mockSaveDraft).toHaveBeenCalledTimes(1)
        expect(mockSaveDraft).toHaveBeenCalledWith(
          'B1',
          `https://example.com/${'a'.repeat(49)}`,
          'existing content',
        )
      } finally {
        vi.useRealTimers()
      }
    })
  })

  describe('a page dragged onto the static block', () => {
    const PAGE = '01HZ00000000000000000PAGE1'

    /** What `setPageDragData` puts on a drag (`page-drag.ts`). */
    function pageDrag(pageId: string) {
      return {
        types: [PAGE_DRAG_TYPE, 'text/plain'],
        getData: (type: string) => (type === PAGE_DRAG_TYPE ? pageId : `[[${pageId}]]`),
      }
    }

    function renderStatic(content: string, editor?: null) {
      render(
        <EditableBlock
          blockId="B1"
          content={content}
          isFocused={false}
          rovingEditor={makeRovingEditor(editor === null ? { editor } : {}) as never}
        />,
      )
      return screen.getByTestId('static-root-B1')
    }

    it('links the page at the end of the block', async () => {
      mockEdit.mockResolvedValue(true)
      const block = renderStatic('see')

      expect(fireEvent.dragOver(block, { dataTransfer: pageDrag(PAGE) })).toBe(false)
      expect(fireEvent.drop(block, { dataTransfer: pageDrag(PAGE) })).toBe(false)

      await waitFor(() =>
        expect(mockEdit).toHaveBeenCalledWith('B1', `see [[${PAGE}]]`, { baseText: 'see' }),
      )
    })

    it('adds no space to an empty block', async () => {
      mockEdit.mockResolvedValue(true)
      const block = renderStatic('')

      fireEvent.drop(block, { dataTransfer: pageDrag(PAGE) })

      await waitFor(() =>
        expect(mockEdit).toHaveBeenCalledWith('B1', `[[${PAGE}]]`, { baseText: '' }),
      )
    })

    it.each([
      ['a heading', '# Plan'],
      ['a list item', '- one\n- two'],
      ['a quote', '> said'],
      ['a callout', '> [!NOTE] mind this'],
    ])('links the page at the end of %s', async (_kind, content) => {
      mockEdit.mockResolvedValue(true)
      const block = renderStatic(content)

      expect(fireEvent.dragOver(block, { dataTransfer: pageDrag(PAGE) })).toBe(false)
      fireEvent.drop(block, { dataTransfer: pageDrag(PAGE) })

      await waitFor(() =>
        expect(mockEdit).toHaveBeenCalledWith('B1', `${content} [[${PAGE}]]`, {
          baseText: content,
        }),
      )
    })

    // The link would land inside the block's syntax: on a closing fence, a
    // fence no longer closes.
    it.each([
      ['a code block', '```js\nlet a = 1\n```'],
      ['a Mermaid diagram', '```mermaid\ngraph TD\n```'],
      ['display math', '$$\nE = mc^2\n$$'],
      ['a table', '| a | b |\n| --- | --- |\n| 1 | 2 |'],
      ['a rule', '---'],
    ])('refuses a page dropped on %s', (_kind, content) => {
      const block = renderStatic(content)

      expect(fireEvent.dragOver(block, { dataTransfer: pageDrag(PAGE) })).toBe(true)
      expect(fireEvent.drop(block, { dataTransfer: pageDrag(PAGE) })).toBe(true)
      expect(mockEdit).not.toHaveBeenCalled()
    })

    it('takes text dropped on it, opens there and pastes it', () => {
      const dom = document.createElement('div')
      const pasted: string[] = []
      dom.addEventListener('paste', ({ clipboardData }) => {
        pasted.push(clipboardData?.getData('text/html') ?? '')
      })
      const rovingEditor = makeRovingEditor({
        editor: { view: { dom, focus: vi.fn() }, state: { selection: { empty: true } } },
      })
      render(
        <EditableBlock
          blockId="B1"
          content="see"
          isFocused={false}
          rovingEditor={rovingEditor as never}
        />,
      )
      const block = screen.getByTestId('static-root-B1')
      const html = '<a href="https://a.example">a</a>'
      const dataTransfer = {
        types: ['text/html'],
        getData: (type: string) => (type === 'text/html' ? html : ''),
      }

      expect(fireEvent.dragOver(block, { dataTransfer })).toBe(false)
      expect(fireEvent.drop(block, { dataTransfer })).toBe(false)

      expect(mockSetFocused).toHaveBeenCalledWith('B1')
      expect(rovingEditor.mount).toHaveBeenCalled()
      expect(pasted).toEqual([html])
    })

    it('keeps what is dropped before the editor is there, and pastes each once then', async () => {
      const dom = document.createElement('div')
      const pasted: string[] = []
      dom.addEventListener('paste', ({ clipboardData }) => {
        pasted.push(clipboardData?.getData('text/plain') ?? '')
      })
      let activeBlockId: string | null = null
      const mount = vi.fn((id: string) => {
        activeBlockId = id
      })
      const rovingEditor = (editor: unknown) =>
        Object.defineProperty(makeRovingEditor({ editor, mount }), 'activeBlockId', {
          get: () => activeBlockId,
        })
      const block = (editor: unknown) => (
        <EditableBlock
          blockId="B1"
          content="see"
          isFocused={false}
          rovingEditor={rovingEditor(editor) as never}
        />
      )
      const { rerender } = render(block(null))
      const drag = (text: string) => ({
        types: ['text/plain'],
        getData: (type: string) => (type === 'text/plain' ? text : ''),
      })
      const atRest = screen.getByTestId('static-root-B1')
      expect(fireEvent.dragOver(atRest, { dataTransfer: drag('hello') })).toBe(false)
      expect(fireEvent.drop(atRest, { dataTransfer: drag('hello') })).toBe(false)
      expect(fireEvent.drop(atRest, { dataTransfer: drag('there') })).toBe(false)
      expect(pasted).toEqual([])

      const live = () => ({
        view: { dom, focus: vi.fn() },
        state: { selection: { empty: true } },
      })
      await act(async () => rerender(block(live())))
      expect(mockSetFocused).toHaveBeenCalledWith('B1')
      await act(async () => rerender(block(live())))
      expect(pasted).toEqual(['hello', 'there'])
      // A second mount would put `see` back over the first.
      expect(mount).toHaveBeenCalledTimes(1)
    })

    it('logs a link the write failed to save', async () => {
      mockEdit.mockResolvedValue(false)
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
      try {
        const block = renderStatic('see')

        fireEvent.drop(block, { dataTransfer: pageDrag(PAGE) })

        await waitFor(() =>
          expect(warn).toHaveBeenCalledWith('EditableBlock', 'linking a dropped page failed', {
            blockId: 'B1',
            pageId: PAGE,
          }),
        )
      } finally {
        warn.mockRestore()
      }
    })
  })

  // ── Drag-and-drop and paste file attachments ─────────────────

  describe('drag-and-drop and paste file attachments', () => {
    // The upload path reads the file to bytes and ships them over
    // IPC; the browser file's absolute path is no longer used. Files carry
    // real byte content (`'content'`) so we can assert on the bytes.
    const CONTENT_BASE64 = btoa('content')
    function makeFile(name: string, type: string): File {
      return new File(['content'], name, { type })
    }

    it('shows drag-over styling when files are dragged over', () => {
      render(
        <EditableBlock
          blockId="BLK_1"
          content="hello"
          isFocused
          rovingEditor={makeRovingEditor() as never}
        />,
      )

      const wrapper = getBlockEditorWrapper()
      fireEvent.dragOver(wrapper, {
        dataTransfer: { types: ['Files'], files: [] },
      })

      expect(wrapper.parentElement).toHaveClass('ring-2')
      expect(wrapper.parentElement).toHaveClass('ring-ring')
    })

    it('removes drag-over styling on drag leave', () => {
      render(
        <EditableBlock
          blockId="BLK_1"
          content="hello"
          isFocused
          rovingEditor={makeRovingEditor() as never}
        />,
      )

      const wrapper = getBlockEditorWrapper()
      fireEvent.dragOver(wrapper, {
        dataTransfer: { types: ['Files'], files: [] },
      })
      expect(wrapper.parentElement).toHaveClass('ring-2')

      // Simulate drag leave — relatedTarget outside the wrapper
      fireEvent.dragLeave(wrapper, { relatedTarget: document.body })

      expect(wrapper.parentElement).not.toHaveClass('ring-2')
    })

    it('calls addAttachmentWithBytes on file drop', async () => {
      render(
        <EditableBlock
          blockId="BLK_1"
          content="hello"
          isFocused
          rovingEditor={makeRovingEditor() as never}
        />,
      )

      const file = makeFile('test.png', 'image/png')
      const wrapper = getBlockEditorWrapper()

      await act(async () => {
        fireEvent.drop(wrapper, {
          dataTransfer: { files: [file], types: ['Files'] },
        })
      })
      // The file is encoded on a task `act` does not flush; the toast ends the upload.
      await waitFor(() => expect(mockToastSuccess).toHaveBeenCalledTimes(1))

      expect(mockAddAttachmentWithBytes).toHaveBeenCalledWith(
        'BLK_1',
        'test.png',
        'image/png',
        CONTENT_BASE64,
      )
    })

    it('attaches a file dropped on a block at rest, which is lit while it is held over', async () => {
      render(
        <EditableBlock
          blockId="B1"
          content="hello"
          isFocused={false}
          rovingEditor={makeRovingEditor() as never}
        />,
      )
      const dataTransfer = { types: ['Files'], files: [makeFile('test.png', 'image/png')] }
      const block = screen.getByTestId('static-root-B1')

      expect(fireEvent.dragOver(block, { dataTransfer })).toBe(false)
      expect(block.parentElement).toHaveClass('ring-2')
      fireEvent.dragLeave(block, { relatedTarget: document.body })
      expect(block.parentElement).not.toHaveClass('ring-2')

      fireEvent.dragOver(block, { dataTransfer })
      fireEvent.drop(block, { dataTransfer })
      expect(block.parentElement).not.toHaveClass('ring-2')
      await waitFor(() => expect(mockToastSuccess).toHaveBeenCalledTimes(1))
      expect(mockAddAttachmentWithBytes).toHaveBeenCalledWith(
        'B1',
        'test.png',
        'image/png',
        CONTENT_BASE64,
      )
      expect(mockEdit).not.toHaveBeenCalled()
    })

    it('shows success toast after file drop', async () => {
      render(
        <EditableBlock
          blockId="BLK_1"
          content="hello"
          isFocused
          rovingEditor={makeRovingEditor() as never}
        />,
      )

      const file = makeFile('test.png', 'image/png')
      const wrapper = getBlockEditorWrapper()

      await act(async () => {
        fireEvent.drop(wrapper, {
          dataTransfer: { files: [file], types: ['Files'] },
        })
      })
      // The file is encoded on a task `act` does not flush; the toast ends the upload.
      await waitFor(() => expect(mockToastSuccess).toHaveBeenCalledTimes(1))

      expect(mockToastSuccess).toHaveBeenCalledWith(expect.stringContaining('test.png'))
    })

    it('rejects a disallowed file type without calling the add IPC', async () => {
      render(
        <EditableBlock
          blockId="BLK_1"
          content="hello"
          isFocused
          rovingEditor={makeRovingEditor() as never}
        />,
      )

      // Disallowed MIME type (not on the backend allow-list).
      const file = makeFile('evil.exe', 'application/x-msdownload')
      const wrapper = getBlockEditorWrapper()

      const fileRead = vi.spyOn(FileReader.prototype, 'readAsDataURL')
      await act(async () => {
        fireEvent.drop(wrapper, {
          dataTransfer: { files: [file], types: ['Files'] },
        })
      })

      expect(mockToastError).toHaveBeenCalled()
      // The upload itself runs past this point; the refusal shows in the file never being read.
      expect(fileRead).not.toHaveBeenCalled()
      fileRead.mockRestore()
    })

    it('shows error toast on addAttachmentWithBytes failure', async () => {
      mockAddAttachmentWithBytes.mockRejectedValueOnce(new Error('backend error'))

      render(
        <EditableBlock
          blockId="BLK_1"
          content="hello"
          isFocused
          rovingEditor={makeRovingEditor() as never}
        />,
      )

      const file = makeFile('test.png', 'image/png')
      const wrapper = getBlockEditorWrapper()

      await act(async () => {
        fireEvent.drop(wrapper, {
          dataTransfer: { files: [file], types: ['Files'] },
        })
      })
      // The file is encoded on a task `act` does not flush; the toast ends the upload.
      await waitFor(() => expect(mockToastError).toHaveBeenCalledTimes(1))

      expect(mockAddAttachmentWithBytes).toHaveBeenCalledWith(
        'BLK_1',
        'test.png',
        'image/png',
        CONTENT_BASE64,
      )
      expect(mockToastError).toHaveBeenCalledWith(expect.stringContaining('attach file'))
    })

    it('handles paste with image files', async () => {
      render(
        <EditableBlock
          blockId="BLK_1"
          content="hello"
          isFocused
          rovingEditor={makeRovingEditor() as never}
        />,
      )

      const file = makeFile('screenshot.png', 'image/png')
      const wrapper = getBlockEditorWrapper()

      await act(async () => {
        fireEvent.paste(wrapper, {
          clipboardData: { files: [file] },
        })
      })
      // The file is encoded on a task `act` does not flush; the toast ends the upload.
      await waitFor(() => expect(mockToastSuccess).toHaveBeenCalledTimes(1))

      expect(mockAddAttachmentWithBytes).toHaveBeenCalledWith(
        'BLK_1',
        'screenshot.png',
        'image/png',
        CONTENT_BASE64,
      )
      expect(mockToastSuccess).toHaveBeenCalledWith(expect.stringContaining('screenshot.png'))
    })

    it('ignores paste without files', async () => {
      render(
        <EditableBlock
          blockId="BLK_1"
          content="hello"
          isFocused
          rovingEditor={makeRovingEditor() as never}
        />,
      )

      const wrapper = getBlockEditorWrapper()

      await act(async () => {
        fireEvent.paste(wrapper, {
          clipboardData: { files: [] },
        })
      })

      // No files in clipboard — the add IPC should NOT be called
      expect(mockAddAttachmentWithBytes).not.toHaveBeenCalled()
    })

    it('passes axe audit in drag-over state (ring-2 feedback)', async () => {
      const { container } = render(
        <EditableBlock
          blockId="BLK_1"
          content="hello"
          isFocused
          rovingEditor={makeRovingEditor() as never}
        />,
      )

      const wrapper = getBlockEditorWrapper()

      // Trigger drag-over visual state
      fireEvent.dragOver(wrapper, {
        dataTransfer: { types: ['Files'], files: [] },
      })

      // Verify the drag-over styling is active before running axe
      expect(wrapper.parentElement).toHaveClass('ring-2')

      expect(await axe(container)).toHaveNoViolations()
    })

    it('calls addAttachmentWithBytes for each file in a multi-file drop', async () => {
      render(
        <EditableBlock
          blockId="BLK_1"
          content="hello"
          isFocused
          rovingEditor={makeRovingEditor() as never}
        />,
      )

      const file1 = makeFile('photo.jpg', 'image/jpeg')
      const file2 = makeFile('notes.pdf', 'application/pdf')
      const file3 = makeFile('data.csv', 'text/csv')
      const wrapper = getBlockEditorWrapper()

      await act(async () => {
        fireEvent.drop(wrapper, {
          dataTransfer: { files: [file1, file2, file3], types: ['Files'] },
        })
      })
      // The file is encoded on a task `act` does not flush; the toast ends the upload.
      await waitFor(() => expect(mockToastSuccess).toHaveBeenCalledTimes(3))

      expect(mockAddAttachmentWithBytes).toHaveBeenCalledTimes(3)
      expect(mockAddAttachmentWithBytes).toHaveBeenCalledWith(
        'BLK_1',
        'photo.jpg',
        'image/jpeg',
        CONTENT_BASE64,
      )
      expect(mockAddAttachmentWithBytes).toHaveBeenCalledWith(
        'BLK_1',
        'notes.pdf',
        'application/pdf',
        CONTENT_BASE64,
      )
      expect(mockAddAttachmentWithBytes).toHaveBeenCalledWith(
        'BLK_1',
        'data.csv',
        'text/csv',
        CONTENT_BASE64,
      )
      expect(mockToastSuccess).toHaveBeenCalledTimes(3)
    })

    it('handles drop of file with special characters in name', async () => {
      const specialName = 'café résumé (2).pdf'

      render(
        <EditableBlock
          blockId="BLK_1"
          content="hello"
          isFocused
          rovingEditor={makeRovingEditor() as never}
        />,
      )

      const file = makeFile(specialName, 'application/pdf')
      const wrapper = getBlockEditorWrapper()

      await act(async () => {
        fireEvent.drop(wrapper, {
          dataTransfer: { files: [file], types: ['Files'] },
        })
      })
      // The file is encoded on a task `act` does not flush; the toast ends the upload.
      await waitFor(() => expect(mockToastSuccess).toHaveBeenCalledTimes(1))

      expect(mockAddAttachmentWithBytes).toHaveBeenCalledWith(
        'BLK_1',
        specialName,
        'application/pdf',
        CONTENT_BASE64,
      )
      expect(mockToastSuccess).toHaveBeenCalledWith(expect.stringContaining(specialName))
      expect(mockToastError).not.toHaveBeenCalled()
    })
  })

  // ── #1434 — image paste/drop inserts an inline image node ──────────────────
  describe('inline image paste/drop (#1434)', () => {
    function makeFile(name: string, type: string): File {
      return new File(['content'], name, { type })
    }

    /**
     * A chainable TipTap-editor stub recording the `insertImage` attrs. Mirrors
     * the `editor.chain().focus().insertImage(attrs).run()` call shape used by
     * `processFileAttachments` for an image file on the active block.
     */
    function makeChainEditor(): {
      editor: unknown
      focus: ReturnType<typeof vi.fn>
      insertImage: ReturnType<typeof vi.fn>
    } {
      const focus = vi.fn(() => chain)
      const insertImage = vi.fn(() => chain)
      const chain = {
        focus,
        insertImage,
        run: vi.fn(() => true),
      }
      const editor = { chain: vi.fn(() => chain) }
      return { editor, focus, insertImage }
    }

    it('inserts an inline image node referencing the new attachment on image drop', async () => {
      const { editor, insertImage } = makeChainEditor()
      render(
        <EditableBlock
          blockId="BLK_1"
          content="hello"
          isFocused
          rovingEditor={makeRovingEditor({ editor, activeBlockId: 'BLK_1' }) as never}
        />,
      )

      const file = makeFile('shot.png', 'image/png')
      const wrapper = getBlockEditorWrapper()

      await act(async () => {
        fireEvent.drop(wrapper, {
          dataTransfer: { files: [file], types: ['Files'] },
        })
      })
      // The file is encoded on a task `act` does not flush; the toast ends the upload.
      await waitFor(() => expect(mockToastSuccess).toHaveBeenCalledTimes(1))

      // Attachment created, then referenced inline by `attachment:<id>`.
      expect(mockAddAttachmentWithBytes).toHaveBeenCalledTimes(1)
      expect(insertImage).toHaveBeenCalledWith({ src: 'attachment:ATT_1', alt: 'shot.png' })
    })

    it.each([
      ['paste.png', 'paste.png'],
      // What the clipboard calls every picture says nothing of this one.
      ['image.png', ''],
      ['image.jpeg', ''],
      // A file with no name takes this one.
      ['pasted-1767052800000', ''],
    ])('inserts an inline image node on image paste, %s described as "%s"', async (name, alt) => {
      const { editor, insertImage } = makeChainEditor()
      render(
        <EditableBlock
          blockId="BLK_1"
          content="hello"
          isFocused
          rovingEditor={makeRovingEditor({ editor, activeBlockId: 'BLK_1' }) as never}
        />,
      )

      const file = makeFile(name, 'image/png')
      const wrapper = getBlockEditorWrapper()

      await act(async () => {
        fireEvent.paste(wrapper, { clipboardData: { files: [file] } })
      })
      // The file is encoded on a task `act` does not flush; the toast ends the upload.
      await waitFor(() => expect(mockToastSuccess).toHaveBeenCalledTimes(1))

      expect(insertImage).toHaveBeenCalledWith({ src: 'attachment:ATT_1', alt })
    })

    it.each(['paste', 'drop'] as const)(
      'a file by %s is a step of undo after the words typed before it',
      async (gesture) => {
        useUndoStore.setState({ pages: new Map() })
        mockAddAttachmentWithBytes.mockResolvedValueOnce({
          status: 'ok',
          data: { id: 'ATT_1', op_refs: [{ device_id: 'DEV', seq: 2 }] },
        })
        render(
          <EditableBlock
            blockId="BLK_1"
            content="hello"
            isFocused
            rovingEditor={makeRovingEditor() as never}
          />,
        )
        onTestFinished(
          registerActiveDraftFlush('BLK_1', async () => {
            useUndoStore.getState().onNewAction('PAGE_1', [{ device_id: 'DEV', seq: 1 }])
          }),
        )
        const files = [makeFile('report.pdf', 'application/pdf')]
        await act(async () => {
          if (gesture === 'paste') {
            fireEvent.paste(getBlockEditorWrapper(), { clipboardData: { files } })
          } else {
            fireEvent.drop(getBlockEditorWrapper(), { dataTransfer: { files, types: ['Files'] } })
          }
        })
        await waitFor(() => expect(mockToastSuccess).toHaveBeenCalledTimes(1))
        expect(
          useUndoStore
            .getState()
            .pages.get('PAGE_1')
            ?.undoStack.map((step) => step.refs?.[0]?.seq),
        ).toEqual([2, 1])
      },
    )

    it.each([
      ['BLK_1', 0],
      ['BLK_2', 1],
    ])(
      'a picture put in the text of the block edited, %s, makes %i step of its own',
      async (activeBlockId, steps) => {
        useUndoStore.setState({ pages: new Map() })
        mockAddAttachmentWithBytes.mockResolvedValueOnce({
          status: 'ok',
          data: { id: 'ATT_1', op_refs: [{ device_id: 'DEV', seq: 1 }] },
        })
        await processFileAttachments(
          [makeFile('shot.png', 'image/png')],
          'PAGE_1',
          'BLK_1',
          ((key: string) => key) as never,
          { editor: makeChainEditor().editor as never, activeBlockId },
        )
        expect(useUndoStore.getState().pages.get('PAGE_1')?.undoStack ?? []).toHaveLength(steps)
      },
    )

    it.each([
      ['takes the focus nothing has', false, 1],
      ['leaves the focus in the field it is in', true, 0],
    ])('a picture put in the text %s', async (_what, elsewhere, taken) => {
      const { editor, focus } = makeChainEditor()
      const field = document.createElement('input')
      document.body.append(field)
      onTestFinished(() => field.remove())
      if (elsewhere) field.focus()
      await processFileAttachments(
        [makeFile('shot.png', 'image/png')],
        'PAGE_1',
        'BLK_1',
        ((key: string) => key) as never,
        { editor: editor as never, activeBlockId: 'BLK_1' },
      )
      expect(mockToastSuccess).toHaveBeenCalledTimes(1)
      expect(focus).toHaveBeenCalledTimes(taken)
    })

    it('does NOT insert an inline node for a non-image file', async () => {
      const { editor, insertImage } = makeChainEditor()
      render(
        <EditableBlock
          blockId="BLK_1"
          content="hello"
          isFocused
          rovingEditor={makeRovingEditor({ editor, activeBlockId: 'BLK_1' }) as never}
        />,
      )

      const file = makeFile('notes.pdf', 'application/pdf')
      const wrapper = getBlockEditorWrapper()

      await act(async () => {
        fireEvent.drop(wrapper, {
          dataTransfer: { files: [file], types: ['Files'] },
        })
      })
      // The file is encoded on a task `act` does not flush; the toast ends the upload.
      await waitFor(() => expect(mockToastSuccess).toHaveBeenCalledTimes(1))

      // The PDF still attaches, but no inline image node is inserted.
      expect(mockAddAttachmentWithBytes).toHaveBeenCalledTimes(1)
      expect(insertImage).not.toHaveBeenCalled()
    })

    it('does NOT insert an inline node when the active editor block differs', async () => {
      const { editor, insertImage } = makeChainEditor()
      render(
        <EditableBlock
          blockId="BLK_1"
          content="hello"
          isFocused
          // Editor is mounted on a DIFFERENT block — never inject into it.
          rovingEditor={makeRovingEditor({ editor, activeBlockId: 'BLK_OTHER' }) as never}
        />,
      )

      const file = makeFile('shot.png', 'image/png')
      const wrapper = getBlockEditorWrapper()

      await act(async () => {
        fireEvent.drop(wrapper, {
          dataTransfer: { files: [file], types: ['Files'] },
        })
      })
      // The file is encoded on a task `act` does not flush; the toast ends the upload.
      await waitFor(() => expect(mockToastSuccess).toHaveBeenCalledTimes(1))

      expect(mockAddAttachmentWithBytes).toHaveBeenCalledTimes(1)
      expect(insertImage).not.toHaveBeenCalled()
    })
  })
})
