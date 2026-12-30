/**
 * Structural slash commands: headings (h1..h6), callouts (default + per-type),
 * code/quote toggles, numbered list, divider, table (opens the size grid), plus
 * the link/tag/query insert chains.
 */

import type { InvokeArgs } from '@tauri-apps/api/core'
import { invoke } from '@tauri-apps/api/core'
import { renderHook } from '@testing-library/react'
import type { Editor } from '@tiptap/react'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'

import { makeBlockRow, withOps } from '@/__tests__/fixtures'
import { stubInvoke } from '@/__tests__/helpers/invoke'
import { makeSyntheticCtx } from '@/components/block-tree/use-block-slash-commands/__tests__/test-utils'
import { useSlashCommandStructural } from '@/components/block-tree/use-block-slash-commands/useSlashCommandStructural'
import { openSlashPicker } from '@/editor/extensions/slash-command'
import { serialize } from '@/editor/markdown-serializer'
import { registerActiveDraftFlush } from '@/lib/active-draft-flush'
import type { PropertyRow, SplitBlockRequest } from '@/lib/bindings'
import { listStyleFromRows, onListStyleShown, setListStyle } from '@/lib/list-style'
import { SHOW_SHORTCUTS_EVENT } from '@/lib/overlay-events'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { SEED_IDS, seedBlocks } from '@/lib/tauri-mock/seed'
import { useBlockStore } from '@/stores/blocks'
import { useSpaceStore } from '@/stores/space'
import { useUndoStore } from '@/stores/undo'

vi.mock('@/lib/announcer', () => ({ announce: vi.fn() }))
vi.mock('@/editor/extensions/slash-command', () => ({ openSlashPicker: vi.fn() }))
vi.mock('@/lib/logger', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))
vi.mock('@/editor/markdown-serializer', () => ({
  serialize: vi.fn(() => 'serialized'),
}))
// #4552 slice 2 — `setListStyle` is a real IPC-backed write (`setProperty`);
// stub it so these tests exercise ONLY the dispatch wiring, not the property
// IPC path (already covered by `list-style.test.ts`). `listStyleForBlockType`
// stays real (a pure function).
vi.mock('@/lib/list-style', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/list-style')>()
  return { ...actual, setListStyle: vi.fn().mockResolvedValue([]) }
})

const mockedInvoke = vi.mocked(invoke)
const mockedOpenSlashPicker = vi.mocked(openSlashPicker)
const mockedSetListStyle = vi.mocked(setListStyle)
const originalOnNewAction = useUndoStore.getState().onNewAction

afterEach(() => {
  useUndoStore.setState({
    ...useUndoStore.getState(),
    onNewAction: originalOnNewAction,
    pages: new Map(),
  })
})

beforeEach(() => {
  vi.clearAllMocks()
  // A `…Once` stub a test leaves unconsumed would otherwise answer the next test's call.
  mockedSetListStyle.mockReset().mockResolvedValue([])
  // `edit_block` (the applyContentEdit backbone) resolves a `WithOps`
  // envelope; give it a wire-faithful default so the undo-ref capture path is
  // exercised instead of tripping on an `undefined` response.
  mockedInvoke.mockImplementation(async (cmd: string, args?: unknown) => {
    if (cmd === 'edit_block') {
      const { toText } = args as { toText: string }
      return { id: 'BLOCK_1', content: toText, op_refs: [{ device_id: 'dev1', seq: 3 }] }
    }
    if (cmd === 'create_block') {
      const { blockId, content } = args as { blockId: string; content: string }
      return withOps(makeBlockRow({ id: blockId, content }))
    }
    if (cmd === 'split_block') {
      const { request: split } = args as { request: SplitBlockRequest }
      return withOps({
        block: makeBlockRow({ id: split.blockId, content: split.before }),
        created: makeBlockRow({ id: split.newBlockId, content: split.after }),
      })
    }
    return undefined
  })
  useSpaceStore.setState({ currentSpaceId: 'SPACE_TEST' })
})

/** What a command's text is mounted with here, where no editor holds a selection. */
const NOTHING_HELD = { cursorPlacement: undefined }

/** An editor whose document only this file's serializer reads, as `serialized`. */
const unreadableEditor = () => ({
  getJSON: () => ({ type: 'doc' }),
  state: { doc: { descendants: () => {} }, selection: { anchor: 0, head: 0 } },
})

describe('useSlashCommandStructural — headings', () => {
  it.each([1, 2, 3, 4, 5, 6])(
    'h%i prefixes existing content with the right hash count',
    async (n) => {
      const { result } = renderHook(() => useSlashCommandStructural())
      const { ctx, mount, pageStore } = makeSyntheticCtx()
      pageStore.setState({
        blocks: pageStore
          .getState()
          .blocks.map((b) =>
            b.id === 'BLOCK_1' ? Object.assign({}, b, { content: 'plain text' }) : b,
          ),
      })

      await result.current.exact[`h${n}`]?.(ctx, { id: `h${n}`, label: `Heading ${n}` })

      const expected = `${'#'.repeat(n)} plain text`
      expect(mockedInvoke).toHaveBeenCalledWith('edit_block', {
        blockId: 'BLOCK_1',
        toText: expected,
        baseText: 'plain text',
      })
      expect(mount).toHaveBeenCalledWith('BLOCK_1', expected, NOTHING_HELD)
    },
  )

  it.each([
    ['### already-h3', '# already-h3'],
    ['Issue # 12', '# Issue # 12'],
    ['> A quote', '# A quote'],
    ['> [!TIP] A tip', '# A tip'],
    ['- An item', '# An item'],
    ['```js\nlet a\n```', '# let a'],
  ])('h1 replaces only the marker the block starts with: %s', async (content, toText) => {
    const { result } = renderHook(() => useSlashCommandStructural())
    const { ctx } = makeSyntheticCtx()
    ctx.pageStore.setState({
      blocks: ctx.pageStore
        .getState()
        .blocks.map((b) => (b.id === 'BLOCK_1' ? Object.assign({}, b, { content }) : b)),
    })
    await result.current.exact['h1']?.(ctx, { id: 'h1', label: 'Heading 1' })
    expect(mockedInvoke).toHaveBeenCalledWith('edit_block', {
      blockId: 'BLOCK_1',
      toText,
      baseText: content,
    })
  })

  it('heading slash command notifies undo', async () => {
    const onNewAction = vi.fn()
    useUndoStore.setState({ ...useUndoStore.getState(), onNewAction })
    const { result } = renderHook(() => useSlashCommandStructural())
    const { ctx } = makeSyntheticCtx()
    await result.current.exact['h1']?.(ctx, { id: 'h1', label: 'Heading 1' })
    // The edit's captured op_refs ride along for ref-addressed undo.
    expect(onNewAction).toHaveBeenCalledWith('PAGE_1', [{ device_id: 'dev1', seq: 3 }])
  })
})

