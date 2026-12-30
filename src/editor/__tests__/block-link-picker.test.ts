/**
 * Tests for the BlockLinkPicker extension.
 */

import { Editor } from '@tiptap/core'
import Document from '@tiptap/extension-document'
import Paragraph from '@tiptap/extension-paragraph'
import Text from '@tiptap/extension-text'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'

import { inlineOf, pickerEditor, settle } from '@/editor/__tests__/picker-editor'
import { BlockLink } from '@/editor/extensions/block-link'
import {
  BlockLinkPicker,
  blockLinkNode,
  itemsWithTypedDay,
  parseTypedLink,
  pickedLinkLabel,
} from '@/editor/extensions/block-link-picker'
import { type } from '@/editor/page-mode/__tests__/page-mode-fixtures'
import type { PickerItem } from '@/editor/SuggestionList'
import { displayPageTitle } from '@/lib/date-utils'
import { logger } from '@/lib/logger'
import { typedDay } from '@/lib/typed-day'

const link = (id: string, label?: string) => ({
  type: 'block_link',
  attrs: label === undefined ? { id } : { id, label },
})

describe('BlockLinkPicker', () => {
  it('creates an extension with the correct name', () => {
    const ext = BlockLinkPicker.configure({ items: () => [] })
    expect(ext.name).toBe('blockLinkPicker')
  })

  it('has default items option', () => {
    const ext = BlockLinkPicker.configure({})
    expect(ext.options.items).toBeDefined()
  })

  it('has onCreate undefined by default', () => {
    const ext = BlockLinkPicker.configure({})
    expect(ext.options.onCreate).toBeUndefined()
  })

  it('accepts a custom onCreate option', () => {
    const onCreate = async (label: string) => `ULID_${label}`
    const ext = BlockLinkPicker.configure({ items: () => [], onCreate })
    expect(ext.options.onCreate).toBe(onCreate)
  })
})

describe('BlockLinkPicker input rule', () => {
  it('registers an input rule via addInputRules', () => {
    // Configure the extension with mock options
    const ext = BlockLinkPicker.configure({
      items: () => [],
      onCreate: async (label: string) => `ULID_${label}`,
    })
    // The extension config should have addInputRules defined
    expect(ext.config.addInputRules).toBeDefined()
  })

  it('input rule regex matches [[text]] pattern', () => {
    const regex = /\[\[([^\]]+)\]\]$/
    const match = '[[My Page]]'.match(regex)
    expect(match).not.toBeNull()
    expect(match?.[1]).toBe('My Page')
  })

  it('input rule regex matches [[text]] at end of string', () => {
    const regex = /\[\[([^\]]+)\]\]$/
    const match = 'hello [[world]]'.match(regex)
    expect(match).not.toBeNull()
    expect(match?.[1]).toBe('world')
  })

  it('input rule regex does not match incomplete [[text', () => {
    const regex = /\[\[([^\]]+)\]\]$/
    expect('[[text'.match(regex)).toBeNull()
  })

  it('input rule regex does not match empty [[ ]]', () => {
    const regex = /\[\[([^\]]+)\]\]$/
    // The regex requires at least one non-] character, so [[]] does not match
    expect('[[]]'.match(regex)).toBeNull()
  })

  it('input rule regex captures text with spaces', () => {
    const regex = /\[\[([^\]]+)\]\]$/
    const match = '[[My Long Page Title]]'.match(regex)
    expect(match?.[1]).toBe('My Long Page Title')
  })

  it('input rule regex captures text with special characters', () => {
    const regex = /\[\[([^\]]+)\]\]$/
    const match = '[[Page (2024)]]'.match(regex)
    expect(match?.[1]).toBe('Page (2024)')
  })

  it('accepts items callback that returns a Promise', async () => {
    const mockItems = vi.fn().mockResolvedValue([{ id: 'P1', label: 'Test Page' }])
    const ext = BlockLinkPicker.configure({ items: mockItems })
    const result = await ext.options.items('test')
    expect(result).toHaveLength(1)
    expect(result[0]).toEqual({ id: 'P1', label: 'Test Page' })
  })
})

