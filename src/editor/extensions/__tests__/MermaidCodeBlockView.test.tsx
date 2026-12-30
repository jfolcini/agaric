/**
 * Tests for MermaidCodeBlockView — the editor's code-block node view.
 *
 * Validates:
 *  - language === 'mermaid' renders the diagram (MermaidDiagram) for valid src
 *  - invalid mermaid degrades gracefully (inline error, editor not crashed)
 *  - the raw-source toggle swaps between rendered diagram and editable source
 *  - a non-mermaid code block renders the standard editable code block, NOT
 *    the diagram path
 *
 * `@tiptap/react`'s NodeViewWrapper/NodeViewContent are stubbed to plain DOM
 * (TipTap doesn't render in the test environment — see components AGENTS.md),
 * and `mermaid` is mocked exactly as MermaidDiagram's own tests do.
 */

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('mermaid', () => ({
  default: {
    initialize: vi.fn(),
    render: vi.fn(),
  },
}))

// Stub the TipTap React node-view primitives to plain DOM so the view renders
// in happy-dom. NodeViewContent is the ProseMirror-managed editable slot; here
// it is just a passive element.
vi.mock('@tiptap/react', () => ({
  NodeViewWrapper: ({ children, ...rest }: { children?: React.ReactNode }) => (
    <div {...rest}>{children}</div>
  ),
  NodeViewContent: ({ as: As = 'div', ...rest }: { as?: string }) => {
    const Tag = As as keyof React.JSX.IntrinsicElements
    return <Tag data-testid="node-view-content" {...rest} />
  },
}))

const mermaid = (await import('mermaid')).default
const mockedRender = vi.mocked(mermaid.render)

const { MermaidCodeBlockView } = await import('@/editor/extensions/MermaidCodeBlockView')

interface MockEditorOptions {
  /** Absolute PM position of the code block (what `getPos()` returns). */
  pos?: number
  /** The code block's nodeSize (what `doc.nodeAt(pos)` reports). */
  nodeSize?: number
  /** Current editor selection. Defaults to far outside the node. */
  selection?: { from: number; to: number }
  /** Whether the editor has the focus. Defaults to no. */
  focused?: boolean
}

/**
 * Minimal TipTap Editor stand-in for the selection-tracking effect: exposes
 * `state.selection`, `state.doc.nodeAt`, and `on`/`off`. `fireSelectionUpdate`
 * and `fireFocus` invoke the registered handlers the way a real editor does
 * after a transaction and once it has the focus.
 */
function makeMockEditor(opts: MockEditorOptions = {}) {
  const { pos = 0, nodeSize = 20 } = opts
  const listeners = { selectionUpdate: new Set<() => void>(), focus: new Set<() => void>() }
  const view = {
    hasFocus: () => opts.focused ?? false,
    focus: vi.fn(),
    dom: document.createElement('div'),
  }
  const editor = {
    view,
    isFocused: opts.focused ?? false,
    state: {
      selection: opts.selection ?? { from: 1000, to: 1000 },
      doc: { nodeAt: (p: number) => (p === pos ? { nodeSize } : null) },
    },
    on: (event: keyof typeof listeners, fn: () => void) => listeners[event].add(fn),
    off: (event: keyof typeof listeners, fn: () => void) => listeners[event].delete(fn),
  }
  const fireSelectionUpdate = (selection: { from: number; to: number }) => {
    editor.state.selection = selection
    for (const fn of listeners.selectionUpdate) fn()
  }
  const fireFocus = () => {
    editor.isFocused = true
    for (const fn of listeners.focus) fn()
  }
  return { editor, listeners, fireSelectionUpdate, fireFocus, pos }
}

/** Build a minimal NodeViewProps stand-in carrying a code-block node. */
function makeProps(
  language: string | null,
  text: string,
  editorOpts: MockEditorOptions = {},
): React.ComponentProps<typeof MermaidCodeBlockView> & {
  __mock: ReturnType<typeof makeMockEditor>
} {
  const mock = makeMockEditor(editorOpts)
  return {
    node: {
      attrs: { language },
      textContent: text,
    },
    editor: mock.editor,
    getPos: () => mock.pos,
    __mock: mock,
    // The remaining NodeViewProps fields are unused by the component.
  } as unknown as React.ComponentProps<typeof MermaidCodeBlockView> & {
    __mock: ReturnType<typeof makeMockEditor>
  }
}

