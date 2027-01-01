/**
 * `pasteIntoBlock` against the REAL tauri-mock backend, the real
 * page store (registered as a provider registers it) and the real undo store:
 * the paste is spliced into the block, the editor is remounted on what the
 * block holds now and left with the caret at the join, and the toast's Undo /
 * Paste as text take the paste back.
 * The anchor is the focused block, as it is when the editor pastes: `load()`
 * keeps a focused block's text as the store holds it. Every effect is read
 * back through `load()`.
 */

import type { InvokeArgs } from '@tauri-apps/api/core'
import { invoke } from '@tauri-apps/api/core'
import { fireEvent, render } from '@testing-library/react'
import { Editor, type JSONContent } from '@tiptap/core'
import Document from '@tiptap/extension-document'
import HardBreak from '@tiptap/extension-hard-break'
import Paragraph from '@tiptap/extension-paragraph'
import Text from '@tiptap/extension-text'
import { createElement } from 'react'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StoreApi } from 'zustand'

import {
  pasteIntoBlock,
  type PasteIntoBlockTarget,
  writeAtJoin,
} from '@/components/block-tree/paste-into-block'
import { parse } from '@/editor/markdown-serializer'
import type { MountOptions, RovingEditorHandle } from '@/editor/use-roving-editor'
import { registerActiveDraftFlush } from '@/lib/active-draft-flush'
import { t } from '@/lib/i18n'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { SEED_IDS, seedBlocks } from '@/lib/tauri-mock/seed'
import { useBlockStore } from '@/stores/blocks'
import { getPageStore, PageBlockStoreProvider, type PageBlockState } from '@/stores/page-blocks'
import { useSpaceStore } from '@/stores/space'
import { useUndoStore } from '@/stores/undo'

const mockedInvoke = vi.mocked(invoke)
const { PAGE_GETTING_STARTED: PAGE, BLOCK_GS_1: ANCHOR, BLOCK_GS_2: NEXT } = SEED_IDS

// PageBlockStoreProvider declares `children` as required; the cast keeps the
// createElement call free of an explicit children prop.
const Provider = PageBlockStoreProvider as unknown as (props: {
  pageId: string
}) => React.ReactElement

interface ToastOptions {
  action: { label: string; onClick: () => void }
  cancel?: { label: string; onClick: () => void }
}

let pageStore: StoreApi<PageBlockState>
let unmountProvider: () => void
let mount: ReturnType<typeof vi.fn>

function target(): PasteIntoBlockTarget {
  const editor = {
    activeBlockId: ANCHOR,
    editor: null,
    mount,
    getMarkdown: () => 'Hello world',
  } as unknown as RovingEditorHandle
  return {
    blockId: ANCHOR,
    rootParentId: PAGE,
    pageStore,
    listStyleOf: () => 'none',
    loadProperties: async () => {},
    rovingEditor: () => editor,
  }
}

const editors: Editor[] = []

/** The target over a real TipTap editor, whose `mount` loads a block's markdown. */
function liveTarget(): { target: PasteIntoBlockTarget; handle: RovingEditorHandle } {
  const element = document.createElement('div')
  document.body.append(element)
  const editor = new Editor({
    element,
    extensions: [Document, Paragraph, Text, HardBreak],
  })
  editors.push(editor)
  const handle = {
    activeBlockId: ANCHOR as string | null,
    editor,
    getMarkdown: () => 'Hello world',
    mount: (blockId: string, markdown: string, opts?: MountOptions) => {
      handle.activeBlockId = blockId
      editor.commands.setContent(parse(markdown) as JSONContent)
      const placement = opts?.cursorPlacement ?? null
      editor.commands.focus(typeof placement === 'object' ? null : placement)
    },
  } as unknown as RovingEditorHandle
  return {
    target: {
      blockId: ANCHOR,
      rootParentId: PAGE,
      pageStore,
      listStyleOf: () => 'none',
      loadProperties: async () => {},
      rovingEditor: () => handle,
    },
    handle,
  }
}

/**
 * The text before the caret of `handle`'s editor, a line per paragraph and
 * per hard break (a pasted `two\nlines` is one paragraph with a break).
 */