describe('useSlashCommandStructural — callouts, and the list style they and headings clear', () => {
  it('/callout uses the info type', async () => {
    const { result } = renderHook(() => useSlashCommandStructural())
    const { ctx } = makeSyntheticCtx()
    ctx.pageStore.setState({
      blocks: ctx.pageStore
        .getState()
        .blocks.map((b) =>
          b.id === 'BLOCK_1' ? Object.assign({}, b, { content: 'note-text' }) : b,
        ),
    })
    await result.current.exact['callout']?.(ctx, { id: 'callout', label: 'Callout' })
    expect(mockedInvoke).toHaveBeenCalledWith('edit_block', {
      blockId: 'BLOCK_1',
      toText: '> [!INFO] note-text',
      baseText: 'note-text',
    })
  })

  it.each([
    ['callout-warning', '> [!WARNING] careful'],
    ['callout-tip', '> [!TIP] careful'],
    ['callout-error', '> [!ERROR] careful'],
    ['callout-note', '> [!NOTE] careful'],
  ] as const)('%s prefixed handler picks up the type from the id', async (id, expected) => {
    const { result } = renderHook(() => useSlashCommandStructural())
    const { ctx } = makeSyntheticCtx()
    ctx.pageStore.setState({
      blocks: ctx.pageStore
        .getState()
        .blocks.map((b) => (b.id === 'BLOCK_1' ? Object.assign({}, b, { content: 'careful' }) : b)),
    })
    const handler = result.current.prefix.find(([p]) => p === 'callout-')?.[1]
    expect(handler).toBeDefined()
    await handler?.(ctx, { id, label: id })
    expect(mockedInvoke).toHaveBeenCalledWith('edit_block', {
      blockId: 'BLOCK_1',
      toText: expected,
      baseText: 'careful',
    })
  })

  it.each([
    ['one\ntwo', '> [!INFO] one\n> two'],
    ['> [!TIP] one\n> two', '> [!INFO] one\n> two'],
    ['```js\nlet a\nlet b\n```', '> [!INFO] let a\n> let b'],
  ])('/callout takes every line of %j', async (content, toText) => {
    const { result } = renderHook(() => useSlashCommandStructural())
    const { ctx, pageStore } = makeSyntheticCtx({
      blocks: [{ id: 'BLOCK_1', content, parent_id: 'PAGE_1' }],
    })
    await result.current.exact['callout']?.(ctx, { id: 'callout', label: 'Callout' })
    expect(pageStore.getState().blocksById.get('BLOCK_1')?.content).toBe(toText)
  })

  // A heading or a callout is not a list: like every Turn into target but the two
  // lists, it drops a bulleted block's `listStyle`, read back here from the mock
  // backend. `/code` and `/quote` are pinned in the edge-case file, on a real editor.
  it.each(['h1', 'h2', 'h6', 'callout', 'callout-warning'])(
    '%s clears the block’s list style',
    async (id) => {
      seedBlocks()
      mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => dispatch(cmd, args))
      const actual = await vi.importActual<typeof import('@/lib/list-style')>('@/lib/list-style')
      mockedSetListStyle.mockImplementationOnce(actual.setListStyle)
      const blockId = SEED_IDS.BLOCK_GS_1
      await actual.setListStyle(blockId, 'bullet')
      const styleOf = () =>
        listStyleFromRows(dispatch('get_properties', { blockId }) as PropertyRow[])
      expect(styleOf()).toBe('bullet')

      const { result } = renderHook(() => useSlashCommandStructural())
      const { ctx } = makeSyntheticCtx({ blockId })
      const handler =
        result.current.exact[id] ?? result.current.prefix.find(([p]) => p === 'callout-')?.[1]
      await handler?.(ctx, { id, label: id })

      expect(styleOf()).toBe('none')
      expect(toast.error).not.toHaveBeenCalled()
    },
  )

  // A refused `edit_block` leaves the block as it was: still a list, and told once.
  it.each([
    ['h1', 'blockTree.setHeadingFailed'],
    ['callout', 'slash.calloutFailed'],
    ['callout-warning', 'slash.calloutFailed'],
    ['turn-paragraph', 'slash.turnIntoFailed'],
  ])('%s keeps the list style when the edit is refused', async (id, failKey) => {
    seedBlocks()
    mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => {
      if (cmd === 'edit_block') throw new Error('refused')
      return dispatch(cmd, args)
    })
    const actual = await vi.importActual<typeof import('@/lib/list-style')>('@/lib/list-style')
    mockedSetListStyle.mockImplementation(actual.setListStyle)
    const blockId = SEED_IDS.BLOCK_GS_1
    await actual.setListStyle(blockId, 'bullet')
    const styleOf = () =>
      listStyleFromRows(dispatch('get_properties', { blockId }) as PropertyRow[])

    const { result } = renderHook(() => useSlashCommandStructural())
    const { ctx } = makeSyntheticCtx({ blockId })
    const handler =
      result.current.exact[id] ?? result.current.prefix.find(([p]) => id.startsWith(p))?.[1]
    await handler?.(ctx, { id, label: id })

    expect(styleOf()).toBe('bullet')
    expect(toast.error).toHaveBeenCalledTimes(1)
    expect(toast.error).toHaveBeenCalledWith(failKey)
  })

  it('/h2 toasts once when clearing the list style fails', async () => {
    mockedSetListStyle.mockRejectedValueOnce(new Error('boom'))
    const { result } = renderHook(() => useSlashCommandStructural())
    const { ctx } = makeSyntheticCtx()

    await result.current.exact['h2']?.(ctx, { id: 'h2', label: 'H2' })

    expect(mockedInvoke).toHaveBeenCalledWith('edit_block', {
      blockId: 'BLOCK_1',
      toText: '## hello',
      baseText: 'hello',
    })
    expect(toast.error).toHaveBeenCalledTimes(1)
    expect(toast.error).toHaveBeenCalledWith('blockTree.clearListStyleFailed')
  })

  it('/callout toasts once when clearing the list style fails', async () => {
    mockedSetListStyle.mockRejectedValueOnce(new Error('boom'))
    const { result } = renderHook(() => useSlashCommandStructural())
    const { ctx } = makeSyntheticCtx()

    await result.current.exact['callout']?.(ctx, { id: 'callout', label: 'Callout' })

    expect(mockedInvoke).toHaveBeenCalledWith('edit_block', {
      blockId: 'BLOCK_1',
      toText: '> [!INFO] hello',
      baseText: 'hello',
    })
    expect(toast.error).toHaveBeenCalledTimes(1)
    expect(toast.error).toHaveBeenCalledWith('slash.calloutFailed')
  })

  it('/turn keeps a task’s state, and toasts once, when its list style is not saved', async () => {
    stubInvoke(mockedInvoke, {
      edit_block: () => withOps(makeBlockRow({ id: 'BLOCK_1' })),
      set_todo_state_batch: () => withOps({ updated: 1 }),
    })
    mockedSetListStyle.mockRejectedValueOnce(new Error('boom'))
    const { result } = renderHook(() => useSlashCommandStructural())
    const { ctx, pageStore } = makeSyntheticCtx()
    pageStore.setState((state) => ({
      blocks: state.blocks.map((b) => ({ ...b, todo_state: 'TODO' })),
    }))

    const turnInto = result.current.prefix.find(([p]) => p === 'turn-')?.[1]
    await turnInto?.(ctx, { id: 'turn-bullet-list', label: 'Bullet list' })

    expect(pageStore.getState().blocksById.get('BLOCK_1')?.todo_state).toBe('TODO')
    expect(toast.error).toHaveBeenCalledTimes(1)
    expect(toast.error).toHaveBeenCalledWith('slash.turnIntoFailed')
  })
})