// ── prefix-alias disambiguation in the input rule ─────────────
//
// Pre- the exact-match check was `label === text || item.isAlias`,
// which auto-resolved any item carrying `isAlias: true` regardless of
// whether the typed text was a prefix or the full alias. With prefix
// matching now in `searchPages`, that fallback would auto-resolve
// `[[my]]` to the first prefix-alias hit (e.g. `my-favourite-page`).
// The fix narrows the alias branch to `aliasText === text` so only a
// fully-typed alias triggers resolution.

describe('BlockLinkPicker input rule — alias disambiguation', () => {
  const aliased = () => [
    { id: 'PAGE', label: 'WGM (alias: my-alias)', isAlias: true, aliasText: 'my-alias' },
  ]

  it('[[my-alias]] input rule resolves to alias target', async () => {
    const editor = pickerEditor(BlockLinkPicker.configure({ items: aliased }))
    type(editor, '[[my-alias]]')
    await vi.waitFor(() => expect(inlineOf(editor)).toEqual([link('PAGE')]))
  })

  it('[[my]] input rule does NOT resolve to a prefix-alias hit', async () => {
    // Regression guard against the dropped `|| item.isAlias` short-
    // circuit. With prefix matching, the picker returns alias items
    // for `my` (prefixes like `my-alias`, `my-favourite`) — none of
    // which equal the typed text `my`, so what was typed stays (no
    // `onCreate` configured).
    const items = vi.fn(aliased)
    const editor = pickerEditor(BlockLinkPicker.configure({ items }))
    type(editor, '[[my]]')
    await settle()
    expect(items).toHaveBeenCalledWith('my')
    expect(inlineOf(editor)).toEqual(['[[my]]'])
  })
})

// Two pages differing only by case, neither spelled as typed: the
// lowest id holds the name, so the typed `[[FOO]]` links it, as paste, import
// and Source do.
describe('BlockLinkPicker input rule — a name two pages share', () => {
  it('links the lowest id when two pages tie by case', async () => {
    const onCreate = vi.fn()
    const items = () => [
      { id: 'PAGE_UPPER', label: 'Foo', title: 'Foo' },
      { id: 'PAGE_LOWER', label: 'foo', title: 'foo' },
    ]
    const editor = pickerEditor(BlockLinkPicker.configure({ items, onCreate }))
    type(editor, '[[FOO]]')
    await vi.waitFor(() => expect(inlineOf(editor)).toEqual([link('PAGE_LOWER')]))
    expect(onCreate).not.toHaveBeenCalled()
  })
})

describe('BlockLinkPicker input rule replaces what was typed where it was typed', () => {
  it('with the page it names, before text typed while the lookup ran', async () => {
    const items = async () => [{ id: 'ULID_1', label: 'My Page', isCreate: false }]
    const editor = pickerEditor(BlockLinkPicker.configure({ items }), 'see ')
    type(editor, '[[My Page]] now')
    expect(inlineOf(editor)).toEqual(['see [[My Page]] now'])
    await vi.waitFor(() => expect(inlineOf(editor)).toEqual(['see ', link('ULID_1'), ' now']))
  })

  it('with the page it creates', async () => {
    const onCreate = vi.fn().mockResolvedValue('NEW_ULID')
    const editor = pickerEditor(BlockLinkPicker.configure({ items: () => [], onCreate }))
    type(editor, '[[New Page]]')
    await vi.waitFor(() => expect(inlineOf(editor)).toEqual([link('NEW_ULID')]))
    expect(onCreate).toHaveBeenCalledTimes(1)
  })

  it('with nothing when no page matches and there is no onCreate', async () => {
    const items = vi.fn(async () => [])
    const editor = pickerEditor(BlockLinkPicker.configure({ items }))
    type(editor, '[[No Such Page]]')
    await settle()
    expect(items).toHaveBeenCalledWith('No Such Page')
    expect(inlineOf(editor)).toEqual(['[[No Such Page]]'])
  })

  it('with nothing when the lookup fails, the label kept', async () => {
    const items = vi.fn().mockRejectedValue(new Error('network error'))
    const editor = pickerEditor(BlockLinkPicker.configure({ items }))
    type(editor, '[[Broken|label]]')
    await settle()
    expect(items).toHaveBeenCalledWith('Broken|label')
    expect(inlineOf(editor)).toEqual(['[[Broken|label]]'])
  })

  it('leaves a `!` that makes no embed before the link', async () => {
    const items = () => [{ id: 'ULID_1', label: 'Page' }]
    const editor = pickerEditor(BlockLinkPicker.configure({ items }), 'wow')
    type(editor, '![[Page]]')
    await vi.waitFor(() => expect(inlineOf(editor)).toEqual(['wow!', link('ULID_1')]))
  })
})