function textBeforeCaret(handle: RovingEditorHandle): string {
  const { doc, selection } = (handle.editor as Editor).state
  expect(selection.empty).toBe(true)
  return doc.textBetween(0, selection.from, '\n', '\n')
}

/** The page's top-level blocks after a fresh load: `content` in order. */
async function topLevel(): Promise<Array<string | null>> {
  await pageStore.getState().load()
  return pageStore
    .getState()
    .blocks.filter((b) => b.parent_id === PAGE)
    .map((b) => b.content)
}

/** The options of the one "Pasted N blocks" toast. */
function pastedToast(): ToastOptions {
  const calls = vi.mocked(toast).mock.calls
  expect(calls).toHaveLength(1)
  return calls[0]?.[1] as ToastOptions
}

const PASTE = {
  input: { kind: 'text', text: 'First\n\nSecond' },
  splice: { before: 'Hello ', after: 'world' },
  asText: 'Hello First\\\n\\\nSecondworld',
} as const

describe('pasteIntoBlock (#5160 D4)', () => {
  beforeEach(async () => {
    seedBlocks()
    vi.clearAllMocks()
    useUndoStore.setState({ pages: new Map() })
    useSpaceStore.setState({ currentSpaceId: SEED_IDS.SPACE_PERSONAL })
    mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => dispatch(cmd, args))
    dispatch('edit_block', { blockId: ANCHOR, toText: 'Hello world' })
    const view = render(createElement(Provider, { pageId: PAGE }))
    unmountProvider = view.unmount
    pageStore = getPageStore(PAGE) as StoreApi<PageBlockState>
    await pageStore.getState().load()
    useBlockStore.setState({ focusedBlockId: ANCHOR })
    mount = vi.fn()
  })

  afterEach(() => {
    unmountProvider()
    useBlockStore.setState({ focusedBlockId: null })
    for (const editor of editors.splice(0)) editor.destroy()
  })

  it('splices the paste into the block, remounts the editor on it, and offers Undo and Paste as text', async () => {
    const before = await topLevel()

    await pasteIntoBlock(target(), PASTE)

    const after = await topLevel()
    expect(after.slice(0, 3)).toEqual(['Hello First', 'Secondworld', before[1]])
    expect(after).toHaveLength(before.length + 1)
    expect(mount).toHaveBeenCalledWith(ANCHOR, 'Hello First', { cursorPlacement: 'end' })
    expect(vi.mocked(toast)).toHaveBeenCalledWith(
      t('block.pastedBlocks', { count: 2 }),
      expect.objectContaining({
        action: expect.objectContaining({ label: t('action.undo') }),
        cancel: expect.objectContaining({ label: t('block.pasteAsText') }),
      }),
    )
  })

  it('makes each plain line pasted into an empty task a task', async () => {
    dispatch('edit_block', { blockId: ANCHOR, toText: '' })
    dispatch('set_todo_state', { blockId: ANCHOR, state: 'DOING' })
    await pageStore.getState().load()

    await pasteIntoBlock(target(), {
      ...PASTE,
      input: { kind: 'text', text: 'Alpha\nBeta' },
      splice: { before: '', after: '' },
    })

    const rows = pageStore.getState().blocks.slice(0, 2)
    expect(rows.map((row) => [row.content, row.todo_state])).toEqual([
      ['Alpha', 'DOING'],
      ['Beta', 'DOING'],
    ])
  })

  it('without a splice leaves the editor as it is and still offers Undo', async () => {
    await pasteIntoBlock(target(), { input: PASTE.input })

    expect(mount).not.toHaveBeenCalled()
    expect(pastedToast().action.label).toBe(t('action.undo'))
  })

  // The reload unmounts the focused block, which saves what the editor holds as
  // a draft: the editor must hold the pasted text by then.
  it('remounts the editor on the pasted text before the tree reloads', async () => {
    const order: string[] = []
    mount.mockImplementation(() => order.push('mount'))
    mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => {
      order.push(cmd)
      return dispatch(cmd, args)
    })

    await pasteIntoBlock(target(), PASTE)

    expect(order.slice(0, 3)).toEqual(['paste_blocks', 'mount', 'load_page_subtree'])
  })

  it('flushes the pending draft commit before the paste, so it cannot land on top of it', async () => {
    const order: string[] = []
    const unregister = registerActiveDraftFlush(ANCHOR, async () => {
      order.push('flush')
    })
    mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => {
      order.push(cmd)
      return dispatch(cmd, args)
    })

    await pasteIntoBlock(target(), PASTE)
    unregister()

    expect(order.slice(0, 2)).toEqual(['flush', 'paste_blocks'])
  })

  it('Undo leaves the block and reverts the whole paste', async () => {
    const before = await topLevel()
    await pasteIntoBlock(target(), PASTE)

    pastedToast().action.onClick()

    expect(useBlockStore.getState().focusedBlockId).toBeNull()
    await vi.waitFor(async () => expect(await topLevel()).toEqual(before))
  })

  // The draft flush commits what was typed just before the paste, inside the
  // undo grouping window: the paste must still be an undo entry of its own.
  it('Undo reverts the paste alone, not what was typed just before it', async () => {
    const typed = 'Hello typed world'
    const unregister = registerActiveDraftFlush(ANCHOR, async () => {
      await pageStore.getState().edit(ANCHOR, typed)
    })
    await pasteIntoBlock(target(), { ...PASTE, splice: { before: 'Hello typed ', after: 'world' } })
    unregister()
    expect((await topLevel())[0]).toBe('Hello typed First')

    pastedToast().action.onClick()

    await vi.waitFor(async () => expect((await topLevel())[0]).toBe(typed))
  })

  it('Paste as text reverts the paste and puts the text into the block as literal lines', async () => {
    const before = await topLevel()
    await pasteIntoBlock(target(), PASTE)

    pastedToast().cancel?.onClick()

    await vi.waitFor(async () =>
      expect(await topLevel()).toEqual([PASTE.asText, ...before.slice(1)]),
    )
    expect(dispatch('get_block', { blockId: ANCHOR })).toEqual(
      expect.objectContaining({ content: PASTE.asText }),
    )
  })

  it('Paste as text keeps what another device wrote in the block and this one has not seen', async () => {
    await pasteIntoBlock(target(), PASTE)
    const answer = mockedInvoke.getMockImplementation() as typeof invoke
    mockedInvoke.mockImplementation(async (cmd, args) => {
      if (cmd === 'edit_block') {
        dispatch('edit_block', { blockId: ANCHOR, toText: 'Hello world, from the phone' })
      }
      return answer(cmd, args)
    })

    pastedToast().cancel?.onClick()

    await vi.waitFor(() =>
      expect(dispatch('get_block', { blockId: ANCHOR })).toEqual(
        expect.objectContaining({ content: `${PASTE.asText}, from the phone` }),
      ),
    )
  })

  it('Paste as text takes no other block’s text for this one’s', async () => {
    const pasting = target()
    Object.assign(pasting.rovingEditor(), { activeBlockId: NEXT, getMarkdown: () => 'Hello' })
    await pasteIntoBlock(pasting, PASTE)

    pastedToast().cancel?.onClick()

    await vi.waitFor(() =>
      expect(dispatch('get_block', { blockId: ANCHOR })).toEqual(
        expect.objectContaining({ content: PASTE.asText }),
      ),
    )
  })

  it('takes nothing back once the page has changed after the paste', async () => {
    await pasteIntoBlock(target(), PASTE)
    const pasted = await topLevel()
    await pageStore.getState().edit(NEXT, 'changed later')

    pastedToast().action.onClick()

    await vi.waitFor(() =>
      expect(vi.mocked(toast)).toHaveBeenLastCalledWith(t('block.pasteUndoStale')),
    )
    const now = await topLevel()
    expect(now.slice(0, 2)).toEqual(pasted.slice(0, 2))
  })

  it('offers no take-back while a write still unanswered hides which entry is the paste', async () => {
    const answer = mockedInvoke.getMockImplementation() as typeof invoke
    let answerEdit = () => {}
    const held = new Promise<void>((resolve) => {
      answerEdit = resolve
    })
    mockedInvoke.mockImplementation((cmd, args) =>
      cmd === 'edit_block' ? held.then(() => answer(cmd, args)) : answer(cmd, args),
    )
    const edited = pageStore.getState().edit(NEXT, 'typed while pasting')
    const pasted = pasteIntoBlock(target(), PASTE)
    // The paste has landed; its reload waits for the edit, whose entry goes on the paste's.
    await vi.waitFor(() => expect(mount).toHaveBeenCalled())
    answerEdit()
    await Promise.all([pasted, edited])

    expect(vi.mocked(toast)).toHaveBeenLastCalledWith(t('block.pastedBlocks', { count: 2 }))
  })

  it('shows no toast for a paste that reads as one block', async () => {
    await pasteIntoBlock(target(), { ...PASTE, input: { kind: 'text', text: 'two\nlines' } })

    expect((await topLevel())[0]).toBe('Hello two\nlinesworld')
    expect(mount).toHaveBeenCalledWith(ANCHOR, 'Hello two\nlinesworld', {
      cursorPlacement: 'end',
    })
    expect(vi.mocked(toast)).not.toHaveBeenCalled()
  })

  it('leaves the caret in the last pasted block, just before the text that followed the cursor, with the pictures', async () => {
    const { target: live, handle } = liveTarget()
    const attached: unknown[] = []
    handle.editor?.view.dom.addEventListener('paste', (event) => {
      attached.push([handle.activeBlockId, event.clipboardData?.files.length])
    })

    await pasteIntoBlock(live, { ...PASTE, pictures: [new File(['x'], 'image.png')] })

    const last = pageStore.getState().blocks.find((b) => b.content === 'Secondworld')?.id
    expect(attached).toEqual([[last, 1]])
    expect(last).toBeDefined()
    expect(useBlockStore.getState().focusedBlockId).toBe(last)
    expect(handle.activeBlockId).toBe(last)
    expect(textBeforeCaret(handle)).toBe('Second')
  })

  it('leaves the caret in the block, before the text that followed the cursor, for a paste of one block', async () => {
    const { target: live, handle } = liveTarget()

    await pasteIntoBlock(live, { ...PASTE, input: { kind: 'text', text: 'two\nlines' } })

    expect(useBlockStore.getState().focusedBlockId).toBe(ANCHOR)
    expect(handle.activeBlockId).toBe(ANCHOR)
    expect(textBeforeCaret(handle)).toBe('Hello two\nlines')
  })

  it('leaves the caret where it is when the editor left the block during the paste', async () => {
    const { target: live, handle } = liveTarget()
    handle.mount(NEXT, 'elsewhere', { cursorPlacement: 'start' })

    await pasteIntoBlock(live, PASTE)

    expect(useBlockStore.getState().focusedBlockId).toBe(ANCHOR)
    expect(handle.activeBlockId).toBe(NEXT)
    expect(textBeforeCaret(handle)).toBe('')
  })

  /** Presses `key` once `cmd` has answered; a press nobody claimed is typed in the editor, as a browser does. */
  function pressAfter(cmd: string, key: string, handle: RovingEditorHandle): void {
    mockedInvoke.mockImplementation(async (called: string, args?: InvokeArgs) => {
      if (called === cmd && fireEvent.keyDown((handle.editor as Editor).view.dom, { key })) {
        handle.editor?.commands.insertContent(key)
      }
      return dispatch(called, args)
    })
  }

  it.each(['paste_blocks', 'load_page_subtree'])(
    'puts what is typed during %s after what was pasted',
    async (cmd) => {
      const { target: live, handle } = liveTarget()
      pressAfter(cmd, '!', handle)

      await pasteIntoBlock(live, PASTE)

      expect(textBeforeCaret(handle)).toBe('Second!')
      expect(fireEvent.keyDown((handle.editor as Editor).view.dom, { key: '?' })).toBe(true)
    },
  )

  it('puts an Enter pressed first after what was pasted, and takes nothing for a Backspace', async () => {
    const { target: live, handle } = liveTarget()
    const heard: string[] = []
    const { view } = handle.editor as Editor
    view.dom.addEventListener('keydown', (e) => heard.push(e.key))
    mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => {
      if (cmd === 'paste_blocks')
        for (const key of ['Backspace', 'Enter']) fireEvent.keyDown(view.dom, { key })
      return dispatch(cmd, args)
    })

    await pasteIntoBlock(live, PASTE)

    expect(heard).toEqual(['Enter'])
    expect(textBeforeCaret(handle)).not.toContain('Hello')
  })

  // A bullet drawn once the caret is in the line puts Android's keyboard out of step.
  it('has the pasted lines’ properties read before the caret is in the last one', async () => {
    const order: string[] = []
    const { target: live, handle } = liveTarget()
    const mounts = handle.mount
    handle.mount = (...args) => {
      order.push(`caret in ${args[1]}`)
      mounts(...args)
    }
    live.loadProperties = async (ids) => {
      await Promise.resolve()
      order.push(`read ${ids.map((id) => pageStore.getState().blocksById.get(id)?.content).join()}`)
    }
    await pasteIntoBlock(live, PASTE)
    expect(order).toEqual([
      'caret in Hello First',
      'read Hello First,Secondworld',
      'caret in Secondworld',
    ])
  })

  it('keeps the keyboard when showing the last pasted block takes it from the editor', async () => {
    const { target: live, handle } = liveTarget()
    const { view } = handle.editor as Editor
    const unsubscribe = useBlockStore.subscribe(() => view.dom.blur())

    await pasteIntoBlock(live, PASTE)
    unsubscribe()

    expect(document.activeElement).toBe(view.dom)
  })

  it('leaves what is typed during a refused paste in the block', async () => {
    const { target: live, handle } = liveTarget()
    handle.mount(ANCHOR, 'Hello', { cursorPlacement: 'end' })
    mockedInvoke.mockImplementation(async () => {
      fireEvent.keyDown((handle.editor as Editor).view.dom, { key: '!' })
      return Promise.reject({ kind: 'validation', message: 'nothing to paste' })
    })

    await pasteIntoBlock(live, PASTE)

    expect(textBeforeCaret(handle)).toBe('Hello!')
  })

  it('leaves what is typed in the block the user went on to during the paste there', async () => {
    const { target: live, handle } = liveTarget()
    handle.mount(NEXT, 'elsewhere', { cursorPlacement: 'end' })
    pressAfter('paste_blocks', '!', handle)

    await pasteIntoBlock(live, PASTE)

    expect(textBeforeCaret(handle)).toBe('elsewhere!')
  })

  it('writes what was typed at the end of the paste when the editor has gone on by then', async () => {
    const { target: live, handle } = liveTarget()
    mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => {
      if (cmd === 'paste_blocks') {
        fireEvent.keyDown((handle.editor as Editor).view.dom, { key: '!' })
        handle.mount(NEXT, 'elsewhere', { cursorPlacement: 'end' })
      }
      return dispatch(cmd, args)
    })

    await pasteIntoBlock(live, PASTE)

    expect(textBeforeCaret(handle)).toBe('elsewhere')
    await vi.waitFor(async () => expect(await topLevel()).toContain('Second!world'))
    // The letter is the page's latest change, so nothing here could take the paste back.
    expect(vi.mocked(toast).mock.calls).toEqual([[t('block.pastedBlocks', { count: 2 })]])
  })

  it.each([
    ['text', 'text and more'],
    ['---', '---\nand more'],
    ['```\ncode\n```', '```\ncode\n```\nand more'],
  ])('writes what was typed after %j as text', async (content, expected) => {
    await pageStore.getState().edit(ANCHOR, content)
    writeAtJoin(pageStore, ANCHOR, '', content === 'text' ? ' and\nmore' : 'and\nmore')
    await vi.waitFor(async () => expect(await topLevel()).toContain(expected))
  })

  it('leaves the block and the editor alone when the paste is refused', async () => {
    const before = await topLevel()
    mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => {
      if (cmd === 'paste_blocks') {
        return Promise.reject({ kind: 'validation', message: 'nothing to paste' })
      }
      return dispatch(cmd, args)
    })

    await pasteIntoBlock(target(), PASTE)

    expect(await topLevel()).toEqual(before)
    expect(mount).not.toHaveBeenCalled()
    expect(vi.mocked(toast)).not.toHaveBeenCalled()
    expect(vi.mocked(toast.error)).toHaveBeenCalledWith(t('error.pasteBlocksFailed'))
  })
})
