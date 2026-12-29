/**
 * Tests for the BlockRefPicker extension.
 */

import { Editor } from '@tiptap/core'
import Document from '@tiptap/extension-document'
import Paragraph from '@tiptap/extension-paragraph'
import Text from '@tiptap/extension-text'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { inlineOf, pickerEditor, settle } from '@/editor/__tests__/picker-editor'
import { BlockRef } from '@/editor/extensions/block-ref'
import { BlockRefPicker } from '@/editor/extensions/block-ref-picker'
import { type } from '@/editor/page-mode/__tests__/page-mode-fixtures'

describe('BlockRefPicker', () => {
  it('creates an extension with the correct name', () => {
    const ext = BlockRefPicker.configure({ items: () => [] })
    expect(ext.name).toBe('blockRefPicker')
  })

  it('has default items option', () => {
    const ext = BlockRefPicker.configure({})
    expect(ext.options.items).toBeDefined()
  })

  it('accepts a custom items callback', () => {
    const items = (_query: string) => [{ id: 'B1', label: 'Block One' }]
    const ext = BlockRefPicker.configure({ items })
    expect(ext.options.items).toBe(items)
  })

  it('items callback returns a Promise', async () => {
    const mockItems = vi.fn().mockResolvedValue([{ id: 'B1', label: 'Test Block' }])
    const ext = BlockRefPicker.configure({ items: mockItems })
    const result = await ext.options.items('test')
    expect(result).toHaveLength(1)
    expect(result[0]).toEqual({ id: 'B1', label: 'Test Block' })
  })
})

// ── Suggestion plugin config tests ───────────────────────────────────────

// Capture the options passed to Suggestion() by mocking the module.
let capturedSuggestionOpts: Record<string, unknown> | undefined

vi.mock('@tiptap/suggestion', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tiptap/suggestion')>()
  return {
    ...actual,
    Suggestion: (opts: Parameters<typeof actual.Suggestion>[0]) => {
      capturedSuggestionOpts = opts as unknown as Record<string, unknown>
      return actual.Suggestion(opts)
    },
  }
})

describe('BlockRefPicker suggestion config', () => {
  function buildPlugins() {
    capturedSuggestionOpts = undefined
    const ext = BlockRefPicker.configure({ items: () => [] })
    const plugins = (ext.config.addProseMirrorPlugins as (...args: unknown[]) => unknown).call({
      editor: {} as unknown,
      options: ext.options,
    })
    return { plugins, opts: capturedSuggestionOpts as unknown as Record<string, unknown> }
  }

  it('suggestion char is "(("', () => {
    const { opts } = buildPlugins()
    expect(opts['char']).toBe('((')
  })

  it('allowSpaces is true', () => {
    const { opts } = buildPlugins()
    expect(opts['allowSpaces']).toBe(true)
  })

  it('allowedPrefixes is null', () => {
    const { opts } = buildPlugins()
    expect(opts['allowedPrefixes']).toBeNull()
  })

  it('command calls deleteRange with the range', () => {
    const { opts } = buildPlugins()

    const mockDeleteRange = vi.fn(() => chainProxy)
    const mockInsertBlockRef = vi.fn(() => chainProxy)
    const mockInsertContent = vi.fn(() => chainProxy)
    const chainProxy: Record<string, unknown> = {
      focus: () => chainProxy,
      deleteRange: mockDeleteRange,
      insertBlockRef: mockInsertBlockRef,
      insertContent: mockInsertContent,
      run: () => true,
    }
    const mockEditor = {
      chain: () => chainProxy,
      state: { tr: { setMeta: () => {} } },
      view: { dispatch: () => {} },
    }

    const range = { from: 10, to: 20 }
    const props = { id: 'BLOCK_1', label: 'Test Block' }

    ;(opts['command'] as (...args: unknown[]) => unknown)({ editor: mockEditor, range, props })

    expect(mockDeleteRange).toHaveBeenCalledWith(range)
  })

  it('command calls insertBlockRef with item.id', () => {
    const { opts } = buildPlugins()

    const mockDeleteRange = vi.fn(() => chainProxy)
    const mockInsertBlockRef = vi.fn(() => chainProxy)
    const mockInsertContent = vi.fn(() => chainProxy)
    const chainProxy: Record<string, unknown> = {
      focus: () => chainProxy,
      deleteRange: mockDeleteRange,
      insertBlockRef: mockInsertBlockRef,
      insertContent: mockInsertContent,
      run: () => true,
    }
    const mockEditor = {
      chain: () => chainProxy,
      state: { tr: { setMeta: () => {} } },
      view: { dispatch: () => {} },
    }

    const range = { from: 5, to: 15 }
    const props = { id: 'BLOCK_42', label: 'My Block' }

    ;(opts['command'] as (...args: unknown[]) => unknown)({ editor: mockEditor, range, props })

    expect(mockInsertBlockRef).toHaveBeenCalledWith('BLOCK_42')
  })

  it('command calls chain().focus().run()', () => {
    const { opts } = buildPlugins()

    const mockRun = vi.fn(() => true)
    const mockDeleteRange = vi.fn(() => chainProxy)
    const mockInsertBlockRef = vi.fn(() => chainProxy)
    const mockInsertContent = vi.fn(() => chainProxy)
    const mockFocus = vi.fn(() => chainProxy)
    const chainProxy: Record<string, unknown> = {
      focus: mockFocus,
      deleteRange: mockDeleteRange,
      insertBlockRef: mockInsertBlockRef,
      insertContent: mockInsertContent,
      run: mockRun,
    }
    const mockChain = vi.fn(() => chainProxy)
    const mockEditor = {
      chain: mockChain,
      state: { tr: { setMeta: () => {} } },
      view: { dispatch: () => {} },
    }

    const range = { from: 0, to: 10 }
    const props = { id: 'BLOCK_99', label: 'Another Block' }

    ;(opts['command'] as (...args: unknown[]) => unknown)({ editor: mockEditor, range, props })

    expect(mockChain).toHaveBeenCalled()
    expect(mockFocus).toHaveBeenCalled()
    expect(mockRun).toHaveBeenCalled()
  })

  // ── ─────────────────────────────────────────────────────────────
  it('command inserts the ref and nothing else (#4708) — exact order', () => {
    const { opts } = buildPlugins()

    const calls: string[] = []
    const chainProxy: Record<string, unknown> = {
      focus: () => {
        calls.push('focus')
        return chainProxy
      },
      deleteRange: (r: { from: number; to: number }) => {
        calls.push(`deleteRange:${r.from}-${r.to}`)
        return chainProxy
      },
      insertBlockRef: (id: string) => {
        calls.push(`insertBlockRef:${id}`)
        return chainProxy
      },
      insertContent: (c: unknown) => {
        calls.push(`insertContent:${JSON.stringify(c)}`)
        return chainProxy
      },
      run: () => {
        calls.push('run')
        return true
      },
    }
    const mockEditor = {
      chain: () => chainProxy,
      state: { tr: { setMeta: () => {} } },
      view: { dispatch: () => {} },
    }

    const range = { from: 4, to: 8 }
    const props = { id: 'BLK_UX232', label: 'Block UX' }

    ;(opts['command'] as (...args: unknown[]) => unknown)({ editor: mockEditor, range, props })

    expect(calls).toEqual(['focus', 'deleteRange:4-8', 'insertBlockRef:BLK_UX232', 'run'])
  })
})