describe('MermaidCodeBlockView (#1438)', () => {
  afterEach(() => {
    vi.clearAllMocks()
  })

  it('renders the MermaidDiagram for a valid mermaid source', async () => {
    mockedRender.mockResolvedValue({
      svg: '<svg><text>diagram</text></svg>',
      diagramType: 'flowchart',
      bindFunctions: vi.fn(),
    })

    render(<MermaidCodeBlockView {...makeProps('mermaid', 'graph TD; A-->B;')} />)

    const diagram = await screen.findByTestId('mermaid-diagram')
    expect(diagram).toBeInTheDocument()
    expect(diagram.innerHTML).toBe('<svg><text>diagram</text></svg>')
  })

  it('degrades gracefully on invalid mermaid (inline error, no crash)', async () => {
    mockedRender.mockRejectedValue(new Error('Parse error: invalid syntax'))

    render(<MermaidCodeBlockView {...makeProps('mermaid', 'definitely not mermaid')} />)

    const errorEl = await screen.findByTestId('mermaid-error')
    expect(errorEl).toBeInTheDocument()
    expect(errorEl.textContent).toContain('Parse error: invalid syntax')
    // The raw source is still available as a fallback inside the error box.
    expect(errorEl.querySelector('code')?.textContent).toBe('definitely not mermaid')
  })

  it('toggles between the rendered diagram and the editable raw source', async () => {
    mockedRender.mockResolvedValue({
      svg: '<svg></svg>',
      diagramType: 'flowchart',
      bindFunctions: vi.fn(),
    })

    render(<MermaidCodeBlockView {...makeProps('mermaid', 'graph TD; A-->B;')} />)

    // Starts in rendered mode: diagram visible, source hidden.
    const rendered = screen.getByTestId('mermaid-rendered')
    expect(rendered).not.toHaveAttribute('hidden')
    const sourcePre = screen.getByTestId('node-view-content').closest('pre')
    expect(sourcePre).toHaveAttribute('hidden')

    // Toggle to source.
    fireEvent.click(screen.getByTestId('mermaid-toggle-source'))
    await waitFor(() => {
      expect(screen.getByTestId('mermaid-rendered')).toHaveAttribute('hidden')
    })
    expect(screen.getByTestId('node-view-content').closest('pre')).not.toHaveAttribute('hidden')

    // Toggle back to the diagram.
    fireEvent.click(screen.getByTestId('mermaid-toggle-source'))
    await waitFor(() => {
      expect(screen.getByTestId('mermaid-rendered')).not.toHaveAttribute('hidden')
    })
  })

  it('prevents the default mousedown on the toggle so the editor is not blurred', () => {
    mockedRender.mockResolvedValue({
      svg: '<svg></svg>',
      diagramType: 'flowchart',
      bindFunctions: vi.fn(),
    })
    render(<MermaidCodeBlockView {...makeProps('mermaid', 'graph TD; A-->B;')} />)
    const toggle = screen.getByTestId('mermaid-toggle-source')
    // A blur-suppressing mousedown handler must call preventDefault.
    const event = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    toggle.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
  })

  it('renders an empty-state hint when the mermaid source is blank', () => {
    render(<MermaidCodeBlockView {...makeProps('mermaid', '   ')} />)
    // No diagram render attempted for blank source.
    expect(mockedRender).not.toHaveBeenCalled()
    expect(screen.queryByTestId('mermaid-diagram')).not.toBeInTheDocument()
    expect(screen.getByTestId('mermaid-rendered').textContent).toContain('Empty diagram')
  })

  // With the diagram shown, the ProseMirror-managed source sits
  // in a display:none <pre>. When the selection is inside the code block
  // (creating one via ```mermaid, or clicking a static mermaid block to focus
  // it), keystrokes route into invisible text: characters are swallowed,
  // Enter silently inserts hidden newlines, and Ctrl+A + typing destroys the
  // stored diagram. The view must switch to source mode whenever the editor
  // selection enters the node.
  describe('auto-switches to source mode when the selection is inside the node (finding 45)', () => {
    it('shows the source when the node view mounts with the selection inside the code block', () => {
      mockedRender.mockResolvedValue({
        svg: '<svg></svg>',
        diagramType: 'flowchart',
        bindFunctions: vi.fn(),
      })

      // Node spans [0, 20); caret at 5 is inside its text.
      render(
        <MermaidCodeBlockView
          {...makeProps('mermaid', 'graph TD; A-->B;', {
            pos: 0,
            nodeSize: 20,
            selection: { from: 5, to: 5 },
            focused: true,
          })}
        />,
      )

      expect(screen.getByTestId('node-view-content').closest('pre')).not.toHaveAttribute('hidden')
      expect(screen.getByTestId('mermaid-rendered')).toHaveAttribute('hidden')
    })

    it('flips to source mode when a selectionUpdate moves the caret into the code block', async () => {
      mockedRender.mockResolvedValue({
        svg: '<svg></svg>',
        diagramType: 'flowchart',
        bindFunctions: vi.fn(),
      })

      const props = makeProps('mermaid', 'graph TD; A-->B;', {
        pos: 0,
        nodeSize: 20,
        selection: { from: 1000, to: 1000 },
        focused: true,
      })
      render(<MermaidCodeBlockView {...props} />)

      // Selection outside → the diagram stays the default presentation.
      expect(screen.getByTestId('mermaid-rendered')).not.toHaveAttribute('hidden')
      expect(screen.getByTestId('node-view-content').closest('pre')).toHaveAttribute('hidden')

      act(() => {
        props.__mock.fireSelectionUpdate({ from: 3, to: 3 })
      })

      await waitFor(() => {
        expect(screen.getByTestId('node-view-content').closest('pre')).not.toHaveAttribute('hidden')
      })
      expect(screen.getByTestId('mermaid-rendered')).toHaveAttribute('hidden')
    })

    it('keeps the diagram in a page just opened, whose selection starts in it, until the editor has the focus', () => {
      mockedRender.mockResolvedValue({ svg: '<svg></svg>', diagramType: 'flowchart' })
      const props = makeProps('mermaid', 'graph TD; A-->B;', { selection: { from: 1, to: 1 } })
      render(<MermaidCodeBlockView {...props} />)
      expect(screen.getByTestId('mermaid-rendered')).not.toHaveAttribute('hidden')

      act(() => props.__mock.fireFocus())
      expect(screen.getByTestId('mermaid-rendered')).toHaveAttribute('hidden')
    })

    it('unregisters its listeners on unmount', () => {
      mockedRender.mockResolvedValue({
        svg: '<svg></svg>',
        diagramType: 'flowchart',
        bindFunctions: vi.fn(),
      })

      const props = makeProps('mermaid', 'graph TD; A-->B;')
      const { unmount } = render(<MermaidCodeBlockView {...props} />)
      const { selectionUpdate, focus } = props.__mock.listeners
      expect([selectionUpdate.size, focus.size]).toEqual([1, 1])
      unmount()
      expect([selectionUpdate.size, focus.size]).toEqual([0, 0])
    })
  })

  // The browser drops a caret whose text is hidden, and ProseMirror writes its selection back
  // only over one it does not find there.
  describe('writes the caret back when the source shows (#8021)', () => {
    /** The view, and what each `view.focus()` found: whether the source showed, and the browser's ranges. */
    function open(focused: boolean) {
      mockedRender.mockResolvedValue({ svg: '<svg></svg>', diagramType: 'flowchart' })
      const props = makeProps('mermaid', 'graph TD; A-->B;', { focused })
      const found: { shown: boolean; ranges: number }[] = []
      props.__mock.editor.view.focus.mockImplementation(() => {
        const shown = !screen.getByTestId('node-view-content').closest('pre')?.hidden
        found.push({ shown, ranges: document.getSelection()?.rangeCount ?? -1 })
      })
      render(<MermaidCodeBlockView {...props} />)
      document.getSelection()?.selectAllChildren(document.body)
      return { found, props }
    }

    it('on the editor’s focus, once the source is in view, and not when the diagram comes back', () => {
      const { found, props } = open(true)
      expect(found).toEqual([])

      act(() => props.__mock.fireSelectionUpdate({ from: 3, to: 3 }))
      expect(found).toEqual([{ shown: true, ranges: 0 }])

      fireEvent.click(screen.getByTestId('mermaid-toggle-source'))
      expect(found).toHaveLength(1)

      document.getSelection()?.selectAllChildren(document.body)
      fireEvent.click(screen.getByTestId('mermaid-toggle-source'))
      expect(found).toEqual([
        { shown: true, ranges: 0 },
        { shown: true, ranges: 0 },
      ])
    })

    it('takes no focus the editor does not have', () => {
      const { found } = open(false)
      fireEvent.click(screen.getByTestId('mermaid-toggle-source'))
      expect(found).toEqual([])
      expect(document.getSelection()?.rangeCount).toBe(1)
    })
  })

  it('renders a standard editable code block (no diagram) for a non-mermaid language', () => {
    render(<MermaidCodeBlockView {...makeProps('js', 'const a = 1')} />)

    // No mermaid-specific UI for a JS block.
    expect(screen.queryByTestId('mermaid-node-view')).not.toBeInTheDocument()
    expect(screen.queryByTestId('mermaid-toggle-source')).not.toBeInTheDocument()
    expect(mockedRender).not.toHaveBeenCalled()

    // The editable code content slot is present with the language class.
    const content = screen.getByTestId('node-view-content')
    expect(content.tagName).toBe('CODE')
    expect(content).toHaveClass('language-js')
  })

  it('renders a standard editable code block for a language-less code block', () => {
    render(<MermaidCodeBlockView {...makeProps(null, 'plain code')} />)
    expect(screen.queryByTestId('mermaid-node-view')).not.toBeInTheDocument()
    const content = screen.getByTestId('node-view-content')
    expect(content.tagName).toBe('CODE')
  })
})
