/**
 * Slash-command insertion edge cases (T3 / #1024).
 *
 * `BlockTree.test.tsx` only asserts that `insertContent` was *called*, against
 * a mock editor whose selection is pinned at pos 0. It never exercises real
 * selection-replacement, structural commands from a non-default block state,
 * or insert-then-blur (draft autosave). These tests drive the structural
 * handlers through a REAL minimal TipTap editor wired into the synthetic
 * slash-command context, then assert the SETTLED document — what the user
 * would actually see.
 *
 * The editor-insert handlers (`/link`, `/tag`, `/block-ref`, `/code`,
 * `/quote`) operate directly on `ctx.rovingEditor.editor` and never
 * touch the page store, so a real editor + the production handler is the whole
 * code path. `/code` and `/quote` also clear the block's list style, which the
 * mock backend holds here.
 */

import type { InvokeArgs } from '@tauri-apps/api/core'
import { invoke } from '@tauri-apps/api/core'
import { renderHook } from '@testing-library/react'
import { Editor } from '@tiptap/core'
import Blockquote from '@tiptap/extension-blockquote'
import Bold from '@tiptap/extension-bold'
import CodeBlock from '@tiptap/extension-code-block'
import Document from '@tiptap/extension-document'
import Heading from '@tiptap/extension-heading'
import Paragraph from '@tiptap/extension-paragraph'
import Text from '@tiptap/extension-text'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'

import { refuseInvoke } from '@/__tests__/helpers/invoke'
import { makeSyntheticCtx } from '@/components/block-tree/use-block-slash-commands/__tests__/test-utils'
import { useSlashCommandStructural } from '@/components/block-tree/use-block-slash-commands/useSlashCommandStructural'
import type { DocNode } from '@/editor/types'
import { registerActiveDraftFlush } from '@/lib/active-draft-flush'
import type { PropertyRow } from '@/lib/bindings'
import { listStyleFromRows, setListStyle } from '@/lib/list-style'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { SEED_IDS, seedBlocks } from '@/lib/tauri-mock/seed'
import { undoHolds } from '@/stores/undo-holds'