describe('resolveBlockLinkFromSelection command', () => {
  it.each([
    ['is collapsed', 'text', false],
    ['is whitespace only', '   ', true],
  ])('returns false when the selection %s', (_how, text, selected) => {
    const items = vi.fn(async () => [])
    const editor = pickerEditor(BlockLinkPicker.configure({ items }), text, selected)
    expect(editor.commands.resolveBlockLinkFromSelection()).toBe(false)
    expect(items).not.toHaveBeenCalled()
  })

  it('replaces the selection with the page it names', async () => {
    const items = async () => [{ id: 'ULID123', label: 'My Page', isCreate: false }]
    const editor = pickerEditor(BlockLinkPicker.configure({ items }), 'My Page', true)
    expect(editor.commands.resolveBlockLinkFromSelection()).toBe(true)
    // Typed while the lookup runs: after the text, not over it.
    type(editor, '!')
    await vi.waitFor(() => expect(inlineOf(editor)).toEqual([link('ULID123'), '!']))
  })

  // The selection is prose, not link syntax: a `#` or `|` in it is part of
  // the name, never an anchor to drop or a label to split off.
  it.each(['New Page', 'Issue #42', 'Plan|see'])(
    'creates the page %s when none matches, named with the whole selection',
    async (selected) => {
      const onCreate = vi.fn().mockResolvedValue('NEW_ULID')
      const picker = BlockLinkPicker.configure({ items: async () => [], onCreate })
      const editor = pickerEditor(picker, selected, true)
      expect(editor.commands.resolveBlockLinkFromSelection()).toBe(true)
      await vi.waitFor(() => expect(inlineOf(editor)).toEqual([link('NEW_ULID')]))
      expect(onCreate.mock.calls).toEqual([[selected]])
    },
  )

  it('leaves the text on error, and logs it', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
    const down = new Error('network error')
    const items = vi.fn().mockRejectedValue(down)
    const editor = pickerEditor(BlockLinkPicker.configure({ items }), 'Error Page', true)
    expect(editor.commands.resolveBlockLinkFromSelection()).toBe(true)
    await settle()
    expect(items).toHaveBeenCalledWith('Error Page')
    expect(inlineOf(editor)).toEqual(['Error Page'])
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      'BlockLinkPicker',
      'resolveBlockLinkFromSelection failed, falling back to plain text',
      { text: 'Error Page' },
      down,
    )
  })

  it('prefers alias match over create', async () => {
    const items = async () => [
      { id: 'ALIAS_ID', label: 'Real Name', isAlias: true, aliasText: 'alias name' },
    ]
    const onCreate = vi.fn()
    const editor = pickerEditor(BlockLinkPicker.configure({ items, onCreate }), 'alias name', true)
    expect(editor.commands.resolveBlockLinkFromSelection()).toBe(true)
    await vi.waitFor(() => expect(inlineOf(editor)).toEqual([link('ALIAS_ID')]))
    expect(onCreate).not.toHaveBeenCalled()
  })
})

// ── Suggestion plugin `command` — insertion behaviour ─────────────
//
// After the user picks an item from the [[ suggestion popup, the chain must
// be: deleteRange(range) → insertBlockLink(id) → run(). #4708: no trailing
// space, so a comma typed next lands directly against the chip.

