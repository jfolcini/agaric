import { act, renderHook, waitFor } from '@testing-library/react'
import { Editor, Extension } from '@tiptap/core'
import Bold from '@tiptap/extension-bold'
import Document from '@tiptap/extension-document'
import HardBreak from '@tiptap/extension-hard-break'
import Paragraph from '@tiptap/extension-paragraph'
import Text from '@tiptap/extension-text'
import { UndoRedo } from '@tiptap/extensions'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { common, createLowlight } from 'lowlight'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'

import { listMarkerOf } from '@/editor/extensions/list-marker-decoration'
import { propertyPickerPluginKey } from '@/editor/extensions/property-picker'
import { slashCommandPluginKey } from '@/editor/extensions/slash-command'
import { Underline } from '@/editor/extensions/underline'
import { parse, serialize } from '@/editor/markdown-serializer'
import { toggleCodeBlockSafely } from '@/editor/toggle-code-block-safely'
import type { DocNode } from '@/editor/types'
import {
  CodeBlockWithShortcut,
  CodeWithShortcut,
  computeContentDelta,
  dispatchPriorityEvent,
  HeadingWithoutDefaultShortcuts,
  HighlightWithShortcut,
  PriorityShortcuts,
  replaceDocSilently,
  StrikeWithShortcut,
  shouldSplitOnBlur,
  useRovingEditor,
} from '@/editor/use-roving-editor'
import { BLOCK_EVENTS } from '@/lib/block-events'
import { unresolvedBlockLabel, unresolvedBlockRefLabel } from '@/lib/block-title'
import { resetAllShortcuts, setCustomShortcut } from '@/lib/keyboard-config'
import { logger } from '@/lib/logger'

// `dispatchBlockCommand` no longer broadcasts a legacy document
// CustomEvent (the broadcast had zero production listeners; the focus-keyed
// command bus is the only delivery path). These tests observe producer
// dispatches as document events, so shim the bus back onto `document`: the
// existing assertions keep pinning the producer contract — typed
// BLOCK_EVENTS key mapped to the expected event name, plus the detail
// payload — and fail if a producer stops dispatching or changes its detail.
vi.mock('@/stores/block-command-bus', async () => {
  const actual = await vi.importActual<typeof import('@/stores/block-command-bus')>(
    '@/stores/block-command-bus',
  )
  const { BLOCK_EVENTS: EVENT_NAMES } =
    await vi.importActual<typeof import('@/lib/block-event-names')>('@/lib/block-event-names')
  return {
    ...actual,
    dispatchBlockCommand: (name: keyof typeof EVENT_NAMES, detail?: unknown) => {
      document.dispatchEvent(new CustomEvent(EVENT_NAMES[name], { detail }))
    },
  }
})

vi.mock('@/editor/markdown-serializer', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/editor/markdown-serializer')>()
  return {
    ...actual,
    serialize: vi.fn((...args: Parameters<typeof actual.serialize>) => actual.serialize(...args)),
    parse: vi.fn((...args: Parameters<typeof actual.parse>) => actual.parse(...args)),
  }
})

// -- editorProps ARIA attributes ------------------------------------------------
// Verified via grep: use-roving-editor.ts contains editorProps.attributes with
// role: 'textbox', 'aria-multiline': 'true', 'aria-label': 'Block editor'.
// Cannot unit-test useEditor config without full React + TipTap environment.

const mockedSerialize = vi.mocked(serialize)

afterEach(() => {
  mockedSerialize.mockRestore()
})

// -- dispatchPriorityEvent ----------------------------------------------------

describe('dispatchPriorityEvent', () => {
  it('dispatches set-priority-1 on document for level 1', () => {
    const spy = vi.fn()
    document.addEventListener('set-priority-1', spy)
    dispatchPriorityEvent(1)
    expect(spy).toHaveBeenCalledOnce()
    document.removeEventListener('set-priority-1', spy)
  })

  it('dispatches set-priority-2 on document for level 2', () => {
    const spy = vi.fn()
    document.addEventListener('set-priority-2', spy)
    dispatchPriorityEvent(2)
    expect(spy).toHaveBeenCalledOnce()
    document.removeEventListener('set-priority-2', spy)
  })

  it('dispatches set-priority-3 on document for level 3', () => {
    const spy = vi.fn()
    document.addEventListener('set-priority-3', spy)
    dispatchPriorityEvent(3)
    expect(spy).toHaveBeenCalledOnce()
    document.removeEventListener('set-priority-3', spy)
  })

  it('dispatches a CustomEvent instance', () => {
    let receivedEvent: Event | null = null
    const handler = (e: Event) => {
      receivedEvent = e
    }
    document.addEventListener('set-priority-1', handler)
    dispatchPriorityEvent(1)
    expect(receivedEvent).toBeInstanceOf(CustomEvent)
    document.removeEventListener('set-priority-1', handler)
  })

  // The producer now routes through the typed `dispatchBlockCommand`
  // helper, so the emitted name must equal the `BLOCK_EVENTS` constant a
  // listener subscribes to (no hand-matched literal that could silently
  // desync on a rename). Assert producer ↔ constant for each level.
  it.each([
    [1, BLOCK_EVENTS.SET_PRIORITY_1],
    [2, BLOCK_EVENTS.SET_PRIORITY_2],
    [3, BLOCK_EVENTS.SET_PRIORITY_3],
  ] as const)('dispatches the typed BLOCK_EVENTS constant for level %i', (level, eventName) => {
    let receivedType: string | null = null
    const handler = (e: Event) => {
      receivedType = e.type
    }
    document.addEventListener(eventName, handler)
    dispatchPriorityEvent(level)
    expect(receivedType).toBe(eventName)
    document.removeEventListener(eventName, handler)
  })
})

// -- replaceDocSilently -------------------------------------------------------

describe('replaceDocSilently', () => {
  function makeMockEditor() {
    const mockContent = { size: 42, mock: true }
    const mockPmDoc = { content: mockContent }
    const tr = {
      replaceWith: vi.fn().mockReturnThis(),
      setMeta: vi.fn().mockReturnThis(),
    }
    const editor = {
      schema: { nodeFromJSON: vi.fn().mockReturnValue(mockPmDoc) },
      state: {
        doc: { content: { size: 100 } },
        get tr() {
          return tr
        },
      },
      view: { dispatch: vi.fn() },
    }
    return { editor, tr, mockContent }
  }

  it('calls schema.nodeFromJSON with the JSON argument', () => {
    const { editor } = makeMockEditor()
    const json = { type: 'doc', content: [{ type: 'paragraph' }] }

    replaceDocSilently(editor as never, json)

    expect(editor.schema.nodeFromJSON).toHaveBeenCalledOnce()
    expect(editor.schema.nodeFromJSON).toHaveBeenCalledWith(json)
  })

  it('replaces entire document content (position 0 to docSize)', () => {
    const { editor, tr, mockContent } = makeMockEditor()

    replaceDocSilently(editor as never, { type: 'doc' })

    expect(tr.replaceWith).toHaveBeenCalledOnce()
    expect(tr.replaceWith).toHaveBeenCalledWith(0, 100, mockContent)
  })

  it('sets addToHistory:false meta to avoid polluting undo stack', () => {
    const { editor, tr } = makeMockEditor()

    replaceDocSilently(editor as never, { type: 'doc' })

    expect(tr.setMeta).toHaveBeenCalledOnce()
    expect(tr.setMeta).toHaveBeenCalledWith('addToHistory', false)
  })

  it('dispatches the transaction via editor.view.dispatch', () => {
    const { editor, tr } = makeMockEditor()

    replaceDocSilently(editor as never, { type: 'doc' })

    expect(editor.view.dispatch).toHaveBeenCalledOnce()
    expect(editor.view.dispatch).toHaveBeenCalledWith(tr)
  })

  it('chains correctly: replaceWith -> setMeta -> dispatch', () => {
    const { editor, tr } = makeMockEditor()
    const callOrder: string[] = []
    tr.replaceWith = vi.fn(() => {
      callOrder.push('replaceWith')
      return tr
    })
    tr.setMeta = vi.fn(() => {
      callOrder.push('setMeta')
      return tr
    })
    editor.view.dispatch = vi.fn(() => {
      callOrder.push('dispatch')
    })

    replaceDocSilently(editor as never, { type: 'doc' })

    expect(callOrder).toEqual(['replaceWith', 'setMeta', 'dispatch'])
  })
})

// -- computeContentDelta ------------------------------------------------------

describe('computeContentDelta', () => {
  it('returns changed:false when content is unchanged', () => {
    const original = 'hello world'
    // Build a DocNode that serializes back to 'hello world'
    const json: DocNode = {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'hello world' }] }],
    }
    const delta = computeContentDelta(original, json)
    expect(delta.changed).toBe(false)
    expect(delta.newMarkdown).toBe('hello world')
    expect(delta.originalMarkdown).toBe('hello world')
  })

  it('returns changed:true with correct newMarkdown when content differs', () => {
    const original = 'hello world'
    const json: DocNode = {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'goodbye world' }] }],
    }
    const delta = computeContentDelta(original, json)
    expect(delta.changed).toBe(true)
    expect(delta.newMarkdown).toBe('goodbye world')
    expect(delta.originalMarkdown).toBe('hello world')
  })

  it('handles empty doc → empty string', () => {
    const original = ''
    const json: DocNode = { type: 'doc' }
    const delta = computeContentDelta(original, json)
    expect(delta.changed).toBe(false)
    expect(delta.newMarkdown).toBe('')
  })

  it('detects change from empty to non-empty', () => {
    const original = ''
    const json: DocNode = {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'new content' }] }],
    }
    const delta = computeContentDelta(original, json)
    expect(delta.changed).toBe(true)
    expect(delta.newMarkdown).toBe('new content')
  })
})

// -- shouldSplitOnBlur --------------------------------------------------------

// `shouldSplitOnBlur(changed, loaded)`: the edit added top-level
// blocks beyond what the block was loaded with.
describe('shouldSplitOnBlur', () => {
  it('returns false for single line', () => {
    expect(shouldSplitOnBlur('hello world', '')).toBe(false)
  })

  it('returns false for a line break inside a paragraph (one block, two lines)', () => {
    expect(shouldSplitOnBlur('line1\nline2', '')).toBe(false)
  })

  it('returns true for a blank-line paragraph separator the edit added', () => {
    expect(shouldSplitOnBlur('line1\n\nline2', '')).toBe(true)
    expect(shouldSplitOnBlur('line1\n\nline2', 'line1')).toBe(true)
  })

  it('returns false when the block was loaded with those paragraphs', () => {
    expect(shouldSplitOnBlur('line1!\n\nline2', 'line1\n\nline2')).toBe(false)
  })

  it('returns false when newline is inside a code block', () => {
    expect(shouldSplitOnBlur('```\ncode line\nmore code\n```', '')).toBe(false)
  })

  it('returns true when a block follows the code block', () => {
    expect(shouldSplitOnBlur('```\ncode\n```\ntext after', '')).toBe(true)
  })

  it('returns false for empty string', () => {
    expect(shouldSplitOnBlur('', '')).toBe(false)
  })

  it('returns false for a single heading', () => {
    expect(shouldSplitOnBlur('## Just a heading', '')).toBe(false)
  })

  it('returns true for heading followed by paragraph', () => {
    expect(shouldSplitOnBlur('# Title\nParagraph', '')).toBe(true)
  })

  // The blur flush calls shouldSplitOnBlur with the same content more
  // than once (Step 3 early-persist check + Step 5 split decision). The
  // single-entry parse memo must reuse the parse for back-to-back identical
  // strings, parsing once instead of twice, while returning the same result.
  it('parses the same markdown only once across back-to-back calls (#1630)', () => {
    const mockedParse = vi.mocked(parse)
    mockedParse.mockClear()
    // Use content unique to this test so the module-level memo starts cold for
    // it (a string parsed by an earlier test would already be cached).
    const md = '# Memo dedup title\nMemo dedup paragraph'
    expect(shouldSplitOnBlur(md, '')).toBe(true)
    expect(shouldSplitOnBlur(md, '')).toBe(true)
    expect(mockedParse).toHaveBeenCalledTimes(1)
  })

  // One call parses `changed` then `loaded`, so a
  // one-entry memo evicted each with the other and the second call parsed
  // both again. Two entries hold the pair.
  it('parses changed and loaded once each across back-to-back calls', () => {
    const mockedParse = vi.mocked(parse)
    mockedParse.mockClear()
    const loaded = '# Memo pair title\nMemo pair paragraph'
    const changed = '# Memo pair title\nMemo pair paragraph!'
    expect(shouldSplitOnBlur(changed, loaded)).toBe(false)
    expect(shouldSplitOnBlur(changed, loaded)).toBe(false)
    expect(mockedParse).toHaveBeenCalledTimes(2)
  })
})

// -- unmount error boundary -------------------------------------------
// unmount() is a hook callback inside useRovingEditor. Testing the actual hook
// requires a full React + TipTap environment, so we test the building blocks:
// 1. computeContentDelta propagates serialize errors (proving the try-catch is needed)
// 2. The unmount pattern with mock editor objects (proving the fix works)