describe('useSlashCommandStructural — list, divider (#4552 slice 2)', () => {
  // `/numbered-list` and `/bullet-list` now set the `listStyle` block
  // property instead of prepending a `1. ` / `- ` markdown marker — the
  // marker is drawn from that property (`ListMarker.tsx`), not from content.
  it('numbered-list sets listStyle=ordered and does NOT edit content', async () => {
    const { result } = renderHook(() => useSlashCommandStructural())
    const { ctx } = makeSyntheticCtx()
    ctx.pageStore.setState({
      blocks: ctx.pageStore
        .getState()
        .blocks.map((b) => (b.id === 'BLOCK_1' ? Object.assign({}, b, { content: 'item' }) : b)),
    })
    await result.current.exact['numbered-list']?.(ctx, {
      id: 'numbered-list',
      label: 'Numbered list',
    })
    expect(mockedSetListStyle).toHaveBeenCalledWith('BLOCK_1', 'ordered')
    expect(mockedInvoke).not.toHaveBeenCalledWith(
      'edit_block',
      expect.objectContaining({ blockId: 'BLOCK_1' }),
    )
  })

  it('bullet-list sets listStyle=bullet and does NOT edit content', async () => {
    const { result } = renderHook(() => useSlashCommandStructural())
    const { ctx } = makeSyntheticCtx()
    await result.current.exact['bullet-list']?.(ctx, { id: 'bullet-list', label: 'Bullet list' })
    expect(mockedSetListStyle).toHaveBeenCalledWith('BLOCK_1', 'bullet')
    expect(mockedInvoke).not.toHaveBeenCalledWith(
      'edit_block',
      expect.objectContaining({ blockId: 'BLOCK_1' }),
    )
  })

  // A heading shows no bullet or number, so a list style stored on it is one nobody
  // sees: the command makes it a list paragraph, as Turn into does. Read back from
  // the mock backend.
  it.each([
    ['bullet-list', 'bullet'],
    ['numbered-list', 'ordered'],
  ] as const)('%s on a heading makes it a paragraph styled %s', async (id, style) => {
    seedBlocks()
    mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => dispatch(cmd, args))
    const actual = await vi.importActual<typeof import('@/lib/list-style')>('@/lib/list-style')
    mockedSetListStyle.mockImplementation(actual.setListStyle)
    const blockId = SEED_IDS.BLOCK_GS_1
    dispatch('edit_block', { blockId, toText: '# Title' })

    const { result } = renderHook(() => useSlashCommandStructural())
    const { ctx } = makeSyntheticCtx({
      blockId,
      blocks: [{ id: blockId, content: '# Title', parent_id: 'PAGE_1' }],
    })
    await result.current.exact[id]?.(ctx, { id, label: id })

    expect((dispatch('get_block', { blockId }) as { content: string }).content).toBe('Title')
    expect(listStyleFromRows(dispatch('get_properties', { blockId }) as PropertyRow[])).toBe(style)
    expect(toast.error).not.toHaveBeenCalled()
  })

  // The editor parses `+ ` as text, not a bullet, so it is the user's to keep.
  it('bullet-list keeps the text of a paragraph opening with `+ `', async () => {
    seedBlocks()
    mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => dispatch(cmd, args))
    const actual = await vi.importActual<typeof import('@/lib/list-style')>('@/lib/list-style')
    mockedSetListStyle.mockImplementation(actual.setListStyle)
    const blockId = SEED_IDS.BLOCK_GS_1
    dispatch('edit_block', { blockId, toText: '+ 1 for this' })

    const { result } = renderHook(() => useSlashCommandStructural())
    const { ctx } = makeSyntheticCtx({
      blockId,
      blocks: [{ id: blockId, content: '+ 1 for this', parent_id: 'PAGE_1' }],
    })
    await result.current.exact['bullet-list']?.(ctx, { id: 'bullet-list', label: 'Bullet' })

    expect((dispatch('get_block', { blockId }) as { content: string }).content).toBe('+ 1 for this')
    expect(listStyleFromRows(dispatch('get_properties', { blockId }) as PropertyRow[])).toBe(
      'bullet',
    )
  })

  it('numbered-list reports the failure toast when setListStyle rejects', async () => {
    mockedSetListStyle.mockRejectedValueOnce(new Error('boom'))
    const { result } = renderHook(() => useSlashCommandStructural())
    const { ctx } = makeSyntheticCtx()
    // Must not throw — the handler catches and reports via `notify.error`.
    await expect(
      result.current.exact['numbered-list']?.(ctx, { id: 'numbered-list', label: 'Numbered list' }),
    ).resolves.toBeUndefined()
  })

  // The PAIR; `handleListStyle`'s docblock is the defect.
  //
  // Both halves have to be asserted together: asserting only `setListStyle`
  // passes on the broken code, and asserting only the content passes on a
  // handler that flushed and then forgot to write the style. The registration
  // below stands in for `useDebouncedContentCommit`'s (the synthetic ctx has
  // no live TipTap instance): it is the same `registerActiveDraftFlush`
  // bridge, committing through the page store's `edit` as the real one does.
  it('flushes the pending in-editor content before writing listStyle (#4577)', async () => {
    mockedInvoke.mockImplementation(async (cmd: string, args?: unknown) => {
      if (cmd === 'edit_block') {
        return {
          id: 'BLOCK_1',
          content: (args as { toText: string }).toText,
          op_refs: [{ device_id: 'dev1', seq: 4 }],
        }
      }
      return undefined
    })
    const { result } = renderHook(() => useSlashCommandStructural())
    const { ctx, pageStore } = makeSyntheticCtx()
    const unregister = registerActiveDraftFlush('BLOCK_1', async () => {
      await pageStore.getState().edit('BLOCK_1', 'typed but uncommitted')
    })
    try {
      await result.current.exact['numbered-list']?.(ctx, {
        id: 'numbered-list',
        label: 'Numbered list',
      })
    } finally {
      unregister()
    }

    // Re-read the store rather than asserting the call shape: this is the
    // content a subsequent Discard would leave behind.
    expect(pageStore.getState().blocksById.get('BLOCK_1')?.content).toBe('typed but uncommitted')
    expect(mockedSetListStyle).toHaveBeenCalledWith('BLOCK_1', 'ordered')
  })

  // A content-writing command (`/h2`) puts its text in the editor and the store before its
  // `edit_block` goes out. With the editor still on the old text, a leave or a pending commit while
  // the write was in flight wrote that text after the command's and erased it.
  it('shows the list style while the save before it is on its way, and takes it back when that fails', async () => {
    const { result } = renderHook(() => useSlashCommandStructural())
    const { ctx } = makeSyntheticCtx()
    const seen: unknown[] = []
    const stopViewing = onListStyleShown((blockId, style) => {
      seen.push([blockId, style])
      return (written) => seen.push(written)
    })
    let fail: ((err: Error) => void) | undefined
    const unregister = registerActiveDraftFlush(
      'BLOCK_1',
      () =>
        new Promise((_, reject) => {
          fail = reject
        }),
    )
    try {
      const done = result.current.exact['bullet-list']?.(ctx, {
        id: 'bullet-list',
        label: 'Bullet',
      })
      expect(seen).toEqual([['BLOCK_1', 'bullet']])
      fail?.(new Error('refused'))
      await done
      expect(seen).toEqual([['BLOCK_1', 'bullet'], false])
      expect(vi.mocked(setListStyle)).not.toHaveBeenCalled()
    } finally {
      unregister()
      stopViewing()
    }
  })

  it("puts the command's text in the editor and the store before its write goes out (#6935)", async () => {
    const { result } = renderHook(() => useSlashCommandStructural())
    const { ctx, pageStore, mount } = makeSyntheticCtx()
    const atWrite: Array<{ toText: string; mounted: unknown; stored: string | null | undefined }> =
      []
    mockedInvoke.mockImplementation(async (cmd: string, args?: unknown) => {
      if (cmd !== 'edit_block') return undefined
      const { toText } = args as { toText: string }
      atWrite.push({
        toText,
        mounted: mount.mock.calls.at(-1),
        stored: pageStore.getState().blocksById.get('BLOCK_1')?.content,
      })
      return { id: 'BLOCK_1', content: toText, op_refs: [{ device_id: 'dev1', seq: 1 }] }
    })

    await result.current.exact['h2']?.(ctx, { id: 'h2', label: 'Heading 2' })

    expect(atWrite).toEqual([
      { toText: '## hello', mounted: ['BLOCK_1', '## hello', NOTHING_HELD], stored: '## hello' },
    ])
    expect(mount).toHaveBeenCalledTimes(1)
  })

  it("a keystroke while the command's write is on its way builds on the command's text (#6935)", async () => {
    const { result } = renderHook(() => useSlashCommandStructural())
    const { ctx, pageStore, mount } = makeSyntheticCtx()
    let answer: () => void = () => undefined
    const written: string[] = []
    mockedInvoke.mockImplementation(async (cmd: string, args?: unknown) => {
      if (cmd !== 'edit_block') return undefined
      const { toText } = args as { toText: string }
      written.push(toText)
      if (toText === '## hello') await new Promise<void>((resolve) => (answer = resolve))
      return {
        id: 'BLOCK_1',
        content: toText,
        op_refs: [{ device_id: 'dev1', seq: written.length }],
      }
    })

    const running = result.current.exact['h2']?.(ctx, { id: 'h2', label: 'Heading 2' })
    await vi.waitFor(() => expect(written).toEqual(['## hello']))
    // The editor already holds the command's text, so the keystroke's commit carries it.
    expect(mount).toHaveBeenLastCalledWith('BLOCK_1', '## hello', NOTHING_HELD)
    const typed = pageStore.getState().edit('BLOCK_1', '## hello!')
    answer()
    await Promise.all([running, typed])

    expect(written).toEqual(['## hello', '## hello!'])
    expect(mount).toHaveBeenCalledTimes(1)
    expect(pageStore.getState().blocksById.get('BLOCK_1')?.content).toBe('## hello!')
  })

  it('a refused write puts back the text the block showed and saves it (#6935)', async () => {
    const { result } = renderHook(() => useSlashCommandStructural())
    const { ctx, pageStore, mount } = makeSyntheticCtx()
    // The editor holds typing its pending commit has not written yet: this file's serializer
    // reads any document as `serialized`.
    ctx.rovingEditor.editor = unreadableEditor() as unknown as NonNullable<
      typeof ctx.rovingEditor.editor
    >
    const written: string[] = []
    mockedInvoke.mockImplementation(async (cmd: string, args?: unknown) => {
      if (cmd !== 'edit_block') return undefined
      const { toText } = args as { toText: string }
      written.push(toText)
      if (toText.startsWith('## '))
        return Promise.reject({ kind: 'validation', message: 'refused' })
      return { id: 'BLOCK_1', content: toText, op_refs: [{ device_id: 'dev1', seq: 2 }] }
    })

    await result.current.exact['h2']?.(ctx, { id: 'h2', label: 'Heading 2' })

    expect(mount).toHaveBeenLastCalledWith('BLOCK_1', 'serialized', NOTHING_HELD)
    await vi.waitFor(() => expect(written).toEqual(['serialized', '## serialized', 'serialized']))
    expect(pageStore.getState().blocksById.get('BLOCK_1')?.content).toBe('serialized')
  })

  it('typing during a refused write is kept and saved (#7019)', async () => {
    const { result } = renderHook(() => useSlashCommandStructural())
    const { ctx, pageStore, mount } = makeSyntheticCtx()
    ctx.rovingEditor.editor = unreadableEditor() as unknown as NonNullable<
      typeof ctx.rovingEditor.editor
    >
    // The command reads `hello` twice; by the refusal the user has typed on top of its text.
    vi.mocked(serialize)
      .mockReturnValueOnce('hello')
      .mockReturnValueOnce('hello')
      .mockReturnValueOnce('## hello!')
    const written: string[] = []
    mockedInvoke.mockImplementation(async (cmd: string, args?: unknown) => {
      if (cmd !== 'edit_block') return undefined
      const { toText } = args as { toText: string }
      written.push(toText)
      if (toText === '## hello') return Promise.reject({ kind: 'validation', message: 'refused' })
      return { id: 'BLOCK_1', content: toText, op_refs: [{ device_id: 'dev1', seq: 3 }] }
    })

    await result.current.exact['h2']?.(ctx, { id: 'h2', label: 'Heading 2' })

    await vi.waitFor(() => expect(written).toEqual(['## hello', '## hello!']))
    expect(mount).toHaveBeenLastCalledWith('BLOCK_1', '## hello', NOTHING_HELD)
    expect(pageStore.getState().blocksById.get('BLOCK_1')?.content).toBe('## hello!')
  })

  it.each([
    ['typing saved by leaving the block is kept', '## serialized!'],
    ['the text before the command comes back in a block left as it was', 'serialized'],
  ])('%s when the command’s write is refused after', async (_what, kept) => {
    const { result } = renderHook(() => useSlashCommandStructural())
    const { ctx, pageStore } = makeSyntheticCtx()
    // The editor holds text no commit has written yet: this file's serializer reads `serialized`.
    ctx.rovingEditor.editor = unreadableEditor() as unknown as NonNullable<
      typeof ctx.rovingEditor.editor
    >
    let refuse: () => void = () => undefined
    const written: string[] = []
    mockedInvoke.mockImplementation(async (cmd: string, args?: unknown) => {
      if (cmd !== 'edit_block') return undefined
      const { toText } = args as { toText: string }
      written.push(toText)
      if (toText === '## serialized') {
        await new Promise<void>((_resolve, reject) => {
          refuse = () => reject(new Error('refused'))
        })
      }
      return { id: 'BLOCK_1', content: toText, op_refs: [{ device_id: 'dev1', seq: 3 }] }
    })

    const running = result.current.exact['h2']?.(ctx, { id: 'h2', label: 'Heading 2' })
    await vi.waitFor(() => expect(written).toEqual(['serialized', '## serialized']))
    ctx.rovingEditor.activeBlockId = null
    const left = kept.endsWith('!') ? pageStore.getState().edit('BLOCK_1', kept) : undefined
    refuse()
    await Promise.all([running, left])
    await pageStore.getState().whenEditsSettle('BLOCK_1')

    expect(written).toEqual(['serialized', '## serialized', kept])
    expect(pageStore.getState().blocksById.get('BLOCK_1')?.content).toBe(kept)
  })

  it('divider goes below the words of its block, with an empty block below it', async () => {
    const { result } = renderHook(() => useSlashCommandStructural())
    const { ctx, pageStore } = makeSyntheticCtx()
    await result.current.exact['divider']?.(ctx, { id: 'divider', label: 'Divider' })
    const { blocks } = pageStore.getState()
    expect(blocks.map((b) => b.content)).toEqual(['hello', '---', ''])
    expect(useBlockStore.getState().focusedBlockId).toBe(blocks[2]?.id)
  })

  it('divider in an empty block is that block', async () => {
    const { result } = renderHook(() => useSlashCommandStructural())
    const { ctx, pageStore } = makeSyntheticCtx({
      blocks: [{ id: 'BLOCK_1', content: '', parent_id: 'PAGE_1' }],
    })
    await result.current.exact['divider']?.(ctx, { id: 'divider', label: 'Divider' })
    const { blocks } = pageStore.getState()
    expect(blocks.map((b) => b.content)).toEqual(['---', ''])
    expect(blocks[0]?.id).toBe('BLOCK_1')
    expect(useBlockStore.getState().focusedBlockId).toBe(blocks[1]?.id)
  })

  it.each([
    ['at the end of the page', null, ['one[^1]', 'child', 'last', '[^2]: ']],
    ['last under the zoomed block', 'BLOCK_1', ['one[^1]', 'child', '[^2]: ', 'last']],
  ])(
    'a footnote takes the next free number, and its note goes %s',
    async (_where, zoomedBlockId, texts) => {
      const { result } = renderHook(() => useSlashCommandStructural())
      const { ctx, pageStore } = makeSyntheticCtx({
        blocks: [
          { id: 'BLOCK_1', content: 'one[^1]', parent_id: 'PAGE_1' },
          { id: 'BLOCK_2', content: 'child', parent_id: 'BLOCK_1' },
          { id: 'BLOCK_3', content: 'last', parent_id: 'PAGE_1' },
        ],
      })
      const insertContent = vi.fn()
      const editor = { commands: { insertContent }, view: { focus: vi.fn() }, getJSON: () => ({}) }
      ctx.rovingEditor = { ...ctx.rovingEditor, editor: editor as unknown as Editor }
      await result.current.exact['footnote']?.(
        { ...ctx, zoomedBlockId },
        { id: 'footnote', label: 'Footnote' },
      )
      expect(insertContent).toHaveBeenCalledExactlyOnceWith({
        type: 'footnote_ref',
        attrs: { label: '2' },
      })
      const { blocks } = pageStore.getState()
      expect(blocks.map((b) => b.content)).toEqual(texts)
      expect(useBlockStore.getState().focusedBlockId).toBe(
        blocks.find((b) => b.content === '[^2]: ')?.id,
      )
    },
  )

  it('a refused divider leaves the caret in the block it was picked in', async () => {
    const refuse = () => Promise.reject(new Error('refused'))
    stubInvoke(mockedInvoke, { create_block: refuse, load_page_subtree: refuse })
    const { result } = renderHook(() => useSlashCommandStructural())
    const { ctx } = makeSyntheticCtx()
    await result.current.exact['divider']?.(ctx, { id: 'divider', label: 'Divider' })
    expect(useBlockStore.getState().focusedBlockId).toBe('BLOCK_1')
  })
})