// ── Integration: real editor doc state after the picker chain ──

describe('BlockRefPicker real-editor chain result', () => {
  let editor: Editor | undefined

  afterEach(() => {
    editor?.destroy()
    editor = undefined
  })

  function buildEditor(initialText: string): Editor {
    return new Editor({
      element: document.createElement('div'),
      extensions: [
        Document,
        Paragraph,
        Text,
        BlockRef.configure({ resolveContent: (id) => `Content:${id}` }),
      ],
      content: {
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: initialText ? [{ type: 'text', text: initialText }] : [],
          },
        ],
      },
    })
  }

  it('chain produces [block_ref]; cursor at end; no hard_break', () => {
    editor = buildEditor('((foo')
    editor.chain().focus().deleteRange({ from: 1, to: 6 }).insertBlockRef('ULID_REF').run()

    const doc = editor.state.doc
    expect(doc.childCount).toBe(1)
    const paragraph = doc.child(0)
    expect(paragraph.type.name).toBe('paragraph')
    expect(paragraph.childCount).toBe(1)
    expect(paragraph.child(0).type.name).toBe('block_ref')
    expect(paragraph.child(0).attrs['id']).toBe('ULID_REF')

    let hardBreakCount = 0
    doc.descendants((n) => {
      if (n.type.name === 'hard_break') hardBreakCount += 1
    })
    expect(hardBreakCount).toBe(0)

    // Cursor sits at the end of the paragraph content (after the chip),
    // not on a new line. In ProseMirror terms: $from.parent is the
    // paragraph and $from.parentOffset === paragraph.content.size.
    const $from = editor.state.selection.$from
    expect($from.parent.type.name).toBe('paragraph')
    expect($from.parentOffset).toBe(paragraph.content.size)
    expect(editor.state.selection.from).toBe(doc.content.size - 1)
    expect(editor.state.selection.empty).toBe(true)
  })
})

// ── Input rule: ((text)) auto-resolution ((c)) ─────────────────