describe('unmount error boundary', () => {
  function makeMockEditor() {
    const mockContent = { size: 42, mock: true }
    const mockPmDoc = { content: mockContent }
    const tr = {
      replaceWith: vi.fn().mockReturnThis(),
      setMeta: vi.fn().mockReturnThis(),
    }
    const editor = {
      getJSON: vi.fn().mockReturnValue({ type: 'doc', content: [{ type: 'paragraph' }] }),
      schema: { nodeFromJSON: vi.fn().mockReturnValue(mockPmDoc) },
      state: {
        doc: { content: { size: 100 } },
        get tr() {
          return tr
        },
      },
      view: { dispatch: vi.fn() },
    }
    return { editor, tr }
  }

  it('computeContentDelta propagates errors from serialize', () => {
    mockedSerialize.mockImplementationOnce(() => {
      throw new Error('malformed ProseMirror JSON')
    })
    const json: DocNode = { type: 'doc', content: [{ type: 'paragraph' }] }
    expect(() => computeContentDelta('hello', json)).toThrow('malformed ProseMirror JSON')
  })

  it('unmount pattern returns null and resets editor when serialize throws', () => {
    const { editor, tr } = makeMockEditor()

    mockedSerialize.mockImplementationOnce(() => {
      throw new Error('serialize boom')
    })

    // Exercise the same logic as unmount():
    // try { computeContentDelta(...) } catch { ... } finally { reset }
    let delta: ReturnType<typeof computeContentDelta> | null = null
    let caughtError = false
    try {
      const json = editor.getJSON() as DocNode
      delta = computeContentDelta('original', json)
    } catch {
      caughtError = true
    } finally {
      replaceDocSilently(editor as never, { type: 'doc', content: [{ type: 'paragraph' }] })
    }

    const result = delta?.changed ? delta.newMarkdown : null

    // Error was caught, not propagated
    expect(caughtError).toBe(true)
    // Returns null (unchanged) rather than losing content
    expect(result).toBeNull()
    // Editor state was still reset (replaceDocSilently was called)
    expect(tr.replaceWith).toHaveBeenCalledOnce()
    expect(tr.setMeta).toHaveBeenCalledWith('addToHistory', false)
    expect(editor.view.dispatch).toHaveBeenCalledOnce()
  })

  it('unmount pattern returns changed markdown on the normal path', () => {
    const { editor } = makeMockEditor()

    // serialize will use real implementation (pass-through mock)
    const json = editor.getJSON() as DocNode
    const delta = computeContentDelta('different original', json)
    const result = delta?.changed ? delta.newMarkdown : null

    // Content changed, so newMarkdown is returned
    expect(delta.changed).toBe(true)
    expect(result).toBe('')
  })

  it('unmount pattern returns null when content is unchanged', () => {
    const { editor } = makeMockEditor()

    // Serialize an empty paragraph doc → '' , match against '' original
    const json = editor.getJSON() as DocNode
    const delta = computeContentDelta('', json)
    const result = delta?.changed ? delta.newMarkdown : null

    expect(delta.changed).toBe(false)
    expect(result).toBeNull()
  })
})

// -- Real TipTap Editor helpers -----------------------------------------------

function createEditor(extensions: any[]): Editor {
  return new Editor({
    element: document.createElement('div'),
    extensions: [Document, Paragraph, Text, ...extensions],
    content: { type: 'doc', content: [{ type: 'paragraph' }] },
  })
}

/**
 * A real editor holding ONE code block, so `CodeBlockWithShortcut`'s node view
 * actually runs and its live DOM can be inspected.
 *
 * `configure` is merged into the extension's own options (lowlight is always
 * supplied, as in production) and `extras` lets a test add an extension that
 * contributes global attributes — the two inputs that can make the node view's
 * DOM disagree with `renderHTML`.
 */
function createCodeBlockEditor(
  configure: Record<string, unknown> = {},
  extras: any[] = [],
  language: string | null = 'javascript',
): Editor {
  return new Editor({
    element: document.createElement('div'),
    extensions: [
      Document,
      Paragraph,
      Text,
      CodeBlockWithShortcut.configure({ lowlight: createLowlight(common), ...configure }),
      ...extras,
    ],
    content: {
      type: 'doc',
      content: [
        {
          type: 'codeBlock',
          attrs: { language },
          content: [{ type: 'text', text: 'const a = 1' }],
        },
      ],
    },
  })
}

/** `name → value` for every attribute on `el`, order-insensitive. */
function attributesOf(el: Element | null | undefined): Record<string, string> {
  if (!el) return {}
  return Object.fromEntries(
    el.getAttributeNames().map((name) => [name, el.getAttribute(name) ?? '']),
  )
}

// -- Custom extension keyboard shortcuts (real Editor) ------------------------

describe('custom extension keyboard shortcuts', () => {
  let editor: Editor

  afterEach(() => {
    editor?.destroy()
  })

  it('CodeWithShortcut registers inline code extension', () => {
    editor = createEditor([CodeWithShortcut])
    expect(editor.extensionManager.extensions.some((e) => e.name === 'code')).toBe(true)
  })

  it('StrikeWithShortcut registers strikethrough extension', () => {
    editor = createEditor([StrikeWithShortcut])
    expect(editor.extensionManager.extensions.some((e) => e.name === 'strike')).toBe(true)
  })

  it('HighlightWithShortcut registers highlight extension', () => {
    editor = createEditor([HighlightWithShortcut])
    expect(editor.extensionManager.extensions.some((e) => e.name === 'highlight')).toBe(true)
  })

  it('CodeBlockWithShortcut registers codeBlock extension with lowlight', () => {
    editor = createEditor([CodeBlockWithShortcut.configure({ lowlight: createLowlight(common) })])
    expect(editor.extensionManager.extensions.some((e) => e.name === 'codeBlock')).toBe(true)
  })

  it('CodeBlockWithShortcut renders a plain <pre><code> node view (no React wrapper)', () => {
    editor = createCodeBlockEditor()
    const pre = editor.view.dom.querySelector('pre')
    expect(pre).not.toBeNull()
    expect(pre?.firstElementChild?.tagName).toBe('CODE')
    // The freeze fix: non-mermaid must never mount a React node view.
    expect(editor.view.dom.querySelector('[data-node-view-wrapper]')).toBeNull()
  })

  it('PriorityShortcuts registers priorityShortcuts extension', () => {
    editor = createEditor([PriorityShortcuts])
    expect(editor.extensionManager.extensions.some((e) => e.name === 'priorityShortcuts')).toBe(
      true,
    )
  })

  it('CodeWithShortcut toggles inline code via command', () => {
    editor = createEditor([CodeWithShortcut])
    editor.commands.setContent({
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'hello' }] }],
    })
    editor.commands.selectAll()
    editor.commands.toggleCode()
    expect(editor.isActive('code')).toBe(true)
  })

  it('StrikeWithShortcut toggles strike via command', () => {
    editor = createEditor([StrikeWithShortcut])
    editor.commands.setContent({
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'hello' }] }],
    })
    editor.commands.selectAll()
    editor.commands.toggleStrike()
    expect(editor.isActive('strike')).toBe(true)
  })

  it('StrikeWithShortcut binds only the configured Ctrl+Shift+S chord', () => {
    const addKeyboardShortcuts = StrikeWithShortcut.config.addKeyboardShortcuts as
      | ((this: { editor: { commands: { toggleStrike: () => boolean } } }) => Record<
          string,
          unknown
        >)
      | undefined
    const toggleStrike = vi.fn(() => true)
    const shortcuts = addKeyboardShortcuts?.call({ editor: { commands: { toggleStrike } } }) ?? {}
    expect(Object.keys(shortcuts)).toEqual(['Mod-Shift-s'])
  })

  // `@tiptap/extension-heading` ships hardcoded `Mod-Alt-1`…`Mod-Alt-6`
  // keyboard shortcuts baked into its own `addKeyboardShortcuts()`. Once the
  // `heading1`-`heading6` catalog defaults moved to that exact same
  // `Ctrl+Alt+1`-`Ctrl+Alt+6` chord family (to stop colliding with
  // `switchSpace1`-`switchSpace6`), TipTap's stock binding started
  // double-handling the very same keystroke as
  // `useBlockTreeKeyboardShortcuts`'s own `heading{level}` handler (see
  // `HeadingWithoutDefaultShortcuts`'s doc comment in `use-roving-editor.ts`
  // for the full propagation trace). Pin that TipTap's own shortcuts are
  // stripped so only the app's single, live-rebindable handler ever fires.
  it('HeadingWithoutDefaultShortcuts registers heading extension', () => {
    editor = createEditor([
      HeadingWithoutDefaultShortcuts.configure({ levels: [1, 2, 3, 4, 5, 6] }),
    ])
    expect(editor.extensionManager.extensions.some((e) => e.name === 'heading')).toBe(true)
  })

  it('#2679 — HeadingWithoutDefaultShortcuts strips the stock Mod-Alt-1..6 keymap', () => {
    const addKeyboardShortcuts = HeadingWithoutDefaultShortcuts.config.addKeyboardShortcuts as
      | (() => Record<string, unknown>)
      | undefined
    expect(addKeyboardShortcuts?.call({})).toEqual({})
  })

  it('#2679 — Ctrl+Alt+1 dispatched on the editor DOM no longer converts the block via TipTap (no double-handling with useBlockTreeKeyboardShortcuts)', () => {
    editor = createEditor([
      HeadingWithoutDefaultShortcuts.configure({ levels: [1, 2, 3, 4, 5, 6] }),
    ])
    editor.commands.setContent({
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'hello' }] }],
    })

    const evt = new KeyboardEvent('keydown', {
      key: '1',
      ctrlKey: true,
      altKey: true,
      bubbles: true,
      cancelable: true,
    })
    editor.view.dom.dispatchEvent(evt)

    // Stock `Heading` would have toggled the node to `heading` and called
    // `preventDefault()` here (ProseMirror's keymap plugin never calls
    // `stopPropagation()`, so the same keystroke would still reach
    // `document` afterward and ALSO fire the app's own heading handler).
    expect((editor.getJSON() as DocNode).content?.[0]?.type).toBe('paragraph')
    expect(evt.defaultPrevented).toBe(false)
  })

  it('HighlightWithShortcut toggles highlight via command', () => {
    editor = createEditor([HighlightWithShortcut])
    editor.commands.setContent({
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'hello' }] }],
    })
    editor.commands.selectAll()
    editor.commands.toggleHighlight()
    expect(editor.isActive('highlight')).toBe(true)
  })

  it('Underline registers the underline mark (#211)', () => {
    editor = createEditor([Underline])
    expect(editor.extensionManager.extensions.some((e) => e.name === 'underline')).toBe(true)
  })

  it('Underline toggles underline via command and renders <u> (#211)', () => {
    editor = createEditor([Underline])
    editor.commands.setContent({
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'hello' }] }],
    })
    editor.commands.selectAll()
    editor.commands.toggleUnderline()
    expect(editor.isActive('underline')).toBe(true)
    expect(editor.getHTML()).toContain('<u>')
    // Toggling again clears the mark.
    editor.commands.toggleUnderline()
    expect(editor.isActive('underline')).toBe(false)
  })

  it('Underline parses an existing <u> tag as the mark (#211)', () => {
    editor = createEditor([Underline])
    editor.commands.setContent('<p><u>under</u></p>')
    editor.commands.selectAll()
    expect(editor.isActive('underline')).toBe(true)
  })

  it('CodeBlockWithShortcut toggles code block via command', () => {
    editor = createEditor([CodeBlockWithShortcut.configure({ lowlight: createLowlight(common) })])
    editor.commands.setContent({
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'hello' }] }],
    })
    editor.commands.selectAll()
    editor.commands.toggleCodeBlock()
    expect(editor.isActive('codeBlock')).toBe(true)
  })

  // Regression: tiptap 3.23.6 tightened `deleteSelection` so that on
  // an emptied doc the selection collapses to position 0 — outside the
  // first node. A naive `toggleCodeBlock` then creates the code block but
  // leaves the cursor outside it, so the next keystroke would land in a
  // paragraph above the empty block. `toggleCodeBlockSafely` re-anchors
  // the selection with `focus('end')`; this test exercises the helper
  // (not an inline chain) so removing the workaround from the helper
  // re-breaks the test, not just the production paths.
  it('toggleCodeBlockSafely keeps cursor inside the code block after deleteSelection', () => {
    editor = createEditor([CodeBlockWithShortcut.configure({ lowlight: createLowlight(common) })])
    editor.commands.setContent({ type: 'doc', content: [{ type: 'paragraph' }] })
    editor.commands.selectAll()
    editor.commands.deleteSelection()
    toggleCodeBlockSafely(editor)
    editor.commands.insertContent('x = 1')
    expect(editor.getJSON()).toEqual({
      type: 'doc',
      content: [
        {
          type: 'codeBlock',
          attrs: { language: null },
          content: [{ type: 'text', text: 'x = 1' }],
        },
      ],
    })
  })

  it('PriorityShortcuts dispatches set-priority-1 event via shortcut handler', () => {
    editor = createEditor([PriorityShortcuts])
    const ext = editor.extensionManager.extensions.find((e) => e.name === 'priorityShortcuts')
    expect(ext).toBeDefined()
    // The extension registers keyboard shortcuts that call dispatchPriorityEvent
    // Verify the event fires when called directly (integration with dispatchPriorityEvent)
    const spy = vi.fn()
    document.addEventListener('set-priority-1', spy)
    dispatchPriorityEvent(1)
    expect(spy).toHaveBeenCalledOnce()
    document.removeEventListener('set-priority-1', spy)
  })
})

// -- Editor keymap key→action firing ----------------------------------
//
// The existing `custom extension keyboard shortcuts` suite above asserts the
// extensions REGISTER and that the toggle commands work. What was missing:
// driving the ACTUAL keydown chord through ProseMirror's keymap and asserting
// the resulting action — the key→action contract these tests pin.
//   • priority1/2/3 — Ctrl+Shift+1/2/3 must dispatch the `set-priority-N`
//     CustomEvent on `document` (the priority handler the toolbar listens on).
//   • strikethrough — Ctrl+Shift+S must toggle the strike mark.
describe('editor keymap key→action firing (#1172)', () => {
  let editor: Editor

  afterEach(() => {
    editor?.destroy()
    resetAllShortcuts()
  })

  /** Run a keydown through the editor's ProseMirror keymap plugins. */
  function dispatchKeydown(
    ed: Editor,
    key: string,
    mods: { ctrlKey?: boolean; shiftKey?: boolean; metaKey?: boolean } = {},
  ): boolean {
    return (
      ed.view.someProp('handleKeyDown', (handler) =>
        handler(ed.view, new KeyboardEvent('keydown', { key, ...mods })),
      ) ?? false
    )
  }

  function setHelloSelected(ed: Editor): void {
    ed.commands.setContent({
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'hello' }] }],
    })
    ed.commands.selectAll()
  }

  it.each([
    [1, '1'],
    [2, '2'],
    [3, '3'],
  ] as const)('priority%i — Ctrl+Shift+%s dispatches the set-priority-%i event', (level, digit) => {
    editor = createEditor([PriorityShortcuts])
    const spy = vi.fn()
    document.addEventListener(`set-priority-${level}`, spy)
    try {
      const handled = dispatchKeydown(editor, digit, { ctrlKey: true, shiftKey: true })
      expect(handled).toBe(true)
      expect(spy).toHaveBeenCalledTimes(1)
    } finally {
      document.removeEventListener(`set-priority-${level}`, spy)
    }
  })

  it('priority chord does NOT fire on a bare Ctrl+digit (that selects a tab)', () => {
    editor = createEditor([PriorityShortcuts])
    const spy = vi.fn()
    document.addEventListener('set-priority-1', spy)
    try {
      // Ctrl+1 (no Shift) is the selectTab1 chord — the priority
      // keymap (Mod-Shift-1) must not claim it.
      dispatchKeydown(editor, '1', { ctrlKey: true })
      expect(spy).not.toHaveBeenCalled()
    } finally {
      document.removeEventListener('set-priority-1', spy)
    }
  })

  it('strikethrough — primary Ctrl+Shift+S toggles the strike mark', () => {
    editor = createEditor([StrikeWithShortcut])
    setHelloSelected(editor)

    const handled = dispatchKeydown(editor, 's', { ctrlKey: true, shiftKey: true })

    expect(handled).toBe(true)
    expect(editor.isActive('strike')).toBe(true)
  })

  it('strikethrough — former Ctrl+Shift+X alias is unhandled', () => {
    editor = createEditor([StrikeWithShortcut])
    setHelloSelected(editor)

    const handled = dispatchKeydown(editor, 'x', { ctrlKey: true, shiftKey: true })

    expect(handled).toBe(false)
    expect(editor.isActive('strike')).toBe(false)
  })

  it('inline code — former Ctrl+E is unhandled, so it reaches togglePageMode alone', () => {
    editor = createEditor([CodeWithShortcut])
    setHelloSelected(editor)

    const handled = dispatchKeydown(editor, 'e', { ctrlKey: true })

    expect(handled).toBe(false)
    expect(editor.isActive('code')).toBe(false)
  })

  it('former Ctrl+Shift+X strike chord is available for an inline-code rebind', () => {
    setCustomShortcut('inlineCode', 'Ctrl + Shift + X')
    editor = createEditor([CodeWithShortcut, StrikeWithShortcut])
    setHelloSelected(editor)

    const handled = dispatchKeydown(editor, 'x', { ctrlKey: true, shiftKey: true })

    expect(handled).toBe(true)
    expect(editor.isActive('code')).toBe(true)
    expect(editor.isActive('strike')).toBe(false)
  })
})