describe('useSlashCommandStructural — duplicate (#976 item 13)', () => {
  /**
   * A backend that copies whatever `edit_block` last stored for BLOCK_1 and
   * serves both rows back through `load_page_subtree`, so each test reads the
   * copy out of the reloaded store.
   */
  function stubDuplicateBackend(initial: string): void {
    let stored = initial
    let copied: string | null = null
    const row = (id: string, content: string, position: number) =>
      makeBlockRow({ id, content, parent_id: 'PAGE_1', position })
    mockedInvoke.mockImplementation(async (cmd: string, args?: unknown) => {
      const a = (args ?? {}) as Record<string, unknown>
      if (cmd === 'edit_block') {
        stored = a['toText'] as string
        return { id: 'BLOCK_1', content: stored, op_refs: [{ device_id: 'dev1', seq: 5 }] }
      }
      if (cmd === 'duplicate_block') {
        copied = stored
        return {
          op_refs: [{ device_id: 'dev1', seq: 6 }],
          blocks: [row('BLOCK_1_COPY', copied, 2)],
        }
      }
      if (cmd === 'load_page_subtree') {
        const rows = [
          row('BLOCK_1', stored, 1),
          ...(copied === null ? [] : [row('BLOCK_1_COPY', copied, 2)]),
        ]
        return { blocks: rows, truncated: false, total: rows.length }
      }
      return undefined
    })
  }

  beforeEach(() => {
    useSpaceStore.setState({ currentSpaceId: 'SPACE_TEST' })
  })

  it('/duplicate copies the block through duplicate_block and reloads the copy', async () => {
    stubDuplicateBackend('hello')
    const { result } = renderHook(() => useSlashCommandStructural())
    const { ctx, pageStore } = makeSyntheticCtx()

    await result.current.exact['duplicate']?.(ctx, { id: 'duplicate', label: 'Duplicate' })

    expect(mockedInvoke).toHaveBeenCalledWith('duplicate_block', { blockId: 'BLOCK_1' })
    expect(pageStore.getState().blocks.map((b) => [b.id, b.content])).toEqual([
      ['BLOCK_1', 'hello'],
      ['BLOCK_1_COPY', 'hello'],
    ])
  })

  // Same family as `handleListStyle` above: the backend copies the
  // STORED row, so the flush has to land BEFORE `duplicate_block` runs. The
  // copy's content (not a call order) is what proves it: a flush that ran
  // after the command would still copy the pre-typing content.
  it('flushes the pending in-editor content before duplicating (#4577)', async () => {
    stubDuplicateBackend('hello')
    const { result } = renderHook(() => useSlashCommandStructural())
    const { ctx, pageStore } = makeSyntheticCtx()
    // Stands in for `useDebouncedContentCommit`'s registration (the synthetic
    // ctx has no live TipTap instance) — same bridge, same store `edit`.
    const unregister = registerActiveDraftFlush('BLOCK_1', async () => {
      await pageStore.getState().edit('BLOCK_1', 'typed but uncommitted')
    })
    try {
      await result.current.exact['duplicate']?.(ctx, { id: 'duplicate', label: 'Duplicate' })
    } finally {
      unregister()
    }

    expect(pageStore.getState().blocksById.get('BLOCK_1_COPY')?.content).toBe(
      'typed but uncommitted',
    )
  })

  it('/duplicate is a no-op when the focused block is gone (no IPC)', async () => {
    stubDuplicateBackend('hello')
    const { result } = renderHook(() => useSlashCommandStructural())
    const { ctx, pageStore } = makeSyntheticCtx()
    pageStore.setState({ blocks: [] })

    await result.current.exact['duplicate']?.(ctx, { id: 'duplicate', label: 'Duplicate' })

    expect(mockedInvoke).not.toHaveBeenCalled()
    expect(pageStore.getState().blocks).toEqual([])
  })
})