describe('BlockLinkPicker suggestion command chain', () => {
  it('captured command invokes the correct chain (mock @tiptap/suggestion)', async () => {
    // Re-import with a mocked @tiptap/suggestion so we can capture the
    // `command` option that BlockLinkPicker passes to Suggestion(...).
    let capturedCommand:
      | ((ctx: { editor: unknown; range: { from: number; to: number }; props: unknown }) => void)
      | undefined
    vi.resetModules()
    vi.doMock('@tiptap/suggestion', () => ({
      Suggestion: (opts: Record<string, unknown>) => {
        capturedCommand = opts['command'] as typeof capturedCommand
        return { key: opts['pluginKey'] }
      },
    }))
    const mod = await import('@/editor/extensions/block-link-picker')
    const ext = mod.BlockLinkPicker.configure({ items: () => [] })
    ;(ext.config.addProseMirrorPlugins as (...args: unknown[]) => unknown).call({
      editor: {} as unknown,
      options: ext.options,
    })
    expect(capturedCommand).toBeDefined()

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
      insertBlockLink: (id: string) => {
        calls.push(`insertBlockLink:${id}`)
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
      state: { doc: { textBetween: () => '' }, tr: { setMeta: () => {} } },
      view: { dispatch: () => {} },
    }

    capturedCommand?.({
      editor: mockEditor,
      range: { from: 1, to: 3 },
      props: { id: 'ULID_PICK', label: 'Pick Me', isCreate: false },
    })

    expect(calls).toEqual(['focus', 'deleteRange:1-3', 'insertBlockLink:ULID_PICK', 'run'])

    vi.doUnmock('@tiptap/suggestion')
    vi.resetModules()
  })
})

// ── Integration: real editor doc state after the picker chain ──
//
// These tests drive the exact chain that block-link-picker.command runs
// through a real TipTap Editor (BlockLink + Document + Paragraph + Text,
// no Suggestion plugin needed) and assert on the resulting doc shape:
//   - the chip is the paragraph's only child (no trailing ' ' text node)
//   - selection.from === doc.content.size (cursor at paragraph end)
//   - doc has exactly one paragraph (no stray hard_break / paragraph split)

describe('BlockLinkPicker real-editor chain result', () => {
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
        BlockLink.configure({ resolveTitle: (id) => `Title:${id}` }),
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

  it('inserts a bare block_link chip; cursor at end', () => {
    editor = buildEditor('[[foo')
    // `[[foo` occupies positions 1..6 inside the paragraph (0 is the
    // paragraph start token). The suggestion range on selection is this
    // span — mirror the real command's chain.
    editor.chain().focus().deleteRange({ from: 1, to: 6 }).insertBlockLink('ULID_OK').run()

    const doc = editor.state.doc
    // Exactly one paragraph — no paragraph split or hard_break leaked in.
    expect(doc.childCount).toBe(1)
    const paragraph = doc.child(0)
    expect(paragraph.type.name).toBe('paragraph')

    // Paragraph children: [block_link] — exact count.
    expect(paragraph.childCount).toBe(1)
    expect(paragraph.child(0).type.name).toBe('block_link')
    expect(paragraph.child(0).attrs['id']).toBe('ULID_OK')

    // No hard_break anywhere in the doc.
    let hardBreakCount = 0
    doc.descendants((n) => {
      if (n.type.name === 'hard_break') hardBreakCount += 1
    })
    expect(hardBreakCount).toBe(0)

    // Cursor sits at the end of the paragraph content (right after the
    // chip), not on a new line/block. In ProseMirror terms:
    //   - $from.parent is the paragraph
    //   - $from.parentOffset equals paragraph.content.size
    //   - selection.from === doc.content.size - 1 (doc.content.size
    //     counts the paragraph's closing token, so end-of-paragraph is
    //     one less).
    const $from = editor.state.selection.$from
    expect($from.parent.type.name).toBe('paragraph')
    expect($from.parentOffset).toBe(paragraph.content.size)
    expect(editor.state.selection.from).toBe(doc.content.size - 1)
    expect(editor.state.selection.empty).toBe(true)
  })

  it('full suggestion-command chain (deleteRange + insertBlockLink) — single atomic run()', () => {
    editor = buildEditor('[[bar')
    editor.chain().focus().deleteRange({ from: 1, to: 6 }).insertBlockLink('ULID_BAR').run()

    const doc = editor.state.doc
    expect(doc.childCount).toBe(1)
    const paragraph = doc.child(0)
    expect(paragraph.childCount).toBe(1)
    expect(paragraph.child(0).type.name).toBe('block_link')
    const $from = editor.state.selection.$from
    expect($from.parent.type.name).toBe('paragraph')
    expect($from.parentOffset).toBe(paragraph.content.size)
    expect(editor.state.selection.from).toBe(doc.content.size - 1)
  })
})

// ── #5160 D9 / D10 / N6: labels and anchors in a typed [[…]] ────────────────