// -- Frozen-at-creation shortcut bindings ------------------------------

describe('shortcut bindings are frozen at editor creation (#752)', () => {
  let editor: Editor

  afterEach(() => {
    editor?.destroy()
    resetAllShortcuts()
  })

  /** Run a keydown through the editor's ProseMirror keymap plugins. */
  function dispatchKeydown(
    ed: Editor,
    key: string,
    mods: { ctrlKey?: boolean; shiftKey?: boolean } = {},
  ): boolean {
    return (
      ed.view.someProp('handleKeyDown', (handler) =>
        handler(ed.view, new KeyboardEvent('keydown', { key, ...mods })),
      ) ?? false
    )
  }

  function setHelloContentSelected(ed: Editor): void {
    ed.commands.setContent({
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'hello' }] }],
    })
    ed.commands.selectAll()
  }

  it('honours a Settings rebind that existed BEFORE the editor was created', () => {
    setCustomShortcut('inlineCode', 'Ctrl + M')
    editor = createEditor([CodeWithShortcut])
    setHelloContentSelected(editor)

    expect(dispatchKeydown(editor, 'm', { ctrlKey: true })).toBe(true)
    expect(editor.isActive('code')).toBe(true)
  })

  // Pins the freeze contract: TipTap builds its keymap exactly once from
  // `addKeyboardShortcuts()`, so `getShortcutKeys` is read at editor
  // creation only. A rebind made while an editor is alive does NOT take
  // effect until a new editor is created (app reload) — unlike the
  // document-level `matchesShortcutBinding` listeners, which are live.
  // If live rebinding is ever implemented (handleKeyDown dispatch instead
  // of a static keymap), update this test deliberately.
  it('does NOT pick up a rebind made AFTER the editor was created (reload required)', () => {
    editor = createEditor([CodeWithShortcut]) // default binding: Ctrl + Shift + K
    setCustomShortcut('inlineCode', 'Ctrl + M')
    setHelloContentSelected(editor)

    // The new binding is dead on the existing editor…
    expect(dispatchKeydown(editor, 'm', { ctrlKey: true })).toBe(false)
    expect(editor.isActive('code')).toBe(false)

    // …while the binding captured at creation still fires.
    expect(dispatchKeydown(editor, 'k', { ctrlKey: true, shiftKey: true })).toBe(true)
    expect(editor.isActive('code')).toBe(true)
  })
})

// -- insertLineBreak (Shift+Enter hard break) #1172 ---------------------------
//
// The `insertLineBreak` catalog binding (Shift + Enter, documentation-only /
// `rebindable: false`) is fulfilled by TipTap's HardBreak extension keymap,
// which registers `Shift-Enter` → `setHardBreak()` (and `Mod-Enter` as an
// alias). The block-level handler deliberately ignores Shift+Enter (asserted
// in use-block-keyboard.test) so the keystroke reaches this keymap. Here we
// drive the real keymap through ProseMirror and assert the side effect: a
// `hardBreak` node is inserted at the caret instead of splitting the block.
describe('insertLineBreak — Shift+Enter hard break (#1172)', () => {
  let editor: Editor

  afterEach(() => {
    editor?.destroy()
  })

  function dispatchKeydown(
    ed: Editor,
    key: string,
    mods: { ctrlKey?: boolean; shiftKey?: boolean } = {},
  ): boolean {
    return (
      ed.view.someProp('handleKeyDown', (handler) =>
        handler(ed.view, new KeyboardEvent('keydown', { key, ...mods })),
      ) ?? false
    )
  }

  function countHardBreaks(ed: Editor): number {
    let n = 0
    ed.state.doc.descendants((node) => {
      if (node.type.name === 'hardBreak') n += 1
    })
    return n
  }

  it('registers the HardBreak extension', () => {
    editor = createEditor([HardBreak])
    expect(editor.extensionManager.extensions.some((e) => e.name === 'hardBreak')).toBe(true)
  })

  it('Shift+Enter inserts a hardBreak node (does not split the paragraph)', () => {
    editor = createEditor([HardBreak])
    editor.commands.setContent({
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'hello' }] }],
    })
    // Caret at end of the single paragraph.
    editor.commands.focus('end')
    expect(countHardBreaks(editor)).toBe(0)

    const handled = dispatchKeydown(editor, 'Enter', { shiftKey: true })

    expect(handled).toBe(true)
    expect(countHardBreaks(editor)).toBe(1)
    // Still ONE paragraph — a hard break is a soft return, not a block split.
    let paragraphs = 0
    editor.state.doc.descendants((node) => {
      if (node.type.name === 'paragraph') paragraphs += 1
    })
    expect(paragraphs).toBe(1)
  })

  it('Mod+Enter also inserts a hardBreak (HardBreak alias)', () => {
    editor = createEditor([HardBreak])
    editor.commands.setContent({
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'hello' }] }],
    })
    editor.commands.focus('end')

    const handled = dispatchKeydown(editor, 'Enter', { ctrlKey: true })

    expect(handled).toBe(true)
    expect(countHardBreaks(editor)).toBe(1)
  })
})

// -- Mount logic (replaceDocSilently with real Editor) ------------------------

describe('mount logic (real Editor)', () => {
  let editor: Editor

  afterEach(() => {
    editor?.destroy()
  })

  it('replaceDocSilently parses and replaces content on mount', () => {
    editor = createEditor([])
    const markdown = 'hello world'
    const doc = parse(markdown)
    replaceDocSilently(editor, doc as unknown as Record<string, unknown>)
    expect(editor.getText()).toBe('hello world')
  })

  it('mount with empty string sets empty paragraph', () => {
    editor = createEditor([])
    const doc = parse('')
    replaceDocSilently(editor, doc as unknown as Record<string, unknown>)
    expect(editor.getText()).toBe('')
  })

  it('mount with bold markdown preserves formatting', () => {
    editor = createEditor([Bold])
    const doc = parse('**bold text**')
    replaceDocSilently(editor, doc as unknown as Record<string, unknown>)
    expect(editor.getText()).toBe('bold text')
    // The entire content is bold, so cursor sits inside a bold span
    const json = editor.getJSON()
    const marks = json.content?.[0]?.content?.[0]?.marks ?? []
    expect(marks.some((m: { type: string }) => m.type === 'bold')).toBe(true)
  })

  it('history plugin reset clears undo stack', () => {
    editor = createEditor([UndoRedo])
    // Type something to create undo history
    editor.commands.insertContent('first edit')
    expect(editor.can().undo()).toBe(true)

    // Reset history (simulate mount logic from use-roving-editor)
    const histPlugin = editor.state.plugins.find((p) =>
      (p as unknown as { key: string }).key.startsWith('history$'),
    )
    if (histPlugin?.spec.state?.init) {
      const freshHistory = histPlugin.spec.state.init({}, editor.state)
      const { tr } = editor.state
      tr.setMeta(histPlugin, { historyState: freshHistory })
      tr.setMeta('addToHistory', false)
      editor.view.dispatch(tr)
    }

    // Undo should now be unavailable
    expect(editor.can().undo()).toBe(false)
  })

  it('replaceDocSilently does not add to undo history', () => {
    editor = createEditor([UndoRedo])
    const doc = parse('new content')
    replaceDocSilently(editor, doc as unknown as Record<string, unknown>)
    // The replacement should not be undoable
    expect(editor.can().undo()).toBe(false)
    expect(editor.getText()).toBe('new content')
  })
})

// -- getMarkdown logic (serialize from real Editor) ---------------------------

describe('getMarkdown logic (real Editor)', () => {
  let editor: Editor

  afterEach(() => {
    editor?.destroy()
  })

  it('serializes current editor content to markdown', () => {
    editor = createEditor([Bold])
    const doc = parse('hello world')
    replaceDocSilently(editor, doc as unknown as Record<string, unknown>)
    const json = editor.getJSON() as DocNode
    const md = serialize(json)
    expect(md).toBe('hello world')
  })

  it('serializes empty doc to empty string', () => {
    editor = createEditor([])
    const json = editor.getJSON() as DocNode
    const md = serialize(json)
    expect(md).toBe('')
  })
})

// -- useRovingEditor integration (renderHook) ---------------------------------