describe('useSlashCommandStructural — turn into (#264)', () => {
  function setContent(
    pageStore: ReturnType<typeof makeSyntheticCtx>['pageStore'],
    content: string,
  ): void {
    // Mirror the heading tests above: `setState({ blocks })` funnels through
    // the store's `setWithBlocksById` wrapper, which rebuilds the `blocksById`
    // map that `readCurrentContent` reads from.
    pageStore.setState({
      blocks: pageStore
        .getState()
        .blocks.map((b) => (b.id === 'BLOCK_1' ? Object.assign({}, b, { content }) : b)),
    })
  }

  it.each([
    ['turn-h1', '# hello world'],
    ['turn-h2', '## hello world'],
    ['turn-h3', '### hello world'],
  ] as const)('%s converts a paragraph to the right heading level', async (id, expected) => {
    const { result } = renderHook(() => useSlashCommandStructural())
    const { ctx, pageStore } = makeSyntheticCtx()
    setContent(pageStore, 'hello world')
    const handler = result.current.prefix.find(([p]) => p === 'turn-')?.[1]
    expect(handler).toBeDefined()
    await handler?.(ctx, { id, label: id })
    expect(mockedInvoke).toHaveBeenCalledWith('edit_block', {
      blockId: 'BLOCK_1',
      toText: expected,
      baseText: 'hello world',
    })
  })

  it('turn-code wraps content in a fenced code block', async () => {
    const { result } = renderHook(() => useSlashCommandStructural())
    const { ctx, pageStore } = makeSyntheticCtx()
    setContent(pageStore, 'hello world')
    const handler = result.current.prefix.find(([p]) => p === 'turn-')?.[1]
    await handler?.(ctx, { id: 'turn-code', label: 'Code block' })
    expect(mockedInvoke).toHaveBeenCalledWith('edit_block', {
      blockId: 'BLOCK_1',
      toText: '```\nhello world\n```',
      baseText: 'hello world',
    })
  })

  it('the bare /turn parent opens the menu on its family, and edits nothing', async () => {
    const { result } = renderHook(() => useSlashCommandStructural())
    const { ctx, pageStore } = makeSyntheticCtx()
    const editor = {} as Editor
    ctx.rovingEditor = { ...ctx.rovingEditor, editor }
    setContent(pageStore, 'hello world')
    await result.current.exact['turn']?.(ctx, { id: 'turn', label: 'Turn into' })
    expect(mockedOpenSlashPicker).toHaveBeenCalledWith(editor, 'turn')
    expect(mockedInvoke).not.toHaveBeenCalledWith(
      'edit_block',
      expect.objectContaining({ blockId: 'BLOCK_1' }),
    )
  })

  it('turn-paragraph strips an existing heading marker', async () => {
    const { result } = renderHook(() => useSlashCommandStructural())
    const { ctx, pageStore } = makeSyntheticCtx()
    setContent(pageStore, '### a heading')
    const handler = result.current.prefix.find(([p]) => p === 'turn-')?.[1]
    await handler?.(ctx, { id: 'turn-paragraph', label: 'Text' })
    expect(mockedInvoke).toHaveBeenCalledWith('edit_block', {
      blockId: 'BLOCK_1',
      toText: 'a heading',
      baseText: '### a heading',
    })
  })

  it('turn-quote wraps content in a blockquote marker', async () => {
    const { result } = renderHook(() => useSlashCommandStructural())
    const { ctx, pageStore } = makeSyntheticCtx()
    setContent(pageStore, 'a thought')
    const handler = result.current.prefix.find(([p]) => p === 'turn-')?.[1]
    await handler?.(ctx, { id: 'turn-quote', label: 'Quote' })
    expect(mockedInvoke).toHaveBeenCalledWith('edit_block', {
      blockId: 'BLOCK_1',
      toText: '> a thought',
      baseText: 'a thought',
    })
  })

  it('turn-callout converts to an info callout', async () => {
    const { result } = renderHook(() => useSlashCommandStructural())
    const { ctx, pageStore } = makeSyntheticCtx()
    setContent(pageStore, 'important')
    const handler = result.current.prefix.find(([p]) => p === 'turn-')?.[1]
    await handler?.(ctx, { id: 'turn-callout', label: 'Callout' })
    expect(mockedInvoke).toHaveBeenCalledWith('edit_block', {
      blockId: 'BLOCK_1',
      toText: '> [!INFO] important',
      baseText: 'important',
    })
  })

  // Turn-into no longer prepends a markdown marker for the
  // two list targets: content stays bare, and the `listStyle` property
  // carries the list-ness instead (`listStyleForBlockType`).
  it('turn-numbered-list leaves content bare and sets listStyle=ordered', async () => {
    const { result } = renderHook(() => useSlashCommandStructural())
    const { ctx, pageStore } = makeSyntheticCtx()
    setContent(pageStore, 'first')
    const handler = result.current.prefix.find(([p]) => p === 'turn-')?.[1]
    await handler?.(ctx, { id: 'turn-numbered-list', label: 'Ordered list' })
    expect(mockedInvoke).toHaveBeenCalledWith('edit_block', {
      blockId: 'BLOCK_1',
      toText: 'first',
      baseText: 'first',
    })
    expect(mockedSetListStyle).toHaveBeenCalledWith('BLOCK_1', 'ordered')
  })

  it('turn-bullet-list leaves content bare and sets listStyle=bullet', async () => {
    const { result } = renderHook(() => useSlashCommandStructural())
    const { ctx, pageStore } = makeSyntheticCtx()
    setContent(pageStore, 'first')
    const handler = result.current.prefix.find(([p]) => p === 'turn-')?.[1]
    await handler?.(ctx, { id: 'turn-bullet-list', label: 'Bullet list' })
    expect(mockedInvoke).toHaveBeenCalledWith('edit_block', {
      blockId: 'BLOCK_1',
      toText: 'first',
      baseText: 'first',
    })
    expect(mockedSetListStyle).toHaveBeenCalledWith('BLOCK_1', 'bullet')
  })

  it.each([
    ['turn-bullet-list', 'bullet', false],
    ['turn-bullet-list', 'bullet', true],
    ['h1', 'none', false],
    ['h1', 'none', true],
    ['callout', 'none', false],
    ['callout', 'none', true],
  ])('%s shows the style %s before its edit answers (refused: %s)', async (id, style, refused) => {
    const seen: unknown[] = []
    const stopViewing = onListStyleShown((blockId, shown) => {
      seen.push([blockId, shown])
      return (written) => seen.push(written)
    })
    onTestFinished(stopViewing)
    let shownAtEdit: unknown[] = []
    mockedInvoke.mockImplementation(async (cmd: string, args?: unknown) => {
      if (cmd !== 'edit_block') return undefined
      shownAtEdit = [...seen]
      if (refused) throw new Error('refused')
      return { id: 'BLOCK_1', content: (args as { toText: string }).toText, op_refs: [] }
    })
    const { result } = renderHook(() => useSlashCommandStructural())
    const { ctx } = makeSyntheticCtx()
    const run =
      result.current.exact[id] ?? result.current.prefix.find(([p]) => id.startsWith(p))?.[1]
    await run?.(ctx, { id, label: id })

    expect(shownAtEdit).toEqual([['BLOCK_1', style]])
    expect(seen).toEqual([['BLOCK_1', style], !refused])
  })

  it('turn-paragraph clears listStyle (converting AWAY from a list)', async () => {
    const { result } = renderHook(() => useSlashCommandStructural())
    const { ctx, pageStore } = makeSyntheticCtx()
    setContent(pageStore, 'first')
    const handler = result.current.prefix.find(([p]) => p === 'turn-')?.[1]
    await handler?.(ctx, { id: 'turn-paragraph', label: 'Text' })
    expect(mockedSetListStyle).toHaveBeenCalledWith('BLOCK_1', 'none')
  })

  it('ignores an unknown turn- id (no edit)', async () => {
    const { result } = renderHook(() => useSlashCommandStructural())
    const { ctx } = makeSyntheticCtx()
    const handler = result.current.prefix.find(([p]) => p === 'turn-')?.[1]
    await handler?.(ctx, { id: 'turn-bogus', label: 'Bogus' })
    expect(mockedInvoke).not.toHaveBeenCalledWith(
      'edit_block',
      expect.objectContaining({ blockId: 'BLOCK_1' }),
    )
  })
})