describe('parseTypedLink and blockLinkNode (#5160 D9, D10)', () => {
  it('splits the label off the first pipe and the base off the first hash', () => {
    expect(parseTypedLink('Page')).toEqual({ base: 'Page', label: undefined })
    expect(parseTypedLink(' Page | a|b ')).toEqual({ base: 'Page', label: 'a|b' })
    expect(parseTypedLink('Page|')).toEqual({ base: 'Page', label: undefined })
    expect(parseTypedLink('A#B|see')).toEqual({ base: 'A', label: 'see' })
    expect(parseTypedLink('#heading')).toBeNull()
    expect(parseTypedLink('   ')).toBeNull()
  })

  it('stores the label unless it is empty or the title', () => {
    expect(blockLinkNode('ID', 'plan', 'Plan')).toEqual({
      type: 'block_link',
      attrs: { id: 'ID', label: 'plan' },
    })
    expect(blockLinkNode('ID', 'Plan', 'Plan')).toEqual({
      type: 'block_link',
      attrs: { id: 'ID' },
    })
    expect(blockLinkNode('ID', undefined, 'Plan')).toEqual({
      type: 'block_link',
      attrs: { id: 'ID' },
    })
  })

  // A `]` would end the stored `[[ULID|label]]` token early, and every reader
  // would then see text: the link, its backlink and the chip would be lost.
  it('drops a ] from the label, and a label left empty is none', () => {
    expect(blockLinkNode('ID', 'a]b', 'Plan')).toEqual({
      type: 'block_link',
      attrs: { id: 'ID', label: 'ab' },
    })
    expect(blockLinkNode('ID', ' ] ', 'Plan')).toEqual({
      type: 'block_link',
      attrs: { id: 'ID' },
    })
  })
})

describe('BlockLinkPicker input rule — labels and anchors (#5160 D9, N6)', () => {
  type OnCreate = (label: string) => Promise<string>
  /** Type `[[…]]`, and read what the block holds once it is a link. */
  async function typed(text: string, items: PickerItem[], onCreate?: OnCreate) {
    const mockItems = vi.fn(async (query: string): Promise<PickerItem[]> =>
      items.filter((item) =>
        (item.title ?? item.label).toLowerCase().includes(query.toLowerCase()),
      ),
    )
    const editor = pickerEditor(BlockLinkPicker.configure({ items: mockItems, onCreate }))
    type(editor, text)
    await vi.waitFor(() => expect(inlineOf(editor)).not.toEqual([text]))
    return { content: inlineOf(editor), mockItems }
  }

  it('[[Page|label]] links the page and stores the label', async () => {
    const { content } = await typed('[[Plan|the plan]]', [
      { id: 'PLAN', label: 'Plan', title: 'Plan' },
    ])
    expect(content).toEqual([link('PLAN', 'the plan')])
  })

  it('[[Page|Page]] drops the label that equals the title, case folded to the real title', async () => {
    const { content } = await typed('[[plan|Plan]]', [{ id: 'PLAN', label: 'Plan', title: 'Plan' }])
    expect(content).toEqual([link('PLAN')])
  })

  it('[[New|label]] creates the base page, not one titled with the label', async () => {
    const onCreate = vi.fn<OnCreate>().mockResolvedValue('NEW')
    const { content } = await typed('[[New|label]]', [], onCreate)
    expect(onCreate).toHaveBeenCalledWith('New')
    expect(content).toEqual([link('NEW', 'label')])
  })

  it('[[Page#Heading]] never creates Page#Heading: it links Page, creating it when absent (N6)', async () => {
    const onCreate = vi.fn<OnCreate>().mockResolvedValue('PAGE')
    const { content, mockItems } = await typed('[[Page#Heading]]', [], onCreate)
    expect(onCreate).toHaveBeenCalledTimes(1)
    expect(onCreate).toHaveBeenCalledWith('Page')
    expect(mockItems).toHaveBeenCalledWith('Page#Heading')
    expect(mockItems).toHaveBeenCalledWith('Page')
    expect(content).toEqual([link('PAGE')])
  })

  it('[[Page#Heading]] links the existing Page and drops the anchor', async () => {
    const onCreate = vi.fn<OnCreate>()
    const { content } = await typed(
      '[[Page#Heading|see]]',
      [{ id: 'PAGE', label: 'Page', title: 'Page' }],
      onCreate,
    )
    expect(onCreate).not.toHaveBeenCalled()
    expect(content).toEqual([link('PAGE', 'see')])
  })

  it('[[C# Notes]] links the page titled with the whole text first (D10)', async () => {
    const onCreate = vi.fn<OnCreate>()
    const { content } = await typed(
      '[[C# Notes]]',
      [
        { id: 'C', label: 'C', title: 'C' },
        { id: 'CSHARP', label: 'C# Notes', title: 'C# Notes' },
      ],
      onCreate,
    )
    expect(onCreate).not.toHaveBeenCalled()
    expect(content).toEqual([link('CSHARP')])
  })

  it('[[A | B]] links the page titled with the whole text before the first-pipe split (D10)', async () => {
    const onCreate = vi.fn<OnCreate>()
    const pages = [
      { id: 'A', label: 'A', title: 'A' },
      { id: 'AB', label: 'A | B', title: 'A | B' },
    ]
    for (const [body, label] of [['A | B'], ['a | b|see', 'see'], ['A | B#Heading|x', 'x']]) {
      const { content } = await typed(`[[${body}]]`, pages, onCreate)
      expect(content).toEqual([link('AB', label)])
    }
    expect(onCreate).not.toHaveBeenCalled()
  })

  it('[[X | y|see]] links the lowest id its whole title ties on by case, creating nothing (D10)', async () => {
    const onCreate = vi.fn<OnCreate>()
    const { content } = await typed(
      '[[X | y|see]]',
      [
        { id: 'XY', label: 'X | Y', title: 'X | Y' },
        { id: 'XY2', label: 'x | y', title: 'x | y' },
        { id: 'X', label: 'X', title: 'X' },
      ],
      onCreate,
    )
    expect(content).toEqual([link('XY', 'see')])
    expect(onCreate).not.toHaveBeenCalled()
  })

  it('[[#heading]] names no page and is left alone', async () => {
    const onCreate = vi.fn<OnCreate>()
    const items = vi.fn(async () => [])
    const editor = pickerEditor(BlockLinkPicker.configure({ items, onCreate }))
    type(editor, '[[#heading]]')
    await settle()
    expect(inlineOf(editor)).toEqual(['[[#heading]]'])
    expect(onCreate).not.toHaveBeenCalled()
  })
})