describe('useRovingEditor integration (renderHook)', () => {
  /** Helper: render the hook and wait for editor initialization */
  async function setup() {
    const hook = renderHook(() => useRovingEditor())
    await waitFor(() => expect(hook.result.current.editor).not.toBeNull())
    return hook
  }

  it('creates an editor instance', async () => {
    const { result, unmount: unmountHook } = await setup()

    expect(result.current.editor).not.toBeNull()
    expect(result.current.activeBlockId).toBeNull()
    expect(result.current.originalMarkdown).toBe('')

    result.current.editor?.destroy()
    unmountHook()
  })

  // `markdownReveal` runs at priority 1001, so its Backspace and arrow keys act
  // before the marks', the quote's and the lists', which keep main's order.
  it('runs markdownReveal ahead of the marks, the quote and the lists', async () => {
    const { result, unmount: unmountHook } = await setup()
    const order = [
      'markdownReveal',
      'underline',
      'blockquote',
      'orderedList',
      'bulletList',
      'listItem',
      'listMarkerDecoration',
    ]
    const names = (result.current.editor as Editor).extensionManager.extensions.map((e) => e.name)

    expect(names.filter((name) => order.includes(name))).toEqual(order)

    result.current.editor?.destroy()
    unmountHook()
  })

  // The contenteditable carries deliberate soft-keyboard attributes so
  // mobile keyboards don't guess the action key / capitalization.
  it('sets soft-keyboard attributes on the contenteditable', async () => {
    const { result, unmount: unmountHook } = await setup()
    const dom = (result.current.editor as Editor).view.dom

    expect(dom.getAttribute('enterkeyhint')).toBe('enter')
    expect(dom.getAttribute('autocapitalize')).toBe('sentences')
    expect(dom.getAttribute('autocorrect')).toBe('on')
    expect(dom.getAttribute('spellcheck')).toBe('true')
    expect(dom.getAttribute('inputmode')).toBe('text')
    // ARIA attributes preserved.
    expect(dom.getAttribute('role')).toBe('textbox')
    expect(dom.getAttribute('aria-label')).toBe('Block editor')

    result.current.editor?.destroy()
    unmountHook()
  })

  // The placeholder default is empty; callers own the (i18n-keyed)
  // text and pass it explicitly. A caller that forgets shows no hint rather
  // than leaking a hardcoded English string that bypasses i18n.
  // Placeholder is the function form (live per focused block), not a
  // string frozen at editor creation. The fn reads the current ref value.
  function readPlaceholder(editor: Editor): unknown {
    const ext = editor.extensionManager.extensions.find((e) => e.name === 'placeholder')
    const opt = ext?.options.placeholder as unknown
    return typeof opt === 'function' ? (opt as () => unknown)() : opt
  }

  it('default placeholder is empty (callers supply the i18n text)', async () => {
    const { result, unmount: unmountHook } = await setup()

    expect(readPlaceholder(result.current.editor as Editor)).toBe('')

    result.current.editor?.destroy()
    unmountHook()
  })

  // The Markdown reveal reads a chip's `resolveStatus` to tell a broken tag or
  // block ref, whose label already carries its syntax, from one still loading.
  it('passes the tag and block statuses through to the tag and block-ref chips', async () => {
    const hook = renderHook(() =>
      useRovingEditor({
        resolveTagStatus: (id) => (id === 'GONE' ? 'deleted' : 'active'),
        resolveBlockStatus: (id) => (id === 'GONE' ? 'deleted' : 'active'),
      }),
    )
    await waitFor(() => expect(hook.result.current.editor).not.toBeNull())
    const statusOf = (chip: string, id: string): unknown => {
      const ext = (hook.result.current.editor as Editor).extensionManager.extensions.find(
        (e) => e.name === chip,
      )
      return (ext?.options.resolveStatus as ((id: string) => string) | undefined)?.(id)
    }

    for (const chip of ['tag_ref', 'block_ref', 'block_link']) {
      expect(statusOf(chip, 'GONE')).toBe('deleted')
      expect(statusOf(chip, 'HERE')).toBe('active')
    }

    hook.result.current.editor?.destroy()
    hook.unmount()
  })

  it('passes an explicit placeholder through to the extension', async () => {
    const hook = renderHook(() => useRovingEditor({ placeholder: 'custom hint' }))
    await waitFor(() => expect(hook.result.current.editor).not.toBeNull())

    expect(readPlaceholder(hook.result.current.editor as Editor)).toBe('custom hint')

    hook.result.current.editor?.destroy()
    hook.unmount()
  })

  it('#921 — placeholder updates live when the prop changes (not frozen at creation)', async () => {
    const hook = renderHook(({ placeholder }) => useRovingEditor({ placeholder }), {
      initialProps: { placeholder: 'first hint' },
    })
    await waitFor(() => expect(hook.result.current.editor).not.toBeNull())
    expect(readPlaceholder(hook.result.current.editor as Editor)).toBe('first hint')

    // Re-render with a new placeholder (as BlockTree does when focus moves to a
    // different block). The SAME editor instance must report the new value.
    hook.rerender({ placeholder: 'second hint' })
    expect(readPlaceholder(hook.result.current.editor as Editor)).toBe('second hint')

    hook.result.current.editor?.destroy()
    hook.unmount()
  })

  // The extensions array is built once (useMemo with []) and keeps a
  // stable identity across renders. Without this, `useEditor` (deps.length===0
  // path) diffed a fresh array of fresh `.configure()` instances every render,
  // `compareOptions` failed unconditionally, and `setOptions` + view.updateState
  // churned on EVERY BlockTree render. This file is plain `.ts`, so the React
  // Compiler (which only transforms `.tsx`/`.jsx`) does NOT memoize it for us.
  it('#726 — editor identity + extensions array are stable across benign re-renders', async () => {
    const hook = renderHook(({ placeholder }) => useRovingEditor({ placeholder }), {
      initialProps: { placeholder: 'hint' },
    })
    await waitFor(() => expect(hook.result.current.editor).not.toBeNull())

    const editor = hook.result.current.editor as Editor
    const firstExtensions = editor.options.extensions
    // setOptions is what view.updateState churn flows through; on a re-render
    // with unchanged inputs it must NOT be called (compareOptions short-circuits
    // because the memoized extensions array keeps its identity).
    const setOptionsSpy = vi.spyOn(editor, 'setOptions')

    // Several re-renders that change nothing observable about the editor.
    hook.rerender({ placeholder: 'hint' })
    hook.rerender({ placeholder: 'hint' })
    hook.rerender({ placeholder: 'hint' })

    // Same editor instance — never destroyed/recreated.
    expect(hook.result.current.editor).toBe(editor)
    // Same extensions array reference — the memo held.
    expect((hook.result.current.editor as Editor).options.extensions).toBe(firstExtensions)
    // No churn: setOptions never fired across the benign re-renders.
    expect(setOptionsSpy).not.toHaveBeenCalled()

    setOptionsSpy.mockRestore()
    hook.result.current.editor?.destroy()
    hook.unmount()
  })

  // #726 (both halves together) — when the placeholder SOURCE changes (locale
  // switch / template hint moving with focus, as BlockTree drives it), the
  // displayed text must go LIVE on the same editor WITHOUT recreating the editor
  // and WITHOUT `setOptions` churn. The live text rides the ref'd-callback
  // (`placeholder: () => placeholderRef.current`) inside the *stable* memoized
  // extensions array — proving the identity-stability fix did NOT re-freeze the
  // placeholder the way a captured string would have.
  it('#726 — placeholder goes live on placeholder change without editor recreation or setOptions churn', async () => {
    const hook = renderHook(({ placeholder }) => useRovingEditor({ placeholder }), {
      initialProps: { placeholder: 'en hint' },
    })
    await waitFor(() => expect(hook.result.current.editor).not.toBeNull())

    const editor = hook.result.current.editor as Editor
    const firstExtensions = editor.options.extensions
    expect(readPlaceholder(editor)).toBe('en hint')

    const setOptionsSpy = vi.spyOn(editor, 'setOptions')

    // Locale/template source changes — exactly what BlockTree does when focus
    // moves or `t(...)` resolves a different string.
    hook.rerender({ placeholder: 'fr indice' })

    // Live text: the SAME editor now reports the new placeholder.
    expect(readPlaceholder(hook.result.current.editor as Editor)).toBe('fr indice')
    // Same editor instance — the placeholder change did NOT recreate it.
    expect(hook.result.current.editor).toBe(editor)
    // Same extensions array reference — liveness rides the ref, not a rebuild.
    expect((hook.result.current.editor as Editor).options.extensions).toBe(firstExtensions)
    // And no churn: liveness costs zero `setOptions`/`view.updateState` calls.
    expect(setOptionsSpy).not.toHaveBeenCalled()

    setOptionsSpy.mockRestore()
    hook.result.current.editor?.destroy()
    hook.unmount()
  })

  // Mount() resets undo history by finding ProseMirror's history plugin
  // via its private `history$`-prefixed key. That key is @internal, so a PM
  // upgrade could rename it and silently break history reset. This regression
  // test fails loudly at the boundary if the key convention ever changes.
  it('history plugin is discoverable by its `history$` key prefix (#539)', async () => {
    const { result, unmount: unmountHook } = await setup()

    const editor = result.current.editor as Editor
    const histPlugin = editor.state.plugins.find((p) =>
      (p as unknown as { key: string }).key.startsWith('history$'),
    )
    expect(histPlugin).toBeDefined()
    // The plugin must expose the state.init the reset path relies on.
    expect(histPlugin?.spec.state?.init).toBeTypeOf('function')

    result.current.editor?.destroy()
    unmountHook()
  })

  it('mount() keeps the list marker of its own block, and drops another one’s', async () => {
    const { result, unmount: unmountHook } = await setup()
    const { editor } = result.current
    if (editor === null) throw new Error('no editor')

    act(() => {
      result.current.mount('block-1', 'milk')
      result.current.updateListMarker('ordered', 1)
      result.current.mount('block-1', 'oat milk')
    })
    expect(listMarkerOf(editor.state)).toEqual({ style: 'ordered', ordinal: 1 })

    act(() => {
      result.current.mount('block-2', 'eggs')
    })
    expect(listMarkerOf(editor.state).style).toBe('none')

    editor.destroy()
    unmountHook()
  })

  it('mount() sets activeBlockId and originalMarkdown', async () => {
    const { result, unmount: unmountHook } = await setup()

    act(() => {
      result.current.mount('block-1', 'hello world')
    })

    expect(result.current.activeBlockId).toBe('block-1')
    expect(result.current.originalMarkdown).toBe('hello world')

    result.current.editor?.destroy()
    unmountHook()
  })

  // Mount() parses + replaces the doc BEFORE committing the identity
  // refs, guarded. If replaceDocSilently throws (schema-invalid JSON →
  // editor.schema.nodeFromJSON), the aborted mount must NOT advance the refs;
  // otherwise the editor keeps the OLD block's doc while the refs name the NEW
  // block and the next flush overwrites it under the wrong id.
  it('#2275 — a throwing replaceDocSilently leaves identity refs unadvanced', async () => {
    const { result, unmount: unmountHook } = await setup()

    // Mount a valid block so the refs point at it.
    act(() => {
      result.current.mount('block-good', 'good content')
    })
    expect(result.current.activeBlockId).toBe('block-good')
    expect(result.current.originalMarkdown).toBe('good content')

    // Force the NEXT parse to return schema-invalid JSON so
    // replaceDocSilently's nodeFromJSON throws during mount.
    const mockedParse = vi.mocked(parse)
    mockedParse.mockReturnValueOnce({
      type: 'doc',
      content: [{ type: 'nonexistentNodeType' }],
    } as never)
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {})

    act(() => {
      result.current.mount('block-bad', 'bad content')
    })

    // The aborted mount kept the prior block's identity intact.
    expect(result.current.activeBlockId).toBe('block-good')
    expect(result.current.originalMarkdown).toBe('good content')
    expect(warnSpy).toHaveBeenCalled()

    warnSpy.mockRestore()
    result.current.editor?.destroy()
    unmountHook()
  })

  // The frame after a mount gives the editor the focus.
  describe('the frame after mount()', () => {
    const nextFrame = () =>
      act(() => new Promise((done) => requestAnimationFrame(() => done(null))))

    async function mounted(cursorPlacement: 'end' | undefined, hadFocus: boolean) {
      const { result } = await setup()
      const editor = result.current.editor as Editor
      document.body.append(editor.view.dom)
      const button = document.createElement('button')
      document.body.append(button)
      onTestFinished(() => {
        button.remove()
        editor.destroy()
      })
      if (hadFocus) editor.view.focus()
      const mount = () => act(() => result.current.mount('A', 'text', { cursorPlacement }))
      const mountOnEquation = () => {
        const at = { textOffset: 0, bias: 'before', on: { equation: 0 } } as const
        act(() => result.current.mount('A', '$$\nx + 1\n$$', { cursorPlacement: at }))
      }
      return { editor, button, mount, mountOnEquation }
    }

    for (const cursorPlacement of ['end', undefined] as const) {
      for (const hadFocus of [true, false]) {
        const when = `caret ${cursorPlacement ?? 'as it was'}, ${hadFocus ? 'with' : 'without'} the focus before`
        it(`leaves the focus on a button pressed since: ${when}`, async () => {
          const { button, mount } = await mounted(cursorPlacement, hadFocus)
          mount()
          button.focus()
          await nextFrame()
          expect(button).toHaveFocus()
        })

        it(`takes the focus nothing has: ${when}`, async () => {
          const { editor, mount } = await mounted(cursorPlacement, hadFocus)
          mount()
          ;(document.activeElement as HTMLElement).blur()
          await nextFrame()
          expect(editor.view.dom).toHaveFocus()
        })
      }
    }

    it('puts the caret in view on Android, where the editor has the focus already', async () => {
      const agent = vi.spyOn(navigator, 'userAgent', 'get')
      agent.mockReturnValue('Mozilla/5.0 (Linux; Android 15)')
      onTestFinished(() => agent.mockRestore())
      const { editor, button, mount } = await mounted('end', false)
      button.focus()
      const focused = vi.spyOn(editor.view, 'focus')
      mount()
      expect(editor.view.dom).toHaveFocus()
      await nextFrame()
      expect(focused).toHaveBeenCalledOnce()
    })

    for (const pressed of [true, false]) {
      it(`${pressed ? 'leaves a clicked equation closed once a button was' : 'opens a clicked equation with no button'} pressed since`, async () => {
        const { editor, button, mountOnEquation } = await mounted(undefined, false)
        const drawn = document.createElement('div')
        const open = document.createElement('button')
        open.dataset['mathOpen'] = ''
        drawn.append(open)
        const opened = vi.spyOn(open, 'click')
        vi.spyOn(editor.view, 'nodeDOM').mockReturnValue(drawn)
        mountOnEquation()
        if (pressed) button.focus()
        await nextFrame()
        await nextFrame()
        expect(opened).toHaveBeenCalledTimes(pressed ? 0 : 1)
      })
    }

    it('takes the focus from the menu row that asked for the mount', async () => {
      const { editor, button, mount } = await mounted('end', false)
      button.focus()
      mount()
      await nextFrame()
      expect(editor.view.dom).toHaveFocus()
    })
  })

  // DeleteBlockOpts.cursorPlacement is forwarded to mount(); 'end'
  // must land the caret at the end of the document instead of the bare
  // focus() default.
  it("mount() with cursorPlacement 'end' places the caret at the end of the doc", async () => {
    const { result, unmount: unmountHook } = await setup()

    act(() => {
      result.current.mount('block-cp-1', 'hello world', { cursorPlacement: 'end' })
    })

    const editor = result.current.editor as Editor
    const { from, empty } = editor.state.selection
    expect(empty).toBe(true)
    // End of a single-paragraph doc: docSize - 1 (inside the paragraph).
    expect(from).toBe(editor.state.doc.content.size - 1)

    result.current.editor?.destroy()
    unmountHook()
  })

  it("mount() with cursorPlacement 'start' places the caret at the start of the doc", async () => {
    const { result, unmount: unmountHook } = await setup()

    act(() => {
      result.current.mount('block-cp-2', 'hello world', { cursorPlacement: 'start' })
    })

    const editor = result.current.editor as Editor
    const { from, empty } = editor.state.selection
    expect(empty).toBe(true)
    expect(from).toBe(1)

    result.current.editor?.destroy()
    unmountHook()
  })

  // A click on the static block hands mount() where in the text it landed.
  it('mount() with a clicked text point places the caret there, and past the text at its end', async () => {
    const { result, unmount: unmountHook } = await setup()
    const editor = (): Editor => result.current.editor as Editor

    act(() => {
      result.current.mount('block-cp-3', 'hello **world**', {
        cursorPlacement: { textOffset: 8, bias: 'before' },
      })
    })
    expect(editor().state.selection.empty).toBe(true)
    expect(editor().state.selection.from).toBe(9)

    act(() => {
      result.current.mount('block-cp-4', 'hello world', {
        cursorPlacement: { textOffset: 99, bias: 'before' },
      })
    })
    expect(editor().state.selection.from).toBe(editor().state.doc.content.size - 1)

    result.current.editor?.destroy()
    unmountHook()
  })

  it('mount() → getMarkdown() returns the mounted content', async () => {
    const { result, unmount: unmountHook } = await setup()

    act(() => {
      result.current.mount('block-2', 'hello world')
    })

    const md = result.current.getMarkdown()
    expect(md).toBe('hello world')

    result.current.editor?.destroy()
    unmountHook()
  })

  // Caret-based split.
  it('splitAtCaret() splits the block content at a collapsed caret', async () => {
    const { result, unmount: unmountHook } = await setup()

    act(() => {
      result.current.mount('block-split', 'helloworld')
    })

    // Place the caret after "hello" (doc start = 0, paragraph opens at 0, text
    // begins at pos 1, so "hello" ends at pos 6).
    act(() => {
      ;(result.current.editor as Editor).commands.setTextSelection(6)
    })

    const split = result.current.splitAtCaret()
    expect(split).toMatchObject({ before: 'hello', after: 'world' })

    result.current.editor?.destroy()
    unmountHook()
  })

  it('splitAtCaret() in a table splits its text, not the table in two', async () => {
    const { result, unmount: unmountHook } = await setup()
    act(() => {
      result.current.mount('block-table', '| a | b |\n| --- | --- |\n| one two | 2 |')
    })
    const editor = result.current.editor as Editor
    let at = 0
    editor.state.doc.descendants((node, pos) => {
      if (node.isText && node.text === 'one two') at = pos
    })
    act(() => {
      editor.commands.setTextSelection(at + 4)
    })

    expect(result.current.splitAtCaret()).toEqual({
      before: '| a | b |\n| --- | --- |\n| one ',
      after: 'two | 2 |',
      atStart: false,
    })

    result.current.editor?.destroy()
    unmountHook()
  })

  it('stores an address typed last in its block as a link, on Enter and as the block is left', async () => {
    const { result, unmount: unmountHook } = await setup()
    const typeAddress = () => {
      const editor = result.current.editor as Editor
      result.current.mount('block-address', 'at ')
      editor.commands.focus('end')
      editor.view.dispatch(editor.state.tr.insertText('https://a.example.'))
    }

    act(typeAddress)
    expect(result.current.splitAtCaret()).toMatchObject({
      before: 'at https://a.example.',
      after: '',
    })
    act(() => {
      result.current.editor?.commands.setTextSelection(14)
    })
    expect(result.current.splitAtCaret()).toMatchObject({
      before: 'at https://a.',
      after: 'example.',
    })
    let left: string | null = null
    act(() => {
      left = result.current.unmount()
    })
    expect(left).toBe('at https://a.example.')

    result.current.editor?.destroy()
    unmountHook()
  })

  it('splitAtCaret() below a divider leaves the divider alone before the caret', async () => {
    const { result, unmount: unmountHook } = await setup()

    act(() => {
      result.current.mount('block-split', '---\nbelow')
    })
    // Past the divider and the paragraph's opening.
    act(() => {
      ;(result.current.editor as Editor).commands.setTextSelection(2)
    })

    expect(result.current.splitAtCaret()).toMatchObject({ before: '---', after: 'below' })

    result.current.editor?.destroy()
    unmountHook()
  })

  it('splitAtCaret() at the end returns the full content and an empty tail', async () => {
    const { result, unmount: unmountHook } = await setup()

    act(() => {
      result.current.mount('block-split-end', 'hello')
    })
    act(() => {
      const editor = result.current.editor as Editor
      editor.commands.setTextSelection(editor.state.doc.content.size - 1)
    })

    const split = result.current.splitAtCaret()
    expect(split?.before).toBe('hello')
    expect(split?.after).toBe('')

    result.current.editor?.destroy()
    unmountHook()
  })

  // The empty heading or quote `doc.cut` leaves at the end serialises
  // as `# ` / `> `, which made every sibling created by Enter a heading.
  it.each([
    ['heading', '# Title'],
    ['blockquote', '> quoted'],
  ])('splitAtCaret() at the end of a %s returns an empty tail', async (_kind, md) => {
    const { result, unmount: unmountHook } = await setup()

    act(() => {
      result.current.mount('block-split-end-styled', md)
    })
    act(() => {
      ;(result.current.editor as Editor).commands.focus('end')
    })

    expect(result.current.splitAtCaret()).toMatchObject({ before: md, after: '' })

    result.current.editor?.destroy()
    unmountHook()
  })

  it('splitAtCaret() mid-heading keeps the heading on both halves', async () => {
    const { result, unmount: unmountHook } = await setup()

    act(() => {
      result.current.mount('block-split-mid-heading', '# Headline')
    })
    // Heading opens at 0, text begins at 1: "Head" ends at 5.
    act(() => {
      ;(result.current.editor as Editor).commands.setTextSelection(5)
    })

    expect(result.current.splitAtCaret()).toMatchObject({ before: '# Head', after: '# line' })

    result.current.editor?.destroy()
    unmountHook()
  })

  it('splitAtCaret() splits around the selected text, which goes', async () => {
    const { result, unmount: unmountHook } = await setup()

    act(() => {
      result.current.mount('block-split-range', 'helloworld')
    })
    act(() => {
      ;(result.current.editor as Editor).commands.setTextSelection({ from: 2, to: 6 })
    })

    expect(result.current.splitAtCaret()).toEqual({ before: 'h', after: 'world', atStart: false })

    result.current.editor?.destroy()
    unmountHook()
  })

  // Split exactly on an active-mark boundary. The caret sits at the
  // seam between a bold run and a plain run; both halves must round-trip and
  // the bold must survive on the before-half (doc.cut carries spanning marks).
  it('splitAtCaret() at an active-mark boundary keeps the mark on the before-half', async () => {
    const { result, unmount: unmountHook } = await setup()

    act(() => {
      // "**bold**plain" → bold run "bold", then plain "plain".
      result.current.mount('block-split-mark', '**bold**plain')
    })

    // Caret right after the bold run (text begins at pos 1, "bold" = 4 chars,
    // so the boundary between bold and plain is pos 5).
    act(() => {
      ;(result.current.editor as Editor).commands.setTextSelection(5)
    })

    const split = result.current.splitAtCaret()
    // Before-half is the whole bold run; after-half is the plain run.
    expect(split).toMatchObject({ before: '**bold**', after: 'plain' })

    result.current.editor?.destroy()
    unmountHook()
  })

  // Split INSIDE an active mark (not on its boundary). Both halves
  // carry the mark across the seam, so each half re-serializes its own bold
  // wrapper. This is the case where a naive cut could drop the mark on one
  // side; doc.cut preserves it on both.
  it('splitAtCaret() inside an active mark wraps both halves in the mark', async () => {
    const { result, unmount: unmountHook } = await setup()

    act(() => {
      result.current.mount('block-split-inside-mark', '**bold text**')
    })

    // Caret after "bold" (pos 1 + 4 = 5), still inside the bold span.
    act(() => {
      ;(result.current.editor as Editor).commands.setTextSelection(5)
    })

    const split = result.current.splitAtCaret()
    // Both halves keep the bold mark across the seam. The second half starts
    // with the space, which a `**` cannot open onto, so the mark
    // opens after it.
    expect(split).toMatchObject({ before: '**bold**', after: ' **text**' })

    result.current.editor?.destroy()
    unmountHook()
  })

  // Split adjacent to an inline atom (tag_ref). Caret BEFORE the atom:
  // the before-half holds the leading text, the after-half holds the atom and
  // the atom must round-trip as `#[ULID]`.
  it('splitAtCaret() before an inline atom keeps the atom whole on the after-half', async () => {
    const { result, unmount: unmountHook } = await setup()

    act(() => {
      // "hi " + tag_ref(ULID). The atom is a single inline atom node;
      // `#[ULID]` only parses to tag_ref when the id is a real 26-char ULID.
      result.current.mount('block-split-atom-before', 'hi #[01ARZ3NDEKTSV4RRFFQ69G5FAV]')
    })

    // Find the position of the tag_ref atom and place the caret right before it.
    const editor = result.current.editor as Editor
    let atomPos = -1
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name === 'tag_ref') atomPos = pos
      return true
    })
    expect(atomPos).toBeGreaterThan(0)
    act(() => {
      editor.commands.setTextSelection(atomPos)
    })

    const split = result.current.splitAtCaret()
    expect(split?.before).toBe('hi ')
    expect(split?.after).toBe('#[01ARZ3NDEKTSV4RRFFQ69G5FAV]')

    result.current.editor?.destroy()
    unmountHook()
  })

  // Split adjacent to an inline atom (tag_ref). Caret AFTER the atom:
  // the before-half holds the atom (round-tripping as `#[ULID]`), the
  // after-half holds the trailing text.
  it('splitAtCaret() after an inline atom keeps the atom whole on the before-half', async () => {
    const { result, unmount: unmountHook } = await setup()

    act(() => {
      result.current.mount('block-split-atom-after', '#[01ARZ3NDEKTSV4RRFFQ69G5FAV] bye')
    })

    // Position right after the atom: atom occupies one position, so caret = pos+1.
    const editor = result.current.editor as Editor
    let atomPos = -1
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name === 'tag_ref') atomPos = pos
      return true
    })
    expect(atomPos).toBeGreaterThanOrEqual(0)
    act(() => {
      editor.commands.setTextSelection(atomPos + 1)
    })

    const split = result.current.splitAtCaret()
    expect(split?.before).toBe('#[01ARZ3NDEKTSV4RRFFQ69G5FAV]')
    expect(split?.after).toBe(' bye')

    result.current.editor?.destroy()
    unmountHook()
  })

  it('mount() → unmount() returns null for unchanged content', async () => {
    const { result, unmount: unmountHook } = await setup()

    act(() => {
      result.current.mount('block-3', 'unchanged text')
    })

    let delta: string | null = null
    act(() => {
      delta = result.current.unmount()
    })

    expect(delta).toBeNull()
    expect(result.current.activeBlockId).toBeNull()
    expect(result.current.originalMarkdown).toBe('')

    result.current.editor?.destroy()
    unmountHook()
  })

  it('mount() → edit → unmount() returns changed markdown', async () => {
    const { result, unmount: unmountHook } = await setup()

    act(() => {
      result.current.mount('block-4', 'original')
    })

    // Modify editor content directly via commands
    act(() => {
      ;(result.current.editor as Editor).commands.setContent({
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'modified' }] }],
      })
    })

    let delta: string | null = null
    act(() => {
      delta = result.current.unmount()
    })

    expect(delta).toBe('modified')

    result.current.editor?.destroy()
    unmountHook()
  })

  // A block read as typed classifies against a text holding nothing typed but
  // is stored as mounted: left untouched it reports its text for the flush to
  // classify, and cleared it reports the clear, which equals that baseline.
  it('readAsTyped() moves only the classification baseline', async () => {
    const { result, unmount: unmountHook } = await setup()
    const mountTyped = () => {
      act(() => {
        result.current.mount('block-typed', 'status:: done')
        result.current.readAsTyped('')
      })
    }
    let delta: string | null = null

    mountTyped()
    expect(result.current.originalMarkdown).toBe('')
    expect(result.current.storedMarkdown).toBe('status:: done')
    act(() => {
      delta = result.current.unmount()
    })
    expect(delta).toBe('status:: done')

    mountTyped()
    act(() => {
      ;(result.current.editor as Editor).commands.clearContent()
    })
    act(() => {
      delta = result.current.unmount()
    })
    expect(delta).toBe('')

    result.current.editor?.destroy()
    unmountHook()
  })

  it('mountCount counts the mounts, not a commit', async () => {
    const { result, unmount: unmountHook } = await setup()
    act(() => result.current.mount('block-1', 'one'))
    const first = result.current.mountCount
    act(() => result.current.markCommitted('one two'))
    expect(result.current.mountCount).toBe(first)

    act(() => result.current.mount('block-1', '# one'))
    expect(result.current.mountCount).toBe(first + 1)

    result.current.editor?.destroy()
    unmountHook()
  })

  it('mount() clears previous undo history (cannot undo after mount)', async () => {
    const { result, unmount: unmountHook } = await setup()

    // First mount — type something to create undo history
    act(() => {
      result.current.mount('block-5', 'start')
    })

    act(() => {
      ;(result.current.editor as Editor).commands.insertContent(' added')
    })

    expect((result.current.editor as Editor).can().undo()).toBe(true)

    // Unmount then mount again — undo history should be cleared
    act(() => {
      result.current.unmount()
    })

    act(() => {
      result.current.mount('block-6', 'fresh content')
    })

    expect((result.current.editor as Editor).can().undo()).toBe(false)

    result.current.editor?.destroy()
    unmountHook()
  })

  // (c) — Pattern-C ref plumbing for searchBlockRefs.
  //
  // Before the fix, BlockRefPicker.configure({ items: searchBlockRefsRef.current })
  // captured the .current value at configure time, so subsequent re-renders
  // with a fresh searchBlockRefs callback never reached the picker. The fix
  // wraps the read in a closure: items: (q) => searchBlockRefsRef.current(q),
  // which dereferences .current at CALL time. This test verifies that.
  it('searchBlockRefs callback is read fresh at call time (no stale closure)', async () => {
    const fn1 = vi.fn().mockResolvedValue([{ id: 'B1', label: 'one' }])
    const fn2 = vi.fn().mockResolvedValue([{ id: 'B2', label: 'two' }])

    const {
      result,
      rerender,
      unmount: unmountHook,
    } = renderHook(
      ({ searchBlockRefs }: { searchBlockRefs: typeof fn1 }) =>
        useRovingEditor({ searchBlockRefs }),
      { initialProps: { searchBlockRefs: fn1 } },
    )
    await waitFor(() => expect(result.current.editor).not.toBeNull())

    // Re-render with a different callback. The ref-update at line 281 of
    // use-roving-editor.ts will swap searchBlockRefsRef.current to fn2.
    rerender({ searchBlockRefs: fn2 })

    // Look up the BlockRefPicker extension on the live editor instance and
    // invoke the configured items option directly — this is the same path
    // the suggestion plugin's items wrapper takes (see block-ref-picker.ts
    // addProseMirrorPlugins → items). If the closure reads .current at call
    // time, fn2 is invoked; if it captured a stale reference, fn1 fires.
    const ext = (result.current.editor as Editor).extensionManager.extensions.find(
      (e) => e.name === 'blockRefPicker',
    )
    expect(ext).toBeDefined()
    const items = ext?.options.items as (q: string) => Promise<unknown>
    await items('hello')

    expect(fn2).toHaveBeenCalledWith('hello')
    expect(fn1).not.toHaveBeenCalled()

    result.current.editor?.destroy()
    unmountHook()
  })

  // Pattern-C ref plumbing for the remaining 4 picker callbacks
  // (searchTags, searchPages, searchSlashCommands, searchPropertyKeys).
  // Mirrors the searchBlockRefs test above: re-render with a fresh callback,
  // invoke the configured items option directly, and verify the new callback
  // fires (i.e. the closure dereferences .current at call time).

  it('searchTags callback is read fresh at call time (no stale closure)', async () => {
    const fn1 = vi.fn().mockResolvedValue([{ id: 'T1', label: 'one' }])
    const fn2 = vi.fn().mockResolvedValue([{ id: 'T2', label: 'two' }])

    const {
      result,
      rerender,
      unmount: unmountHook,
    } = renderHook(
      ({ searchTags }: { searchTags: typeof fn1 }) => useRovingEditor({ searchTags }),
      { initialProps: { searchTags: fn1 } },
    )
    await waitFor(() => expect(result.current.editor).not.toBeNull())

    rerender({ searchTags: fn2 })

    const ext = (result.current.editor as Editor).extensionManager.extensions.find(
      (e) => e.name === 'atTagPicker',
    )
    expect(ext).toBeDefined()
    const items = ext?.options.items as (q: string) => Promise<unknown>
    await items('hello')

    expect(fn2).toHaveBeenCalledWith('hello')
    expect(fn1).not.toHaveBeenCalled()

    result.current.editor?.destroy()
    unmountHook()
  })

  it('searchPages callback is read fresh at call time (no stale closure)', async () => {
    const fn1 = vi.fn().mockResolvedValue([{ id: 'P1', label: 'one' }])
    const fn2 = vi.fn().mockResolvedValue([{ id: 'P2', label: 'two' }])

    const {
      result,
      rerender,
      unmount: unmountHook,
    } = renderHook(
      ({ searchPages }: { searchPages: typeof fn1 }) => useRovingEditor({ searchPages }),
      { initialProps: { searchPages: fn1 } },
    )
    await waitFor(() => expect(result.current.editor).not.toBeNull())

    rerender({ searchPages: fn2 })

    const ext = (result.current.editor as Editor).extensionManager.extensions.find(
      (e) => e.name === 'blockLinkPicker',
    )
    expect(ext).toBeDefined()
    const items = ext?.options.items as (q: string) => Promise<unknown>
    await items('hello')

    expect(fn2).toHaveBeenCalledWith('hello')
    expect(fn1).not.toHaveBeenCalled()

    result.current.editor?.destroy()
    unmountHook()
  })

  it('searchSlashCommands callback is read fresh at call time (no stale closure)', async () => {
    const fn1 = vi.fn().mockResolvedValue([{ id: 'S1', label: 'one' }])
    const fn2 = vi.fn().mockResolvedValue([{ id: 'S2', label: 'two' }])

    const {
      result,
      rerender,
      unmount: unmountHook,
    } = renderHook(
      ({ searchSlashCommands }: { searchSlashCommands: typeof fn1 }) =>
        useRovingEditor({ searchSlashCommands }),
      { initialProps: { searchSlashCommands: fn1 } },
    )
    await waitFor(() => expect(result.current.editor).not.toBeNull())

    rerender({ searchSlashCommands: fn2 })

    const ext = (result.current.editor as Editor).extensionManager.extensions.find(
      (e) => e.name === 'slashCommand',
    )
    expect(ext).toBeDefined()
    const items = ext?.options.items as (q: string) => Promise<unknown>
    await items('hello')

    expect(fn2).toHaveBeenCalledWith('hello')
    expect(fn1).not.toHaveBeenCalled()

    result.current.editor?.destroy()
    unmountHook()
  })

  it('searchPropertyKeys callback is read fresh at call time (no stale closure)', async () => {
    const fn1 = vi.fn().mockResolvedValue([{ id: 'K1', label: 'one' }])
    const fn2 = vi.fn().mockResolvedValue([{ id: 'K2', label: 'two' }])

    const {
      result,
      rerender,
      unmount: unmountHook,
    } = renderHook(
      ({ searchPropertyKeys }: { searchPropertyKeys: typeof fn1 }) =>
        useRovingEditor({ searchPropertyKeys }),
      { initialProps: { searchPropertyKeys: fn1 } },
    )
    await waitFor(() => expect(result.current.editor).not.toBeNull())

    rerender({ searchPropertyKeys: fn2 })

    const ext = (result.current.editor as Editor).extensionManager.extensions.find(
      (e) => e.name === 'propertyPicker',
    )
    expect(ext).toBeDefined()
    const items = ext?.options.items as (q: string) => Promise<unknown>
    await items('hello')

    expect(fn2).toHaveBeenCalledWith('hello')
    expect(fn1).not.toHaveBeenCalled()

    result.current.editor?.destroy()
    unmountHook()
  })

  // The mark shortcuts follow the parser's flanking rule as typed.
  it.each([
    ['5 * 3 = 15 and 2 *', [['5 * 3 = 15 and 2 *', []]]],
    ['a ** b **', [['a ** b **', []]]],
    ['a ~~ b ~~', [['a ~~ b ~~', []]]],
    ['x == y and y ==', [['x == y and y ==', []]]],
    [
      'see *word*',
      [
        ['see ', []],
        ['word', ['italic']],
      ],
    ],
  ])('typing %j formats only a delimiter that flanks', async (typed, expected) => {
    const { result, unmount: unmountHook } = await setup()
    const editor = result.current.editor as Editor
    const last = typed.slice(-1)
    editor.commands.insertContent(typed.slice(0, -1))
    const { from } = editor.state.selection
    const handled = editor.view.someProp('handleTextInput', (f) =>
      f(editor.view, from, from, last, () => editor.state.tr.insertText(last, from)),
    )
    if (!handled) editor.commands.insertContent(last)

    const runs: Array<[string, string[]]> = []
    editor.state.doc.child(0).forEach((node) => {
      runs.push([node.text ?? '', node.marks.map((m) => m.type.name)])
    })
    expect(runs).toEqual(expected)

    editor.destroy()
    unmountHook()
  })
})