vi.mock('@/lib/announcer', () => ({ announce: vi.fn() }))
vi.mock('@/lib/logger', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

const EXTENSIONS = [Document, Paragraph, Text, Bold, Heading, Blockquote, CodeBlock]

let editor: Editor | undefined

afterEach(() => {
  editor?.destroy()
  editor = undefined
  vi.clearAllMocks()
})

beforeEach(() => {
  vi.clearAllMocks()
  seedBlocks()
  vi.mocked(invoke).mockImplementation(async (cmd: string, args?: InvokeArgs) =>
    dispatch(cmd, args),
  )
})

const BLOCK_ID = SEED_IDS.BLOCK_GS_1
const styleOf = () =>
  listStyleFromRows(dispatch('get_properties', { blockId: BLOCK_ID }) as PropertyRow[])

/**
 * Build a real editor whose initial doc is a single paragraph holding
 * `initialText`, wire it into a fresh synthetic ctx, and return both. Caret
 * defaults to doc-end; callers reposition via `editor.commands.setTextSelection`.
 */
function buildCtxWithEditor(initialText: string) {
  editor = new Editor({
    element: document.createElement('div'),
    extensions: EXTENSIONS,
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
  const { ctx } = makeSyntheticCtx({ blockId: BLOCK_ID })
  ctx.rovingEditor.editor = editor as unknown as typeof ctx.rovingEditor.editor
  return ctx
}

/** Text content of the first paragraph (or whatever the first block is). */
function firstParaText(): string {
  if (!editor) throw new Error('no editor')
  return editor.state.doc.child(0).textContent
}

describe('T3 — /link selection replacement', () => {
  it('replaces selected text with the `[[` trigger', async () => {
    const { result } = renderHook(() => useSlashCommandStructural())
    const ctx = buildCtxWithEditor('hello world')
    if (!editor) throw new Error('no editor')

    // Select "world" (positions 7..12 in a `<p>hello world</p>` doc:
    // pos 1 is the start of text, "world" begins at offset 6 → from=7,to=12).
    editor.commands.setTextSelection({ from: 7, to: 12 })
    expect(editor.state.doc.textBetween(7, 12)).toBe('world')

    await result.current.exact['link']?.(ctx, { id: 'link', label: 'Link' })

    // The selected "world" is gone; the trigger replaced it. "hello " stays.
    expect(firstParaText()).toBe('hello [[')
  })
})

describe('T3 — /tag with a multi-word selection', () => {
  it('replaces the whole multi-word selection with the `@` trigger', async () => {
    const { result } = renderHook(() => useSlashCommandStructural())
    const ctx = buildCtxWithEditor('one two three')
    if (!editor) throw new Error('no editor')

    // Select "two three" (offset 4..13 → from=5, to=14).
    editor.commands.setTextSelection({ from: 5, to: 14 })
    expect(editor.state.doc.textBetween(5, 14)).toBe('two three')

    await result.current.exact['tag']?.(ctx, { id: 'tag', label: 'Tag' })

    expect(firstParaText()).toBe('one @')
  })

  it('/block-ref replaces a selection with the `((` trigger', async () => {
    const { result } = renderHook(() => useSlashCommandStructural())
    const ctx = buildCtxWithEditor('see other')
    if (!editor) throw new Error('no editor')

    editor.commands.setTextSelection({ from: 5, to: 10 }) // "other"
    await result.current.exact['block-ref']?.(ctx, { id: 'block-ref', label: 'Block ref' })

    expect(firstParaText()).toBe('see ((')
  })
})

describe('T3 — /code and /quote from a non-default block state', () => {
  it('/code toggles a paragraph WITH an active text selection into a code block', async () => {
    const { result } = renderHook(() => useSlashCommandStructural())
    const ctx = buildCtxWithEditor('const x = 1')
    if (!editor) throw new Error('no editor')

    editor.commands.setTextSelection({ from: 1, to: 12 }) // whole line selected
    await result.current.exact['code']?.(ctx, { id: 'code', label: 'Code' })

    // First block is now a code block carrying the original text.
    expect(editor.state.doc.child(0).type.name).toBe('codeBlock')
    expect(firstParaText()).toBe('const x = 1')
    // toggleCodeBlockSafely re-anchors the caret to doc-end (inside the block).
    expect(editor.state.selection.empty).toBe(true)
  })

  it('/quote toggles a heading block (non-default state) into a blockquote', async () => {
    const { result } = renderHook(() => useSlashCommandStructural())
    editor = new Editor({
      element: document.createElement('div'),
      extensions: EXTENSIONS,
      content: {
        type: 'doc',
        content: [
          { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Title' }] },
        ],
      },
    })
    const { ctx } = makeSyntheticCtx({ blockId: BLOCK_ID })
    ctx.rovingEditor.editor = editor as unknown as typeof ctx.rovingEditor.editor

    editor.commands.setTextSelection({ from: 1, to: 6 })
    await result.current.exact['quote']?.(ctx, { id: 'quote', label: 'Quote' })

    // The heading is now wrapped in a blockquote (toggleBlockquote wraps the
    // current block); the title text is preserved inside.
    expect(editor.state.doc.child(0).type.name).toBe('blockquote')
    expect(editor.state.doc.textContent).toContain('Title')
  })

  // A code block or a quote is not a list, as a heading or a callout is not.
  it.each(['code', 'quote'] as const)('/%s clears a bulleted block’s list style', async (id) => {
    await setListStyle(BLOCK_ID, 'bullet')
    expect(styleOf()).toBe('bullet')
    const { result } = renderHook(() => useSlashCommandStructural())
    const ctx = buildCtxWithEditor('item')

    await result.current.exact[id]?.(ctx, { id, label: id })

    expect(editor?.state.doc.child(0).type.name).toBe(id === 'code' ? 'codeBlock' : 'blockquote')
    expect(styleOf()).toBe('none')
  })

  // #4577's shape: the editor's commit carries the code block before the style goes, so a
  // Discard straight after cannot leave a plain block that lost its bullet.
  it('/code commits the code block before it clears the list style', async () => {
    await setListStyle(BLOCK_ID, 'bullet')
    const { result } = renderHook(() => useSlashCommandStructural())
    const ctx = buildCtxWithEditor('item')
    const committed: Array<{ type: string | undefined; style: string }> = []
    const unregister = registerActiveDraftFlush(BLOCK_ID, async () => {
      committed.push({ type: editor?.state.doc.child(0).type.name, style: styleOf() })
    })
    try {
      await result.current.exact['code']?.(ctx, { id: 'code', label: 'code' })
    } finally {
      unregister()
    }

    expect(committed).toEqual([{ type: 'codeBlock', style: 'bullet' }])
    expect(styleOf()).toBe('none')
  })

  it('/code says so when the list style is not cleared', async () => {
    await setListStyle(BLOCK_ID, 'bullet')
    const { result } = renderHook(() => useSlashCommandStructural())
    const ctx = buildCtxWithEditor('item')
    refuseInvoke(vi.mocked(invoke), ['delete_property'])

    await result.current.exact['code']?.(ctx, { id: 'code', label: 'code' })

    expect(toast.error).toHaveBeenCalledExactlyOnceWith('blockTree.clearListStyleFailed')
    expect(styleOf()).toBe('bullet')
  })

  it.each(['code', 'quote'] as const)('an undo waits for /%s to clear the style', async (id) => {
    await setListStyle(BLOCK_ID, 'bullet')
    const { result } = renderHook(() => useSlashCommandStructural())
    const ctx = buildCtxWithEditor('item')

    // The save answers a task later, as the backend does.
    const unregister = registerActiveDraftFlush(BLOCK_ID, () => new Promise((r) => setTimeout(r)))
    onTestFinished(unregister)

    void result.current.exact[id]?.(ctx, { id, label: id })
    await Promise.all(undoHolds(ctx.rootParentId))

    expect(styleOf()).toBe('none')
  })
})

describe('T3 — insert-then-immediate-blur draft autosave state', () => {
  it('reading the editor JSON right after /link insert captures the post-insert draft', async () => {
    // Draft autosave (EditableBlock blur → unmount → computeContentDelta) reads
    // `editor.getJSON()`. After a /link insert + selection replacement, that
    // snapshot must reflect the replaced text, not the pre-insert content.
    const { result } = renderHook(() => useSlashCommandStructural())
    const ctx = buildCtxWithEditor('draft body')
    if (!editor) throw new Error('no editor')

    editor.commands.setTextSelection({ from: 7, to: 11 }) // "body"
    await result.current.exact['link']?.(ctx, { id: 'link', label: 'Link' })

    // Simulate the blur read: serialize-ready JSON of the live doc.
    const json = editor.getJSON() as DocNode
    const para = json.content?.[0]
    expect(para?.type).toBe('paragraph')
    const text = (para?.content ?? []).map((n) => ('text' in n ? n.text : '')).join('')
    expect(text).toBe('draft [[')
  })
})