describe('pickedLinkLabel (#5160 D9, D10)', () => {
  const page = (title: string): PickerItem => ({ id: 'ID', label: title, title })

  it('keeps no label when the picked title is the whole typed text', () => {
    expect(pickedLinkLabel(page('A | B'), 'A | B')).toBeUndefined()
    expect(pickedLinkLabel(page('A | B'), 'a | b')).toBeUndefined()
  })

  it('keeps the text after the longest prefix the picked title names', () => {
    expect(pickedLinkLabel(page('A | B'), 'A | B|see')).toBe('see')
    expect(pickedLinkLabel(page('A'), 'A | B')).toBe('B')
  })

  it('keeps the text after the first `|` when the title names no prefix, unless it is the title', () => {
    expect(pickedLinkLabel(page('Apple'), 'A|see')).toBe('see')
    expect(pickedLinkLabel(page('Apple'), 'A|Apple')).toBeUndefined()
  })

  it('reads a prefix whose name is the title and an anchor, as the input rule does', () => {
    expect(pickedLinkLabel(page('A | B'), 'A | B#h|see')).toBe('see')
    expect(pickedLinkLabel(page('A'), 'A#h|see')).toBe('see')
    expect(pickedLinkLabel(page('A | B'), 'A | B#h|x|see')).toBe('x|see')
  })

  it('reads the prefix an alias match names as the picker does', () => {
    const aliased: PickerItem = { id: 'ID', label: 'Roadmap', isAlias: true, aliasText: 'a | b' }
    expect(pickedLinkLabel(aliased, 'A | B|go')).toBe('go')
  })
})