describe('BlockRefPicker input rule ((c))', () => {
  it('registers an input rule via addInputRules', () => {
    const ext = BlockRefPicker.configure({ items: () => [] })
    expect(ext.config.addInputRules).toBeDefined()
  })

  it('input rule regex matches ((text)) pattern', () => {
    const regex = /\(\(([^)]+)\)\)$/
    const match = '((Some Block))'.match(regex)
    expect(match).not.toBeNull()
    expect(match?.[1]).toBe('Some Block')
  })

  it('input rule regex matches ((text)) at end of string', () => {
    const regex = /\(\(([^)]+)\)\)$/
    const match = 'hello ((world))'.match(regex)
    expect(match).not.toBeNull()
    expect(match?.[1]).toBe('world')
  })

  it('input rule regex does not match incomplete ((text', () => {
    const regex = /\(\(([^)]+)\)\)$/
    expect('((text'.match(regex)).toBeNull()
  })

  it('input rule regex does not match empty (())', () => {
    const regex = /\(\(([^)]+)\)\)$/
    expect('(())'.match(regex)).toBeNull()
  })

  const ref = (id: string) => ({ type: 'block_ref', attrs: { id } })

  it('replaces the typed ((token)) with the block it names', async () => {
    const items = () => [{ id: 'BLOCK_ULID_1', label: 'Some Block', isCreate: false }]
    const editor = pickerEditor(BlockRefPicker.configure({ items }), 'see ')
    type(editor, '((some block))')
    await vi.waitFor(() => expect(inlineOf(editor)).toEqual(['see ', ref('BLOCK_ULID_1')]))
  })

  it.each([
    ['nothing matches', []],
    [
      'several matches are none exact',
      [
        { id: 'B1', label: "Alice's notes", isCreate: false },
        { id: 'B2', label: 'alice meeting', isCreate: false },
        { id: 'B3', label: 'alice 2024-01-01', isCreate: false },
      ],
    ],
  ])('leaves the typed ((token)) when %s', async (_when, found) => {
    const items = vi.fn(async () => found)
    const editor = pickerEditor(BlockRefPicker.configure({ items }))
    type(editor, '((alice))')
    await vi.waitFor(() => expect(items).toHaveBeenLastCalledWith('alice'))
    await settle()
    expect(inlineOf(editor)).toEqual(['((alice))'])
  })

  it('leaves the typed ((token)) and logs a warning when the items callback fails', async () => {
    const { logger } = await import('@/lib/logger')
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {})
    const items = vi.fn().mockRejectedValue(new Error('items failed'))
    const editor = pickerEditor(BlockRefPicker.configure({ items }))
    type(editor, '((Broken))')

    await vi.waitFor(() =>
      expect(warnSpy).toHaveBeenCalledWith(
        'BlockRefPicker',
        expect.stringContaining('input rule'),
        { text: 'Broken' },
        expect.any(Error),
      ),
    )
    expect(inlineOf(editor)).toEqual(['((Broken))'])
    warnSpy.mockRestore()
  })
})

// ── resolveBlockRefFromSelection command ((c)) ─────────────────

describe('resolveBlockRefFromSelection command ((c))', () => {
  it.each([
    ['no selection', 'text', false],
    ['a whitespace-only selection', '   ', true],
  ])('returns false for %s', (_what, text, selected) => {
    const items = vi.fn(async () => [])
    const editor = pickerEditor(BlockRefPicker.configure({ items }), text, selected)
    expect(editor.commands.resolveBlockRefFromSelection()).toBe(false)
    expect(items).not.toHaveBeenCalled()
  })

  it('replaces the selection with the block it names, the caret after it', async () => {
    const items = async () => [{ id: 'BLOCK_42', label: 'Some Block', isCreate: false }]
    const editor = pickerEditor(BlockRefPicker.configure({ items }), 'Some Block', true)
    expect(editor.commands.resolveBlockRefFromSelection()).toBe(true)
    // Typed while the lookup runs: after the text, not over it.
    type(editor, '!')
    await vi.waitFor(() =>
      expect(inlineOf(editor)).toEqual([{ type: 'block_ref', attrs: { id: 'BLOCK_42' } }, '!']),
    )
  })

  it('leaves the text when no exact match is found (no onCreate)', async () => {
    const items = vi.fn(async () => [])
    const editor = pickerEditor(BlockRefPicker.configure({ items }), 'New Block', true)
    expect(editor.commands.resolveBlockRefFromSelection()).toBe(true)
    await settle()
    expect(items).toHaveBeenCalledWith('New Block')
    expect(inlineOf(editor)).toEqual(['New Block'])
  })

  it('leaves the text on items callback error and logs a warning', async () => {
    const { logger } = await import('@/lib/logger')
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {})
    const items = vi.fn().mockRejectedValue(new Error('network error'))
    const editor = pickerEditor(BlockRefPicker.configure({ items }), 'Error Block', true)
    expect(editor.commands.resolveBlockRefFromSelection()).toBe(true)
    await vi.waitFor(() =>
      expect(warnSpy).toHaveBeenCalledWith(
        'BlockRefPicker',
        expect.stringContaining('resolveBlockRefFromSelection'),
        { text: 'Error Block' },
        expect.any(Error),
      ),
    )
    expect(inlineOf(editor)).toEqual(['Error Block'])
    warnSpy.mockRestore()
  })
})