// -- suggestion-exit dispatch error handling ----------------------
//
// The suggestion-exit dispatch in mount() (use-roving-editor.ts:~397) can
// throw when the editor view is torn down between block-switch frames. The
// catch path must abort BEFORE the subsequent replaceDocSilently() runs,
// since that would corrupt plugin state. isDestroyed distinguishes the
// expected race (debug) from an unexpected throw on a live view (warn).

describe('mount() suggestion-exit dispatch error handling', () => {
  async function setup() {
    const hook = renderHook(() => useRovingEditor())
    await waitFor(() => expect(hook.result.current.editor).not.toBeNull())
    return hook
  }

  it('logs debug and aborts (no replaceDocSilently) when dispatch throws on a destroyed view', async () => {
    const debugSpy = vi.spyOn(logger, 'debug').mockImplementation(() => {})
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {})

    const { result, unmount: unmountHook } = await setup()
    const editor = result.current.editor as Editor

    // schema.nodeFromJSON is only called from replaceDocSilently — use it as
    // a witness that the post-dispatch code path did NOT run.
    const nodeFromJsonSpy = vi.spyOn(editor.schema, 'nodeFromJSON')

    // Make the suggestion-exit dispatch throw, and pretend the view is gone.
    vi.spyOn(editor.view, 'dispatch').mockImplementationOnce(() => {
      throw new Error('view torn down')
    })
    Object.defineProperty(editor.view, 'isDestroyed', {
      value: true,
      configurable: true,
    })

    act(() => {
      result.current.mount('block-destroyed', 'hello world')
    })

    expect(nodeFromJsonSpy).not.toHaveBeenCalled()
    expect(debugSpy).toHaveBeenCalledWith(
      'editor',
      'suggestion-exit dispatch on destroyed view; aborting',
      expect.objectContaining({ error: 'view torn down' }),
    )
    expect(warnSpy).not.toHaveBeenCalled()

    debugSpy.mockRestore()
    warnSpy.mockRestore()
    editor.destroy()
    unmountHook()
  })

  it('logs warn and aborts (no replaceDocSilently) when dispatch throws on a live view', async () => {
    const debugSpy = vi.spyOn(logger, 'debug').mockImplementation(() => {})
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {})

    const { result, unmount: unmountHook } = await setup()
    const editor = result.current.editor as Editor

    const nodeFromJsonSpy = vi.spyOn(editor.schema, 'nodeFromJSON')

    const err = new Error('unexpected dispatch failure')
    vi.spyOn(editor.view, 'dispatch').mockImplementationOnce(() => {
      throw err
    })
    Object.defineProperty(editor.view, 'isDestroyed', {
      value: false,
      configurable: true,
    })

    act(() => {
      result.current.mount('block-live', 'hello world')
    })

    expect(nodeFromJsonSpy).not.toHaveBeenCalled()
    expect(warnSpy).toHaveBeenCalledWith(
      'editor',
      'suggestion-exit dispatch threw; aborting replaceDocSilently',
      undefined,
      err,
    )

    debugSpy.mockRestore()
    warnSpy.mockRestore()
    editor.destroy()
    unmountHook()
  })

  it('runs replaceDocSilently on the happy path when dispatch succeeds', async () => {
    const { result, unmount: unmountHook } = await setup()
    const editor = result.current.editor as Editor

    // schema.nodeFromJSON is the witness for replaceDocSilently running.
    const nodeFromJsonSpy = vi.spyOn(editor.schema, 'nodeFromJSON')

    act(() => {
      result.current.mount('block-happy', 'hello world')
    })

    expect(nodeFromJsonSpy).toHaveBeenCalled()

    editor.destroy()
    unmountHook()
  })
})