describe('BlockLinkPicker suggestion command — a picked title holding a `|` (#5160 D10)', () => {
  it('picking `A | B` after typing `[[A | B` stores no label', async () => {
    let capturedCommand:
      | ((ctx: { editor: unknown; range: { from: number; to: number }; props: unknown }) => void)
      | undefined
    vi.resetModules()
    vi.doMock('@tiptap/suggestion', () => ({
      Suggestion: (opts: Record<string, unknown>) => {
        capturedCommand = opts['command'] as typeof capturedCommand
        return { key: opts['pluginKey'] }
      },
    }))
    const mod = await import('@/editor/extensions/block-link-picker')
    const ext = mod.BlockLinkPicker.configure({ items: () => [] })
    ;(ext.config.addProseMirrorPlugins as (...args: unknown[]) => unknown).call({
      editor: {} as unknown,
      options: ext.options,
    })
    const inserted: Array<[string, string | undefined]> = []
    const chainProxy: Record<string, unknown> = {
      focus: () => chainProxy,
      deleteRange: () => chainProxy,
      insertBlockLink: (id: string, label?: string) => {
        inserted.push([id, label])
        return chainProxy
      },
      run: () => true,
    }
    for (const typed of ['[[A | B', '[[A | B|see']) {
      capturedCommand?.({
        editor: {
          chain: () => chainProxy,
          state: { doc: { textBetween: () => typed }, tr: { setMeta: () => {} } },
          view: { dispatch: () => {} },
        },
        range: { from: 1, to: 9 },
        props: { id: 'AB', label: 'A | B', title: 'A | B', isCreate: false },
      })
    }
    expect(inserted).toEqual([
      ['AB', undefined],
      ['AB', 'see'],
    ])

    vi.doUnmock('@tiptap/suggestion')
    vi.resetModules()
  })
})

describe('itemsWithTypedDay', () => {
  const page = (id: string, title: string): PickerItem => ({ id, label: title, title })
  const create: PickerItem = { id: '__create__', label: 'typed', isCreate: true }
  const day = typedDay('tomorrow') as string
  const search =
    (byQuery: Record<string, PickerItem[]>) =>
    async (query: string): Promise<PickerItem[]> => [...(byQuery[query] ?? []), create]

  it('puts a day without a page first, to be made under its date', async () => {
    const plans = page('P', 'tomorrow plans')
    const [first, ...rest] = await itemsWithTypedDay(search({ tomorrow: [plans] }), 'tomorrow')
    expect(first).toMatchObject({ label: displayPageTitle(day), title: day, isCreate: true })
    expect(rest).toEqual([plans, create])
  })

  it('puts the page a day has first, once', async () => {
    const own = page('D', day)
    expect(await itemsWithTypedDay(search({ [day]: [own] }), 'tomorrow')).toEqual([own, create])
    expect(await itemsWithTypedDay(search({ [day]: [own] }), day)).toEqual([own, create])
  })

  it('leaves a page of the very name typed ahead of the day', async () => {
    const named = page('N', 'Tomorrow')
    const items = await itemsWithTypedDay(search({ tomorrow: [named] }), 'tomorrow')
    expect(items.map((item) => item.title)).toEqual(['Tomorrow', day, undefined])
  })

  it('offers a day without its year in both years when the past one has a page, the nearer first', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 23, 12) })
    onTestFinished(() => void vi.useRealTimers())
    const past = page('D', '2026-11-20')
    const titles = async (typed: string, pages: Record<string, PickerItem[]>) =>
      (await itemsWithTypedDay(search(pages), typed)).map((item) => item.title)
    const has = { '2026-11-20': [past] }
    expect(await titles('nov 20', has)).toEqual(['2026-11-20', '2027-11-20', undefined])
    expect(await titles('Fri, Nov 20', has)).toEqual(['2026-11-20', '2027-11-20', undefined])
    expect(await titles('nov 20', {})).toEqual(['2027-11-20', undefined])
    // The words find that page too, and it is listed once.
    const found = { ...has, 'nov 20': [past] }
    expect(await titles('nov 20', found)).toEqual(['2026-11-20', '2027-11-20', undefined])
    const early = { '2026-01-05': [page('E', '2026-01-05')] }
    expect(await titles('jan 5', early)).toEqual(['2027-01-05', '2026-01-05', undefined])
  })

  it('changes nothing for a text that names no day', async () => {
    const roadmap = page('R', 'Roadmap')
    expect(await itemsWithTypedDay(search({ road: [roadmap] }), 'road')).toEqual([roadmap, create])
  })
})