describe('useSlashCommandStructural — editor inserts (link/tag/query/code/quote)', () => {
  it.each(['link', 'tag', 'code', 'quote'] as const)(
    'no-ops gracefully when ctx.rovingEditor.editor is null for /%s',
    (id) => {
      const { result } = renderHook(() => useSlashCommandStructural())
      const { ctx } = makeSyntheticCtx() // editor is null
      // We assert no throw rather than asserting editor commands; the editor
      // path is a thin chain wrapper that's exercised end-to-end in
      // BlockTree integration tests.
      expect(() => result.current.exact[id]?.(ctx, { id, label: id })).not.toThrow()
    },
  )

  it('/query opens the visual builder instead of inserting raw syntax (#215)', async () => {
    const { result } = renderHook(() => useSlashCommandStructural())
    const { ctx, openQueryBuilder } = makeSyntheticCtx()
    await result.current.exact['query']?.(ctx, { id: 'query', label: 'Query' })
    expect(openQueryBuilder).toHaveBeenCalledOnce()
  })

  it('/emoji opens the browse-grid picker instead of inserting text (#286)', async () => {
    const { result } = renderHook(() => useSlashCommandStructural())
    const { ctx, openEmojiPicker } = makeSyntheticCtx()
    await result.current.exact['emoji']?.(ctx, { id: 'emoji', label: 'Emoji' })
    expect(openEmojiPicker).toHaveBeenCalledOnce()
  })

  it('/move asks where the block should go', async () => {
    const { result } = renderHook(() => useSlashCommandStructural())
    const { ctx } = makeSyntheticCtx()
    await result.current.exact['move']?.(ctx, { id: 'move', label: 'MOVE' })
    expect(ctx.openMoveToPage).toHaveBeenCalledExactlyOnceWith('BLOCK_1')
  })

  it('/help asks the app for the reference', async () => {
    const opened = vi.fn()
    window.addEventListener(SHOW_SHORTCUTS_EVENT, opened, { once: true })
    const { result } = renderHook(() => useSlashCommandStructural())
    await result.current.exact['help']?.(makeSyntheticCtx().ctx, { id: 'help', label: 'Help' })
    expect(opened).toHaveBeenCalledOnce()
  })
})

describe('useSlashCommandStructural — table', () => {
  it('/table opens the size grid instead of inserting a table', async () => {
    const { result } = renderHook(() => useSlashCommandStructural())
    const { ctx, openTablePicker } = makeSyntheticCtx()
    const chain = vi.fn()
    ctx.rovingEditor.editor = { chain } as unknown as typeof ctx.rovingEditor.editor
    await result.current.exact['table']?.(ctx, { id: 'table', label: 'Table' })
    expect(openTablePicker).toHaveBeenCalledOnce()
    expect(chain).not.toHaveBeenCalled()
  })
})

describe('useSlashCommandStructural — table identity', () => {
  it('returns a stable table identity across rerenders', () => {
    const { result, rerender } = renderHook(() => useSlashCommandStructural())
    const first = result.current
    rerender()
    expect(result.current).toBe(first)
  })

  it('exposes h1..h6 as exact handlers (not as a prefix)', () => {
    const { result } = renderHook(() => useSlashCommandStructural())
    for (let n = 1; n <= 6; n++) expect(result.current.exact[`h${n}`]).toBeDefined()
    // No `h` prefix entry — heading handling is fully exact.
    expect(result.current.prefix.find(([p]) => p === 'h')).toBeUndefined()
  })
})