// -- #727 — roving-editor lifecycle hardening ---------------------------------
//
// (1) mount-abort mis-attribution: a mount aborted by a throwing suggestion-exit
//     dispatch must NOT leave activeBlockId/originalMarkdown pointing at the new
//     block while the document still holds the old block's content.
// (2) unguarded unmount dispatch: a throw from unmount()'s suggestion-exit
//     dispatch must NOT escape unmount() and skip the serialize-with-fallback.

describe('#727 mount-abort mis-attribution', () => {
  async function setup() {
    const hook = renderHook(() => useRovingEditor())
    await waitFor(() => expect(hook.result.current.editor).not.toBeNull())
    return hook
  }

  it('aborted mount keeps the PRIOR block id + original markdown (not the new block)', async () => {
    const debugSpy = vi.spyOn(logger, 'debug').mockImplementation(() => {})
    const { result, unmount: unmountHook } = await setup()
    const editor = result.current.editor as Editor

    // First mount succeeds → identity is block-A.
    act(() => {
      result.current.mount('block-A', 'alpha content')
    })
    expect(result.current.activeBlockId).toBe('block-A')
    expect(result.current.originalMarkdown).toBe('alpha content')

    // Second mount aborts: suggestion-exit dispatch throws on a destroyed view.
    vi.spyOn(editor.view, 'dispatch').mockImplementationOnce(() => {
      throw new Error('view torn down')
    })
    Object.defineProperty(editor.view, 'isDestroyed', { value: true, configurable: true })

    act(() => {
      result.current.mount('block-B', 'beta content')
    })

    // The aborted mount must NOT have re-attributed identity to block-B —
    // otherwise the next flush serializes block-A's doc under block-B's id.
    expect(result.current.activeBlockId).toBe('block-A')
    expect(result.current.originalMarkdown).toBe('alpha content')

    debugSpy.mockRestore()
    Object.defineProperty(editor.view, 'isDestroyed', { value: false, configurable: true })
    editor.destroy()
    unmountHook()
  })

  it('successful mount DOES commit the new block id + original markdown', async () => {
    const { result, unmount: unmountHook } = await setup()

    act(() => {
      result.current.mount('block-A', 'alpha')
    })
    act(() => {
      result.current.mount('block-B', 'beta')
    })

    expect(result.current.activeBlockId).toBe('block-B')
    expect(result.current.originalMarkdown).toBe('beta')

    result.current.editor?.destroy()
    unmountHook()
  })
})

describe('#727 unmount suggestion-exit dispatch is guarded', () => {
  async function setup() {
    const hook = renderHook(() => useRovingEditor())
    await waitFor(() => expect(hook.result.current.editor).not.toBeNull())
    return hook
  }

  it('a throwing suggestion-exit dispatch does NOT escape unmount — serialize + reset still run', async () => {
    const debugSpy = vi.spyOn(logger, 'debug').mockImplementation(() => {})
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {})
    const { result, unmount: unmountHook } = await setup()
    const editor = result.current.editor as Editor

    act(() => {
      result.current.mount('block-1', 'original')
    })
    // Edit so there is content to capture if the serialize path is reached.
    act(() => {
      editor.commands.setContent({
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'edited' }] }],
      })
    })

    // unmount() dispatches twice: (1) suggestion-exit, (2) replaceDocSilently in
    // the finally. Make ONLY the first throw (on a live view → warn path).
    Object.defineProperty(editor.view, 'isDestroyed', { value: false, configurable: true })
    vi.spyOn(editor.view, 'dispatch').mockImplementationOnce(() => {
      throw new Error('exit dispatch boom')
    })

    let returned: string | null = null
    let threw = false
    act(() => {
      try {
        returned = result.current.unmount()
      } catch {
        threw = true
      }
    })

    // The throw was swallowed — unmount() did NOT propagate it.
    expect(threw).toBe(false)
    // The serialize ran and captured the edit (data-loss protection intact).
    expect(returned).toBe('edited')
    // Refs were reset in the finally despite the earlier throw.
    expect(result.current.activeBlockId).toBeNull()
    expect(result.current.originalMarkdown).toBe('')
    // The live-view throw was logged at warn (not debug).
    expect(warnSpy).toHaveBeenCalledWith(
      'editor',
      'unmount suggestion-exit dispatch threw; continuing to serialize',
      undefined,
      expect.any(Error),
    )

    debugSpy.mockRestore()
    warnSpy.mockRestore()
    editor.destroy()
    unmountHook()
  })

  it('logs debug (not warn) when the throwing view is destroyed, and still resets', async () => {
    const debugSpy = vi.spyOn(logger, 'debug').mockImplementation(() => {})
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {})
    const { result, unmount: unmountHook } = await setup()
    const editor = result.current.editor as Editor

    act(() => {
      result.current.mount('block-1', 'original')
    })

    Object.defineProperty(editor.view, 'isDestroyed', { value: true, configurable: true })
    vi.spyOn(editor.view, 'dispatch').mockImplementationOnce(() => {
      throw new Error('view torn down')
    })

    act(() => {
      result.current.unmount()
    })

    expect(debugSpy).toHaveBeenCalledWith(
      'editor',
      'unmount suggestion-exit dispatch on destroyed view; continuing',
      expect.objectContaining({ error: 'view torn down' }),
    )
    expect(warnSpy).not.toHaveBeenCalledWith(
      'editor',
      'unmount suggestion-exit dispatch threw; continuing to serialize',
      undefined,
      expect.anything(),
    )
    expect(result.current.activeBlockId).toBeNull()

    debugSpy.mockRestore()
    warnSpy.mockRestore()
    Object.defineProperty(editor.view, 'isDestroyed', { value: false, configurable: true })
    editor.destroy()
    unmountHook()
  })
})

// -- cleanupOrphanedPopups runs on host-component unmount -------

describe('  host-unmount popup sweep', () => {
  it('calls cleanupOrphanedPopups exactly once when the host component unmounts', async () => {
    // Plant an orphan popup so cleanupOrphanedPopups has visible work to
    // do — the function `.querySelectorAll('.suggestion-popup')`s the
    // body and removes any matches.
    const orphan = document.createElement('div')
    orphan.classList.add('suggestion-popup')
    document.body.append(orphan)
    expect(document.querySelectorAll('.suggestion-popup').length).toBe(1)

    const hook = renderHook(() => useRovingEditor())
    await waitFor(() => expect(hook.result.current.editor).not.toBeNull())

    // Pre-unmount sanity: the planted orphan still exists. The hook
    // does NOT call `cleanupOrphanedPopups` during normal mount.
    expect(document.querySelectorAll('.suggestion-popup').length).toBe(1)

    hook.result.current.editor?.destroy()
    hook.unmount()

    // The unmount-cleanup useEffect ran cleanupOrphanedPopups, sweeping
    // the orphan. (The body never touched it during normal lifecycle.)
    expect(document.querySelectorAll('.suggestion-popup').length).toBe(0)
  })
})

// -- #711: canonicalization-as-edit (focus+blur with zero edits) ---------------
//
// `mount` parses the stored markdown, `unmount` re-serializes it, and the
// serializer canonicalizes (`3.` → `1.`, `_em_` → `*em*`, …). The old
// `changed: newMarkdown !== originalMarkdown` therefore persisted a rewrite
// on every focus+blur of a non-canonical block. `computeContentDelta` is the
// single gate `unmount()` uses to decide persistence (changed → markdown,
// unchanged → null), so these pin the no-persist contract at that gate.

describe('computeContentDelta — canonicalization is not an edit (#711)', () => {
  it('no-edit blur on `3. buy milk` / `9. eggs` does NOT persist (serializer renumbers to 4.)', () => {
    const original = '3. buy milk\n9. eggs'
    // Focus+blur with zero edits: the doc is exactly parse(original).
    const delta = computeContentDelta(original, parse(original) as DocNode)
    // The serializer DOES canonicalize…
    expect(delta.newMarkdown).toBe('3. buy milk\n4. eggs')
    // …but that is not an edit.
    expect(delta.changed).toBe(false)
  })

  it('no-edit blur on underscore emphasis does NOT persist (`_em_` → `*em*`)', () => {
    const original = 'some _emphasis_ here'
    const delta = computeContentDelta(original, parse(original) as DocNode)
    expect(delta.newMarkdown).toBe('some *emphasis* here')
    expect(delta.changed).toBe(false)
  })

  it('no-edit blur through a REAL editor mount does NOT persist', () => {
    const editor = new Editor({
      element: document.createElement('div'),
      extensions: [Document, Paragraph, Text, Bold],
      content: { type: 'doc', content: [{ type: 'paragraph' }] },
    })
    try {
      const original = 'keep __calm__ and carry on'
      // Same path as mount(): parse → replaceDocSilently.
      replaceDocSilently(editor, parse(original) as unknown as Record<string, unknown>)
      // Blur with zero edits: serialize what the editor holds.
      const delta = computeContentDelta(original, editor.getJSON() as DocNode)
      expect(delta.changed).toBe(false)
    } finally {
      editor.destroy()
    }
  })

  it('control: a real edit IS persisted even when the original canonicalizes', () => {
    const original = '3. buy milk\n9. eggs'
    const delta = computeContentDelta(original, parse('3. buy oat milk\n9. eggs') as DocNode)
    expect(delta.changed).toBe(true)
    expect(delta.newMarkdown).toBe('3. buy oat milk\n4. eggs')
  })

  it('control: a real edit through a REAL editor is persisted', () => {
    const editor = new Editor({
      element: document.createElement('div'),
      extensions: [Document, Paragraph, Text, Bold],
      content: { type: 'doc', content: [{ type: 'paragraph' }] },
    })
    try {
      const original = 'keep __calm__ and carry on'
      replaceDocSilently(editor, parse(original) as unknown as Record<string, unknown>)
      editor.commands.focus('end')
      editor.commands.insertContent(' please')
      const delta = computeContentDelta(original, editor.getJSON() as DocNode)
      expect(delta.changed).toBe(true)
      expect(delta.newMarkdown).toBe('keep **calm** and carry on please')
    } finally {
      editor.destroy()
    }
  })

  it('identical round-trip stays unchanged without invoking the canonical compare', () => {
    const original = 'plain text'
    const delta = computeContentDelta(original, parse(original) as DocNode)
    expect(delta.changed).toBe(false)
    expect(delta.newMarkdown).toBe('plain text')
  })
})

// -- #710-5 follow-through: hard breaks don't split the block on blur ----------

describe('shouldSplitOnBlur — hard breaks (#710-5, #5160 D2)', () => {
  it('returns false for a Shift+Enter hard break in either spelling', () => {
    // Both the legacy marker and the bare newline parse back to a SINGLE
    // paragraph block.
    expect(shouldSplitOnBlur('first\\\nsecond', '')).toBe(false)
    expect(shouldSplitOnBlur('first\nsecond', '')).toBe(false)
  })

  it('still returns true for a genuine two-paragraph separator', () => {
    expect(shouldSplitOnBlur('first\n\nsecond', '')).toBe(true)
  })
})

// The `update` handler is a PURE SIGNAL: it fires the registered
// callback synchronously on every keystroke WITHOUT serializing the document
// (the per-frame `getJSON()` + `serialize(...)` that taxed typing latency is
// gone). Consumers serialize on demand at debounce-fire / flush time via
// `getMarkdown()`. These tests drive a real editor and assert that the signal
// carries no markdown and that no serialize runs on the typing hot path.
describe('#2938 — update handler is a pure change signal (renderHook)', () => {
  async function setup() {
    const hook = renderHook(() => useRovingEditor())
    await waitFor(() => expect(hook.result.current.editor).not.toBeNull())
    return hook
  }

  it('fires synchronously on each edit, carrying NO markdown and running NO serialize', async () => {
    const { result, unmount: unmountHook } = await setup()
    const onUpdate = vi.fn()
    act(() => {
      result.current.setOnUpdate(onUpdate)
      result.current.mount('block-1', 'hello')
    })

    const editor = result.current.editor as Editor
    // Serializes during mount (parse only, no serialize) are irrelevant; reset
    // so we measure ONLY the typing hot path.
    mockedSerialize.mockClear()
    onUpdate.mockClear()

    // Three keystrokes — each fires one `update` event.
    act(() => {
      editor.commands.insertContent('a')
      editor.commands.insertContent('b')
      editor.commands.insertContent('c')
    })

    // The signal fired SYNCHRONOUSLY once per update (no rAF coalescing) and
    // carried NO argument — and, crucially, NOTHING was serialized on the way.
    expect(onUpdate).toHaveBeenCalledTimes(3)
    expect(onUpdate.mock.calls[0]).toHaveLength(0)
    expect(mockedSerialize).not.toHaveBeenCalled()

    editor.destroy()
    unmountHook()
  })

  it('detaches the signal on unmount (no fire after teardown)', async () => {
    const { result, unmount: unmountHook } = await setup()
    const onUpdate = vi.fn()
    act(() => {
      result.current.setOnUpdate(onUpdate)
      result.current.mount('block-1', 'hello')
    })

    const editor = result.current.editor as Editor
    act(() => {
      editor.commands.insertContent('x')
    })
    expect(onUpdate).toHaveBeenCalled()
    onUpdate.mockClear()

    // Unmount detaches the `update` listener...
    act(() => {
      result.current.unmount()
    })
    // ...so further edits to the (now reset) editor emit no signal.
    act(() => {
      editor.commands.insertContent('y')
    })
    expect(onUpdate).not.toHaveBeenCalled()

    editor.destroy()
    unmountHook()
  })

  it('does not signal for the outgoing block on a doc-swap mount (no unmount)', async () => {
    const { result, unmount: unmountHook } = await setup()
    const onUpdate = vi.fn()
    act(() => {
      result.current.setOnUpdate(onUpdate)
      result.current.mount('block-1', 'hello')
    })

    const editor = result.current.editor as Editor
    onUpdate.mockClear()

    // Re-mount a different block WITHOUT a preceding unmount (the consumer can
    // reach mount with activeBlockId stale/null). mount() detaches the listener
    // during the doc swap, so the swap's internal transactions emit no signal.
    act(() => {
      result.current.mount('block-2', 'world')
    })
    expect(onUpdate).not.toHaveBeenCalled()

    // Sanity: the new block still signals on a real edit.
    act(() => {
      editor.commands.insertContent('!')
    })
    expect(onUpdate).toHaveBeenCalledTimes(1)

    editor.destroy()
    unmountHook()
  })
})

// -- Code block node view ⇄ renderHTML parity --------------------------
//
// The non-mermaid code block is rendered by a hand-written node view (#4312 —
// a React node view froze the editor on mobile). That node view used to
// reproduce `CodeBlockLowlight`'s `renderHTML` by hand, justified by "the
// extension is configured with `lowlight` only, so no extra `HTMLAttributes` are
// in play" — true at the time, and checked by nothing. The moment someone adds
// an `HTMLAttributes` entry to `CodeBlockWithShortcut.configure({…})`, or an
// `addGlobalAttributes` rule touching `codeBlock`, the on-screen DOM and the
// serialized HTML disagree and copy/paste + export silently diverge from what
// the editor shows.
//
// These tests supply exactly those two inputs. They pass only because the node
// view derives its DOM from `this.type.spec.toDOM` (the compiled `renderHTML`);
// a node view that hand-builds `<pre><code class="language-x">` fails every one
// of them, which is the point — a test that only pins today's output would not.

describe('code block node view derives its DOM from the node spec', () => {
  let editor: Editor

  afterEach(() => {
    editor?.destroy()
  })

  /** Contributes a global attribute that renders onto every `codeBlock`. */
  const LabelledCodeBlock = Extension.create({
    name: 'labelledCodeBlock',
    addGlobalAttributes() {
      return [
        {
          types: ['codeBlock'],
          attributes: {
            codeLabel: {
              default: 'snippet',
              renderHTML: (attributes: Record<string, unknown>) => ({
                'data-code-label': attributes['codeLabel'],
              }),
            },
          },
        },
      ]
    },
  })

  it("the live <pre> carries the extension's configured HTMLAttributes", () => {
    editor = createCodeBlockEditor({ HTMLAttributes: { 'data-code-block': 'yes' } })

    const pre = editor.view.dom.querySelector('pre')
    expect(pre?.getAttribute('data-code-block')).toBe('yes')
  })

  it('the live <pre> carries a global attribute contributed for codeBlock', () => {
    editor = createCodeBlockEditor({}, [LabelledCodeBlock])

    const pre = editor.view.dom.querySelector('pre')
    expect(pre?.getAttribute('data-code-label')).toBe('snippet')
  })

  it('the live DOM and the serialized HTML agree attribute-for-attribute', () => {
    editor = createCodeBlockEditor({ HTMLAttributes: { 'data-code-block': 'yes' } }, [
      LabelledCodeBlock,
    ])

    // `getHTML()` runs the schema's own DOMSerializer — the copy/paste and
    // export path — so this compares the node view against the real thing
    // rather than against another copy of the same assumption.
    const serialized = new DOMParser().parseFromString(editor.getHTML(), 'text/html')
    const livePre = editor.view.dom.querySelector('pre')
    const serializedPre = serialized.querySelector('pre')

    expect(attributesOf(livePre)).toEqual(attributesOf(serializedPre))
    expect(attributesOf(livePre?.querySelector('code'))).toEqual(
      attributesOf(serializedPre?.querySelector('code')),
    )
  })

  it('a language-less block emits no class attribute at all (class: null parity)', () => {
    editor = createCodeBlockEditor({}, [], null)

    const code = editor.view.dom.querySelector('pre > code')
    // `renderHTML` passes `class: null`, which emits NO attribute — a
    // hand-written `className = ''` would leave `<code class="">` on screen
    // where a re-parse of the serialized HTML produces a bare `<code>`.
    expect(code?.hasAttribute('class')).toBe(false)
  })

  it('changing the language re-derives the class from the spec, and clearing it removes the attribute', () => {
    editor = createCodeBlockEditor({}, [], 'javascript')
    const code = () => editor.view.dom.querySelector('pre > code')
    expect(code()?.getAttribute('class')).toBe('language-javascript')

    // An attribute-only edit on the SAME node type — the transition the node
    // view's `update()` has to handle itself.
    editor.commands.updateAttributes('codeBlock', { language: 'rust' })
    expect(code()?.getAttribute('class')).toBe('language-rust')

    editor.commands.updateAttributes('codeBlock', { language: null })
    expect(code()?.hasAttribute('class')).toBe(false)
  })
})

// -- The <pre> keeps following the spec after mount --------------------
//
// #4316 (above) made the FIRST render spec-derived. `update()` then re-derived
// only the content hole — the `<code>` — so a global attribute that renders onto
// the outer `<pre>` AND derives from a mutable node attribute was correct at
// mount and stale forever after: the node changes, the `<code>` re-syncs, the
// `<pre>` keeps its mount-time value. `language` happens to render onto the
// `<code>`, which is the only reason #4316's own tests did not catch it.
//
// The `<pre>` cannot be swept the way the `<code>` is, because after mount it is
// SHARED with prosemirror-view (node decorations, `ProseMirror-selectednode`).
// The last two tests here pin that half: they pass against the token/property
// diff and fail against the "allowlist of names + setAttribute" reading, because
// `class` and `style` are merged into rather than owned.
describe('code block node view re-syncs the <pre> after an attribute-only edit', () => {
  let editor: Editor

  afterEach(() => {
    editor?.destroy()
  })

  /**
   * A global attribute that renders onto the `<pre>` (everything
   * `addGlobalAttributes` contributes reaches `renderHTML`'s `HTMLAttributes`,
   * which `CodeBlock` spreads onto the outer element) and derives from a
   * MUTABLE node attribute — the exact shape #4356 is about. `language`, the
   * only attribute the app's own UI changes today, renders onto the `<code>`.
   */
  const LabelledCodeBlock = Extension.create({
    name: 'labelledCodeBlock',
    addGlobalAttributes() {
      return [
        {
          types: ['codeBlock'],
          attributes: {
            codeLabel: {
              default: 'snippet',
              renderHTML: (attributes: Record<string, unknown>) => ({
                'data-code-label': attributes['codeLabel'],
              }),
            },
          },
        },
      ]
    },
  })

  /** As above, but rendering into the SHARED `class` attribute. */
  const ClassLabelledCodeBlock = Extension.create({
    name: 'classLabelledCodeBlock',
    addGlobalAttributes() {
      return [
        {
          types: ['codeBlock'],
          attributes: {
            codeLabel: {
              default: 'snippet',
              renderHTML: (attributes: Record<string, string | null>) => ({
                // `null` for a cleared attribute, mirroring `CodeBlock`'s own
                // `class: node.attrs.language ? … : null` — `renderSpec` emits
                // no attribute at all for a null value.
                class: attributes['codeLabel'] == null ? null : `label-${attributes['codeLabel']}`,
              }),
            },
          },
        },
      ]
    },
  })

  /** As above, but rendering into the SHARED `style` attribute. */
  const AccentedCodeBlock = Extension.create({
    name: 'accentedCodeBlock',
    addGlobalAttributes() {
      return [
        {
          types: ['codeBlock'],
          attributes: {
            accent: {
              default: 'red',
              renderHTML: (attributes: Record<string, string | null>) => ({
                style: attributes['accent'] == null ? null : `color: ${attributes['accent']}`,
              }),
            },
          },
        },
      ]
    },
  })

  /**
   * A global attribute that renders NOTHING while its node attribute is null —
   * so the spec does not produce `data-late` at mount and only starts on a
   * later render. The shape the rolling `specAttrs` exists for.
   */
  const LateLabelledCodeBlock = Extension.create({
    name: 'lateLabelledCodeBlock',
    addGlobalAttributes() {
      return [
        {
          types: ['codeBlock'],
          attributes: {
            lateLabel: {
              default: null,
              renderHTML: (attributes: Record<string, string | null>) =>
                attributes['lateLabel'] == null ? {} : { 'data-late': attributes['lateLabel'] },
            },
          },
        },
      ]
    },
  })

  /**
   * A REAL node decoration — the production writer the sync has to coexist
   * with, rather than a hand-written token standing in for one. Carries one
   * attribute in each of the three namespaces the sync treats differently:
   * a plain name, a `class` token, a `style` property.
   */
  const DecoratedCodeBlock = Extension.create({
    name: 'decoratedCodeBlock',
    addProseMirrorPlugins() {
      return [
        new Plugin({
          key: new PluginKey('codeBlockTestDecorations'),
          props: {
            decorations(state) {
              const decorations: Decoration[] = []
              state.doc.descendants((node, pos) => {
                if (node.type.name !== 'codeBlock') return
                decorations.push(
                  Decoration.node(pos, pos + node.nodeSize, {
                    'data-deco': 'yes',
                    class: 'deco-class',
                  }),
                )
              })
              return DecorationSet.create(state.doc, decorations)
            },
          },
        }),
      ]
    },
  })

  const livePre = (): HTMLElement | null => editor.view.dom.querySelector('pre')

  it('a <pre>-rendered global attribute follows a change to the node attribute it derives from', () => {
    editor = createCodeBlockEditor({}, [LabelledCodeBlock])
    expect(livePre()?.getAttribute('data-code-label')).toBe('snippet')

    // Attribute-only edit on the SAME node type: `update()` handles it, no
    // rebuild, so the `<pre>` is only correct if `update()` re-syncs it.
    editor.commands.updateAttributes('codeBlock', { codeLabel: 'renamed' })

    expect(livePre()?.getAttribute('data-code-label')).toBe('renamed')
  })

  it('a <pre> attribute the spec stops producing is removed, not left at its old value', () => {
    editor = createCodeBlockEditor({}, [LabelledCodeBlock])
    expect(livePre()?.hasAttribute('data-code-label')).toBe(true)

    // `renderHTML` yields `{'data-code-label': null}`, and `renderSpec` emits no
    // attribute for a null value — so the live `<pre>` must lose it too. The
    // other half of the pair: the test above pins the value CHANGING, this one
    // pins it GOING AWAY, which a set-only sync would leave stale.
    editor.commands.updateAttributes('codeBlock', { codeLabel: null })

    expect(livePre()?.hasAttribute('data-code-label')).toBe(false)
  })

  it('the live <pre> and the serialized HTML still agree after an attribute-only edit', () => {
    editor = createCodeBlockEditor({ HTMLAttributes: { 'data-code-block': 'yes' } }, [
      LabelledCodeBlock,
    ])
    editor.commands.updateAttributes('codeBlock', { codeLabel: 'renamed', language: 'rust' })

    // The same parity check #4316 pins at mount, re-run after the edit: this is
    // the invariant, and the two tests above are the two ways of breaking it.
    const serialized = new DOMParser().parseFromString(editor.getHTML(), 'text/html')
    expect(attributesOf(livePre())).toEqual(attributesOf(serialized.querySelector('pre')))
  })

  it('re-syncing the <pre> swaps the spec class token and leaves a foreign one alone', () => {
    editor = createCodeBlockEditor({ HTMLAttributes: { class: 'code-block' } }, [
      ClassLabelledCodeBlock,
    ])
    const pre = livePre() as HTMLElement
    expect(pre.className).toBe('code-block label-snippet')

    // Exactly what prosemirror-view's `selectNode` does — `nodeDOM.classList
    // .add('ProseMirror-selectednode')` — written directly rather than by
    // selecting the node, because `setNodeMarkup` (what `updateAttributes`
    // dispatches) remaps a NodeSelection to a TextSelection, so prosemirror-view
    // would deselect and drop the class on its own before this sync ever ran.
    // The rule under test is the sharing, not who wrote the token.
    pre.classList.add('ProseMirror-selectednode')

    editor.commands.updateAttributes('codeBlock', { codeLabel: 'renamed' })

    // `class` is a shared namespace: prosemirror-view adds and removes single
    // TOKENS there and, once decorations stop changing, `updateOuterDeco`
    // short-circuits and never re-applies them. A whole-attribute write of the
    // spec's `class` would drop this token with no second chance to restore it.
    expect(pre.classList.contains('ProseMirror-selectednode')).toBe(true)
    // …and the spec-owned tokens still track the node: the stale one gone, the
    // new one present, the static one untouched.
    expect(pre.classList.contains('label-renamed')).toBe(true)
    expect(pre.classList.contains('label-snippet')).toBe(false)
    expect(pre.classList.contains('code-block')).toBe(true)
  })

  it('re-syncing the <pre> updates the spec style property and leaves a foreign one alone', () => {
    editor = createCodeBlockEditor({}, [AccentedCodeBlock, LabelledCodeBlock])
    const pre = livePre() as HTMLElement
    expect(pre.style.color).toBe('red')

    // What `patchOuterDeco` does for a node decoration carrying a style: append
    // onto the SAME element's `cssText`. Written directly so the test pins the
    // sharing rule rather than a decoration plugin's own behaviour.
    pre.style.cssText += ';outline: 1px solid green'

    editor.commands.updateAttributes('codeBlock', { accent: 'blue' })

    expect(pre.style.color).toBe('blue')
    expect(pre.style.outline).toBe('green solid 1px')
  })

  it('a spec class/style that goes away leaves no empty attribute behind', () => {
    editor = createCodeBlockEditor({}, [ClassLabelledCodeBlock, AccentedCodeBlock])
    const pre = livePre() as HTMLElement
    expect(pre.getAttribute('class')).toBe('label-snippet')
    expect(pre.style.color).toBe('red')

    editor.commands.updateAttributes('codeBlock', { codeLabel: null, accent: null })

    // The other half of the token/property pair: removing the LAST spec token
    // empties `class`/`style` rather than deleting them, and `<pre class="">`
    // is exactly the divergence from `getHTML()` that #4316's `class: null`
    // parity test pins on the `<code>`.
    expect(pre.hasAttribute('class')).toBe(false)
    expect(pre.hasAttribute('style')).toBe(false)
    expect(attributesOf(pre)).toEqual(
      attributesOf(
        new DOMParser().parseFromString(editor.getHTML(), 'text/html').querySelector('pre'),
      ),
    )
  })

  it("a real node decoration's own attributes survive the sync, in every namespace", () => {
    editor = createCodeBlockEditor({}, [LabelledCodeBlock, DecoratedCodeBlock])
    const pre = livePre() as HTMLElement
    expect(pre.getAttribute('data-deco')).toBe('yes')

    editor.commands.updateAttributes('codeBlock', { codeLabel: 'renamed' })

    // The reason the sweep is driven by `specAttrs` — the PREVIOUS SPEC
    // RENDER's attributes — and not by the live element the way `contentDOM`'s
    // is. Sweeping the live `<pre>` ("remove whatever the spec did not
    // produce") deletes `data-deco` on every attribute-only edit, and
    // `updateOuterDeco` short-circuits on an unchanged decoration set, so it
    // never comes back. The two tests above pin the same rule for the shared
    // namespaces using hand-written tokens; this one pins it on the real
    // writer, end to end.
    expect(pre.getAttribute('data-deco')).toBe('yes')
    expect(pre.classList.contains('deco-class')).toBe(true)
    expect(pre.getAttribute('data-code-label')).toBe('renamed')
  })

  it('an attribute the spec only STARTS producing later is still removable later', () => {
    editor = createCodeBlockEditor({}, [LateLabelledCodeBlock])
    const pre = livePre() as HTMLElement
    expect(pre.hasAttribute('data-late')).toBe(false)

    editor.commands.updateAttributes('codeBlock', { lateLabel: 'v1' })
    expect(pre.getAttribute('data-late')).toBe('v1')

    // Why `specAttrs` ROLLS FORWARD instead of freezing at mount: `data-late`
    // is not in the mount-time render, so a frozen allowlist never learns the
    // name and leaves `data-late="v1"` on screen forever. Every other test here
    // passes against the frozen variant, which is what makes this the one that
    // pins the choice.
    editor.commands.updateAttributes('codeBlock', { lateLabel: null })
    expect(pre.hasAttribute('data-late')).toBe(false)
  })
})

// An unresolved `((ULID))` block ref must render the SAME
// `(( id… ))` shape in the editing surface (this NodeView) that
// `renderBlockRef` (`@/components/RichContentRenderer/marks/blockRef.tsx`)
// already renders read-only. Exercises the real `useRovingEditor` wiring —
// NOT `BlockRef.configure({ resolveContent })` directly (`block-ref.test.ts`
// does that) — because the substitution that turns a resolver's own
// `[[id…]]` page-link-shaped miss fallback into `(( id… ))` lives in
// `use-roving-editor.ts`'s `BlockRef.configure` call, not inside the
// extension itself.
describe('BlockRef NodeView — unresolved ref shape via useRovingEditor (#4551)', () => {
  function docWithBlockRef(id: string): Record<string, unknown> {
    return {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'block_ref', attrs: { id } }] }],
    }
  }

  it('renders (( id… )), not [[id…]], for a ref whose resolver returns the page-link miss shape', async () => {
    const targetId = 'UNRESOLVED00000000000001'
    // Mirrors what a real resolver (e.g. `use-block-resolve.ts`'s
    // `resolveBlockTitle`) hands back on a miss: its OWN by-value
    // "nothing resolved" fallback, `unresolvedBlockLabel`'s `[[id…]]` shape —
    // never `undefined` for this resolver.
    const hook = renderHook(() =>
      useRovingEditor({ resolveBlockTitle: (id) => unresolvedBlockLabel(id) }),
    )
    await waitFor(() => expect(hook.result.current.editor).not.toBeNull())
    const editor = hook.result.current.editor as Editor

    act(() => {
      editor.commands.setContent(docWithBlockRef(targetId))
    })

    const chip = editor.view.dom.querySelector('[data-type="block-ref"]')
    expect(chip?.textContent).toBe(unresolvedBlockRefLabel(targetId))
    expect(chip?.textContent).not.toBe(unresolvedBlockLabel(targetId))
    expect(chip?.textContent).not.toContain('[[')

    editor.destroy()
    hook.unmount()
  })

  it('renders the resolved title verbatim, unaffected by the unresolved substitution', async () => {
    const targetId = 'RESOLVED000000000000000001'
    const hook = renderHook(() =>
      useRovingEditor({ resolveBlockTitle: () => 'A real block title' }),
    )
    await waitFor(() => expect(hook.result.current.editor).not.toBeNull())
    const editor = hook.result.current.editor as Editor

    act(() => {
      editor.commands.setContent(docWithBlockRef(targetId))
    })

    const chip = editor.view.dom.querySelector('[data-type="block-ref"]')
    expect(chip?.textContent).toBe('A real block title')

    editor.destroy()
    hook.unmount()
  })
})

describe('list input rules: typed list and task markers', () => {
  /** Type `text` one character at a time, through the editor's input rules. */
  function type(editor: Editor, text: string): void {
    for (const ch of text) {
      const { from } = editor.state.selection
      const handled = editor.view.someProp('handleTextInput', (f) =>
        f(editor.view, from, from, ch, () => editor.state.tr.insertText(ch, from)),
      )
      if (!handled) editor.commands.insertContent(ch)
    }
  }

  async function typed(text: string, listInputRules?: boolean) {
    const onListStyle = vi.fn()
    const onCheckbox = vi.fn()
    const hook = renderHook(() =>
      useRovingEditor({
        onListStyle,
        onCheckbox,
        ...(listInputRules === undefined ? {} : { listInputRules }),
      }),
    )
    await waitFor(() => expect(hook.result.current.editor).not.toBeNull())
    const editor = hook.result.current.editor as Editor
    act(() => type(editor, text))
    const result = { text: editor.getText(), onListStyle, onCheckbox }
    editor.destroy()
    hook.unmount()
    return result
  }

  it.each([
    ['- x', 'x', 'bullet'],
    ['1. x', 'x', 'ordered'],
  ])('by default %j gives the block a list style and leaves %j', async (input, text, style) => {
    const { text: left, onListStyle } = await typed(input)
    expect(left).toBe(text)
    expect(onListStyle).toHaveBeenCalledExactlyOnceWith(style)
  })

  it('by default a typed [ ] makes the block a task', async () => {
    const { text, onCheckbox } = await typed('[ ] x')
    expect(text).toBe('x')
    expect(onCheckbox).toHaveBeenCalledExactlyOnceWith('TODO')
  })

  it.each(['- x', '1. x', '[ ] x', '- [ ] x'])(
    'without list input rules %j stays as typed',
    async (input) => {
      const { text, onListStyle, onCheckbox } = await typed(input, false)
      expect(text).toBe(input)
      expect(onListStyle).not.toHaveBeenCalled()
      expect(onCheckbox).not.toHaveBeenCalled()
    },
  )
})

describe('the / and :: lists', () => {
  it.each([true, false])(
    'are in an editor with items for them (%s), and in no other',
    async (has) => {
      const none = () => []
      const { result } = renderHook(() =>
        useRovingEditor(has ? { searchSlashCommands: none, searchPropertyKeys: none } : {}),
      )
      await waitFor(() => expect(result.current.editor).not.toBeNull())
      const { state } = result.current.editor as Editor
      expect(slashCommandPluginKey.get(state) !== undefined).toBe(has)
      expect(propertyPickerPluginKey.get(state) !== undefined).toBe(has)
    },
  )
})

describe('a paste of files', () => {
  it('leaves the focus in the text, for the keys pressed right after it', async () => {
    const { result } = renderHook(() => useRovingEditor())
    await waitFor(() => expect(result.current.editor).not.toBeNull())
    const { dom } = (result.current.editor as Editor).view
    const box = document.createElement('div')
    box.append(dom)
    document.body.append(box)
    onTestFinished(() => box.remove())
    result.current.mount('A', 'one')
    dom.focus()

    const picture = new DataTransfer()
    picture.items.add(new File(['x'], 'cat.png', { type: 'image/png' }))
    const paste = new ClipboardEvent('paste', {
      clipboardData: picture,
      bubbles: true,
      cancelable: true,
    })
    dom.dispatchEvent(paste)

    expect(dom).toHaveFocus()
    expect(paste.defaultPrevented).toBe(true)
  })
})
